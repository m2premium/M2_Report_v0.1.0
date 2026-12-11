import { eq } from 'drizzle-orm';
import {
  claimNextEligibleBackgroundJob,
  countActiveInFlightBackgroundJobs,
  enqueuePersistentBackgroundJob,
  getBackgroundJobRecordById,
  handleBackgroundJobExecutionFailure,
  isBackgroundJobCancellationRequested,
  listBackgroundJobsPaginated,
  markBackgroundJobCancelled,
  markBackgroundJobCompleted,
  recoverInterruptedBackgroundJobs,
  requestBackgroundJobCancellation,
  requeueBackgroundJob,
  updateBackgroundJobProgress,
} from '../../db/backgroundJobRepository.ts';
import { db } from '../../db/index.ts';
import {
  markReportRunCompleted,
  markReportRunFailed,
} from '../../db/reportingRepository.ts';
import { users } from '../../db/schema.ts';
import { getExportJobById } from '../../db/storageRepository.ts';
import { getValidationJobById } from '../../db/validationRepository.ts';
import type {
  BackgroundJobDescriptor,
  BackgroundJobDispatcher,
  JobStatus,
  PaginatedResult,
} from '../../shared/types/common.ts';
import type { ReportFilterInput } from '../../shared/types/reporting.ts';
import type {
  BackgroundJobQueueSummary,
  BackgroundJobRecord,
  BackgroundJobStatus,
  BackgroundJobType,
  BatchSyncItemInput,
} from '../../shared/types/syncJobs.ts';
import type {
  ExportResourceType,
  ExportSourceModuleId,
  PdfFormattingOptions,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { syncCollectedRecordFromClient } from './collectService.ts';
import { auditLogger } from './platformServices.ts';
import { executeUnifiedReport } from './reportingService.ts';
import {
  processExportQueueBatch,
  requestBackgroundExport,
  runStorageAndExportMaintenanceCycle,
} from './storageService.ts';
import { processPendingForwardingJobs } from './submissionWorkflowService.ts';
import { processValidationQueueBatch } from './validationService.ts';

const DEFAULT_MAX_CONCURRENT_JOBS = 2;
let activeWorkers = 0;
let workerLoopScheduled = false;
let schedulerIntervalHandle: ReturnType<typeof setInterval> | null = null;

function toFoundationJobDescriptor<TPayload extends Record<string, unknown>>(
  record: BackgroundJobRecord,
): BackgroundJobDescriptor<TPayload> {
  return {
    id: record.id,
    organizationId: record.organizationId,
    moduleId: record.moduleId,
    jobType: record.jobType,
    status: record.status.toLowerCase() as JobStatus,
    payload: record.payload as TPayload,
    createdByUserId: record.createdByUserId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class DatabaseBackgroundJobDispatcher implements BackgroundJobDispatcher {
  public async enqueue<TPayload extends Record<string, unknown>>(input: {
    organizationId: string | null;
    moduleId: string;
    jobType: string;
    payload: TPayload;
    createdByUserId: string;
  }): Promise<BackgroundJobDescriptor<TPayload>> {
    const orgId = input.organizationId ? Number(input.organizationId) : null;
    const creatorId = Number(input.createdByUserId);
    const { job } = await enqueuePersistentBackgroundJob({
      organizationId: orgId,
      moduleId: input.moduleId,
      jobType: input.jobType,
      payload: input.payload,
      createdByUserId: creatorId,
    });
    triggerBackgroundJobScheduler();
    return toFoundationJobDescriptor<TPayload>(job);
  }

  public async getJobStatus(
    organizationId: string | null,
    jobId: string,
  ): Promise<BackgroundJobDescriptor | null> {
    const numId = Number(jobId);
    if (!Number.isInteger(numId) || numId <= 0) {
      return null;
    }
    const job = await getBackgroundJobRecordById(numId);
    if (!job) {
      return null;
    }
    if (organizationId !== null && job.organizationId !== organizationId) {
      return null;
    }
    return toFoundationJobDescriptor(job);
  }
}

export const persistentBackgroundJobDispatcher =
  new DatabaseBackgroundJobDispatcher();

async function resolveCreatorRole(userId: number): Promise<PlatformRole> {
  const [row] = await db
    .select({ platformRole: users.platformRole })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (
    row?.platformRole === 'super_admin' ||
    row?.platformRole === 'org_admin' ||
    row?.platformRole === 'org_user'
  ) {
    return row.platformRole;
  }
  return 'org_user';
}

async function checkCancelledOrThrow(jobId: number): Promise<void> {
  if (await isBackgroundJobCancellationRequested(jobId)) {
    throw new Error('JOB_CANCELLED_BY_OPERATOR');
  }
}

async function executeClaimedBackgroundJob(
  job: BackgroundJobRecord,
): Promise<void> {
  const jobId = Number(job.id);
  const organizationId =
    job.organizationId !== null ? Number(job.organizationId) : null;
  const createdByUserId = Number(job.createdByUserId);

  await auditLogger
    .record({
      organizationId: job.organizationId,
      actorUserId: job.createdByUserId,
      actorRole: 'system',
      action: 'job.started',
      resourceType: 'background_job',
      resourceId: job.id,
      metadata: { jobCode: job.jobCode, jobType: job.jobType, attempt: job.retryCount + 1 },
    })
    .catch(() => undefined);

  try {
    await checkCancelledOrThrow(jobId);

    if (job.jobType === 'report.generate') {
      const filters = (job.payload.filters ?? {}) as ReportFilterInput;
      const actorRole =
        (job.payload.actorRole as PlatformRole | undefined) ??
        (await resolveCreatorRole(createdByUserId));
      const existingRunId =
        typeof job.payload.existingRunId === 'number'
          ? job.payload.existingRunId
          : typeof job.payload.existingRunId === 'string'
            ? Number(job.payload.existingRunId)
            : null;

      await updateBackgroundJobProgress(jobId, {
        progressPercent: 25,
        progressMessage: 'Aggregating report dataset...',
      });
      await checkCancelledOrThrow(jobId);

      const reportResult = await executeUnifiedReport({
        actorRole,
        actorUserId: createdByUserId,
        tenantOrganizationId: organizationId,
        filters: { ...filters, asyncBackground: false },
      });

      if (existingRunId && Number.isInteger(existingRunId) && existingRunId > 0) {
        await markReportRunCompleted({
          runId: existingRunId,
          rowCount: reportResult.totalRows,
          executionMs: reportResult.executionMs,
          resultSnapshot: {
            ...reportResult,
            runId: String(existingRunId),
          },
        }).catch(() => undefined);
      }

      await markBackgroundJobCompleted(jobId, {
        progressMessage: `Report generated (${reportResult.totalRows} row(s))`,
        processedItems: reportResult.totalRows,
        totalItems: reportResult.totalRows,
        resultRefType: 'report_run',
        resultRefId: existingRunId ? String(existingRunId) : reportResult.runId,
        resultSummary: {
          runCode: reportResult.runCode,
          category: reportResult.category,
          totalRows: reportResult.totalRows,
          executionMs: reportResult.executionMs,
        },
      });
    } else if (job.jobType === 'export.generate') {
      if (organizationId === null) {
        throw new Error('Export jobs require a valid organization context.');
      }
      const actorRole =
        (job.payload.actorRole as PlatformRole | undefined) ??
        (await resolveCreatorRole(createdByUserId));

      let exportJobId =
        typeof job.payload.exportJobId === 'number'
          ? job.payload.exportJobId
          : typeof job.payload.exportJobId === 'string'
            ? Number(job.payload.exportJobId)
            : null;

      await updateBackgroundJobProgress(jobId, {
        progressPercent: 20,
        progressMessage: 'Preparing export workbook/PDF...',
      });
      await checkCancelledOrThrow(jobId);

      if (!exportJobId) {
        const sourceModuleId =
          (job.payload.sourceModuleId as ExportSourceModuleId) ?? 'm2-reporting';
        const resourceType =
          (job.payload.resourceType as ExportResourceType) ?? 'unified_report';
        const format =
          (job.payload.format as 'xlsx' | 'csv' | 'pdf') ?? 'csv';
        const title =
          typeof job.payload.title === 'string' && job.payload.title.trim().length >= 3
            ? job.payload.title.trim()
            : `M2 Background Export (${new Date().toISOString().slice(0, 10)})`;

        const createdExport = await requestBackgroundExport({
          organizationId,
          requestedByUserId: createdByUserId,
          actorRole,
          sourceModuleId,
          resourceType,
          format,
          title,
          filters: (job.payload.filters as Record<string, unknown>) ?? {},
          formattingOptions:
            (job.payload.formattingOptions as PdfFormattingOptions) ?? undefined,
        });
        exportJobId = Number(createdExport.id);
      }

      await updateBackgroundJobProgress(jobId, {
        progressPercent: 55,
        progressMessage: 'Generating and storing export file...',
      });
      await checkCancelledOrThrow(jobId);

      await processExportQueueBatch();
      const exportRecord = await getExportJobById(organizationId, exportJobId);
      if (!exportRecord) {
        throw new Error('Linked export job record was not found after processing.');
      }
      if (exportRecord.status === 'FAILED') {
        throw new Error(exportRecord.errorMessage ?? 'Export generation failed.');
      }
      if (exportRecord.status !== 'COMPLETED') {
        throw new Error(
          `Export job remained in unexpected state: ${exportRecord.status}`,
        );
      }

      await markBackgroundJobCompleted(jobId, {
        progressMessage: `Export completed (${exportRecord.rowCount ?? 0} row(s))`,
        processedItems: exportRecord.rowCount ?? 0,
        totalItems: exportRecord.rowCount ?? 0,
        resultRefType: 'export_job',
        resultRefId: exportRecord.id,
        outputFileId: exportRecord.outputFileId
          ? Number(exportRecord.outputFileId)
          : null,
        resultSummary: {
          exportCode: exportRecord.exportCode,
          format: exportRecord.format,
          rowCount: exportRecord.rowCount,
          outputFileId: exportRecord.outputFileId,
          outputFileName: exportRecord.outputFileName ?? null,
        },
      });
    } else if (job.jobType === 'validation.process') {
      if (organizationId === null) {
        throw new Error('Validation jobs require an organization context.');
      }
      const validationJobId =
        typeof job.payload.validationJobId === 'number'
          ? job.payload.validationJobId
          : typeof job.payload.validationJobId === 'string'
            ? Number(job.payload.validationJobId)
            : null;

      await updateBackgroundJobProgress(jobId, {
        progressPercent: 30,
        progressMessage: 'Running bank & format validation batch...',
      });
      await checkCancelledOrThrow(jobId);

      const batch = await processValidationQueueBatch({ maxJobs: 5 });

      let targetDetail: Awaited<ReturnType<typeof getValidationJobById>> | null = null;
      if (validationJobId && Number.isInteger(validationJobId)) {
        targetDetail = await getValidationJobById(organizationId, validationJobId);
        if (!targetDetail) {
          throw new Error(`Validation job #${validationJobId} was not found.`);
        }
      }

      await markBackgroundJobCompleted(jobId, {
        progressMessage: targetDetail
          ? `Validation job ${targetDetail.jobCode} (${targetDetail.status})`
          : `Processed ${batch.processedJobs} queued validation job(s)`,
        processedItems: targetDetail?.processedRecords ?? batch.processedJobs,
        totalItems: targetDetail?.totalRecords ?? batch.processedJobs,
        resultRefType: targetDetail ? 'validation_job' : 'validation_batch',
        resultRefId: targetDetail ? targetDetail.id : null,
        resultSummary: targetDetail
          ? {
              jobCode: targetDetail.jobCode,
              status: targetDetail.status,
              validCount: targetDetail.validCount,
              failedCount: targetDetail.failedCount,
            }
          : {
              processedJobs: batch.processedJobs,
              completedJobs: batch.completedJobs,
              failedJobs: batch.failedJobs,
            },
      });
    } else if (job.jobType === 'submission.forward') {
      const specificJobId =
        typeof job.payload.forwardingJobId === 'number'
          ? job.payload.forwardingJobId
          : typeof job.payload.forwardingJobId === 'string'
            ? Number(job.payload.forwardingJobId)
            : undefined;
      const limit =
        typeof job.payload.limit === 'number' ? job.payload.limit : 10;

      await updateBackgroundJobProgress(jobId, {
        progressPercent: 35,
        progressMessage: 'Forwarding approved submissions to Central Server...',
      });
      await checkCancelledOrThrow(jobId);

      const fwdResult = await processPendingForwardingJobs({
        specificJobId,
        limit,
      });
      const succeededCount = fwdResult.results.filter(
        (r) => r.outcome === 'SUCCEEDED',
      ).length;
      const failedCount = fwdResult.results.filter(
        (r) => r.outcome !== 'SUCCEEDED',
      ).length;

      await markBackgroundJobCompleted(jobId, {
        progressMessage: `Forwarding processed (${succeededCount} succeeded, ${failedCount} failed)`,
        processedItems: fwdResult.processedCount,
        totalItems: fwdResult.processedCount,
        resultRefType: 'forwarding_batch',
        resultRefId: specificJobId ? String(specificJobId) : null,
        resultSummary: {
          processedCount: fwdResult.processedCount,
          succeededCount,
          failedCount,
          results: fwdResult.results,
        },
      });
    } else if (job.jobType === 'collect.sync_batch') {
      if (organizationId === null) {
        throw new Error('Collect batch sync requires an organization context.');
      }
      const actorRole =
        (job.payload.actorRole as PlatformRole | undefined) ??
        (await resolveCreatorRole(createdByUserId));
      const items = Array.isArray(job.payload.items)
        ? (job.payload.items as BatchSyncItemInput[])
        : [];

      const totalItems = items.length;
      let synced = 0;
      let deduplicated = 0;
      let conflicts = 0;
      let validationFailed = 0;
      let failed = 0;

      for (let i = 0; i < totalItems; i += 1) {
        await checkCancelledOrThrow(jobId);
        const item = items[i];
        try {
          const outcome = await syncCollectedRecordFromClient({
            organizationId,
            actorUserId: createdByUserId,
            actorRole,
            formId: item.formId,
            formVersionId: item.formVersionId,
            clientSubmissionId: item.clientSubmissionId,
            idempotencyKey: item.idempotencyKey,
            operationId: item.operationId,
            operationType: item.operationType,
            payloadRef: item.payloadRef,
            title: item.title,
            rootAnswers: item.rootAnswers,
            repeatEntries: item.repeatEntries.map((entry) => ({
              ...entry,
              parentEntryKey: entry.parentEntryKey ?? null,
            })),
            attachments: item.attachments,
            gps: item.gps,
            clientCreatedAt: item.clientCreatedAt,
            clientUpdatedAt: item.clientUpdatedAt,
            attemptNumber: item.attemptNumber,
            strictVersionCheck: item.strictVersionCheck,
            conflictResolution: item.conflictResolution,
          });
          if (outcome.outcome === 'SYNCED') synced += 1;
          else if (outcome.outcome === 'DEDUPLICATED') deduplicated += 1;
          else if (outcome.outcome === 'CONFLICT') conflicts += 1;
          else validationFailed += 1;
        } catch {
          failed += 1;
        }

        const pct = Math.min(95, Math.round(((i + 1) / Math.max(1, totalItems)) * 90) + 5);
        await updateBackgroundJobProgress(jobId, {
          progressPercent: pct,
          progressMessage: `Processed ${i + 1} of ${totalItems} queued Collect record(s)`,
          processedItems: i + 1,
          totalItems,
        });
      }

      await markBackgroundJobCompleted(jobId, {
        progressMessage:
          totalItems > 0
            ? `Synced batch complete (${synced + deduplicated}/${totalItems} ok)`
            : 'Verified Collect sync state',
        processedItems: totalItems,
        totalItems,
        resultRefType: 'collect_sync_batch',
        resultRefId: job.jobCode,
        resultSummary: {
          totalItems,
          synced,
          deduplicated,
          conflicts,
          validationFailed,
          failed,
        },
      });
    } else if (job.jobType === 'storage.cleanup') {
      await updateBackgroundJobProgress(jobId, {
        progressPercent: 40,
        progressMessage: 'Purging expired upload sessions and exports...',
      });
      await checkCancelledOrThrow(jobId);

      const maintenance = await runStorageAndExportMaintenanceCycle();

      await markBackgroundJobCompleted(jobId, {
        progressMessage: `Cleanup finished (${maintenance.expiredUploadSessions} expired upload(s), ${maintenance.expiredExports} expired export(s), ${maintenance.exportsProcessed} export(s) processed)`,
        processedItems:
          maintenance.expiredUploadSessions +
          maintenance.expiredExports +
          maintenance.exportsProcessed,
        totalItems:
          maintenance.expiredUploadSessions +
          maintenance.expiredExports +
          maintenance.exportsProcessed,
        resultRefType: 'storage_maintenance',
        resultRefId: job.jobCode,
        resultSummary: maintenance,
      });
    } else {
      throw new Error(`Unsupported background job type: ${job.jobType}`);
    }

    await auditLogger
      .record({
        organizationId: job.organizationId,
        actorUserId: job.createdByUserId,
        actorRole: 'system',
        action: 'job.completed',
        resourceType: 'background_job',
        resourceId: job.id,
        metadata: { jobCode: job.jobCode, jobType: job.jobType },
      })
      .catch(() => undefined);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Background job execution failed.';

    if (message === 'JOB_CANCELLED_BY_OPERATOR') {
      await markBackgroundJobCancelled(jobId, 'Cancelled during execution');
      await auditLogger
        .record({
          organizationId: job.organizationId,
          actorUserId: job.createdByUserId,
          actorRole: 'system',
          action: 'job.cancelled',
          resourceType: 'background_job',
          resourceId: job.id,
          metadata: { jobCode: job.jobCode, jobType: job.jobType },
        })
        .catch(() => undefined);
      return;
    }

    const handled = await handleBackgroundJobExecutionFailure(jobId, message);
    if (
      handled.outcome === 'FAILED' &&
      job.jobType === 'report.generate' &&
      job.payload.existingRunId
    ) {
      await markReportRunFailed({
        runId: Number(job.payload.existingRunId),
        executionMs: 1,
        errorMessage: message,
      }).catch(() => undefined);
    }

    await auditLogger
      .record({
        organizationId: job.organizationId,
        actorUserId: job.createdByUserId,
        actorRole: 'system',
        action: 'job.failed',
        resourceType: 'background_job',
        resourceId: job.id,
        metadata: {
          jobCode: job.jobCode,
          jobType: job.jobType,
          error: message,
          outcome: handled.outcome,
        },
      })
      .catch(() => undefined);
  }
}

export async function processBackgroundJobBatch(options?: {
  specificJobId?: number;
  maxJobs?: number;
}): Promise<{ processedCount: number; activeConcurrent: number }> {
  const maxJobs = Math.max(1, options?.maxJobs ?? DEFAULT_MAX_CONCURRENT_JOBS);
  let processedCount = 0;

  while (activeWorkers < DEFAULT_MAX_CONCURRENT_JOBS && processedCount < maxJobs) {
    const claimed = await claimNextEligibleBackgroundJob({
      specificJobId: options?.specificJobId,
    });
    if (!claimed) {
      break;
    }
    processedCount += 1;
    activeWorkers += 1;
    try {
      await executeClaimedBackgroundJob(claimed);
    } finally {
      activeWorkers = Math.max(0, activeWorkers - 1);
    }
    if (options?.specificJobId) {
      break;
    }
  }

  return {
    processedCount,
    activeConcurrent: activeWorkers,
  };
}

export function triggerBackgroundJobScheduler(specificJobId?: number): void {
  if (workerLoopScheduled && !specificJobId) {
    return;
  }
  workerLoopScheduled = true;
  setImmediate(async () => {
    workerLoopScheduled = false;
    try {
      await processBackgroundJobBatch({
        specificJobId,
        maxJobs: DEFAULT_MAX_CONCURRENT_JOBS,
      });
    } catch {
      // Errors recorded on job row
    }
  });
}

export async function recoverJobsOnStartup(): Promise<{
  recoveredJobIds: number[];
}> {
  const result = await recoverInterruptedBackgroundJobs();
  for (const jobId of result.recoveredJobIds) {
    const job = await getBackgroundJobRecordById(jobId).catch(() => null);
    await auditLogger
      .record({
        organizationId: job?.organizationId ?? null,
        actorUserId: job?.createdByUserId ?? null,
        actorRole: 'system',
        action: 'job.recovered',
        resourceType: 'background_job',
        resourceId: String(jobId),
        metadata: { jobCode: job?.jobCode ?? null, reason: 'startup_recovery' },
      })
      .catch(() => undefined);
  }
  if (result.recoveredJobIds.length > 0) {
    triggerBackgroundJobScheduler();
  }
  return result;
}

export function startBackgroundJobScheduler(): void {
  if (schedulerIntervalHandle) {
    return;
  }
  const env = getServerEnv();
  if (!env.isDatabaseConfigured || env.nodeEnv === 'test') {
    return;
  }

  void recoverJobsOnStartup().catch(() => undefined);

  schedulerIntervalHandle = setInterval(() => {
    void (async () => {
      try {
        const staleCutoff = new Date(Date.now() - 15 * 60 * 1000);
        await recoverInterruptedBackgroundJobs(staleCutoff);
        await processBackgroundJobBatch({ maxJobs: DEFAULT_MAX_CONCURRENT_JOBS });
      } catch {
        // Non-fatal periodic sweep failure
      }
    })();
  }, 5_000);
  schedulerIntervalHandle.unref();
}

export async function enqueueJobForActor(input: {
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
  jobType: BackgroundJobType;
  payload: Record<string, unknown>;
  priority?: number;
  maxRetries?: number;
  idempotencyKey?: string | null;
  processImmediately?: boolean;
  requestId?: string;
}): Promise<{ job: BackgroundJobRecord; deduplicated: boolean }> {
  if (input.jobType === 'storage.cleanup' && input.actorRole === 'org_user') {
    throw new AuthorizationError(
      'Only administrators can schedule storage cleanup jobs.',
    );
  }
  if (input.jobType === 'submission.forward' && input.actorRole === 'org_user') {
    throw new AuthorizationError(
      'Only administrators can trigger central server forwarding jobs.',
    );
  }
  if (input.actorRole !== 'super_admin' && input.organizationId === null) {
    throw new AuthorizationError(
      'An active organization workspace is required to queue background jobs.',
    );
  }

  const moduleMap: Record<BackgroundJobType, string> = {
    'report.generate': 'm2-reporting',
    'export.generate': 'm2-storage',
    'validation.process': 'm2-validation',
    'submission.forward': 'm2-approval',
    'collect.sync_batch': 'm2-collect',
    'storage.cleanup': 'm2-storage',
  };

  const payload = {
    ...input.payload,
    actorRole: input.actorRole,
  };

  const { job, deduplicated } = await enqueuePersistentBackgroundJob({
    organizationId: input.organizationId,
    moduleId: moduleMap[input.jobType],
    jobType: input.jobType,
    payload,
    createdByUserId: input.actorUserId,
    priority: input.priority,
    maxRetries: input.maxRetries,
    idempotencyKey: input.idempotencyKey,
  });

  if (!deduplicated) {
    await auditLogger
      .record({
        organizationId: job.organizationId,
        actorUserId: String(input.actorUserId),
        actorRole: input.actorRole,
        action: 'job.enqueued',
        resourceType: 'background_job',
        resourceId: job.id,
        metadata: {
          jobCode: job.jobCode,
          jobType: job.jobType,
          priority: job.priority,
        },
        requestId: input.requestId,
      })
      .catch(() => undefined);
  }

  if (input.processImmediately) {
    await processBackgroundJobBatch({ specificJobId: Number(job.id), maxJobs: 1 });
    const refreshed = await getBackgroundJobRecordById(Number(job.id));
    return { job: refreshed ?? job, deduplicated };
  }

  triggerBackgroundJobScheduler(Number(job.id));
  return { job, deduplicated };
}

function assertActorCanAccessJob(input: {
  job: BackgroundJobRecord;
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
}): void {
  if (input.actorRole === 'super_admin') {
    return;
  }
  if (
    input.organizationId === null ||
    input.job.organizationId !== String(input.organizationId)
  ) {
    throw new AuthorizationError(
      'You do not have access to background jobs from another organization.',
    );
  }
  if (
    input.actorRole === 'org_user' &&
    input.job.createdByUserId !== String(input.actorUserId)
  ) {
    throw new AuthorizationError(
      'Users can only monitor or control their own background jobs.',
    );
  }
}

export async function getJobDetailForActor(input: {
  jobId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
}): Promise<BackgroundJobRecord> {
  const job = await getBackgroundJobRecordById(input.jobId);
  if (!job) {
    throw new NotFoundError('Background job was not found.');
  }
  assertActorCanAccessJob({
    job,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    organizationId: input.organizationId,
  });
  return job;
}

export async function listJobsForActor(input: {
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
  filterOrganizationId?: number | null;
  status?: BackgroundJobStatus;
  jobType?: string;
  page: number;
  limit: number;
}): Promise<{
  pageData: PaginatedResult<BackgroundJobRecord>;
  summary: BackgroundJobQueueSummary;
}> {
  return listBackgroundJobsPaginated(input);
}

export async function cancelJobForActor(input: {
  jobId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
  requestId?: string;
}): Promise<BackgroundJobRecord> {
  const existing = await getJobDetailForActor(input);
  const res = await requestBackgroundJobCancellation(Number(existing.id));
  if (res.mode === 'NOT_CANCELLABLE') {
    throw new ConflictError(
      `Cannot cancel a background job in "${existing.status}" state.`,
    );
  }
  await auditLogger
    .record({
      organizationId: existing.organizationId,
      actorUserId: String(input.actorUserId),
      actorRole: input.actorRole,
      action: 'job.cancelled',
      resourceType: 'background_job',
      resourceId: existing.id,
      metadata: { jobCode: existing.jobCode, mode: res.mode },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return res.job ?? existing;
}

export async function retryJobForActor(input: {
  jobId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
  processImmediately?: boolean;
  requestId?: string;
}): Promise<BackgroundJobRecord> {
  const existing = await getJobDetailForActor(input);
  let requeued: BackgroundJobRecord | null;
  try {
    requeued = await requeueBackgroundJob(Number(existing.id));
  } catch (err) {
    if (err instanceof Error && err.message === 'JOB_NOT_REQUEUEABLE') {
      throw new ValidationError(
        'Only FAILED or CANCELLED background jobs can be retried.',
      );
    }
    throw err;
  }
  if (!requeued) {
    throw new NotFoundError('Background job was not found.');
  }

  await auditLogger
    .record({
      organizationId: requeued.organizationId,
      actorUserId: String(input.actorUserId),
      actorRole: input.actorRole,
      action: 'job.retried',
      resourceType: 'background_job',
      resourceId: requeued.id,
      metadata: { jobCode: requeued.jobCode },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  if (input.processImmediately) {
    await processBackgroundJobBatch({
      specificJobId: Number(requeued.id),
      maxJobs: 1,
    });
    return (await getBackgroundJobRecordById(Number(requeued.id))) ?? requeued;
  }

  triggerBackgroundJobScheduler(Number(requeued.id));
  return requeued;
}

export { countActiveInFlightBackgroundJobs };
