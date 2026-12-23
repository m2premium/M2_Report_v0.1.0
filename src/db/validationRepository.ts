import crypto from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import { db } from './index.ts';
import {
  bankVerificationCache,
  exportJobs,
  storedFiles,
  submissions,
  users,
  validationColumnMappings,
  validationExportRefs,
  validationJobs,
  validationRecordCorrections,
  validationRecordHistory,
  validationRecords,
} from './schema.ts';
import type { PaginatedResult } from '../shared/types/common.ts';
import type {
  BankVerificationProviderMode,
  ExportJobRecord,
  ExportJobStatus,
  ExportResourceType,
  ExportSourceModuleId,
  NameMatchConfig,
  SubmissionStatus,
  ValidationColumnMappingConfig,
  ValidationCorrectionStatus,
  ValidationFormatStatus,
  ValidationJobPhase,
  ValidationJobRecord,
  ValidationJobStatus,
  ValidationRecordCorrectionItem,
  ValidationRecordDetailBundle,
  ValidationRecordHistoryItem,
  ValidationRecordItem,
  ValidationRecordOverallStatus,
  ValidationVerificationStatus,
} from '../shared/types/tenant.ts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../server/errors/AppError.ts';
import type { ParsedValidationRowChunkItem } from '../server/services/workbookParser.ts';
import {
  encryptAccountNumber,
  hashAccountNumber,
  maskAccountNumber,
} from '../server/services/validationSecurity.ts';

const ACTIVE_SUBMISSION_LOCK_STATUSES: readonly SubmissionStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'FORWARDING',
  'FORWARDED',
  'FORWARD_FAILED',
];

function generateValidationJobCode(): string {
  return `VAL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function mapValidationRecordRow(
  row: typeof validationRecords.$inferSelect,
): ValidationRecordItem {
  return {
    id: String(row.id),
    validationJobId: String(row.validationJobId),
    organizationId: String(row.organizationId),
    rowNumber: row.rowNumber,
    originalAccountNumberMasked: row.originalAccountNumberMasked,
    originalAccountName: row.originalAccountName,
    originalBankName: row.originalBankName,
    originalBankCode: row.originalBankCode,
    originalRowData: row.originalRowData ?? {},
    currentAccountNumberMasked: row.currentAccountNumberMasked,
    currentAccountName: row.currentAccountName,
    currentBankName: row.currentBankName,
    currentBankCode: row.currentBankCode,
    overallStatus: row.overallStatus as ValidationRecordOverallStatus,
    formatStatus: row.formatStatus as ValidationFormatStatus,
    verificationStatus: row.verificationStatus as ValidationVerificationStatus,
    bankVerified: row.bankVerified,
    verifiedAccountName: row.verifiedAccountName,
    nameMatchScore: row.nameMatchScore,
    providerName: row.providerName,
    providerReference: row.providerReference,
    isDuplicate: row.isDuplicate,
    failureCode: row.failureCode,
    failureReason: row.failureReason,
    correctionStatus: row.correctionStatus as ValidationCorrectionStatus,
    correctionCount: row.correctionCount,
    requiresRevalidation: row.requiresRevalidation,
    lastValidatedAt: row.lastValidatedAt ? row.lastValidatedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function countActiveInFlightValidationJobs(): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(validationJobs)
    .where(
      inArray(validationJobs.status, [
        'QUEUED',
        'PARSING',
        'VALIDATING',
        'REVALIDATING',
      ]),
    );
  return Number(row?.value ?? 0);
}

export async function createValidationJobWithMapping(input: {
  organizationId: number;
  createdByUserId: number;
  storedFileId: number;
  fileName: string;
  sheetName: string;
  sheetIndex: number;
  providerMode: BankVerificationProviderMode;
  detectedHeaders: readonly string[];
  autoDetectedMap: Partial<ValidationColumnMappingConfig>;
  previewRows: readonly Record<string, string>[];
}): Promise<ValidationJobRecord> {
  const jobCode = generateValidationJobCode();

  const created = await db.transaction(async (tx) => {
    const [job] = await tx
      .insert(validationJobs)
      .values({
        jobCode,
        organizationId: input.organizationId,
        createdByUserId: input.createdByUserId,
        storedFileId: input.storedFileId,
        fileName: input.fileName,
        sheetName: input.sheetName,
        sheetIndex: input.sheetIndex,
        status: 'UPLOADED',
        phase: 'UPLOAD',
        providerMode: input.providerMode,
      })
      .returning();

    await tx.insert(validationColumnMappings).values({
      validationJobId: job.id,
      organizationId: input.organizationId,
      detectedHeaders: [...input.detectedHeaders],
      accountNumberColumn: input.autoDetectedMap.accountNumberColumn ?? '',
      accountNameColumn: input.autoDetectedMap.accountNameColumn ?? '',
      bankNameColumn: input.autoDetectedMap.bankNameColumn ?? '',
      bankCodeColumn: input.autoDetectedMap.bankCodeColumn ?? null,
      autoDetectedMap: input.autoDetectedMap,
      previewRows: [...input.previewRows],
    });

    return job;
  });

  const hydrated = await getValidationJobById(
    input.organizationId,
    created.id,
  );
  if (!hydrated) {
    throw new NotFoundError('Validation job could not be loaded.');
  }
  return hydrated;
}

export async function getValidationJobById(
  organizationId: number,
  jobId: number,
): Promise<ValidationJobRecord | null> {
  const [row] = await db
    .select({
      job: validationJobs,
      createdByEmail: users.email,
      linkedSubmissionStatus: submissions.status,
      mapping: validationColumnMappings,
    })
    .from(validationJobs)
    .leftJoin(users, eq(validationJobs.createdByUserId, users.id))
    .leftJoin(
      submissions,
      eq(validationJobs.linkedSubmissionId, submissions.id),
    )
    .leftJoin(
      validationColumnMappings,
      eq(validationColumnMappings.validationJobId, validationJobs.id),
    )
    .where(
      and(
        eq(validationJobs.organizationId, organizationId),
        eq(validationJobs.id, jobId),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const j = row.job;
  const m = row.mapping;

  return {
    id: String(j.id),
    jobCode: j.jobCode,
    organizationId: String(j.organizationId),
    createdByUserId: String(j.createdByUserId),
    createdByEmail: row.createdByEmail ?? null,
    storedFileId: String(j.storedFileId),
    fileName: j.fileName,
    sheetName: j.sheetName,
    sheetIndex: j.sheetIndex,
    status: j.status as ValidationJobStatus,
    phase: j.phase as ValidationJobPhase,
    providerMode: j.providerMode as BankVerificationProviderMode,
    nameMatchConfig: j.nameMatchConfig,
    totalRecords: j.totalRecords,
    processedRecords: j.processedRecords,
    validCount: j.validCount,
    failedCount: j.failedCount,
    pendingCount: j.pendingCount,
    unavailableCount: j.unavailableCount,
    duplicateCount: j.duplicateCount,
    cancellationRequested: j.cancellationRequested,
    errorMessage: j.errorMessage,
    linkedSubmissionId: j.linkedSubmissionId ? String(j.linkedSubmissionId) : null,
    linkedSubmissionStatus:
      (row.linkedSubmissionStatus as SubmissionStatus | null) ?? null,
    mapping: m
      ? {
          accountNumberColumn: m.accountNumberColumn,
          accountNameColumn: m.accountNameColumn,
          bankNameColumn: m.bankNameColumn,
          bankCodeColumn: m.bankCodeColumn,
          detectedHeaders: m.detectedHeaders,
          previewRows: m.previewRows,
          confirmedAt: m.confirmedAt ? m.confirmedAt.toISOString() : null,
        }
      : null,
    startedAt: j.startedAt ? j.startedAt.toISOString() : null,
    completedAt: j.completedAt ? j.completedAt.toISOString() : null,
    createdAt: j.createdAt.toISOString(),
    updatedAt: j.updatedAt.toISOString(),
  };
}

export async function listValidationJobsPaginated(input: {
  organizationId: number;
  page: number;
  limit: number;
  status?: ValidationJobStatus;
}): Promise<PaginatedResult<ValidationJobRecord>> {
  const offset = (input.page - 1) * input.limit;
  const conditions = [eq(validationJobs.organizationId, input.organizationId)];
  if (input.status) {
    conditions.push(eq(validationJobs.status, input.status));
  }

  const [{ total }] = await db
    .select({ total: count() })
    .from(validationJobs)
    .where(and(...conditions));

  const rows = await db
    .select({
      job: validationJobs,
      createdByEmail: users.email,
      linkedSubmissionStatus: submissions.status,
      mapping: validationColumnMappings,
    })
    .from(validationJobs)
    .leftJoin(users, eq(validationJobs.createdByUserId, users.id))
    .leftJoin(
      submissions,
      eq(validationJobs.linkedSubmissionId, submissions.id),
    )
    .leftJoin(
      validationColumnMappings,
      eq(validationColumnMappings.validationJobId, validationJobs.id),
    )
    .where(and(...conditions))
    .orderBy(desc(validationJobs.createdAt), desc(validationJobs.id))
    .limit(input.limit)
    .offset(offset);

  const items: ValidationJobRecord[] = rows.map((row) => ({
    id: String(row.job.id),
    jobCode: row.job.jobCode,
    organizationId: String(row.job.organizationId),
    createdByUserId: String(row.job.createdByUserId),
    createdByEmail: row.createdByEmail ?? null,
    storedFileId: String(row.job.storedFileId),
    fileName: row.job.fileName,
    sheetName: row.job.sheetName,
    sheetIndex: row.job.sheetIndex,
    status: row.job.status as ValidationJobStatus,
    phase: row.job.phase as ValidationJobPhase,
    providerMode: row.job.providerMode as BankVerificationProviderMode,
    nameMatchConfig: row.job.nameMatchConfig,
    totalRecords: row.job.totalRecords,
    processedRecords: row.job.processedRecords,
    validCount: row.job.validCount,
    failedCount: row.job.failedCount,
    pendingCount: row.job.pendingCount,
    unavailableCount: row.job.unavailableCount,
    duplicateCount: row.job.duplicateCount,
    cancellationRequested: row.job.cancellationRequested,
    errorMessage: row.job.errorMessage,
    linkedSubmissionId: row.job.linkedSubmissionId
      ? String(row.job.linkedSubmissionId)
      : null,
    linkedSubmissionStatus:
      (row.linkedSubmissionStatus as SubmissionStatus | null) ?? null,
    mapping: row.mapping
      ? {
          accountNumberColumn: row.mapping.accountNumberColumn,
          accountNameColumn: row.mapping.accountNameColumn,
          bankNameColumn: row.mapping.bankNameColumn,
          bankCodeColumn: row.mapping.bankCodeColumn,
          detectedHeaders: row.mapping.detectedHeaders,
          previewRows: row.mapping.previewRows,
          confirmedAt: row.mapping.confirmedAt
            ? row.mapping.confirmedAt.toISOString()
            : null,
        }
      : null,
    startedAt: row.job.startedAt ? row.job.startedAt.toISOString() : null,
    completedAt: row.job.completedAt
      ? row.job.completedAt.toISOString()
      : null,
    createdAt: row.job.createdAt.toISOString(),
    updatedAt: row.job.updatedAt.toISOString(),
  }));

  const totalNum = Number(total ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalNum / input.limit));
  return {
    items,
    total: totalNum,
    page: input.page,
    limit: input.limit,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function updateValidationJobSheetInspection(input: {
  organizationId: number;
  jobId: number;
  sheetIndex: number;
  sheetName: string;
  detectedHeaders: readonly string[];
  autoDetectedMap: Partial<ValidationColumnMappingConfig>;
  previewRows: readonly Record<string, string>[];
}): Promise<ValidationJobRecord> {
  const current = await getValidationJobById(input.organizationId, input.jobId);
  if (!current) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (!['UPLOADED', 'MAPPED'].includes(current.status)) {
    throw new ConflictError(
      'Cannot switch worksheet after validation processing has started.',
    );
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(validationJobs)
      .set({
        sheetIndex: input.sheetIndex,
        sheetName: input.sheetName,
        status: 'UPLOADED',
        phase: 'UPLOAD',
        updatedAt: now,
      })
      .where(
        and(
          eq(validationJobs.id, input.jobId),
          eq(validationJobs.organizationId, input.organizationId),
        ),
      );

    await tx
      .update(validationColumnMappings)
      .set({
        detectedHeaders: [...input.detectedHeaders],
        accountNumberColumn: input.autoDetectedMap.accountNumberColumn ?? '',
        accountNameColumn: input.autoDetectedMap.accountNameColumn ?? '',
        bankNameColumn: input.autoDetectedMap.bankNameColumn ?? '',
        bankCodeColumn: input.autoDetectedMap.bankCodeColumn ?? null,
        autoDetectedMap: input.autoDetectedMap,
        previewRows: [...input.previewRows],
        confirmedAt: null,
        confirmedByUserId: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(validationColumnMappings.validationJobId, input.jobId),
          eq(validationColumnMappings.organizationId, input.organizationId),
        ),
      );
  });

  return (await getValidationJobById(input.organizationId, input.jobId))!;
}

export async function saveValidationColumnMapping(input: {
  organizationId: number;
  jobId: number;
  userId: number;
  mapping: ValidationColumnMappingConfig;
  nameMatchConfig?: NameMatchConfig;
}): Promise<ValidationJobRecord> {
  const current = await getValidationJobById(input.organizationId, input.jobId);
  if (!current) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (!['UPLOADED', 'MAPPED'].includes(current.status)) {
    throw new ConflictError(
      'Column mapping cannot be altered after validation processing has started.',
    );
  }

  const headers = current.mapping?.detectedHeaders ?? [];
  const requiredCols = [
    input.mapping.accountNumberColumn,
    input.mapping.accountNameColumn,
    input.mapping.bankNameColumn,
  ];
  for (const col of requiredCols) {
    if (!col || !headers.includes(col)) {
      throw new ValidationError(
        `Mapped column "${col}" is not present in the selected worksheet headers.`,
      );
    }
  }
  if (
    input.mapping.bankCodeColumn &&
    !headers.includes(input.mapping.bankCodeColumn)
  ) {
    throw new ValidationError(
      `Mapped Bank Code column "${input.mapping.bankCodeColumn}" is not present in the selected worksheet headers.`,
    );
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(validationColumnMappings)
      .set({
        accountNumberColumn: input.mapping.accountNumberColumn,
        accountNameColumn: input.mapping.accountNameColumn,
        bankNameColumn: input.mapping.bankNameColumn,
        bankCodeColumn: input.mapping.bankCodeColumn ?? null,
        confirmedByUserId: input.userId,
        confirmedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(validationColumnMappings.validationJobId, input.jobId),
          eq(validationColumnMappings.organizationId, input.organizationId),
        ),
      );

    await tx
      .update(validationJobs)
      .set({
        status: 'MAPPED',
        phase: 'MAP',
        nameMatchConfig: input.nameMatchConfig ?? current.nameMatchConfig,
        updatedAt: now,
      })
      .where(
        and(
          eq(validationJobs.id, input.jobId),
          eq(validationJobs.organizationId, input.organizationId),
        ),
      );
  });

  return (await getValidationJobById(input.organizationId, input.jobId))!;
}

export async function enqueueValidationJobStart(
  organizationId: number,
  jobId: number,
): Promise<ValidationJobRecord> {
  const current = await getValidationJobById(organizationId, jobId);
  if (!current) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (!current.mapping?.confirmedAt) {
    throw new ValidationError(
      'Confirm the column mapping before starting validation.',
    );
  }
  if (['QUEUED', 'PARSING', 'VALIDATING', 'REVALIDATING'].includes(current.status)) {
    throw new ConflictError('Validation job is already queued or running.');
  }
  if (current.status !== 'MAPPED') {
    throw new ConflictError(
      `Validation job is in "${current.status}" status. Use resume or revalidate instead.`,
    );
  }

  await db
    .update(validationJobs)
    .set({
      status: 'QUEUED',
      phase: 'PARSE',
      cancellationRequested: false,
      errorMessage: null,
      lockedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(validationJobs.id, jobId),
        eq(validationJobs.organizationId, organizationId),
      ),
    );

  return (await getValidationJobById(organizationId, jobId))!;
}

export async function requestValidationJobCancellation(
  organizationId: number,
  jobId: number,
): Promise<ValidationJobRecord> {
  const current = await getValidationJobById(organizationId, jobId);
  if (!current) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (
    !['QUEUED', 'PARSING', 'VALIDATING', 'REVALIDATING'].includes(current.status)
  ) {
    throw new ConflictError(
      `Validation job cannot be cancelled while in "${current.status}" status.`,
    );
  }

  const now = new Date();
  await db
    .update(validationJobs)
    .set({
      cancellationRequested: true,
      status: current.status === 'QUEUED' ? 'CANCELLED' : current.status,
      lockedAt: current.status === 'QUEUED' ? null : undefined,
      updatedAt: now,
    })
    .where(
      and(
        eq(validationJobs.id, jobId),
        eq(validationJobs.organizationId, organizationId),
      ),
    );

  return (await getValidationJobById(organizationId, jobId))!;
}

export async function resumeValidationJob(
  organizationId: number,
  jobId: number,
): Promise<ValidationJobRecord> {
  const [raw] = await db
    .select()
    .from(validationJobs)
    .where(
      and(
        eq(validationJobs.organizationId, organizationId),
        eq(validationJobs.id, jobId),
      ),
    )
    .limit(1);

  if (!raw) {
    throw new NotFoundError('Validation job was not found.');
  }

  if (
    raw.linkedSubmissionId &&
    (await isJobLockedBySubmission(raw.linkedSubmissionId))
  ) {
    throw new ConflictError(
      'Cannot resume validation while a submission is awaiting review or approved.',
    );
  }

  const staleThreshold = new Date(Date.now() - 2 * 60 * 1000);
  const isStaleRunning =
    ['PARSING', 'VALIDATING', 'REVALIDATING'].includes(raw.status) &&
    raw.lockedAt !== null &&
    raw.lockedAt < staleThreshold;

  if (
    !isStaleRunning &&
    !['FAILED', 'CANCELLED', 'PARTIAL_FAILURE'].includes(raw.status)
  ) {
    throw new ConflictError(
      `Validation job in "${raw.status}" state cannot be resumed.`,
    );
  }

  const nextPhase: ValidationJobPhase =
    raw.phase === 'PARSE' || raw.totalRecords === 0 ? 'PARSE' : 'VALIDATE';

  await db
    .update(validationJobs)
    .set({
      status: 'QUEUED',
      phase: nextPhase,
      cancellationRequested: false,
      errorMessage: null,
      lockedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(validationJobs.id, raw.id));

  return (await getValidationJobById(organizationId, jobId))!;
}

export async function claimNextValidationJob(
  specificJobId?: number,
  minQueueAgeMs = 0,
): Promise<{
  job: typeof validationJobs.$inferSelect;
  mapping: typeof validationColumnMappings.$inferSelect;
  storedFile: typeof storedFiles.$inferSelect;
} | null> {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - 5 * 60 * 1000);
  const queueCutoff =
    !specificJobId && minQueueAgeMs > 0
      ? new Date(now.getTime() - minQueueAgeMs)
      : null;

  const queuedCondition = queueCutoff
    ? and(
        eq(validationJobs.status, 'QUEUED'),
        lt(validationJobs.updatedAt, queueCutoff),
      )
    : eq(validationJobs.status, 'QUEUED');

  const candidates = await db
    .select()
    .from(validationJobs)
    .where(
      and(
        specificJobId ? eq(validationJobs.id, specificJobId) : sql`true`,
        or(
          queuedCondition,
          and(
            inArray(validationJobs.status, [
              'PARSING',
              'VALIDATING',
              'REVALIDATING',
            ]),
            lt(validationJobs.lockedAt, staleCutoff),
          ),
        ),
      ),
    )
    .orderBy(asc(validationJobs.createdAt), asc(validationJobs.id))
    .limit(1);

  const candidate = candidates[0];
  if (!candidate) {
    return null;
  }

  const nextStatus =
    candidate.phase === 'PARSE'
      ? 'PARSING'
      : candidate.phase === 'REVALIDATE'
        ? 'REVALIDATING'
        : 'VALIDATING';

  const [claimed] = await db
    .update(validationJobs)
    .set({
      status: nextStatus,
      lockedAt: now,
      startedAt: candidate.startedAt ?? now,
      attemptCount: candidate.attemptCount + 1,
      updatedAt: now,
    })
    .where(
      and(
        eq(validationJobs.id, candidate.id),
        eq(validationJobs.status, candidate.status),
      ),
    )
    .returning();

  if (!claimed) {
    return null;
  }

  const [mapping] = await db
    .select()
    .from(validationColumnMappings)
    .where(eq(validationColumnMappings.validationJobId, claimed.id))
    .limit(1);

  const [file] = await db
    .select()
    .from(storedFiles)
    .where(eq(storedFiles.id, claimed.storedFileId))
    .limit(1);

  if (!mapping || !file) {
    await db
      .update(validationJobs)
      .set({
        status: 'FAILED',
        errorMessage: 'Required mapping or stored workbook file was not found.',
        lockedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(validationJobs.id, claimed.id));
    return null;
  }

  return { job: claimed, mapping, storedFile: file };
}

export async function isValidationJobCancellationRequested(
  jobId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ cancellationRequested: validationJobs.cancellationRequested })
    .from(validationJobs)
    .where(eq(validationJobs.id, jobId))
    .limit(1);
  return Boolean(row?.cancellationRequested);
}

export async function insertValidationRecordChunk(
  jobId: number,
  organizationId: number,
  rows: readonly ParsedValidationRowChunkItem[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  await db
    .insert(validationRecords)
    .values(
      rows.map((r) => ({
        validationJobId: jobId,
        organizationId,
        rowNumber: r.rowNumber,
        originalRowData: r.originalRowData,
        originalAccountNumberEncrypted: r.originalAccountNumberEncrypted,
        originalAccountNumberMasked: r.originalAccountNumberMasked,
        originalAccountName: r.originalAccountName,
        originalBankName: r.originalBankName,
        originalBankCode: r.originalBankCode,
        currentAccountNumberEncrypted: r.originalAccountNumberEncrypted,
        currentAccountNumberMasked: r.originalAccountNumberMasked,
        currentAccountNumberHash: r.currentAccountNumberHash,
        currentAccountName: r.originalAccountName,
        currentBankName: r.originalBankName,
        currentBankCode: r.originalBankCode,
        overallStatus: 'PENDING',
        formatStatus: 'PENDING',
        verificationStatus: 'PENDING',
      })),
    )
    .onConflictDoNothing({
      target: [validationRecords.validationJobId, validationRecords.rowNumber],
    });
}

export async function refreshDuplicateFlagsInJob(jobId: number): Promise<void> {
  await db.execute(sql`
    WITH counts AS (
      SELECT current_account_number_hash AS h, count(*) AS cnt
      FROM validation_records
      WHERE validation_job_id = ${jobId}
        AND current_account_number_hash <> ''
      GROUP BY current_account_number_hash
    )
    UPDATE validation_records vr
    SET is_duplicate = COALESCE(c.cnt > 1, false),
        updated_at = now()
    FROM counts c
    WHERE vr.validation_job_id = ${jobId}
      AND vr.current_account_number_hash = c.h
      AND vr.is_duplicate IS DISTINCT FROM COALESCE(c.cnt > 1, false);
  `);

  await db
    .update(validationRecords)
    .set({ isDuplicate: false, updatedAt: new Date() })
    .where(
      and(
        eq(validationRecords.validationJobId, jobId),
        eq(validationRecords.currentAccountNumberHash, ''),
        eq(validationRecords.isDuplicate, true),
      ),
    );
}

export async function refreshJobCountersFromRecords(
  jobId: number,
  extra?: {
    status?: ValidationJobStatus;
    phase?: ValidationJobPhase;
    lastProcessedRecordId?: number;
    errorMessage?: string | null;
    lockedAt?: Date | null;
    completedAt?: Date | null;
  },
): Promise<void> {
  const agg = await db.execute(sql`
    SELECT
      count(*)::int AS total_records,
      count(*) FILTER (WHERE overall_status <> 'PENDING')::int AS processed_records,
      count(*) FILTER (WHERE overall_status = 'VALID')::int AS valid_count,
      count(*) FILTER (WHERE overall_status = 'FAILED')::int AS failed_count,
      count(*) FILTER (WHERE overall_status = 'PENDING')::int AS pending_count,
      count(*) FILTER (WHERE overall_status = 'VERIFICATION_UNAVAILABLE')::int AS unavailable_count,
      count(*) FILTER (WHERE is_duplicate = true)::int AS duplicate_count
    FROM validation_records
    WHERE validation_job_id = ${jobId};
  `);

  const stats = (agg.rows?.[0] ?? {}) as Record<string, number>;
  const updatePayload: Partial<typeof validationJobs.$inferInsert> = {
    totalRecords: Number(stats.total_records ?? 0),
    processedRecords: Number(stats.processed_records ?? 0),
    validCount: Number(stats.valid_count ?? 0),
    failedCount: Number(stats.failed_count ?? 0),
    pendingCount: Number(stats.pending_count ?? 0),
    unavailableCount: Number(stats.unavailable_count ?? 0),
    duplicateCount: Number(stats.duplicate_count ?? 0),
    updatedAt: new Date(),
  };

  if (extra?.status !== undefined) updatePayload.status = extra.status;
  if (extra?.phase !== undefined) updatePayload.phase = extra.phase;
  if (extra?.lastProcessedRecordId !== undefined) {
    updatePayload.lastProcessedRecordId = extra.lastProcessedRecordId;
  }
  if (extra?.errorMessage !== undefined) updatePayload.errorMessage = extra.errorMessage;
  if (extra?.lockedAt !== undefined) updatePayload.lockedAt = extra.lockedAt;
  if (extra?.completedAt !== undefined) updatePayload.completedAt = extra.completedAt;

  await db
    .update(validationJobs)
    .set(updatePayload)
    .where(eq(validationJobs.id, jobId));
}

export async function updateJobPhaseProgress(input: {
  jobId: number;
  status?: ValidationJobStatus;
  phase?: ValidationJobPhase;
  lockedAt?: Date | null;
  errorMessage?: string | null;
}): Promise<void> {
  await db
    .update(validationJobs)
    .set({
      ...(input.status ? { status: input.status } : {}),
      ...(input.phase ? { phase: input.phase } : {}),
      ...(input.lockedAt !== undefined ? { lockedAt: input.lockedAt } : {}),
      ...(input.errorMessage !== undefined
        ? { errorMessage: input.errorMessage }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(validationJobs.id, input.jobId));
}

export async function listValidationRecordsToProcessChunk(input: {
  jobId: number;
  mode: 'VALIDATE' | 'REVALIDATE';
  afterRecordId: number;
  limit: number;
}): Promise<(typeof validationRecords.$inferSelect)[]> {
  const statusCond =
    input.mode === 'REVALIDATE'
      ? eq(validationRecords.requiresRevalidation, true)
      : or(
          eq(validationRecords.overallStatus, 'PENDING'),
          eq(validationRecords.requiresRevalidation, true),
        );

  return db
    .select()
    .from(validationRecords)
    .where(
      and(
        eq(validationRecords.validationJobId, input.jobId),
        gt(validationRecords.id, input.afterRecordId),
        statusCond,
      ),
    )
    .orderBy(asc(validationRecords.id))
    .limit(input.limit);
}

export interface ValidationResultUpdateItem {
  readonly recordId: number;
  readonly overallStatus: ValidationRecordOverallStatus;
  readonly formatStatus: ValidationFormatStatus;
  readonly verificationStatus: ValidationVerificationStatus;
  readonly bankVerified: boolean;
  readonly verifiedAccountName: string | null;
  readonly nameMatchScore: number | null;
  readonly providerName: string | null;
  readonly providerReference: string | null;
  readonly resolvedBankCode: string | null;
  readonly failureCode: string | null;
  readonly failureReason: string | null;
  readonly currentAccountNumberMasked: string;
  readonly currentAccountName: string;
  readonly currentBankName: string;
  readonly previousCorrectionStatus: string;
  readonly triggerType: 'INITIAL' | 'SINGLE_REVALIDATION' | 'BULK_REVALIDATION';
  readonly triggeredByUserId?: number | null;
}

export async function applyValidationResultsChunk(
  jobId: number,
  organizationId: number,
  results: readonly ValidationResultUpdateItem[],
): Promise<void> {
  if (results.length === 0) {
    return;
  }

  const now = new Date();
  const recordIds = results.map((r) => r.recordId);

  const attemptRows = await db
    .select({
      recordId: validationRecordHistory.validationRecordId,
      maxAttempt: sql<number>`COALESCE(MAX(${validationRecordHistory.attemptNumber}), 0)::int`,
    })
    .from(validationRecordHistory)
    .where(inArray(validationRecordHistory.validationRecordId, recordIds))
    .groupBy(validationRecordHistory.validationRecordId);

  const attemptMap = new Map(
    attemptRows.map((r) => [r.recordId, Number(r.maxAttempt)]),
  );

  const updatePayload = results.map((item) => ({
    id: item.recordId,
    overall_status: item.overallStatus,
    format_status: item.formatStatus,
    verification_status: item.verificationStatus,
    bank_verified: item.bankVerified,
    verified_account_name: item.verifiedAccountName ?? null,
    name_match_score:
      item.nameMatchScore !== null && item.nameMatchScore !== undefined
        ? Math.round(item.nameMatchScore)
        : null,
    provider_name: item.providerName ?? null,
    provider_reference: item.providerReference ?? null,
    current_bank_code: item.resolvedBankCode ?? null,
    failure_code: item.failureCode ?? null,
    failure_reason: item.failureReason ?? null,
    correction_status:
      item.previousCorrectionStatus === 'CORRECTED_PENDING_REVALIDATION'
        ? 'REVALIDATED'
        : item.previousCorrectionStatus,
  }));
  const bulkJson = JSON.stringify(updatePayload);

  await db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE validation_records AS vr
      SET
        overall_status = v.overall_status,
        format_status = v.format_status,
        verification_status = v.verification_status,
        bank_verified = v.bank_verified,
        verified_account_name = v.verified_account_name,
        name_match_score = v.name_match_score,
        provider_name = v.provider_name,
        provider_reference = v.provider_reference,
        current_bank_code = v.current_bank_code,
        failure_code = v.failure_code,
        failure_reason = v.failure_reason,
        correction_status = v.correction_status,
        requires_revalidation = false,
        last_validated_at = ${now},
        updated_at = ${now}
      FROM jsonb_to_recordset(${bulkJson}::jsonb) AS v(
        id integer,
        overall_status text,
        format_status text,
        verification_status text,
        bank_verified boolean,
        verified_account_name text,
        name_match_score integer,
        provider_name text,
        provider_reference text,
        current_bank_code text,
        failure_code text,
        failure_reason text,
        correction_status text
      )
      WHERE vr.id = v.id
        AND vr.validation_job_id = ${jobId}
        AND vr.organization_id = ${organizationId};
    `);

    await tx.insert(validationRecordHistory).values(
      results.map((item) => ({
        validationRecordId: item.recordId,
        validationJobId: jobId,
        organizationId,
        attemptNumber: (attemptMap.get(item.recordId) ?? 0) + 1,
        triggerType: item.triggerType,
        accountNumberMasked: item.currentAccountNumberMasked,
        accountName: item.currentAccountName,
        bankName: item.currentBankName,
        bankCode: item.resolvedBankCode,
        overallStatus: item.overallStatus,
        formatStatus: item.formatStatus,
        verificationStatus: item.verificationStatus,
        verifiedAccountName: item.verifiedAccountName,
        nameMatchScore: item.nameMatchScore,
        failureReason: item.failureReason,
        providerReference: item.providerReference,
        triggeredByUserId: item.triggeredByUserId ?? null,
        validatedAt: now,
      })),
    );
  });

  const lastRecordId = results[results.length - 1].recordId;
  await refreshJobCountersFromRecords(jobId, {
    lastProcessedRecordId: lastRecordId,
    lockedAt: now,
  });
}

export async function getCachedBankVerificationsBatch(input: {
  organizationId: number;
  providerMode: BankVerificationProviderMode;
  keys: readonly { bankCode: string; accountNumberHash: string }[];
}): Promise<Map<string, typeof bankVerificationCache.$inferSelect>> {
  const result = new Map<string, typeof bankVerificationCache.$inferSelect>();
  if (input.keys.length === 0) {
    return result;
  }

  const hashes = Array.from(new Set(input.keys.map((k) => k.accountNumberHash)));
  const now = new Date();
  const rows = await db
    .select()
    .from(bankVerificationCache)
    .where(
      and(
        eq(bankVerificationCache.organizationId, input.organizationId),
        eq(bankVerificationCache.providerMode, input.providerMode),
        inArray(bankVerificationCache.accountNumberHash, hashes),
        gt(bankVerificationCache.expiresAt, now),
      ),
    );

  for (const row of rows) {
    result.set(`${row.bankCode}:${row.accountNumberHash}`, row);
  }
  return result;
}

export async function upsertBankVerificationCacheBatch(
  entries: readonly {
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
  }[],
): Promise<void> {
  if (entries.length === 0) {
    return;
  }
  const deduped = new Map<string, (typeof entries)[number]>();
  for (const e of entries) {
    deduped.set(`${e.organizationId}:${e.bankCode}:${e.accountNumberHash}:${e.providerMode}`, e);
  }

  const valuesList = Array.from(deduped.values());
  const BATCH_SIZE = 500;
  for (let i = 0; i < valuesList.length; i += BATCH_SIZE) {
    const slice = valuesList.slice(i, i + BATCH_SIZE);
    await db
      .insert(bankVerificationCache)
      .values(slice)
      .onConflictDoUpdate({
        target: [
          bankVerificationCache.organizationId,
          bankVerificationCache.bankCode,
          bankVerificationCache.accountNumberHash,
          bankVerificationCache.providerMode,
        ],
        set: {
          providerName: sql`excluded.provider_name`,
          accountExists: sql`excluded.account_exists`,
          verifiedAccountName: sql`excluded.verified_account_name`,
          providerReference: sql`excluded.provider_reference`,
          rawSummary: sql`excluded.raw_summary`,
          expiresAt: sql`excluded.expires_at`,
        },
      });
  }
}

export async function listValidationRecordsPaginated(input: {
  organizationId: number;
  jobId: number;
  page: number;
  limit: number;
  status?: ValidationRecordOverallStatus | 'ALL' | 'FAILED_OR_UNAVAILABLE';
  search?: string;
  requiresRevalidation?: boolean;
}): Promise<PaginatedResult<ValidationRecordItem>> {
  const offset = (input.page - 1) * input.limit;
  const conditions = [
    eq(validationRecords.organizationId, input.organizationId),
    eq(validationRecords.validationJobId, input.jobId),
  ];

  if (input.status === 'FAILED_OR_UNAVAILABLE') {
    conditions.push(
      inArray(validationRecords.overallStatus, [
        'FAILED',
        'VERIFICATION_UNAVAILABLE',
      ]),
    );
  } else if (input.status && input.status !== 'ALL') {
    conditions.push(eq(validationRecords.overallStatus, input.status));
  }

  if (input.requiresRevalidation !== undefined) {
    conditions.push(
      eq(validationRecords.requiresRevalidation, input.requiresRevalidation),
    );
  }

  if (input.search && input.search.trim().length > 0) {
    const q = `%${input.search.trim()}%`;
    conditions.push(
      or(
        ilike(validationRecords.currentAccountNumberMasked, q),
        ilike(validationRecords.currentAccountName, q),
        ilike(validationRecords.currentBankName, q),
        ilike(validationRecords.failureReason, q),
      )!,
    );
  }

  const [{ total }] = await db
    .select({ total: count() })
    .from(validationRecords)
    .where(and(...conditions));

  const rows = await db
    .select()
    .from(validationRecords)
    .where(and(...conditions))
    .orderBy(asc(validationRecords.rowNumber))
    .limit(input.limit)
    .offset(offset);

  const totalNum = Number(total ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalNum / input.limit));
  return {
    items: rows.map(mapValidationRecordRow),
    total: totalNum,
    page: input.page,
    limit: input.limit,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function getValidationRecordRaw(
  organizationId: number,
  jobId: number,
  recordId: number,
): Promise<typeof validationRecords.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(validationRecords)
    .where(
      and(
        eq(validationRecords.id, recordId),
        eq(validationRecords.validationJobId, jobId),
        eq(validationRecords.organizationId, organizationId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getValidationRecordDetailBundle(
  organizationId: number,
  jobId: number,
  recordId: number,
): Promise<ValidationRecordDetailBundle | null> {
  const row = await getValidationRecordRaw(organizationId, jobId, recordId);
  if (!row) {
    return null;
  }

  const corrRows = await db
    .select({
      corr: validationRecordCorrections,
      editedByEmail: users.email,
    })
    .from(validationRecordCorrections)
    .leftJoin(users, eq(validationRecordCorrections.editedByUserId, users.id))
    .where(
      and(
        eq(validationRecordCorrections.validationRecordId, recordId),
        eq(validationRecordCorrections.organizationId, organizationId),
      ),
    )
    .orderBy(desc(validationRecordCorrections.createdAt), desc(validationRecordCorrections.id));

  const histRows = await db
    .select({
      hist: validationRecordHistory,
      triggeredByEmail: users.email,
    })
    .from(validationRecordHistory)
    .leftJoin(users, eq(validationRecordHistory.triggeredByUserId, users.id))
    .where(
      and(
        eq(validationRecordHistory.validationRecordId, recordId),
        eq(validationRecordHistory.organizationId, organizationId),
      ),
    )
    .orderBy(desc(validationRecordHistory.attemptNumber), desc(validationRecordHistory.id));

  const corrections: ValidationRecordCorrectionItem[] = corrRows.map((c) => ({
    id: String(c.corr.id),
    editedByUserId: String(c.corr.editedByUserId),
    editedByEmail: c.editedByEmail ?? null,
    previousAccountNumberMasked: c.corr.previousAccountNumberMasked,
    newAccountNumberMasked: c.corr.newAccountNumberMasked,
    previousAccountName: c.corr.previousAccountName,
    newAccountName: c.corr.newAccountName,
    previousBankName: c.corr.previousBankName,
    newBankName: c.corr.newBankName,
    previousBankCode: c.corr.previousBankCode,
    newBankCode: c.corr.newBankCode,
    reason: c.corr.reason,
    createdAt: c.corr.createdAt.toISOString(),
  }));

  const history: ValidationRecordHistoryItem[] = histRows.map((h) => ({
    id: String(h.hist.id),
    attemptNumber: h.hist.attemptNumber,
    triggerType: h.hist.triggerType as
      | 'INITIAL'
      | 'SINGLE_REVALIDATION'
      | 'BULK_REVALIDATION',
    accountNumberMasked: h.hist.accountNumberMasked,
    accountName: h.hist.accountName,
    bankName: h.hist.bankName,
    bankCode: h.hist.bankCode,
    overallStatus: h.hist.overallStatus as ValidationRecordOverallStatus,
    formatStatus: h.hist.formatStatus as ValidationFormatStatus,
    verificationStatus: h.hist.verificationStatus as ValidationVerificationStatus,
    verifiedAccountName: h.hist.verifiedAccountName,
    nameMatchScore: h.hist.nameMatchScore,
    failureReason: h.hist.failureReason,
    providerReference: h.hist.providerReference,
    triggeredByEmail: h.triggeredByEmail ?? null,
    validatedAt: h.hist.validatedAt.toISOString(),
  }));

  return {
    record: mapValidationRecordRow(row),
    corrections,
    history,
  };
}

export async function isJobLockedBySubmission(
  linkedSubmissionId: number | null,
): Promise<boolean> {
  if (!linkedSubmissionId) {
    return false;
  }
  const [sub] = await db
    .select({ status: submissions.status })
    .from(submissions)
    .where(eq(submissions.id, linkedSubmissionId))
    .limit(1);
  if (!sub) {
    return false;
  }
  return ACTIVE_SUBMISSION_LOCK_STATUSES.includes(
    sub.status as SubmissionStatus,
  );
}

export async function correctValidationRecord(input: {
  organizationId: number;
  jobId: number;
  recordId: number;
  editedByUserId: number;
  accountNumber?: string;
  accountName?: string;
  bankName?: string;
  bankCode?: string | null;
  reason?: string;
  forceOverride?: boolean;
}): Promise<ValidationRecordItem> {
  const job = await getValidationJobById(input.organizationId, input.jobId);
  if (!job) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (
    job.linkedSubmissionId &&
    (await isJobLockedBySubmission(Number(job.linkedSubmissionId)))
  ) {
    throw new ConflictError(
      'Records in a submitted or approved validation job cannot be modified unless the Admin rejects the submission.',
    );
  }
  if (['QUEUED', 'PARSING', 'VALIDATING', 'REVALIDATING'].includes(job.status)) {
    throw new ConflictError(
      'Wait for or cancel active validation processing before editing records.',
    );
  }

  const existing = await getValidationRecordRaw(
    input.organizationId,
    input.jobId,
    input.recordId,
  );
  if (!existing) {
    throw new NotFoundError('Validation record was not found.');
  }

  if (existing.overallStatus === 'VALID' && !input.forceOverride) {
    throw new ConflictError(
      'Verified VALID records cannot be overwritten silently. Provide forceOverride with an audit reason to modify a verified record.',
    );
  }
  if (
    existing.overallStatus === 'VALID' &&
    input.forceOverride &&
    (!input.reason || input.reason.trim().length < 3)
  ) {
    throw new ValidationError(
      'A correction reason of at least 3 characters is required when overriding a verified VALID record.',
    );
  }

  const hasNewAccountNumber =
    input.accountNumber !== undefined &&
    input.accountNumber.trim().length > 0 &&
    !input.accountNumber.includes('*');

  const nextAccountNumberEncrypted = hasNewAccountNumber
    ? encryptAccountNumber(input.accountNumber!)
    : existing.currentAccountNumberEncrypted;
  const nextAccountNumberMasked = hasNewAccountNumber
    ? maskAccountNumber(input.accountNumber!)
    : existing.currentAccountNumberMasked;
  const nextAccountNumberHash = hasNewAccountNumber
    ? hashAccountNumber(input.accountNumber!)
    : existing.currentAccountNumberHash;
  const nextAccountName =
    input.accountName !== undefined
      ? input.accountName.trim()
      : existing.currentAccountName;
  const nextBankName =
    input.bankName !== undefined
      ? input.bankName.trim()
      : existing.currentBankName;
  const nextBankCode =
    input.bankCode !== undefined ? input.bankCode : existing.currentBankCode;

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.insert(validationRecordCorrections).values({
      validationRecordId: existing.id,
      validationJobId: existing.validationJobId,
      organizationId: existing.organizationId,
      editedByUserId: input.editedByUserId,
      previousAccountNumberMasked: existing.currentAccountNumberMasked,
      newAccountNumberMasked: nextAccountNumberMasked,
      previousAccountName: existing.currentAccountName,
      newAccountName: nextAccountName,
      previousBankName: existing.currentBankName,
      newBankName: nextBankName,
      previousBankCode: existing.currentBankCode,
      newBankCode: nextBankCode,
      reason: input.reason?.trim() || null,
      createdAt: now,
    });

    await tx
      .update(validationRecords)
      .set({
        currentAccountNumberEncrypted: nextAccountNumberEncrypted,
        currentAccountNumberMasked: nextAccountNumberMasked,
        currentAccountNumberHash: nextAccountNumberHash,
        currentAccountName: nextAccountName,
        currentBankName: nextBankName,
        currentBankCode: nextBankCode,
        overallStatus: 'PENDING',
        correctionStatus: 'CORRECTED_PENDING_REVALIDATION',
        correctionCount: existing.correctionCount + 1,
        requiresRevalidation: true,
        updatedAt: now,
      })
      .where(eq(validationRecords.id, existing.id));
  });

  await refreshDuplicateFlagsInJob(input.jobId);
  await refreshJobCountersFromRecords(input.jobId);

  const updated = await getValidationRecordRaw(
    input.organizationId,
    input.jobId,
    input.recordId,
  );
  return mapValidationRecordRow(updated!);
}

export async function markRecordsForBulkRevalidation(input: {
  organizationId: number;
  jobId: number;
  recordIds?: readonly number[];
  filter?: 'corrected' | 'failed' | 'unavailable' | 'all_unvalid';
}): Promise<{ queuedCount: number }> {
  const job = await getValidationJobById(input.organizationId, input.jobId);
  if (!job) {
    throw new NotFoundError('Validation job was not found.');
  }
  if (
    job.linkedSubmissionId &&
    (await isJobLockedBySubmission(Number(job.linkedSubmissionId)))
  ) {
    throw new ConflictError(
      'Cannot revalidate a validation job while its submission is active or approved.',
    );
  }
  if (['QUEUED', 'PARSING', 'VALIDATING', 'REVALIDATING'].includes(job.status)) {
    throw new ConflictError('Validation job already has processing in flight.');
  }

  const conditions = [
    eq(validationRecords.validationJobId, input.jobId),
    eq(validationRecords.organizationId, input.organizationId),
  ];

  if (input.recordIds && input.recordIds.length > 0) {
    conditions.push(inArray(validationRecords.id, [...input.recordIds]));
  } else if (input.filter === 'failed') {
    conditions.push(eq(validationRecords.overallStatus, 'FAILED'));
  } else if (input.filter === 'unavailable') {
    conditions.push(
      eq(validationRecords.overallStatus, 'VERIFICATION_UNAVAILABLE'),
    );
  } else if (input.filter === 'all_unvalid') {
    conditions.push(
      inArray(validationRecords.overallStatus, [
        'FAILED',
        'VERIFICATION_UNAVAILABLE',
        'PENDING',
      ]),
    );
  } else {
    conditions.push(
      or(
        eq(validationRecords.requiresRevalidation, true),
        eq(
          validationRecords.correctionStatus,
          'CORRECTED_PENDING_REVALIDATION',
        ),
      )!,
    );
  }

  const now = new Date();
  const updatedRows = await db
    .update(validationRecords)
    .set({
      requiresRevalidation: true,
      overallStatus: 'PENDING',
      updatedAt: now,
    })
    .where(and(...conditions))
    .returning({ id: validationRecords.id });

  if (updatedRows.length === 0) {
    throw new ValidationError(
      'No matching records require revalidation for the selected criteria.',
    );
  }

  await refreshJobCountersFromRecords(input.jobId, {
    status: 'QUEUED',
    phase: 'REVALIDATE',
    lockedAt: null,
    errorMessage: null,
  });

  await db
    .update(validationJobs)
    .set({ cancellationRequested: false, updatedAt: now })
    .where(eq(validationJobs.id, input.jobId));

  return { queuedCount: updatedRows.length };
}

export async function linkValidationExport(input: {
  organizationId: number;
  jobId: number;
  exportJobId: number;
  format: 'xlsx' | 'csv' | 'pdf';
  createdByUserId: number;
}): Promise<void> {
  await db
    .insert(validationExportRefs)
    .values({
      validationJobId: input.jobId,
      organizationId: input.organizationId,
      exportJobId: input.exportJobId,
      format: input.format,
      createdByUserId: input.createdByUserId,
    })
    .onConflictDoNothing();
}

export async function listValidationJobExports(
  organizationId: number,
  jobId: number,
): Promise<ExportJobRecord[]> {
  const rows = await db
    .select({
      exp: exportJobs,
      requesterEmail: users.email,
      fileName: storedFiles.safeName,
      fileSize: storedFiles.sizeBytes,
    })
    .from(validationExportRefs)
    .innerJoin(exportJobs, eq(validationExportRefs.exportJobId, exportJobs.id))
    .leftJoin(users, eq(exportJobs.requestedByUserId, users.id))
    .leftJoin(storedFiles, eq(exportJobs.outputFileId, storedFiles.id))
    .where(
      and(
        eq(validationExportRefs.organizationId, organizationId),
        eq(validationExportRefs.validationJobId, jobId),
      ),
    )
    .orderBy(desc(exportJobs.createdAt), desc(exportJobs.id));

  return rows.map((r) => ({
    id: String(r.exp.id),
    exportCode: r.exp.exportCode,
    organizationId: String(r.exp.organizationId),
    requestedByUserId: String(r.exp.requestedByUserId),
    requestedByEmail: r.requesterEmail ?? null,
    sourceModuleId: r.exp.sourceModuleId as ExportSourceModuleId,
    resourceType: r.exp.resourceType as ExportResourceType,
    format: r.exp.format as 'xlsx' | 'csv' | 'pdf',
    title: r.exp.title,
    status: r.exp.status as ExportJobStatus,
    attemptCount: r.exp.attemptCount,
    maxAttempts: r.exp.maxAttempts,
    rowCount: r.exp.rowCount,
    outputFileId: r.exp.outputFileId ? String(r.exp.outputFileId) : null,
    outputFileName: r.fileName ?? null,
    outputFileSizeBytes: r.fileSize ?? null,
    errorMessage: r.exp.errorMessage,
    expiresAt: r.exp.expiresAt ? r.exp.expiresAt.toISOString() : null,
    completedAt: r.exp.completedAt ? r.exp.completedAt.toISOString() : null,
    createdAt: r.exp.createdAt.toISOString(),
    updatedAt: r.exp.updatedAt.toISOString(),
  }));
}

export async function setValidationJobLinkedSubmission(
  organizationId: number,
  jobId: number,
  submissionId: number,
): Promise<void> {
  await db
    .update(validationJobs)
    .set({
      linkedSubmissionId: submissionId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(validationJobs.id, jobId),
        eq(validationJobs.organizationId, organizationId),
      ),
    );
}

export async function deleteValidationJobById(
  organizationId: number,
  jobId: number,
): Promise<{
  jobId: number;
  jobCode: string;
  fileName: string;
  storedFileId: number;
  remainingJobsForFile: number;
} | null> {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(validationJobs)
      .where(
        and(
          eq(validationJobs.id, jobId),
          eq(validationJobs.organizationId, organizationId),
        ),
      )
      .returning({
        id: validationJobs.id,
        jobCode: validationJobs.jobCode,
        fileName: validationJobs.fileName,
        storedFileId: validationJobs.storedFileId,
      });

    if (!deleted) {
      return null;
    }

    const [{ remaining }] = await tx
      .select({ remaining: count() })
      .from(validationJobs)
      .where(
        and(
          eq(validationJobs.organizationId, organizationId),
          eq(validationJobs.storedFileId, deleted.storedFileId),
        ),
      );

    return {
      jobId: deleted.id,
      jobCode: deleted.jobCode,
      fileName: deleted.fileName,
      storedFileId: deleted.storedFileId,
      remainingJobsForFile: Number(remaining ?? 0),
    };
  });
}
