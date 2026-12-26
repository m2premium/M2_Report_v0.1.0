import crypto from 'node:crypto';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
} from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  buildActorScopeKey,
  createReportRunRecord,
  createSavedReportRecord,
  deleteSavedReportRecord,
  getReportRunForActor,
  getSavedReportForActor,
  listReportRunsForActor,
  listSavedReportsForActor,
  markReportRunCompleted,
  markReportRunFailed,
} from '../../db/reportingRepository.ts';
import {
  attendanceSessions,
  auditEvents,
  collectForms,
  collectRecords,
  collectSyncLogs,
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizations,
  savedAnalyses,
  submissions,
  users,
  validationJobs,
} from '../../db/schema.ts';
import { getExportJobById } from '../../db/storageRepository.ts';
import { evaluateMemberModulePermission } from '../../db/userManagementRepository.ts';
import type { AnalysisChartProjection } from '../../shared/types/analysis.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ReportCategoryId,
  ReportCategoryOption,
  ReportColumnDef,
  ReportExecutionResult,
  ReportFilterInput,
  ReportRunRecord,
  ReportSummaryMetric,
  ReportingMetadataResponse,
  ReportingModuleFilter,
  SavedReportRecord,
} from '../../shared/types/reporting.ts';
import type {
  ExportJobRecord,
  OrganizationStatus,
  PdfFormattingOptions,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { resolveDateRange, formatTimestampBucket, getDateBucketFormat } from './dateRangeService.ts';
import { auditLogger } from './platformServices.ts';
import {
  getReportingCached,
  invalidateReportingCache,
  setReportingCached,
} from './reportingCacheService.ts';
import {
  processExportQueueBatch,
  requestBackgroundExport,
} from './storageService.ts';

export const REPORT_CATEGORIES: readonly ReportCategoryOption[] = [
  {
    id: 'validation_activities',
    label: 'Validation Activities',
    description: 'Validation jobs, processed row counts, valid/failed metrics, and verification mode.',
    defaultModule: 'm2-validation',
  },
  {
    id: 'collect_submissions',
    label: 'Collect Submissions',
    description: 'Field records captured per form, collector, sync status, and approval snapshot.',
    defaultModule: 'm2-collect',
  },
  {
    id: 'approved_submissions',
    label: 'Approved Submissions',
    description: 'Submissions approved and queued or forwarded across Validation, Collect, and Analysis.',
    defaultModule: 'm2-approval',
  },
  {
    id: 'rejected_submissions',
    label: 'Rejected Submissions',
    description: 'Submissions rejected during review with reviewer attribution and rejection reasons.',
    defaultModule: 'm2-approval',
  },
  {
    id: 'user_activities',
    label: 'User Activities',
    description: 'Audited user actions across modules (administrators see team actions; users see own actions).',
    defaultModule: 'all',
  },
  {
    id: 'organization_activities',
    label: 'Organization Activities',
    description: 'Organization governance, workflow, file, and system audit events.',
    defaultModule: 'all',
    adminOnly: true,
  },
  {
    id: 'analysis_results',
    label: 'Analysis Results',
    description: 'Saved analytical models, source datasets, row totals, and approval status.',
    defaultModule: 'm2-analysis',
  },
  {
    id: 'synchronization_activities',
    label: 'Synchronization Activities',
    description: 'Offline-to-cloud sync attempts, outcomes, conflicts, and retry durations.',
    defaultModule: 'm2-collect',
  },
  {
    id: 'attendance_activities',
    label: 'Attendance & GPS Activities',
    description: 'Staff clock-in/clock-out logs, Work LGA geofence status, worked duration, and overrides.',
    defaultModule: 'all',
  },
];

const APPROVED_SUBMISSION_STATUSES = [
  'APPROVED',
  'FORWARDING',
  'FORWARDED',
  'FORWARD_FAILED',
];

function getCategoryMeta(category: ReportCategoryId): ReportCategoryOption {
  const found = REPORT_CATEGORIES.find((c) => c.id === category);
  if (!found) {
    throw new ValidationError(`Unsupported report category "${category}".`);
  }
  return found;
}

function normalizeOrgStatus(val: string): OrganizationStatus {
  if (
    val === 'PENDING' ||
    val === 'ACTIVE' ||
    val === 'SUSPENDED' ||
    val === 'INACTIVE' ||
    val === 'CLOSED'
  ) {
    return val;
  }
  return 'PENDING';
}

function resolveEffectiveReportOrgId(input: {
  actorRole: PlatformRole;
  tenantOrganizationId: number | null;
  requestedOrganizationId?: string;
}): number | null {
  if (input.actorRole === 'super_admin') {
    if (
      input.requestedOrganizationId &&
      input.requestedOrganizationId !== 'all'
    ) {
      const parsed = Number(input.requestedOrganizationId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new ValidationError('Invalid organizationId filter.');
      }
      return parsed;
    }
    if (input.requestedOrganizationId === 'all') {
      return null;
    }
    return input.tenantOrganizationId;
  }

  if (input.tenantOrganizationId === null) {
    throw new AuthorizationError(
      'An active organization workspace is required for reporting.',
    );
  }

  if (
    input.requestedOrganizationId &&
    input.requestedOrganizationId !== 'all' &&
    Number(input.requestedOrganizationId) !== input.tenantOrganizationId
  ) {
    throw new AuthorizationError(
      'Cross-organization report queries are forbidden.',
    );
  }

  return input.tenantOrganizationId;
}

function resolveEffectiveUserFilter(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  requestedUserId?: string;
}): number | null {
  if (!input.requestedUserId || input.requestedUserId === 'all') {
    return input.actorRole === 'org_user' ? input.actorUserId : null;
  }

  const parsed = Number(input.requestedUserId);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError('Invalid userId filter.');
  }

  if (input.actorRole === 'org_user' && parsed !== input.actorUserId) {
    throw new AuthorizationError(
      'You may only filter reports for your own account.',
    );
  }

  return parsed;
}

export async function assertReportingPermission(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  organizationId: number | null;
  action: 'view' | 'create' | 'export';
}): Promise<void> {
  if (input.actorRole === 'super_admin' || input.actorRole === 'org_admin') {
    return;
  }
  if (input.organizationId === null) {
    throw new AuthorizationError('Active organization workspace is required.');
  }
  const ok = await evaluateMemberModulePermission({
    organizationId: input.organizationId,
    userId: input.actorUserId,
    effectiveRole: input.actorRole,
    domain: 'reports',
    action: input.action === 'export' ? 'export' : 'view',
  });
  if (!ok) {
    throw new AuthorizationError(
      `You do not hold reports:${input.action} permission in this organization.`,
    );
  }
}

export async function getReportingMetadataForActor(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
}): Promise<ReportingMetadataResponse> {
  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';

  let canViewReports = isAdmin;
  let canExportReports = isAdmin;
  let timezone = 'UTC';

  if (input.tenantOrganizationId !== null) {
    const [settings] = await db
      .select({ timezone: organizationSettings.timezone })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, input.tenantOrganizationId))
      .limit(1);
    if (settings?.timezone) {
      timezone = settings.timezone;
    }

    if (input.actorRole === 'org_user') {
      [canViewReports, canExportReports] = await Promise.all([
        evaluateMemberModulePermission({
          organizationId: input.tenantOrganizationId,
          userId: input.actorUserId,
          effectiveRole: input.actorRole,
          domain: 'reports',
          action: 'view',
        }),
        evaluateMemberModulePermission({
          organizationId: input.tenantOrganizationId,
          userId: input.actorUserId,
          effectiveRole: input.actorRole,
          domain: 'reports',
          action: 'export',
        }),
      ]);
    }
  }

  const orgRows =
    input.actorRole === 'super_admin'
      ? await db
          .select({
            id: organizations.id,
            name: organizations.name,
            code: organizations.code,
            status: organizations.status,
          })
          .from(organizations)
          .where(isNull(organizations.deletedAt))
          .orderBy(organizations.name)
      : input.tenantOrganizationId !== null
        ? await db
            .select({
              id: organizations.id,
              name: organizations.name,
              code: organizations.code,
              status: organizations.status,
            })
            .from(organizations)
            .where(
              and(
                eq(organizations.id, input.tenantOrganizationId),
                isNull(organizations.deletedAt),
              ),
            )
        : [];

  const memberRows =
    input.tenantOrganizationId !== null
      ? input.actorRole === 'org_user'
        ? await db
            .select({
              id: users.id,
              email: users.email,
              displayName: users.displayName,
              assignedUid: users.assignedUid,
            })
            .from(users)
            .where(eq(users.id, input.actorUserId))
        : await db
            .select({
              id: users.id,
              email: users.email,
              displayName: users.displayName,
              assignedUid: users.assignedUid,
            })
            .from(organizationMemberships)
            .innerJoin(users, eq(organizationMemberships.userId, users.id))
            .where(
              eq(
                organizationMemberships.organizationId,
                input.tenantOrganizationId,
              ),
            )
            .orderBy(users.email)
      : [];

  const valJobConditions = [];
  if (input.tenantOrganizationId !== null) {
    valJobConditions.push(
      eq(validationJobs.organizationId, input.tenantOrganizationId),
    );
  }
  if (input.actorRole === 'org_user') {
    valJobConditions.push(eq(validationJobs.createdByUserId, input.actorUserId));
  }
  const jobRows =
    canViewReports &&
    (input.tenantOrganizationId !== null || input.actorRole === 'super_admin')
      ? await db
          .select({
            id: validationJobs.id,
            jobCode: validationJobs.jobCode,
            fileName: validationJobs.fileName,
          })
          .from(validationJobs)
          .where(valJobConditions.length > 0 ? and(...valJobConditions) : undefined)
          .orderBy(desc(validationJobs.createdAt))
          .limit(40)
      : [];

  const formConditions = [];
  if (input.tenantOrganizationId !== null) {
    formConditions.push(
      eq(collectForms.organizationId, input.tenantOrganizationId),
    );
  }
  const formRows =
    canViewReports &&
    (input.tenantOrganizationId !== null || input.actorRole === 'super_admin')
      ? await db
          .select({
            id: collectForms.id,
            formCode: collectForms.formCode,
            title: collectForms.title,
          })
          .from(collectForms)
          .where(formConditions.length > 0 ? and(...formConditions) : undefined)
          .orderBy(desc(collectForms.createdAt))
          .limit(40)
      : [];

  return {
    role: input.actorRole,
    organizationId:
      input.tenantOrganizationId !== null
        ? String(input.tenantOrganizationId)
        : null,
    timezone,
    categories: REPORT_CATEGORIES.filter(
      (cat) => isAdmin || !cat.adminOnly,
    ),
    organizations: orgRows.map((o) => ({
      id: String(o.id),
      name: o.name,
      code: o.code,
      status: normalizeOrgStatus(o.status),
    })),
    users: memberRows.map((u) => ({
      id: String(u.id),
      email: u.email,
      displayName: u.displayName,
      assignedUid: u.assignedUid,
    })),
    validationJobs: jobRows.map((j) => ({
      id: String(j.id),
      jobCode: j.jobCode,
      fileName: j.fileName,
    })),
    collectForms: formRows.map((f) => ({
      id: String(f.id),
      formCode: f.formCode,
      title: f.title,
    })),
    permissions: {
      canViewReports,
      canCreateReports: canViewReports,
      canExportReports,
    },
  };
}

interface ComputedDataset {
  columns: readonly ReportColumnDef[];
  allRows: Record<string, unknown>[];
  summary: readonly ReportSummaryMetric[];
  chart: AnalysisChartProjection;
}

async function computeReportDataset(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  organizationId: number | null;
  filterUserId: number | null;
  moduleFilter: ReportingModuleFilter;
  filters: ReportFilterInput;
  fromDate: Date;
  toDate: Date;
  timezone: string;
}): Promise<ComputedDataset> {
  const category = input.filters.category;
  const searchTerm = (input.filters.search ?? '').trim().toLowerCase();
  const validationJobId =
    input.filters.validationJobId &&
    Number.isInteger(Number(input.filters.validationJobId)) &&
    Number(input.filters.validationJobId) > 0
      ? Number(input.filters.validationJobId)
      : null;
  const formId =
    input.filters.formId &&
    Number.isInteger(Number(input.filters.formId)) &&
    Number(input.filters.formId) > 0
      ? Number(input.filters.formId)
      : null;
  const approvalStatusFilter = (input.filters.approvalStatus ?? '')
    .trim()
    .toUpperCase();

  const matchesSearch = (values: unknown[]): boolean => {
    if (!searchTerm) return true;
    return values.some((v) =>
      String(v ?? '')
        .toLowerCase()
        .includes(searchTerm),
    );
  };

  if (category === 'organization_activities' && input.actorRole === 'org_user') {
    throw new AuthorizationError(
      'Organization-wide activity reports are restricted to administrators.',
    );
  }

  // Build org name lookup for super_admin cross-org display
  const allOrgNames =
    input.organizationId === null
      ? new Map(
          (
            await db
              .select({ id: organizations.id, name: organizations.name })
              .from(organizations)
              .where(isNull(organizations.deletedAt))
          ).map((o) => [o.id, o.name]),
        )
      : null;

  if (category === 'validation_activities') {
    if (input.moduleFilter !== 'all' && input.moduleFilter !== 'm2-validation') {
      return {
        columns: [],
        allRows: [],
        summary: [{ label: 'Matching Jobs', value: '0' }],
        chart: {
          chartType: 'bar',
          title: 'Validation Activities',
          categories: [],
          series: [],
          timeSeriesComparison: null,
        },
      };
    }

    const conds = [
      gte(validationJobs.createdAt, input.fromDate),
      lte(validationJobs.createdAt, input.toDate),
    ];
    if (input.organizationId !== null) {
      conds.push(eq(validationJobs.organizationId, input.organizationId));
    }
    if (input.filterUserId !== null) {
      conds.push(eq(validationJobs.createdByUserId, input.filterUserId));
    }
    if (validationJobId !== null) {
      conds.push(eq(validationJobs.id, validationJobId));
    }

    const rows = await db
      .select({
        job: validationJobs,
        creatorEmail: users.email,
      })
      .from(validationJobs)
      .leftJoin(users, eq(validationJobs.createdByUserId, users.id))
      .where(and(...conds))
      .orderBy(desc(validationJobs.createdAt))
      .limit(2000);

    const mapped = rows
      .filter((r) =>
        matchesSearch([r.job.jobCode, r.job.fileName, r.job.status, r.creatorEmail]),
      )
      .map((r) => ({
        jobCode: r.job.jobCode,
        ...(allOrgNames
          ? { organizationName: allOrgNames.get(r.job.organizationId) ?? 'Org' }
          : {}),
        fileName: r.job.fileName,
        status: r.job.status,
        providerMode: r.job.providerMode,
        totalRecords: r.job.totalRecords,
        validCount: r.job.validCount,
        failedCount: r.job.failedCount,
        unavailableCount: r.job.unavailableCount,
        createdBy: r.creatorEmail ?? 'unknown',
        createdAt: r.job.createdAt.toISOString(),
      }));

    const totalRecs = mapped.reduce((a, b) => a + b.totalRecords, 0);
    const totalValid = mapped.reduce((a, b) => a + b.validCount, 0);
    const totalFailed = mapped.reduce((a, b) => a + b.failedCount, 0);

    const columns: ReportColumnDef[] = [
      { key: 'jobCode', header: 'Job Code', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      ...(allOrgNames
        ? [{ key: 'organizationName', header: 'Organization', type: 'string' as const, widthWeight: 1.6, excelWidth: 24 }]
        : []),
      { key: 'fileName', header: 'Workbook File', type: 'string', widthWeight: 2.0, excelWidth: 28 },
      { key: 'status', header: 'Status', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      { key: 'totalRecords', header: 'Total Rows', type: 'number', widthWeight: 0.9, excelWidth: 12, align: 'right' },
      { key: 'validCount', header: 'Valid', type: 'number', widthWeight: 0.8, excelWidth: 10, align: 'right' },
      { key: 'failedCount', header: 'Failed', type: 'number', widthWeight: 0.8, excelWidth: 10, align: 'right' },
      { key: 'createdBy', header: 'Created By', type: 'string', widthWeight: 1.6, excelWidth: 24 },
      { key: 'createdAt', header: 'Created At', type: 'date', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        { label: 'Validation Jobs', value: String(mapped.length) },
        { label: 'Total Records', value: String(totalRecs) },
        { label: 'Valid Records', value: String(totalValid) },
        { label: 'Failed Records', value: String(totalFailed) },
      ],
      chart: {
        chartType: 'grouped_bar',
        title: 'Validation Outcomes by Job',
        categories: mapped.slice(0, 10).map((m) => m.jobCode),
        series: [
          {
            id: 'valid',
            name: 'Valid',
            data: mapped.slice(0, 10).map((m) => m.validCount),
          },
          {
            id: 'failed',
            name: 'Failed',
            data: mapped.slice(0, 10).map((m) => m.failedCount),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  if (category === 'collect_submissions') {
    if (input.moduleFilter !== 'all' && input.moduleFilter !== 'm2-collect') {
      return {
        columns: [],
        allRows: [],
        summary: [{ label: 'Collect Submissions', value: '0' }],
        chart: {
          chartType: 'bar',
          title: 'Collect Submissions',
          categories: [],
          series: [],
          timeSeriesComparison: null,
        },
      };
    }

    const conds = [
      ne(collectRecords.status, 'DELETED'),
      gte(collectRecords.createdAt, input.fromDate),
      lte(collectRecords.createdAt, input.toDate),
    ];
    if (input.organizationId !== null) {
      conds.push(eq(collectRecords.organizationId, input.organizationId));
    }
    if (input.filterUserId !== null) {
      conds.push(eq(collectRecords.collectorUserId, input.filterUserId));
    }
    if (formId !== null) {
      conds.push(eq(collectRecords.formId, formId));
    }

    const rows = await db
      .select({
        rec: collectRecords,
        formCode: collectForms.formCode,
        formTitle: collectForms.title,
        collectorEmail: users.email,
        liveStatus: submissions.status,
      })
      .from(collectRecords)
      .leftJoin(collectForms, eq(collectRecords.formId, collectForms.id))
      .leftJoin(users, eq(collectRecords.collectorUserId, users.id))
      .leftJoin(submissions, eq(collectRecords.linkedSubmissionId, submissions.id))
      .where(and(...conds))
      .orderBy(desc(collectRecords.createdAt))
      .limit(2000);

    const mapped = rows
      .filter((r) => {
        const effStatus = r.liveStatus ?? r.rec.approvalStatusSnapshot;
        if (approvalStatusFilter && approvalStatusFilter !== 'ALL' && effStatus !== approvalStatusFilter) {
          return false;
        }
        return matchesSearch([
          r.rec.recordCode,
          r.rec.title,
          r.formCode,
          r.formTitle,
          r.collectorEmail,
          effStatus,
        ]);
      })
      .map((r) => ({
        recordCode: r.rec.recordCode,
        ...(allOrgNames
          ? { organizationName: allOrgNames.get(r.rec.organizationId) ?? 'Org' }
          : {}),
        formTitle: r.formTitle ?? '—',
        title: r.rec.title,
        collectorEmail: r.collectorEmail ?? 'unknown',
        syncState: r.rec.syncState,
        approvalStatus: r.liveStatus ?? r.rec.approvalStatusSnapshot,
        repeatEntryCount: r.rec.repeatEntryCount,
        syncedAt: r.rec.syncedAt.toISOString(),
      }));

    const byFormMap = new Map<string, number>();
    for (const row of mapped) {
      byFormMap.set(row.formTitle, (byFormMap.get(row.formTitle) ?? 0) + 1);
    }
    const topForms = Array.from(byFormMap.entries()).slice(0, 10);

    const columns: ReportColumnDef[] = [
      { key: 'recordCode', header: 'Record Code', type: 'string', widthWeight: 1.3, excelWidth: 18 },
      ...(allOrgNames
        ? [{ key: 'organizationName', header: 'Organization', type: 'string' as const, widthWeight: 1.5, excelWidth: 24 }]
        : []),
      { key: 'formTitle', header: 'Form', type: 'string', widthWeight: 1.8, excelWidth: 24 },
      { key: 'title', header: 'Title', type: 'string', widthWeight: 2.0, excelWidth: 28 },
      { key: 'collectorEmail', header: 'Collector', type: 'string', widthWeight: 1.6, excelWidth: 24 },
      { key: 'syncState', header: 'Sync State', type: 'string', widthWeight: 1.1, excelWidth: 14 },
      { key: 'approvalStatus', header: 'Approval', type: 'string', widthWeight: 1.2, excelWidth: 18 },
      { key: 'repeatEntryCount', header: 'Repeats', type: 'number', widthWeight: 0.8, excelWidth: 10, align: 'right' },
      { key: 'syncedAt', header: 'Synced At', type: 'date', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        { label: 'Collect Submissions', value: String(mapped.length) },
        {
          label: 'Synced',
          value: String(mapped.filter((m) => m.syncState === 'SYNCED').length),
        },
        {
          label: 'Approved',
          value: String(
            mapped.filter((m) =>
              APPROVED_SUBMISSION_STATUSES.includes(m.approvalStatus),
            ).length,
          ),
        },
        { label: 'Distinct Forms', value: String(byFormMap.size) },
      ],
      chart: {
        chartType: 'bar',
        title: 'Collect Submissions by Form',
        categories: topForms.map(([name]) => name),
        series: [
          {
            id: 'count',
            name: 'Submissions',
            data: topForms.map(([, cnt]) => cnt),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  if (
    category === 'approved_submissions' ||
    category === 'rejected_submissions'
  ) {
    const isApproved = category === 'approved_submissions';
    const targetStatuses = isApproved
      ? APPROVED_SUBMISSION_STATUSES
      : ['REJECTED'];

    const conds = [
      inArray(submissions.status, targetStatuses),
      isNull(submissions.deletedAt),
      isNull(submissions.archivedAt),
      gte(submissions.createdAt, input.fromDate),
      lte(submissions.createdAt, input.toDate),
    ];
    if (input.organizationId !== null) {
      conds.push(eq(submissions.organizationId, input.organizationId));
    }
    if (input.filterUserId !== null) {
      conds.push(eq(submissions.submittedByUserId, input.filterUserId));
    }
    if (
      input.moduleFilter !== 'all' &&
      input.moduleFilter !== 'm2-approval'
    ) {
      conds.push(eq(submissions.sourceModuleId, input.moduleFilter));
    }

    const rows = await db
      .select({
        sub: submissions,
        submitterEmail: users.email,
      })
      .from(submissions)
      .leftJoin(users, eq(submissions.submittedByUserId, users.id))
      .where(and(...conds))
      .orderBy(desc(submissions.decidedAt), desc(submissions.createdAt))
      .limit(2000);

    const mapped = rows
      .filter((r) =>
        matchesSearch([
          r.sub.title,
          r.sub.sourceModuleId,
          r.sub.submissionType,
          r.sub.status,
          r.submitterEmail,
          r.sub.rejectionReason,
        ]),
      )
      .map((r) => ({
        submissionId: r.sub.id,
        ...(allOrgNames
          ? { organizationName: allOrgNames.get(r.sub.organizationId) ?? 'Org' }
          : {}),
        title: r.sub.title,
        sourceModuleId: r.sub.sourceModuleId,
        submissionType: r.sub.submissionType,
        status: r.sub.status,
        currentVersion: r.sub.currentVersion,
        submittedBy: r.submitterEmail ?? 'unknown',
        ...(isApproved
          ? {}
          : { rejectionReason: r.sub.rejectionReason ?? '—' }),
        decidedAt: (r.sub.decidedAt ?? r.sub.createdAt).toISOString(),
      }));

    const byModule = new Map<string, number>();
    for (const row of mapped) {
      byModule.set(
        row.sourceModuleId,
        (byModule.get(row.sourceModuleId) ?? 0) + 1,
      );
    }

    const columns: ReportColumnDef[] = [
      { key: 'submissionId', header: 'ID', type: 'number', widthWeight: 0.7, excelWidth: 10, align: 'right' },
      ...(allOrgNames
        ? [{ key: 'organizationName', header: 'Organization', type: 'string' as const, widthWeight: 1.5, excelWidth: 24 }]
        : []),
      { key: 'title', header: 'Title', type: 'string', widthWeight: 2.1, excelWidth: 30 },
      { key: 'sourceModuleId', header: 'Module', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      { key: 'status', header: 'Status', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      { key: 'submittedBy', header: 'Submitted By', type: 'string', widthWeight: 1.6, excelWidth: 24 },
      ...(isApproved
        ? []
        : [{ key: 'rejectionReason', header: 'Rejection Reason', type: 'string' as const, widthWeight: 2.0, excelWidth: 30 }]),
      { key: 'decidedAt', header: 'Decided At', type: 'date', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        {
          label: isApproved ? 'Approved Submissions' : 'Rejected Submissions',
          value: String(mapped.length),
        },
        ...(isApproved
          ? [
              {
                label: 'Forwarded',
                value: String(
                  mapped.filter((m) => m.status === 'FORWARDED').length,
                ),
              },
            ]
          : []),
        {
          label: 'Modules Represented',
          value: String(byModule.size),
        },
      ],
      chart: {
        chartType: 'bar',
        title: isApproved
          ? 'Approved Submissions by Module'
          : 'Rejected Submissions by Module',
        categories: Array.from(byModule.keys()),
        series: [
          {
            id: 'count',
            name: 'Submissions',
            data: Array.from(byModule.values()),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  if (category === 'analysis_results') {
    if (input.moduleFilter !== 'all' && input.moduleFilter !== 'm2-analysis') {
      return {
        columns: [],
        allRows: [],
        summary: [{ label: 'Analysis Reports', value: '0' }],
        chart: {
          chartType: 'bar',
          title: 'Analysis Results',
          categories: [],
          series: [],
          timeSeriesComparison: null,
        },
      };
    }

    const conds = [
      gte(savedAnalyses.createdAt, input.fromDate),
      lte(savedAnalyses.createdAt, input.toDate),
    ];
    if (input.organizationId !== null) {
      conds.push(eq(savedAnalyses.organizationId, input.organizationId));
    }
    if (input.actorRole === 'org_user') {
      conds.push(
        or(
          eq(savedAnalyses.createdByUserId, input.actorUserId),
          eq(savedAnalyses.scope, 'organization'),
        )!,
      );
    } else if (input.filterUserId !== null) {
      conds.push(eq(savedAnalyses.createdByUserId, input.filterUserId));
    }

    const rows = await db
      .select({
        analysis: savedAnalyses,
        creatorEmail: users.email,
      })
      .from(savedAnalyses)
      .leftJoin(users, eq(savedAnalyses.createdByUserId, users.id))
      .where(and(...conds))
      .orderBy(desc(savedAnalyses.updatedAt))
      .limit(2000);

    const mapped = rows
      .filter((r) => {
        if (
          approvalStatusFilter &&
          approvalStatusFilter !== 'ALL' &&
          r.analysis.approvalStatus !== approvalStatusFilter
        ) {
          return false;
        }
        return matchesSearch([
          r.analysis.title,
          r.analysis.datasetName,
          r.analysis.datasetSourceType,
          r.creatorEmail,
          r.analysis.scope,
        ]);
      })
      .map((r) => ({
        analysisId: r.analysis.id,
        ...(allOrgNames
          ? { organizationName: allOrgNames.get(r.analysis.organizationId) ?? 'Org' }
          : {}),
        title: r.analysis.title,
        datasetName: r.analysis.datasetName,
        sourceType: r.analysis.datasetSourceType,
        scope: r.analysis.scope,
        approvalStatus: r.analysis.approvalStatus,
        filteredRows: r.analysis.lastSummary?.filteredRows ?? 0,
        createdBy: r.creatorEmail ?? 'unknown',
        updatedAt: r.analysis.updatedAt.toISOString(),
      }));

    const bySource = new Map<string, number>();
    for (const m of mapped) {
      bySource.set(m.sourceType, (bySource.get(m.sourceType) ?? 0) + 1);
    }

    const columns: ReportColumnDef[] = [
      { key: 'analysisId', header: 'ID', type: 'number', widthWeight: 0.7, excelWidth: 10, align: 'right' },
      ...(allOrgNames
        ? [{ key: 'organizationName', header: 'Organization', type: 'string' as const, widthWeight: 1.5, excelWidth: 24 }]
        : []),
      { key: 'title', header: 'Analysis Title', type: 'string', widthWeight: 2.0, excelWidth: 28 },
      { key: 'datasetName', header: 'Dataset', type: 'string', widthWeight: 1.8, excelWidth: 24 },
      { key: 'sourceType', header: 'Source Type', type: 'string', widthWeight: 1.3, excelWidth: 18 },
      { key: 'scope', header: 'Scope', type: 'string', widthWeight: 1.0, excelWidth: 14 },
      { key: 'approvalStatus', header: 'Approval', type: 'string', widthWeight: 1.0, excelWidth: 14 },
      { key: 'filteredRows', header: 'Rows Analyzed', type: 'number', widthWeight: 1.0, excelWidth: 14, align: 'right' },
      { key: 'createdBy', header: 'Created By', type: 'string', widthWeight: 1.5, excelWidth: 24 },
      { key: 'updatedAt', header: 'Updated At', type: 'date', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        { label: 'Saved Analyses', value: String(mapped.length) },
        {
          label: 'Approved',
          value: String(
            mapped.filter((m) => m.approvalStatus === 'APPROVED').length,
          ),
        },
        {
          label: 'Shared Org Scope',
          value: String(mapped.filter((m) => m.scope === 'organization').length),
        },
      ],
      chart: {
        chartType: 'bar',
        title: 'Analyses by Source Type',
        categories: Array.from(bySource.keys()),
        series: [
          {
            id: 'count',
            name: 'Saved Analyses',
            data: Array.from(bySource.values()),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  if (category === 'synchronization_activities') {
    if (input.moduleFilter !== 'all' && input.moduleFilter !== 'm2-collect') {
      return {
        columns: [],
        allRows: [],
        summary: [{ label: 'Sync Events', value: '0' }],
        chart: {
          chartType: 'bar',
          title: 'Synchronization Activities',
          categories: [],
          series: [],
          timeSeriesComparison: null,
        },
      };
    }

    const conds = [
      gte(collectSyncLogs.createdAt, input.fromDate),
      lte(collectSyncLogs.createdAt, input.toDate),
    ];
    if (input.organizationId !== null) {
      conds.push(eq(collectSyncLogs.organizationId, input.organizationId));
    }
    if (input.filterUserId !== null) {
      conds.push(eq(collectSyncLogs.collectorUserId, input.filterUserId));
    }
    if (formId !== null) {
      conds.push(eq(collectSyncLogs.formId, formId));
    }

    const rows = await db
      .select({
        log: collectSyncLogs,
        formTitle: collectForms.title,
        collectorEmail: users.email,
      })
      .from(collectSyncLogs)
      .leftJoin(collectForms, eq(collectSyncLogs.formId, collectForms.id))
      .leftJoin(users, eq(collectSyncLogs.collectorUserId, users.id))
      .where(and(...conds))
      .orderBy(desc(collectSyncLogs.createdAt))
      .limit(2000);

    const mapped = rows
      .filter((r) =>
        matchesSearch([
          r.log.outcome,
          r.log.clientSubmissionId,
          r.formTitle,
          r.collectorEmail,
          r.log.errorMessage,
          r.log.conflictReason,
        ]),
      )
      .map((r) => ({
        syncId: r.log.id,
        ...(allOrgNames
          ? { organizationName: allOrgNames.get(r.log.organizationId) ?? 'Org' }
          : {}),
        formTitle: r.formTitle ?? '—',
        collectorEmail: r.collectorEmail ?? 'unknown',
        outcome: r.log.outcome,
        attemptNumber: r.log.attemptNumber,
        durationMs: r.log.durationMs ?? 0,
        issueNote: r.log.conflictReason ?? r.log.errorMessage ?? '—',
        createdAt: r.log.createdAt.toISOString(),
      }));

    const outcomeCounts = new Map<string, number>();
    for (const m of mapped) {
      outcomeCounts.set(m.outcome, (outcomeCounts.get(m.outcome) ?? 0) + 1);
    }

    const columns: ReportColumnDef[] = [
      { key: 'syncId', header: 'Sync ID', type: 'number', widthWeight: 0.7, excelWidth: 10, align: 'right' },
      ...(allOrgNames
        ? [{ key: 'organizationName', header: 'Organization', type: 'string' as const, widthWeight: 1.5, excelWidth: 24 }]
        : []),
      { key: 'formTitle', header: 'Form', type: 'string', widthWeight: 1.8, excelWidth: 24 },
      { key: 'collectorEmail', header: 'Collector', type: 'string', widthWeight: 1.6, excelWidth: 24 },
      { key: 'outcome', header: 'Outcome', type: 'string', widthWeight: 1.4, excelWidth: 20 },
      { key: 'attemptNumber', header: 'Attempt', type: 'number', widthWeight: 0.8, excelWidth: 10, align: 'right' },
      { key: 'durationMs', header: 'Duration (ms)', type: 'number', widthWeight: 1.0, excelWidth: 14, align: 'right' },
      { key: 'issueNote', header: 'Note / Error', type: 'string', widthWeight: 1.8, excelWidth: 28 },
      { key: 'createdAt', header: 'Timestamp', type: 'date', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        { label: 'Sync Attempts', value: String(mapped.length) },
        {
          label: 'Succeeded',
          value: String(
            mapped.filter(
              (m) => m.outcome === 'SYNCED' || m.outcome === 'DEDUPLICATED',
            ).length,
          ),
        },
        {
          label: 'Conflicts / Pending',
          value: String(
            mapped.filter(
              (m) =>
                m.outcome === 'CONFLICT' ||
                m.outcome === 'ATTACHMENT_PENDING',
            ).length,
          ),
        },
        {
          label: 'Failed',
          value: String(
            mapped.filter(
              (m) =>
                m.outcome === 'FAILED' || m.outcome === 'VALIDATION_FAILED',
            ).length,
          ),
        },
      ],
      chart: {
        chartType: 'doughnut',
        title: 'Synchronization Outcomes',
        categories: Array.from(outcomeCounts.keys()),
        series: [
          {
            id: 'outcomes',
            name: 'Attempts',
            data: Array.from(outcomeCounts.values()),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  if (category === 'attendance_activities') {
    const conds = [
      gte(attendanceSessions.clockInAt, input.fromDate),
      lte(attendanceSessions.clockInAt, input.toDate),
    ];
    if (input.organizationId !== null) {
      conds.push(eq(attendanceSessions.organizationId, input.organizationId));
    }
    if (input.filterUserId !== null) {
      conds.push(eq(attendanceSessions.userId, input.filterUserId));
    }

    const rows = await db
      .select({
        session: attendanceSessions,
        userName: users.displayName,
        userEmail: users.email,
        userUid: users.assignedUid,
      })
      .from(attendanceSessions)
      .leftJoin(users, eq(attendanceSessions.userId, users.id))
      .where(and(...conds))
      .orderBy(desc(attendanceSessions.clockInAt))
      .limit(2000);

    const mapped = rows
      .filter((r) =>
        matchesSearch([
          r.session.attendanceRef,
          r.session.workDate,
          r.session.status,
          r.session.clockInLga,
          r.session.clockOutLga,
          r.session.clockInGpsStatus,
          r.session.overrideReason,
          r.userName,
          r.userEmail,
          r.userUid,
        ]),
      )
      .map((r) => ({
        sessionId: r.session.id,
        attendanceRef: r.session.attendanceRef ?? `ATT-${r.session.id}`,
        ...(allOrgNames
          ? {
              organizationName:
                allOrgNames.get(r.session.organizationId) ?? 'Org',
            }
          : {}),
        staffUid: r.userUid ?? '—',
        staffName: r.userName ?? r.userEmail ?? `User #${r.session.userId}`,
        workDate: r.session.workDate,
        status: r.session.status,
        clockInLga: r.session.clockInLga,
        clockInGpsStatus: r.session.clockInGpsStatus,
        clockOutLga: r.session.clockOutLga ?? '—',
        workedHours: Number((r.session.workedSeconds / 3600).toFixed(2)),
        lateMinutes: r.session.lateMinutes,
        overrideApplied: r.session.overrideApplied ? 'Yes' : 'No',
        clockInAt: r.session.clockInAt.toISOString(),
        clockOutAt: r.session.clockOutAt
          ? r.session.clockOutAt.toISOString()
          : 'Active',
      }));

    const statusCounts = new Map<string, number>();
    for (const row of mapped) {
      statusCounts.set(row.status, (statusCounts.get(row.status) ?? 0) + 1);
    }
    const totalHours = mapped.reduce((sum, r) => sum + r.workedHours, 0);

    const columns: ReportColumnDef[] = [
      { key: 'attendanceRef', header: 'Attendance Ref', type: 'string', widthWeight: 1.3, excelWidth: 18 },
      ...(allOrgNames
        ? [{ key: 'organizationName', header: 'Organization', type: 'string' as const, widthWeight: 1.4, excelWidth: 22 }]
        : []),
      { key: 'staffUid', header: 'Staff UID', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      { key: 'staffName', header: 'Staff Name', type: 'string', widthWeight: 1.7, excelWidth: 24 },
      { key: 'workDate', header: 'Work Date', type: 'string', widthWeight: 1.0, excelWidth: 14 },
      { key: 'status', header: 'Status', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      { key: 'clockInLga', header: 'Work LGA', type: 'string', widthWeight: 1.4, excelWidth: 20 },
      { key: 'clockInGpsStatus', header: 'GPS Verification', type: 'string', widthWeight: 1.3, excelWidth: 18 },
      { key: 'workedHours', header: 'Worked Hours', type: 'number', widthWeight: 1.0, excelWidth: 14, align: 'right' },
      { key: 'overrideApplied', header: 'Override', type: 'string', widthWeight: 0.9, excelWidth: 10 },
      { key: 'clockInAt', header: 'Clock In', type: 'date', widthWeight: 1.5, excelWidth: 22 },
      { key: 'clockOutAt', header: 'Clock Out', type: 'string', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        { label: 'Total Sessions', value: String(mapped.length) },
        {
          label: 'Active Shifts',
          value: String(mapped.filter((m) => m.status === 'CLOCKED_IN').length),
        },
        {
          label: 'Admin Overrides',
          value: String(
            mapped.filter((m) => m.overrideApplied === 'Yes').length,
          ),
        },
        {
          label: 'Total Hours Logged',
          value: totalHours.toFixed(1),
        },
      ],
      chart: {
        chartType: 'doughnut',
        title: 'Attendance Status Breakdown',
        categories: Array.from(statusCounts.keys()),
        series: [
          {
            id: 'sessions',
            name: 'Sessions',
            data: Array.from(statusCounts.values()),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  // user_activities or organization_activities
  if (input.organizationId === null && input.actorRole === 'super_admin') {
    const conds = [
      gte(auditEvents.createdAt, input.fromDate),
      lte(auditEvents.createdAt, input.toDate),
    ];
    if (input.filterUserId !== null) {
      conds.push(eq(auditEvents.actorUserId, input.filterUserId));
    }

    const rows = await db
      .select({
        ev: auditEvents,
        actorEmail: users.email,
      })
      .from(auditEvents)
      .leftJoin(users, eq(auditEvents.actorUserId, users.id))
      .where(and(...conds))
      .orderBy(desc(auditEvents.createdAt))
      .limit(2000);

    const mapped = rows
      .filter((r) =>
        matchesSearch([
          r.ev.action,
          r.ev.resourceType,
          r.actorEmail,
          r.ev.actorRole,
        ]),
      )
      .map((r) => ({
        eventId: r.ev.id,
        organizationName:
          r.ev.organizationId !== null
            ? (allOrgNames?.get(r.ev.organizationId) ?? 'Org')
            : 'Platform',
        action: r.ev.action,
        targetType: r.ev.resourceType,
        targetId: r.ev.resourceId ?? '—',
        actorEmail: r.actorEmail ?? r.ev.actorRole ?? 'system',
        createdAt: r.ev.createdAt.toISOString(),
      }));

    const granularity = getDateBucketFormat({
      preset: input.filters.preset ?? 'last_30_days',
      timezone: input.timezone,
      fromDate: input.fromDate.toISOString(),
      toDate: input.toDate.toISOString(),
      label: '',
    });
    const bucketCounts = new Map<string, number>();
    for (const r of rows) {
      const b = formatTimestampBucket(r.ev.createdAt, input.timezone, granularity);
      bucketCounts.set(b, (bucketCounts.get(b) ?? 0) + 1);
    }

    const columns: ReportColumnDef[] = [
      { key: 'eventId', header: 'Event ID', type: 'number', widthWeight: 0.8, excelWidth: 12, align: 'right' },
      { key: 'organizationName', header: 'Scope', type: 'string', widthWeight: 1.5, excelWidth: 22 },
      { key: 'action', header: 'Action', type: 'string', widthWeight: 2.0, excelWidth: 28 },
      { key: 'targetType', header: 'Target Type', type: 'string', widthWeight: 1.3, excelWidth: 18 },
      { key: 'targetId', header: 'Target ID', type: 'string', widthWeight: 1.2, excelWidth: 16 },
      { key: 'actorEmail', header: 'Actor', type: 'string', widthWeight: 1.8, excelWidth: 26 },
      { key: 'createdAt', header: 'Timestamp', type: 'date', widthWeight: 1.5, excelWidth: 22 },
    ];

    return {
      columns,
      allRows: mapped,
      summary: [
        { label: 'Activity Events', value: String(mapped.length) },
        {
          label: 'Distinct Actions',
          value: String(new Set(mapped.map((m) => m.action)).size),
        },
      ],
      chart: {
        chartType: 'line',
        title: 'Platform Activity Over Time',
        categories: Array.from(bucketCounts.keys()).sort(),
        series: [
          {
            id: 'events',
            name: 'Events',
            data: Array.from(bucketCounts.keys())
              .sort()
              .map((k) => bucketCounts.get(k) ?? 0),
          },
        ],
        timeSeriesComparison: null,
      },
    };
  }

  // Organization-scoped audit events (user_activities or organization_activities)
  const orgConds = [
    eq(organizationAuditEvents.organizationId, input.organizationId!),
    gte(organizationAuditEvents.createdAt, input.fromDate),
    lte(organizationAuditEvents.createdAt, input.toDate),
  ];
  if (input.filterUserId !== null) {
    orgConds.push(eq(organizationAuditEvents.actorUserId, input.filterUserId));
  }

  const orgAuditRows = await db
    .select({
      ev: organizationAuditEvents,
      actorEmail: users.email,
    })
    .from(organizationAuditEvents)
    .leftJoin(users, eq(organizationAuditEvents.actorUserId, users.id))
    .where(and(...orgConds))
    .orderBy(desc(organizationAuditEvents.createdAt))
    .limit(2000);

  const mappedOrgEvents = orgAuditRows
    .filter((r) =>
      matchesSearch([
        r.ev.action,
        r.ev.targetType,
        r.ev.result,
        r.actorEmail,
        r.ev.actorRole,
      ]),
    )
    .map((r) => ({
      eventId: r.ev.id,
      action: r.ev.action,
      result: r.ev.result,
      targetType: r.ev.targetType,
      targetId: r.ev.targetId ?? '—',
      actorEmail: r.actorEmail ?? r.ev.actorRole ?? 'system',
      createdAt: r.ev.createdAt.toISOString(),
    }));

  const actionCounts = new Map<string, number>();
  for (const m of mappedOrgEvents) {
    actionCounts.set(m.action, (actionCounts.get(m.action) ?? 0) + 1);
  }
  const topActions = Array.from(actionCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  const columns: ReportColumnDef[] = [
    { key: 'eventId', header: 'Event ID', type: 'number', widthWeight: 0.8, excelWidth: 12, align: 'right' },
    { key: 'action', header: 'Action', type: 'string', widthWeight: 2.0, excelWidth: 28 },
    { key: 'result', header: 'Result', type: 'string', widthWeight: 1.0, excelWidth: 12 },
    { key: 'targetType', header: 'Target Type', type: 'string', widthWeight: 1.4, excelWidth: 20 },
    { key: 'targetId', header: 'Target ID', type: 'string', widthWeight: 1.2, excelWidth: 16 },
    { key: 'actorEmail', header: 'Actor', type: 'string', widthWeight: 1.8, excelWidth: 26 },
    { key: 'createdAt', header: 'Timestamp', type: 'date', widthWeight: 1.5, excelWidth: 22 },
  ];

  return {
    columns,
    allRows: mappedOrgEvents,
    summary: [
      { label: 'Events Recorded', value: String(mappedOrgEvents.length) },
      {
        label: 'Successes',
        value: String(
          mappedOrgEvents.filter((m) => m.result === 'success').length,
        ),
      },
      {
        label: 'Denied / Failed',
        value: String(
          mappedOrgEvents.filter((m) => m.result !== 'success').length,
        ),
      },
    ],
    chart: {
      chartType: 'horizontal_bar',
      title: 'Top Recorded Actions',
      categories: topActions.map(([act]) => act),
      series: [
        {
          id: 'actions',
          name: 'Events',
          data: topActions.map(([, cnt]) => cnt),
        },
      ],
      timeSeriesComparison: null,
    },
  };
}

export async function executeUnifiedReport(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
  filters: ReportFilterInput;
  requestId?: string;
}): Promise<ReportExecutionResult> {
  const start = Date.now();
  const categoryMeta = getCategoryMeta(input.filters.category);
  const organizationId = resolveEffectiveReportOrgId({
    actorRole: input.actorRole,
    tenantOrganizationId: input.tenantOrganizationId,
    requestedOrganizationId: input.filters.organizationId,
  });

  await assertReportingPermission({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId,
    action: 'view',
  });

  if (categoryMeta.adminOnly && input.actorRole === 'org_user') {
    throw new AuthorizationError(
      'Organization-wide reports are restricted to administrators.',
    );
  }

  const filterUserId = resolveEffectiveUserFilter({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    requestedUserId: input.filters.userId,
  });

  let timezone = 'UTC';
  let scopeLabel = 'Platform-wide';
  if (organizationId !== null) {
    const [orgRow] = await db
      .select({ name: organizations.name, code: organizations.code })
      .from(organizations)
      .where(
        and(
          eq(organizations.id, organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);
    if (!orgRow) {
      throw new NotFoundError('Selected organization was not found.');
    }
    scopeLabel = `${orgRow.name} (${orgRow.code})`;
    const [settings] = await db
      .select({ timezone: organizationSettings.timezone })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId))
      .limit(1);
    timezone = settings?.timezone ?? 'UTC';
  }

  const dateRange = resolveDateRange({
    preset: input.filters.preset,
    fromDate: input.filters.fromDate,
    toDate: input.filters.toDate,
    timezone,
  });

  const moduleFilter: ReportingModuleFilter = input.filters.module ?? 'all';
  const page = Math.max(1, input.filters.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, input.filters.pageSize ?? 25));

  const actorScopeKey = buildActorScopeKey({
    role: input.actorRole,
    organizationId,
    userId: input.actorUserId,
  });

  const appliedFiltersSummary = [
    `Scope: ${scopeLabel}`,
    `Range: ${dateRange.label} (${dateRange.timezone})`,
    moduleFilter !== 'all' ? `Module: ${moduleFilter}` : null,
    filterUserId !== null ? `User #${filterUserId}` : null,
    input.filters.validationJobId
      ? `Validation Job #${input.filters.validationJobId}`
      : null,
    input.filters.formId ? `Form #${input.filters.formId}` : null,
    input.filters.approvalStatus
      ? `Approval: ${input.filters.approvalStatus}`
      : null,
    input.filters.search ? `Search: "${input.filters.search}"` : null,
  ].filter(Boolean) as string[];

  const normalizedParams = {
    category: input.filters.category,
    fromDate: dateRange.fromDate,
    toDate: dateRange.toDate,
    organizationId,
    filterUserId,
    moduleFilter,
    validationJobId: input.filters.validationJobId ?? null,
    formId: input.filters.formId ?? null,
    approvalStatus: input.filters.approvalStatus ?? null,
    search: input.filters.search ?? null,
    page,
    pageSize,
  };

  if (!input.filters.asyncBackground) {
    const cached = await getReportingCached<ReportExecutionResult>({
      namespace: 'report',
      scopeKey: actorScopeKey,
      organizationId,
      freshnessOrganizationId: organizationId,
      params: normalizedParams,
    });
    if (cached.hit) {
      return {
        ...cached.value,
        cached: true,
        executionMs: Date.now() - start,
      };
    }
  }

  const runCacheHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(normalizedParams))
    .digest('hex');

  const runRow = await createReportRunRecord({
    organizationId,
    savedReportId: input.filters.savedReportId ?? null,
    requestedByUserId: input.actorUserId,
    actorScope: actorScopeKey,
    reportCategory: input.filters.category,
    cacheKey: runCacheHash,
    filtersSnapshot: input.filters,
    status: input.filters.asyncBackground ? 'QUEUED' : 'RUNNING',
  });

  const finalizeRun = async (): Promise<ReportExecutionResult> => {
    try {
      const computed = await computeReportDataset({
        actorRole: input.actorRole,
        actorUserId: input.actorUserId,
        organizationId,
        filterUserId,
        moduleFilter,
        filters: input.filters,
        fromDate: new Date(dateRange.fromDate),
        toDate: new Date(dateRange.toDate),
        timezone,
      });

      const totalRows = computed.allRows.length;
      const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;
      const pageRows = computed.allRows.slice(offset, offset + pageSize);
      const executionMs = Math.max(1, Date.now() - start);

      const result: ReportExecutionResult = {
        runId: String(runRow.id),
        runCode: runRow.runCode,
        status: 'COMPLETED',
        cached: false,
        executionMs,
        category: input.filters.category,
        categoryLabel: categoryMeta.label,
        scopeLabel,
        dateRange,
        appliedFiltersSummary,
        columns: computed.columns,
        summary: computed.summary,
        chart: computed.chart,
        rows: pageRows,
        page: safePage,
        pageSize,
        totalRows,
        totalPages,
      };

      await markReportRunCompleted({
        runId: runRow.id,
        rowCount: totalRows,
        executionMs,
        resultSnapshot: result,
      });

      if (organizationId !== null) {
        await recordOrganizationAuditEvent({
          organizationId,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          action: 'report.generated',
          result: 'success',
          targetType: 'report_run',
          targetId: String(runRow.id),
          details: {
            runCode: runRow.runCode,
            category: input.filters.category,
            rowCount: totalRows,
          },
          requestId: input.requestId,
        }).catch(() => undefined);
      } else {
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: String(input.actorUserId),
            actorRole: input.actorRole,
            action: 'report.generated',
            resourceType: 'report_run',
            resourceId: String(runRow.id),
            metadata: {
              runCode: runRow.runCode,
              category: input.filters.category,
              rowCount: totalRows,
            },
            requestId: input.requestId,
          })
          .catch(() => undefined);
      }

      const freshCacheSlot = await getReportingCached<ReportExecutionResult>({
        namespace: 'report',
        scopeKey: actorScopeKey,
        organizationId,
        freshnessOrganizationId: organizationId,
        params: normalizedParams,
      });

      setReportingCached({
        key: freshCacheSlot.key,
        scopeKey: actorScopeKey,
        organizationId,
        freshnessSignature: freshCacheSlot.freshnessSignature,
        value: result,
      });

      return result;
    } catch (err) {
      await markReportRunFailed({
        runId: runRow.id,
        executionMs: Math.max(1, Date.now() - start),
        errorMessage:
          err instanceof Error ? err.message : 'Report generation failed.',
      }).catch(() => undefined);
      throw err;
    }
  };

  if (input.filters.asyncBackground) {
    const { enqueuePersistentBackgroundJob } = await import(
      '../../db/backgroundJobRepository.ts'
    );
    const { job } = await enqueuePersistentBackgroundJob({
      organizationId,
      moduleId: 'm2-reporting',
      jobType: 'report.generate',
      idempotencyKey: `report_run:${runRow.id}`,
      priority: 6,
      progressMessage: `Queued report ${runRow.runCode}`,
      payload: {
        filters: input.filters,
        existingRunId: runRow.id,
        actorRole: input.actorRole,
      },
      createdByUserId: input.actorUserId,
    });
    const { triggerBackgroundJobScheduler } = await import(
      './backgroundJobService.ts'
    );
    triggerBackgroundJobScheduler(Number(job.id));
    return {
      runId: String(runRow.id),
      runCode: runRow.runCode,
      status: 'QUEUED',
      cached: false,
      executionMs: Date.now() - start,
      category: input.filters.category,
      categoryLabel: categoryMeta.label,
      scopeLabel,
      dateRange,
      appliedFiltersSummary,
      columns: [],
      summary: [],
      chart: {
        chartType: 'bar',
        title: categoryMeta.label,
        categories: [],
        series: [],
        timeSeriesComparison: null,
      },
      rows: [],
      page: 1,
      pageSize,
      totalRows: 0,
      totalPages: 1,
    };
  }

  return finalizeRun();
}

export async function generateFullDatasetForExport(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  organizationId: number | null;
  filters: ReportFilterInput;
}): Promise<{
  categoryLabel: string;
  scopeLabel: string;
  dateRangeLabel: string;
  timezone: string;
  appliedFiltersSummary: string[];
  columns: readonly ReportColumnDef[];
  summary: readonly ReportSummaryMetric[];
  chart: AnalysisChartProjection;
  rows: Record<string, unknown>[];
}> {
  const categoryMeta = getCategoryMeta(input.filters.category);
  if (categoryMeta.adminOnly && input.actorRole === 'org_user') {
    throw new AuthorizationError(
      'Organization-wide reports are restricted to administrators.',
    );
  }
  const filterUserId = resolveEffectiveUserFilter({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    requestedUserId: input.filters.userId,
  });

  let timezone = 'UTC';
  let scopeLabel = 'Platform-wide';
  if (input.organizationId !== null) {
    const [orgRow] = await db
      .select({ name: organizations.name, code: organizations.code })
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);
    if (orgRow) {
      scopeLabel = `${orgRow.name} (${orgRow.code})`;
    }
    const [settings] = await db
      .select({ timezone: organizationSettings.timezone })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, input.organizationId))
      .limit(1);
    timezone = settings?.timezone ?? 'UTC';
  }

  const dateRange = resolveDateRange({
    preset: input.filters.preset,
    fromDate: input.filters.fromDate,
    toDate: input.filters.toDate,
    timezone,
  });

  const computed = await computeReportDataset({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    filterUserId,
    moduleFilter: input.filters.module ?? 'all',
    filters: input.filters,
    fromDate: new Date(dateRange.fromDate),
    toDate: new Date(dateRange.toDate),
    timezone,
  });

  const appliedFiltersSummary = [
    `Scope: ${scopeLabel}`,
    `Range: ${dateRange.label} (${dateRange.timezone})`,
    input.filters.module && input.filters.module !== 'all'
      ? `Module: ${input.filters.module}`
      : null,
    filterUserId !== null ? `User #${filterUserId}` : null,
  ].filter(Boolean) as string[];

  return {
    categoryLabel: categoryMeta.label,
    scopeLabel,
    dateRangeLabel: dateRange.label,
    timezone,
    appliedFiltersSummary,
    columns: computed.columns,
    summary: computed.summary,
    chart: computed.chart,
    rows: computed.allRows,
  };
}

export async function saveUnifiedReportDefinition(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
  title: string;
  description?: string | null;
  scope?: 'platform' | 'organization' | 'private';
  filters: Omit<ReportFilterInput, 'page' | 'pageSize' | 'asyncBackground' | 'savedReportId'>;
  requestId?: string;
}): Promise<SavedReportRecord> {
  const organizationId = resolveEffectiveReportOrgId({
    actorRole: input.actorRole,
    tenantOrganizationId: input.tenantOrganizationId,
    requestedOrganizationId: input.filters.organizationId,
  });

  await assertReportingPermission({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId,
    action: 'create',
  });

  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  const resolvedScope: 'platform' | 'organization' | 'private' =
    organizationId === null && input.actorRole === 'super_admin'
      ? 'platform'
      : input.scope === 'organization' && isAdmin
        ? 'organization'
        : 'private';

  const preview = await executeUnifiedReport({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    tenantOrganizationId: organizationId,
    filters: {
      ...input.filters,
      page: 1,
      pageSize: 10,
    },
    requestId: input.requestId,
  });

  const created = await createSavedReportRecord({
    organizationId,
    createdByUserId: input.actorUserId,
    scope: resolvedScope,
    title: input.title,
    description: input.description ?? null,
    reportCategory: input.filters.category,
    filters: input.filters,
    lastSummary: [...preview.summary],
  });

  if (organizationId !== null) {
    await recordOrganizationAuditEvent({
      organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'report.saved',
      result: 'success',
      targetType: 'saved_report',
      targetId: created.id,
      details: { title: created.title, category: created.reportCategory },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  invalidateReportingCache(organizationId);
  return created;
}

export async function listSavedReports(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
  page: number;
  limit: number;
}): Promise<PaginatedResult<SavedReportRecord>> {
  const organizationId = resolveEffectiveReportOrgId({
    actorRole: input.actorRole,
    tenantOrganizationId: input.tenantOrganizationId,
  });

  await assertReportingPermission({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId,
    action: 'view',
  });

  return listSavedReportsForActor({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId,
    page: input.page,
    limit: input.limit,
  });
}

export async function deleteSavedReport(input: {
  savedReportId: number;
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
  requestId?: string;
}): Promise<void> {
  const deleted = await deleteSavedReportRecord({
    savedReportId: input.savedReportId,
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId: input.tenantOrganizationId,
  });

  const orgIdNum =
    deleted.organizationId !== null ? Number(deleted.organizationId) : null;
  if (orgIdNum !== null) {
    await recordOrganizationAuditEvent({
      organizationId: orgIdNum,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'report.deleted',
      result: 'success',
      targetType: 'saved_report',
      targetId: deleted.id,
      details: { title: deleted.title },
      requestId: input.requestId,
    }).catch(() => undefined);
  }
  invalidateReportingCache(orgIdNum);
}

export async function getReportRunDetail(input: {
  runId: number;
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
}): Promise<{
  record: ReportRunRecord;
  resultSnapshot: ReportExecutionResult | null;
}> {
  return getReportRunForActor({
    runId: input.runId,
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId: input.tenantOrganizationId,
  });
}

export async function listReportRuns(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
  page: number;
  limit: number;
}): Promise<PaginatedResult<ReportRunRecord>> {
  const organizationId = resolveEffectiveReportOrgId({
    actorRole: input.actorRole,
    tenantOrganizationId: input.tenantOrganizationId,
  });

  await assertReportingPermission({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId,
    action: 'view',
  });

  return listReportRunsForActor({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId,
    page: input.page,
    limit: input.limit,
  });
}

export async function exportUnifiedReportViaModule006(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  tenantOrganizationId: number | null;
  format: 'xlsx' | 'csv' | 'pdf';
  title: string;
  filters: ReportFilterInput;
  formattingOptions?: PdfFormattingOptions;
  processImmediately?: boolean;
  requestId?: string;
}): Promise<ExportJobRecord> {
  const reportOrgId = resolveEffectiveReportOrgId({
    actorRole: input.actorRole,
    tenantOrganizationId: input.tenantOrganizationId,
    requestedOrganizationId: input.filters.organizationId,
  });

  // Module 006 export jobs belong to a tenant organization workspace
  const storageOrganizationId = reportOrgId ?? input.tenantOrganizationId;
  if (storageOrganizationId === null) {
    throw new ValidationError(
      'Select an organization workspace (or filter by an organization) before generating a downloadable export.',
    );
  }

  await assertReportingPermission({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    organizationId: storageOrganizationId,
    action: 'export',
  });

  const categoryMeta = getCategoryMeta(input.filters.category);
  if (categoryMeta.adminOnly && input.actorRole === 'org_user') {
    throw new AuthorizationError(
      'Organization-wide reports are restricted to administrators.',
    );
  }

  // Validate filters and user isolation before queueing export job
  resolveEffectiveUserFilter({
    actorRole: input.actorRole,
    actorUserId: input.actorUserId,
    requestedUserId: input.filters.userId,
  });

  const job = await requestBackgroundExport({
    organizationId: storageOrganizationId,
    requestedByUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceModuleId: 'm2-reporting',
    resourceType: 'unified_report',
    format: input.format,
    title: input.title,
    filters: {
      reportFilters: input.filters,
      reportOrganizationId: reportOrgId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      failOnEmpty: false,
    },
    formattingOptions: input.formattingOptions ?? {
      orientation: 'landscape',
      includeSummary: true,
      includePageNumbers: true,
      subtitle: `${categoryMeta.label}`,
    },
    requestId: input.requestId,
  });

  if (input.processImmediately !== false) {
    await processExportQueueBatch({ minQueueAgeMs: 0 });
  }

  await recordOrganizationAuditEvent({
    organizationId: storageOrganizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'report.exported',
    result: 'success',
    targetType: 'export_job',
    targetId: job.id,
    details: {
      exportCode: job.exportCode,
      format: input.format,
      category: input.filters.category,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const refreshed = await getExportJobById(storageOrganizationId, Number(job.id));
  return refreshed ?? job;
}
