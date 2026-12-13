import { ChevronDown, ChevronUp } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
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
import { usePlatform } from '../context/PlatformContext.tsx';

type HistoryResponse = PaginatedResult<SubmissionRecord> & {
  organizationId: string;
  organizationName: string;
};

export default function SubmissionHistoryView() {
  const { apiClient, activeOrganizationId, effectiveRole } = usePlatform();
  const isReviewer =
    effectiveRole === 'org_admin' || effectiveRole === 'super_admin';

  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState<SubmissionType | ''>('');
  const [statusFilter, setStatusFilter] = useState<SubmissionStatus | ''>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const loadHistory = useCallback(async () => {
    if (!activeOrganizationId) {
      setLoading(false);
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const endpoint = isReviewer
        ? '/org/submissions/queue'
        : '/org/submissions/mine';
      const params = new URLSearchParams({
        view: 'history',
        page: String(page),
        limit: '15',
      });
      if (typeFilter) params.set('submissionType', typeFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (fromDate) params.set('from', new Date(fromDate).toISOString());
      if (toDate) {
        const end = new Date(toDate);
        end.setHours(23, 59, 59, 999);
        params.set('to', end.toISOString());
      }
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await apiClient.get<HistoryResponse>(
        `${endpoint}?${params.toString()}`,
      );
      setData(res.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load submission history.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    apiClient,
    activeOrganizationId,
    isReviewer,
    page,
    typeFilter,
    statusFilter,
    fromDate,
    toDate,
    searchQuery,
  ]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleRetryForward = async (submissionId: string) => {
    setBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(
        `/org/submissions/${submissionId}/forward/retry`,
        {},
      );
      setNotice('Central server forwarding retry initiated.');
      setRefreshCounter((c) => c + 1);
      await loadHistory();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to retry forwarding.',
      );
    } finally {
      setBusyId(null);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to view submission decision history."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">History</h1>
        <p className="mt-1 text-xs sm:text-sm text-blue-100">
          Completed approval decisions, rejections, and central forwarding receipts for{' '}
          {data?.organizationName ?? 'your organization'}.
        </p>
      </div>

      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={() => void loadHistory()} />
      ) : null}

      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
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
          aria-label="Filter by outcome status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as SubmissionStatus | '');
            setPage(1);
          }}
          className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
        >
          <option value="">All Completed Outcomes</option>
          <option value="FORWARDED">Forwarded</option>
          <option value="FORWARDING">Forwarding</option>
          <option value="FORWARD_FAILED">Forward Failed</option>
          <option value="REJECTED">Rejected</option>
          <option value="WITHDRAWN">Withdrawn</option>
        </select>

        <input
          type="date"
          aria-label="From date"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
        />

        <input
          type="date"
          aria-label="To date"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
        />

        <input
          type="search"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search title or ref..."
          className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
        />
      </div>

      {loading && !data ? (
        <LoadingState label="Loading submission history..." rows={3} />
      ) : data && data.items.length === 0 ? (
        <EmptyState
          title="No historical records found"
          description="Approved, rejected, forwarded, and withdrawn submissions will appear here."
        />
      ) : data ? (
        <div className="space-y-3">
          {data.items.map((item) => {
            const isExpanded = expandedId === item.id;
            const isBusy = busyId === item.id;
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
                      {item.decidedAt ? (
                        <span className="tabular-nums">
                          Decided {new Date(item.decidedAt).toLocaleString()}
                        </span>
                      ) : null}
                      {item.centralReceiptId ? (
                        <span className="font-mono text-emerald-800">
                          Receipt: {item.centralReceiptId}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isReviewer && item.status === 'FORWARD_FAILED' ? (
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
