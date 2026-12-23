import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  KeyRound,
  Pencil,
  RefreshCw,
  UploadCloud,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  SubmissionDetailBundle,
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
  organizationUid: string | null;
  serverUsername: string | null;
  centralServerConfigured: boolean;
  readOnlyExpired?: boolean;
  subscriptionSummary?: {
    isActive: boolean;
    status: string;
    displayStatus: string;
    planName: string | null;
    expiresAt: string | null;
    paidExpiresAt?: string | null;
    gracePeriodDays?: number;
    graceExpiresAt?: string | null;
    inGracePeriod?: boolean;
    graceDaysRemaining?: number;
    effectiveAccessStatus?: string;
    approvedMaxUsers?: number;
  };
  summary: SubmissionQueueSummary;
};

export default function SubmissionQueueView() {
  const { apiClient, activeOrganizationId, principal } = usePlatform();

  const [data, setData] = useState<QueueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [viewFilter, setViewFilter] = useState<'pending' | 'ready' | 'all'>('pending');
  const [typeFilter, setTypeFilter] = useState<SubmissionType | ''>('');
  const [statusFilter, setStatusFilter] = useState<SubmissionStatus | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editPayloadText, setEditPayloadText] = useState('{}');
  const [editNotes, setEditNotes] = useState('');
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchUploading, setBatchUploading] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);
  const [uploadTargetIds, setUploadTargetIds] = useState<string[] | null>(null);
  const [serverUsernameInput, setServerUsernameInput] = useState('');
  const [serverPasswordInput, setServerPasswordInput] = useState('');
  const [uploadCredError, setUploadCredError] = useState<string | null>(null);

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
      setSelectedIds((prev) =>
        prev.filter((id) =>
          res.data.items.some(
            (item) =>
              item.id === id &&
              (item.status === 'APPROVED' || item.status === 'FORWARD_FAILED'),
          ),
        ),
      );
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

  const handleAccept = async (submissionId: string) => {
    setActionBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${submissionId}/approve`, {
        uploadNow: false,
      });
      setNotice(
        'Report accepted and held with Team Admin. Download, edit, or click Upload to Server when ready.',
      );
      setRejectingId(null);
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to accept submission.',
      );
    } finally {
      setActionBusyId(null);
    }
  };

  const handleOpenEdit = async (item: SubmissionRecord) => {
    if (editingId === item.id) {
      setEditingId(null);
      return;
    }
    setLoadingEditId(item.id);
    setError(null);
    try {
      const res = await apiClient.get<SubmissionDetailBundle>(
        `/org/submissions/${item.id}`,
      );
      const latest = res.data.versions[0];
      setEditTitle(res.data.submission.title);
      setEditSummary(res.data.submission.summary ?? '');
      setEditPayloadText(
        JSON.stringify(latest?.payloadSnapshot ?? {}, null, 2),
      );
      setEditNotes('');
      setEditingId(item.id);
      setRejectingId(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load report for editing.',
      );
    } finally {
      setLoadingEditId(null);
    }
  };

  const handleSaveEdit = async (submissionId: string) => {
    let parsedPayload: Record<string, unknown>;
    try {
      const raw = JSON.parse(editPayloadText);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        setError('Report data must be a valid JSON object.');
        return;
      }
      parsedPayload = raw as Record<string, unknown>;
    } catch {
      setError('Invalid JSON format in Report Data. Please check syntax.');
      return;
    }

    if (editTitle.trim().length < 3) {
      setError('Title must be at least 3 characters.');
      return;
    }

    setActionBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.patch(`/org/submissions/${submissionId}/admin-edit`, {
        title: editTitle.trim(),
        summary: editSummary.trim() || null,
        payload: parsedPayload,
        editNotes: editNotes.trim() || undefined,
      });
      setNotice(
        'Report updated and saved as a new version under Team Admin review.',
      );
      setEditingId(null);
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save report changes.',
      );
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDownload = async (
    submissionId: string,
    format: 'json' | 'csv',
  ) => {
    setActionBusyId(submissionId);
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/submissions/${submissionId}/download?format=${format}`,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || `submission_${submissionId}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Downloaded submission package (${format.toUpperCase()}).`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to download submission package.',
      );
    } finally {
      setActionBusyId(null);
    }
  };

  const openUploadCredentialsModal = (ids: string[]) => {
    setUploadTargetIds(ids);
    setServerUsernameInput(data?.serverUsername ?? '');
    setServerPasswordInput('');
    setUploadCredError(null);
    setError(null);
    setNotice(null);
  };

  const closeUploadCredentialsModal = () => {
    setUploadTargetIds(null);
    setServerPasswordInput('');
    setUploadCredError(null);
  };

  const handleConfirmUploadWithCredentials = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!uploadTargetIds || uploadTargetIds.length === 0) return;

    const trimmedUsername = serverUsernameInput.trim();
    if (!trimmedUsername || !serverPasswordInput) {
      setUploadCredError(
        'Enter both your Server Username (Organization UID) and Server Password.',
      );
      return;
    }

    setUploadCredError(null);
    if (uploadTargetIds.length === 1) {
      const submissionId = uploadTargetIds[0];
      setActionBusyId(submissionId);
      try {
        await apiClient.post(
          `/org/submissions/${submissionId}/upload-to-server`,
          {
            serverUsername: trimmedUsername,
            serverPassword: serverPasswordInput,
          },
        );
        setNotice(
          'Server credentials verified. Upload to central server started by Team Admin.',
        );
        closeUploadCredentialsModal();
        setRefreshCounter((c) => c + 1);
        await loadQueue();
      } catch (err) {
        setUploadCredError(
          err instanceof Error
            ? err.message
            : 'Unable to verify server credentials or start upload.',
        );
      } finally {
        setActionBusyId(null);
      }
      return;
    }

    setBatchUploading(true);
    try {
      const res = await apiClient.post<{
        requestedCount: number;
        queuedCount: number;
      }>('/org/submissions/upload-batch', {
        submissionIds: uploadTargetIds.map((id) => Number(id)),
        serverUsername: trimmedUsername,
        serverPassword: serverPasswordInput,
      });
      setNotice(
        `Server credentials verified. Queued ${res.data.queuedCount} of ${res.data.requestedCount} selected report(s) for upload.`,
      );
      setSelectedIds([]);
      closeUploadCredentialsModal();
      setRefreshCounter((c) => c + 1);
      await loadQueue();
    } catch (err) {
      setUploadCredError(
        err instanceof Error
          ? err.message
          : 'Unable to verify server credentials or upload selected reports.',
      );
    } finally {
      setBatchUploading(false);
    }
  };

  const handleUploadSingle = (submissionId: string) => {
    openUploadCredentialsModal([submissionId]);
  };

  const handleBatchUpload = () => {
    if (selectedIds.length === 0) return;
    openUploadCredentialsModal(selectedIds);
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

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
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
      <div className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Team Admin Collection &amp; Server Upload Desk
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            All user Validation, Collection, and Analysis submissions stop here with Team Admin only. Accept, download, or edit reports before uploading selected items to the central server for{' '}
            {data?.organizationName ?? 'your organization'}.
          </p>
          {data?.serverUsername ? (
            <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-blue-50 bg-blue-900/35 border border-blue-400/30 rounded-md px-2.5 py-1">
              <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                Server Username (Org UID):{' '}
                <strong className="font-mono select-all">
                  {data.serverUsername}
                </strong>{' '}
                · Same UID &amp; password as Team Admin login
              </span>
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => void loadQueue()}
          className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 text-sm font-medium rounded-lg self-start sm:self-auto shrink-0 cursor-pointer"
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

      {data?.subscriptionSummary?.inGracePeriod && !data.readOnlyExpired ? (
        <div
          role="status"
          className="bg-orange-50 border-[1.5px] border-orange-400 rounded-xl px-4 py-3 text-xs text-orange-950 flex items-start gap-3"
        >
          <AlertTriangle
            className="w-4 h-4 text-orange-700 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p className="leading-relaxed">
            <strong>Free 25-Day Grace Period Active</strong> ({data.subscriptionSummary.graceDaysRemaining ?? 0} day
            {data.subscriptionSummary.graceDaysRemaining === 1 ? '' : 's'} remaining
            {data.subscriptionSummary.graceExpiresAt
              ? ` · Grace ends ${new Date(data.subscriptionSummary.graceExpiresAt).toLocaleDateString()}`
              : ''}
            ). Full review, approval, editing, and upload controls remain active until the grace period ends.
          </p>
        </div>
      ) : null}

      {data?.readOnlyExpired ? (
        <div
          role="alert"
          className="bg-amber-50 border-[1.5px] border-amber-400 rounded-xl px-4 py-3.5 text-xs text-amber-950 flex items-start gap-3"
        >
          <AlertTriangle
            className="w-4 h-4 text-amber-700 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-bold">
              Read-Only Inbox — {data.subscriptionSummary?.displayStatus ?? 'EXPIRED / PAYMENT REQUIRED'}
            </p>
            <p className="text-amber-900 leading-relaxed">
              Your organization&apos;s subscription is not currently active
              {data.subscriptionSummary?.planName
                ? ` (${data.subscriptionSummary.planName}`
                : ''}
              {data.subscriptionSummary?.paidExpiresAt ?? data.subscriptionSummary?.expiresAt
                ? `${data.subscriptionSummary.planName ? ', paid expired ' : ' (paid expired '}${new Date(
                    data.subscriptionSummary.paidExpiresAt ?? data.subscriptionSummary.expiresAt!,
                  ).toLocaleDateString()}`
                : ''}
              {data.subscriptionSummary?.graceExpiresAt
                ? `, grace ended ${new Date(data.subscriptionSummary.graceExpiresAt).toLocaleDateString()})`
                : data.subscriptionSummary?.planName || data.subscriptionSummary?.expiresAt
                  ? ')'
                  : ''}
              . Organization Users continue working and submitting reports normally. All incoming submissions remain safely stored here for viewing and download, while approval, rejection, editing, and server uploads are paused until subscription renewal is verified.
            </p>
          </div>
        </div>
      ) : null}

      {data && !data.centralServerConfigured ? (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900">
          Central server endpoint credentials are not currently configured. Accepted reports stay safely held with Team Admin until central delivery is configured and Team Admin uploads them.
        </div>
      ) : null}

      {data ? (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Pending Review</p>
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
          <div className="bg-white border border-blue-200 rounded-xl p-4">
            <p className="text-xs font-medium text-blue-700">Ready to Upload</p>
            <p className="mt-1 text-2xl font-bold text-blue-800 tabular-nums">
              {data.summary.readyToUploadCount ?? 0}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Uploaded</p>
            <p className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
              {data.summary.forwardedCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Upload Failed</p>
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
              setViewFilter(e.target.value as 'pending' | 'ready' | 'all');
              setPage(1);
            }}
            className="min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
          >
            <option value="pending">Pending Review</option>
            <option value="ready">Ready to Upload (Accepted)</option>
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
            <option value="analysis_report">Analysis / Report</option>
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
            <option value="APPROVED">Accepted (Ready to Upload)</option>
            <option value="FORWARDING">Uploading</option>
            <option value="FORWARDED">Uploaded to Server</option>
            <option value="FORWARD_FAILED">Upload Failed</option>
            <option value="REJECTED">Rejected</option>
          </select>

          {selectedIds.length > 0 && !data?.readOnlyExpired ? (
            <button
              type="button"
              disabled={batchUploading}
              onClick={() => void handleBatchUpload()}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              <UploadCloud className="w-4 h-4" aria-hidden="true" />
              <span>
                {batchUploading
                  ? 'Uploading...'
                  : `Upload Selected to Server (${selectedIds.length})`}
              </span>
            </button>
          ) : null}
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
          description="Submitted validation, collection, and analysis items stop here for Team Admin review before any server upload."
        />
      ) : data ? (
        <div className="space-y-3">
          {data.items.map((item) => {
            const isExpanded = expandedId === item.id;
            const isRejectOpen = rejectingId === item.id;
            const isEditOpen = editingId === item.id;
            const isBusy = actionBusyId === item.id;
            const isSelfSubmission = item.submittedByUserId === principal?.userId;
            const canDecide =
              item.status === 'SUBMITTED' || item.status === 'UNDER_REVIEW';
            const canEdit =
              item.status === 'SUBMITTED' ||
              item.status === 'UNDER_REVIEW' ||
              item.status === 'APPROVED' ||
              item.status === 'FORWARD_FAILED';
            const canUpload =
              item.status === 'APPROVED' || item.status === 'FORWARD_FAILED';
            const isReadOnlyExpired = Boolean(data.readOnlyExpired);
            const isChecked = selectedIds.includes(item.id);

            return (
              <div
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0 flex items-start gap-3">
                    {canUpload && !isReadOnlyExpired ? (
                      <input
                        type="checkbox"
                        aria-label={`Select ${item.title} for server upload`}
                        checked={isChecked}
                        onChange={() => toggleSelected(item.id)}
                        className="mt-1.5 h-4 w-4 accent-blue-700 cursor-pointer shrink-0"
                      />
                    ) : null}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold text-slate-900 truncate">
                          {item.title}
                        </h2>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 text-xs font-medium border rounded-md ${getStatusBadgeStyle(item.status)}`}
                        >
                          {item.status === 'APPROVED'
                            ? 'Accepted (Ready to Upload)'
                            : formatStatusLabel(item.status)}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500">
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
                          Upload error: {item.forwardingError}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.status === 'SUBMITTED' ? (
                      <button
                        type="button"
                        disabled={isBusy || isReadOnlyExpired}
                        title={
                          isReadOnlyExpired
                            ? 'Renew subscription to review submissions.'
                            : undefined
                        }
                        onClick={() => void handleStartReview(item.id)}
                        className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        Review
                      </button>
                    ) : null}

                    {canDecide ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy || isSelfSubmission || isReadOnlyExpired}
                          title={
                            isReadOnlyExpired
                              ? 'Renew subscription to accept submissions.'
                              : isSelfSubmission
                                ? 'Self-approval is disabled under default organization policy.'
                                : 'Accept report into Team Admin ready-to-upload queue (does not auto-upload).'
                          }
                          onClick={() => void handleAccept(item.id)}
                          className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || isReadOnlyExpired}
                          title={
                            isReadOnlyExpired
                              ? 'Renew subscription to reject submissions.'
                              : undefined
                          }
                          onClick={() => {
                            setRejectingId(isRejectOpen ? null : item.id);
                            setEditingId(null);
                            setRejectReason('');
                          }}
                          className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                          Reject
                        </button>
                      </>
                    ) : null}

                    {canEdit ? (
                      <button
                        type="button"
                        disabled={isBusy || loadingEditId === item.id || isReadOnlyExpired}
                        title={
                          isReadOnlyExpired
                            ? 'Renew subscription to edit submissions.'
                            : undefined
                        }
                        onClick={() => void handleOpenEdit(item)}
                        className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isEditOpen ? 'Close Edit' : 'Edit'}</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDownload(item.id, 'json')}
                      className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>JSON</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDownload(item.id, 'csv')}
                      className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>CSV</span>
                    </button>

                    {canUpload ? (
                      <button
                        type="button"
                        disabled={isBusy || isReadOnlyExpired}
                        title={
                          isReadOnlyExpired
                            ? 'Renew subscription to upload submissions to the central server.'
                            : undefined
                        }
                        onClick={() => void handleUploadSingle(item.id)}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <UploadCloud className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {item.status === 'FORWARD_FAILED'
                            ? 'Retry Upload'
                            : 'Upload to Server'}
                        </span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedId(isExpanded ? null : item.id)
                      }
                      className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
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

                {isEditOpen ? (
                  <div className="px-4 sm:px-5 pb-4 pt-3 border-t border-slate-200 bg-slate-50 space-y-3">
                    <p className="text-xs font-semibold text-slate-900">
                      Team Admin Report Editor (saves new version v{item.currentVersion + 1})
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Title
                        </label>
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Edit Notes (optional)
                        </label>
                        <input
                          type="text"
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          placeholder="Reason for Team Admin adjustment..."
                          className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Summary
                      </label>
                      <textarea
                        rows={2}
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                        className="w-full px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Report Data (JSON)
                      </label>
                      <textarea
                        rows={8}
                        value={editPayloadText}
                        onChange={(e) => setEditPayloadText(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSaveEdit(item.id)}
                        className="min-h-[36px] px-4 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50 cursor-pointer"
                      >
                        Save Edited Version
                      </button>
                    </div>
                  </div>
                ) : null}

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
                          className="min-h-[38px] px-4 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-50 cursor-pointer"
                        >
                          Confirm Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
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

      {uploadTargetIds && uploadTargetIds.length > 0 ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="server-upload-creds-title"
        >
          <form
            onSubmit={(e) => void handleConfirmUploadWithCredentials(e)}
            className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl p-6 space-y-4"
          >
            <div className="space-y-1">
              <h2
                id="server-upload-creds-title"
                className="text-lg font-bold text-slate-900 flex items-center gap-2"
              >
                <KeyRound className="w-5 h-5 text-blue-700" aria-hidden="true" />
                <span>Central Server Credentials</span>
              </h2>
              <p className="text-xs text-slate-600">
                Confirm your Organization UID (server username) and password to upload{' '}
                {uploadTargetIds.length === 1
                  ? 'this report'
                  : `${uploadTargetIds.length} selected reports`}{' '}
                to the central server. These are the same credentials issued by Super Admin for Team Admin login.
              </p>
            </div>

            {uploadCredError ? (
              <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-800">
                {uploadCredError}
              </div>
            ) : null}

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="upload-server-username"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Server Username (Organization UID)
                </label>
                <input
                  id="upload-server-username"
                  type="text"
                  autoComplete="username"
                  required
                  value={serverUsernameInput}
                  onChange={(e) => setServerUsernameInput(e.target.value)}
                  placeholder="Enter Organization UID"
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div>
                <label
                  htmlFor="upload-server-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Server Password
                </label>
                <input
                  id="upload-server-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={serverPasswordInput}
                  onChange={(e) => setServerPasswordInput(e.target.value)}
                  placeholder="Enter Team Admin / Server Password"
                  className="w-full min-h-[42px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={batchUploading || actionBusyId !== null}
                onClick={closeUploadCredentialsModal}
                className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={batchUploading || actionBusyId !== null}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50 cursor-pointer"
              >
                <UploadCloud className="w-4 h-4" aria-hidden="true" />
                <span>
                  {batchUploading || actionBusyId !== null
                    ? 'Verifying & Uploading...'
                    : 'Verify & Upload to Server'}
                </span>
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
