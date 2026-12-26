import { and, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { buildActorScopeKey } from '../../db/reportingRepository.ts';
import {
  attendanceExceptions,
  attendanceSessions,
  auditEvents,
  collectFormAssignments,
  collectForms,
  collectRecords,
  collectSyncLogs,
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizations,
  organizationSubscriptions,
  savedAnalyses,
  staffRegistrationLinks,
  submissions,
  subscriptionApprovals,
  userRegistrationRequests,
  users,
  validationJobs,
} from '../../db/schema.ts';
import { getActiveSubscriptionForEnforcement } from '../../db/subscriptionRepository.ts';
import { evaluateOrganizationOnboardingState } from './onboardingSubscriptionService.ts';
import { evaluateMemberModulePermission } from '../../db/userManagementRepository.ts';
import type { AnalysisChartProjection } from '../../shared/types/analysis.ts';
import type {
  DashboardActivityItem,
  DashboardChartCard,
  DashboardFilterQuery,
  DashboardShortcut,
  OrgAdminDashboardData,
  OrgUserDashboardData,
  ReportingModuleFilter,
  ResolvedDateRange,
  SuperAdminDashboardData,
} from '../../shared/types/reporting.ts';
import type {
  OrganizationStatus,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import { AuthorizationError, NotFoundError } from '../errors/AppError.ts';
import {
  buildTimeSeriesBuckets,
  formatTimestampBucket,
  resolveDateRange,
} from './dateRangeService.ts';
import {
  getReportingCached,
  setReportingCached,
} from './reportingCacheService.ts';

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

function buildDailyOrMonthlySeriesChart(input: {
  id: string;
  title: string;
  subtitle: string;
  chartType: 'line' | 'area' | 'bar' | 'grouped_bar' | 'stacked_bar';
  range: ResolvedDateRange;
  seriesInputs: {
    id: string;
    name: string;
    dates: Date[];
  }[];
}): DashboardChartCard {
  const { granularity, keys } = buildTimeSeriesBuckets(input.range);
  const series = input.seriesInputs.map((s) => {
    const counts = new Map<string, number>();
    for (const d of s.dates) {
      const bucket = formatTimestampBucket(d, input.range.timezone, granularity);
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return {
      id: s.id,
      name: s.name,
      data: keys.map((k) => counts.get(k) ?? 0),
    };
  });

  let timeSeriesComparison: AnalysisChartProjection['timeSeriesComparison'] =
    null;
  if (keys.length >= 2 && series.length > 0) {
    const lastIdx = keys.length - 1;
    const prevIdx = keys.length - 2;
    const currentTotal = series.reduce(
      (sum, s) => sum + (s.data[lastIdx] ?? 0),
      0,
    );
    const previousTotal = series.reduce(
      (sum, s) => sum + (s.data[prevIdx] ?? 0),
      0,
    );
    const changePercent =
      previousTotal > 0
        ? Math.round(((currentTotal - previousTotal) / previousTotal) * 1000) /
          10
        : null;
    timeSeriesComparison = {
      currentPeriodLabel: keys[lastIdx],
      currentTotal,
      previousPeriodLabel: keys[prevIdx],
      previousTotal,
      changePercent,
    };
  }

  return {
    id: input.id,
    title: input.title,
    subtitle: input.subtitle,
    projection: {
      chartType: input.chartType,
      title: input.title,
      categories: keys,
      series,
      timeSeriesComparison,
    },
  };
}

function buildCategoryChart(input: {
  id: string;
  title: string;
  subtitle: string;
  chartType: 'bar' | 'horizontal_bar' | 'doughnut' | 'pie' | 'grouped_bar';
  categories: string[];
  series: { id: string; name: string; data: number[] }[];
}): DashboardChartCard {
  return {
    id: input.id,
    title: input.title,
    subtitle: input.subtitle,
    projection: {
      chartType: input.chartType,
      title: input.title,
      categories: input.categories,
      series: input.series,
      timeSeriesComparison: null,
    },
  };
}

function moduleMatchesFilter(
  filterModule: ReportingModuleFilter,
  target: 'm2-validation' | 'm2-collect' | 'm2-analysis' | 'm2-approval',
): boolean {
  return filterModule === 'all' || filterModule === target;
}

export async function getSuperAdminDashboardData(input: {
  actorUserId: number;
  actorRole: string;
  query: DashboardFilterQuery;
}): Promise<SuperAdminDashboardData> {
  if (input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Super Admin privileges are required to view the platform dashboard.',
    );
  }

  const filterModule: ReportingModuleFilter = input.query.module ?? 'all';
  const selectedOrgId =
    input.query.organizationId &&
    Number.isInteger(Number(input.query.organizationId)) &&
    Number(input.query.organizationId) > 0
      ? Number(input.query.organizationId)
      : null;

  const dateRange = resolveDateRange({
    preset: input.query.preset,
    fromDate: input.query.fromDate,
    toDate: input.query.toDate,
    timezone: 'UTC',
  });
  const fromDate = new Date(dateRange.fromDate);
  const toDate = new Date(dateRange.toDate);

  const scopeKey = buildActorScopeKey({
    role: 'super_admin',
    organizationId: null,
    userId: input.actorUserId,
  });

  const cached = await getReportingCached<SuperAdminDashboardData>({
    namespace: 'dashboard',
    scopeKey,
    organizationId: null,
    freshnessOrganizationId: selectedOrgId,
    params: {
      view: 'super_admin_dashboard',
      fromDate: dateRange.fromDate,
      toDate: dateRange.toDate,
      selectedOrgId,
      filterModule,
    },
  });

  if (cached.hit) {
    return {
      ...cached.value,
      cached: true,
    };
  }

  const allOrgs = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      code: organizations.code,
      orgUid: organizations.orgUid,
      organizationType: organizations.organizationType,
      status: organizations.status,
      registeredAt: organizations.registeredAt,
    })
    .from(organizations)
    .where(isNull(organizations.deletedAt))
    .orderBy(desc(organizations.registeredAt));

  if (selectedOrgId !== null && !allOrgs.some((o) => o.id === selectedOrgId)) {
    throw new NotFoundError('Selected organization was not found.');
  }

  const orgNameMap = new Map(allOrgs.map((o) => [o.id, o.name]));
  const scopedOrgs = selectedOrgId
    ? allOrgs.filter((o) => o.id === selectedOrgId)
    : allOrgs;
  const scopedOrgIds = scopedOrgs.map((o) => o.id);

  const orgsInRange = scopedOrgs.filter(
    (o) => o.registeredAt >= fromDate && o.registeredAt <= toDate,
  );

  // Users: strictly deduplicated real users belonging to non-deleted org(s) plus platform Super Admins.
  let userRows: {
    id: number;
    accountStatus: string;
    membershipStatus?: string;
    createdAt: Date;
  }[] = [];

  if (selectedOrgId !== null) {
    userRows = await db
      .select({
        id: users.id,
        accountStatus: users.accountStatus,
        membershipStatus: organizationMemberships.status,
        createdAt: users.createdAt,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(eq(organizationMemberships.organizationId, selectedOrgId));
  } else {
    const [superAdminRows, activeOrgMemberRows] = await Promise.all([
      db
        .select({
          id: users.id,
          accountStatus: users.accountStatus,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.platformRole, 'super_admin')),
      scopedOrgIds.length > 0
        ? db
            .select({
              id: users.id,
              accountStatus: users.accountStatus,
              membershipStatus: organizationMemberships.status,
              createdAt: users.createdAt,
            })
            .from(organizationMemberships)
            .innerJoin(users, eq(organizationMemberships.userId, users.id))
            .where(inArray(organizationMemberships.organizationId, scopedOrgIds))
        : Promise.resolve([]),
    ]);
    const dedupUsers = new Map<
      number,
      {
        id: number;
        accountStatus: string;
        membershipStatus?: string;
        createdAt: Date;
      }
    >();
    for (const sa of superAdminRows) {
      dedupUsers.set(sa.id, sa);
    }
    for (const member of activeOrgMemberRows) {
      const existing = dedupUsers.get(member.id);
      if (!existing || existing.membershipStatus !== 'active') {
        dedupUsers.set(member.id, member);
      }
    }
    userRows = Array.from(dedupUsers.values());
  }

  const usersInRange = userRows.filter(
    (u) => u.createdAt >= fromDate && u.createdAt <= toDate,
  );
  const activeUsersCount = userRows.filter((u) => {
    if (u.membershipStatus !== undefined) {
      return u.accountStatus === 'active' && u.membershipStatus === 'active';
    }
    return u.accountStatus === 'active';
  }).length;

  // Subscriptions & Approvals (scoped strictly to non-deleted organizations)
  const subRows =
    scopedOrgIds.length > 0
      ? await db
          .select({
            status: organizationSubscriptions.status,
          })
          .from(organizationSubscriptions)
          .where(inArray(organizationSubscriptions.organizationId, scopedOrgIds))
      : [];

  const subBreakdownMap = new Map<string, number>();
  for (const s of subRows) {
    subBreakdownMap.set(s.status, (subBreakdownMap.get(s.status) ?? 0) + 1);
  }
  const subscriptionStatusOverview = Array.from(subBreakdownMap.entries()).map(
    ([status, count]) => ({ status, count }),
  );

  const pendingSubApprovalsRows =
    scopedOrgIds.length > 0
      ? await db
          .select({ id: subscriptionApprovals.id })
          .from(subscriptionApprovals)
          .where(
            and(
              inArray(subscriptionApprovals.organizationId, scopedOrgIds),
              eq(subscriptionApprovals.decision, 'PENDING'),
            ),
          )
      : [];

  // Validation jobs in range (scoped to non-deleted organizations)
  const valRows =
    scopedOrgIds.length > 0 && moduleMatchesFilter(filterModule, 'm2-validation')
      ? await db
          .select({
            id: validationJobs.id,
            status: validationJobs.status,
            validCount: validationJobs.validCount,
            failedCount: validationJobs.failedCount,
            createdAt: validationJobs.createdAt,
          })
          .from(validationJobs)
          .where(
            and(
              inArray(validationJobs.organizationId, scopedOrgIds),
              gte(validationJobs.createdAt, fromDate),
              lte(validationJobs.createdAt, toDate),
            ),
          )
      : [];

  // Collect records in range (exclude DELETED records and deleted orgs)
  const collectRows =
    scopedOrgIds.length > 0 && moduleMatchesFilter(filterModule, 'm2-collect')
      ? await db
          .select({
            id: collectRecords.id,
            createdAt: collectRecords.createdAt,
          })
          .from(collectRecords)
          .where(
            and(
              inArray(collectRecords.organizationId, scopedOrgIds),
              ne(collectRecords.status, 'DELETED'),
              gte(collectRecords.createdAt, fromDate),
              lte(collectRecords.createdAt, toDate),
            ),
          )
      : [];

  // Analysis reports (saved_analyses) in range (scoped to non-deleted organizations)
  const analysisRows =
    scopedOrgIds.length > 0 && moduleMatchesFilter(filterModule, 'm2-analysis')
      ? await db
          .select({
            id: savedAnalyses.id,
            createdAt: savedAnalyses.createdAt,
          })
          .from(savedAnalyses)
          .where(
            and(
              inArray(savedAnalyses.organizationId, scopedOrgIds),
              gte(savedAnalyses.createdAt, fromDate),
              lte(savedAnalyses.createdAt, toDate),
            ),
          )
      : [];

  // Workflow submissions in range (exclude archived/deleted submissions and deleted orgs)
  const subWorkflowConditions = [
    isNull(submissions.deletedAt),
    isNull(submissions.archivedAt),
    gte(submissions.createdAt, fromDate),
    lte(submissions.createdAt, toDate),
  ];
  if (scopedOrgIds.length > 0) {
    subWorkflowConditions.push(inArray(submissions.organizationId, scopedOrgIds));
  }
  if (filterModule !== 'all' && filterModule !== 'm2-approval') {
    subWorkflowConditions.push(eq(submissions.sourceModuleId, filterModule));
  }
  const submissionRows =
    scopedOrgIds.length > 0
      ? await db
          .select({
            id: submissions.id,
            sourceModuleId: submissions.sourceModuleId,
            status: submissions.status,
            createdAt: submissions.createdAt,
          })
          .from(submissions)
          .where(and(...subWorkflowConditions))
      : [];

  // Recent platform activities (sanitized: no passwordHashes, tokens, or secrets)
  const auditConditions = [
    gte(auditEvents.createdAt, fromDate),
    lte(auditEvents.createdAt, toDate),
  ];
  if (selectedOrgId !== null) {
    auditConditions.push(eq(auditEvents.organizationId, selectedOrgId));
  }
  const auditRows = await db
    .select({
      id: auditEvents.id,
      organizationId: auditEvents.organizationId,
      actorRole: auditEvents.actorRole,
      actorEmail: users.email,
      action: auditEvents.action,
      resourceType: auditEvents.resourceType,
      createdAt: auditEvents.createdAt,
    })
    .from(auditEvents)
    .leftJoin(users, eq(auditEvents.actorUserId, users.id))
    .where(and(...auditConditions))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(12);

  const recentActivities: DashboardActivityItem[] = auditRows.map((row) => ({
    id: String(row.id),
    action: row.action,
    summary: `${row.action.replace(/[._]/g, ' ')} (${row.resourceType})`,
    moduleId: row.resourceType,
    actorLabel: row.actorEmail ?? row.actorRole ?? 'system',
    organizationName:
      row.organizationId !== null ? (orgNameMap.get(row.organizationId) ?? null) : 'Platform',
    result: 'success',
    createdAt: row.createdAt.toISOString(),
  }));

  const pendingOrgs = scopedOrgs
    .filter((o) => o.status === 'PENDING')
    .slice(0, 8)
    .map((o) => ({
      id: String(o.id),
      name: o.name,
      code: o.code,
      orgUid: o.orgUid ?? null,
      organizationType: o.organizationType,
      status: normalizeOrgStatus(o.status),
      registeredAt: o.registeredAt.toISOString(),
    }));

  const payload: SuperAdminDashboardData = {
    role: 'super_admin',
    generatedAt: new Date().toISOString(),
    cached: false,
    dateRange,
    appliedFilters: {
      organizationId: selectedOrgId ? String(selectedOrgId) : null,
      module: filterModule,
    },
    kpis: {
      totalOrganizations: scopedOrgs.length,
      activeOrganizations: scopedOrgs.filter((o) => o.status === 'ACTIVE').length,
      pendingOrganizations: scopedOrgs.filter((o) => o.status === 'PENDING').length,
      suspendedOrganizations: scopedOrgs.filter((o) => o.status === 'SUSPENDED').length,
      totalUsers: userRows.length,
      activeUsers: activeUsersCount,
      totalValidationReports: valRows.length,
      totalCollectSubmissions: collectRows.length,
      totalAnalysisReports: analysisRows.length,
      pendingOrganizationApprovals: scopedOrgs.filter((o) => o.status === 'PENDING').length,
      activeSubscriptions: subRows.filter((s) => s.status === 'ACTIVE').length,
      pendingSubscriptionApprovals: pendingSubApprovalsRows.length,
    },
    subscriptionStatusOverview,
    pendingApprovalsList: pendingOrgs,
    recentActivities,
    charts: {
      organizationRegistrationTrends: buildDailyOrMonthlySeriesChart({
        id: 'org-reg-trends',
        title: 'Organization Registration Trends',
        subtitle: `Registrations within ${dateRange.label}`,
        chartType: 'area',
        range: dateRange,
        seriesInputs: [
          {
            id: 'orgs',
            name: 'Organizations Registered',
            dates: orgsInRange.map((o) => o.registeredAt),
          },
        ],
      }),
      userRegistrationTrends: buildDailyOrMonthlySeriesChart({
        id: 'user-reg-trends',
        title: 'User Registration Trends',
        subtitle: `Accounts created within ${dateRange.label}`,
        chartType: 'line',
        range: dateRange,
        seriesInputs: [
          {
            id: 'users',
            name: 'Registered Users',
            dates: usersInRange.map((u) => u.createdAt),
          },
        ],
      }),
      moduleUsage: buildCategoryChart({
        id: 'module-usage',
        title: 'Module Usage Overview',
        subtitle: 'Activity volume across active platform modules',
        chartType: 'bar',
        categories: ['M2 Validation', 'M2 Collect', 'M2 Analysis', 'Workflow Submissions'],
        series: [
          {
            id: 'usage',
            name: 'Items Created',
            data: [
              valRows.length,
              collectRows.length,
              analysisRows.length,
              submissionRows.length,
            ],
          },
        ],
      }),
      submissionTrends: buildDailyOrMonthlySeriesChart({
        id: 'submission-trends',
        title: 'Submission Trends',
        subtitle: `Collect records & workflow submissions (${dateRange.label})`,
        chartType: 'grouped_bar',
        range: dateRange,
        seriesInputs: [
          {
            id: 'collect',
            name: 'Collect Submissions',
            dates: collectRows.map((c) => c.createdAt),
          },
          {
            id: 'workflow',
            name: 'Workflow Submissions',
            dates: submissionRows.map((s) => s.createdAt),
          },
        ],
      }),
      validationActivity: buildDailyOrMonthlySeriesChart({
        id: 'validation-activity',
        title: 'Validation Activity',
        subtitle: `Validation jobs created (${dateRange.label})`,
        chartType: 'bar',
        range: dateRange,
        seriesInputs: [
          {
            id: 'validation',
            name: 'Validation Reports',
            dates: valRows.map((v) => v.createdAt),
          },
        ],
      }),
      analysisActivity: buildDailyOrMonthlySeriesChart({
        id: 'analysis-activity',
        title: 'Analysis Activity',
        subtitle: `Saved analysis reports created (${dateRange.label})`,
        chartType: 'line',
        range: dateRange,
        seriesInputs: [
          {
            id: 'analysis',
            name: 'Analysis Reports',
            dates: analysisRows.map((a) => a.createdAt),
          },
        ],
      }),
    },
    organizationOptions: allOrgs.map((o) => ({
      id: String(o.id),
      name: o.name,
      code: o.code,
      status: normalizeOrgStatus(o.status),
    })),
    shortcuts: [
      {
        id: 'orgs',
        label: 'Organizations',
        description: 'Register, approve, or suspend tenant workspaces',
        targetView: 'organizations',
      },
      {
        id: 'billing',
        label: 'Billing & Approvals',
        description: 'Review organization subscription approvals',
        targetView: 'billing',
      },
      {
        id: 'reports',
        label: 'Unified Reports',
        description: 'Run cross-organization and module reports',
        targetView: 'reports',
      },
      {
        id: 'audit',
        label: 'Platform Audit',
        description: 'Inspect platform-wide security and operational logs',
        targetView: 'audit',
      },
    ],
  };

  setReportingCached({
    key: cached.key,
    scopeKey,
    organizationId: null,
    freshnessSignature: cached.freshnessSignature,
    value: payload,
  });

  return payload;
}

export async function getOrgAdminDashboardData(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  query: DashboardFilterQuery;
}): Promise<OrgAdminDashboardData> {
  if (input.actorRole !== 'org_admin' && input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Organization Admin access is required for the organization operations dashboard.',
    );
  }

  const [org] = await db
    .select()
    .from(organizations)
    .where(
      and(
        eq(organizations.id, input.organizationId),
        isNull(organizations.deletedAt),
      ),
    )
    .limit(1);

  if (!org) {
    throw new NotFoundError('Organization workspace was not found.');
  }

  const [settings] = await db
    .select({ timezone: organizationSettings.timezone })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, input.organizationId))
    .limit(1);

  const filterModule: ReportingModuleFilter = input.query.module ?? 'all';
  const dateRange = resolveDateRange({
    preset: input.query.preset,
    fromDate: input.query.fromDate,
    toDate: input.query.toDate,
    timezone: settings?.timezone ?? 'UTC',
  });
  const fromDate = new Date(dateRange.fromDate);
  const toDate = new Date(dateRange.toDate);

  const scopeKey = buildActorScopeKey({
    role: input.actorRole,
    organizationId: input.organizationId,
    userId: input.actorUserId,
  });

  const cached = await getReportingCached<OrgAdminDashboardData>({
    namespace: 'dashboard',
    scopeKey,
    organizationId: input.organizationId,
    freshnessOrganizationId: input.organizationId,
    params: {
      view: 'org_admin_dashboard',
      fromDate: dateRange.fromDate,
      toDate: dateRange.toDate,
      filterModule,
    },
  });

  if (cached.hit) {
    return {
      ...cached.value,
      cached: true,
    };
  }

  // Memberships & users in organization
  const members = await db
    .select({
      userId: organizationMemberships.userId,
      membershipStatus: organizationMemberships.status,
      accountStatus: users.accountStatus,
      email: users.email,
      displayName: users.displayName,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .where(eq(organizationMemberships.organizationId, input.organizationId));

  const activeMembers = members.filter(
    (m) => m.membershipStatus === 'active' && m.accountStatus === 'active',
  );
  const suspendedMembersCount = members.filter(
    (m) =>
      m.membershipStatus === 'suspended' ||
      m.membershipStatus === 'deactivated' ||
      m.accountStatus === 'suspended',
  ).length;

  const nowTs = new Date();
  const todayIso = nowTs.toISOString().slice(0, 10);

  const [pendingRegRows, activeLinkRows, todayAttendanceRows, attendanceExceptionRows] =
    await Promise.all([
      db
        .select({ id: userRegistrationRequests.id })
        .from(userRegistrationRequests)
        .where(
          and(
            eq(userRegistrationRequests.organizationId, input.organizationId),
            eq(userRegistrationRequests.status, 'PENDING'),
          ),
        ),
      db
        .select({ id: staffRegistrationLinks.id })
        .from(staffRegistrationLinks)
        .where(
          and(
            eq(staffRegistrationLinks.organizationId, input.organizationId),
            eq(staffRegistrationLinks.status, 'ACTIVE'),
            or(
              isNull(staffRegistrationLinks.expiresAt),
              gt(staffRegistrationLinks.expiresAt, nowTs),
            ),
            or(
              isNull(staffRegistrationLinks.maxRegistrations),
              lt(
                staffRegistrationLinks.registrationsCount,
                staffRegistrationLinks.maxRegistrations,
              ),
            ),
          ),
        ),
      db
        .select({
          id: attendanceSessions.id,
          userId: attendanceSessions.userId,
          status: attendanceSessions.status,
        })
        .from(attendanceSessions)
        .where(
          and(
            eq(attendanceSessions.organizationId, input.organizationId),
            eq(attendanceSessions.workDate, todayIso),
          ),
        ),
      db
        .select({ id: attendanceExceptions.id })
        .from(attendanceExceptions)
        .where(
          and(
            eq(attendanceExceptions.organizationId, input.organizationId),
            gte(attendanceExceptions.createdAt, fromDate),
            lte(attendanceExceptions.createdAt, toDate),
          ),
        ),
    ]);

  const presentUserIds = new Set(todayAttendanceRows.map((a) => a.userId));
  const workingNowCount = todayAttendanceRows.filter(
    (a) => a.status === 'CLOCKED_IN',
  ).length;

  // Validation jobs
  const valJobs = moduleMatchesFilter(filterModule, 'm2-validation')
    ? await db
        .select({
          id: validationJobs.id,
          validCount: validationJobs.validCount,
          failedCount: validationJobs.failedCount,
          pendingCount: validationJobs.pendingCount,
          unavailableCount: validationJobs.unavailableCount,
          createdAt: validationJobs.createdAt,
        })
        .from(validationJobs)
        .where(
          and(
            eq(validationJobs.organizationId, input.organizationId),
            gte(validationJobs.createdAt, fromDate),
            lte(validationJobs.createdAt, toDate),
          ),
        )
    : [];

  // Collect forms & records & sync logs (exclude archived forms & deleted records)
  const forms = moduleMatchesFilter(filterModule, 'm2-collect')
    ? await db
        .select({
          id: collectForms.id,
          title: collectForms.title,
          formCode: collectForms.formCode,
        })
        .from(collectForms)
        .where(
          and(
            eq(collectForms.organizationId, input.organizationId),
            ne(collectForms.status, 'ARCHIVED'),
          ),
        )
    : [];

  const collectRecs = moduleMatchesFilter(filterModule, 'm2-collect')
    ? await db
        .select({
          id: collectRecords.id,
          formId: collectRecords.formId,
          syncState: collectRecords.syncState,
          createdAt: collectRecords.createdAt,
        })
        .from(collectRecords)
        .where(
          and(
            eq(collectRecords.organizationId, input.organizationId),
            ne(collectRecords.status, 'DELETED'),
            gte(collectRecords.createdAt, fromDate),
            lte(collectRecords.createdAt, toDate),
          ),
        )
    : [];

  const syncLogs = moduleMatchesFilter(filterModule, 'm2-collect')
    ? await db
        .select({
          id: collectSyncLogs.id,
          outcome: collectSyncLogs.outcome,
          createdAt: collectSyncLogs.createdAt,
        })
        .from(collectSyncLogs)
        .where(
          and(
            eq(collectSyncLogs.organizationId, input.organizationId),
            gte(collectSyncLogs.createdAt, fromDate),
            lte(collectSyncLogs.createdAt, toDate),
          ),
        )
    : [];

  // Analysis reports
  const analyses = moduleMatchesFilter(filterModule, 'm2-analysis')
    ? await db
        .select({
          id: savedAnalyses.id,
          createdAt: savedAnalyses.createdAt,
        })
        .from(savedAnalyses)
        .where(
          and(
            eq(savedAnalyses.organizationId, input.organizationId),
            gte(savedAnalyses.createdAt, fromDate),
            lte(savedAnalyses.createdAt, toDate),
          ),
        )
    : [];

  // Active submissions in organization (exclude archived and soft-deleted)
  const subConditions = [
    eq(submissions.organizationId, input.organizationId),
    isNull(submissions.deletedAt),
    isNull(submissions.archivedAt),
    gte(submissions.createdAt, fromDate),
    lte(submissions.createdAt, toDate),
  ];
  if (filterModule !== 'all' && filterModule !== 'm2-approval') {
    subConditions.push(eq(submissions.sourceModuleId, filterModule));
  }
  const subRows = await db
    .select({
      id: submissions.id,
      status: submissions.status,
      sourceModuleId: submissions.sourceModuleId,
      createdAt: submissions.createdAt,
      decidedAt: submissions.decidedAt,
    })
    .from(submissions)
    .where(and(...subConditions));

  const pendingApprovals = subRows.filter(
    (s) => s.status === 'SUBMITTED' || s.status === 'UNDER_REVIEW',
  );
  const approvedSubs = subRows.filter((s) =>
    ['APPROVED', 'FORWARDING', 'FORWARDED', 'FORWARD_FAILED'].includes(
      s.status,
    ),
  );
  const rejectedSubs = subRows.filter((s) => s.status === 'REJECTED');

  // Count distinct unsynced Collect records once (never add retry sync log rows on top).
  const pendingSyncsCount = collectRecs.filter(
    (r) => r.syncState !== 'SYNCED',
  ).length;
  const failedSyncsCount = syncLogs.filter(
    (l) => l.outcome === 'FAILED' || l.outcome === 'VALIDATION_FAILED',
  ).length;

  // Organization Audit Events for user activity & recent events
  const orgAuditRows = await db
    .select({
      id: organizationAuditEvents.id,
      actorUserId: organizationAuditEvents.actorUserId,
      actorRole: organizationAuditEvents.actorRole,
      actorEmail: users.email,
      action: organizationAuditEvents.action,
      result: organizationAuditEvents.result,
      targetType: organizationAuditEvents.targetType,
      createdAt: organizationAuditEvents.createdAt,
    })
    .from(organizationAuditEvents)
    .leftJoin(users, eq(organizationAuditEvents.actorUserId, users.id))
    .where(
      and(
        eq(organizationAuditEvents.organizationId, input.organizationId),
        gte(organizationAuditEvents.createdAt, fromDate),
        lte(organizationAuditEvents.createdAt, toDate),
      ),
    )
    .orderBy(desc(organizationAuditEvents.createdAt), desc(organizationAuditEvents.id));

  // Collect form usage chart breakdown
  const formNameById = new Map(forms.map((f) => [f.id, f.title]));
  const formUsageCounts = new Map<string, number>();
  for (const r of collectRecs) {
    const label = formNameById.get(r.formId) ?? `Form #${r.formId}`;
    formUsageCounts.set(label, (formUsageCounts.get(label) ?? 0) + 1);
  }
  const topFormEntries = Array.from(formUsageCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  // User activity breakdown (top active members in org)
  const userActivityCounts = new Map<string, number>();
  for (const ev of orgAuditRows) {
    const label = ev.actorEmail ?? ev.actorRole ?? 'System';
    userActivityCounts.set(label, (userActivityCounts.get(label) ?? 0) + 1);
  }
  const topUserActivity = Array.from(userActivityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  // Validation success vs failure sums across jobs in period
  const totalValidRecords = valJobs.reduce((acc, j) => acc + j.validCount, 0);
  const totalFailedRecords = valJobs.reduce((acc, j) => acc + j.failedCount, 0);
  const totalPendingRecords = valJobs.reduce((acc, j) => acc + j.pendingCount, 0);
  const totalUnavailableRecords = valJobs.reduce(
    (acc, j) => acc + j.unavailableCount,
    0,
  );

  const shortcuts: DashboardShortcut[] = [
    {
      id: 'users',
      label: 'Staff Management',
      description: 'Manage staff, registration links, and pending approvals',
      targetView: 'users',
    },
    {
      id: 'attendance_gps',
      label: 'Attendance Management',
      description: 'Monitor live staff clock-ins, GPS verification, and shifts',
      targetView: 'attendance_gps',
    },
    {
      id: 'queue',
      label: 'Approval Queue',
      description: 'Review pending organization submissions',
      targetView: 'queue',
    },
    {
      id: 'validation',
      label: 'M2 Validation',
      description: 'Run workbook validations and correct records',
      targetView: 'validation',
    },
    {
      id: 'collect',
      label: 'M2 Collect',
      description: 'Publish forms and inspect field submissions',
      targetView: 'collect',
    },
    {
      id: 'analysis',
      label: 'M2 Analysis',
      description: 'Build pivot tables and visual analyses',
      targetView: 'analysis',
    },
    {
      id: 'reports',
      label: 'Reports & Analytics',
      description: 'Generate & export cross-module reports',
      targetView: 'reports',
    },
    {
      id: 'org_profile',
      label: 'Organization Settings',
      description: 'Manage contact profile, Work LGA view, and defaults',
      targetView: 'org_profile',
    },
    {
      id: 'notifications',
      label: 'Notifications',
      description: 'View registration, email, and attendance alerts',
      targetView: 'notifications',
    },
    {
      id: 'audit',
      label: 'Audit Activity',
      description: 'Review organization operational audit logs',
      targetView: 'audit',
    },
  ];

  const [subEnforcement, onboardingSubscription] = await Promise.all([
    getActiveSubscriptionForEnforcement(input.organizationId),
    evaluateOrganizationOnboardingState(input.organizationId).catch(() => undefined),
  ]);

  const payload: OrgAdminDashboardData = {
    role: 'org_admin',
    generatedAt: new Date().toISOString(),
    cached: false,
    organization: {
      id: String(org.id),
      name: org.name,
      code: org.code,
      orgUid: org.orgUid ?? null,
      status: normalizeOrgStatus(org.status),
      organizationType: org.organizationType,
      subscriptionTier: org.subscriptionTier,
      subscriptionStatus: org.subscriptionStatus,
      subscriptionSummary: {
        isActive: subEnforcement.active,
        isRestricted: !subEnforcement.active,
        status: subEnforcement.status,
        displayStatus:
          subEnforcement.subscription?.displayStatus ?? subEnforcement.status,
        effectiveAccessStatus: subEnforcement.effectiveAccessStatus,
        planName: subEnforcement.subscription?.planName ?? null,
        tierCode: subEnforcement.subscription?.tierCode ?? null,
        durationLabel: subEnforcement.subscription?.durationLabel ?? null,
        expiresAt: subEnforcement.subscription?.expiresAt ?? null,
        paidExpiresAt: subEnforcement.subscription?.paidExpiresAt ?? null,
        gracePeriodDays: subEnforcement.subscription?.gracePeriodDays ?? 25,
        graceExpiresAt: subEnforcement.subscription?.graceExpiresAt ?? null,
        inGracePeriod: subEnforcement.inGracePeriod,
        graceDaysRemaining: subEnforcement.graceDaysRemaining,
        approvedMaxUsers: subEnforcement.subscription?.maxUsers ?? null,
      },
      onboardingSubscription,
    },
    dateRange,
    appliedFilters: {
      module: filterModule,
    },
    kpis: {
      totalUsers: members.length,
      activeUsers: activeMembers.length,
      suspendedUsers: suspendedMembersCount,
      pendingRegistrationRequests: pendingRegRows.length,
      activeRegistrationLinks: activeLinkRows.length,
      attendancePresentToday: presentUserIds.size,
      attendanceCurrentlyWorking: workingNowCount,
      attendanceExceptionsCount: attendanceExceptionRows.length,
      totalValidationTasks: valJobs.length,
      // Single source of truth: count real validation jobs without double-counting linked workflow submissions.
      totalValidationReports: valJobs.length,
      totalCollectForms: forms.length,
      totalCollectSubmissions: collectRecs.length,
      totalAnalysisReports: analyses.length,
      pendingApprovalsCount: pendingApprovals.length,
      approvedSubmissionsCount: approvedSubs.length,
      rejectedSubmissionsCount: rejectedSubs.length,
      pendingSynchronizationsCount: pendingSyncsCount,
      failedSynchronizationsCount: failedSyncsCount,
    },
    recentActivities: orgAuditRows.slice(0, 10).map((row) => ({
      id: String(row.id),
      action: row.action,
      summary: `${row.action.replace(/[._]/g, ' ')} (${row.targetType})`,
      moduleId: row.targetType,
      actorLabel: row.actorEmail ?? row.actorRole ?? 'system',
      organizationName: org.name,
      result: row.result,
      createdAt: row.createdAt.toISOString(),
    })),
    charts: {
      submissionTrends: buildDailyOrMonthlySeriesChart({
        id: 'org-submission-trends',
        title: 'Daily & Monthly Submissions',
        subtitle: `Collect & workflow submissions (${dateRange.label})`,
        chartType: 'grouped_bar',
        range: dateRange,
        seriesInputs: [
          {
            id: 'collect_submissions',
            name: 'Collect Submissions',
            dates: collectRecs.map((c) => c.createdAt),
          },
          {
            id: 'workflow_submissions',
            name: 'Workflow Submissions',
            dates: subRows.map((s) => s.createdAt),
          },
        ],
      }),
      validationSuccessFailure: buildCategoryChart({
        id: 'org-validation-outcomes',
        title: 'Validation Success & Failure',
        subtitle: `Verified vs failed records (${dateRange.label})`,
        chartType: 'doughnut',
        categories: ['Valid', 'Failed', 'Pending', 'Unavailable'],
        series: [
          {
            id: 'validation_outcomes',
            name: 'Records',
            data: [
              totalValidRecords,
              totalFailedRecords,
              totalPendingRecords,
              totalUnavailableRecords,
            ],
          },
        ],
      }),
      collectFormUsage: buildCategoryChart({
        id: 'org-collect-form-usage',
        title: 'Collect Form Usage',
        subtitle: 'Submissions recorded per Collect form',
        chartType: 'horizontal_bar',
        categories: topFormEntries.map(([name]) => name),
        series: [
          {
            id: 'form_submissions',
            name: 'Submissions',
            data: topFormEntries.map(([, cnt]) => cnt),
          },
        ],
      }),
      userActivity: buildCategoryChart({
        id: 'org-user-activity',
        title: 'User Activity',
        subtitle: `Events recorded by organization members (${dateRange.label})`,
        chartType: 'bar',
        categories: topUserActivity.map(([label]) => label),
        series: [
          {
            id: 'events',
            name: 'Actions',
            data: topUserActivity.map(([, cnt]) => cnt),
          },
        ],
      }),
      approvalTrends: buildDailyOrMonthlySeriesChart({
        id: 'org-approval-trends',
        title: 'Approval Trends',
        subtitle: `Approved vs rejected decisions (${dateRange.label})`,
        chartType: 'line',
        range: dateRange,
        seriesInputs: [
          {
            id: 'approved',
            name: 'Approved',
            dates: approvedSubs.map((s) => s.decidedAt ?? s.createdAt),
          },
          {
            id: 'rejected',
            name: 'Rejected',
            dates: rejectedSubs.map((s) => s.decidedAt ?? s.createdAt),
          },
        ],
      }),
      analysisReportGeneration: buildDailyOrMonthlySeriesChart({
        id: 'org-analysis-generation',
        title: 'Analysis Report Generation',
        subtitle: `Saved analyses created (${dateRange.label})`,
        chartType: 'area',
        range: dateRange,
        seriesInputs: [
          {
            id: 'analyses',
            name: 'Analysis Reports',
            dates: analyses.map((a) => a.createdAt),
          },
        ],
      }),
    },
    shortcuts,
  };

  setReportingCached({
    key: cached.key,
    scopeKey,
    organizationId: input.organizationId,
    freshnessSignature: cached.freshnessSignature,
    value: payload,
  });

  return payload;
}

export async function getOrgUserDashboardData(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  query: DashboardFilterQuery;
}): Promise<OrgUserDashboardData> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(
      and(
        eq(organizations.id, input.organizationId),
        isNull(organizations.deletedAt),
      ),
    )
    .limit(1);

  if (!org) {
    throw new NotFoundError('Organization workspace was not found.');
  }

  const [settings] = await db
    .select({ timezone: organizationSettings.timezone })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, input.organizationId))
    .limit(1);

  const filterModule: ReportingModuleFilter = input.query.module ?? 'all';
  const dateRange = resolveDateRange({
    preset: input.query.preset,
    fromDate: input.query.fromDate,
    toDate: input.query.toDate,
    timezone: settings?.timezone ?? 'UTC',
  });
  const fromDate = new Date(dateRange.fromDate);
  const toDate = new Date(dateRange.toDate);

  const scopeKey = buildActorScopeKey({
    role: 'org_user',
    organizationId: input.organizationId,
    userId: input.actorUserId,
  });

  const cached = await getReportingCached<OrgUserDashboardData>({
    namespace: 'dashboard',
    scopeKey,
    organizationId: input.organizationId,
    freshnessOrganizationId: input.organizationId,
    params: {
      view: 'org_user_dashboard',
      actorUserId: input.actorUserId,
      fromDate: dateRange.fromDate,
      toDate: dateRange.toDate,
      filterModule,
    },
  });

  if (cached.hit) {
    return {
      ...cached.value,
      cached: true,
    };
  }

  // Personal Validation jobs created by this user only
  const myValJobs = moduleMatchesFilter(filterModule, 'm2-validation')
    ? await db
        .select({
          id: validationJobs.id,
          validCount: validationJobs.validCount,
          failedCount: validationJobs.failedCount,
          pendingCount: validationJobs.pendingCount,
          unavailableCount: validationJobs.unavailableCount,
          createdAt: validationJobs.createdAt,
        })
        .from(validationJobs)
        .where(
          and(
            eq(validationJobs.organizationId, input.organizationId),
            eq(validationJobs.createdByUserId, input.actorUserId),
            gte(validationJobs.createdAt, fromDate),
            lte(validationJobs.createdAt, toDate),
          ),
        )
    : [];

  // Collect forms assigned to this user (or all_org_users)
  const myAssignedFormIds = await db
    .select({ formId: collectFormAssignments.formId })
    .from(collectFormAssignments)
    .where(
      and(
        eq(collectFormAssignments.organizationId, input.organizationId),
        or(
          eq(collectFormAssignments.assignmentScope, 'all_org_users'),
          eq(collectFormAssignments.userId, input.actorUserId),
        ),
      ),
    );
  const assignedIdsSet = new Set(myAssignedFormIds.map((r) => r.formId));
  const myOwnedOrAssignedForms = moduleMatchesFilter(filterModule, 'm2-collect')
    ? await db
        .select({ id: collectForms.id, createdByUserId: collectForms.createdByUserId })
        .from(collectForms)
        .where(
          and(
            eq(collectForms.organizationId, input.organizationId),
            eq(collectForms.status, 'ACTIVE'),
          ),
        )
    : [];
  const visibleFormCount = myOwnedOrAssignedForms.filter(
    (f) => f.createdByUserId === input.actorUserId || assignedIdsSet.has(f.id),
  ).length;

  // Collect records collected by this user (exclude DELETED)
  const myCollectRecs = moduleMatchesFilter(filterModule, 'm2-collect')
    ? await db
        .select({
          id: collectRecords.id,
          syncState: collectRecords.syncState,
          createdAt: collectRecords.createdAt,
        })
        .from(collectRecords)
        .where(
          and(
            eq(collectRecords.organizationId, input.organizationId),
            eq(collectRecords.collectorUserId, input.actorUserId),
            ne(collectRecords.status, 'DELETED'),
            gte(collectRecords.createdAt, fromDate),
            lte(collectRecords.createdAt, toDate),
          ),
        )
    : [];

  // Sync logs for this user
  const mySyncLogs = moduleMatchesFilter(filterModule, 'm2-collect')
    ? await db
        .select({
          id: collectSyncLogs.id,
          outcome: collectSyncLogs.outcome,
          createdAt: collectSyncLogs.createdAt,
        })
        .from(collectSyncLogs)
        .where(
          and(
            eq(collectSyncLogs.organizationId, input.organizationId),
            eq(collectSyncLogs.collectorUserId, input.actorUserId),
            gte(collectSyncLogs.createdAt, fromDate),
            lte(collectSyncLogs.createdAt, toDate),
          ),
        )
    : [];

  // Analysis reports created by this user
  const myAnalyses = moduleMatchesFilter(filterModule, 'm2-analysis')
    ? await db
        .select({
          id: savedAnalyses.id,
          createdAt: savedAnalyses.createdAt,
        })
        .from(savedAnalyses)
        .where(
          and(
            eq(savedAnalyses.organizationId, input.organizationId),
            eq(savedAnalyses.createdByUserId, input.actorUserId),
            gte(savedAnalyses.createdAt, fromDate),
            lte(savedAnalyses.createdAt, toDate),
          ),
        )
    : [];

  // Personal active submissions (exclude archived and soft-deleted)
  const mySubConditions = [
    eq(submissions.organizationId, input.organizationId),
    eq(submissions.submittedByUserId, input.actorUserId),
    isNull(submissions.deletedAt),
    isNull(submissions.archivedAt),
    gte(submissions.createdAt, fromDate),
    lte(submissions.createdAt, toDate),
  ];
  if (filterModule !== 'all' && filterModule !== 'm2-approval') {
    mySubConditions.push(eq(submissions.sourceModuleId, filterModule));
  }
  const mySubs = await db
    .select({
      id: submissions.id,
      status: submissions.status,
      sourceModuleId: submissions.sourceModuleId,
      createdAt: submissions.createdAt,
    })
    .from(submissions)
    .where(and(...mySubConditions));

  const myPendingSubs = mySubs.filter((s) =>
    ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW'].includes(s.status),
  );
  const myApprovedSubs = mySubs.filter((s) =>
    ['APPROVED', 'FORWARDING', 'FORWARDED', 'FORWARD_FAILED'].includes(
      s.status,
    ),
  );
  const myRejectedSubs = mySubs.filter((s) => s.status === 'REJECTED');

  // Count distinct unsynced Collect records once (no retry sync log double-count).
  const myPendingSyncCount = myCollectRecs.filter(
    (r) => r.syncState !== 'SYNCED',
  ).length;
  const myFailedSyncCount = mySyncLogs.filter(
    (l) => l.outcome === 'FAILED' || l.outcome === 'VALIDATION_FAILED',
  ).length;

  // Personal audit activity only
  const myAuditRows = await db
    .select({
      id: organizationAuditEvents.id,
      action: organizationAuditEvents.action,
      result: organizationAuditEvents.result,
      targetType: organizationAuditEvents.targetType,
      createdAt: organizationAuditEvents.createdAt,
    })
    .from(organizationAuditEvents)
    .where(
      and(
        eq(organizationAuditEvents.organizationId, input.organizationId),
        eq(organizationAuditEvents.actorUserId, input.actorUserId),
        gte(organizationAuditEvents.createdAt, fromDate),
        lte(organizationAuditEvents.createdAt, toDate),
      ),
    )
    .orderBy(desc(organizationAuditEvents.createdAt), desc(organizationAuditEvents.id))
    .limit(10);

  // Check granular module permissions for shortcuts
  const [canVal, canCol, canAna, canRep] = await Promise.all([
    evaluateMemberModulePermission({
      organizationId: input.organizationId,
      userId: input.actorUserId,
      effectiveRole: input.actorRole,
      domain: 'validation',
      action: 'view',
    }),
    evaluateMemberModulePermission({
      organizationId: input.organizationId,
      userId: input.actorUserId,
      effectiveRole: input.actorRole,
      domain: 'collect',
      action: 'view',
    }),
    evaluateMemberModulePermission({
      organizationId: input.organizationId,
      userId: input.actorUserId,
      effectiveRole: input.actorRole,
      domain: 'analysis',
      action: 'view',
    }),
    evaluateMemberModulePermission({
      organizationId: input.organizationId,
      userId: input.actorUserId,
      effectiveRole: input.actorRole,
      domain: 'reports',
      action: 'view',
    }),
  ]);

  const shortcuts: DashboardShortcut[] = [];
  if (canVal) {
    shortcuts.push({
      id: 'validation',
      label: 'M2 Validation',
      description: 'Upload workbooks and correct failed rows',
      targetView: 'validation',
    });
  }
  if (canCol) {
    shortcuts.push({
      id: 'collect',
      label: 'M2 Collect',
      description: 'Fill assigned forms and sync offline entries',
      targetView: 'collect',
    });
  }
  if (canAna) {
    shortcuts.push({
      id: 'analysis',
      label: 'M2 Analysis',
      description: 'Explore your datasets and build charts',
      targetView: 'analysis',
    });
  }
  if (canRep) {
    shortcuts.push({
      id: 'reports',
      label: 'My Reports',
      description: 'Generate personal reports and export files',
      targetView: 'reports',
    });
  }
  shortcuts.push({
    id: 'my_submissions',
    label: 'My Submissions',
    description: 'Track approval progress for your submissions',
    targetView: 'my_submissions',
  });

  const payload: OrgUserDashboardData = {
    role: 'org_user',
    generatedAt: new Date().toISOString(),
    cached: false,
    organization: {
      id: String(org.id),
      name: org.name,
      code: org.code,
      orgUid: org.orgUid ?? null,
      status: normalizeOrgStatus(org.status),
    },
    dateRange,
    appliedFilters: {
      module: filterModule,
    },
    kpis: {
      myTotalTasks: myValJobs.length + myCollectRecs.length + myAnalyses.length,
      myValidationReports: myValJobs.length,
      myCollectForms: visibleFormCount,
      myCollectSubmissions: myCollectRecs.length,
      myAnalysisReports: myAnalyses.length,
      myPendingApprovals: myPendingSubs.length,
      myApprovedSubmissions: myApprovedSubs.length,
      myRejectedSubmissions: myRejectedSubs.length,
      myPendingSyncCount,
      myFailedSyncCount,
    },
    recentActivities: myAuditRows.map((row) => ({
      id: String(row.id),
      action: row.action,
      summary: `${row.action.replace(/[._]/g, ' ')} (${row.targetType})`,
      moduleId: row.targetType,
      actorLabel: 'You',
      organizationName: org.name,
      result: row.result,
      createdAt: row.createdAt.toISOString(),
    })),
    charts: {
      mySubmissionTrends: buildDailyOrMonthlySeriesChart({
        id: 'my-submission-trends',
        title: 'My Submission Trends',
        subtitle: `Collect records & submissions (${dateRange.label})`,
        chartType: 'bar',
        range: dateRange,
        seriesInputs: [
          {
            id: 'my_collect',
            name: 'My Collect Entries',
            dates: myCollectRecs.map((c) => c.createdAt),
          },
          {
            id: 'my_subs',
            name: 'My Workflow Submissions',
            dates: mySubs.map((s) => s.createdAt),
          },
        ],
      }),
      myValidationStatus: buildCategoryChart({
        id: 'my-validation-status',
        title: 'My Validation Breakdown',
        subtitle: 'Records across your validation tasks',
        chartType: 'doughnut',
        categories: ['Valid', 'Failed', 'Pending', 'Unavailable'],
        series: [
          {
            id: 'my_val_records',
            name: 'Records',
            data: [
              myValJobs.reduce((acc, j) => acc + j.validCount, 0),
              myValJobs.reduce((acc, j) => acc + j.failedCount, 0),
              myValJobs.reduce((acc, j) => acc + j.pendingCount, 0),
              myValJobs.reduce((acc, j) => acc + j.unavailableCount, 0),
            ],
          },
        ],
      }),
      myCollectActivity: buildDailyOrMonthlySeriesChart({
        id: 'my-collect-activity',
        title: 'My Collect Sync Activity',
        subtitle: `Synced vs failed attempts (${dateRange.label})`,
        chartType: 'line',
        range: dateRange,
        seriesInputs: [
          {
            id: 'synced',
            name: 'Synced',
            dates: mySyncLogs
              .filter((l) => l.outcome === 'SYNCED' || l.outcome === 'DEDUPLICATED')
              .map((l) => l.createdAt),
          },
          {
            id: 'failed',
            name: 'Issues / Conflicts',
            dates: mySyncLogs
              .filter((l) => l.outcome !== 'SYNCED' && l.outcome !== 'DEDUPLICATED')
              .map((l) => l.createdAt),
          },
        ],
      }),
      myAnalysisActivity: buildDailyOrMonthlySeriesChart({
        id: 'my-analysis-activity',
        title: 'My Analysis Activity',
        subtitle: `Analyses created (${dateRange.label})`,
        chartType: 'area',
        range: dateRange,
        seriesInputs: [
          {
            id: 'my_analyses',
            name: 'My Analyses',
            dates: myAnalyses.map((a) => a.createdAt),
          },
        ],
      }),
    },
    shortcuts,
  };

  setReportingCached({
    key: cached.key,
    scopeKey,
    organizationId: input.organizationId,
    freshnessSignature: cached.freshnessSignature,
    value: payload,
  });

  return payload;
}
