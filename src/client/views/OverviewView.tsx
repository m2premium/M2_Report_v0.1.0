import { useCallback, useEffect, useState } from 'react';
import type { ModuleDefinition } from '../../shared/registry/moduleRegistry.ts';
import type { RoleDashboardResponse } from '../../shared/types/reporting.ts';
import { ModuleCard } from '../components/ModuleCard.tsx';
import { ErrorState, LoadingState } from '../components/StateViews.tsx';
import {
  DateRangeFilterBar,
  type DashboardFilterState,
} from '../components/dashboards/DateRangeFilterBar.tsx';
import { OrgAdminDashboard } from '../components/dashboards/OrgAdminDashboard.tsx';
import { OrgUserDashboard } from '../components/dashboards/OrgUserDashboard.tsx';
import { SuperAdminDashboard } from '../components/dashboards/SuperAdminDashboard.tsx';
import { getRoleDisplayLabel, type NavViewId } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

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
  } = usePlatform();

  const [filters, setFilters] = useState<DashboardFilterState>({
    preset: 'last_30_days',
    fromDate: '',
    toDate: '',
    organizationId: 'all',
    module: 'all',
  });
  const [dashboardData, setDashboardData] =
    useState<RoleDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const isSuperAdmin = effectiveRole === 'super_admin';
  const isAdminRole =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const visibleModules = isSuperAdmin
    ? modules
    : effectiveRole === 'org_admin'
      ? modules.filter((m) => m.id !== 'm2-core')
      : modules.filter((m) => m.id !== 'm2-core' && m.authorized !== false);

  const loadDashboard = useCallback(async () => {
    if (effectiveRole !== 'super_admin' && !activeOrganizationId) {
      setDashboardData(null);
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

      const res = await apiClient.get<RoleDashboardResponse>(
        `/reports/dashboard?${params.toString()}`,
      );
      setDashboardData(res.data);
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

  const primaryActionView: NavViewId =
    effectiveRole === 'super_admin' ? 'organizations' : 'reports';

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-slate-500">
            {getRoleDisplayLabel(effectiveRole)}
            {activeMembership
              ? ` · ${activeMembership.organizationName} (${activeMembership.organizationCode})`
              : ''}
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Welcome, {principal?.displayName || principal?.loginId || principal?.email}
          </h1>
          <p className="mt-2 text-sm sm:text-base text-slate-600 max-w-2xl">
            {effectiveRole === 'super_admin'
              ? 'Platform-wide operational dashboard, organization oversight, and reporting metrics.'
              : effectiveRole === 'org_admin'
                ? 'Organization-wide team activity, submissions, validation health, and reporting analytics.'
                : 'Your assigned tasks, validation batches, field submissions, and personal progress.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdminRole ? (
            <button
              type="button"
              onClick={() => onNavigate(primaryActionView)}
              className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {effectiveRole === 'super_admin'
                ? 'Manage Organizations'
                : 'Unified Reports'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              My Reports
            </button>
          )}
        </div>
      </section>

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
        <SuperAdminDashboard data={dashboardData} onNavigate={onNavigate} />
      ) : dashboardData?.role === 'org_admin' ? (
        <OrgAdminDashboard data={dashboardData} onNavigate={onNavigate} />
      ) : dashboardData?.role === 'org_user' ? (
        <OrgUserDashboard data={dashboardData} onNavigate={onNavigate} />
      ) : null}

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
              showTechnicalDetails={isSuperAdmin}
              onSelect={onSelectModule}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
