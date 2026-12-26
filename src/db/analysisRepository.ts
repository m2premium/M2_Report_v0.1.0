import crypto from 'node:crypto';
import { and, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import type { PaginatedResult } from '../shared/types/common.ts';
import type {
  AnalysisApprovalStatus,
  AnalysisChartConfig,
  AnalysisExecutionResult,
  AnalysisFilterConfig,
  AnalysisPivotConfig,
  AnalysisRunHistoryRecord,
  AnalysisRunStatus,
  AnalysisSourceType,
  AnalysisStatisticalSummary,
  SavedAnalysisRecord,
  SavedAnalysisScope,
} from '../shared/types/analysis.ts';
import { AuthorizationError, NotFoundError } from '../server/errors/AppError.ts';
import { db } from './index.ts';
import { analysisRuns, savedAnalyses, users } from './schema.ts';

function toSavedAnalysisRecord(
  row: typeof savedAnalyses.$inferSelect,
  creator?: { email: string | null; displayName: string | null } | null,
): SavedAnalysisRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    createdByUserId: String(row.createdByUserId),
    createdByEmail: creator?.email ?? null,
    createdByName: creator?.displayName ?? null,
    title: row.title,
    description: row.description,
    scope: row.scope as SavedAnalysisScope,
    datasetSourceType: row.datasetSourceType as AnalysisSourceType,
    datasetRefId: row.datasetRefId,
    datasetName: row.datasetName,
    datasetVersion: row.datasetVersion,
    pivotConfig: row.pivotConfig,
    filterConfig: row.filterConfig,
    chartConfig: row.chartConfig,
    lastSummary: row.lastSummary ?? null,
    approvalStatus: row.approvalStatus as AnalysisApprovalStatus,
    approvedByUserId:
      row.approvedByUserId !== null ? String(row.approvedByUserId) : null,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    linkedSubmissionId:
      row.linkedSubmissionId !== null && row.linkedSubmissionId !== undefined
        ? String(row.linkedSubmissionId)
        : null,
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAnalysisRunRecord(
  row: typeof analysisRuns.$inferSelect,
  extra?: { requesterEmail?: string | null; savedTitle?: string | null },
): AnalysisRunHistoryRecord {
  return {
    id: String(row.id),
    runCode: row.runCode,
    organizationId: String(row.organizationId),
    savedAnalysisId:
      row.savedAnalysisId !== null ? String(row.savedAnalysisId) : null,
    savedAnalysisTitle: extra?.savedTitle ?? null,
    requestedByUserId: String(row.requestedByUserId),
    requestedByEmail: extra?.requesterEmail ?? null,
    datasetSourceType: row.datasetSourceType as AnalysisSourceType,
    datasetRefId: row.datasetRefId,
    datasetVersion: row.datasetVersion,
    status: row.status as AnalysisRunStatus,
    totalSourceRows: row.totalSourceRows,
    filteredRows: row.filteredRows,
    resultRowsCount: row.resultRowsCount,
    executionMs: row.executionMs,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export async function listSavedAnalysesForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  page: number;
  limit: number;
  scopeFilter?: SavedAnalysisScope;
}): Promise<PaginatedResult<SavedAnalysisRecord>> {
  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  const conditions = [eq(savedAnalyses.organizationId, input.organizationId)];

  if (!isAdmin) {
    conditions.push(
      or(
        eq(savedAnalyses.scope, 'organization'),
        eq(savedAnalyses.createdByUserId, input.actorUserId),
      )!,
    );
  }
  if (input.scopeFilter) {
    conditions.push(eq(savedAnalyses.scope, input.scopeFilter));
  }

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(savedAnalyses)
    .where(and(...conditions));

  const offset = (input.page - 1) * input.limit;
  const rows = await db
    .select({
      analysis: savedAnalyses,
      creatorEmail: users.email,
      creatorName: users.displayName,
    })
    .from(savedAnalyses)
    .leftJoin(users, eq(savedAnalyses.createdByUserId, users.id))
    .where(and(...conditions))
    .orderBy(desc(savedAnalyses.updatedAt), desc(savedAnalyses.id))
    .limit(input.limit)
    .offset(offset);

  const totalNum = Number(total ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalNum / input.limit));

  return {
    items: rows.map((r) =>
      toSavedAnalysisRecord(r.analysis, {
        email: r.creatorEmail,
        displayName: r.creatorName,
      }),
    ),
    page: input.page,
    limit: input.limit,
    total: totalNum,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function getSavedAnalysisForActor(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<SavedAnalysisRecord> {
  const [row] = await db
    .select({
      analysis: savedAnalyses,
      creatorEmail: users.email,
      creatorName: users.displayName,
    })
    .from(savedAnalyses)
    .leftJoin(users, eq(savedAnalyses.createdByUserId, users.id))
    .where(
      and(
        eq(savedAnalyses.id, input.analysisId),
        eq(savedAnalyses.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new NotFoundError('Saved analysis was not found in this organization.');
  }

  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  if (
    !isAdmin &&
    row.analysis.scope === 'private' &&
    row.analysis.createdByUserId !== input.actorUserId
  ) {
    throw new AuthorizationError(
      'You do not have access to another user’s private saved analysis.',
    );
  }

  return toSavedAnalysisRecord(row.analysis, {
    email: row.creatorEmail,
    displayName: row.creatorName,
  });
}

export async function createSavedAnalysisRecord(input: {
  organizationId: number;
  createdByUserId: number;
  title: string;
  description?: string | null;
  scope: SavedAnalysisScope;
  datasetSourceType: AnalysisSourceType;
  datasetRefId: string;
  datasetName: string;
  datasetVersion: string;
  pivotConfig: AnalysisPivotConfig;
  filterConfig: AnalysisFilterConfig;
  chartConfig: AnalysisChartConfig;
  lastSummary?: AnalysisStatisticalSummary | null;
}): Promise<SavedAnalysisRecord> {
  const now = new Date();
  const [inserted] = await db
    .insert(savedAnalyses)
    .values({
      organizationId: input.organizationId,
      createdByUserId: input.createdByUserId,
      title: input.title,
      description: input.description ?? null,
      scope: input.scope,
      datasetSourceType: input.datasetSourceType,
      datasetRefId: input.datasetRefId,
      datasetName: input.datasetName,
      datasetVersion: input.datasetVersion,
      pivotConfig: input.pivotConfig,
      filterConfig: input.filterConfig,
      chartConfig: input.chartConfig,
      lastSummary: input.lastSummary ?? null,
      approvalStatus: 'DRAFT',
      lastRunAt: input.lastSummary ? now : null,
    })
    .returning();

  return toSavedAnalysisRecord(inserted);
}

export async function updateSavedAnalysisRecord(input: {
  organizationId: number;
  analysisId: number;
  title?: string;
  description?: string | null;
  scope?: SavedAnalysisScope;
  datasetSourceType?: AnalysisSourceType;
  datasetRefId?: string;
  datasetName?: string;
  datasetVersion?: string;
  pivotConfig?: AnalysisPivotConfig;
  filterConfig?: AnalysisFilterConfig;
  chartConfig?: AnalysisChartConfig;
  lastSummary?: AnalysisStatisticalSummary | null;
}): Promise<SavedAnalysisRecord> {
  const updateSet: Partial<typeof savedAnalyses.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.title !== undefined) updateSet.title = input.title;
  if (input.description !== undefined) updateSet.description = input.description;
  if (input.scope !== undefined) updateSet.scope = input.scope;
  if (input.datasetSourceType !== undefined)
    updateSet.datasetSourceType = input.datasetSourceType;
  if (input.datasetRefId !== undefined)
    updateSet.datasetRefId = input.datasetRefId;
  if (input.datasetName !== undefined) updateSet.datasetName = input.datasetName;
  if (input.datasetVersion !== undefined)
    updateSet.datasetVersion = input.datasetVersion;
  if (input.pivotConfig !== undefined) updateSet.pivotConfig = input.pivotConfig;
  if (input.filterConfig !== undefined)
    updateSet.filterConfig = input.filterConfig;
  if (input.chartConfig !== undefined) updateSet.chartConfig = input.chartConfig;
  if (input.lastSummary !== undefined) {
    updateSet.lastSummary = input.lastSummary;
    updateSet.lastRunAt = new Date();
  }

  const [updated] = await db
    .update(savedAnalyses)
    .set(updateSet)
    .where(
      and(
        eq(savedAnalyses.id, input.analysisId),
        eq(savedAnalyses.organizationId, input.organizationId),
      ),
    )
    .returning();

  if (!updated) {
    throw new NotFoundError('Saved analysis was not found.');
  }
  return toSavedAnalysisRecord(updated);
}

export async function approveSavedAnalysisRecord(input: {
  organizationId: number;
  analysisId: number;
  approvedByUserId: number;
}): Promise<SavedAnalysisRecord> {
  const now = new Date();
  const [updated] = await db
    .update(savedAnalyses)
    .set({
      approvalStatus: 'APPROVED',
      scope: 'organization',
      approvedByUserId: input.approvedByUserId,
      approvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(savedAnalyses.id, input.analysisId),
        eq(savedAnalyses.organizationId, input.organizationId),
      ),
    )
    .returning();

  if (!updated) {
    throw new NotFoundError('Saved analysis was not found.');
  }
  return toSavedAnalysisRecord(updated);
}

export async function setSavedAnalysisLinkedSubmission(input: {
  organizationId: number;
  analysisId: number;
  submissionId: number;
  approvalStatus?: AnalysisApprovalStatus;
}): Promise<SavedAnalysisRecord> {
  const now = new Date();
  const [updated] = await db
    .update(savedAnalyses)
    .set({
      linkedSubmissionId: input.submissionId,
      ...(input.approvalStatus ? { approvalStatus: input.approvalStatus } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(savedAnalyses.id, input.analysisId),
        eq(savedAnalyses.organizationId, input.organizationId),
      ),
    )
    .returning();

  if (!updated) {
    throw new NotFoundError('Saved analysis was not found.');
  }
  return toSavedAnalysisRecord(updated);
}

export async function deleteSavedAnalysisRecord(input: {
  organizationId: number;
  analysisId: number;
}): Promise<void> {
  const [deleted] = await db
    .delete(savedAnalyses)
    .where(
      and(
        eq(savedAnalyses.id, input.analysisId),
        eq(savedAnalyses.organizationId, input.organizationId),
      ),
    )
    .returning({ id: savedAnalyses.id });

  if (!deleted) {
    throw new NotFoundError('Saved analysis was not found.');
  }
}

export async function findCachedAnalysisRun(input: {
  organizationId: number;
  cacheKey: string;
}): Promise<(typeof analysisRuns.$inferSelect) | null> {
  const now = new Date();
  const [row] = await db
    .select()
    .from(analysisRuns)
    .where(
      and(
        eq(analysisRuns.organizationId, input.organizationId),
        eq(analysisRuns.cacheKey, input.cacheKey),
        eq(analysisRuns.status, 'COMPLETED'),
        gt(analysisRuns.expiresAt, now),
      ),
    )
    .orderBy(desc(analysisRuns.createdAt))
    .limit(1);

  return row ?? null;
}

export async function createAnalysisRunRecord(input: {
  organizationId: number;
  savedAnalysisId?: number | null;
  requestedByUserId: number;
  datasetSourceType: AnalysisSourceType;
  datasetRefId: string;
  datasetVersion: string;
  cacheKey: string;
  status: AnalysisRunStatus;
  configSnapshot: {
    pivotConfig: AnalysisPivotConfig;
    filterConfig: AnalysisFilterConfig;
    chartConfig: AnalysisChartConfig;
  };
  ttlMinutes?: number;
}): Promise<typeof analysisRuns.$inferSelect> {
  const runCode = `ANA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const expiresAt = new Date(
    Date.now() + (input.ttlMinutes ?? 30) * 60 * 1000,
  );
  const [inserted] = await db
    .insert(analysisRuns)
    .values({
      runCode,
      organizationId: input.organizationId,
      savedAnalysisId: input.savedAnalysisId ?? null,
      requestedByUserId: input.requestedByUserId,
      datasetSourceType: input.datasetSourceType,
      datasetRefId: input.datasetRefId,
      datasetVersion: input.datasetVersion,
      cacheKey: input.cacheKey,
      status: input.status,
      configSnapshot: input.configSnapshot,
      expiresAt,
    })
    .returning();

  return inserted;
}

export async function markAnalysisRunCompleted(input: {
  runId: number;
  totalSourceRows: number;
  filteredRows: number;
  resultRowsCount: number;
  executionMs: number;
  resultSnapshot: AnalysisExecutionResult | null;
}): Promise<typeof analysisRuns.$inferSelect> {
  const [updated] = await db
    .update(analysisRuns)
    .set({
      status: 'COMPLETED',
      totalSourceRows: input.totalSourceRows,
      filteredRows: input.filteredRows,
      resultRowsCount: input.resultRowsCount,
      executionMs: input.executionMs,
      resultSnapshot: input.resultSnapshot,
      errorMessage: null,
      completedAt: new Date(),
    })
    .where(eq(analysisRuns.id, input.runId))
    .returning();

  return updated;
}

export async function markAnalysisRunFailed(input: {
  runId: number;
  executionMs: number;
  errorMessage: string;
}): Promise<void> {
  await db
    .update(analysisRuns)
    .set({
      status: 'FAILED',
      executionMs: input.executionMs,
      errorMessage: input.errorMessage.slice(0, 1000),
      completedAt: new Date(),
    })
    .where(eq(analysisRuns.id, input.runId));
}

export async function listAnalysisRunHistoryForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  page: number;
  limit: number;
}): Promise<PaginatedResult<AnalysisRunHistoryRecord>> {
  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  const conditions = [eq(analysisRuns.organizationId, input.organizationId)];
  if (!isAdmin) {
    conditions.push(eq(analysisRuns.requestedByUserId, input.actorUserId));
  }

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(analysisRuns)
    .where(and(...conditions));

  const offset = (input.page - 1) * input.limit;
  const rows = await db
    .select({
      run: analysisRuns,
      requesterEmail: users.email,
      savedTitle: savedAnalyses.title,
    })
    .from(analysisRuns)
    .leftJoin(users, eq(analysisRuns.requestedByUserId, users.id))
    .leftJoin(
      savedAnalyses,
      eq(analysisRuns.savedAnalysisId, savedAnalyses.id),
    )
    .where(and(...conditions))
    .orderBy(desc(analysisRuns.createdAt), desc(analysisRuns.id))
    .limit(input.limit)
    .offset(offset);

  const totalNum = Number(total ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalNum / input.limit));

  return {
    items: rows.map((r) =>
      toAnalysisRunRecord(r.run, {
        requesterEmail: r.requesterEmail,
        savedTitle: r.savedTitle,
      }),
    ),
    page: input.page,
    limit: input.limit,
    total: totalNum,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function getAnalysisRunByIdForActor(input: {
  organizationId: number;
  runId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<{
  record: AnalysisRunHistoryRecord;
  resultSnapshot: AnalysisExecutionResult | null;
}> {
  const [row] = await db
    .select({
      run: analysisRuns,
      requesterEmail: users.email,
      savedTitle: savedAnalyses.title,
    })
    .from(analysisRuns)
    .leftJoin(users, eq(analysisRuns.requestedByUserId, users.id))
    .leftJoin(
      savedAnalyses,
      eq(analysisRuns.savedAnalysisId, savedAnalyses.id),
    )
    .where(
      and(
        eq(analysisRuns.id, input.runId),
        eq(analysisRuns.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new NotFoundError('Analysis run was not found in this organization.');
  }

  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  if (!isAdmin && row.run.requestedByUserId !== input.actorUserId) {
    throw new AuthorizationError(
      'You do not have permission to inspect another user’s analysis run.',
    );
  }

  return {
    record: toAnalysisRunRecord(row.run, {
      requesterEmail: row.requesterEmail,
      savedTitle: row.savedTitle,
    }),
    resultSnapshot: row.run.resultSnapshot ?? null,
  };
}

export async function countActiveInFlightAnalysisRuns(): Promise<number> {
  const [{ activeRuns }] = await db
    .select({ activeRuns: sql<number>`count(*)::int` })
    .from(analysisRuns)
    .where(inArray(analysisRuns.status, ['QUEUED', 'RUNNING']));

  return Number(activeRuns ?? 0);
}
