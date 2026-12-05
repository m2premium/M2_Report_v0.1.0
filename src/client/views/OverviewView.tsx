import { useEffect, useState } from 'react';
import { Building2, ShieldCheck, Users } from 'lucide-react';
import type { ModuleDefinition } from '../../shared/registry/moduleRegistry.ts';
import type {
  AdminBillingOverview,
  OrganizationBillingOverview,
  OrganizationDashboardData,
} from '../../shared/types/tenant.ts';
import type { NavViewId } from '../config/navigation.ts';
import { getRoleDisplayLabel } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { ModuleCard } from '../components/ModuleCard.tsx';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';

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
    memberships,
    activeOrganizationId,
    activeMembership,
    effectiveRole,
    modules,
  } = usePlatform();

  const [dashboard, setDashboard] = useState<OrganizationDashboardData | null>(null);
  const [orgBilling, setOrgBilling] = useState<OrganizationBillingOverview | null>(null);
  const [adminBilling, setAdminBilling] = useState<AdminBillingOverview | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  const isAdminRole =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const visibleModules = isAdminRole
    ? modules
    : modules.filter((m) => m.id !== 'm2-core');

  useEffect(() => {
    let active = true;
    async function loadOverviewData() {
      if (effectiveRole === 'super_admin') {
        try {
          const adminRes = await apiClient.get<AdminBillingOverview>(
            '/admin/billing/overview',
          );
          if (active) {
            setAdminBilling(adminRes.data);
          }
        } catch {
          // Non-fatal summary load
        }
      } else {
        setAdminBilling(null);
      }

      if (!activeOrganizationId) {
        setDashboard(null);
        setOrgBilling(null);
        setDashboardError(null);
        return;
      }

      setDashboardLoading(true);
      setDashboardError(null);
      try {
        const res = await apiClient.get<OrganizationDashboardData>('/org/dashboard');
        if (active) {
          setDashboard(res.data);
        }
        if (effectiveRole === 'org_admin' || effectiveRole === 'super_admin') {
          const billingRes = await apiClient
            .get<OrganizationBillingOverview>('/org/billing')
            .catch(() => null);
          if (active && billingRes) {
            setOrgBilling(billingRes.data);
          }
        }
      } catch (err) {
        if (active) {
          setDashboardError(
            err instanceof Error
              ? err.message
              : 'Unable to load organization dashboard.',
          );
        }
      } finally {
        if (active) {
          setDashboardLoading(false);
        }
      }
    }

    void loadOverviewData();
    return () => {
      active = false;
    };
  }, [apiClient, activeOrganizationId, effectiveRole]);

  const primaryActionView: NavViewId =
    effectiveRole === 'super_admin' ? 'organizations' : 'org_profile';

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
            Welcome, {principal?.displayName || principal?.email}
          </h1>
          <p className="mt-2 text-sm sm:text-base text-slate-600 max-w-2xl">
            {effectiveRole === 'super_admin'
              ? 'Manage multi-tenant organizations, verify module boundaries, and review platform audit events.'
              : effectiveRole === 'org_admin'
                ? 'Manage your organization profile, team oversight, and module access within your isolated tenant.'
                : 'Access your organization’s data validation, collection, and reporting modules from one workspace.'}
          </p>
        </div>

        {isAdminRole ? (
          <button
            type="button"
            onClick={() => onNavigate(primaryActionView)}
            className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {effectiveRole === 'super_admin'
              ? 'Manage Organizations'
              : 'Organization Profile'}
          </button>
        ) : null}
      </section>

      {effectiveRole === 'super_admin' && adminBilling ? (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Organizations</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {adminBilling.summary.totalOrganizations}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Plans</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {adminBilling.summary.activePlans}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Pending Payments</p>
            <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {adminBilling.summary.pendingPayments}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-end justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-slate-500">
                Active Subscriptions
              </p>
              <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
                {adminBilling.summary.activeSubscriptions}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('billing')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
            >
              Billing
            </button>
          </div>
        </section>
      ) : null}

      {!activeOrganizationId && memberships.length === 0 ? (
        <EmptyState
          title="No organization workspace active"
          description={
            effectiveRole === 'super_admin'
              ? 'Register or select an organization to inspect its isolated tenant dashboard.'
              : 'Your account is authenticated. Contact your Organization Admin to be assigned to an organization workspace.'
          }
          action={
            effectiveRole === 'super_admin' ? (
              <button
                type="button"
                onClick={() => onNavigate('organizations')}
                className="min-h-[44px] px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                Register Organization
              </button>
            ) : undefined
          }
        />
      ) : dashboardLoading && !dashboard ? (
        <LoadingState label="Loading organization dashboard..." rows={3} />
      ) : dashboardError ? (
        <ErrorState message={dashboardError} />
      ) : dashboard ? (
        <div className="space-y-6">
          {/* Organization Dashboard Foundation Summary */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Organization</span>
                <Building2 className="w-4 h-4 text-slate-400" aria-hidden="true" />
              </div>
              <p className="mt-2 text-base font-semibold text-slate-900 truncate">
                {dashboard.organization.name}
              </p>
              <p className="mt-0.5 text-xs font-mono text-slate-500">
                Code: {dashboard.organization.code}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Organization Status</span>
                <ShieldCheck className="w-4 h-4 text-slate-400" aria-hidden="true" />
              </div>
              <p
                className={`mt-2 text-base font-semibold ${
                  dashboard.organization.status === 'ACTIVE'
                    ? 'text-emerald-700'
                    : dashboard.organization.status === 'PENDING'
                      ? 'text-amber-700'
                      : 'text-red-700'
                }`}
              >
                {dashboard.organization.status}
              </p>
              <p className="mt-0.5 text-xs text-slate-500 capitalize">
                {dashboard.organization.organizationType}
                {dashboard.organization.country
                  ? ` · ${dashboard.organization.country}`
                  : ''}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Total Registered Users</span>
                <Users className="w-4 h-4 text-slate-400" aria-hidden="true" />
              </div>
              <p className="mt-2 text-lg font-semibold text-slate-900 tabular-nums font-mono">
                {dashboard.userCount}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Admin:{' '}
                <span className="text-slate-700 font-medium">
                  {dashboard.primaryAdmin?.displayName ||
                    dashboard.primaryAdmin?.email ||
                    'Unassigned'}
                </span>
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-2">
              <div>
                <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                  <span>Current Plan</span>
                </div>
                <p className="mt-2 text-base font-semibold text-slate-900">
                  {orgBilling?.currentSubscription?.planName ??
                    dashboard.organization.subscriptionTier}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-600">
                  {orgBilling?.currentSubscription
                    ? orgBilling.currentSubscription.status.replace(/_/g, ' ')
                    : dashboard.organization.subscriptionStatus.replace(
                        /_/g,
                        ' ',
                      )}
                </p>
              </div>
              {orgBilling?.currentSubscription?.expiresAt ? (
                <p className="text-xs font-mono tabular-nums text-slate-500">
                  Exp:{' '}
                  {new Date(
                    orgBilling.currentSubscription.expiresAt,
                  ).toLocaleDateString()}
                </p>
              ) : null}
            </div>
          </section>

          {effectiveRole === 'org_admin' ? (
            <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-600 space-y-0.5">
                <p className="font-semibold text-slate-900">
                  Subscription Status:{' '}
                  {orgBilling?.currentSubscription
                    ? orgBilling.currentSubscription.status.replace(/_/g, ' ')
                    : 'UNSUBSCRIBED'}
                </p>
                <p>
                  {orgBilling?.currentSubscription?.expiresAt
                    ? `Expiry Date: ${new Date(orgBilling.currentSubscription.expiresAt).toLocaleDateString()}`
                    : 'Select a subscription plan to activate M2 Validation, Collect, and Analysis.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('subscription')}
                className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0"
              >
                {orgBilling?.currentSubscription ? 'Renew' : 'Select Plan'}
              </button>
            </div>
          ) : null}

          {/* Recent Organization Activity */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Recent Organization Activity
              </h2>
              {isAdminRole ? (
                <button
                  type="button"
                  onClick={() => onNavigate('audit')}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  View full audit log
                </button>
              ) : null}
            </div>

            {dashboard.recentActivity.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">
                No recent organization activity recorded yet.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {dashboard.recentActivity.slice(0, 6).map((item) => (
                  <li
                    key={item.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono font-medium text-slate-900">
                        {item.action}
                      </span>
                      <span className="text-slate-500 truncate">
                        {item.actorEmail ?? item.actorRole ?? 'system'}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-slate-500 shrink-0">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}

      <section className="space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-lg font-semibold text-slate-900">
            Platform Modules
          </h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {visibleModules.length} modules
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {visibleModules.map((mod) => (
            <ModuleCard
              key={mod.id}
              module={mod}
              showTechnicalDetails={isAdminRole}
              onSelect={onSelectModule}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
