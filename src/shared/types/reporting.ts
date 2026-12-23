import type { AnalysisChartProjection } from './analysis.ts';
import type { OnboardingSubscriptionSummary } from './subscriptionRequest.ts';
import type { ExportJobRecord, OrganizationStatus, PlatformRole } from './tenant.ts';

export type DateRangePreset =
  | 'today'
  | 'last_7_days'
  | 'last_30_days'
  | 'this_month'
  | 'previous_month'
  | 'custom';

export type ReportingModuleFilter =
  | 'all'
  | 'm2-validation'
  | 'm2-collect'
  | 'm2-analysis'
  | 'm2-approval';

export type ReportCategoryId =
  | 'validation_activities'
  | 'collect_submissions'
  | 'approved_submissions'
  | 'rejected_submissions'
  | 'user_activities'
  | 'organization_activities'
  | 'analysis_results'
  | 'synchronization_activities'
  | 'attendance_activities';

export type ReportRunStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface ResolvedDateRange {
  readonly preset: DateRangePreset;
  readonly timezone: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly label: string;
}

export interface DashboardFilterQuery {
  readonly preset?: DateRangePreset;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly organizationId?: string;
  readonly module?: ReportingModuleFilter;
}

export interface DashboardChartCard {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly projection: AnalysisChartProjection;
}

export interface DashboardActivityItem {
  readonly id: string;
  readonly action: string;
  readonly summary: string;
  readonly moduleId: string;
  readonly actorLabel: string;
  readonly organizationName?: string | null;
  readonly result: string;
  readonly createdAt: string;
}

export interface DashboardShortcut {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly targetView:
    | 'organizations'
    | 'users'
    | 'billing'
    | 'validation'
    | 'collect'
    | 'analysis'
    | 'queue'
    | 'my_submissions'
    | 'reports'
    | 'exports'
    | 'org_profile'
    | 'audit'
    | 'activity'
    | 'attendance_gps'
    | 'notifications';
}

export interface SuperAdminOrganizationFilterOption {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly status: OrganizationStatus;
}

export interface PendingOrganizationApprovalSummary {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly orgUid: string | null;
  readonly organizationType: string;
  readonly status: OrganizationStatus;
  readonly registeredAt: string;
}

export interface SubscriptionStatusBreakdownItem {
  readonly status: string;
  readonly count: number;
}

export interface SuperAdminDashboardData {
  readonly role: 'super_admin';
  readonly generatedAt: string;
  readonly cached: boolean;
  readonly dateRange: ResolvedDateRange;
  readonly appliedFilters: {
    readonly organizationId: string | null;
    readonly module: ReportingModuleFilter;
  };
  readonly kpis: {
    readonly totalOrganizations: number;
    readonly activeOrganizations: number;
    readonly pendingOrganizations: number;
    readonly suspendedOrganizations: number;
    readonly totalUsers: number;
    readonly activeUsers: number;
    readonly totalValidationReports: number;
    readonly totalCollectSubmissions: number;
    readonly totalAnalysisReports: number;
    readonly pendingOrganizationApprovals: number;
    readonly activeSubscriptions: number;
    readonly pendingSubscriptionApprovals: number;
  };
  readonly subscriptionStatusOverview: readonly SubscriptionStatusBreakdownItem[];
  readonly pendingApprovalsList: readonly PendingOrganizationApprovalSummary[];
  readonly recentActivities: readonly DashboardActivityItem[];
  readonly charts: {
    readonly organizationRegistrationTrends: DashboardChartCard;
    readonly userRegistrationTrends: DashboardChartCard;
    readonly moduleUsage: DashboardChartCard;
    readonly submissionTrends: DashboardChartCard;
    readonly validationActivity: DashboardChartCard;
    readonly analysisActivity: DashboardChartCard;
  };
  readonly organizationOptions: readonly SuperAdminOrganizationFilterOption[];
  readonly shortcuts: readonly DashboardShortcut[];
}

export interface OrgAdminDashboardData {
  readonly role: 'org_admin';
  readonly generatedAt: string;
  readonly cached: boolean;
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly code: string;
    readonly orgUid: string | null;
    readonly status: OrganizationStatus;
    readonly organizationType: string;
    readonly subscriptionTier: string;
    readonly subscriptionStatus: string;
    readonly subscriptionSummary?: {
      readonly isActive: boolean;
      readonly isRestricted: boolean;
      readonly status: string;
      readonly displayStatus: string;
      readonly effectiveAccessStatus?: string;
      readonly planName: string | null;
      readonly tierCode: string | null;
      readonly durationLabel: string | null;
      readonly expiresAt: string | null;
      readonly paidExpiresAt?: string | null;
      readonly gracePeriodDays?: number;
      readonly graceExpiresAt?: string | null;
      readonly inGracePeriod?: boolean;
      readonly graceDaysRemaining?: number;
      readonly approvedMaxUsers?: number | null;
    };
    readonly onboardingSubscription?: OnboardingSubscriptionSummary;
  };
  readonly dateRange: ResolvedDateRange;
  readonly appliedFilters: {
    readonly module: ReportingModuleFilter;
  };
  readonly kpis: {
    readonly totalUsers: number;
    readonly activeUsers: number;
    readonly suspendedUsers?: number;
    readonly pendingRegistrationRequests?: number;
    readonly activeRegistrationLinks?: number;
    readonly attendancePresentToday?: number;
    readonly attendanceCurrentlyWorking?: number;
    readonly attendanceExceptionsCount?: number;
    readonly totalValidationTasks: number;
    readonly totalValidationReports: number;
    readonly totalCollectForms: number;
    readonly totalCollectSubmissions: number;
    readonly totalAnalysisReports: number;
    readonly pendingApprovalsCount: number;
    readonly approvedSubmissionsCount: number;
    readonly rejectedSubmissionsCount: number;
    readonly pendingSynchronizationsCount: number;
    readonly failedSynchronizationsCount: number;
  };
  readonly recentActivities: readonly DashboardActivityItem[];
  readonly charts: {
    readonly submissionTrends: DashboardChartCard;
    readonly validationSuccessFailure: DashboardChartCard;
    readonly collectFormUsage: DashboardChartCard;
    readonly userActivity: DashboardChartCard;
    readonly approvalTrends: DashboardChartCard;
    readonly analysisReportGeneration: DashboardChartCard;
  };
  readonly shortcuts: readonly DashboardShortcut[];
}

export interface OrgUserDashboardData {
  readonly role: 'org_user';
  readonly generatedAt: string;
  readonly cached: boolean;
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly code: string;
    readonly orgUid: string | null;
    readonly status: OrganizationStatus;
  };
  readonly dateRange: ResolvedDateRange;
  readonly appliedFilters: {
    readonly module: ReportingModuleFilter;
  };
  readonly kpis: {
    readonly myTotalTasks: number;
    readonly myValidationReports: number;
    readonly myCollectForms: number;
    readonly myCollectSubmissions: number;
    readonly myAnalysisReports: number;
    readonly myPendingApprovals: number;
    readonly myApprovedSubmissions: number;
    readonly myRejectedSubmissions: number;
    readonly myPendingSyncCount: number;
    readonly myFailedSyncCount: number;
  };
  readonly recentActivities: readonly DashboardActivityItem[];
  readonly charts: {
    readonly mySubmissionTrends: DashboardChartCard;
    readonly myValidationStatus: DashboardChartCard;
    readonly myCollectActivity: DashboardChartCard;
    readonly myAnalysisActivity: DashboardChartCard;
  };
  readonly shortcuts: readonly DashboardShortcut[];
}

export type RoleDashboardResponse =
  | SuperAdminDashboardData
  | OrgAdminDashboardData
  | OrgUserDashboardData;

export interface ReportCategoryOption {
  readonly id: ReportCategoryId;
  readonly label: string;
  readonly description: string;
  readonly defaultModule: ReportingModuleFilter;
  readonly adminOnly?: boolean;
}

export interface ReportFilterInput {
  readonly category: ReportCategoryId;
  readonly preset?: DateRangePreset;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly organizationId?: string;
  readonly userId?: string;
  readonly module?: ReportingModuleFilter;
  readonly validationJobId?: string;
  readonly formId?: string;
  readonly approvalStatus?: string;
  readonly search?: string;
  readonly page?: number;
  readonly pageSize?: number;
  readonly asyncBackground?: boolean;
  readonly savedReportId?: number;
}

export interface ReportColumnDef {
  readonly key: string;
  readonly header: string;
  readonly type: 'string' | 'number' | 'boolean' | 'date';
  readonly widthWeight: number;
  readonly excelWidth: number;
  readonly align?: 'left' | 'right' | 'center';
}

export interface ReportSummaryMetric {
  readonly label: string;
  readonly value: string;
}

export interface ReportExecutionResult {
  readonly runId?: string;
  readonly runCode?: string;
  readonly status: ReportRunStatus;
  readonly cached: boolean;
  readonly executionMs: number;
  readonly category: ReportCategoryId;
  readonly categoryLabel: string;
  readonly scopeLabel: string;
  readonly dateRange: ResolvedDateRange;
  readonly appliedFiltersSummary: readonly string[];
  readonly columns: readonly ReportColumnDef[];
  readonly summary: readonly ReportSummaryMetric[];
  readonly chart: AnalysisChartProjection;
  readonly rows: readonly Record<string, unknown>[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalRows: number;
  readonly totalPages: number;
}

export interface ReportRunRecord {
  readonly id: string;
  readonly runCode: string;
  readonly organizationId: string | null;
  readonly savedReportId: string | null;
  readonly requestedByUserId: string;
  readonly requestedByEmail: string | null;
  readonly reportCategory: ReportCategoryId;
  readonly status: ReportRunStatus;
  readonly rowCount: number;
  readonly executionMs: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface SavedReportRecord {
  readonly id: string;
  readonly organizationId: string | null;
  readonly createdByUserId: string;
  readonly createdByEmail: string | null;
  readonly scope: 'platform' | 'organization' | 'private';
  readonly title: string;
  readonly description: string | null;
  readonly reportCategory: ReportCategoryId;
  readonly filters: Omit<ReportFilterInput, 'page' | 'pageSize' | 'asyncBackground' | 'savedReportId'>;
  readonly lastSummary: readonly ReportSummaryMetric[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReportingMetadataResponse {
  readonly role: PlatformRole;
  readonly organizationId: string | null;
  readonly timezone: string;
  readonly categories: readonly ReportCategoryOption[];
  readonly organizations: readonly SuperAdminOrganizationFilterOption[];
  readonly users: readonly {
    readonly id: string;
    readonly email: string;
    readonly displayName: string | null;
    readonly assignedUid: string | null;
  }[];
  readonly validationJobs: readonly {
    readonly id: string;
    readonly jobCode: string;
    readonly fileName: string;
  }[];
  readonly collectForms: readonly {
    readonly id: string;
    readonly formCode: string;
    readonly title: string;
  }[];
  readonly permissions: {
    readonly canViewReports: boolean;
    readonly canCreateReports: boolean;
    readonly canExportReports: boolean;
  };
}

export interface ReportExportResponse {
  readonly exportJob: ExportJobRecord;
}
