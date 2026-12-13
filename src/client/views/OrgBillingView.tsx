import { useCallback, useEffect, useState } from 'react';
import type {
  Module003SubscriptionStatus,
  OrganizationBillingOverview,
  PaymentReceipt,
  SubscriptionPlanRecord,
} from '../../shared/types/tenant.ts';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

function formatMoney(priceCents: number, currency: string): string {
  return `${currency} ${(priceCents / 100).toFixed(2)}`;
}

function statusClass(status: Module003SubscriptionStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'text-emerald-700';
    case 'PENDING_APPROVAL':
    case 'PAYMENT_VERIFIED':
    case 'PENDING_PAYMENT':
      return 'text-amber-700';
    default:
      return 'text-red-700';
  }
}

export default function OrgBillingView({
  mode = 'subscription',
}: {
  mode?: 'subscription' | 'plans' | 'payments';
}) {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [overview, setOverview] = useState<OrganizationBillingOverview | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showAuditDetails, setShowAuditDetails] = useState(false);

  const loadBilling = useCallback(async () => {
    if (!activeOrganizationId) {
      setOverview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<OrganizationBillingOverview>('/org/billing');
      setOverview(res.data);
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

  const handleSelectPlan = async (plan: SubscriptionPlanRecord) => {
    setBusyAction(`plan-${plan.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{
        payment: { paymentReference: string };
        checkoutNotice: string;
      }>('/org/subscriptions/initiate', {
        planId: Number(plan.id),
      });
      setNotice(
        `Payment ${res.data.payment.paymentReference} created for ${plan.name}. ${res.data.checkoutNotice}`,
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
          ? 'Payment verified via server provider check. Subscription entered Super Admin approval (auto-approves after 24h).'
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
  const latestPayment = overview.latestPayment;
  const heading =
    mode === 'plans'
      ? 'Plans'
      : mode === 'payments'
        ? 'Payments'
        : 'Subscription';

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">{heading}</h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            {overview.organizationName} ({overview.organizationCode})
          </p>
        </div>

        {currentSub && overview.plans.length > 0 ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              const matchingPlan =
                overview.plans.find((p) => p.id === currentSub.planId) ??
                overview.plans[0];
              if (matchingPlan) {
                void handleSelectPlan(matchingPlan);
              }
            }}
            className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0"
          >
            Renew
          </button>
        ) : null}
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
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Current Plan</p>
              <p className="mt-2 text-lg font-semibold text-slate-900">
                {currentSub ? currentSub.planName : 'No Plan Selected'}
              </p>
              <p className="mt-0.5 text-xs font-mono text-slate-500 tabular-nums">
                {currentSub
                  ? `${overview.activeUserCount} / ${currentSub.maxUsers} users`
                  : 'Select a plan below'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">
                Subscription Status
              </p>
              <p
                className={`mt-2 text-lg font-semibold ${
                  currentSub ? statusClass(currentSub.status) : 'text-slate-700'
                }`}
              >
                {currentSub
                  ? currentSub.status.replace(/_/g, ' ')
                  : 'UNSUBSCRIBED'}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {currentSub?.status === 'EXPIRED'
                  ? 'Organization data is preserved. Renew to restore paid modules.'
                  : currentSub?.status === 'PENDING_APPROVAL' &&
                      currentSub.autoApproveAt
                    ? `Auto-approves ${new Date(currentSub.autoApproveAt).toLocaleString()}`
                    : currentSub?.approvalType === 'AUTO_24H'
                      ? 'Auto-approved after 24h'
                      : currentSub?.approvalType === 'MANUAL'
                        ? 'Approved by Super Admin'
                        : 'Server-verified status'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Expiry Date</p>
              <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                {currentSub?.expiresAt
                  ? new Date(currentSub.expiresAt).toLocaleDateString()
                  : 'Not active'}
              </p>
              {currentSub?.rejectionReason ? (
                <p className="mt-0.5 text-xs text-red-700">
                  Reason: {currentSub.rejectionReason}
                </p>
              ) : null}
            </div>
          </section>

          {latestPayment && latestPayment.status === 'PENDING' ? (
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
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
                      className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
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
                      className="min-h-[40px] px-4 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg"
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
        <section className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Available Plans
          </h2>
          {overview.plans.length === 0 ? (
            <EmptyState
              title="No active plans published"
              description="Platform administrators have not published active subscription plans yet."
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {overview.plans.map((plan) => (
                <div
                  key={plan.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="text-base font-semibold text-slate-900">
                        {plan.name}
                      </h3>
                      <span className="text-xs font-mono text-slate-500">
                        {plan.durationType}
                      </span>
                    </div>
                    <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                      {formatMoney(plan.priceCents, plan.currency)}
                    </p>
                    <p className="text-xs text-slate-600">
                      Up to {plan.maxUsers} users · {plan.durationDays} days
                    </p>
                    {plan.description ? (
                      <p className="text-xs text-slate-500">{plan.description}</p>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleSelectPlan(plan)}
                    className="w-full min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
                  >
                    {busyAction === `plan-${plan.id}`
                      ? 'Initiating...'
                      : currentSub?.planId === plan.id
                        ? 'Renew Plan'
                        : 'Select Plan'}
                  </button>
                </div>
              ))}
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
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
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
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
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
    </div>
  );
}
