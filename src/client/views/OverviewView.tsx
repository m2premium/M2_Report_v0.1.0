import {
  Activity,
  ArrowRight,
  BarChart3,
  Bell,
  Check,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  RefreshCw,
  ShieldCheck,
  UserCircle2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  isModuleVisibleForRole,
  type ModuleDefinition,
} from '../../shared/registry/moduleRegistry.ts';
import type { RoleDashboardResponse } from '../../shared/types/reporting.ts';
import type { BackgroundJobQueueSummary } from '../../shared/types/syncJobs.ts';
import type { WorkflowNotificationRecord } from '../../shared/types/tenant.ts';
import { ModuleCard } from '../components/ModuleCard.tsx';
import { ErrorState, LoadingState } from '../components/StateViews.tsx';
import {
  DateRangeFilterBar,
  type DashboardFilterState,
} from '../components/dashboards/DateRangeFilterBar.tsx';
import { OrgAdminDashboard } from '../components/dashboards/OrgAdminDashboard.tsx';
import { OrgUserDashboard } from '../components/dashboards/OrgUserDashboard.tsx';
import { SuperAdminDashboard } from '../components/dashboards/SuperAdminDashboard.tsx';
import {
  canRoleAccessView,
  getRoleDisplayLabel,
  type NavViewId,
} from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import {
  getRecentModuleAccess,
  type RecentModuleEntry,
} from '../lib/recentModules.ts';
import { loadWorkspaceUiPreferences } from './SettingsView.tsx';

export function OverviewView({
  onSelectModule,
  onNavigate,
}: {
  onSelectModule: (mod: ModuleDefinition) => void;
  onNavigate: (view: NavViewId) => void;
}) {
  const {
    apiClient,
    principal,
    activeOrganizationId,
    activeMembership,
    effectiveRole,
    modules,
    isOnline,
    pendingOfflineCount,
    requiresReviewOfflineCount,
  } = usePlatform();

  const [filters, setFilters] = useState<DashboardFilterState>(() => ({
    preset: loadWorkspaceUiPreferences(principal?.userId).defaultDashboardPreset,
    fromDate: '',
    toDate: '',
    organizationId: 'all',
    module: 'all',
  }));
  const [dashboardData, setDashboardData] =
    useState<RoleDashboardResponse | null>(null);
  const [jobSummary, setJobSummary] =
    useState<BackgroundJobQueueSummary | null>(null);
  const [notifications, setNotifications] = useState<
    WorkflowNotificationRecord[]
  >([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [recentModules, setRecentModules] = useState<RecentModuleEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const isSuperAdmin = effectiveRole === 'super_admin';
  const isAdminRole =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const visibleModules = useMemo(
    () =>
      isSuperAdmin
        ? modules
        : effectiveRole === 'org_admin'
          ? modules.filter(
              (m) =>
                m.id !== 'm2-core' && isModuleVisibleForRole(m.id, effectiveRole),
            )
          : modules.filter(
              (m) =>
                m.id !== 'm2-core' &&
                isModuleVisibleForRole(m.id, effectiveRole) &&
                m.authorized !== false,
            ),
    [isSuperAdmin, effectiveRole, modules],
  );

  const authorizedModuleIds = useMemo(
    () => new Set(visibleModules.map((m) => m.id)),
    [visibleModules],
  );

  useEffect(() => {
    const raw = getRecentModuleAccess({
      userId: principal?.userId,
      organizationId: activeOrganizationId,
    });
    const filtered = raw.filter((item) => {
      if (!canRoleAccessView(effectiveRole, item.viewId)) return false;
      if (effectiveRole === 'org_user') {
        if (item.viewId === 'validation' && !authorizedModuleIds.has('m2-validation'))
          return false;
        if (item.viewId === 'collect' && !authorizedModuleIds.has('m2-collect'))
          return false;
        if (item.viewId === 'analysis' && !authorizedModuleIds.has('m2-analysis'))
          return false;
        if (item.viewId === 'reports' && !authorizedModuleIds.has('m2-reporting'))
          return false;
        if (
          item.viewId === 'attendance_gps' &&
          !authorizedModuleIds.has('m2-attendance-gps')
        )
          return false;
      }
      return true;
    });
    setRecentModules(filtered);
  }, [principal?.userId, activeOrganizationId, effectiveRole, authorizedModuleIds]);

  const loadDashboard = useCallback(async () => {
    if (effectiveRole !== 'super_admin' && !activeOrganizationId) {
      setDashboardData(null);
      setJobSummary(null);
      setNotifications([]);
      setUnreadNotificationsCount(0);
      setLoading(false);
      setError(null);
      return;
    }

    if (
      filters.preset === 'custom' &&
      (!filters.fromDate || !filters.toDate)
    ) {
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('preset', filters.preset);
      params.set('module', filters.module);
      if (filters.preset === 'custom') {
        params.set('fromDate', filters.fromDate);
        params.set('toDate', filters.toDate);
      }
      if (effectiveRole === 'super_admin' && filters.organizationId) {
        params.set('organizationId', filters.organizationId);
      }

      const [dashRes, jobsRes, notifRes] = await Promise.all([
        apiClient.get<RoleDashboardResponse>(
          `/reports/dashboard?${params.toString()}`,
        ),
        effectiveRole === 'super_admin'
          ? apiClient
              .get<{ summary?: BackgroundJobQueueSummary }>('/jobs?page=1&limit=1')
              .catch(() => null)
          : Promise.resolve(null),
        activeOrganizationId
          ? apiClient
              .get<{
                items: WorkflowNotificationRecord[];
                unreadCount: number;
              }>('/org/notifications?limit=5')
              .catch(() => null)
          : Promise.resolve(null),
      ]);

      setDashboardData(dashRes.data);
      setJobSummary(jobsRes?.data.summary ?? null);
      setNotifications(notifRes ? notifRes.data.items : []);
      setUnreadNotificationsCount(notifRes ? notifRes.data.unreadCount : 0);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load dashboard analytics.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, effectiveRole, filters, refreshTick]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleMarkNotificationRead = async (id: string) => {
    try {
      await apiClient.post(
        `/org/notifications/${encodeURIComponent(id)}/read`,
        {},
      );
      setNotifications((prev) =>
        prev.map((item) => (item.id === id ? { ...item, isRead: true } : item)),
      );
      setUnreadNotificationsCount((prev) => Math.max(0, prev - 1));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('m2-notifications-updated'));
      }
    } catch {
      // Keep non-blocking
    }
  };

  const displayName =
    principal?.displayName || principal?.loginId || principal?.email || 'User';

  const canVal =
    effectiveRole !== 'org_user' || authorizedModuleIds.has('m2-validation');
  const canCol =
    effectiveRole !== 'org_user' || authorizedModuleIds.has('m2-collect');
  const canAna =
    effectiveRole !== 'org_user' || authorizedModuleIds.has('m2-analysis');
  const canRep =
    effectiveRole !== 'org_user' || authorizedModuleIds.has('m2-reporting');

  const validationMetric = useMemo(() => {
    if (!dashboardData) return '—';
    if (dashboardData.role === 'super_admin') {
      return dashboardData.kpis.totalValidationReports.toLocaleString();
    }
    if (dashboardData.role === 'org_admin') {
      return dashboardData.kpis.totalValidationReports.toLocaleString();
    }
    return dashboardData.kpis.myValidationReports.toLocaleString();
  }, [dashboardData]);

  const collectMetric = useMemo(() => {
    if (!dashboardData) return '—';
    if (dashboardData.role === 'super_admin') {
      return dashboardData.kpis.totalCollectSubmissions.toLocaleString();
    }
    if (dashboardData.role === 'org_admin') {
      return dashboardData.kpis.totalCollectSubmissions.toLocaleString();
    }
    return dashboardData.kpis.myCollectSubmissions.toLocaleString();
  }, [dashboardData]);

  const analysisMetric = useMemo(() => {
    if (!dashboardData) return '—';
    if (dashboardData.role === 'super_admin') {
      return dashboardData.kpis.totalAnalysisReports.toLocaleString();
    }
    if (dashboardData.role === 'org_admin') {
      return dashboardData.kpis.totalAnalysisReports.toLocaleString();
    }
    return dashboardData.kpis.myAnalysisReports.toLocaleString();
  }, [dashboardData]);

  const syncPendingServer = useMemo(() => {
    if (!dashboardData) return 0;
    if (dashboardData.role === 'org_admin') {
      return dashboardData.kpis.pendingSynchronizationsCount;
    }
    if (dashboardData.role === 'org_user') {
      return dashboardData.kpis.myPendingSyncCount;
    }
    return (jobSummary?.queued ?? 0) + (jobSummary?.running ?? 0);
  }, [dashboardData, jobSummary]);

  const syncFailedServer = useMemo(() => {
    if (!dashboardData) return 0;
    if (dashboardData.role === 'org_admin') {
      return dashboardData.kpis.failedSynchronizationsCount;
    }
    if (dashboardData.role === 'org_user') {
      return dashboardData.kpis.myFailedSyncCount;
    }
    return jobSummary?.failed ?? 0;
  }, [dashboardData, jobSummary]);

  const primaryActionView: NavViewId =
    effectiveRole === 'super_admin'
      ? 'organizations'
      : canRep
        ? 'reports'
        : 'personnel';

  return (
    <div className="space-y-6">
      {/* Personalized M2 Blue-to-White Welcome Header */}
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-semibold text-[#0E335E]">
            <span className="font-bold text-[#03152B]">
              {getRoleDisplayLabel(effectiveRole)}
            </span>
            {activeMembership ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {activeMembership.organizationName} (
                  {activeMembership.organizationCode})
                </span>
              </>
            ) : null}
            {principal?.assignedUid ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono font-bold text-[#03152B]">
                  {principal.assignedUid}
                </span>
              </>
            ) : null}
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight break-words">
            Welcome, {displayName}
          </h1>
          <p className="text-sm max-w-2xl">
            {effectiveRole === 'super_admin'
              ? 'Platform-wide operational dashboard, organization oversight, and reporting metrics.'
              : effectiveRole === 'org_admin'
                ? 'Organization-wide team activity, validation health, field collection, and reporting overview.'
                : 'Your unified workspace for validation tasks, field collection, data analysis, and synchronization.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate(primaryActionView)}
            className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
            <span>
              {effectiveRole === 'super_admin'
                ? 'Manage Organizations'
                : canRep
                  ? 'Open Reports'
                  : 'User Profile'}
            </span>
          </button>

          {activeOrganizationId &&
          (effectiveRole !== 'org_user' ||
            authorizedModuleIds.has('m2-attendance-gps')) ? (
            <button
              type="button"
              onClick={() => onNavigate('attendance_gps')}
              className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Clock className="w-4 h-4" aria-hidden="true" />
              <span>Attendance &amp; GPS</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => onNavigate('personnel')}
            className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <UserCircle2 className="w-4 h-4" aria-hidden="true" />
            <span>User Profile</span>
          </button>
        </div>
      </header>

      {/* Operational Module Summary Cards (Validation, Collection, Analysis, Synchronization) */}
      <section
        aria-label="Module operational summaries"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        {/* Data Validation Summary */}
        <article className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Data Validation
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {canVal ? validationMetric : 'Restricted'}
              </p>
              <p className="text-xs text-slate-600">
                {!canVal
                  ? 'Not enabled for your permissions'
                  : dashboardData?.role === 'org_admin'
                    ? `${dashboardData.kpis.totalValidationTasks.toLocaleString()} task(s) in window`
                    : 'Validation reports in window'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
          </div>
          {canVal ? (
            <button
              type="button"
              onClick={() => onNavigate('validation')}
              className="px-3.5 py-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-between w-full cursor-pointer"
            >
              <span>Open M2 Validation</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </article>

        {/* Data Collection Summary */}
        <article className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Data Collection
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {canCol ? collectMetric : 'Restricted'}
              </p>
              <p className="text-xs text-slate-600 tabular-nums">
                {!canCol
                  ? 'Not enabled for your permissions'
                  : dashboardData?.role === 'org_admin'
                    ? `${dashboardData.kpis.totalCollectForms.toLocaleString()} active form(s) · ${dashboardData.kpis.pendingApprovalsCount.toLocaleString()} pending`
                    : dashboardData?.role === 'org_user'
                      ? `${dashboardData.kpis.myCollectForms.toLocaleString()} assigned form(s) · ${dashboardData.kpis.myPendingApprovals.toLocaleString()} pending`
                      : 'Collect submissions in window'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center shrink-0">
              <ClipboardList className="w-5 h-5" aria-hidden="true" />
            </div>
          </div>
          {canCol ? (
            <button
              type="button"
              onClick={() => onNavigate('collect')}
              className="px-3.5 py-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-between w-full cursor-pointer"
            >
              <span>Open M2 Collect</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </article>

        {/* Analysis Summary */}
        <article className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Analysis Summary
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {canAna ? analysisMetric : 'Restricted'}
              </p>
              <p className="text-xs text-slate-600 tabular-nums">
                {!canAna
                  ? 'Not enabled for your permissions'
                  : dashboardData?.role === 'org_admin'
                    ? `${dashboardData.kpis.approvedSubmissionsCount.toLocaleString()} approved submission(s)`
                    : dashboardData?.role === 'org_user'
                      ? `${dashboardData.kpis.myApprovedSubmissions.toLocaleString()} approved submission(s)`
                      : 'Saved analysis reports in window'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
              <BarChart3 className="w-5 h-5" aria-hidden="true" />
            </div>
          </div>
          {canAna ? (
            <button
              type="button"
              onClick={() => onNavigate('analysis')}
              className="px-3.5 py-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-between w-full cursor-pointer"
            >
              <span>Open M2 Analysis</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </article>

        {/* Synchronization Status */}
        <article className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Synchronization Status
              </p>
              <p
                className={`text-2xl font-bold font-mono tabular-nums ${
                  !isOnline || syncFailedServer > 0 || requiresReviewOfflineCount > 0
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                }`}
              >
                {isOnline ? 'Connected' : 'Offline'}
              </p>
              <p className="text-xs text-slate-600 tabular-nums">
                {pendingOfflineCount} local queued · {syncPendingServer} active ·{' '}
                {syncFailedServer + requiresReviewOfflineCount} attention
              </p>
            </div>
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                isOnline
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-amber-50 border-amber-200 text-amber-700'
              }`}
            >
              {isOnline ? (
                <Wifi className="w-5 h-5" aria-hidden="true" />
              ) : (
                <WifiOff className="w-5 h-5" aria-hidden="true" />
              )}
            </div>
          </div>
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={() => onNavigate('sync_jobs')}
              className="px-3.5 py-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-between w-full cursor-pointer"
            >
              <span>Open Synchronization</span>
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </article>
      </section>

      {/* Recently Accessed Modules + Recent Activities & Notifications */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Recently Accessed Modules */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4" aria-hidden="true" />
              <h2 className="text-sm font-bold">
                Recently Accessed Modules
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('modules')}
              className="px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer"
            >
              All
            </button>
          </div>

          {recentModules.length === 0 ? (
            <div className="p-5 space-y-3 text-xs text-slate-600 flex-1">
              <p>
                Modules you open appear here for quick access. Launch an authorized module below to begin:
              </p>
              <div className="space-y-2">
                {visibleModules.slice(0, 4).map((mod) => (
                  <button
                    key={mod.id}
                    type="button"
                    onClick={() => onSelectModule(mod)}
                    className="w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="font-semibold truncate">
                      {mod.displayName}
                    </span>
                    <ArrowRight
                      className="w-3.5 h-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <ul className="p-3 space-y-2 text-xs flex-1">
              {recentModules.map((entry) => (
                <li key={entry.viewId}>
                  <button
                    type="button"
                    onClick={() => onNavigate(entry.viewId)}
                    className="w-full px-4 py-2.5 text-left rounded-lg flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold truncate">
                        {entry.label}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums opacity-85 mt-0.5">
                        {new Date(entry.accessedAt).toLocaleString()}
                      </p>
                    </div>
                    <ArrowRight
                      className="w-3.5 h-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Recent Activities */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4" aria-hidden="true" />
              <h2 className="text-sm font-bold">
                Recent Activities
              </h2>
            </div>
            <button
              type="button"
              onClick={() =>
                onNavigate(isAdminRole ? 'audit' : 'activity')
              }
              className="px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              {isAdminRole ? 'Activity Log' : 'My Activities'}
            </button>
          </div>

          {!dashboardData || dashboardData.recentActivities.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">
              No recent activity recorded in the selected date window.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {dashboardData.recentActivities.slice(0, 6).map((item) => (
                <li key={item.id} className="px-5 py-3 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 capitalize truncate">
                      {item.action.replace(/[._]/g, ' ')}
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                      {new Date(item.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="text-slate-500 truncate">
                    {item.actorLabel} · {item.summary}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Notifications & Important Updates */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4" aria-hidden="true" />
              <h2 className="text-sm font-bold">
                Notifications &amp; Updates
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer tabular-nums"
            >
              View all ({unreadNotificationsCount})
            </button>
          </div>

          <div className="divide-y divide-slate-100 text-xs flex-1">
            {isSuperAdmin &&
            dashboardData?.role === 'super_admin' &&
            (dashboardData.kpis.pendingOrganizationApprovals > 0 ||
              dashboardData.kpis.pendingSubscriptionApprovals > 0) ? (
              <div className="px-5 py-3 bg-amber-50/70 space-y-1">
                <p className="font-semibold text-amber-950">
                  Pending Platform Reviews
                </p>
                <p className="text-amber-900 tabular-nums">
                  {dashboardData.kpis.pendingOrganizationApprovals} organization(s) ·{' '}
                  {dashboardData.kpis.pendingSubscriptionApprovals} subscription(s) awaiting approval.
                </p>
              </div>
            ) : null}

            {!isOnline || pendingOfflineCount > 0 || requiresReviewOfflineCount > 0 ? (
              <div className="px-5 py-3 bg-amber-50/60 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-amber-950">
                    Offline Queue Notice
                  </p>
                  <p className="text-amber-900 tabular-nums truncate">
                    {pendingOfflineCount} queued · {requiresReviewOfflineCount} need review
                  </p>
                </div>
                {isSuperAdmin ? (
                  <button
                    type="button"
                    onClick={() => onNavigate('sync_jobs')}
                    className="px-2.5 py-1 rounded-md text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    Open
                  </button>
                ) : null}
              </div>
            ) : null}

            {notifications.length === 0 ? (
              <p className="p-5 text-slate-500">
                {activeOrganizationId
                  ? 'No organization workflow alerts right now.'
                  : 'Select an organization workspace to view workflow alerts.'}
              </p>
            ) : (
              notifications.slice(0, 5).map((n) => (
                <div key={n.id} className="px-5 py-3 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-slate-900">{n.title}</p>
                    {!n.isRead ? (
                      <button
                        type="button"
                        onClick={() => void handleMarkNotificationRead(n.id)}
                        className="px-2 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
                      >
                        <Check className="w-3 h-3" aria-hidden="true" />
                        Read
                      </button>
                    ) : null}
                  </div>
                  <p className="text-slate-600 line-clamp-2">{n.message}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Date Range & Module Filter Bar + Live Role Analytics */}
      <DateRangeFilterBar
        filters={filters}
        onChange={setFilters}
        onRefresh={() => setRefreshTick((n) => n + 1)}
        loading={loading}
        resolvedRange={dashboardData?.dateRange}
        cached={dashboardData?.cached}
        showOrganizationFilter={isSuperAdmin}
        organizationOptions={
          dashboardData?.role === 'super_admin'
            ? dashboardData.organizationOptions
            : undefined
        }
      />

      {loading && !dashboardData ? (
        <LoadingState label="Loading live dashboard analytics..." rows={4} />
      ) : error ? (
        <ErrorState
          title="Unable to load dashboard"
          message={error}
          onRetry={() => setRefreshTick((n) => n + 1)}
        />
      ) : dashboardData?.role === 'super_admin' ? (
        <SuperAdminDashboard
          data={dashboardData}
          onNavigate={onNavigate}
          showFooterPanels={false}
        />
      ) : dashboardData?.role === 'org_admin' ? (
        <OrgAdminDashboard
          data={dashboardData}
          onNavigate={onNavigate}
          showFooterPanels={false}
        />
      ) : dashboardData?.role === 'org_user' ? (
        <OrgUserDashboard
          data={dashboardData}
          onNavigate={onNavigate}
          showFooterPanels={false}
        />
      ) : null}

      {/* Authorized Platform Modules Launcher */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-lg font-semibold text-slate-900">
            {isSuperAdmin ? 'Platform Modules' : 'Authorized Modules'}
          </h2>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {visibleModules.length} modules
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {visibleModules.map((mod) => (
            <ModuleCard
              key={mod.id}
              module={mod}
              onSelect={onSelectModule}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
