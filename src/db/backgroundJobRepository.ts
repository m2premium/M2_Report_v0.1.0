import crypto from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { PaginatedResult } from '../shared/types/common.ts';
import type {
  BackgroundJobQueueSummary,
  BackgroundJobRecord,
  BackgroundJobStatus,
} from '../shared/types/syncJobs.ts';
import type { PlatformRole } from '../shared/types/tenant.ts';
import { db } from './index.ts';
import { backgroundJobs, organizations, users } from './schema.ts';

function generateBackgroundJobCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `JOB-${datePart}-${rand}`;
}

function normalizeJobStatus(status: string | null | undefined): BackgroundJobStatus {
  const upper = (status ?? 'QUEUED').toUpperCase();
  if (
    upper === 'QUEUED' ||
    upper === 'RUNNING' ||
    upper === 'COMPLETED' ||
    upper === 'FAILED' ||
    upper === 'CANCELLED'
  ) {
    return upper;
  }
  return 'QUEUED';
}

function mapBackgroundJobRow(
  row: typeof backgroundJobs.$inferSelect,
  extras?: {
    organizationName?: string | null;
    createdByEmail?: string | null;
    createdByDisplayName?: string | null;
  },
): BackgroundJobRecord {
  return {
    id: String(row.id),
    jobCode: row.jobCode ?? `JOB-${row.id}`,
    organizationId:
      row.organizationId !== null ? String(row.organizationId) : null,
    organizationName: extras?.organizationName ?? null,
    moduleId: row.moduleId,
    jobType: row.jobType,
    status: normalizeJobStatus(row.status),
    idempotencyKey: row.idempotencyKey ?? null,
    priority: row.priority ?? 5,
    progressPercent: Math.max(0, Math.min(100, row.progressPercent ?? 0)),
    progressMessage: row.progressMessage ?? null,
    processedItems: row.processedItems ?? 0,
    totalItems: row.totalItems ?? 0,
    retryCount: row.retryCount ?? 0,
    maxRetries: row.maxRetries ?? 3,
    nextAttemptAt: (row.nextAttemptAt ?? row.createdAt).toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancellationRequested: Boolean(row.cancellationRequested),
    errorMessage: row.errorMessage ?? null,
    resultRefType: row.resultRefType ?? null,
    resultRefId: row.resultRefId ?? null,
    outputFileId: row.outputFileId !== null ? String(row.outputFileId) : null,
    resultSummary: row.resultSummary ?? null,
    payload: row.payload ?? {},
    createdByUserId: String(row.createdByUserId),
    createdByEmail: extras?.createdByEmail ?? null,
    createdByDisplayName: extras?.createdByDisplayName ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getBackgroundJobRecordById(
  jobId: number,
): Promise<BackgroundJobRecord | null> {
  const rows = await db
    .select({
      job: backgroundJobs,
      organizationName: organizations.name,
      createdByEmail: users.email,
      createdByDisplayName: users.displayName,
    })
    .from(backgroundJobs)
    .leftJoin(organizations, eq(backgroundJobs.organizationId, organizations.id))
    .leftJoin(users, eq(backgroundJobs.createdByUserId, users.id))
    .where(eq(backgroundJobs.id, jobId))
    .limit(1);

  if (!rows[0]) {
    return null;
  }

  return mapBackgroundJobRow(rows[0].job, {
    organizationName: rows[0].organizationName,
    createdByEmail: rows[0].createdByEmail,
    createdByDisplayName: rows[0].createdByDisplayName,
  });
}

export async function enqueuePersistentBackgroundJob(input: {
  organizationId: number | null;
  moduleId: string;
  jobType: string;
  payload: Record<string, unknown>;
  createdByUserId: number;
  priority?: number;
  maxRetries?: number;
  idempotencyKey?: string | null;
  progressMessage?: string | null;
  totalItems?: number;
}): Promise<{ job: BackgroundJobRecord; deduplicated: boolean }> {
  const trimmedKey = input.idempotencyKey?.trim() || null;

  if (trimmedKey) {
    const orgCond =
      input.organizationId === null
        ? isNull(backgroundJobs.organizationId)
        : eq(backgroundJobs.organizationId, input.organizationId);

    const existing = await db
      .select()
      .from(backgroundJobs)
      .where(
        and(
          orgCond,
          eq(backgroundJobs.jobType, input.jobType),
          eq(backgroundJobs.idempotencyKey, trimmedKey),
          inArray(backgroundJobs.status, [
            'QUEUED',
            'RUNNING',
            'COMPLETED',
            'queued',
            'running',
            'completed',
          ]),
        ),
      )
      .limit(1);

    if (existing[0]) {
      const hydrated = await getBackgroundJobRecordById(existing[0].id);
      return {
        job: hydrated ?? mapBackgroundJobRow(existing[0]),
        deduplicated: true,
      };
    }
  }

  const now = new Date();
  const clampedPriority = Math.max(
    1,
    Math.min(10, Math.round(input.priority ?? 5)),
  );
  const clampedMaxRetries = Math.max(
    0,
    Math.min(10, Math.round(input.maxRetries ?? 3)),
  );

  const [inserted] = await db
    .insert(backgroundJobs)
    .values({
      jobCode: generateBackgroundJobCode(),
      organizationId: input.organizationId,
      moduleId: input.moduleId,
      jobType: input.jobType,
      status: 'QUEUED',
      idempotencyKey: trimmedKey,
      priority: clampedPriority,
      progressPercent: 0,
      progressMessage: input.progressMessage ?? 'Queued for execution',
      processedItems: 0,
      totalItems: Math.max(0, input.totalItems ?? 0),
      retryCount: 0,
      maxRetries: clampedMaxRetries,
      nextAttemptAt: now,
      cancellationRequested: false,
      payload: input.payload,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const hydrated = await getBackgroundJobRecordById(inserted.id);
  return {
    job: hydrated ?? mapBackgroundJobRow(inserted),
    deduplicated: false,
  };
}

export async function claimNextEligibleBackgroundJob(options?: {
  specificJobId?: number;
  organizationId?: number | null;
}): Promise<BackgroundJobRecord | null> {
  const now = new Date();
  const filters: SQL[] = [
    sql`UPPER(${backgroundJobs.status}) = 'QUEUED'`,
    sql`${backgroundJobs.cancellationRequested} = false`,
    sql`${backgroundJobs.nextAttemptAt} <= ${now}`,
  ];

  if (options?.specificJobId) {
    filters.push(sql`${backgroundJobs.id} = ${options.specificJobId}`);
  }
  if (options?.organizationId !== undefined && options.organizationId !== null) {
    filters.push(sql`${backgroundJobs.organizationId} = ${options.organizationId}`);
  }

  const whereSql = sql.join(filters, sql` AND `);

  const claimed = await db.execute(sql`
    UPDATE background_jobs
    SET
      status = 'RUNNING',
      locked_at = ${now},
      started_at = COALESCE(started_at, ${now}),
      progress_percent = GREATEST(progress_percent, 5),
      progress_message = COALESCE(NULLIF(progress_message, ''), 'Starting execution...'),
      updated_at = ${now}
    WHERE id = (
      SELECT id
      FROM background_jobs
      WHERE ${whereSql}
      ORDER BY priority DESC, next_attempt_at ASC, id ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `);

  const claimedRow = claimed.rows[0] as { id?: number } | undefined;
  if (!claimedRow?.id) {
    return null;
  }

  return getBackgroundJobRecordById(Number(claimedRow.id));
}

export async function updateBackgroundJobProgress(
  jobId: number,
  input: {
    progressPercent: number;
    progressMessage?: string;
    processedItems?: number;
    totalItems?: number;
  },
): Promise<{ cancellationRequested: boolean }> {
  const now = new Date();
  const [updated] = await db
    .update(backgroundJobs)
    .set({
      progressPercent: Math.max(0, Math.min(99, Math.round(input.progressPercent))),
      progressMessage: input.progressMessage ?? undefined,
      processedItems:
        input.processedItems !== undefined
          ? Math.max(0, input.processedItems)
          : undefined,
      totalItems:
        input.totalItems !== undefined ? Math.max(0, input.totalItems) : undefined,
      updatedAt: now,
    })
    .where(eq(backgroundJobs.id, jobId))
    .returning({ cancellationRequested: backgroundJobs.cancellationRequested });

  return {
    cancellationRequested: Boolean(updated?.cancellationRequested),
  };
}

export async function isBackgroundJobCancellationRequested(
  jobId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ cancellationRequested: backgroundJobs.cancellationRequested })
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, jobId))
    .limit(1);
  return Boolean(row?.cancellationRequested);
}

export async function markBackgroundJobCompleted(
  jobId: number,
  input: {
    progressMessage?: string;
    processedItems?: number;
    totalItems?: number;
    resultRefType?: string | null;
    resultRefId?: string | null;
    outputFileId?: number | null;
    resultSummary?: Record<string, unknown> | null;
  },
): Promise<BackgroundJobRecord | null> {
  const now = new Date();
  await db
    .update(backgroundJobs)
    .set({
      status: 'COMPLETED',
      progressPercent: 100,
      progressMessage: input.progressMessage ?? 'Completed',
      processedItems:
        input.processedItems !== undefined ? input.processedItems : undefined,
      totalItems: input.totalItems !== undefined ? input.totalItems : undefined,
      resultRefType: input.resultRefType ?? null,
      resultRefId: input.resultRefId ?? null,
      outputFileId: input.outputFileId ?? null,
      resultSummary: input.resultSummary ?? null,
      errorMessage: null,
      lockedAt: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(eq(backgroundJobs.id, jobId));

  return getBackgroundJobRecordById(jobId);
}

export async function markBackgroundJobCancelled(
  jobId: number,
  message = 'Job cancelled by operator.',
): Promise<BackgroundJobRecord | null> {
  const now = new Date();
  await db
    .update(backgroundJobs)
    .set({
      status: 'CANCELLED',
      cancellationRequested: true,
      progressMessage: message,
      lockedAt: null,
      cancelledAt: now,
      updatedAt: now,
    })
    .where(eq(backgroundJobs.id, jobId));

  return getBackgroundJobRecordById(jobId);
}

export async function handleBackgroundJobExecutionFailure(
  jobId: number,
  errorMessage: string,
): Promise<{
  outcome: 'RETRY_SCHEDULED' | 'FAILED';
  job: BackgroundJobRecord | null;
}> {
  const [current] = await db
    .select()
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, jobId))
    .limit(1);

  if (!current) {
    return { outcome: 'FAILED', job: null };
  }

  const now = new Date();
  if (current.cancellationRequested) {
    const cancelled = await markBackgroundJobCancelled(
      jobId,
      'Cancelled while terminating execution.',
    );
    return { outcome: 'FAILED', job: cancelled };
  }

  const nextRetry = (current.retryCount ?? 0) + 1;
  const maxRetries = current.maxRetries ?? 3;

  if (nextRetry <= maxRetries) {
    const delaySeconds = Math.min(300, Math.pow(2, nextRetry) * 5);
    const nextAttemptAt = new Date(now.getTime() + delaySeconds * 1000);
    await db
      .update(backgroundJobs)
      .set({
        status: 'QUEUED',
        retryCount: nextRetry,
        nextAttemptAt,
        lockedAt: null,
        errorMessage,
        progressMessage: `Retry ${nextRetry}/${maxRetries} scheduled at ${nextAttemptAt.toISOString()}`,
        updatedAt: now,
      })
      .where(eq(backgroundJobs.id, jobId));

    return {
      outcome: 'RETRY_SCHEDULED',
      job: await getBackgroundJobRecordById(jobId),
    };
  }

  await db
    .update(backgroundJobs)
    .set({
      status: 'FAILED',
      retryCount: current.retryCount,
      lockedAt: null,
      errorMessage,
      progressMessage: 'Failed after exhausting retries',
      updatedAt: now,
    })
    .where(eq(backgroundJobs.id, jobId));

  return {
    outcome: 'FAILED',
    job: await getBackgroundJobRecordById(jobId),
  };
}

export async function requestBackgroundJobCancellation(
  jobId: number,
): Promise<{
  mode: 'IMMEDIATE_CANCELLED' | 'CANCELLATION_REQUESTED' | 'NOT_CANCELLABLE';
  job: BackgroundJobRecord | null;
}> {
  const [current] = await db
    .select()
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, jobId))
    .limit(1);

  if (!current) {
    return { mode: 'NOT_CANCELLABLE', job: null };
  }

  const status = normalizeJobStatus(current.status);
  if (status === 'QUEUED') {
    const updated = await markBackgroundJobCancelled(
      jobId,
      'Cancelled before execution',
    );
    return { mode: 'IMMEDIATE_CANCELLED', job: updated };
  }

  if (status === 'RUNNING') {
    await db
      .update(backgroundJobs)
      .set({
        cancellationRequested: true,
        progressMessage: 'Cancellation requested; stopping safely...',
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, jobId));

    return {
      mode: 'CANCELLATION_REQUESTED',
      job: await getBackgroundJobRecordById(jobId),
    };
  }

  return {
    mode: 'NOT_CANCELLABLE',
    job: await getBackgroundJobRecordById(jobId),
  };
}

export async function requeueBackgroundJob(
  jobId: number,
): Promise<BackgroundJobRecord | null> {
  const [current] = await db
    .select()
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, jobId))
    .limit(1);

  if (!current) {
    return null;
  }

  const status = normalizeJobStatus(current.status);
  if (status !== 'FAILED' && status !== 'CANCELLED') {
    throw new Error('JOB_NOT_REQUEUEABLE');
  }

  const now = new Date();
  await db
    .update(backgroundJobs)
    .set({
      status: 'QUEUED',
      cancellationRequested: false,
      cancelledAt: null,
      completedAt: null,
      lockedAt: null,
      errorMessage: null,
      progressPercent: 0,
      progressMessage: 'Manually re-queued for execution',
      retryCount: 0,
      nextAttemptAt: now,
      updatedAt: now,
    })
    .where(eq(backgroundJobs.id, jobId));

  return getBackgroundJobRecordById(jobId);
}

/**
 * Recovers jobs left in RUNNING state after a server crash/restart (or stale lock > cutoff).
 */
export async function recoverInterruptedBackgroundJobs(
  staleCutoff?: Date,
): Promise<{ recoveredJobIds: number[] }> {
  const now = new Date();
  const baseCond = or(
    eq(backgroundJobs.status, 'RUNNING'),
    eq(backgroundJobs.status, 'running'),
  )!;
  const whereCond = staleCutoff
    ? and(
        baseCond,
        or(isNull(backgroundJobs.lockedAt), lt(backgroundJobs.lockedAt, staleCutoff)),
      )
    : baseCond;

  const updated = await db
    .update(backgroundJobs)
    .set({
      status: 'QUEUED',
      lockedAt: null,
      nextAttemptAt: now,
      progressMessage: 'Recovered interrupted job; re-queued automatically',
      updatedAt: now,
    })
    .where(whereCond)
    .returning({ id: backgroundJobs.id });

  return {
    recoveredJobIds: updated.map((r) => r.id),
  };
}

export async function countActiveInFlightBackgroundJobs(): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(backgroundJobs)
    .where(
      or(
        eq(backgroundJobs.status, 'RUNNING'),
        eq(backgroundJobs.status, 'running'),
      ),
    );
  return Number(row?.total ?? 0);
}

export async function listBackgroundJobsPaginated(input: {
  actorRole: PlatformRole;
  actorUserId: number;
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
  const scopeConditions: SQL[] = [];

  if (input.actorRole === 'super_admin') {
    const targetOrg =
      input.filterOrganizationId !== undefined
        ? input.filterOrganizationId
        : input.organizationId;
    if (targetOrg !== null) {
      scopeConditions.push(eq(backgroundJobs.organizationId, targetOrg));
    }
  } else if (input.actorRole === 'org_admin') {
    if (input.organizationId === null) {
      scopeConditions.push(sql`1 = 0`);
    } else {
      scopeConditions.push(eq(backgroundJobs.organizationId, input.organizationId));
    }
  } else {
    // org_user: strictly scoped to own jobs in their active organization
    if (input.organizationId === null) {
      scopeConditions.push(sql`1 = 0`);
    } else {
      scopeConditions.push(eq(backgroundJobs.organizationId, input.organizationId));
      scopeConditions.push(eq(backgroundJobs.createdByUserId, input.actorUserId));
    }
  }

  const scopeWhere = scopeConditions.length > 0 ? and(...scopeConditions) : undefined;

  const groupedRows = await db
    .select({
      status: backgroundJobs.status,
      cnt: count(),
    })
    .from(backgroundJobs)
    .where(scopeWhere)
    .groupBy(backgroundJobs.status);

  const summary = {
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const row of groupedRows) {
    const norm = normalizeJobStatus(row.status);
    const n = Number(row.cnt);
    if (norm === 'QUEUED') summary.queued += n;
    else if (norm === 'RUNNING') summary.running += n;
    else if (norm === 'COMPLETED') summary.completed += n;
    else if (norm === 'FAILED') summary.failed += n;
    else if (norm === 'CANCELLED') summary.cancelled += n;
  }

  const filterConditions = [...scopeConditions];
  if (input.status) {
    filterConditions.push(sql`UPPER(${backgroundJobs.status}) = ${input.status}`);
  }
  if (input.jobType) {
    filterConditions.push(eq(backgroundJobs.jobType, input.jobType));
  }

  const listWhere = filterConditions.length > 0 ? and(...filterConditions) : undefined;
  const offset = (input.page - 1) * input.limit;

  const [totalRow] = await db
    .select({ total: count() })
    .from(backgroundJobs)
    .where(listWhere);
  const total = Number(totalRow?.total ?? 0);

  const rows = await db
    .select({
      job: backgroundJobs,
      organizationName: organizations.name,
      createdByEmail: users.email,
      createdByDisplayName: users.displayName,
    })
    .from(backgroundJobs)
    .leftJoin(organizations, eq(backgroundJobs.organizationId, organizations.id))
    .leftJoin(users, eq(backgroundJobs.createdByUserId, users.id))
    .where(listWhere)
    .orderBy(desc(backgroundJobs.createdAt), desc(backgroundJobs.id))
    .limit(input.limit)
    .offset(offset);

  const totalPages = Math.max(1, Math.ceil(total / input.limit));

  return {
    pageData: {
      items: rows.map((r) =>
        mapBackgroundJobRow(r.job, {
          organizationName: r.organizationName,
          createdByEmail: r.createdByEmail,
          createdByDisplayName: r.createdByDisplayName,
        }),
      ),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    },
    summary,
  };
}

export async function markBackgroundJobForcedRunningForTest(
  jobId: number,
  lockedAt?: Date,
): Promise<void> {
  await db
    .update(backgroundJobs)
    .set({
      status: 'RUNNING',
      lockedAt: lockedAt ?? new Date(Date.now() - 30 * 60 * 1000),
      startedAt: new Date(Date.now() - 30 * 60 * 1000),
      updatedAt: new Date(),
    })
    .where(eq(backgroundJobs.id, jobId));
}

export async function listAllRecoverableOrgIds(): Promise<number[]> {
  const rows = await db
    .selectDistinct({ orgId: backgroundJobs.organizationId })
    .from(backgroundJobs)
    .where(isNotNull(backgroundJobs.organizationId));
  return rows
    .map((r) => r.orgId)
    .filter((id): id is number => typeof id === 'number');
}
