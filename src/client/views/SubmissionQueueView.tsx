import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  SubmissionQueueSummary,
  SubmissionRecord,
  SubmissionStatus,
  SubmissionType,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import {
  SubmissionDetailPanel,
  formatStatusLabel,
  formatSubmissionTypeLabel,
  getStatusBadgeStyle,
} from '../components/SubmissionDetailPanel.tsx';
import { WorkflowNotificationStrip } from '../components/WorkflowNotificationStrip.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

type QueueResponse = PaginatedResult<SubmissionRecord> & {
  organizationId: string;
  organizationName: string;
  centralServerConfigured: boolean;
  summary: SubmissionQueueSummary;
};

export default function SubmissionQueueView() {
  const { apiClient, activeOrganizationId, principal } = usePlatform();

  const [data, setData] = useState<QueueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [viewFilter, setViewFilter] = useState<'pending' | 'all'>('pending');
  const [typeFilter, setTypeFilter] = useState<SubmissionType | ''>('');
  const [statusFilter, setStatusFilter] = useState<SubmissionStatus | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const loadQueue = useCallback(async () => {
    if (!activeOrganizationId) {
      setLoading(false);
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '15',
        view: statusFilter ? 'all' : viewFilter,
      });
      if (typeFilter) params.set('submissionType', typeFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await apiClient.get<QueueResponse>(
        `/org/submissions/queue?${params.toString()}`,
      );
      setData(res.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load submission review queue.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    apiClient,
    activeOrganizationId,
    page,
    viewFilter,
    typeFilter,
    statusFilter,
    searchQuery,
  ]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleStartReview = async (submissionId: string) => {
    setActionBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${submissionId}/review`, {});
      setNotice('Submission marked under review.');
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start review.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleApprove = async (submissionId: string) => {
    setActionBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${submissionId}/approve`, {});
      setNotice(
        'Submission approved and queued for central server forwarding.',
      );
      setRejectingId(null);
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to approve submission.',
      );
    } finally {
      setActionBusyId(null);
    }
  };

  const handleConfirmReject = async (submissionId: string) => {
    if (rejectReason.trim().length < 3) {
      setError('Please enter a clear rejection reason (at least 3 characters).');
      return;
    }
    setActionBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${submissionId}/reject`, {
        reason: rejectReason.trim(),
      });
      setNotice('Submission rejected and returned to submitter.');
      setRejectingId(null);
      setRejectReason('');
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reject submission.',
      );
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRetryForward = async (submissionId: string) => {
    setActionBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(
        `/org/submissions/${submissionId}/forward/retry`,
        {},
      );
      setNotice('Central server forwarding retry initiated.');
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to retry forwarding.',
      );
    } finally {
      setActionBusyId(null);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to review submissions."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Review</h1>
          <p className="mt-1 text-sm text-slate-600">
            Review, approve, or reject submitted work for{' '}
            {data?.organizationName ?? 'your organization'}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadQueue()}
          className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg self-start sm:self-auto"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <WorkflowNotificationStrip refreshTrigger={refreshCounter} />

      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={() => void loadQueue()} />
      ) : null}

      {data && !data.centralServerConfigured ? (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900">
          Central server endpoint credentials are not currently configured. Approved submissions will remain safely locked in Forward Failed status until central delivery is configured and retried.
        </div>
      ) : null}

      {data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Submitted</p>
            <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
              {data.summary.pendingCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Under Review</p>
            <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
              {data.summary.underReviewCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Forwarded</p>
            <p className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
              {data.summary.forwardedCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Forward Failed</p>
            <p className="mt-1 text-2xl font-bold text-red-700 tabular-nums">
              {data.summary.failedForwardCount}
            </p>
          </div>
        </div>
      ) : null}

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Queue scope"
            value={viewFilter}
            onChange={(e) => {
              setViewFilter(e.target.value as 'pending' | 'all');
              setPage(1);
            }}
            className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="pending">Pending Review</option>
            <option value="all">All Submissions</option>
          </select>

          <select
            aria-label="Filter by module"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value as SubmissionType | '');
              setPage(1);
            }}
            className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="">All Modules</option>
            <option value="validation_report">Validation Report</option>
            <option value="collect_submission">Collect Submission</option>
            <option value="analysis_report">Analysis Report</option>
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as SubmissionStatus | '');
              setPage(1);
            }}
            className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="">Any Status</option>
            <option value="SUBMITTED">Submitted</option>
            <option value="UNDER_REVIEW">Under Review</option>
            <option value="FORWARDING">Forwarding</option>
            <option value="FORWARDED">Forwarded</option>
            <option value="FORWARD_FAILED">Forward Failed</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        <input
          type="search"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search title or reference..."
          className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 md:w-64"
        />
      </div>

      {loading && !data ? (
        <LoadingState label="Loading review queue..." rows={3} />
      ) : data && data.items.length === 0 ? (
        <EmptyState
          title="No submissions match these filters"
          description="Submitted validation, collect, and analysis items awaiting review will appear here."
        />
      ) : data ? (
        <div className="space-y-3">
          {data.items.map((item) => {
            const isExpanded = expandedId === item.id;
            const isRejectOpen = rejectingId === item.id;
            const isBusy = actionBusyId === item.id;
            const isSelfSubmission = item.submittedByUserId === principal?.userId;
            const canDecide =
              item.status === 'SUBMITTED' || item.status === 'UNDER_REVIEW';

            return (
              <div
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-slate-900 truncate">
                        {item.title}
                      </h2>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-xs font-medium border rounded-md ${getStatusBadgeStyle(item.status)}`}
                      >
                        {formatStatusLabel(item.status)}
                      </span>
                      <span className="text-xs font-medium text-slate-500 tabular-nums">
                        v{item.currentVersion}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span>
                        {formatSubmissionTypeLabel(item.submissionType)}
                      </span>
                      <span>
                        Submitter:{' '}
                        {item.submittedByName ||
                          item.submittedByEmail ||
                          item.submittedByUserId}
                      </span>
                      <span className="tabular-nums">
                        Updated {new Date(item.updatedAt).toLocaleString()}
                      </span>
                      {item.centralReceiptId ? (
                        <span className="font-mono text-emerald-800">
                          Receipt: {item.centralReceiptId}
                        </span>
                      ) : null}
                    </div>

                    {item.summary ? (
                      <p className="text-sm text-slate-600 line-clamp-2 pt-0.5">
                        {item.summary}
                      </p>
                    ) : null}
                    {item.forwardingError && item.status === 'FORWARD_FAILED' ? (
                      <p className="text-xs text-red-700 pt-0.5">
                        Forwarding error: {item.forwardingError}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.status === 'SUBMITTED' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleStartReview(item.id)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg disabled:opacity-50"
                      >
                        Review
                      </button>
                    ) : null}

                    {canDecide ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy || isSelfSubmission}
                          title={
                            isSelfSubmission
                              ? 'Self-approval is disabled under default organization policy.'
                              : undefined
                          }
                          onClick={() => void handleApprove(item.id)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setRejectingId(isRejectOpen ? null : item.id);
                            setRejectReason('');
                          }}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </>
                    ) : null}

                    {item.status === 'FORWARD_FAILED' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRetryForward(item.id)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
                      >
                        Retry Forward
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedId(isExpanded ? null : item.id)
                      }
                      className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
                    >
                      Details
                      {isExpanded ? (
                        <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown
                          className="w-3.5 h-3.5"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  </div>
                </div>

                {isRejectOpen ? (
                  <div className="px-4 sm:px-5 pb-4 pt-2 border-t border-slate-100 bg-slate-50 space-y-2">
                    <label
                      htmlFor={`reject-reason-${item.id}`}
                      className="block text-xs font-medium text-slate-700"
                    >
                      Rejection reason (required)
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        id={`reject-reason-${item.id}`}
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Describe what must be corrected before resubmission..."
                        className="flex-1 min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConfirmReject(item.id)}
                          className="min-h-[38px] px-4 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-50"
                        >
                          Confirm Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {isExpanded ? (
                  <SubmissionDetailPanel
                    submissionId={item.id}
                    refreshTrigger={refreshCounter}
                  />
                ) : null}
              </div>
            );
          })}

          {data.totalPages > 1 ? (
            <div className="flex items-center justify-between pt-2 text-xs text-slate-600">
              <span className="tabular-nums">
                Page {data.page} of {data.totalPages} ({data.total} items)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!data.hasPreviousPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg bg-white disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!data.hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg bg-white disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
