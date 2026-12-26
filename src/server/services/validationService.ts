import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { getStoredFileRawById } from '../../db/storageRepository.ts';
import {
  createOrSaveSubmission,
  getSubmissionDetailBundle,
  resubmitRejectedSubmission,
} from '../../db/submissionRepository.ts';
import {
  type ValidationResultUpdateItem,
  applyValidationResultsChunk,
  claimNextValidationJob,
  correctValidationRecord,
  createValidationJobWithMapping,
  deleteValidationJobById,
  enqueueValidationJobStart,
  getCachedBankVerificationsBatch,
  getValidationJobById,
  getValidationRecordDetailBundle,
  getValidationRecordRaw,
  insertValidationRecordChunk,
  isJobLockedBySubmission,
  isValidationJobCancellationRequested,
  linkValidationExport,
  listValidationJobExports,
  listValidationJobsPaginated,
  listValidationRecordsPaginated,
  listValidationRecordsToProcessChunk,
  markRecordsForBulkRevalidation,
  refreshDuplicateFlagsInJob,
  refreshJobCountersFromRecords,
  requestValidationJobCancellation,
  resumeValidationJob,
  saveValidationColumnMapping,
  setValidationJobLinkedSubmission,
  updateJobPhaseProgress,
  updateValidationJobSheetInspection,
  upsertBankVerificationCacheBatch,
} from '../../db/validationRepository.ts';
import type {
  BankVerificationProviderMode,
  ExportJobRecord,
  NameMatchConfig,
  PlatformRole,
  SubmissionDetailBundle,
  ValidationColumnMappingConfig,
  ValidationJobRecord,
  ValidationJobStatus,
  ValidationRecordDetailBundle,
  ValidationRecordItem,
  ValidationRecordOverallStatus,
  ValidationVerificationStatus,
  WorkbookInspectionResult,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { createLogger } from '../logging/logger.ts';
import { getActiveCentralServerTransport } from './centralServerClient.ts';
import {
  type BankVerificationProvider,
  ProviderRateLimiter,
  resolveActiveBankVerificationProvider,
} from './bankVerificationProvider.ts';
import {
  type StorageProvider,
  resolveStorageProvider,
} from './storageProvider.ts';
import {
  performFileLifecycleTransition,
  processExportQueueBatch,
  requestBackgroundExport,
  uploadDirectFile,
} from './storageService.ts';
import {
  BANK_DIRECTORY,
  compareAccountNames,
  decryptAccountNumber,
  validateRecordFormat,
} from './validationSecurity.ts';
import {
  inspectWorkbookFromStream,
  streamWorkbookMappedChunks,
} from './workbookParser.ts';

let validationSchedulerHandle: NodeJS.Timeout | null = null;
let validationCycleInProgress = false;

export interface ValidationServiceDeps {
  storageProvider?: StorageProvider;
  bankProvider?: BankVerificationProvider;
}

function getEffectiveProviderMode(): BankVerificationProviderMode {
  const env = getServerEnv();
  return env.bankVerificationMode === 'live'
    ? 'live'
    : 'sandbox_development';
}

export async function uploadAndInspectValidationWorkbook(
  input: {
    organizationId: number;
    userId: number;
    actorRole: string;
    fileName: string;
    mimeType: string;
    payload: Buffer;
    sheetIndex?: number;
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<{
  job: ValidationJobRecord;
  inspection: WorkbookInspectionResult;
}> {
  const lower = input.fileName.trim().toLowerCase();
  if (lower.endsWith('.xls')) {
    throw new ValidationError(
      'Legacy binary .xls format is not supported for streaming large-file validation. Please convert to .xlsx and upload again.',
    );
  }
  if (!lower.endsWith('.xlsx')) {
    throw new ValidationError(
      'Only .xlsx Excel workbooks are accepted for M2 Validation.',
    );
  }

  const storedFile = await uploadDirectFile(
    {
      organizationId: input.organizationId,
      userId: input.userId,
      actorRole: input.actorRole,
      fileName: input.fileName,
      mimeType:
        input.mimeType ||
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      payload: input.payload,
      sourceModuleId: 'm2-validation',
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      requestId: input.requestId,
    },
    { storageProvider: deps.storageProvider },
  );

  return createValidationJobFromStoredFile(
    {
      organizationId: input.organizationId,
      userId: input.userId,
      actorRole: input.actorRole,
      storedFileId: Number(storedFile.id),
      sheetIndex: input.sheetIndex,
      requestId: input.requestId,
    },
    deps,
  );
}

export async function createValidationJobFromStoredFile(
  input: {
    organizationId: number;
    userId: number;
    actorRole: string;
    storedFileId: number;
    sheetIndex?: number;
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<{
  job: ValidationJobRecord;
  inspection: WorkbookInspectionResult;
}> {
  const rawFile = await getStoredFileRawById(
    input.organizationId,
    input.storedFileId,
  );
  if (!rawFile || rawFile.status === 'DELETED') {
    throw new NotFoundError('Stored workbook file was not found.');
  }

  const provider =
    deps.storageProvider ??
    resolveStorageProvider(rawFile.storageProvider as 'local' | 'cloud_object');

  const inspection = await inspectWorkbookFromStream({
    openStream: () => provider.openReadStream(rawFile.objectKey),
    fileId: String(rawFile.id),
    fileName: rawFile.originalName,
    selectedSheetIndex: input.sheetIndex ?? 0,
  });

  const job = await createValidationJobWithMapping({
    organizationId: input.organizationId,
    createdByUserId: input.userId,
    storedFileId: rawFile.id,
    fileName: rawFile.originalName,
    sheetName: inspection.selectedSheetName,
    sheetIndex: inspection.selectedSheetIndex,
    providerMode: getEffectiveProviderMode(),
    detectedHeaders: inspection.headers,
    autoDetectedMap: inspection.autoDetectedMapping,
    previewRows: inspection.previewRows,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.job_created',
    result: 'success',
    targetType: 'validation_job',
    targetId: job.id,
    details: {
      jobCode: job.jobCode,
      storedFileId: job.storedFileId,
      sheetName: job.sheetName,
      sheetCount: inspection.sheets.length,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return { job, inspection };
}

export async function inspectValidationJobSheet(
  input: {
    organizationId: number;
    jobId: number;
    sheetIndex: number;
  },
  deps: ValidationServiceDeps = {},
): Promise<{
  job: ValidationJobRecord;
  inspection: WorkbookInspectionResult;
}> {
  const job = await getValidationJobById(input.organizationId, input.jobId);
  if (!job) {
    throw new NotFoundError('Validation job was not found.');
  }

  const rawFile = await getStoredFileRawById(
    input.organizationId,
    Number(job.storedFileId),
  );
  if (!rawFile) {
    throw new NotFoundError('Stored workbook file was not found.');
  }

  const provider =
    deps.storageProvider ??
    resolveStorageProvider(rawFile.storageProvider as 'local' | 'cloud_object');

  const inspection = await inspectWorkbookFromStream({
    openStream: () => provider.openReadStream(rawFile.objectKey),
    fileId: String(rawFile.id),
    fileName: rawFile.originalName,
    selectedSheetIndex: input.sheetIndex,
  });

  if (
    ['UPLOADED', 'MAPPED'].includes(job.status) &&
    input.sheetIndex !== job.sheetIndex
  ) {
    const updated = await updateValidationJobSheetInspection({
      organizationId: input.organizationId,
      jobId: input.jobId,
      sheetIndex: inspection.selectedSheetIndex,
      sheetName: inspection.selectedSheetName,
      detectedHeaders: inspection.headers,
      autoDetectedMap: inspection.autoDetectedMapping,
      previewRows: inspection.previewRows,
    });
    return { job: updated, inspection };
  }

  return { job, inspection };
}

export async function confirmValidationJobMapping(input: {
  organizationId: number;
  jobId: number;
  userId: number;
  actorRole: string;
  mapping: ValidationColumnMappingConfig;
  nameMatchConfig?: NameMatchConfig;
  requestId?: string;
}): Promise<ValidationJobRecord> {
  const updated = await saveValidationColumnMapping({
    organizationId: input.organizationId,
    jobId: input.jobId,
    userId: input.userId,
    mapping: input.mapping,
    nameMatchConfig: input.nameMatchConfig,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.mapping_saved',
    result: 'success',
    targetType: 'validation_job',
    targetId: updated.id,
    details: {
      jobCode: updated.jobCode,
      sheetIndex: updated.sheetIndex,
      nameMatchMode: updated.nameMatchConfig.mode,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return updated;
}

export async function startValidationJob(
  input: {
    organizationId: number;
    jobId: number;
    userId: number;
    actorRole: string;
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<ValidationJobRecord> {
  const queued = await enqueueValidationJobStart(
    input.organizationId,
    input.jobId,
  );

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.job_started',
    result: 'success',
    targetType: 'validation_job',
    targetId: queued.id,
    details: { jobCode: queued.jobCode, providerMode: queued.providerMode },
    requestId: input.requestId,
  }).catch(() => undefined);

  triggerBackgroundValidationJob(Number(queued.id), deps);
  return queued;
}

export async function cancelValidationJob(input: {
  organizationId: number;
  jobId: number;
  userId: number;
  actorRole: string;
  requestId?: string;
}): Promise<ValidationJobRecord> {
  const updated = await requestValidationJobCancellation(
    input.organizationId,
    input.jobId,
  );

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.job_cancelled',
    result: 'success',
    targetType: 'validation_job',
    targetId: updated.id,
    details: { jobCode: updated.jobCode, status: updated.status },
    requestId: input.requestId,
  }).catch(() => undefined);

  return updated;
}

export async function resumeInterruptedValidationJob(
  input: {
    organizationId: number;
    jobId: number;
    userId: number;
    actorRole: string;
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<ValidationJobRecord> {
  const resumed = await resumeValidationJob(input.organizationId, input.jobId);
  triggerBackgroundValidationJob(Number(resumed.id), deps);
  return resumed;
}

async function runConcurrentWithLimit<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const lanes = Array.from(
    { length: Math.min(Math.max(1, concurrency), items.length) },
    async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) {
          break;
        }
        results[index] = await worker(items[index]);
      }
    },
  );

  await Promise.all(lanes);
  return results;
}

async function evaluateValidationBatch(input: {
  organizationId: number;
  providerMode: BankVerificationProviderMode;
  nameMatchConfig: NameMatchConfig;
  records: readonly {
    id: number;
    currentAccountNumberEncrypted: string;
    currentAccountNumberMasked: string;
    currentAccountNumberHash: string;
    currentAccountName: string;
    currentBankName: string;
    currentBankCode: string | null;
    correctionStatus: string;
  }[];
  bankProvider: BankVerificationProvider;
  rateLimiter: ProviderRateLimiter;
  triggerType: 'INITIAL' | 'SINGLE_REVALIDATION' | 'BULK_REVALIDATION';
  triggeredByUserId?: number | null;
}): Promise<ValidationResultUpdateItem[]> {
  const env = getServerEnv();
  const formatChecks = input.records.map((rec) => {
    const plainAcct = decryptAccountNumber(rec.currentAccountNumberEncrypted);
    const fmt = validateRecordFormat({
      accountNumber: plainAcct,
      accountName: rec.currentAccountName,
      bankName: rec.currentBankName,
      bankCode: rec.currentBankCode,
    });
    return { rec, plainAcct, fmt };
  });

  // Lookup cached bank verification results for format-valid rows
  const cacheKeys = formatChecks
    .filter((f) => f.fmt.formatStatus === 'FORMAT_VALID' && f.fmt.resolvedBankCode)
    .map((f) => ({
      bankCode: f.fmt.resolvedBankCode!,
      accountNumberHash: f.rec.currentAccountNumberHash,
    }));

  const cacheMap = await getCachedBankVerificationsBatch({
    organizationId: input.organizationId,
    providerMode: input.providerMode,
    keys: cacheKeys,
  });

  const newCacheEntries: {
    organizationId: number;
    bankCode: string;
    accountNumberHash: string;
    providerName: string;
    providerMode: BankVerificationProviderMode;
    accountExists: boolean;
    verifiedAccountName: string | null;
    providerReference: string | null;
    rawSummary: Record<string, unknown>;
    expiresAt: Date;
  }[] = [];

  const results = await runConcurrentWithLimit(
    formatChecks,
    env.bankVerificationConcurrency,
    async ({ rec, plainAcct, fmt }): Promise<ValidationResultUpdateItem> => {
      if (fmt.formatStatus !== 'FORMAT_VALID' || !fmt.resolvedBankCode) {
        return {
          recordId: rec.id,
          overallStatus: 'FAILED',
          formatStatus: 'FORMAT_INVALID',
          verificationStatus: 'SKIPPED',
          bankVerified: false,
          verifiedAccountName: null,
          nameMatchScore: null,
          providerName: null,
          providerReference: null,
          resolvedBankCode: fmt.resolvedBankCode,
          failureCode: fmt.failureCode,
          failureReason: fmt.failureReason,
          currentAccountNumberMasked: rec.currentAccountNumberMasked,
          currentAccountName: rec.currentAccountName,
          currentBankName: rec.currentBankName,
          previousCorrectionStatus: rec.correctionStatus,
          triggerType: input.triggerType,
          triggeredByUserId: input.triggeredByUserId,
        };
      }

      const cacheKey = `${fmt.resolvedBankCode}:${rec.currentAccountNumberHash}`;
      const cached = cacheMap.get(cacheKey);

      let providerOutcome: {
        providerName: string;
        outcome: 'BANK_VERIFIED' | 'NOT_FOUND' | 'VERIFICATION_UNAVAILABLE';
        verifiedAccountName: string | null;
        providerReference: string | null;
        reason: string | null;
      };

      if (cached) {
        providerOutcome = {
          providerName: `${cached.providerName}:cache`,
          outcome: cached.accountExists ? 'BANK_VERIFIED' : 'NOT_FOUND',
          verifiedAccountName: cached.verifiedAccountName,
          providerReference: cached.providerReference,
          reason: cached.accountExists
            ? null
            : 'Account not found at bank (cached provider outcome).',
        };
      } else {
        await input.rateLimiter.waitTurn();
        const res = await input.bankProvider.verifyAccount({
          accountNumber: plainAcct,
          bankCode: fmt.resolvedBankCode,
          bankName: fmt.resolvedBank?.name ?? rec.currentBankName,
          suppliedAccountName: rec.currentAccountName,
        });
        providerOutcome = res;

        // Only cache definitive provider verification responses (never transient unavailability)
        if (res.outcome !== 'VERIFICATION_UNAVAILABLE') {
          newCacheEntries.push({
            organizationId: input.organizationId,
            bankCode: fmt.resolvedBankCode,
            accountNumberHash: rec.currentAccountNumberHash,
            providerName: res.providerName,
            providerMode: res.mode,
            accountExists: res.outcome === 'BANK_VERIFIED',
            verifiedAccountName: res.verifiedAccountName,
            providerReference: res.providerReference,
            rawSummary: res.rawSummary,
            expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
          });
        }
      }

      if (providerOutcome.outcome === 'VERIFICATION_UNAVAILABLE') {
        return {
          recordId: rec.id,
          overallStatus: 'VERIFICATION_UNAVAILABLE',
          formatStatus: 'FORMAT_VALID',
          verificationStatus: 'VERIFICATION_UNAVAILABLE',
          bankVerified: false,
          verifiedAccountName: null,
          nameMatchScore: null,
          providerName: providerOutcome.providerName,
          providerReference: providerOutcome.providerReference,
          resolvedBankCode: fmt.resolvedBankCode,
          failureCode: 'PROVIDER_UNAVAILABLE',
          failureReason:
            providerOutcome.reason ??
            'Bank verification provider is currently unavailable.',
          currentAccountNumberMasked: rec.currentAccountNumberMasked,
          currentAccountName: rec.currentAccountName,
          currentBankName: rec.currentBankName,
          previousCorrectionStatus: rec.correctionStatus,
          triggerType: input.triggerType,
          triggeredByUserId: input.triggeredByUserId,
        };
      }

      if (providerOutcome.outcome === 'NOT_FOUND') {
        return {
          recordId: rec.id,
          overallStatus: 'FAILED',
          formatStatus: 'FORMAT_VALID',
          verificationStatus: 'NOT_FOUND',
          bankVerified: false,
          verifiedAccountName: null,
          nameMatchScore: null,
          providerName: providerOutcome.providerName,
          providerReference: providerOutcome.providerReference,
          resolvedBankCode: fmt.resolvedBankCode,
          failureCode: 'ACCOUNT_NOT_FOUND',
          failureReason:
            providerOutcome.reason ??
            'Bank could not confirm the supplied account number.',
          currentAccountNumberMasked: rec.currentAccountNumberMasked,
          currentAccountName: rec.currentAccountName,
          currentBankName: rec.currentBankName,
          previousCorrectionStatus: rec.correctionStatus,
          triggerType: input.triggerType,
          triggeredByUserId: input.triggeredByUserId,
        };
      }

      const nameComparison = compareAccountNames(
        rec.currentAccountName,
        providerOutcome.verifiedAccountName ?? '',
        input.nameMatchConfig,
      );

      const overallStatus: ValidationRecordOverallStatus =
        nameComparison.matched ? 'VALID' : 'FAILED';
      const verificationStatus: ValidationVerificationStatus =
        nameComparison.matched ? 'NAME_MATCHED' : 'NAME_MISMATCH';

      return {
        recordId: rec.id,
        overallStatus,
        formatStatus: 'FORMAT_VALID',
        verificationStatus,
        bankVerified: true,
        verifiedAccountName: providerOutcome.verifiedAccountName,
        nameMatchScore: nameComparison.score,
        providerName: providerOutcome.providerName,
        providerReference: providerOutcome.providerReference,
        resolvedBankCode: fmt.resolvedBankCode,
        failureCode: nameComparison.matched ? null : 'NAME_MISMATCH',
        failureReason: nameComparison.matched ? null : nameComparison.reason,
        currentAccountNumberMasked: rec.currentAccountNumberMasked,
        currentAccountName: rec.currentAccountName,
        currentBankName: rec.currentBankName,
        previousCorrectionStatus: rec.correctionStatus,
        triggerType: input.triggerType,
        triggeredByUserId: input.triggeredByUserId,
      };
    },
  );

  await upsertBankVerificationCacheBatch(newCacheEntries);
  return results;
}

export async function processValidationQueueBatch(
  options: {
    specificJobId?: number;
    maxJobs?: number;
    minQueueAgeMs?: number;
  } = {},
  deps: ValidationServiceDeps = {},
): Promise<{
  processedJobs: number;
  completedJobs: number;
  cancelledJobs: number;
  failedJobs: number;
}> {
  const env = getServerEnv();
  const limit = Math.max(1, options.maxJobs ?? 2);
  let processedJobs = 0;
  let completedJobs = 0;
  let cancelledJobs = 0;
  let failedJobs = 0;

  for (let i = 0; i < limit; i++) {
    const claimed = await claimNextValidationJob(
      options.specificJobId,
      options.minQueueAgeMs ?? 0,
    );
    if (!claimed) {
      break;
    }

    processedJobs += 1;
    const { job, mapping, storedFile } = claimed;
    const storageProvider =
      deps.storageProvider ??
      resolveStorageProvider(storedFile.storageProvider as 'local' | 'cloud_object');
    const bankProvider =
      deps.bankProvider ??
      resolveActiveBankVerificationProvider(
        job.providerMode as BankVerificationProviderMode,
      );
    const rateLimiter = new ProviderRateLimiter(
      env.bankVerificationRateLimitPerSec,
    );

    try {
      let currentPhase = job.phase;

      // Phase 1: Streaming Excel ingest (10,000+ rows safe)
      if (currentPhase === 'PARSE') {
        const parseOutcome = await streamWorkbookMappedChunks({
          openStream: () => storageProvider.openReadStream(storedFile.objectKey),
          fileName: storedFile.originalName,
          sheetIndex: job.sheetIndex,
          mapping: {
            accountNumberColumn: mapping.accountNumberColumn,
            accountNameColumn: mapping.accountNameColumn,
            bankNameColumn: mapping.bankNameColumn,
            bankCodeColumn: mapping.bankCodeColumn,
          },
          chunkSize: env.validationChunkSize,
          onChunk: async (chunkRows) => {
            await insertValidationRecordChunk(
              job.id,
              job.organizationId,
              chunkRows,
            );
            await refreshJobCountersFromRecords(job.id, {
              lockedAt: new Date(),
            });
            const cancelled = await isValidationJobCancellationRequested(job.id);
            return { cancelled };
          },
        });

        await refreshDuplicateFlagsInJob(job.id);
        await refreshJobCountersFromRecords(job.id);

        if (parseOutcome.cancelled) {
          await updateJobPhaseProgress({
            jobId: job.id,
            status: 'CANCELLED',
            lockedAt: null,
          });
          cancelledJobs += 1;
          continue;
        }

        currentPhase = 'VALIDATE';
        await updateJobPhaseProgress({
          jobId: job.id,
          status: 'VALIDATING',
          phase: 'VALIDATE',
          lockedAt: new Date(),
        });
      }

      // Phase 2: Chunked background validation / revalidation
      const mode: 'VALIDATE' | 'REVALIDATE' =
        currentPhase === 'REVALIDATE' ? 'REVALIDATE' : 'VALIDATE';
      const triggerType =
        mode === 'REVALIDATE' ? 'BULK_REVALIDATION' : 'INITIAL';

      let afterId = 0;
      let wasCancelled = false;

      while (true) {
        if (await isValidationJobCancellationRequested(job.id)) {
          wasCancelled = true;
          break;
        }

        const chunk = await listValidationRecordsToProcessChunk({
          jobId: job.id,
          mode,
          afterRecordId: afterId,
          limit: env.validationChunkSize,
        });

        if (chunk.length === 0) {
          break;
        }

        afterId = chunk[chunk.length - 1].id;
        const resultUpdates = await evaluateValidationBatch({
          organizationId: job.organizationId,
          providerMode: bankProvider.mode,
          nameMatchConfig: job.nameMatchConfig,
          records: chunk,
          bankProvider,
          rateLimiter,
          triggerType,
          triggeredByUserId: job.createdByUserId,
        });

        await applyValidationResultsChunk(
          job.id,
          job.organizationId,
          resultUpdates,
        );
      }

      if (wasCancelled) {
        await refreshJobCountersFromRecords(job.id, {
          status: 'CANCELLED',
          lockedAt: null,
        });
        cancelledJobs += 1;
        continue;
      }

      await refreshJobCountersFromRecords(job.id);
      const latest = await getValidationJobById(job.organizationId, job.id);
      const finalStatus: ValidationJobStatus =
        latest && latest.unavailableCount > 0
          ? 'PARTIAL_FAILURE'
          : 'COMPLETED';

      await refreshJobCountersFromRecords(job.id, {
        status: finalStatus,
        phase: 'DONE',
        lockedAt: null,
        completedAt: new Date(),
        errorMessage:
          finalStatus === 'PARTIAL_FAILURE'
            ? `${latest?.unavailableCount ?? 0} record(s) could not reach bank verification and remain marked VERIFICATION_UNAVAILABLE.`
            : null,
      });

      await recordOrganizationAuditEvent({
        organizationId: job.organizationId,
        actorUserId: job.createdByUserId,
        actorRole: 'system',
        action: 'validation.job_completed',
        result: finalStatus === 'COMPLETED' ? 'success' : 'failure',
        targetType: 'validation_job',
        targetId: String(job.id),
        details: {
          jobCode: job.jobCode,
          finalStatus,
          totalRecords: latest?.totalRecords ?? 0,
          validCount: latest?.validCount ?? 0,
          failedCount: latest?.failedCount ?? 0,
          unavailableCount: latest?.unavailableCount ?? 0,
        },
      }).catch(() => undefined);

      completedJobs += 1;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Validation processing failed.';
      await refreshJobCountersFromRecords(job.id, {
        status: 'FAILED',
        lockedAt: null,
        errorMessage: msg,
      }).catch(() => undefined);

      await recordOrganizationAuditEvent({
        organizationId: job.organizationId,
        actorUserId: job.createdByUserId,
        actorRole: 'system',
        action: 'validation.job_failed',
        result: 'failure',
        targetType: 'validation_job',
        targetId: String(job.id),
        details: { jobCode: job.jobCode, error: msg },
      }).catch(() => undefined);

      failedJobs += 1;
    }

    if (options.specificJobId) {
      break;
    }
  }

  return {
    processedJobs,
    completedJobs,
    cancelledJobs,
    failedJobs,
  };
}

export function triggerBackgroundValidationJob(
  jobId: number,
  deps: ValidationServiceDeps = {},
): void {
  if (getServerEnv().nodeEnv === 'test' || process.env.VITEST === 'true') {
    return;
  }
  setImmediate(() => {
    void processValidationQueueBatch(
      { specificJobId: jobId, maxJobs: 1 },
      deps,
    ).catch(() => undefined);
  });
}

export async function editValidationRecordEntry(input: {
  organizationId: number;
  jobId: number;
  recordId: number;
  userId: number;
  actorRole: string;
  accountNumber?: string;
  accountName?: string;
  bankName?: string;
  bankCode?: string | null;
  reason?: string;
  forceOverride?: boolean;
  requestId?: string;
}): Promise<ValidationRecordItem> {
  const updated = await correctValidationRecord({
    organizationId: input.organizationId,
    jobId: input.jobId,
    recordId: input.recordId,
    editedByUserId: input.userId,
    accountNumber: input.accountNumber,
    accountName: input.accountName,
    bankName: input.bankName,
    bankCode: input.bankCode,
    reason: input.reason,
    forceOverride: input.forceOverride,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.record_corrected',
    result: 'success',
    targetType: 'validation_record',
    targetId: updated.id,
    details: {
      validationJobId: updated.validationJobId,
      rowNumber: updated.rowNumber,
      accountNumberMasked: updated.currentAccountNumberMasked,
      correctionCount: updated.correctionCount,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return updated;
}

export async function revalidateSingleValidationRecord(
  input: {
    organizationId: number;
    jobId: number;
    recordId: number;
    userId: number;
    actorRole: string;
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<ValidationRecordDetailBundle> {
  const job = await getValidationJobById(input.organizationId, input.jobId);
  if (!job) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (
    job.linkedSubmissionId &&
    (await isJobLockedBySubmission(Number(job.linkedSubmissionId)))
  ) {
    throw new ConflictError(
      'Records in a submitted or approved validation job cannot be revalidated unless rejected.',
    );
  }
  if (['QUEUED', 'PARSING', 'VALIDATING', 'REVALIDATING'].includes(job.status)) {
    throw new ConflictError(
      'Cannot revalidate single record while bulk job processing is active.',
    );
  }

  const rawRec = await getValidationRecordRaw(
    input.organizationId,
    input.jobId,
    input.recordId,
  );
  if (!rawRec) {
    throw new NotFoundError('Validation record was not found.');
  }

  const env = getServerEnv();
  const bankProvider =
    deps.bankProvider ?? resolveActiveBankVerificationProvider(job.providerMode);
  const rateLimiter = new ProviderRateLimiter(env.bankVerificationRateLimitPerSec);

  const [result] = await evaluateValidationBatch({
    organizationId: input.organizationId,
    providerMode: bankProvider.mode,
    nameMatchConfig: job.nameMatchConfig,
    records: [rawRec],
    bankProvider,
    rateLimiter,
    triggerType: 'SINGLE_REVALIDATION',
    triggeredByUserId: input.userId,
  });

  await applyValidationResultsChunk(input.jobId, input.organizationId, [result]);

  await refreshJobCountersFromRecords(input.jobId);
  const refreshedJob = await getValidationJobById(
    input.organizationId,
    input.jobId,
  );
  const nextJobStatus: ValidationJobStatus =
    refreshedJob && refreshedJob.unavailableCount > 0
      ? 'PARTIAL_FAILURE'
      : 'COMPLETED';
  await refreshJobCountersFromRecords(input.jobId, {
    status: nextJobStatus,
    lockedAt: null,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.record_revalidated',
    result: result.overallStatus === 'VALID' ? 'success' : 'failure',
    targetType: 'validation_record',
    targetId: String(input.recordId),
    details: {
      validationJobId: String(input.jobId),
      rowNumber: rawRec.rowNumber,
      overallStatus: result.overallStatus,
      verificationStatus: result.verificationStatus,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const bundle = await getValidationRecordDetailBundle(
    input.organizationId,
    input.jobId,
    input.recordId,
  );
  return bundle!;
}

export async function triggerBulkRevalidation(
  input: {
    organizationId: number;
    jobId: number;
    userId: number;
    actorRole: string;
    recordIds?: readonly number[];
    filter?: 'corrected' | 'failed' | 'unavailable' | 'all_unvalid';
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<{ queuedCount: number; job: ValidationJobRecord }> {
  const { queuedCount } = await markRecordsForBulkRevalidation({
    organizationId: input.organizationId,
    jobId: input.jobId,
    recordIds: input.recordIds,
    filter: input.filter,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.bulk_revalidation_started',
    result: 'success',
    targetType: 'validation_job',
    targetId: String(input.jobId),
    details: {
      queuedCount,
      filter: input.filter ?? 'custom',
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  triggerBackgroundValidationJob(input.jobId, deps);
  const job = await getValidationJobById(input.organizationId, input.jobId);
  return { queuedCount, job: job! };
}

export async function exportValidationJobResults(
  input: {
    organizationId: number;
    jobId: number;
    userId: number;
    actorRole: string;
    format: 'xlsx' | 'csv' | 'pdf';
    statusFilter?: ValidationRecordOverallStatus | 'ALL' | 'FAILED_OR_UNAVAILABLE';
    title?: string;
    processImmediately?: boolean;
    requestId?: string;
  },
  deps: ValidationServiceDeps = {},
): Promise<ExportJobRecord> {
  const job = await getValidationJobById(input.organizationId, input.jobId);
  if (!job) {
    throw new NotFoundError('Validation job was not found.');
  }

  const exportTitle =
    input.title?.trim() ||
    `${job.jobCode} Validation Report (${input.statusFilter ?? 'ALL'})`;

  const exportJob = await requestBackgroundExport({
    organizationId: input.organizationId,
    requestedByUserId: input.userId,
    actorRole: input.actorRole,
    sourceModuleId: 'm2-validation',
    resourceType: 'validation_job_records',
    format: input.format,
    title: exportTitle,
    filters: {
      validationJobId: Number(job.id),
      status: input.statusFilter ?? 'ALL',
      failOnEmpty: true,
    },
    formattingOptions: {
      orientation: 'landscape',
      includeSummary: true,
      includePageNumbers: true,
    },
    requestId: input.requestId,
  });

  await linkValidationExport({
    organizationId: input.organizationId,
    jobId: Number(job.id),
    exportJobId: Number(exportJob.id),
    format: input.format,
    createdByUserId: input.userId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.export_requested',
    result: 'success',
    targetType: 'validation_job',
    targetId: job.id,
    details: {
      exportJobId: exportJob.id,
      exportCode: exportJob.exportCode,
      format: input.format,
      statusFilter: input.statusFilter ?? 'ALL',
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.processImmediately) {
    await processExportQueueBatch({ storageProvider: deps.storageProvider });
  }

  return exportJob;
}

export async function submitValidationJobForApproval(input: {
  organizationId: number;
  jobId: number;
  userId: number;
  actorRole: string;
  title?: string;
  summary?: string;
  requestId?: string;
}): Promise<{
  job: ValidationJobRecord;
  submission: SubmissionDetailBundle;
}> {
  const job = await getValidationJobById(input.organizationId, input.jobId);
  if (!job) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (!['COMPLETED', 'PARTIAL_FAILURE'].includes(job.status)) {
    throw new ConflictError(
      'Validation job must finish processing before submitting for approval.',
    );
  }
  if (job.totalRecords === 0) {
    throw new ValidationError('Cannot submit an empty validation job.');
  }
  if (
    job.linkedSubmissionId &&
    (await isJobLockedBySubmission(Number(job.linkedSubmissionId)))
  ) {
    throw new ConflictError(
      'This validation job already has an active or approved submission.',
    );
  }

  const storedSource = await getStoredFileRawById(
    input.organizationId,
    Number(job.storedFileId),
  );
  const exports = await listValidationJobExports(
    input.organizationId,
    input.jobId,
  );
  const completedExportFiles: {
    fileId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
  }[] = [];

  for (const exp of exports) {
    if (exp.status === 'COMPLETED' && exp.outputFileId && exp.outputFileName) {
      const f = await getStoredFileRawById(
        input.organizationId,
        Number(exp.outputFileId),
      );
      if (f) {
        completedExportFiles.push({
          fileId: String(f.id),
          fileName: f.safeName,
          mimeType: f.mimeType,
          sizeBytes: Number(f.sizeBytes),
        });
      }
    }
  }

  const fileReferences = [
    ...(storedSource
      ? [
          {
            fileId: String(storedSource.id),
            fileName: storedSource.safeName,
            mimeType: storedSource.mimeType,
            sizeBytes: Number(storedSource.sizeBytes),
            checksumSha256: storedSource.checksumSha256,
          },
        ]
      : []),
    ...completedExportFiles,
  ];

  const title =
    input.title?.trim() || `${job.jobCode}: ${job.fileName}`.slice(0, 140);
  const summary =
    input.summary?.trim() ||
    `Validated ${job.totalRecords} account records (${job.validCount} valid, ${job.failedCount} failed, ${job.unavailableCount} unavailable).`;

  const payloadSnapshot: Record<string, unknown> = {
    validationJobId: job.id,
    jobCode: job.jobCode,
    datasetName: job.fileName,
    sheetName: job.sheetName,
    providerMode: job.providerMode,
    rulesChecked: ['format', 'duplicate', 'bank_existence', 'name_match'],
    totalRecords: job.totalRecords,
    passCount: job.validCount,
    failedCount: job.failedCount,
    unavailableCount: job.unavailableCount,
    duplicateCount: job.duplicateCount,
    completedAt: job.completedAt,
  };

  const submissionRecord =
    job.linkedSubmissionId &&
    (job.linkedSubmissionStatus === 'REJECTED' ||
      job.linkedSubmissionStatus === 'WITHDRAWN')
      ? await resubmitRejectedSubmission({
          organizationId: input.organizationId,
          submissionId: Number(job.linkedSubmissionId),
          title,
          summary,
          payload: payloadSnapshot,
          fileReferences,
          changeNotes:
            input.summary?.trim() ||
            `Resubmitted validation job ${job.jobCode} (${job.validCount} valid, ${job.failedCount} failed).`,
          actorUserId: input.userId,
          actorRole: input.actorRole as PlatformRole,
          requestId: input.requestId,
        })
      : await createOrSaveSubmission({
          organizationId: input.organizationId,
          submissionType: 'validation_report',
          title,
          summary,
          sourceRecordRef: job.jobCode,
          payload: payloadSnapshot,
          fileReferences,
          action: 'submit',
          idempotencyKey: `val-job-${job.id}-v${job.totalRecords}-${job.validCount}-${job.failedCount}`,
          actorUserId: input.userId,
          actorRole: input.actorRole as PlatformRole,
          requestId: input.requestId,
        });

  await setValidationJobLinkedSubmission(
    input.organizationId,
    input.jobId,
    Number(submissionRecord.id),
  );

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.submitted_for_approval',
    result: 'success',
    targetType: 'validation_job',
    targetId: job.id,
    details: {
      jobCode: job.jobCode,
      submissionId: submissionRecord.id,
      version: submissionRecord.currentVersion,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const updatedJob = await getValidationJobById(
    input.organizationId,
    input.jobId,
  );
  const canReviewAllOrg =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  const bundle = await getSubmissionDetailBundle({
    organizationId: input.organizationId,
    submissionId: Number(submissionRecord.id),
    actorUserId: input.userId,
    canReviewAllOrg,
    centralServerConfigured: getActiveCentralServerTransport().isConfigured(),
  });

  return {
    job: updatedJob!,
    submission: bundle!,
  };
}

export function startValidationScheduler(): void {
  if (validationSchedulerHandle) {
    return;
  }
  const env = getServerEnv();
  if (!env.isDatabaseConfigured || env.nodeEnv === 'test') {
    return;
  }

  const logger = createLogger('validation-worker', env.logLevel);
  validationSchedulerHandle = setInterval(() => {
    if (validationCycleInProgress) {
      return;
    }
    validationCycleInProgress = true;
    processValidationQueueBatch({ maxJobs: 2, minQueueAgeMs: 45_000 })
      .then((res) => {
        if (res.processedJobs > 0) {
          logger.info('Validation background batch completed', res);
        }
      })
      .catch((err) => {
        logger.warn('Validation background batch failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        validationCycleInProgress = false;
      });
  }, 30_000);
  validationSchedulerHandle.unref();
}

export async function deleteValidationJobAndFile(input: {
  organizationId: number;
  jobId: number;
  userId: number;
  actorRole: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string;
}): Promise<{
  deletedJobId: string;
  jobCode: string;
  fileName: string;
  deletedStoredFile: boolean;
}> {
  const existing = await getValidationJobById(input.organizationId, input.jobId);
  if (!existing) {
    throw new NotFoundError('Validation job was not found.');
  }

  if (
    existing.linkedSubmissionId &&
    (await isJobLockedBySubmission(Number(existing.linkedSubmissionId)))
  ) {
    throw new ConflictError(
      'Cannot delete a validation file that is linked to an active or approved submission.',
    );
  }

  const removed = await deleteValidationJobById(
    input.organizationId,
    input.jobId,
  );
  if (!removed) {
    throw new NotFoundError('Validation job was not found.');
  }

  let deletedStoredFile = false;
  if (removed.remainingJobsForFile === 0 && removed.storedFileId > 0) {
    try {
      await performFileLifecycleTransition({
        organizationId: input.organizationId,
        fileId: removed.storedFileId,
        action: 'delete',
        actorUserId: input.userId,
        actorRole: input.actorRole,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        requestId: input.requestId,
      });
      deletedStoredFile = true;
    } catch {
      // Stored file may already be deleted or archived
    }
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'validation.job_deleted',
    result: 'success',
    targetType: 'validation_job',
    targetId: String(removed.jobId),
    details: {
      jobCode: removed.jobCode,
      fileName: removed.fileName,
      storedFileId: removed.storedFileId,
      deletedStoredFile,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    deletedJobId: String(removed.jobId),
    jobCode: removed.jobCode,
    fileName: removed.fileName,
    deletedStoredFile,
  };
}

export {
  BANK_DIRECTORY,
  getValidationJobById,
  getValidationRecordDetailBundle,
  listValidationJobExports,
  listValidationJobsPaginated,
  listValidationRecordsPaginated,
};
