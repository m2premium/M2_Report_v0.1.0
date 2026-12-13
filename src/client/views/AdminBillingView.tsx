import { useCallback, useEffect, useState } from 'react';
import type {
  AdminBillingOverview,
  Module003SubscriptionStatus,
  OrganizationSubscriptionRecord,
  PaymentReceipt,
} from '../../shared/types/tenant.ts';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

function formatMoney(priceCents: number, currency: string): string {
  return `${currency} ${(priceCents / 100).toFixed(2)}`;
}

function statusTextClass(status: Module003SubscriptionStatus): string {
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

export default function AdminBillingView({
  mode = 'billing',
}: {
  mode?: 'billing' | 'payments';
}) {
  const { apiClient } = usePlatform();

  const [overview, setOverview] = useState<AdminBillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [expandedSubId, setExpandedSubId] = useState<string | null>(null);
  const [reasonTarget, setReasonTarget] = useState<{
    sub: OrganizationSubscriptionRecord;
    mode: 'reject' | 'suspend';
  } | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const res = await apiClient.get<AdminBillingOverview>(
        `/admin/billing/overview${qs}`,
      );
      setOverview(res.data);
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
        `Lifecycle sweep finished: ${res.data.autoApprovedCount} auto-approved, ${res.data.expiredCount} expired.`,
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
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            {mode === 'payments' ? 'Payments' : 'Billing'}
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            {mode === 'payments'
              ? 'Verified payment references, gateway status, and downloadable receipts.'
              : 'Review verified payments, approve subscriptions, and monitor renewals.'}
          </p>
        </div>

        <button
          type="button"
          disabled={busyId === 'sweep'}
          onClick={() => void handleRunSweep()}
          className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0"
        >
          {busyId === 'sweep' ? 'Checking...' : 'Run 24h Sweep'}
        </button>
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

      {overview ? (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Organizations</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {overview.summary.totalOrganizations}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Plans</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {overview.summary.activePlans}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Pending Payments</p>
            <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {overview.summary.pendingPayments}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Subscriptions</p>
            <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
              {overview.summary.activeSubscriptions}
            </p>
          </div>
        </section>
      ) : null}

      {reasonTarget ? (
        <div className="bg-white border border-slate-300 rounded-xl p-5 space-y-3">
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
              disabled={busyId !== null || (reasonTarget.mode === 'reject' && reasonText.trim().length < 3)}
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

      {mode === 'billing' ? (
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
              <option value="PENDING_APPROVAL">Pending Approval</option>
              <option value="PENDING_PAYMENT">Pending Payment</option>
              <option value="ACTIVE">Active</option>
              <option value="EXPIRED">Expired</option>
              <option value="SUSPENDED">Suspended</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="PAYMENT_FAILED">Payment Failed</option>
            </select>
          </div>

          {!overview || overview.subscriptions.length === 0 ? (
            <EmptyState
              title="No subscriptions found"
              description="Organization subscription records will appear here once initiated."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Organization</th>
                    <th className="px-4 py-3">Plan</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Expiry / Auto-Approve</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.subscriptions.map((sub) => {
                    const isExpanded = expandedSubId === sub.id;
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
                              <p>Max Users: {sub.maxUsers}</p>
                              <p>
                                Payment Verified:{' '}
                                {sub.paymentVerifiedAt
                                  ? new Date(sub.paymentVerifiedAt).toLocaleString()
                                  : 'Not verified'}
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
                          </div>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span
                            className={`text-xs font-semibold ${statusTextClass(sub.status)}`}
                          >
                            {sub.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {sub.status === 'PENDING_APPROVAL' && sub.autoApproveAt
                            ? `Auto: ${new Date(sub.autoApproveAt).toLocaleString()}`
                            : sub.expiresAt
                              ? `Exp: ${new Date(sub.expiresAt).toLocaleDateString()}`
                              : 'Pending'}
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
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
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
