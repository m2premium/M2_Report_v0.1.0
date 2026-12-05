import { useEffect, useState } from 'react';
import type {
  OrganizationBillingOverview,
  OrganizationDashboardData,
} from '../../shared/types/tenant.ts';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

export default function TeamLimitsView() {
  const { apiClient, activeOrganizationId } = usePlatform();
  const [dashboard, setDashboard] = useState<OrganizationDashboardData | null>(null);
  const [billing, setBilling] = useState<OrganizationBillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!activeOrganizationId) {
        setDashboard(null);
        setBilling(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const [dashRes, billingRes] = await Promise.all([
          apiClient.get<OrganizationDashboardData>('/org/dashboard'),
          apiClient
            .get<OrganizationBillingOverview>('/org/billing')
            .catch(() => null),
        ]);
        if (!active) return;
        setDashboard(dashRes.data);
        setBilling(billingRes ? billingRes.data : null);
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load workspace limits.',
        );
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [apiClient, activeOrganizationId]);

  if (loading) {
    return <LoadingState label="Loading seat limits and subscription status..." rows={2} />;
  }

  if (error) {
    return <ErrorState message={error} />;
  }

  if (!dashboard) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to view seat counts and subscription status."
      />
    );
  }

  const org = dashboard.organization;
  const currentSub = billing?.currentSubscription ?? null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Team & Limits</h1>
        <p className="mt-1 text-sm text-slate-600">
          Subscription plan limits and member allocation for {org.name} ({org.code}).
        </p>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <dl className="grid grid-cols-1 sm:grid-cols-4 gap-6 text-sm">
          <div>
            <dt className="text-slate-500 font-medium">Current Plan</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {currentSub ? currentSub.planName : org.subscriptionTier}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 font-medium">Subscription Status</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {currentSub
                ? currentSub.status.replace(/_/g, ' ')
                : org.subscriptionStatus.replace(/_/g, ' ')}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 font-medium">Active Users / Seat Limit</dt>
            <dd className="mt-1 font-mono tabular-nums font-semibold text-slate-900">
              {dashboard.userCount} / {currentSub?.maxUsers ?? org.seatLimit}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 font-medium">Expiry Date</dt>
            <dd className="mt-1 font-mono text-xs font-medium text-slate-700 tabular-nums">
              {currentSub?.expiresAt
                ? new Date(currentSub.expiresAt).toLocaleDateString()
                : 'Not active'}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
