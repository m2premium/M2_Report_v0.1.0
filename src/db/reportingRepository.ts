import crypto from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  collectForms,
  collectRecords,
  collectSyncLogs,
  organizationAuditEvents,
  organizationMemberships,
  organizations,
  organizationSubscriptions,
  reportRuns,
  savedAnalyses,
  savedReports,
  submissions,
  users,
  validationJobs,
} from './schema.ts';
import type { PaginatedResult } from '../shared/types/common.ts';
import type {
  ReportCategoryId,
  ReportExecutionResult,
  ReportFilterInput,
  ReportRunRecord,
  ReportRunStatus,
  ReportSummaryMetric,
  SavedReportRecord,
} from '../shared/types/reporting.ts';
import { AuthorizationError, NotFoundError } from '../server/errors/AppError.ts';

function normalizeRunStatus(val: string): ReportRunStatus {
  if (
    val === 'QUEUED' ||
    val === 'RUNNING' ||
    val === 'COMPLETED' ||
    val === 'FAILED'
  ) {
    return val;
  }
  return 'COMPLETED';
}

function generateRunCode(): string {
  return `RPT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function buildActorScopeKey(input: {
  role: string;
  organizationId: number | null;
  userId: number;
}): string {
  if (input.role === 'super_admin' && input.organizationId === null) {
    return 'platform';
  }
  if (input.role === 'super_admin' || input.role === 'org_admin') {
    return `org:${input.organizationId}:admin`;
  }
  return `org:${input.organizationId}:user:${input.userId}`;
}

export async function getScopeFreshnessSignature(input: {
  organizationId: number | null;
}): Promise<string> {
  if (input.organizationId === null) {
    const result = await db.execute(sql`
      SELECT
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM organizations WHERE deleted_at IS NULL) AS o,
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM users) AS u,
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM organization_subscriptions) AS sub,
        (SELECT count(*) || ':' || coalesce(max(coalesce(decided_at, created_at))::text, '') FROM subscription_approvals) AS suba,
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM validation_jobs) AS vj,
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM collect_records WHERE status <> 'DELETED') AS cr,
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM saved_analyses) AS sa,
        (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM submissions WHERE deleted_at IS NULL AND archived_at IS NULL) AS s,
        (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM audit_events) AS ae
    `);
    const row = (result.rows?.[0] as Record<string, string> | undefined) ?? {};
    return [row.o, row.u, row.sub, row.suba, row.vj, row.cr, row.sa, row.s, row.ae].join('|');
  }

  const orgId = input.organizationId;
  const result = await db.execute(sql`
    SELECT
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM organization_memberships WHERE organization_id = ${orgId}) AS om,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM user_registration_requests WHERE organization_id = ${orgId}) AS urr,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM staff_registration_links WHERE organization_id = ${orgId}) AS srl,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM attendance_sessions WHERE organization_id = ${orgId}) AS ats,
      (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM attendance_exceptions WHERE organization_id = ${orgId}) AS ate,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM validation_jobs WHERE organization_id = ${orgId}) AS vj,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM collect_forms WHERE organization_id = ${orgId} AND status <> 'ARCHIVED') AS cf,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM collect_records WHERE organization_id = ${orgId} AND status <> 'DELETED') AS cr,
      (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM collect_sync_logs WHERE organization_id = ${orgId}) AS csl,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM saved_analyses WHERE organization_id = ${orgId}) AS sa,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM submissions WHERE organization_id = ${orgId} AND deleted_at IS NULL AND archived_at IS NULL) AS s,
      (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM organization_audit_events WHERE organization_id = ${orgId}) AS oae
  `);
  const row = (result.rows?.[0] as Record<string, string> | undefined) ?? {};
  return [row.om, row.urr, row.srl, row.ats, row.ate, row.vj, row.cf, row.cr, row.csl, row.sa, row.s, row.oae].join('|');
}

export async function countActiveInFlightReportRuns(): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(reportRuns)
    .where(inArray(reportRuns.status, ['QUEUED', 'RUNNING']));
  return Number(row?.value ?? 0);
}

export async function createReportRunRecord(input: {
  organizationId: number | null;
  savedReportId?: number | null;
  requestedByUserId: number;
  actorScope: string;
  reportCategory: ReportCategoryId;
  cacheKey: string;
  filtersSnapshot: ReportFilterInput;
  status: ReportRunStatus;
}): Promise<{ id: number; runCode: string }> {
  const runCode = generateRunCode();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  const [inserted] = await db
    .insert(reportRuns)
    .values({
      runCode,
      organizationId: input.organizationId,
      savedReportId: input.savedReportId ?? null,
      requestedByUserId: input.requestedByUserId,
      actorScope: input.actorScope,
      reportCategory: input.reportCategory,
      cacheKey: input.cacheKey,
      filtersSnapshot: input.filtersSnapshot,
      status: input.status,
      expiresAt,
    })
    .returning({ id: reportRuns.id, runCode: reportRuns.runCode });
  return inserted;
}

export async function markReportRunCompleted(input: {
  runId: number;
  rowCount: number;
  executionMs: number;
  resultSnapshot: ReportExecutionResult;
}): Promise<void> {
  await db
    .update(reportRuns)
    .set({
      status: 'COMPLETED',
      rowCount: input.rowCount,
      executionMs: input.executionMs,
      resultSnapshot: input.resultSnapshot,
      completedAt: new Date(),
    })
    .where(eq(reportRuns.id, input.runId));
}

export async function markReportRunFailed(input: {
  runId: number;
  executionMs: number;
  errorMessage: string;
}): Promise<void> {
  await db
    .update(reportRuns)
    .set({
      status: 'FAILED',
      executionMs: input.executionMs,
      errorMessage: input.errorMessage,
      completedAt: new Date(),
    })
    .where(eq(reportRuns.id, input.runId));
}

export async function getReportRunForActor(input: {
  runId: number;
  actorRole: string;
  actorUserId: number;
  organizationId: number | null;
}): Promise<{
  record: ReportRunRecord;
  resultSnapshot: ReportExecutionResult | null;
}> {
  const [row] = await db
    .select({
      run: reportRuns,
      email: users.email,
    })
    .from(reportRuns)
    .leftJoin(users, eq(reportRuns.requestedByUserId, users.id))
    .where(eq(reportRuns.id, input.runId))
    .limit(1);

  if (!row) {
    throw new NotFoundError('Report run was not found.');
  }

  if (input.actorRole !== 'super_admin') {
    if (
      row.run.organizationId === null ||
      row.run.organizationId !== input.organizationId
    ) {
      throw new NotFoundError('Report run was not found in this organization.');
    }
    if (
      input.actorRole === 'org_user' &&
      row.run.requestedByUserId !== input.actorUserId
    ) {
      throw new AuthorizationError(
        'You may only inspect report runs that you initiated.',
      );
    }
  }

  return {
    record: {
      id: String(row.run.id),
      runCode: row.run.runCode,
      organizationId:
        row.run.organizationId !== null ? String(row.run.organizationId) : null,
      savedReportId:
        row.run.savedReportId !== null ? String(row.run.savedReportId) : null,
      requestedByUserId: String(row.run.requestedByUserId),
      requestedByEmail: row.email ?? null,
      reportCategory: row.run.reportCategory as ReportCategoryId,
      status: normalizeRunStatus(row.run.status),
      rowCount: row.run.rowCount,
      executionMs: row.run.executionMs,
      errorMessage: row.run.errorMessage,
      createdAt: row.run.createdAt.toISOString(),
      completedAt: row.run.completedAt?.toISOString() ?? null,
    },
    resultSnapshot: row.run.resultSnapshot ?? null,
  };
}

export async function listReportRunsForActor(input: {
  actorRole: string;
  actorUserId: number;
  organizationId: number | null;
  page: number;
  limit: number;
}): Promise<PaginatedResult<ReportRunRecord>> {
  const offset = (input.page - 1) * input.limit;

  const conditions = [];
  if (input.actorRole === 'super_admin' && input.organizationId === null) {
    // Platform-wide or personal super admin runs
  } else if (input.organizationId !== null) {
    conditions.push(eq(reportRuns.organizationId, input.organizationId));
    if (input.actorRole === 'org_user') {
      conditions.push(eq(reportRuns.requestedByUserId, input.actorUserId));
    }
  } else {
    conditions.push(eq(reportRuns.requestedByUserId, input.actorUserId));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [countRow] = await db
    .select({ value: count() })
    .from(reportRuns)
    .where(whereClause);

  const rows = await db
    .select({
      run: reportRuns,
      email: users.email,
    })
    .from(reportRuns)
    .leftJoin(users, eq(reportRuns.requestedByUserId, users.id))
    .where(whereClause)
    .orderBy(desc(reportRuns.createdAt), desc(reportRuns.id))
    .limit(input.limit)
    .offset(offset);

  const total = Number(countRow?.value ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / input.limit));

  return {
    items: rows.map((row) => ({
      id: String(row.run.id),
      runCode: row.run.runCode,
      organizationId:
        row.run.organizationId !== null ? String(row.run.organizationId) : null,
      savedReportId:
        row.run.savedReportId !== null ? String(row.run.savedReportId) : null,
      requestedByUserId: String(row.run.requestedByUserId),
      requestedByEmail: row.email ?? null,
      reportCategory: row.run.reportCategory as ReportCategoryId,
      status: normalizeRunStatus(row.run.status),
      rowCount: row.run.rowCount,
      executionMs: row.run.executionMs,
      errorMessage: row.run.errorMessage,
      createdAt: row.run.createdAt.toISOString(),
      completedAt: row.run.completedAt?.toISOString() ?? null,
    })),
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function createSavedReportRecord(input: {
  organizationId: number | null;
  createdByUserId: number;
  scope: 'platform' | 'organization' | 'private';
  title: string;
  description: string | null;
  reportCategory: ReportCategoryId;
  filters: Omit<ReportFilterInput, 'page' | 'pageSize' | 'asyncBackground' | 'savedReportId'>;
  lastSummary: ReportSummaryMetric[];
}): Promise<SavedReportRecord> {
  const [inserted] = await db
    .insert(savedReports)
    .values({
      organizationId: input.organizationId,
      createdByUserId: input.createdByUserId,
      scope: input.scope,
      title: input.title,
      description: input.description,
      reportCategory: input.reportCategory,
      filters: input.filters,
      lastSummary: input.lastSummary,
    })
    .returning();

  const [creator] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, inserted.createdByUserId))
    .limit(1);

  return {
    id: String(inserted.id),
    organizationId:
      inserted.organizationId !== null ? String(inserted.organizationId) : null,
    createdByUserId: String(inserted.createdByUserId),
    createdByEmail: creator?.email ?? null,
    scope:
      inserted.scope === 'platform' || inserted.scope === 'organization'
        ? inserted.scope
        : 'private',
    title: inserted.title,
    description: inserted.description,
    reportCategory: inserted.reportCategory as ReportCategoryId,
    filters: inserted.filters,
    lastSummary: inserted.lastSummary,
    createdAt: inserted.createdAt.toISOString(),
    updatedAt: inserted.updatedAt.toISOString(),
  };
}

export async function listSavedReportsForActor(input: {
  actorRole: string;
  actorUserId: number;
  organizationId: number | null;
  page: number;
  limit: number;
}): Promise<PaginatedResult<SavedReportRecord>> {
  const offset = (input.page - 1) * input.limit;

  let whereClause;
  if (input.actorRole === 'super_admin' && input.organizationId === null) {
    whereClause = or(
      eq(savedReports.scope, 'platform'),
      eq(savedReports.createdByUserId, input.actorUserId),
    );
  } else if (input.actorRole === 'org_admin' || input.actorRole === 'super_admin') {
    whereClause = eq(savedReports.organizationId, input.organizationId!);
  } else {
    whereClause = and(
      eq(savedReports.organizationId, input.organizationId!),
      or(
        eq(savedReports.scope, 'organization'),
        eq(savedReports.createdByUserId, input.actorUserId),
      ),
    );
  }

  const [countRow] = await db
    .select({ value: count() })
    .from(savedReports)
    .where(whereClause);

  const rows = await db
    .select({
      report: savedReports,
      email: users.email,
    })
    .from(savedReports)
    .leftJoin(users, eq(savedReports.createdByUserId, users.id))
    .where(whereClause)
    .orderBy(desc(savedReports.updatedAt), desc(savedReports.id))
    .limit(input.limit)
    .offset(offset);

  const total = Number(countRow?.value ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / input.limit));

  return {
    items: rows.map((row) => ({
      id: String(row.report.id),
      organizationId:
        row.report.organizationId !== null
          ? String(row.report.organizationId)
          : null,
      createdByUserId: String(row.report.createdByUserId),
      createdByEmail: row.email ?? null,
      scope:
        row.report.scope === 'platform' || row.report.scope === 'organization'
          ? row.report.scope
          : 'private',
      title: row.report.title,
      description: row.report.description,
      reportCategory: row.report.reportCategory as ReportCategoryId,
      filters: row.report.filters,
      lastSummary: row.report.lastSummary,
      createdAt: row.report.createdAt.toISOString(),
      updatedAt: row.report.updatedAt.toISOString(),
    })),
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function getSavedReportForActor(input: {
  savedReportId: number;
  actorRole: string;
  actorUserId: number;
  organizationId: number | null;
}): Promise<SavedReportRecord> {
  const [row] = await db
    .select({
      report: savedReports,
      email: users.email,
    })
    .from(savedReports)
    .leftJoin(users, eq(savedReports.createdByUserId, users.id))
    .where(eq(savedReports.id, input.savedReportId))
    .limit(1);

  if (!row) {
    throw new NotFoundError('Saved report was not found.');
  }

  if (input.actorRole !== 'super_admin') {
    if (
      row.report.organizationId === null ||
      row.report.organizationId !== input.organizationId
    ) {
      throw new NotFoundError('Saved report was not found in this organization.');
    }
    if (
      input.actorRole === 'org_user' &&
      row.report.scope === 'private' &&
      row.report.createdByUserId !== input.actorUserId
    ) {
      throw new AuthorizationError(
        'You do not have permission to access another user’s private saved report.',
      );
    }
  }

  return {
    id: String(row.report.id),
    organizationId:
      row.report.organizationId !== null
        ? String(row.report.organizationId)
        : null,
    createdByUserId: String(row.report.createdByUserId),
    createdByEmail: row.email ?? null,
    scope:
      row.report.scope === 'platform' || row.report.scope === 'organization'
        ? row.report.scope
        : 'private',
    title: row.report.title,
    description: row.report.description,
    reportCategory: row.report.reportCategory as ReportCategoryId,
    filters: row.report.filters,
    lastSummary: row.report.lastSummary,
    createdAt: row.report.createdAt.toISOString(),
    updatedAt: row.report.updatedAt.toISOString(),
  };
}

export async function deleteSavedReportRecord(input: {
  savedReportId: number;
  actorRole: string;
  actorUserId: number;
  organizationId: number | null;
}): Promise<SavedReportRecord> {
  const existing = await getSavedReportForActor(input);

  const isOwner = Number(existing.createdByUserId) === input.actorUserId;
  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';

  if (!isOwner && !isAdmin) {
    throw new AuthorizationError(
      'You may only delete saved reports that you created.',
    );
  }

  await db
    .delete(savedReports)
    .where(
      input.actorRole === 'super_admin' && existing.organizationId === null
        ? and(
            eq(savedReports.id, input.savedReportId),
            isNull(savedReports.organizationId),
          )
        : eq(savedReports.id, input.savedReportId),
    );

  return existing;
}
