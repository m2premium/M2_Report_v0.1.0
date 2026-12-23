import {
  CheckCircle2,
  Copy,
  Eye,
  Link2,
  Mail,
  RefreshCw,
  Search,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ApproveUserRegistrationResult,
  UserRegistrationRequestRecord,
  UserRegistrationRequestStatus,
  UserRegistrationSummaryCounts,
} from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

type StatusFilter = '' | UserRegistrationRequestStatus;

export function PendingRegistrationsSection({
  onMemberApproved,
  onBanner,
}: {
  onMemberApproved: () => void;
  onBanner: (message: string) => void;
}) {
  const { apiClient, effectiveRole, activeOrganizationId, memberships } =
    usePlatform();

  const isSuperAdmin = effectiveRole === 'super_admin';
  const activeMembership =
    memberships.find((m) => m.organizationId === activeOrganizationId) ?? null;
  const registrationCode = activeMembership?.organizationUid ?? null;
  const registrationUrl = registrationCode
    ? `${window.location.origin}/register?org=${encodeURIComponent(registrationCode)}`
    : null;

  const [items, setItems] = useState<readonly UserRegistrationRequestRecord[]>([]);
  const [summary, setSummary] = useState<UserRegistrationSummaryCounts>({
    pending: 0,
    approved: 0,
    rejected: 0,
    total: 0,
  });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('PENDING');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [viewedRequest, setViewedRequest] =
    useState<UserRegistrationRequestRecord | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');

  const [approvedResult, setApprovedResult] =
    useState<ApproveUserRegistrationResult | null>(null);

  const canManageActiveOrg = Boolean(activeOrganizationId);

  const loadRegistrations = useCallback(async () => {
    if (!activeOrganizationId && !isSuperAdmin) {
      setItems([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '10');
      if (statusFilter) params.set('status', statusFilter);
      if (search.trim()) params.set('q', search.trim());

      const endpoint = activeOrganizationId
        ? `/org/registrations?${params.toString()}`
        : `/admin/registrations?${params.toString()}`;

      const res = await apiClient.get<
        PaginatedResult<UserRegistrationRequestRecord> & {
          summary: UserRegistrationSummaryCounts;
        }
      >(endpoint);

      setItems(res.data.items);
      setSummary(res.data.summary);
      setTotalPages(res.data.totalPages);
      setTotal(res.data.total);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load registration requests.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, isSuperAdmin, page, statusFilter, search]);

  useEffect(() => {
    void loadRegistrations();
  }, [loadRegistrations]);

  const handleCopy = (value: string, label: string) => {
    void navigator.clipboard?.writeText(value).catch(() => undefined);
    onBanner(`${label} copied to clipboard.`);
  };

  const handleView = async (reqItem: UserRegistrationRequestRecord) => {
    if (!activeOrganizationId) {
      setViewedRequest(reqItem);
      return;
    }
    setError(null);
    try {
      const res = await apiClient.get<{ request: UserRegistrationRequestRecord }>(
        `/org/registrations/${encodeURIComponent(reqItem.id)}`,
      );
      setViewedRequest(res.data.request);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load registration request details.',
      );
    }
  };

  const handleAccept = async (reqItem: UserRegistrationRequestRecord) => {
    setBusyId(reqItem.id);
    setError(null);
    try {
      const res = await apiClient.post<ApproveUserRegistrationResult>(
        `/org/registrations/${encodeURIComponent(reqItem.id)}/approve`,
        {},
      );
      setApprovedResult(res.data);
      setViewedRequest(null);
      onBanner(
        `Approved ${res.data.request.fullName} (${res.data.credentials.assignedUid}).`,
      );
      await loadRegistrations();
      onMemberApproved();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to approve registration request.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectConfirm = async (reqId: string) => {
    setBusyId(reqId);
    setError(null);
    try {
      const res = await apiClient.post<{ request: UserRegistrationRequestRecord }>(
        `/org/registrations/${encodeURIComponent(reqId)}/reject`,
        { reason: rejectionReason.trim() || null },
      );
      setRejectingId(null);
      setRejectionReason('');
      setViewedRequest(null);
      onBanner(
        `Rejected registration request ${res.data.request.requestReference}.`,
      );
      await loadRegistrations();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reject registration request.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRetryEmail = async (reqItem: UserRegistrationRequestRecord) => {
    setBusyId(reqItem.id);
    setError(null);
    try {
      const res = await apiClient.post<{
        request: UserRegistrationRequestRecord;
        notification: ApproveUserRegistrationResult['notification'];
      }>(`/org/registrations/${encodeURIComponent(reqItem.id)}/retry-email`, {});
      if (res.data.notification.status === 'SENT') {
        onBanner(`Credentials notice email sent to ${reqItem.email}.`);
      } else {
        setError(
          res.data.notification.errorMessage ??
            'Email delivery could not be completed. Verify email provider configuration.',
        );
      }
      await loadRegistrations();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to retry email delivery.',
      );
    } finally {
      setBusyId(null);
    }
  };

  if (!activeOrganizationId && !isSuperAdmin) {
    return null;
  }

  return (
    <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
      <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <UserPlus className="w-5 h-5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold">
              {canManageActiveOrg
                ? 'Pending Registrations & Self-Service Onboarding'
                : 'Platform Registration Requests Oversight'}
            </h2>
            <p className="text-xs opacity-90">
              Review applicant requests, approve accounts with auto-generated User UIDs, or reject invalid requests
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs font-semibold">
          <span className="px-2.5 py-1 rounded-md bg-white/15 border border-white/25">
            Pending: {summary.pending}
          </span>
          <span className="px-2.5 py-1 rounded-md bg-white/15 border border-white/25">
            Approved: {summary.approved}
          </span>
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {registrationUrl ? (
          <div className="bg-[var(--m2-bg-subtle)] border border-[var(--m2-border-subtle)] rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-semibold text-[var(--m2-text-primary)] flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Organization User Registration Link</span>
              </p>
              <p className="font-mono text-xs text-[var(--m2-text-muted)] truncate select-all">
                {registrationUrl}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopy(registrationUrl, 'Registration link')}
              className="m2-tactile-btn min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Copy Registration Link</span>
            </button>
          </div>
        ) : null}

        {approvedResult ? (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs text-emerald-950">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                <CheckCircle2
                  className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-bold text-sm">
                    Account Provisioned for {approvedResult.request.fullName}
                  </p>
                  <p className="text-emerald-900">
                    Copy the credentials below now — the initial password is shown once and is never stored in plaintext.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setApprovedResult(null)}
                className="px-2 py-1 rounded bg-white border border-emerald-300 font-medium cursor-pointer"
              >
                Dismiss
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="bg-white border border-emerald-200 rounded-lg p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-500">Permanent User UID</p>
                  <p className="font-mono font-bold text-sm text-slate-900 select-all">
                    {approvedResult.credentials.assignedUid}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      approvedResult.credentials.assignedUid,
                      'User UID',
                    )
                  }
                  className="px-2.5 py-1.5 rounded-md bg-emerald-50 border border-emerald-200 font-semibold text-emerald-900 hover:bg-emerald-100 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy UID</span>
                </button>
              </div>

              <div className="bg-white border border-emerald-200 rounded-lg p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-500">Initial Password</p>
                  <p className="font-mono font-bold text-sm text-slate-900 select-all">
                    {approvedResult.credentials.initialPassword}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      approvedResult.credentials.initialPassword,
                      'Initial password',
                    )
                  }
                  className="px-2.5 py-1.5 rounded-md bg-emerald-50 border border-emerald-200 font-semibold text-emerald-900 hover:bg-emerald-100 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy Password</span>
                </button>
              </div>
            </div>

            {approvedResult.notification.status === 'SENT' ? (
              <p className="text-emerald-900 font-medium">
                Welcome credentials email delivered to{' '}
                {approvedResult.request.email}.
              </p>
            ) : (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 text-amber-950 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Email status: <strong>{approvedResult.notification.status}</strong>
                  {approvedResult.notification.errorMessage
                    ? ` — ${approvedResult.notification.errorMessage}`
                    : ' — Share credentials securely above.'}
                </span>
                {canManageActiveOrg ? (
                  <button
                    type="button"
                    disabled={busyId === approvedResult.request.id}
                    onClick={() => void handleRetryEmail(approvedResult.request)}
                    className="px-2.5 py-1 rounded bg-white border border-amber-300 font-semibold hover:bg-amber-100 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>Retry Email</span>
                  </button>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-900"
          >
            {error}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['PENDING', `Pending (${summary.pending})`],
                ['APPROVED', `Approved (${summary.approved})`],
                ['REJECTED', `Rejected (${summary.rejected})`],
                ['', `All (${summary.total})`],
              ] as const
            ).map(([val, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => {
                  setStatusFilter(val);
                  setPage(1);
                }}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                  statusFilter === val
                    ? 'bg-[#0F58A8] text-white border-[#0A3E78]'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px] flex-1 max-w-xs">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name, email, phone, ref..."
              className="w-full min-h-[36px] pl-9 pr-3 py-1 text-xs border border-slate-300 rounded-lg bg-white"
            />
          </div>
        </div>

        {viewedRequest ? (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-slate-900">
                Registration Request Details — {viewedRequest.requestReference}
              </h3>
              <button
                type="button"
                onClick={() => setViewedRequest(null)}
                aria-label="Close details"
                className="p-1 rounded hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <p className="text-slate-500">Applicant Name</p>
                <p className="font-semibold text-slate-900">
                  {viewedRequest.fullName}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Email</p>
                <p className="font-medium text-slate-900">
                  {viewedRequest.email}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Phone Number</p>
                <p className="font-medium text-slate-900">
                  {viewedRequest.phoneNumber}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Organization</p>
                <p className="font-medium text-slate-900">
                  {viewedRequest.organizationName}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Submission Date</p>
                <p className="font-medium text-slate-900">
                  {new Date(viewedRequest.submittedAt).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Status</p>
                <p className="font-semibold text-slate-900">
                  {viewedRequest.status}
                  {viewedRequest.assignedUid
                    ? ` · UID: ${viewedRequest.assignedUid}`
                    : ''}
                </p>
              </div>
              {viewedRequest.rejectionReason ? (
                <div className="sm:col-span-2 lg:col-span-3">
                  <p className="text-slate-500">Rejection Reason</p>
                  <p className="text-red-800 font-medium">
                    {viewedRequest.rejectionReason}
                  </p>
                </div>
              ) : null}
            </div>
            {canManageActiveOrg && viewedRequest.status === 'PENDING' ? (
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={busyId === viewedRequest.id}
                  onClick={() => void handleAccept(viewedRequest)}
                  className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-semibold hover:bg-emerald-800 inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Accept & Create Account</span>
                </button>
                <button
                  type="button"
                  disabled={busyId === viewedRequest.id}
                  onClick={() => {
                    setRejectingId(viewedRequest.id);
                    setRejectionReason('');
                  }}
                  className="min-h-[34px] px-3 py-1.5 rounded-lg bg-white border border-red-300 text-red-700 font-semibold hover:bg-red-50 inline-flex items-center gap-1 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reject</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {loading ? (
          <p className="py-6 text-center text-xs text-slate-500">
            Loading registration requests...
          </p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No registration requests match the current filter.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                  <th className="py-2.5 px-3">Applicant Name</th>
                  <th className="py-2.5 px-3">Email</th>
                  <th className="py-2.5 px-3">Phone Number</th>
                  <th className="py-2.5 px-3">Reference</th>
                  <th className="py-2.5 px-3">Submission Date</th>
                  <th className="py-2.5 px-3">Request Status</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => {
                  const isBusy = busyId === item.id;
                  const isRejecting = rejectingId === item.id;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50 align-top">
                      <td className="py-2.5 px-3">
                        <p className="font-semibold text-slate-900">
                          {item.fullName}
                        </p>
                        {!canManageActiveOrg ? (
                          <p className="text-[11px] text-slate-500">
                            {item.organizationName}
                          </p>
                        ) : null}
                        {item.assignedUid ? (
                          <p className="font-mono text-[11px] text-blue-800 font-semibold mt-0.5">
                            {item.assignedUid}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">{item.email}</td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {item.phoneNumber}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                        <p>{item.requestReference}</p>
                        {item.registrationLinkCode ? (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 text-[10px]">
                            {item.registrationLinkCode}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {new Date(item.submittedAt).toLocaleDateString()}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded font-semibold ${
                            item.status === 'APPROVED'
                              ? 'bg-emerald-100 text-emerald-900'
                              : item.status === 'REJECTED'
                                ? 'bg-red-100 text-red-900'
                                : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {item.status}
                        </span>
                        {item.emailNotification ? (
                          <p className="text-[10px] text-slate-500 mt-1">
                            Email: {item.emailNotification.status}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleView(item)}
                            className="min-h-[30px] px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" aria-hidden="true" />
                            <span>View</span>
                          </button>

                          {canManageActiveOrg && item.status === 'PENDING' ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleAccept(item)}
                                className="min-h-[30px] px-2.5 py-1 rounded bg-emerald-700 text-white font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <CheckCircle2
                                  className="w-3 h-3"
                                  aria-hidden="true"
                                />
                                <span>{isBusy ? 'Approving...' : 'Accept'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setRejectingId(item.id);
                                  setRejectionReason('');
                                }}
                                className="min-h-[30px] px-2.5 py-1 rounded border border-red-200 text-red-700 font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <XCircle className="w-3 h-3" aria-hidden="true" />
                                <span>Reject</span>
                              </button>
                            </>
                          ) : null}

                          {canManageActiveOrg &&
                          item.status === 'APPROVED' &&
                          item.emailNotification?.status !== 'SENT' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRetryEmail(item)}
                              className="min-h-[30px] px-2.5 py-1 rounded border border-blue-200 text-blue-700 font-semibold hover:bg-blue-50 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Mail className="w-3 h-3" aria-hidden="true" />
                              <span>Retry Email</span>
                            </button>
                          ) : null}
                        </div>

                        {isRejecting ? (
                          <div className="mt-2 p-2 bg-red-50 border border-red-200 rounded-lg text-left space-y-2 min-w-[220px]">
                            <input
                              type="text"
                              value={rejectionReason}
                              onChange={(e) => setRejectionReason(e.target.value)}
                              placeholder="Optional rejection reason"
                              className="w-full px-2 py-1 text-xs border border-red-200 rounded bg-white"
                            />
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setRejectingId(null)}
                                className="px-2 py-1 text-[11px] text-slate-600 hover:underline cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRejectConfirm(item.id)}
                                className="px-2.5 py-1 rounded bg-red-700 text-white text-[11px] font-semibold hover:bg-red-800 cursor-pointer"
                              >
                                Confirm Reject
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 ? (
          <div className="flex items-center justify-between text-xs text-slate-600 pt-1">
            <span className="font-mono">
              Page {page} of {totalPages} ({total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-200 rounded bg-white disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-200 rounded bg-white disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
