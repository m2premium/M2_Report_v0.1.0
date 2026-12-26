import { AlertTriangle, ArrowRight, CreditCard, KeyRound, Lock } from 'lucide-react';
import type { OrgAdminDashboardData } from '../../../shared/types/reporting.ts';
import type { NavViewId } from '../../config/navigation.ts';
import { AnalysisChartCanvas } from '../AnalysisChartCanvas.tsx';
import { OrgSubmissionCenterPanel } from './OrgSubmissionCenterPanel.tsx';

export function OrgAdminDashboard({
  data,
  onNavigate,
  showFooterPanels = true,
}: {
  data: OrgAdminDashboardData;
  onNavigate: (view: NavViewId) => void;
  showFooterPanels?: boolean;
}) {
  const subSummary = data.organization.subscriptionSummary;
  const onboarding = data.organization.onboardingSubscription;
  const isSubRestricted = Boolean(subSummary?.isRestricted);
  const isInGracePeriod = Boolean(subSummary?.inGracePeriod && !isSubRestricted);
  const showOnboardingBanner = Boolean(
    onboarding?.applies &&
      onboarding.status !== 'COMPLETED' &&
      !isSubRestricted &&
      !isInGracePeriod,
  );
  const openSubscribeRequest = () => {
    try {
      window.sessionStorage.setItem('m2_pending_sub_request_type', 'SUBSCRIBE');
      window.dispatchEvent(
        new CustomEvent('m2-open-subscription-request', {
          detail: { requestType: 'SUBSCRIBE' },
        }),
      );
    } catch {
      // ignore storage errors
    }
    onNavigate('chat');
  };
  const formatDate = (iso?: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : 'Not available';
  const expiredDateLabel = formatDate(subSummary?.paidExpiresAt ?? subSummary?.expiresAt);
  const graceExpiryLabel = formatDate(subSummary?.graceExpiresAt);
  const restrictedViews = new Set<NavViewId>([
    'users',
    'invites',
    'permissions',
    'validation',
    'collect',
    'analysis',
    'reports',
    'attendance_gps',
    'org_profile',
  ]);
  const kpiCards = [
    { label: 'Total Staff', value: data.kpis.totalUsers, tone: 'text-slate-900' },
    { label: 'Active Staff', value: data.kpis.activeUsers, tone: 'text-emerald-700' },
    { label: 'Suspended Staff', value: data.kpis.suspendedUsers ?? 0, tone: 'text-amber-700' },
    { label: 'Pending Registrations', value: data.kpis.pendingRegistrationRequests ?? 0, tone: 'text-blue-700' },
    { label: 'Active Reg Links', value: data.kpis.activeRegistrationLinks ?? 0, tone: 'text-blue-800' },
    { label: 'Present Today', value: data.kpis.attendancePresentToday ?? 0, tone: 'text-emerald-700' },
    { label: 'Working Now', value: data.kpis.attendanceCurrentlyWorking ?? 0, tone: 'text-blue-700' },
    { label: 'Attendance Alerts', value: data.kpis.attendanceExceptionsCount ?? 0, tone: 'text-amber-700' },
    { label: 'Validation Tasks', value: data.kpis.totalValidationTasks, tone: 'text-slate-900' },
    { label: 'Collect Forms', value: data.kpis.totalCollectForms, tone: 'text-slate-900' },
    { label: 'Collect Submissions', value: data.kpis.totalCollectSubmissions, tone: 'text-slate-900' },
    { label: 'Analysis Reports', value: data.kpis.totalAnalysisReports, tone: 'text-slate-900' },
    { label: 'Pending Approvals', value: data.kpis.pendingApprovalsCount, tone: 'text-amber-700' },
    { label: 'Approved Submissions', value: data.kpis.approvedSubmissionsCount, tone: 'text-emerald-700' },
    { label: 'Rejected Submissions', value: data.kpis.rejectedSubmissionsCount, tone: 'text-red-700' },
    { label: 'Sync Alerts', value: data.kpis.pendingSynchronizationsCount + data.kpis.failedSynchronizationsCount, tone: 'text-amber-700' },
  ];

  const managementSections: readonly {
    id: string;
    title: string;
    description: string;
    targetView: NavViewId;
    badge?: string;
  }[] = [
    {
      id: 'org-overview',
      title: 'Organization Overview',
      description: 'Live workspace status, operations KPIs, and analytics',
      targetView: 'overview',
    },
    {
      id: 'staff-mgmt',
      title: 'Staff Management',
      description: 'Search staff, view profiles & attendance, manage status',
      targetView: 'users',
      badge: `${data.kpis.activeUsers} active`,
    },
    {
      id: 'staff-reg-links',
      title: 'Staff Registration Links',
      description: 'Create, share, revoke, or regenerate onboarding links',
      targetView: 'users',
      badge: `${data.kpis.activeRegistrationLinks ?? 0} active`,
    },
    {
      id: 'pending-regs',
      title: 'Pending Registrations',
      description: 'Review applicants and issue UID + initial passwords',
      targetView: 'users',
      badge: `${data.kpis.pendingRegistrationRequests ?? 0} pending`,
    },
    {
      id: 'attendance-mgmt',
      title: 'Attendance Management',
      description: 'Daily clock-ins, 8h shifts, Work LGA GPS & overrides',
      targetView: 'attendance_gps',
      badge: `${data.kpis.attendancePresentToday ?? 0} today`,
    },
    {
      id: 'm2-validation',
      title: 'M2 Validation',
      description: 'Organization workbooks, checks, and submission review',
      targetView: 'validation',
    },
    {
      id: 'm2-collect',
      title: 'M2 Collect',
      description: 'Assigned forms, field capture, and sync monitoring',
      targetView: 'collect',
    },
    {
      id: 'm2-analysis',
      title: 'M2 Analysis',
      description: 'Organization datasets, pivot tables, and visual charts',
      targetView: 'analysis',
    },
    {
      id: 'reports-analytics',
      title: 'Reports and Analytics',
      description: 'Cross-module and attendance reports (CSV, XLSX, PDF)',
      targetView: 'reports',
    },
    {
      id: 'org-settings',
      title: 'Organization Settings',
      description: 'Profile contact updates, Work LGA, subscription limits',
      targetView: 'org_profile',
    },
    {
      id: 'notifications',
      title: 'Notifications',
      description: 'Registration requests, email failures, attendance alerts',
      targetView: 'notifications',
    },
    {
      id: 'audit-activity',
      title: 'Audit Activity',
      description: 'Tenant-isolated organization governance & audit trail',
      targetView: 'audit',
    },
  ];

  const chartList = [
    data.charts.submissionTrends,
    data.charts.validationSuccessFailure,
    data.charts.collectFormUsage,
    data.charts.userActivity,
    data.charts.approvalTrends,
    data.charts.analysisReportGeneration,
  ];

  return (
    <div className="space-y-6">
      {/* Organization Identity Strip */}
      <section className="m2-gradient-header border-[1.5px] rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0 flex-1">
          <p className="text-xs font-semibold break-words">
            Organization Workspace
            {data.organization.orgUid ? ` · ${data.organization.orgUid}` : ` · ${data.organization.code}`}
          </p>
          <h2 className="text-lg font-bold break-words">
            {data.organization.name}
          </h2>
          <p className="text-xs break-words">
            <span className="font-bold">
              {data.organization.status}
            </span>
            <span aria-hidden="true"> · </span>
            <span className="capitalize">{data.organization.organizationType}</span>
            <span aria-hidden="true"> · </span>
            <span>
              Plan: {data.organization.subscriptionTier} (
              {data.organization.subscriptionStatus.replace(/_/g, ' ')})
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {!isSubRestricted ? (
            <button
              type="button"
              onClick={() => {
                try {
                  window.sessionStorage.setItem('m2_open_emergency_generator', '1');
                } catch {
                  // ignore storage errors
                }
                onNavigate('users');
              }}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer border border-current/25"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Emergency UID &amp; Password</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onNavigate('users')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
          >
            Staff &amp; Reg Links
          </button>
          <button
            type="button"
            onClick={() => onNavigate('attendance_gps')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
          >
            Attendance &amp; GPS
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
          >
            Reports
          </button>
          <button
            type="button"
            onClick={() => onNavigate('org_profile')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
          >
            Org Settings
          </button>
        </div>
      </section>

      {showOnboardingBanner && onboarding ? (
        <section
          role={
            onboarding.status === 'PENDING_SUBSCRIPTION' ? 'status' : 'alert'
          }
          className={`m2-blue-card border-[1.5px] rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
            onboarding.status === 'SUBSCRIPTION_REQUIRED'
              ? 'bg-red-50 border-red-400'
              : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                ? 'bg-amber-50 border-amber-400'
                : 'bg-blue-50 border-blue-300'
          }`}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                onboarding.status === 'SUBSCRIPTION_REQUIRED'
                  ? 'text-red-700'
                  : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                    ? 'text-amber-700'
                    : 'text-blue-700'
              }`}
              aria-hidden="true"
            />
            <div className="space-y-1 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                    onboarding.status === 'SUBSCRIPTION_REQUIRED'
                      ? 'bg-red-200 text-red-950'
                      : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                        ? 'bg-amber-200 text-amber-950'
                        : 'bg-blue-200 text-blue-950'
                  }`}
                >
                  {onboarding.status === 'SUBSCRIPTION_REQUIRED'
                    ? 'SUBSCRIPTION REQUIRED'
                    : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                      ? 'RESTRICTED NOTIFICATION PERIOD'
                      : 'NEW ORGANIZATION SUBSCRIPTION'}
                </span>
                <span className="font-semibold text-slate-900">
                  {onboarding.status === 'SUBSCRIPTION_REQUIRED'
                    ? '15-day onboarding deadline ended'
                    : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                      ? `${onboarding.daysRemainingInRestricted} day${onboarding.daysRemainingInRestricted === 1 ? '' : 's'} remaining before dashboard lock`
                      : `${onboarding.daysRemainingInInitial} day${onboarding.daysRemainingInInitial === 1 ? '' : 's'} remaining to subscribe`}
                </span>
              </div>
              <p className="text-slate-800 leading-relaxed">
                Registered: <strong>{formatDate(onboarding.organizationCreatedAt)}</strong>{' '}
                · 10-day deadline:{' '}
                <strong>{formatDate(onboarding.subscriptionCompletionDeadline)}</strong>
                {onboarding.finalRestrictionAt
                  ? ` · Final restricted deadline: ${formatDate(onboarding.finalRestrictionAt)}`
                  : ''}
                .{' '}
                {onboarding.hasSubmittedRequest
                  ? 'Your subscription request has been submitted and is awaiting manual Super Admin verification.'
                  : 'Complete payment to the active Super Admin bank account and submit your receipt via Chat. Drafts and rejected requests do not stop the countdown.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap cursor-pointer"
            >
              Plans &amp; Bank Details
            </button>
            <button
              type="button"
              onClick={openSubscribeRequest}
              className="m2-tactile-btn inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-bold text-white bg-blue-800 hover:bg-blue-900 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <CreditCard className="w-4 h-4" aria-hidden="true" />
              <span>Subscribe Now</span>
            </button>
          </div>
        </section>
      ) : null}

      {isInGracePeriod || isSubRestricted ? (
        <section
          role={isSubRestricted ? 'alert' : 'status'}
          className="m2-blue-card bg-orange-50 border-[1.5px] border-orange-400 rounded-xl p-5 space-y-4"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="w-5 h-5 text-orange-700 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-orange-200 text-orange-950 font-mono text-[11px] font-bold">
                    GRACE PERIOD / RENEWAL PENDING
                  </span>
                  <span className="text-xs font-semibold text-orange-950">
                    {isSubRestricted
                      ? 'Free Grace Period Ended — Super Admin Approval Pending'
                      : `${subSummary?.graceDaysRemaining ?? 0} Free Grace Day${
                          subSummary?.graceDaysRemaining === 1 ? '' : 's'
                        } Remaining`}
                  </span>
                </div>
                <p className="text-xs text-orange-950 leading-relaxed">
                  Plan:{' '}
                  <strong>
                    {subSummary?.planName ?? data.organization.subscriptionTier}
                    {subSummary?.durationLabel ? ` (${subSummary.durationLabel})` : ''}
                  </strong>{' '}
                  · Paid Expiry Date: <strong>{expiredDateLabel}</strong> ·{' '}
                  Grace Period Expiry Date: <strong>{graceExpiryLabel}</strong> (
                  {subSummary?.gracePeriodDays ?? 25} calendar days free).
                </p>
                {isSubRestricted ? (
                  <p className="text-xs text-orange-900 leading-relaxed">
                    Your {subSummary?.gracePeriodDays ?? 25}-day free grace period has ended and manual Super Admin renewal approval is still pending. Team Admin administrative controls are temporarily restricted until Super Admin confirms your bank payment. Organization Users continue logging in and working across M2 Validation, M2 Collect, and M2 Analysis without interruption ({data.kpis.pendingApprovalsCount} pending submissions safely preserved in your read-only inbox).
                  </p>
                ) : (
                  <p className="text-xs text-orange-900 leading-relaxed">
                    Both Team Admin and Organization Users retain full authorized access during this free {subSummary?.gracePeriodDays ?? 25}-day grace period. Renewal is manual only — submit your bank transfer request and receipt via Chat so Super Admin can verify and renew your subscription before{' '}
                    <strong>{graceExpiryLabel}</strong>.
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isSubRestricted ? (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate('queue')}
                    className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-orange-950 bg-white border border-orange-400 hover:bg-orange-100 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    Read-Only Inbox ({data.kpis.pendingApprovalsCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('payments')}
                    className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-orange-950 bg-white border border-orange-400 hover:bg-orange-100 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    Payment History
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  try {
                    window.sessionStorage.setItem('m2_pending_sub_request_type', 'CHANGE_PLAN');
                    window.dispatchEvent(
                      new CustomEvent('m2-open-subscription-request', {
                        detail: { requestType: 'CHANGE_PLAN' },
                      }),
                    );
                  } catch {
                    // ignore storage errors
                  }
                  onNavigate('chat');
                }}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-orange-950 bg-white border border-orange-400 hover:bg-orange-100 rounded-lg whitespace-nowrap cursor-pointer"
              >
                Change Plan
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    window.sessionStorage.setItem('m2_pending_sub_request_type', 'RENEWAL');
                    window.dispatchEvent(
                      new CustomEvent('m2-open-subscription-request', {
                        detail: { requestType: 'RENEWAL' },
                      }),
                    );
                  } catch {
                    // ignore storage errors
                  }
                  onNavigate('chat');
                }}
                className="m2-tactile-btn inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-bold text-white bg-orange-700 hover:bg-orange-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <CreditCard className="w-4 h-4" aria-hidden="true" />
                <span>Renew Subscription</span>
              </button>
            </div>
          </div>
          {isSubRestricted ? (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pt-2 border-t border-orange-200 text-[11px] text-orange-950">
              <span>
                <strong>Available now:</strong> Billing &amp; Subscription, Chat Subscription Request, Payment History, Organization Info, Read-Only Submission Inbox, Notifications.
              </span>
              <span>
                <strong>Restored upon Super Admin approval:</strong> User creation &amp; permissions, org settings, submission approvals, edits &amp; server uploads.
              </span>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Organization Management Center (12 Authorized Sections) */}
      <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
          <h2 className="text-sm font-bold">
            Organization Admin Operations Hub
          </h2>
          <span className="text-xs font-medium opacity-90">
            12 Authorized Modules · Organization-Scoped
          </span>
        </div>
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {managementSections.map((sec) => {
            const isSectionLocked = isSubRestricted && restrictedViews.has(sec.targetView);
            return (
              <button
                key={sec.id}
                type="button"
                data-role-plain="true"
                onClick={() => onNavigate(sec.targetView)}
                className={`text-left p-3.5 rounded-xl border transition-colors flex flex-col justify-between gap-2 cursor-pointer ${
                  isSectionLocked
                    ? 'border-amber-200 bg-amber-50/40 hover:bg-amber-50 hover:border-amber-300 opacity-85'
                    : 'border-slate-200 bg-slate-50/70 hover:bg-blue-50/70 hover:border-blue-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
                    {isSectionLocked ? (
                      <Lock className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
                    ) : null}
                    <span>{sec.title}</span>
                  </span>
                  {isSectionLocked ? (
                    <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px] font-semibold shrink-0">
                      Renewal Req.
                    </span>
                  ) : sec.badge ? (
                    <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 font-mono text-[10px] font-semibold shrink-0">
                      {sec.badge}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-end justify-between gap-2">
                  <p className="text-[11px] text-slate-600 leading-snug">
                    {sec.description}
                  </p>
                  <ArrowRight className={`w-3.5 h-3.5 shrink-0 ${isSectionLocked ? 'text-amber-700' : 'text-blue-700'}`} aria-hidden="true" />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Organization KPI Grid */}
      <section aria-label="Organization metrics" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
        {kpiCards.map((item) => (
          <div
            key={item.label}
            className="bg-white border border-slate-200 rounded-xl p-4"
          >
            <p className="text-xs font-medium text-slate-500 truncate">{item.label}</p>
            <p className={`mt-2 text-2xl font-bold font-mono tabular-nums ${item.tone}`}>
              {item.value.toLocaleString()}
            </p>
          </div>
        ))}
      </section>

      {/* Unified Organization Activity & Submission Center */}
      <OrgSubmissionCenterPanel
        recentActivities={data.recentActivities}
        readOnly={isSubRestricted}
      />

      {/* Organization Charts */}
      <section aria-label="Organization analytics charts" className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {chartList.map((chart) => (
          <div
            key={chart.id}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-2"
          >
            <p className="text-xs text-slate-500">{chart.subtitle}</p>
            <AnalysisChartCanvas
              projection={chart.projection}
              showLegend={true}
              showDataLabels={false}
            />
          </div>
        ))}
      </section>

      {/* Shortcuts & Recent Organization Activity */}
      {showFooterPanels ? (
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5">
              <h2 className="text-sm font-bold">
                Quick Actions
              </h2>
            </div>
            <div className="p-5 space-y-2">
              {data.shortcuts.map((shortcut) => (
                <button
                  key={shortcut.id}
                  type="button"
                  data-role-plain="true"
                  onClick={() => onNavigate(shortcut.targetView as NavViewId)}
                  className="w-full text-left p-3 rounded-lg border border-slate-200 hover:bg-blue-50/70 hover:border-blue-300 flex items-center justify-between gap-3 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 truncate">
                      {shortcut.label}
                    </p>
                    <p className="text-xs text-slate-600 truncate mt-0.5">
                      {shortcut.description}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold">
                Recent Organization Activities
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('audit')}
                className="px-2.5 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                View Activity Log
              </button>
            </div>
            {data.recentActivities.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No organization activities recorded in the selected date range.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {data.recentActivities.map((item) => (
                  <li
                    key={item.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium text-slate-900 capitalize truncate">
                        {item.action.replace(/[._]/g, ' ')}
                      </p>
                      <p className="text-slate-500 truncate">
                        {item.actorLabel} · {item.summary}
                      </p>
                    </div>
                    <span className="font-mono tabular-nums text-slate-500 shrink-0">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
