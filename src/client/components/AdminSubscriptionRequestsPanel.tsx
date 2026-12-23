import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { formatBillingMoney } from '../../shared/config/currency.ts';
import type { SubscriptionRequestRecord } from '../../shared/types/subscriptionRequest.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { EmptyState, ErrorState, LoadingState } from './StateViews.tsx';

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'COMPLETED':
    case 'APPROVED':
      return 'bg-emerald-100 text-emerald-900 border-emerald-200';
    case 'PAYMENT_VERIFIED':
      return 'bg-blue-100 text-blue-900 border-blue-200';
    case 'UNDER_REVIEW':
    case 'SUBMITTED':
      return 'bg-amber-100 text-amber-900 border-amber-200';
    case 'REJECTED':
      return 'bg-red-100 text-red-900 border-red-200';
    default:
      return 'bg-slate-100 text-slate-800 border-slate-200';
  }
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AdminSubscriptionRequestsPanel({
  onProcessed,
}: {
  onProcessed?: () => void;
}) {
  const { apiClient } = usePlatform();

  const [requests, setRequests] = useState<SubscriptionRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Modal state for verify/reject payment or reject request
  const [modal, setModal] = useState<{
    record: SubscriptionRequestRecord;
    kind: 'verify_payment' | 'reject_payment' | 'reject_request';
  } | null>(null);
  const [modalNotes, setModalNotes] = useState('');

  // Inline receipt preview state
  const [preview, setPreview] = useState<{
    record: SubscriptionRequestRecord;
    url: string;
    mimeType: string;
  } | null>(null);

  const closePreview = useCallback(() => {
    setPreview((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview?.url]);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (typeFilter) params.set('requestType', typeFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiClient.get<{ items: SubscriptionRequestRecord[] }>(
        `/admin/subscription-requests${qs}`,
      );
      setRequests(res.data.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load subscription requests.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, statusFilter, typeFilter, searchQuery]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const handleMarkUnderReview = async (record: SubscriptionRequestRecord) => {
    setBusyId(record.id);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(
        `/admin/subscription-requests/${encodeURIComponent(record.id)}/review`,
        {},
      );
      setNotice(`Marked ${record.requestReference} as UNDER REVIEW.`);
      await loadRequests();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to mark under review.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleModalSubmit = async (autoActivate = false) => {
    if (!modal) return;
    if (modalNotes.trim().length < 3) {
      setError('Enter a clear note or reason (minimum 3 characters).');
      return;
    }
    const { record, kind } = modal;
    setBusyId(record.id);
    setError(null);
    setNotice(null);
    try {
      if (kind === 'verify_payment' || kind === 'reject_payment') {
        await apiClient.post(
          `/admin/subscription-requests/${encodeURIComponent(
            record.id,
          )}/verify-payment`,
          {
            decision: kind === 'verify_payment' ? 'VERIFIED' : 'REJECTED',
            notes: modalNotes.trim(),
          },
        );
        if (kind === 'verify_payment' && autoActivate) {
          const endpoint =
            record.requestType === 'SUBSCRIBE'
              ? `/admin/subscription-requests/${encodeURIComponent(
                  record.id,
                )}/activate`
              : record.requestType === 'CHANGE_PLAN'
                ? `/admin/subscription-requests/${encodeURIComponent(
                    record.id,
                  )}/change-plan`
                : `/admin/subscription-requests/${encodeURIComponent(
                    record.id,
                  )}/renew`;
          await apiClient.post(endpoint, { reason: modalNotes.trim() });
          setNotice(
            `Payment verified and subscription activated for ${record.organizationName} (${record.requestReference}). Team Admin can now add users immediately.`,
          );
        } else {
          setNotice(
            kind === 'verify_payment'
              ? `Payment manually verified for ${record.requestReference}. Note: the subscription is NOT active yet until you click ${
                  record.requestType === 'SUBSCRIBE'
                    ? 'Activate Subscription'
                    : record.requestType === 'CHANGE_PLAN'
                      ? 'Change Plan'
                      : 'Renew Subscription'
                }.`
              : `Payment rejected for ${record.requestReference}.`,
          );
        }
      } else {
        await apiClient.post(
          `/admin/subscription-requests/${encodeURIComponent(record.id)}/reject`,
          { reason: modalNotes.trim() },
        );
        setNotice(`Request ${record.requestReference} rejected.`);
      }
      setModal(null);
      setModalNotes('');
      await loadRequests();
      onProcessed?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
      await loadRequests();
      onProcessed?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleActivate = async (record: SubscriptionRequestRecord) => {
    setBusyId(record.id);
    setError(null);
    setNotice(null);
    try {
      const endpoint =
        record.requestType === 'SUBSCRIBE'
          ? `/admin/subscription-requests/${encodeURIComponent(
              record.id,
            )}/activate`
          : record.requestType === 'CHANGE_PLAN'
            ? `/admin/subscription-requests/${encodeURIComponent(
                record.id,
              )}/change-plan`
            : `/admin/subscription-requests/${encodeURIComponent(record.id)}/renew`;
      await apiClient.post(endpoint, {});
      setNotice(
        record.requestType === 'SUBSCRIBE'
          ? `Subscription activated for ${record.organizationName} (${record.requestReference}).`
          : record.requestType === 'CHANGE_PLAN'
            ? `Plan change completed for ${record.organizationName} (${record.requestReference}).`
            : `Subscription renewed for ${record.organizationName} (${record.requestReference}).`,
      );
      await loadRequests();
      onProcessed?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to process subscription activation.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadPdf = async (record: SubscriptionRequestRecord) => {
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/admin/subscription-requests/${encodeURIComponent(record.id)}/pdf`,
      );
      triggerBlobDownload(blob, fileName || `${record.requestReference}.pdf`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download PDF.');
    }
  };

  const handleDownloadReceipt = async (record: SubscriptionRequestRecord) => {
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/admin/subscription-requests/${encodeURIComponent(record.id)}/receipt`,
      );
      triggerBlobDownload(
        blob,
        record.receiptFileName || fileName || 'payment-receipt',
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download receipt.',
      );
    }
  };

  const handlePreviewReceipt = async (record: SubscriptionRequestRecord) => {
    closePreview();
    setError(null);
    try {
      const { blob } = await apiClient.downloadBlob(
        `/admin/subscription-requests/${encodeURIComponent(
          record.id,
        )}/receipt?inline=1`,
      );
      const url = URL.createObjectURL(blob);
      setPreview({
        record,
        url,
        mimeType: record.receiptMimeType || blob.type || 'application/octet-stream',
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to preview receipt.',
      );
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Subscription Renewal &amp; Plan Change Requests
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Verify bank transfer receipts manually before activating renewal or plan change.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search org, UID, ref..."
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
          />
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
          >
            <option value="">All Types</option>
            <option value="SUBSCRIBE">New Subscription</option>
            <option value="RENEWAL">Renewal</option>
            <option value="CHANGE_PLAN">Change Plan</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
          >
            <option value="">All Statuses</option>
            <option value="SUBMITTED">Submitted</option>
            <option value="UNDER_REVIEW">Under Review</option>
            <option value="PAYMENT_VERIFIED">Payment Verified</option>
            <option value="COMPLETED">Completed</option>
            <option value="REJECTED">Rejected</option>
          </select>
          <button
            type="button"
            onClick={() => void loadRequests()}
            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-xs">
          {notice}
        </div>
      ) : null}

      {modal ? (
        <div
          role="dialog"
          aria-modal="true"
          className="m2-blue-card bg-white border-[1.5px] border-blue-400 rounded-xl p-5 space-y-3"
        >
          <h3 className="text-sm font-bold text-slate-900">
            {modal.kind === 'verify_payment'
              ? `Verify Bank Payment — ${modal.record.requestReference}`
              : modal.kind === 'reject_payment'
                ? `Reject Payment Evidence — ${modal.record.requestReference}`
                : `Reject Request — ${modal.record.requestReference}`}
          </h3>
          <p className="text-xs text-slate-600">
            {modal.record.organizationName} ({modal.record.organizationUid}) ·{' '}
            {formatBillingMoney(
              modal.record.amountPaidCents,
              modal.record.currency,
            )}{' '}
            · Bank Ref:{' '}
            <span className="font-mono font-semibold">
              {modal.record.bankTransactionReference}
            </span>
          </p>
          <textarea
            rows={2}
            maxLength={500}
            value={modalNotes}
            onChange={(e) => setModalNotes(e.target.value)}
            placeholder={
              modal.kind === 'verify_payment'
                ? 'Confirm bank statement match, deposit date, and verifier initials...'
                : 'Enter clear reason for rejection (visible to Team Admin)...'
            }
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg resize-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            {modal.kind === 'verify_payment' ? (
              <button
                type="button"
                disabled={busyId === modal.record.id || modalNotes.trim().length < 3}
                onClick={() => void handleModalSubmit(true)}
                className="min-h-[38px] px-4 py-1.5 text-xs font-bold text-white rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                Verify &amp; Activate Now
              </button>
            ) : null}
            <button
              type="button"
              disabled={busyId === modal.record.id || modalNotes.trim().length < 3}
              onClick={() => void handleModalSubmit(false)}
              className={`min-h-[38px] px-4 py-1.5 text-xs font-bold text-white rounded-lg disabled:opacity-50 cursor-pointer ${
                modal.kind === 'verify_payment'
                  ? 'bg-emerald-700 hover:bg-emerald-800'
                  : 'bg-red-700 hover:bg-red-800'
              }`}
            >
              {modal.kind === 'verify_payment'
                ? 'Verify Payment Only'
                : modal.kind === 'reject_payment'
                  ? 'Confirm Payment Rejected'
                  : 'Confirm Reject Request'}
            </button>
            <button
              type="button"
              onClick={() => {
                setModal(null);
                setModalNotes('');
              }}
              className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {preview ? (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-300 w-full max-w-3xl max-h-[88dvh] flex flex-col overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate">
                  Payment Receipt — {preview.record.requestReference}
                </p>
                <p className="text-xs text-slate-600 truncate">
                  {preview.record.receiptFileName} ·{' '}
                  {preview.record.organizationName}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownloadReceipt(preview.record)}
                  className="min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={closePreview}
                  aria-label="Close preview"
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg hover:bg-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="p-4 flex-1 overflow-auto bg-slate-100 flex items-center justify-center">
              {preview.mimeType.startsWith('image/') ? (
                <img
                  src={preview.url}
                  alt={preview.record.receiptFileName ?? 'Payment receipt'}
                  className="max-w-full max-h-[70dvh] rounded border border-slate-300 bg-white"
                />
              ) : preview.mimeType === 'application/pdf' ? (
                <iframe
                  src={preview.url}
                  title={preview.record.receiptFileName ?? 'Payment receipt PDF'}
                  className="w-full h-[68dvh] rounded border border-slate-300 bg-white"
                />
              ) : (
                <p className="text-xs text-slate-700">
                  Preview not available for this file type. Use Download above.
                </p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {loading ? (
        <LoadingState label="Loading subscription requests..." rows={3} />
      ) : requests.length === 0 ? (
        <EmptyState
          title="No subscription requests found"
          description="Manual renewal and plan-change requests submitted by Team Admins via Chat will appear here."
        />
      ) : (
        <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
              <tr>
                <th className="px-4 py-3">Request / Org</th>
                <th className="px-4 py-3">Current → Requested</th>
                <th className="px-4 py-3">Payment Evidence</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {requests.map((rec) => {
                const isBusy = busyId === rec.id;
                const canReview = rec.status === 'SUBMITTED';
                const canVerifyPayment =
                  (rec.status === 'SUBMITTED' || rec.status === 'UNDER_REVIEW') &&
                  rec.paymentVerificationStatus === 'PENDING';
                const canActivate =
                  rec.status === 'PAYMENT_VERIFIED' &&
                  rec.paymentVerificationStatus === 'VERIFIED';
                const canReject =
                  rec.status === 'SUBMITTED' ||
                  rec.status === 'UNDER_REVIEW' ||
                  rec.status === 'PAYMENT_VERIFIED';

                return (
                  <tr key={rec.id} className="align-top">
                    <td className="px-4 py-3.5 space-y-0.5">
                      <div className="font-mono font-bold text-slate-900">
                        {rec.requestReference}
                      </div>
                      <div className="font-semibold text-slate-800">
                        {rec.organizationName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {rec.organizationUid}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {rec.organizationEmail}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Submitted:{' '}
                        {new Date(
                          rec.submittedAt ?? rec.createdAt,
                        ).toLocaleDateString()}
                      </div>
                      {rec.organizationRegistrationDate ? (
                        <div className="text-[10px] text-slate-500">
                          Reg:{' '}
                          {new Date(
                            rec.organizationRegistrationDate,
                          ).toLocaleDateString()}
                          {rec.organizationSubscriptionDeadline
                            ? ` · Due: ${new Date(
                                rec.organizationSubscriptionDeadline,
                              ).toLocaleDateString()}`
                            : ''}
                        </div>
                      ) : null}
                      {rec.organizationOnboardingStatus &&
                      rec.organizationOnboardingStatus !== 'NOT_APPLICABLE' ? (
                        <div className="inline-flex mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono font-semibold text-slate-700">
                          {rec.organizationOnboardingStatus.replace(/_/g, ' ')}
                        </div>
                      ) : null}
                    </td>

                    <td className="px-4 py-3.5 space-y-0.5">
                      <div className="font-bold text-slate-900">
                        {rec.requestType === 'SUBSCRIBE'
                          ? 'NEW SUBSCRIPTION'
                          : rec.requestType === 'CHANGE_PLAN'
                            ? 'CHANGE PLAN'
                            : 'RENEWAL'}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Current: {rec.currentPlanName ?? 'None'}
                      </div>
                      <div className="text-slate-800 font-medium">
                        Requested: {rec.requestedPlanName} (
                        {rec.requestedMaxUsers} org users)
                      </div>
                    </td>

                    <td className="px-4 py-3.5 space-y-1">
                      <div className="font-mono font-bold text-slate-900">
                        {formatBillingMoney(rec.amountPaidCents, rec.currency)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-600">
                        Bank Ref: {rec.bankTransactionReference}
                      </div>
                      {rec.paymentReference ? (
                        <div className="font-mono text-[11px] text-blue-800">
                          M2 Ref: {rec.paymentReference}
                        </div>
                      ) : null}
                      {rec.paymentAccountSnapshot ? (
                        <div className="text-[10px] text-slate-600 bg-slate-50 border border-slate-200 rounded px-2 py-1 space-y-0.5">
                          <div className="font-semibold text-slate-800">
                            {rec.paymentAccountSnapshot.bankName}
                          </div>
                          <div>
                            {rec.paymentAccountSnapshot.accountName} ·{' '}
                            <span className="font-mono">
                              {rec.paymentAccountSnapshot.accountNumber}
                            </span>
                          </div>
                        </div>
                      ) : null}
                      <div className="text-[11px] text-slate-500">
                        Payment: {rec.paymentVerificationStatus}
                      </div>
                      {rec.duplicateReferenceWarning ? (
                        <div className="flex items-start gap-1.5 text-[10px] font-semibold text-red-900 bg-red-50 border border-red-200 rounded px-2 py-1">
                          <AlertTriangle
                            className="w-3 h-3 shrink-0 mt-0.5 text-red-700"
                            aria-hidden="true"
                          />
                          <span>
                            Duplicate bank reference also on:{' '}
                            <span className="font-mono">
                              {(rec.matchingReferenceRefs ?? []).join(', ')}
                            </span>
                          </span>
                        </div>
                      ) : null}
                      {rec.duplicateReceiptWarning ? (
                        <div className="flex items-start gap-1.5 text-[10px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                          <AlertTriangle
                            className="w-3 h-3 shrink-0 mt-0.5 text-amber-700"
                            aria-hidden="true"
                          />
                          <span>
                            Matching receipt file also on:{' '}
                            <span className="font-mono">
                              {(rec.matchingReceiptRefs ?? []).join(', ')}
                            </span>
                          </span>
                        </div>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {rec.receiptFileId ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handlePreviewReceipt(rec)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                            >
                              <Eye className="w-3 h-3" aria-hidden="true" />
                              Preview
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownloadReceipt(rec)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:underline cursor-pointer"
                            >
                              <FileText className="w-3 h-3" aria-hidden="true" />
                              Receipt
                            </button>
                          </>
                        ) : (
                          <span className="text-[11px] text-red-700">
                            No receipt
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDownloadPdf(rec)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                        >
                          <Download className="w-3 h-3" aria-hidden="true" />
                          PDF
                        </button>
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-bold font-mono ${statusBadgeClass(
                          rec.status,
                        )}`}
                      >
                        {rec.status.replace(/_/g, ' ')}
                      </span>
                      {rec.rejectionReason ? (
                        <p className="text-[11px] text-red-700 mt-1 max-w-[180px]">
                          {rec.rejectionReason}
                        </p>
                      ) : null}
                      {rec.paymentVerificationNotes ? (
                        <p className="text-[11px] text-slate-600 mt-1 max-w-[180px]">
                          {rec.paymentVerificationNotes}
                        </p>
                      ) : null}
                    </td>

                    <td className="px-4 py-3.5 text-right space-y-1.5 whitespace-nowrap">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {canReview ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleMarkUnderReview(rec)}
                            className="px-2.5 py-1 text-[11px] font-semibold rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 cursor-pointer"
                          >
                            Start Review
                          </button>
                        ) : null}
                        {canVerifyPayment ? (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setModal({ record: rec, kind: 'verify_payment' });
                                setModalNotes('');
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded bg-emerald-700 hover:bg-emerald-800 text-white inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                              Verify Payment
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setModal({ record: rec, kind: 'reject_payment' });
                                setModalNotes('');
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded border border-red-300 bg-red-50 text-red-800 hover:bg-red-100 cursor-pointer"
                            >
                              Reject Payment
                            </button>
                          </>
                        ) : null}
                        {canActivate ? (
                          <div className="flex flex-col items-end gap-1">
                            <span className="text-[10px] font-semibold text-amber-800">
                              Verified — activation pending
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleActivate(rec)}
                              className="px-2.5 py-1 text-[11px] font-bold rounded bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                              {rec.requestType === 'SUBSCRIBE'
                                ? 'Activate Subscription'
                                : rec.requestType === 'CHANGE_PLAN'
                                  ? 'Change Plan'
                                  : 'Renew Subscription'}
                            </button>
                          </div>
                        ) : null}
                        {canReject ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setModal({ record: rec, kind: 'reject_request' });
                              setModalNotes('');
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold rounded border border-slate-300 bg-white text-red-700 hover:bg-red-50 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" aria-hidden="true" />
                            Reject
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
