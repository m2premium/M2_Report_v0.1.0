import {
  Archive,
  CheckCircle2,
  Download,
  Eye,
  FolderPlus,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { OrgAdminDashboardData } from '../../../shared/types/reporting.ts';
import type {
  SubmissionQueueSummary,
  SubmissionRecord,
  SubmissionStatus,
  SubmissionUserSummaryItem,
} from '../../../shared/types/tenant.ts';
import { usePlatform } from '../../context/PlatformContext.tsx';
import { useBackHandler } from '../../lib/backNavigation.ts';
import {
  SubmissionDetailPanel,
  formatStatusLabel,
  formatSubmissionTypeLabel,
  getStatusBadgeStyle,
} from '../SubmissionDetailPanel.tsx';

type CenterTab =
  | 'all'
  | 'validation'
  | 'collect'
  | 'analysis'
  | 'activities'
  | 'pending'
  | 'resubmissions'
  | 'archived';

const CENTER_TABS: readonly { id: CenterTab; label: string }[] = [
  { id: 'all', label: 'All Submissions' },
  { id: 'validation', label: 'M2 Validation' },
  { id: 'collect', label: 'M2 Collect' },
  { id: 'analysis', label: 'M2 Analysis' },
  { id: 'activities', label: 'User Activities' },
  { id: 'pending', label: 'Pending Review' },
  { id: 'resubmissions', label: 'Resubmissions' },
  { id: 'archived', label: 'Archived Records' },
];

type ExportFormat = 'xlsx' | 'csv' | 'pdf' | 'json';

interface SubmissionListResponse {
  items: SubmissionRecord[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  summary: SubmissionQueueSummary;
}

export function OrgSubmissionCenterPanel({
  recentActivities,
  readOnly = false,
}: {
  recentActivities: OrgAdminDashboardData['recentActivities'];
  readOnly?: boolean;
}) {
  const { apiClient } = usePlatform();
  const [activeTab, setActiveTab] = useState<CenterTab>('all');
  const [items, setItems] = useState<SubmissionRecord[]>([]);
  const [summary, setSummary] = useState<SubmissionQueueSummary | null>(null);
  const [contributors, setContributors] = useState<SubmissionUserSummaryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [activeSubmission, setActiveSubmission] = useState<SubmissionRecord | null>(null);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('xlsx');
  const [reviewNotes, setReviewNotes] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [showDeleteBox, setShowDeleteBox] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);

  const closeDetailModal = useCallback(() => {
    setActiveSubmission(null);
    setShowRejectBox(false);
    setShowDeleteBox(false);
    setRejectReason('');
    setDeleteReason('');
    setReviewNotes('');
    setShareUrl(null);
  }, []);

  useBackHandler(Boolean(activeSubmission), closeDetailModal);

  const loadContributors = useCallback(async () => {
    try {
      const res = await apiClient.get<{ items: SubmissionUserSummaryItem[] }>(
        '/org/submissions/contributors',
      );
      setContributors(res.data.items);
    } catch {
      // Non-fatal; summary also carries contributor breakdown
    }
  }, [apiClient]);

  const loadQueue = useCallback(async () => {
    if (activeTab === 'activities') {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '15');

      if (activeTab === 'pending') {
        params.set('view', 'pending');
      } else if (activeTab === 'resubmissions') {
        params.set('view', 'resubmissions');
      } else if (activeTab === 'archived') {
        params.set('view', 'archived');
      } else {
        params.set('view', 'all');
      }

      if (activeTab === 'validation') params.set('sourceModuleId', 'm2-validation');
      if (activeTab === 'collect') params.set('sourceModuleId', 'm2-collect');
      if (activeTab === 'analysis') params.set('sourceModuleId', 'm2-analysis');
      if (selectedUserId) params.set('submittedByUserId', selectedUserId);
      if (statusFilter) params.set('status', statusFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);

      const res = await apiClient.get<SubmissionListResponse>(
        `/org/submissions/queue?${params.toString()}`,
      );
      setItems(res.data.items);
      setSummary(res.data.summary);
      setTotal(res.data.total);
      setTotalPages(Math.max(1, res.data.totalPages));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load organization submissions.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    activeTab,
    apiClient,
    fromDate,
    page,
    searchQuery,
    selectedUserId,
    statusFilter,
    toDate,
  ]);

  useEffect(() => {
    void loadContributors();
  }, [loadContributors]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleDownload = async (sub: SubmissionRecord, fmt: ExportFormat) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/submissions/${sub.id}/download?format=${fmt}`,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || `submission_${sub.id}.${fmt}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Downloaded ${fileName || `${fmt.toUpperCase()} export`}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download export.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveCopy = async (sub: SubmissionRecord) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{ file: { safeName: string } }>(
        `/org/submissions/${sub.id}/save-copy`,
        { format: exportFormat },
      );
      setNotice(
        `Saved archive copy "${res.data.file.safeName}" to organization storage.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save copy.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleShare = async (sub: SubmissionRecord) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{
        shareLink: { shareUrl: string; expiresAt: string };
      }>(`/org/submissions/${sub.id}/share`, {
        format: exportFormat,
        expiresInHours: 48,
      });
      const fullUrl =
        res.data.shareLink.shareUrl.startsWith('http')
          ? res.data.shareLink.shareUrl
          : `${window.location.origin}${res.data.shareLink.shareUrl}`;
      setShareUrl(fullUrl);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullUrl).catch(() => undefined);
      }
      setNotice(
        `Secure share link created (expires ${new Date(res.data.shareLink.expiresAt).toLocaleString()}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create share link.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleStartReview = async (sub: SubmissionRecord) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${sub.id}/review`, {
        notes: reviewNotes.trim() || undefined,
      });
      setNotice(`Submission #${sub.id} marked as Under Review.`);
      setDetailRefresh((v) => v + 1);
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start review.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleApprove = async (sub: SubmissionRecord) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${sub.id}/approve`, {
        notes: reviewNotes.trim() || undefined,
      });
      setNotice(`Submission #${sub.id} approved.`);
      setReviewNotes('');
      setDetailRefresh((v) => v + 1);
      await loadQueue();
      setActiveSubmission((prev) =>
        prev && prev.id === sub.id ? { ...prev, status: 'APPROVED' } : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve submission.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReject = async (sub: SubmissionRecord) => {
    if (rejectReason.trim().length < 3) {
      setError('Enter a rejection reason (minimum 3 characters).');
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${sub.id}/reject`, {
        reason: rejectReason.trim(),
        notes: reviewNotes.trim() || undefined,
      });
      setNotice(`Submission #${sub.id} rejected with feedback for resubmission.`);
      setRejectReason('');
      setShowRejectBox(false);
      setDetailRefresh((v) => v + 1);
      await loadQueue();
      setActiveSubmission((prev) =>
        prev && prev.id === sub.id ? { ...prev, status: 'REJECTED' } : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reject submission.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleArchiveOrDelete = async (sub: SubmissionRecord) => {
    if (deleteReason.trim().length < 3) {
      setError('Provide a reason (minimum 3 characters) to archive/soft-delete.');
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.delete(
        `/org/submissions/${sub.id}?reason=${encodeURIComponent(deleteReason.trim())}`,
      );
      setNotice(`Submission #${sub.id} moved to Archived Records (audit history preserved).`);
      closeDetailModal();
      await loadQueue();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to archive/delete submission.',
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleRestore = async (sub: SubmissionRecord) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${sub.id}/restore`, {});
      setNotice(`Submission #${sub.id} restored to active submissions.`);
      closeDetailModal();
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore submission.');
    } finally {
      setActionBusy(false);
    }
  };

  const effectiveUsers =
    contributors.length > 0 ? contributors : summary?.byUser ?? [];

  return (
    <section
      id="org-submission-center"
      className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden"
    >
      <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold">
            Organization Activity &amp; Submission Center
          </h2>
          <p className="text-[11px] opacity-90">
            Unified view of M2 Validation, M2 Collect, and M2 Analysis submissions scoped strictly to your organization
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadQueue();
            void loadContributors();
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-current/25 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Summary metrics */}
      {summary ? (
        <div className="p-4 border-b border-slate-200 bg-slate-50/70 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-2.5 text-xs">
            {[
              { label: 'Total', value: summary.totalCount ?? total, tone: 'text-slate-900' },
              { label: 'Validation', value: summary.validationCount ?? 0, tone: 'text-blue-800' },
              { label: 'Collect', value: summary.collectCount ?? 0, tone: 'text-emerald-800' },
              { label: 'Analysis', value: summary.analysisCount ?? 0, tone: 'text-indigo-800' },
              { label: 'Pending', value: summary.pendingCount, tone: 'text-amber-700' },
              { label: 'Approved', value: summary.readyToUploadCount ?? summary.approvedForwardingCount, tone: 'text-emerald-700' },
              { label: 'Rejected', value: summary.rejectedCount, tone: 'text-red-700' },
              { label: 'Resubmissions', value: summary.resubmittedCount ?? 0, tone: 'text-sky-800' },
              { label: 'Archived', value: summary.archivedCount ?? 0, tone: 'text-slate-600' },
            ].map((card) => (
              <div
                key={card.label}
                className="bg-white border border-slate-200 rounded-lg px-3 py-2"
              >
                <p className="text-[11px] text-slate-500 truncate">{card.label}</p>
                <p className={`text-lg font-bold font-mono tabular-nums ${card.tone}`}>
                  {card.value}
                </p>
              </div>
            ))}
          </div>

          {effectiveUsers.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-semibold text-slate-600">By User:</span>
              <button
                type="button"
                onClick={() => {
                  setSelectedUserId('');
                  setPage(1);
                }}
                className={`px-2 py-1 rounded border cursor-pointer ${
                  selectedUserId === ''
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                All Users
              </button>
              {effectiveUsers.slice(0, 8).map((u) => (
                <button
                  key={u.userId}
                  type="button"
                  onClick={() => {
                    setSelectedUserId(u.userId);
                    setPage(1);
                  }}
                  className={`px-2 py-1 rounded border cursor-pointer ${
                    selectedUserId === u.userId
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {u.displayName} ({u.count})
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 8 Section Tabs */}
      <div className="px-4 pt-3 border-b border-slate-200 overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max">
          {CENTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                setPage(1);
                setNotice(null);
              }}
              className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === tab.id
                  ? 'border-blue-700 text-blue-800 bg-blue-50/50'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {notice ? (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-900">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
          {error}
        </div>
      ) : null}

      {/* User Activities tab */}
      {activeTab === 'activities' ? (
        <div className="p-4">
          {recentActivities.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No organization user activities recorded yet.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {recentActivities.map((act) => (
                <li
                  key={act.id}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 capitalize">
                      {act.action.replace(/[._]/g, ' ')}
                    </p>
                    <p className="text-slate-600 truncate">
                      {act.actorLabel} · {act.summary}
                    </p>
                  </div>
                  <span className="font-mono text-slate-500 shrink-0">
                    {new Date(act.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          {/* Filter bar */}
          <div className="p-4 border-b border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
            <form
              className="sm:col-span-2 flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                setSearchQuery(searchInput);
                setPage(1);
              }}
            >
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search ID, title, user, reference..."
                  className="w-full min-h-[36px] pl-8 pr-2.5 rounded-lg border border-slate-300 bg-white text-xs"
                />
              </div>
              <button
                type="submit"
                className="min-h-[36px] px-3 rounded-lg bg-slate-900 text-white font-semibold cursor-pointer"
              >
                Search
              </button>
            </form>

            <select
              value={selectedUserId}
              onChange={(e) => {
                setSelectedUserId(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by organization user"
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs"
            >
              <option value="">All Users</option>
              {effectiveUsers.map((u) => (
                <option key={u.userId} value={u.userId}>
                  {u.displayName} ({u.count})
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by status"
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs"
            >
              <option value="">All Statuses</option>
              {(
                [
                  'DRAFT',
                  'SUBMITTED',
                  'UNDER_REVIEW',
                  'APPROVED',
                  'REJECTED',
                  'WITHDRAWN',
                ] as SubmissionStatus[]
              ).map((st) => (
                <option key={st} value={st}>
                  {formatStatusLabel(st)}
                </option>
              ))}
            </select>

            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              aria-label="From date"
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs"
            />
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              aria-label="To date"
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs"
            />
          </div>

          {/* Table */}
          <div className="overflow-x-auto">
            {loading ? (
              <p className="p-6 text-xs text-slate-500 text-center">
                Loading organization submissions...
              </p>
            ) : items.length === 0 ? (
              <p className="p-6 text-xs text-slate-500 text-center">
                No submissions match the selected section and filters.
              </p>
            ) : (
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Ref / Title</th>
                    <th className="px-3 py-2.5 font-semibold">Module</th>
                    <th className="px-3 py-2.5 font-semibold">Submitted By</th>
                    <th className="px-3 py-2.5 font-semibold">Version</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 font-semibold">Submitted</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 max-w-[260px]">
                        <p className="font-semibold text-slate-900 truncate">
                          {sub.title}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 truncate">
                          #{sub.id}
                          {sub.sourceRecordRef ? ` · ${sub.sourceRecordRef}` : ''}
                        </p>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap text-slate-700">
                        {formatSubmissionTypeLabel(sub.submissionType)}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap text-slate-700">
                        {sub.submittedByName || sub.submittedByEmail || `User #${sub.submittedByUserId}`}
                      </td>
                      <td className="px-3 py-3 font-mono whitespace-nowrap">
                        v{sub.currentVersion}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold ${getStatusBadgeStyle(sub.status)}`}
                        >
                          {formatStatusLabel(sub.status)}
                        </span>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap font-mono text-[11px] text-slate-600">
                        {sub.submittedAt
                          ? new Date(sub.submittedAt).toLocaleString()
                          : new Date(sub.updatedAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveSubmission(sub);
                            setShareUrl(null);
                            setShowRejectBox(false);
                            setShowDeleteBox(false);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Open</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination */}
          {totalPages > 1 ? (
            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Page {page} of {totalPages} ({total} total)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* Detail & Authorized Actions Modal */}
      {activeSubmission ? (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 truncate">
                  {activeSubmission.title}
                </h3>
                <p className="text-xs text-slate-600 font-mono">
                  #{activeSubmission.id} ·{' '}
                  {formatSubmissionTypeLabel(activeSubmission.submissionType)} · v
                  {activeSubmission.currentVersion} ·{' '}
                  {formatStatusLabel(activeSubmission.status)}
                </p>
              </div>
              <button
                type="button"
                onClick={closeDetailModal}
                aria-label="Close submission detail"
                className="p-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto flex-1">
              {/* Action toolbar */}
              <div className="p-4 border-b border-slate-200 space-y-3 bg-white">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={exportFormat}
                    onChange={(e) =>
                      setExportFormat(e.target.value as ExportFormat)
                    }
                    aria-label="Export format"
                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                  >
                    <option value="xlsx">Excel (XLSX)</option>
                    <option value="csv">CSV</option>
                    <option value="pdf">PDF</option>
                    <option value="json">JSON</option>
                  </select>

                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      void handleDownload(activeSubmission, exportFormat)
                    }
                    className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-slate-900 text-white font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </button>

                  {!readOnly ? (
                    <>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleSaveCopy(activeSubmission)}
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold text-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        <span>Save Copy</span>
                      </button>

                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleShare(activeSubmission)}
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 font-semibold text-blue-900 disabled:opacity-50 cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Share Link</span>
                      </button>

                      {activeSubmission.archivedAt || activeSubmission.deletedAt ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleRestore(activeSubmission)}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-emerald-700 text-white font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Restore</span>
                        </button>
                      ) : (
                        <>
                          {['SUBMITTED', 'UNDER_REVIEW'].includes(
                            activeSubmission.status,
                          ) ? (
                            <>
                              {activeSubmission.status === 'SUBMITTED' ? (
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() =>
                                    void handleStartReview(activeSubmission)
                                  }
                                  className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-blue-300 bg-white hover:bg-blue-50 font-semibold text-blue-800 disabled:opacity-50 cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Start Review</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() =>
                                  void handleApprove(activeSubmission)
                                }
                                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold disabled:opacity-50 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Approve</span>
                              </button>
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => {
                                  setShowRejectBox((v) => !v);
                                  setShowDeleteBox(false);
                                }}
                                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-red-700 hover:bg-red-800 text-white font-semibold disabled:opacity-50 cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Reject</span>
                              </button>
                            </>
                          ) : null}

                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => {
                              setShowDeleteBox((v) => !v);
                              setShowRejectBox(false);
                            }}
                            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 font-semibold text-amber-900 disabled:opacity-50 cursor-pointer"
                          >
                            <Archive className="w-3.5 h-3.5" />
                            <span>Archive / Delete</span>
                          </button>
                        </>
                      )}
                    </>
                  ) : null}
                </div>

                {shareUrl ? (
                  <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-950 break-all">
                    <strong>Share Link (48h expiry):</strong> {shareUrl}
                  </div>
                ) : null}

                {showRejectBox ? (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2 text-xs">
                    <label className="block font-semibold text-red-900">
                      Rejection Reason (required — sent to user for correction)
                    </label>
                    <input
                      type="text"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Explain clearly what must be corrected..."
                      className="w-full min-h-[36px] px-2.5 rounded-lg border border-red-300 bg-white text-xs"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowRejectBox(false)}
                        className="px-3 py-1.5 rounded border border-slate-300 bg-white text-slate-700 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleReject(activeSubmission)}
                        className="px-3 py-1.5 rounded bg-red-700 text-white font-semibold cursor-pointer"
                      >
                        Confirm Reject
                      </button>
                    </div>
                  </div>
                ) : null}

                {showDeleteBox ? (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-xs">
                    <label className="block font-semibold text-amber-950">
                      Archive / Soft-Delete Reason (audit history is always preserved)
                    </label>
                    <input
                      type="text"
                      value={deleteReason}
                      onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="Reason for archiving or soft-deleting this submission..."
                      className="w-full min-h-[36px] px-2.5 rounded-lg border border-amber-300 bg-white text-xs"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowDeleteBox(false)}
                        className="px-3 py-1.5 rounded border border-slate-300 bg-white text-slate-700 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void handleArchiveOrDelete(activeSubmission)
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-amber-700 text-white font-semibold cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Confirm Archive</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              <SubmissionDetailPanel
                submissionId={activeSubmission.id}
                refreshTrigger={detailRefresh}
              />
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
