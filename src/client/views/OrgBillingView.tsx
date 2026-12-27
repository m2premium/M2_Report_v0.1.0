import { useCallback, useEffect, useState } from 'react';
import type {
  OfficialTierCatalogEntry,
  OfficialTierDurationSlot,
  OrganizationBillingOverview,
  PaymentReceipt,
} from '../../shared/types/tenant.ts';
import {
  DEFAULT_USD_TO_NGN_RATE,
  convertPlanAmountMinor,
  formatBillingMoney,
  getAlternateBillingCurrency,
  type BillingCurrency,
} from '../../shared/config/currency.ts';
import type { ActivePaymentAccountView } from '../../shared/types/subscriptionRequest.ts';
import { AppRefreshButton } from '../components/AppRefreshButton.tsx';
import { PaymentAccountCard } from '../components/PaymentAccountCard.tsx';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import type { NavViewId } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

function formatMoney(priceCents: number, currency: string): string {
  return formatBillingMoney(priceCents, currency);
}

function statusClass(status: string): string {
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

interface OrgTiersPayload {
  tiers: OfficialTierCatalogEntry[];
  supportedCurrencies: BillingCurrency[];
  usdToNgnRate: number;
}

export default function OrgBillingView({
  mode = 'subscription',
  onNavigate,
}: {
  mode?: 'subscription' | 'plans' | 'payments';
  onNavigate?: (view: NavViewId) => void;
}) {
  const { apiClient, activeOrganizationId } = usePlatform();

  const openChatSubscriptionRequest = (
    requestType: 'SUBSCRIBE' | 'RENEWAL' | 'CHANGE_PLAN',
  ) => {
    try {
      window.sessionStorage.setItem('m2_pending_sub_request_type', requestType);
      window.dispatchEvent(
        new CustomEvent('m2-open-subscription-request', {
          detail: { requestType },
        }),
      );
    } catch {
      // ignore storage errors
    }
    onNavigate?.('chat');
  };

  const [overview, setOverview] = useState<OrganizationBillingOverview | null>(
    null,
  );
  const [tiers, setTiers] = useState<OfficialTierCatalogEntry[]>([]);
  const [activePaymentAccount, setActivePaymentAccount] =
    useState<ActivePaymentAccountView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showAuditDetails, setShowAuditDetails] = useState(false);
  const [selectedCurrency, setSelectedCurrency] =
    useState<BillingCurrency>('NGN');

  const loadBilling = useCallback(async () => {
    if (!activeOrganizationId) {
      setOverview(null);
      setTiers([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [billingRes, tiersRes, paymentAcctRes] = await Promise.all([
        apiClient.get<OrganizationBillingOverview>('/org/billing'),
        apiClient.get<OrgTiersPayload>('/org/subscription-tiers'),
        apiClient
          .get<{ account: ActivePaymentAccountView | null }>(
            '/org/payment-account/active',
          )
          .catch(() => null),
      ]);
      setOverview(billingRes.data);
      setTiers(tiersRes.data.tiers);
      setActivePaymentAccount(paymentAcctRes?.data?.account ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load billing workspace.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadBilling();
  }, [loadBilling]);

  const handleSelectSlot = async (
    tier: OfficialTierCatalogEntry,
    slot: OfficialTierDurationSlot,
  ) => {
    setBusyAction(`slot-${tier.tierCode}-${slot.durationMonths}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{
        payment: { paymentReference: string; amountCents: number; currency: string };
        checkoutNotice: string;
      }>('/org/subscriptions/initiate', {
        tierCode: tier.tierCode,
        durationMonths: slot.durationMonths,
        currency: selectedCurrency,
      });
      setNotice(
        `Payment ${res.data.payment.paymentReference} (${formatMoney(
          res.data.payment.amountCents,
          res.data.payment.currency,
        )}) created for ${tier.name} — ${slot.durationLabel}. ${res.data.checkoutNotice}`,
      );
      await loadBilling();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to initiate plan payment.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifySandboxPayment = async (
    paymentId: string,
    outcome: 'succeeded' | 'failed',
  ) => {
    setBusyAction(`verify-${paymentId}`);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/payments/${paymentId}/verify`, {
        simulateOutcome: outcome,
      });
      setNotice(
        outcome === 'succeeded'
          ? 'Payment recorded. Manual Super Admin verification and approval are required before activation.'
          : 'Sandbox payment marked as failed.',
      );
      await loadBilling();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to verify payment.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadReceipt = async (paymentId: string) => {
    try {
      const res = await apiClient.get<PaymentReceipt>(
        `/org/payments/${paymentId}/receipt`,
      );
      const r = res.data;
      const lines = [
        'M2 REPORT — PAYMENT RECEIPT',
        `Receipt Number: ${r.receiptNumber}`,
        `Payment Reference: ${r.paymentReference}`,
        `Organization: ${r.organizationName} (${r.organizationCode})`,
        `Plan: ${r.planName}`,
        `Amount: ${formatMoney(r.amountCents, r.currency)}`,
        `Payment Status: ${r.paymentStatus}`,
        `Verification Status: ${r.verificationStatus}`,
        `Mode: ${r.providerMode === 'sandbox_development' ? 'Development Sandbox' : 'Live'}`,
        `Verified At: ${r.verifiedAt ?? 'Pending'}`,
      ].join('\n');
      const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-${r.paymentReference}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download receipt.',
      );
    }
  };

  if (loading && !overview) {
    return <LoadingState label="Loading subscription and billing..." rows={3} />;
  }

  if (!activeOrganizationId || !overview) {
    return (
      <EmptyState
        title="No organization workspace active"
        description="Select an organization workspace to manage plans, payments, and subscription renewals."
      />
    );
  }

  const currentSub = overview.currentSubscription;
  const currentDisplayStatus =
    currentSub?.displayStatus ?? currentSub?.status ?? null;
  const latestPayment = overview.latestPayment;
  const heading =
    mode === 'plans'
      ? 'Subscription Plans'
      : mode === 'payments'
        ? 'Payments'
        : 'Subscription';

  const rate = overview.usdToNgnRate ?? DEFAULT_USD_TO_NGN_RATE;
  const activeTierOptions = tiers.flatMap((tier) =>
    tier.durations
      .filter((slot) => slot.configured && slot.plan && slot.plan.isActive)
      .map((slot) => ({ tier, slot })),
  );

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            {heading}
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-white/85">
            {overview.organizationName} ({overview.organizationCode})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onNavigate ? (
            <>
              <button
                type="button"
                onClick={() => openChatSubscriptionRequest('SUBSCRIBE')}
                className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/30 whitespace-nowrap cursor-pointer"
              >
                Subscribe
              </button>
              <button
                type="button"
                onClick={() => openChatSubscriptionRequest('CHANGE_PLAN')}
                className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/30 whitespace-nowrap cursor-pointer"
              >
                Request Plan Change
              </button>
              <button
                type="button"
                onClick={() => openChatSubscriptionRequest('RENEWAL')}
                className="m2-tactile-btn min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg whitespace-nowrap cursor-pointer"
              >
                Request Manual Renewal
              </button>
            </>
          ) : null}
        </div>
      </header>

      {overview.providerMode === 'sandbox_development' ? (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-lg text-xs">
          Development Mode: Payments use the sandbox verification provider. No live charges are processed.
        </div>
      ) : null}

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm">
          {notice}
        </div>
      ) : null}

      {mode === 'subscription' ? (
        <>
          {currentSub?.inGracePeriod ? (
            <div
              role="alert"
              className="bg-orange-50 border-[1.5px] border-orange-400 text-orange-950 px-4 py-3.5 rounded-xl text-xs leading-relaxed"
            >
              <p className="font-bold">
                Free 25-Day Grace Period Active — {currentSub.graceDaysRemaining ?? 0} Day
                {currentSub.graceDaysRemaining === 1 ? '' : 's'} Remaining
              </p>
              <p className="mt-1 text-orange-900">
                Your paid subscription expired on{' '}
                <strong>
                  {currentSub.paidExpiresAt ?? currentSub.expiresAt
                    ? new Date(currentSub.paidExpiresAt ?? currentSub.expiresAt!).toLocaleDateString()
                    : '—'}
                </strong>
                . Full Team Admin and Organization User access continues during your free grace period until{' '}
                <strong>
                  {currentSub.graceExpiresAt
                    ? new Date(currentSub.graceExpiresAt).toLocaleDateString()
                    : '—'}
                </strong>
                . Renew before the grace period ends to avoid administrative restrictions.
              </p>
            </div>
          ) : null}

          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Current Plan</p>
              <p className="mt-2 text-lg font-semibold text-slate-900">
                {currentSub ? currentSub.planName : 'No Plan Selected'}
              </p>
              <p className="mt-0.5 text-xs font-mono text-slate-500 tabular-nums">
                {currentSub
                  ? `${overview.activeUserCount} / ${currentSub.approvedMaxUsers ?? currentSub.maxUsers} org users${
                      currentSub.durationLabel
                        ? ` · ${currentSub.durationLabel}`
                        : ''
                    }`
                  : 'Select a plan below'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Team Admin account excluded from limit
              </p>
            </div>

            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">
                Subscription Status
              </p>
              <p
                className={`mt-2 text-lg font-semibold ${
                  currentDisplayStatus
                    ? statusClass(currentDisplayStatus)
                    : 'text-slate-700'
                }`}
              >
                {currentDisplayStatus
                  ? currentDisplayStatus.replace(/_/g, ' ')
                  : 'UNSUBSCRIBED'}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {currentDisplayStatus === 'GRACE_PERIOD'
                  ? `Free grace period active (${currentSub?.graceDaysRemaining ?? 0}d left). Full access retained.`
                  : currentDisplayStatus === 'EXPIRED'
                    ? 'Grace period ended. Organization data & user access preserved.'
                    : currentDisplayStatus === 'EXPIRING_SOON'
                      ? 'Your plan is expiring soon. Renew to avoid interruption.'
                      : currentDisplayStatus === 'PENDING_RENEWAL'
                        ? 'Renewal payment is awaiting completion.'
                        : currentSub?.status === 'PENDING_APPROVAL'
                          ? 'Awaiting manual Super Admin verification & approval'
                          : currentSub?.approvalType === 'MANUAL'
                            ? 'Manually approved by Super Admin'
                            : 'Manual renewal workflow (Super Admin approval)'}
              </p>
            </div>

            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Paid Expiry Date</p>
              <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                {currentSub?.paidExpiresAt ?? currentSub?.expiresAt
                  ? new Date(currentSub.paidExpiresAt ?? currentSub.expiresAt!).toLocaleDateString()
                  : 'Not active'}
              </p>
              {currentSub?.rejectionReason ? (
                <p className="mt-0.5 text-xs text-red-700">
                  Reason: {currentSub.rejectionReason}
                </p>
              ) : null}
            </div>

            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">
                Grace Period Expiry ({currentSub?.gracePeriodDays ?? 25}d)
              </p>
              <p className="mt-2 text-lg font-semibold text-orange-700 font-mono tabular-nums">
                {currentSub?.graceExpiresAt
                  ? new Date(currentSub.graceExpiresAt).toLocaleDateString()
                  : 'Not active'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                No charge · Full admin access retained until grace ends
              </p>
            </div>
          </section>

          {latestPayment && latestPayment.status === 'PENDING' ? (
            <section className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Pending Payment Verification
                  </h2>
                  <p className="text-xs text-slate-600 font-mono">
                    Ref: {latestPayment.paymentReference} ·{' '}
                    {formatMoney(latestPayment.amountCents, latestPayment.currency)}
                  </p>
                </div>

                {overview.providerMode === 'sandbox_development' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void handleVerifySandboxPayment(
                          latestPayment.id,
                          'succeeded',
                        )
                      }
                      className="m2-tactile-btn min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer"
                    >
                      Verify Sandbox Payment
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void handleVerifySandboxPayment(
                          latestPayment.id,
                          'failed',
                        )
                      }
                      className="min-h-[40px] px-4 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg cursor-pointer"
                    >
                      Simulate Failure
                    </button>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {mode === 'subscription' || mode === 'plans' ? (
        <PaymentAccountCard
          account={activePaymentAccount}
          compact
        />
      ) : null}

      {mode === 'subscription' || mode === 'plans' ? (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Official Subscription Plans
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose your preferred payment currency: Nigerian Naira (₦) or US Dollar ($).
              </p>
            </div>
            <div
              className="inline-flex items-center p-1 bg-slate-100 border border-slate-200 rounded-lg self-start sm:self-auto"
              role="group"
              aria-label="Choose payment currency"
            >
              <button
                type="button"
                onClick={() => setSelectedCurrency('NGN')}
                className={`min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  selectedCurrency === 'NGN'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-700 hover:bg-white'
                }`}
              >
                ₦ Naira (NGN)
              </button>
              <button
                type="button"
                onClick={() => setSelectedCurrency('USD')}
                className={`min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  selectedCurrency === 'USD'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-700 hover:bg-white'
                }`}
              >
                $ Dollar (USD)
              </button>
            </div>
          </div>

          {activeTierOptions.length === 0 ? (
            <EmptyState
              title="No active plans published"
              description="Platform administrators have not published active subscription prices yet."
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {tiers.map((tier) => {
                const availableSlots = tier.durations.filter(
                  (slot) => slot.configured && slot.plan && slot.plan.isActive,
                );
                return (
                  <div
                    key={tier.tierCode}
                    className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden flex flex-col"
                  >
                    <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/80">
                      <h3 className="text-base font-bold text-slate-900">
                        {tier.name}
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {tier.tagline}
                      </p>
                    </div>

                    <div className="p-5 space-y-4 flex-1 flex flex-col">
                      {availableSlots.length === 0 ? (
                        <p className="text-xs text-slate-500 py-4">
                          Pricing for this tier is not yet published.
                        </p>
                      ) : (
                        availableSlots.map((slot) => {
                          const plan = slot.plan!;
                          const displayAmountMinor = convertPlanAmountMinor(
                            plan.priceCents,
                            plan.currency,
                            selectedCurrency,
                            rate,
                          );
                          const alternateCurrency =
                            getAlternateBillingCurrency(selectedCurrency);
                          const alternateAmountMinor = convertPlanAmountMinor(
                            plan.priceCents,
                            plan.currency,
                            alternateCurrency,
                            rate,
                          );
                          const isCurrent =
                            currentSub?.tierCode === tier.tierCode &&
                            currentSub?.durationMonths === slot.durationMonths;
                          const actionKey = `slot-${tier.tierCode}-${slot.durationMonths}`;

                          return (
                            <div
                              key={slot.durationMonths}
                              className="p-4 rounded-xl border border-slate-200 bg-slate-50/40 space-y-3"
                            >
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="text-sm font-bold text-slate-900">
                                  {slot.durationLabel}
                                </span>
                                <span className="text-xs text-slate-500">
                                  Up to {plan.maxUsers} users
                                </span>
                              </div>

                              <div>
                                <p className="text-xl font-bold text-slate-900 font-mono tabular-nums">
                                  {formatMoney(displayAmountMinor, selectedCurrency)}
                                </p>
                                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                  ≈{' '}
                                  {formatMoney(
                                    alternateAmountMinor,
                                    alternateCurrency,
                                  )}{' '}
                                  ({alternateCurrency})
                                </p>
                              </div>

                              {plan.description ? (
                                <p className="text-xs text-slate-600">
                                  {plan.description}
                                </p>
                              ) : null}

                              <p className="text-[11px] text-slate-600">
                                Modules:{' '}
                                {[
                                  plan.features.validation ? 'Validation' : null,
                                  plan.features.collect ? 'Collect' : null,
                                  plan.features.analysis ? 'Analysis' : null,
                                ]
                                  .filter(Boolean)
                                  .join(', ') || 'Standard'}
                              </p>

                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => void handleSelectSlot(tier, slot)}
                                className="m2-tactile-btn w-full min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg disabled:opacity-50 cursor-pointer"
                              >
                                {busyAction === actionKey
                                  ? 'Initiating...'
                                  : isCurrent
                                    ? `Renew in ${selectedCurrency}`
                                    : `Select in ${selectedCurrency}`}
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {mode === 'subscription' || mode === 'payments' ? (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Payment History
            </h2>
            {overview.auditHistory.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowAuditDetails((v) => !v)}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                {showAuditDetails ? 'Hide Details' : 'Details'}
              </button>
            ) : null}
          </div>

          {overview.payments.length === 0 ? (
            <EmptyState
              title="No payments recorded"
              description="Payment transactions and downloadable receipts will appear here after you select a plan."
            />
          ) : (
            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3">Plan</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Verification</th>
                    <th className="px-4 py-3 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.payments.map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-4 py-3 font-mono text-xs text-slate-900">
                        {tx.paymentReference}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {tx.planName ?? 'Plan'}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-900">
                        {formatMoney(tx.amountCents, tx.currency)}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-slate-800">
                        {tx.status}
                      </td>
                      <td
                        className={`px-4 py-3 text-xs font-semibold ${
                          tx.verificationStatus === 'VERIFIED'
                            ? 'text-emerald-700'
                            : tx.verificationStatus === 'UNVERIFIED'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {tx.verificationStatus}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-3">
                        {tx.status === 'PENDING' &&
                        overview.providerMode === 'sandbox_development' ? (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void handleVerifySandboxPayment(tx.id, 'succeeded')
                            }
                            className="text-xs font-medium text-blue-700 hover:underline"
                          >
                            Verify
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void handleDownloadReceipt(tx.id)}
                          className="text-xs font-medium text-slate-700 hover:underline"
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

          {showAuditDetails && overview.auditHistory.length > 0 ? (
            <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-700">
                Subscription & Payment Audit Events
              </h3>
              <ul className="divide-y divide-slate-100 text-xs">
                {overview.auditHistory.slice(0, 10).map((evt) => (
                  <li
                    key={evt.id}
                    className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1"
                  >
                    <span className="font-mono text-slate-900">
                      {evt.action}
                      {evt.newStatus ? ` → ${evt.newStatus}` : ''}
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {new Date(evt.createdAt).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <footer className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-3">
        <span>
          Refresh the app to load the latest subscription status and updates.
        </span>
        <AppRefreshButton
          label="Refresh App"
          onBeforeReload={() => {
            void loadBilling();
          }}
        />
      </footer>
    </div>
  );
}
