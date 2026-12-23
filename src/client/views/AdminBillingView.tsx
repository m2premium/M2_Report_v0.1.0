import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  AdminBillingOverview,
  OfficialTierCatalogEntry,
  OrganizationSubscriptionRecord,
  PaymentReceipt,
} from '../../shared/types/tenant.ts';
import type { AdminSubscriptionAnalytics } from '../../shared/types/subscriptionRequest.ts';
import { formatBillingMoney } from '../../shared/config/currency.ts';
import type { OfficialTierCode } from '../../shared/config/subscriptionTiers.ts';
import { AdminPaymentAccountSettings } from '../components/AdminPaymentAccountSettings.tsx';
import { AdminSubscriptionRequestsPanel } from '../components/AdminSubscriptionRequestsPanel.tsx';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface AssignableOrganization {
  id: string;
  name: string;
  code: string;
  orgUid: string | null;
  status: string;
  subscriptionStatus: string;
  subscriptionTier: string;
}

interface TierAdminPayload {
  tiers: OfficialTierCatalogEntry[];
  organizations: AssignableOrganization[];
}

function formatMoney(priceCents: number, currency: string): string {
  return formatBillingMoney(priceCents, currency);
}

function statusTextClass(status: string): string {
  switch (status) {
    case 'ACTIVE':
      return 'text-emerald-700';
    case 'GRACE_PERIOD':
      return 'text-orange-700';
    case 'EXPIRING_SOON':
    case 'PENDING_RENEWAL':
    case 'PENDING_APPROVAL':
    case 'PAYMENT_VERIFIED':
    case 'PENDING_PAYMENT':
      return 'text-amber-700';
    default:
      return 'text-red-700';
  }
}

export default function AdminBillingView({
  mode = 'billing',
}: {
  mode?: 'billing' | 'payments';
}) {
  const { apiClient } = usePlatform();

  const [overview, setOverview] = useState<AdminBillingOverview | null>(null);
  const [analytics, setAnalytics] = useState<AdminSubscriptionAnalytics | null>(
    null,
  );
  const [tiers, setTiers] = useState<OfficialTierCatalogEntry[]>([]);
  const [organizations, setOrganizations] = useState<AssignableOrganization[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [billingTab, setBillingTab] = useState<
    'subscriptions' | 'requests' | 'payment_accounts'
  >(() => {
    try {
      const pending = window.sessionStorage.getItem('m2_pending_admin_billing_tab');
      if (
        pending === 'subscriptions' ||
        pending === 'requests' ||
        pending === 'payment_accounts'
      ) {
        window.sessionStorage.removeItem('m2_pending_admin_billing_tab');
        return pending;
      }
    } catch {
      // ignore storage errors
    }
    return 'subscriptions';
  });
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [expandedSubId, setExpandedSubId] = useState<string | null>(null);
  const [reasonTarget, setReasonTarget] = useState<{
    sub: OrganizationSubscriptionRecord;
    mode: 'reject' | 'suspend';
  } | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Assign subscription workflow state
  const [showAssignPanel, setShowAssignPanel] = useState(false);
  const [assignOrgId, setAssignOrgId] = useState('');
  const [assignTierCode, setAssignTierCode] =
    useState<OfficialTierCode>('m2_starter');
  const [assignDurationMonths, setAssignDurationMonths] = useState<number>(1);
  const [assignStartDate, setAssignStartDate] = useState('');
  const [assignReason, setAssignReason] = useState('');

  // Explicit subscription limit adjustment state
  const [adjustTarget, setAdjustTarget] =
    useState<OrganizationSubscriptionRecord | null>(null);
  const [adjustMaxUsers, setAdjustMaxUsers] = useState('');
  const [adjustGraceDays, setAdjustGraceDays] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const [overviewRes, tiersRes, analyticsRes] = await Promise.all([
        apiClient.get<AdminBillingOverview>(`/admin/billing/overview${qs}`),
        apiClient.get<TierAdminPayload>('/admin/subscription-tiers'),
        apiClient
          .get<{ analytics: AdminSubscriptionAnalytics }>(
            '/admin/subscription-analytics',
          )
          .catch(() => null),
      ]);
      setOverview(overviewRes.data);
      setTiers(tiersRes.data.tiers);
      setOrganizations(tiersRes.data.organizations);
      if (analyticsRes?.data?.analytics) {
        setAnalytics(analyticsRes.data.analytics);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load billing overview.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, statusFilter]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const selectedAssignTier =
    tiers.find((t) => t.tierCode === assignTierCode) ?? tiers[0] ?? null;

  const selectedAssignSlot =
    selectedAssignTier?.durations.find(
      (d) => d.durationMonths === assignDurationMonths,
    ) ??
    selectedAssignTier?.durations[0] ??
    null;

  const handleSelectAssignTier = (tierCode: OfficialTierCode) => {
    setAssignTierCode(tierCode);
    const tier = tiers.find((t) => t.tierCode === tierCode);
    if (tier && tier.durations.length > 0) {
      setAssignDurationMonths(tier.durations[0].durationMonths);
    }
  };

  const handleAssignSubscription = async (e: FormEvent) => {
    e.preventDefault();
    if (!assignOrgId || !selectedAssignTier || !selectedAssignSlot) {
      setError('Select an organization, subscription tier, and permitted duration.');
      return;
    }
    if (!selectedAssignSlot.configured || !selectedAssignSlot.plan?.isActive) {
      setError(
        `${selectedAssignTier.name} — ${selectedAssignSlot.durationLabel} must be configured and active before assignment.`,
      );
      return;
    }

    setBusyId('assign');
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<OrganizationSubscriptionRecord>(
        '/admin/subscriptions/assign',
        {
          organizationId: Number(assignOrgId),
          tierCode: selectedAssignTier.tierCode,
          durationMonths: selectedAssignSlot.durationMonths,
          startsAt: assignStartDate || undefined,
          reason: assignReason.trim() || undefined,
        },
      );
      const expStr = res.data.expiresAt
        ? new Date(res.data.expiresAt).toLocaleDateString()
        : 'scheduled';
      setNotice(
        `Assigned ${selectedAssignTier.name} — ${selectedAssignSlot.durationLabel} to ${res.data.organizationName ?? 'organization'}. Active until ${expStr}.`,
      );
      setShowAssignPanel(false);
      setAssignReason('');
      setAssignStartDate('');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to assign subscription.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (subId: string) => {
    setBusyId(subId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/admin/subscriptions/${subId}/approve`, {});
      setNotice('Subscription approved and activated.');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to approve subscription.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleReactivate = async (subId: string) => {
    setBusyId(subId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.patch(`/admin/subscriptions/${subId}/status`, {
        action: 'reactivate',
      });
      setNotice('Subscription reactivated.');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reactivate subscription.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitReasonAction = async () => {
    if (!reasonTarget) return;
    setBusyId(reasonTarget.sub.id);
    setError(null);
    setNotice(null);
    try {
      if (reasonTarget.mode === 'reject') {
        await apiClient.post(
          `/admin/subscriptions/${reasonTarget.sub.id}/reject`,
          { reason: reasonText },
        );
        setNotice('Subscription rejected and reason recorded.');
      } else {
        await apiClient.patch(
          `/admin/subscriptions/${reasonTarget.sub.id}/status`,
          { action: 'suspend', reason: reasonText || undefined },
        );
        setNotice('Subscription suspended.');
      }
      setReasonTarget(null);
      setReasonText('');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Action could not be completed.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleAdjustLimit = async (e: FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    const parsedMax = Number(adjustMaxUsers);
    if (!Number.isInteger(parsedMax) || parsedMax < 1) {
      setError('Approved Organization User limit must be a positive whole number.');
      return;
    }
    const parsedGrace = adjustGraceDays.trim() ? Number(adjustGraceDays) : undefined;
    if (
      parsedGrace !== undefined &&
      (!Number.isInteger(parsedGrace) || parsedGrace < 0 || parsedGrace > 180)
    ) {
      setError('Grace period days must be a whole number between 0 and 180.');
      return;
    }
    if (adjustReason.trim().length < 3) {
      setError('Enter a brief audit reason (at least 3 characters).');
      return;
    }

    setBusyId(adjustTarget.id);
    setError(null);
    setNotice(null);
    try {
      await apiClient.patch(`/admin/subscriptions/${adjustTarget.id}/limit`, {
        approvedMaxUsers: parsedMax,
        gracePeriodDays: parsedGrace,
        reason: adjustReason.trim(),
      });
      setNotice(
        `Updated approved limit for ${adjustTarget.organizationName ?? 'organization'} to ${parsedMax} org users (Team Admin excluded).`,
      );
      setAdjustTarget(null);
      setAdjustMaxUsers('');
      setAdjustGraceDays('');
      setAdjustReason('');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update subscription limit.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRunSweep = async () => {
    setBusyId('sweep');
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{
        autoApprovedCount: number;
        expiredCount: number;
      }>('/admin/billing/sweep', {});
      setNotice(
        `Lifecycle sweep finished: ${res.data.expiredCount} expired (manual Super Admin approval only).`,
      );
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to run lifecycle sweep.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadReceipt = async (paymentId: string) => {
    try {
      const res = await apiClient.get<PaymentReceipt>(
        `/admin/payments/${paymentId}/receipt`,
      );
      const r = res.data;
      const text = [
        'M2 REPORT — PAYMENT RECEIPT',
        `Receipt: ${r.receiptNumber}`,
        `Reference: ${r.paymentReference}`,
        `Organization: ${r.organizationName} (${r.organizationCode})`,
        `Plan: ${r.planName}`,
        `Amount: ${formatMoney(r.amountCents, r.currency)}`,
        `Payment Status: ${r.paymentStatus}`,
        `Verification: ${r.verificationStatus}`,
        `Mode: ${r.providerMode}`,
        `Verified At: ${r.verifiedAt ?? 'Pending'}`,
      ].join('\n');
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-${r.paymentReference}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download receipt.',
      );
    }
  };

  if (loading && !overview) {
    return <LoadingState label="Loading platform billing..." rows={3} />;
  }

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            {mode === 'payments' ? 'Payments' : 'Billing'}
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-white/85">
            {mode === 'payments'
              ? 'Verified payment references, gateway status, and downloadable receipts.'
              : 'Assign official subscriptions, review verified payments, and monitor renewals.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'billing' ? (
            <button
              type="button"
              onClick={() => setShowAssignPanel((v) => !v)}
              className="m2-tactile-btn min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              {showAssignPanel ? 'Close Assignment' : 'Assign Subscription'}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busyId === 'sweep'}
            onClick={() => void handleRunSweep()}
            className="min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/30 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {busyId === 'sweep' ? 'Checking...' : 'Run Status Sweep'}
          </button>
        </div>
      </header>

      {overview?.providerMode === 'sandbox_development' ? (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-lg text-xs">
          Development Mode: Sandbox payment verification is active. Live payment credentials are not connected.
        </div>
      ) : null}

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm">
          {notice}
        </div>
      ) : null}

      {/* Super Admin Organization Subscription Assignment Workflow */}
      {mode === 'billing' && showAssignPanel ? (
        <form
          onSubmit={(e) => void handleAssignSubscription(e)}
          className="m2-blue-card bg-white border-[1.5px] rounded-2xl p-6 space-y-5"
        >
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Assign Subscription to Organization
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Select an organization, pick one of the three official tiers, and choose one of its two permitted durations.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                1. Organization *
              </label>
              <select
                required
                value={assignOrgId}
                onChange={(e) => setAssignOrgId(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Select organization...</option>
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.orgUid ?? org.code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                2. Subscription Tier *
              </label>
              <select
                value={assignTierCode}
                onChange={(e) =>
                  handleSelectAssignTier(e.target.value as OfficialTierCode)
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {tiers.map((tier) => (
                  <option key={tier.tierCode} value={tier.tierCode}>
                    {tier.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                3. Duration *
              </label>
              <select
                value={selectedAssignSlot?.durationMonths ?? ''}
                onChange={(e) => setAssignDurationMonths(Number(e.target.value))}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {(selectedAssignTier?.durations ?? []).map((slot) => (
                  <option key={slot.durationMonths} value={slot.durationMonths}>
                    {slot.durationLabel}
                    {slot.configured && slot.plan
                      ? slot.plan.isActive
                        ? ` — ${formatMoney(slot.plan.priceCents, slot.plan.currency)}`
                        : ' (Inactive)'
                      : ' (Not Priced Yet)'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Start Date (Optional)
              </label>
              <input
                type="date"
                value={assignStartDate}
                onChange={(e) => setAssignStartDate(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-slate-500">
                4. Configured Price
              </p>
              {selectedAssignSlot?.configured && selectedAssignSlot.plan ? (
                <p className="text-lg font-bold font-mono tabular-nums text-slate-900">
                  {formatMoney(
                    selectedAssignSlot.plan.priceCents,
                    selectedAssignSlot.plan.currency,
                  )}{' '}
                  <span className="text-xs font-sans font-normal text-slate-600">
                    for {selectedAssignSlot.durationLabel} · Up to{' '}
                    {selectedAssignSlot.plan.maxUsers} users
                  </span>
                </p>
              ) : (
                <p className="text-sm font-semibold text-amber-800">
                  Not priced yet. Configure this duration in Plans before assigning.
                </p>
              )}
            </div>

            <input
              type="text"
              maxLength={240}
              placeholder="Audit note (optional)"
              value={assignReason}
              onChange={(e) => setAssignReason(e.target.value)}
              className="w-full sm:w-64 min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            />
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={
                busyId === 'assign' ||
                !assignOrgId ||
                !selectedAssignSlot?.configured ||
                !selectedAssignSlot.plan?.isActive
              }
              className="m2-tactile-btn min-h-[42px] px-5 py-2 text-sm font-semibold rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {busyId === 'assign' ? 'Assigning...' : 'Confirm Assignment'}
            </button>
            <button
              type="button"
              onClick={() => setShowAssignPanel(false)}
              className="min-h-[42px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {overview ? (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Organizations</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {overview.summary.totalOrganizations}
            </p>
          </div>
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Plans</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {overview.summary.activePlans}
            </p>
          </div>
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Pending Payments</p>
            <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {overview.summary.pendingPayments}
            </p>
          </div>
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Subscriptions</p>
            <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
              {overview.summary.activeSubscriptions}
            </p>
          </div>
        </section>
      ) : null}

      {reasonTarget ? (
        <div className="m2-blue-card bg-white border border-slate-300 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            {reasonTarget.mode === 'reject'
              ? `Reject Subscription (${reasonTarget.sub.organizationName})`
              : `Suspend Subscription (${reasonTarget.sub.organizationName})`}
          </h2>
          <input
            type="text"
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            placeholder="Enter reason for audit log"
            className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={
                busyId !== null ||
                (reasonTarget.mode === 'reject' && reasonText.trim().length < 3)
              }
              onClick={() => void handleSubmitReasonAction()}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-50"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => {
                setReasonTarget(null);
                setReasonText('');
              }}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {adjustTarget ? (
        <form
          onSubmit={(e) => void handleAdjustLimit(e)}
          className="m2-blue-card bg-white border-[1.5px] border-blue-400 rounded-xl p-5 space-y-4"
        >
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Adjust Organization Subscription Limit ({adjustTarget.organizationName})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Changes only this organization&apos;s snapshotted limit. Team Admin is excluded from the Organization User count.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Approved Org Users Limit *
              </label>
              <input
                type="number"
                min={1}
                required
                value={adjustMaxUsers}
                onChange={(e) => setAdjustMaxUsers(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Grace Period Days (Optional)
              </label>
              <input
                type="number"
                min={0}
                max={180}
                value={adjustGraceDays}
                onChange={(e) => setAdjustGraceDays(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Audit Reason *
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={240}
                placeholder="Reason for limit adjustment"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={busyId !== null || adjustReason.trim().length < 3}
              className="m2-tactile-btn min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg disabled:opacity-50 cursor-pointer"
            >
              Save Adjusted Limit
            </button>
            <button
              type="button"
              onClick={() => {
                setAdjustTarget(null);
                setAdjustMaxUsers('');
                setAdjustGraceDays('');
                setAdjustReason('');
              }}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {mode === 'billing' && analytics ? (
        <section
          aria-label="Subscription revenue and health summary"
          className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3"
        >
          <div className="bg-white border-[1.5px] border-emerald-200 rounded-xl p-3.5 col-span-1">
            <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-700">
              Verified Revenue (NGN)
            </div>
            <div className="mt-1 text-base font-extrabold font-mono text-slate-900">
              {formatMoney(analytics.revenueByCurrency.NGN, 'NGN')}
            </div>
          </div>

          <div className="bg-white border-[1.5px] border-blue-200 rounded-xl p-3.5 col-span-1">
            <div className="text-[11px] font-bold uppercase tracking-wide text-blue-700">
              Verified Revenue (USD)
            </div>
            <div className="mt-1 text-base font-extrabold font-mono text-slate-900">
              {formatMoney(analytics.revenueByCurrency.USD, 'USD')}
            </div>
          </div>

          <div className="bg-white border-[1.5px] border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
              Active Orgs
            </div>
            <div className="mt-1 text-xl font-extrabold text-emerald-700">
              {analytics.activeOrganizationsCount}
            </div>
          </div>

          <div className="bg-white border-[1.5px] border-orange-200 rounded-xl p-3.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-orange-700">
              Grace Period (25d)
            </div>
            <div className="mt-1 text-xl font-extrabold text-orange-700">
              {analytics.gracePeriodCount}
            </div>
          </div>

          <div className="bg-white border-[1.5px] border-red-200 rounded-xl p-3.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-red-700">
              Expired / Blocked
            </div>
            <div className="mt-1 text-xl font-extrabold text-red-700">
              {analytics.expiredBlockedCount}
            </div>
          </div>

          <div className="bg-white border-[1.5px] border-amber-200 rounded-xl p-3.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-amber-700">
              Onboarding (10+5d)
            </div>
            <div className="mt-1 text-xl font-extrabold text-amber-700">
              {analytics.onboardingPendingCount}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setBillingTab('requests')}
            className="text-left bg-white border-[1.5px] border-blue-200 hover:border-blue-400 rounded-xl p-3.5 cursor-pointer"
          >
            <div className="text-[11px] font-bold uppercase tracking-wide text-blue-700">
              Pending Verification
            </div>
            <div className="mt-1 text-xl font-extrabold text-blue-800">
              {analytics.pendingRequestsCount}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setBillingTab('requests')}
            className={`text-left bg-white border-[1.5px] rounded-xl p-3.5 cursor-pointer ${
              analytics.duplicateFlaggedCount > 0
                ? 'border-red-300 bg-red-50/40 hover:border-red-500'
                : 'border-slate-200 hover:border-slate-400'
            }`}
          >
            <div
              className={`text-[11px] font-bold uppercase tracking-wide ${
                analytics.duplicateFlaggedCount > 0
                  ? 'text-red-700'
                  : 'text-slate-600'
              }`}
            >
              Duplicate Alerts
            </div>
            <div
              className={`mt-1 text-xl font-extrabold ${
                analytics.duplicateFlaggedCount > 0
                  ? 'text-red-700'
                  : 'text-slate-800'
              }`}
            >
              {analytics.duplicateFlaggedCount}
            </div>
          </button>
        </section>
      ) : null}

      {mode === 'billing' ? (
        <div
          role="tablist"
          aria-label="Billing sections"
          className="inline-flex flex-wrap items-center gap-2 p-1.5 bg-white border-[1.5px] border-slate-200 rounded-xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={billingTab === 'subscriptions'}
            onClick={() => setBillingTab('subscriptions')}
            className={`min-h-[38px] px-4 py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
              billingTab === 'subscriptions'
                ? 'bg-[var(--m2-accent-solid)] text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Organization Subscriptions
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={billingTab === 'requests'}
            onClick={() => setBillingTab('requests')}
            className={`min-h-[38px] px-4 py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
              billingTab === 'requests'
                ? 'bg-[var(--m2-accent-solid)] text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Subscription Requests Inbox
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={billingTab === 'payment_accounts'}
            onClick={() => setBillingTab('payment_accounts')}
            className={`min-h-[38px] px-4 py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
              billingTab === 'payment_accounts'
                ? 'bg-[var(--m2-accent-solid)] text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Payment Account Settings
          </button>
        </div>
      ) : null}

      {mode === 'billing' && billingTab === 'payment_accounts' ? (
        <AdminPaymentAccountSettings />
      ) : mode === 'billing' && billingTab === 'requests' ? (
        <AdminSubscriptionRequestsPanel onProcessed={() => void loadOverview()} />
      ) : mode === 'billing' ? (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">
              Organization Subscriptions
            </h2>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="GRACE_PERIOD">Grace Period (25d)</option>
              <option value="EXPIRING_SOON">Expiring Soon</option>
              <option value="PENDING_RENEWAL">Pending Renewal</option>
              <option value="PENDING_APPROVAL">Pending Approval</option>
              <option value="PENDING_PAYMENT">Pending Payment</option>
              <option value="EXPIRED">Expired</option>
              <option value="SUSPENDED">Suspended</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="PAYMENT_FAILED">Payment Failed</option>
            </select>
          </div>

          {!overview || overview.subscriptions.length === 0 ? (
            <EmptyState
              title="No subscriptions found"
              description="Organization subscription records will appear here once assigned or initiated."
            />
          ) : (
            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Organization</th>
                    <th className="px-4 py-3">Plan & Duration</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Paid &amp; Grace Expiry</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.subscriptions.map((sub) => {
                    const isExpanded = expandedSubId === sub.id;
                    const displayStatus = sub.displayStatus ?? sub.status;
                    return (
                      <tr key={sub.id} className="align-top">
                        <td className="px-4 py-3.5">
                          <div className="font-semibold text-slate-900">
                            {sub.organizationName ?? `Org ${sub.organizationId}`}
                          </div>
                          <div className="text-xs font-mono text-slate-500">
                            {sub.organizationCode}
                          </div>
                          {isExpanded ? (
                            <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 space-y-1">
                              <p>
                                Approved User Limit: <strong>{sub.approvedMaxUsers ?? sub.maxUsers}</strong> org users (Team Admin excluded)
                              </p>
                              <p>
                                Start:{' '}
                                {sub.paidStartsAt ?? sub.startsAt
                                  ? new Date(sub.paidStartsAt ?? sub.startsAt!).toLocaleDateString()
                                  : 'Not started'}
                              </p>
                              <p>
                                Grace Period: {sub.gracePeriodDays ?? 25} calendar days
                                {sub.inGracePeriod && typeof sub.graceDaysRemaining === 'number'
                                  ? ` (${sub.graceDaysRemaining} day${sub.graceDaysRemaining === 1 ? '' : 's'} remaining)`
                                  : ''}
                              </p>
                              <p>
                                Payment Verified:{' '}
                                {sub.paymentVerifiedAt
                                  ? new Date(sub.paymentVerifiedAt).toLocaleString()
                                  : 'Admin assigned / pending'}
                              </p>
                              {sub.approvalType ? (
                                <p>
                                  Approval: {sub.approvalType}
                                  {sub.approvedByEmail
                                    ? ` (${sub.approvedByEmail})`
                                    : ''}
                                </p>
                              ) : null}
                              {sub.rejectionReason ? (
                                <p className="text-red-700">
                                  Rejection: {sub.rejectionReason}
                                </p>
                              ) : null}
                              {sub.suspensionReason ? (
                                <p className="text-red-700">
                                  Suspension: {sub.suspensionReason}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-medium text-slate-900">
                            {sub.planName}
                          </div>
                          <div className="text-xs font-mono text-slate-500">
                            {formatMoney(sub.priceCents, sub.currency)}
                            {sub.durationLabel ? ` · ${sub.durationLabel}` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Limit: {sub.approvedMaxUsers ?? sub.maxUsers} org users
                          </div>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span
                            className={`text-xs font-semibold ${statusTextClass(displayStatus)}`}
                          >
                            {displayStatus.replace(/_/g, ' ')}
                          </span>
                          {sub.inGracePeriod && typeof sub.graceDaysRemaining === 'number' ? (
                            <div className="text-[11px] text-orange-700 font-medium">
                              {sub.graceDaysRemaining}d grace left
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3.5 text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap space-y-0.5">
                          {sub.status === 'PENDING_APPROVAL' ? (
                            <div className="text-amber-800 font-sans font-semibold">
                              Manual approval pending
                            </div>
                          ) : sub.paidExpiresAt ?? sub.expiresAt ? (
                            <>
                              <div>
                                Paid Exp: {new Date(sub.paidExpiresAt ?? sub.expiresAt!).toLocaleDateString()}
                              </div>
                              {sub.graceExpiresAt ? (
                                <div className="text-[11px] text-orange-700">
                                  Grace Exp: {new Date(sub.graceExpiresAt).toLocaleDateString()}
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <div>Pending</div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSubId(isExpanded ? null : sub.id)
                            }
                            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                          >
                            {isExpanded ? 'Hide' : 'Details'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAdjustTarget(sub);
                              setAdjustMaxUsers(String(sub.approvedMaxUsers ?? sub.maxUsers));
                              setAdjustGraceDays(String(sub.gracePeriodDays ?? 25));
                              setAdjustReason('');
                            }}
                            className="text-xs font-semibold text-blue-700 hover:underline"
                          >
                            Adjust Limit
                          </button>
                          {sub.status === 'PENDING_APPROVAL' ? (
                            <>
                              <button
                                type="button"
                                disabled={busyId === sub.id}
                                onClick={() => void handleApprove(sub.id)}
                                className="text-xs font-semibold text-emerald-700 hover:underline"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busyId === sub.id}
                                onClick={() => {
                                  setReasonTarget({ sub, mode: 'reject' });
                                  setReasonText('');
                                }}
                                className="text-xs font-semibold text-red-700 hover:underline"
                              >
                                Reject
                              </button>
                            </>
                          ) : null}
                          {sub.status === 'ACTIVE' ? (
                            <button
                              type="button"
                              disabled={busyId === sub.id}
                              onClick={() => {
                                setReasonTarget({ sub, mode: 'suspend' });
                                setReasonText('');
                              }}
                              className="text-xs font-semibold text-red-700 hover:underline"
                            >
                              Suspend
                            </button>
                          ) : null}
                          {sub.status === 'SUSPENDED' ? (
                            <button
                              type="button"
                              disabled={busyId === sub.id}
                              onClick={() => void handleReactivate(sub.id)}
                              className="text-xs font-semibold text-blue-700 hover:underline"
                            >
                              Reactivate
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Payment Transactions
          </h2>

          {!overview || overview.payments.length === 0 ? (
            <EmptyState
              title="No payment transactions yet"
              description="Payment references and verification records will appear here."
            />
          ) : (
            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3">Organization</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Payment Status</th>
                    <th className="px-4 py-3">Verification</th>
                    <th className="px-4 py-3">Mode</th>
                    <th className="px-4 py-3 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.payments.map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-900">
                        {tx.paymentReference}
                      </td>
                      <td className="px-4 py-3.5 text-slate-800">
                        {tx.organizationName ?? `Org ${tx.organizationId}`}
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {formatMoney(tx.amountCents, tx.currency)}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-semibold text-slate-800">
                        {tx.status}
                      </td>
                      <td
                        className={`px-4 py-3.5 text-xs font-semibold ${
                          tx.verificationStatus === 'VERIFIED'
                            ? 'text-emerald-700'
                            : tx.verificationStatus === 'UNVERIFIED'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {tx.verificationStatus}
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600">
                        {tx.providerMode === 'sandbox_development'
                          ? 'Sandbox'
                          : 'Live'}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDownloadReceipt(tx.id)}
                          className="text-xs font-medium text-blue-700 hover:underline"
                        >
                          Receipt
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
