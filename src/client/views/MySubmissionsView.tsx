import { ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  SubmissionQueueSummary,
  SubmissionRecord,
  SubmissionSourceCapability,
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

type MySubmissionsResponse = PaginatedResult<SubmissionRecord> & {
  organizationId: string;
  organizationName: string;
  centralServerConfigured: boolean;
  summary: SubmissionQueueSummary;
};

const DEFAULT_PAYLOADS: Record<SubmissionType, string> = {
  validation_report: JSON.stringify(
    {
      datasetName: 'District Monthly Registry',
      rulesChecked: 18,
      passCount: 18,
      errorCount: 0,
    },
    null,
    2,
  ),
  collect_submission: JSON.stringify(
    {
      formCode: 'FIELD-INTAKE-2026',
      collectionPeriod: '2026-Q4',
      recordCount: 42,
    },
    null,
    2,
  ),
  analysis_report: JSON.stringify(
    {
      reportScope: 'Regional Summary',
      period: '2026-Q4',
      metricsSummary: { completenessRate: 0.99 },
    },
    null,
    2,
  ),
};

export default function MySubmissionsView() {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [data, setData] = useState<MySubmissionsResponse | null>(null);
  const [capabilities, setCapabilities] = useState<
    SubmissionSourceCapability[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<SubmissionStatus | ''>('');
  const [typeFilter, setTypeFilter] = useState<SubmissionType | ''>('');
  const [page, setPage] = useState(1);

  const [composerOpen, setComposerOpen] = useState(false);
  const [resubmitTarget, setResubmitTarget] = useState<SubmissionRecord | null>(
    null,
  );
  const [parentRevisionId, setParentRevisionId] = useState<string | null>(null);
  const [submissionType, setSubmissionType] =
    useState<SubmissionType>('validation_report');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [sourceRecordRef, setSourceRecordRef] = useState('');
  const [payloadJson, setPayloadJson] = useState(
    DEFAULT_PAYLOADS.validation_report,
  );
  const [submitting, setSubmitting] = useState(false);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const loadData = useCallback(async () => {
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
        view: 'all',
      });
      if (statusFilter) params.set('status', statusFilter);
      if (typeFilter) params.set('submissionType', typeFilter);

      const [listRes, capRes] = await Promise.all([
        apiClient.get<MySubmissionsResponse>(
          `/org/submissions/mine?${params.toString()}`,
        ),
        apiClient.get<{ capabilities: SubmissionSourceCapability[] }>(
          '/org/submissions/capabilities',
        ),
      ]);
      setData(listRes.data);
      setCapabilities(capRes.data.capabilities);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load your submissions.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, page, statusFilter, typeFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openNewComposer = (parent?: SubmissionRecord) => {
    setResubmitTarget(null);
    setParentRevisionId(parent ? parent.id : null);
    const nextType = parent?.submissionType ?? 'validation_report';
    setSubmissionType(nextType);
    setTitle(parent ? `${parent.title} (Revision)` : '');
    setSummary(parent?.summary ?? '');
    setSourceRecordRef(parent?.sourceRecordRef ?? '');
    setPayloadJson(DEFAULT_PAYLOADS[nextType]);
    setComposerOpen(true);
  };

  const openResubmitComposer = (item: SubmissionRecord) => {
    setResubmitTarget(item);
    setParentRevisionId(null);
    setSubmissionType(item.submissionType);
    setTitle(item.title);
    setSummary(item.summary ?? '');
    setSourceRecordRef(item.sourceRecordRef ?? '');
    setPayloadJson(DEFAULT_PAYLOADS[item.submissionType]);
    setComposerOpen(true);
  };

  const handleSaveOrSubmit = async (
    action: 'draft' | 'submit',
    e?: FormEvent,
  ) => {
    if (e) e.preventDefault();
    setError(null);
    setNotice(null);

    let parsedPayload: Record<string, unknown>;
    try {
      const val = JSON.parse(payloadJson) as unknown;
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        throw new Error('Payload must be a JSON object.');
      }
      parsedPayload = val as Record<string, unknown>;
    } catch (parseErr) {
      setError(
        parseErr instanceof Error
          ? parseErr.message
          : 'Submission payload must be valid JSON.',
      );
      return;
    }

    setSubmitting(true);
    try {
      if (resubmitTarget) {
        await apiClient.post(
          `/org/submissions/${resubmitTarget.id}/resubmit`,
          {
            title: title.trim(),
            summary: summary.trim() || null,
            payload: parsedPayload,
          },
        );
        setNotice('Updated submission sent back to administrator review.');
      } else {
        await apiClient.post('/org/submissions', {
          submissionType,
          title: title.trim(),
          summary: summary.trim() || null,
          sourceRecordRef: sourceRecordRef.trim() || null,
          payload: parsedPayload,
          action,
          parentSubmissionId: parentRevisionId ? Number(parentRevisionId) : null,
        });
        setNotice(
          action === 'draft'
            ? 'Draft saved.'
            : 'Submission sent for organization review.',
        );
      }

      setComposerOpen(false);
      setResubmitTarget(null);
      setParentRevisionId(null);
      setRefreshCounter((c) => c + 1);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save submission.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitDraft = async (submissionId: string) => {
    setBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${submissionId}/submit`, {});
      setNotice('Draft submitted for organization administrator review.');
      setRefreshCounter((c) => c + 1);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to submit draft.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleWithdraw = async (submissionId: string) => {
    setBusyId(submissionId);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/submissions/${submissionId}/withdraw`, {
        reason: 'Withdrawn by submitter',
      });
      setNotice('Submission withdrawn.');
      setRefreshCounter((c) => c + 1);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to withdraw submission.',
      );
    } finally {
      setBusyId(null);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to create and track submissions."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">My Submissions</h1>
          <p className="mt-1 text-sm text-slate-600">
            Create, submit, and track review status for your work in{' '}
            {data?.organizationName ?? 'your organization'}.
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            composerOpen ? setComposerOpen(false) : openNewComposer()
          }
          className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          {composerOpen ? 'Close Form' : 'New Submission'}
        </button>
      </div>

      <WorkflowNotificationStrip refreshTrigger={refreshCounter} />

      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={() => void loadData()} />
      ) : null}

      {capabilities.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {capabilities.map((cap) => (
            <div
              key={cap.submissionType}
              className="bg-white border border-slate-200 rounded-xl p-3.5 text-xs space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  {cap.label}
                </span>
                <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md font-medium">
                  {cap.integrationState === 'active'
                    ? 'Active'
                    : 'Interface Ready'}
                </span>
              </div>
              <p className="text-slate-600">{cap.note}</p>
            </div>
          ))}
        </div>
      ) : null}

      {composerOpen ? (
        <form
          onSubmit={(e) => void handleSaveOrSubmit('submit', e)}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              {resubmitTarget
                ? `Resubmit "${resubmitTarget.title}" (v${resubmitTarget.currentVersion + 1})`
                : parentRevisionId
                  ? `New Revision (linked to #${parentRevisionId})`
                  : 'Create Submission'}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="sub-type"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Submission Type
              </label>
              <select
                id="sub-type"
                disabled={Boolean(resubmitTarget)}
                value={submissionType}
                onChange={(e) => {
                  const next = e.target.value as SubmissionType;
                  setSubmissionType(next);
                  setPayloadJson(DEFAULT_PAYLOADS[next]);
                }}
                className="w-full min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 disabled:opacity-60"
              >
                <option value="validation_report">Validation Report</option>
                <option value="collect_submission">Collect Submission</option>
                <option value="analysis_report">Analysis Report</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="sub-ref"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Source Record Reference (optional)
              </label>
              <input
                id="sub-ref"
                type="text"
                disabled={Boolean(resubmitTarget)}
                value={sourceRecordRef}
                onChange={(e) => setSourceRecordRef(e.target.value)}
                placeholder="e.g. VAL-2026-041"
                className="w-full min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="sub-title"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Title
            </label>
            <input
              id="sub-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter concise submission title..."
              className="w-full min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="sub-summary"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Summary (optional)
            </label>
            <input
              id="sub-summary"
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Brief note for your Organization Admin reviewer..."
              className="w-full min-h-[40px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="sub-payload"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Structured Data Snapshot (JSON)
            </label>
            <textarea
              id="sub-payload"
              rows={5}
              value={payloadJson}
              onChange={(e) => setPayloadJson(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              {resubmitTarget ? 'Resubmit for Review' : 'Submit'}
            </button>
            {!resubmitTarget ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSaveOrSubmit('draft')}
                className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50"
              >
                Save Draft
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setComposerOpen(false);
                setResubmitTarget(null);
              }}
              className="min-h-[40px] px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-3 items-center">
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
          <option value="">All Statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="SUBMITTED">Submitted</option>
          <option value="UNDER_REVIEW">Under Review</option>
          <option value="REJECTED">Rejected</option>
          <option value="FORWARDING">Forwarding</option>
          <option value="FORWARDED">Forwarded</option>
          <option value="FORWARD_FAILED">Forward Failed</option>
          <option value="WITHDRAWN">Withdrawn</option>
        </select>
      </div>

      {loading && !data ? (
        <LoadingState label="Loading your submissions..." rows={3} />
      ) : data && data.items.length === 0 ? (
        <EmptyState
          title="No submissions yet"
          description="Create a validation, collect, or analysis submission to send work to your Organization Admin."
        />
      ) : data ? (
        <div className="space-y-3">
          {data.items.map((item) => {
            const isExpanded = expandedId === item.id;
            const isBusy = busyId === item.id;
            const canWithdraw =
              !item.lockedAfterApproval &&
              (item.status === 'DRAFT' ||
                item.status === 'SUBMITTED' ||
                item.status === 'REJECTED');

            return (
              <div
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-slate-900 truncate">
                        {item.title}
                      </h3>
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
                      <span className="tabular-nums">
                        Updated {new Date(item.updatedAt).toLocaleString()}
                      </span>
                      {item.centralReceiptId ? (
                        <span className="font-mono text-emerald-800">
                          Receipt: {item.centralReceiptId}
                        </span>
                      ) : null}
                    </div>

                    {item.status === 'REJECTED' && item.rejectionReason ? (
                      <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-2.5 py-1.5 mt-1">
                        Rejection reason: {item.rejectionReason}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.status === 'DRAFT' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSubmitDraft(item.id)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
                      >
                        Submit
                      </button>
                    ) : null}

                    {item.status === 'REJECTED' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openResubmitComposer(item)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
                      >
                        Resubmit
                      </button>
                    ) : null}

                    {item.lockedAfterApproval ? (
                      <button
                        type="button"
                        onClick={() => openNewComposer(item)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                      >
                        New Revision
                      </button>
                    ) : null}

                    {canWithdraw ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleWithdraw(item.id)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg disabled:opacity-50"
                      >
                        Withdraw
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
        </div>
      ) : null}
    </div>
  );
}
