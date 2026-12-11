import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Layers,
  Play,
  RefreshCw,
  Trash2,
  UploadCloud,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  CollectLocalDraft,
  CollectSyncLogRecord,
} from '../../shared/types/collect.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  BackgroundJobQueueSummary,
  BackgroundJobRecord,
  BackgroundJobStatus,
  BackgroundJobType,
  OfflineSyncOperation,
  ServerSyncStatusOverview,
} from '../../shared/types/syncJobs.ts';
import type { NavViewId } from '../config/navigation.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import { getDefaultCollectOfflineStore } from '../lib/collectOfflineStore.ts';
import {
  resolveCollectDraftConflict,
  syncSingleDraft,
} from '../lib/collectSyncEngine.ts';

type SyncQueueFilter = 'ALL' | 'PENDING_OR_FAILED' | 'NEEDS_ACTION' | 'SYNCED';
type ActiveSectionTab = 'sync' | 'jobs';

function jobStatusBadgeClass(status: BackgroundJobStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'RUNNING':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'QUEUED':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'FAILED':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'CANCELLED':
      return 'bg-slate-100 text-slate-700 border-slate-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function syncStatusBadgeClass(status: string): string {
  switch (status) {
    case 'SYNCED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'SYNCING':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'REQUIRES_REVIEW':
    case 'CONFLICT':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'FAILED':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    default:
      return 'bg-slate-100 text-slate-800 border-slate-200';
  }
}

export default function SyncJobsView({
  onNavigate,
}: {
  onNavigate?: (view: NavViewId) => void;
}) {
  const {
    apiClient,
    activeOrganizationId,
    principal,
    effectiveRole,
    isOnline,
    isSyncingOfflineQueue,
    offlineSyncProgress,
    triggerOfflineSyncNow,
    refreshOfflineSyncCounts,
  } = usePlatform();

  const isAdmin =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';
  const isSuperAdmin = effectiveRole === 'super_admin';

  const [sectionTab, setSectionTab] = useState<ActiveSectionTab>(
    activeOrganizationId ? 'sync' : 'jobs',
  );

  // Offline Queue State
  const [localDrafts, setLocalDrafts] = useState<CollectLocalDraft[]>([]);
  const [syncOperations, setSyncOperations] = useState<OfflineSyncOperation[]>(
    [],
  );
  const [syncFilter, setSyncFilter] = useState<SyncQueueFilter>('ALL');
  const [serverSyncStatus, setServerSyncStatus] =
    useState<ServerSyncStatusOverview | null>(null);
  const [syncLogs, setSyncLogs] = useState<CollectSyncLogRecord[]>([]);
  const [conflictModalDraft, setConflictModalDraft] =
    useState<CollectLocalDraft | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  // Background Jobs State
  const [jobsPage, setJobsPage] = useState<
    (PaginatedResult<BackgroundJobRecord> & {
      summary?: BackgroundJobQueueSummary;
    }) | null
  >(null);
  const [jobStatusFilter, setJobStatusFilter] = useState<
    BackgroundJobStatus | 'ALL'
  >('ALL');
  const [jobsPageNum, setJobsPageNum] = useState(1);

  // Queue New Job Form State
  const [newJobType, setNewJobType] =
    useState<BackgroundJobType>('report.generate');
  const [newJobPriority, setNewJobPriority] = useState<number>(5);
  const [newReportCategory, setNewReportCategory] = useState<string>(
    'validation_activities',
  );
  const [newExportTitle, setNewExportTitle] = useState<string>(
    'Scheduled Workspace Export',
  );
  const [newExportFormat, setNewExportFormat] = useState<'csv' | 'xlsx' | 'pdf'>(
    'csv',
  );
  const [enqueuingJob, setEnqueuingJob] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadLocalSyncQueue = useCallback(async () => {
    if (!activeOrganizationId) {
      setLocalDrafts([]);
      setSyncOperations([]);
      return;
    }
    const store = getDefaultCollectOfflineStore();
    const [drafts, ops] = await Promise.all([
      store.listDraftsForOrg(activeOrganizationId, principal?.userId),
      store.listSyncOperationsForOrg(activeOrganizationId, principal?.userId),
    ]);
    setLocalDrafts(drafts);
    setSyncOperations(ops);
  }, [activeOrganizationId, principal?.userId]);

  const loadServerSyncAndJobs = useCallback(async () => {
    setError(null);
    await loadLocalSyncQueue();

    if (!isOnline) {
      setLoading(false);
      return;
    }

    try {
      const statusParam =
        jobStatusFilter !== 'ALL'
          ? `&status=${encodeURIComponent(jobStatusFilter)}`
          : '';

      const jobsPromise =
        activeOrganizationId || isSuperAdmin
          ? apiClient.get<
              PaginatedResult<BackgroundJobRecord> & {
                summary?: BackgroundJobQueueSummary;
              }
            >(`/jobs?page=${jobsPageNum}&limit=15${statusParam}`)
          : Promise.resolve(null);

      const syncStatusPromise = activeOrganizationId
        ? apiClient
            .get<ServerSyncStatusOverview>('/sync/status')
            .catch(() => null)
        : Promise.resolve(null);

      const syncLogsPromise = activeOrganizationId
        ? apiClient
            .get<PaginatedResult<CollectSyncLogRecord>>(
              '/sync/logs?page=1&limit=15',
            )
            .catch(() => null)
        : Promise.resolve(null);

      const [jobsRes, statusRes, logsRes] = await Promise.all([
        jobsPromise,
        syncStatusPromise,
        syncLogsPromise,
      ]);

      if (jobsRes) {
        setJobsPage(jobsRes.data);
      }
      if (statusRes) {
        setServerSyncStatus(statusRes.data);
      }
      if (logsRes) {
        setSyncLogs([...logsRes.data.items]);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load server sync & background jobs state.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    activeOrganizationId,
    apiClient,
    isOnline,
    isSuperAdmin,
    jobStatusFilter,
    jobsPageNum,
    loadLocalSyncQueue,
  ]);

  useEffect(() => {
    void loadServerSyncAndJobs();
  }, [loadServerSyncAndJobs]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onQueueUpdate = () => {
      void loadLocalSyncQueue();
    };
    window.addEventListener('m2-offline-queue-updated', onQueueUpdate);
    return () => {
      window.removeEventListener('m2-offline-queue-updated', onQueueUpdate);
    };
  }, [loadLocalSyncQueue]);

  // Poll jobs automatically only while any job is QUEUED or RUNNING
  useEffect(() => {
    if (!isOnline || (!activeOrganizationId && !isSuperAdmin)) {
      return;
    }
    const hasActiveJob =
      jobsPage?.items.some(
        (j) => j.status === 'QUEUED' || j.status === 'RUNNING',
      ) ||
      ((jobsPage?.summary?.queued ?? 0) + (jobsPage?.summary?.running ?? 0) >
        0);
    if (!hasActiveJob) {
      return;
    }

    const timer = setInterval(() => {
      void loadServerSyncAndJobs();
    }, 2500);
    return () => clearInterval(timer);
  }, [
    activeOrganizationId,
    isOnline,
    isSuperAdmin,
    jobsPage,
    loadServerSyncAndJobs,
  ]);

  const handleSyncNow = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await triggerOfflineSyncNow({
        includeFailed: true,
        respectBackoff: false,
      });
      if (res) {
        setNotice(
          `Batch sync finished: ${res.synced} synced, ${res.requiresReview} review needed, ${res.conflicts} conflict(s), ${res.failed} failed.`,
        );
      }
      await loadServerSyncAndJobs();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to execute queue sync.',
      );
    }
  };

  const handleRetrySingleDraft = async (localId: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await syncSingleDraft({ apiClient, localId });
      if (res.status === 'SYNCED') {
        setNotice('Record synced cleanly.');
      } else if (res.status === 'REQUIRES_REVIEW') {
        setError(
          res.message ??
            'Validation failed — open the item in Collect to fix fields.',
        );
      } else {
        setError(res.message ?? 'Retry could not complete.');
      }
      await refreshOfflineSyncCounts();
      await loadServerSyncAndJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed.');
    }
  };

  const handleDiscardLocalItem = async (localId: string) => {
    const store = getDefaultCollectOfflineStore();
    await store.deleteDraft(localId);
    await refreshOfflineSyncCounts();
    await loadLocalSyncQueue();
    setNotice('Removed local queued submission.');
  };

  const handleResolveConflict = async (
    localId: string,
    resolution: 'KEEP_LOCAL_PINNED' | 'UPGRADE_TO_LATEST' | 'DISCARD',
  ) => {
    if (!activeOrganizationId) return;
    setResolvingConflict(true);
    setError(null);
    try {
      const res = await resolveCollectDraftConflict({
        apiClient,
        organizationId: activeOrganizationId,
        localId,
        resolution,
      });
      setNotice(
        res.action === 'DISCARDED'
          ? 'Local conflicting record discarded.'
          : res.action === 'SYNCED'
            ? 'Conflict resolved and record synced cleanly.'
            : res.message ?? 'Conflict state updated.',
      );
      setConflictModalDraft(null);
      await refreshOfflineSyncCounts();
      await loadServerSyncAndJobs();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to resolve conflict.',
      );
    } finally {
      setResolvingConflict(false);
    }
  };

  const handleEnqueueJob = async (event: FormEvent) => {
    event.preventDefault();
    setEnqueuingJob(true);
    setError(null);
    setNotice(null);

    try {
      let payload: Record<string, unknown> = {};
      if (newJobType === 'report.generate') {
        payload = {
          filters: {
            category: newReportCategory,
            preset: 'last_30_days',
            module: 'all',
          },
        };
      } else if (newJobType === 'export.generate') {
        payload = {
          sourceModuleId: 'm2-reporting',
          resourceType: 'unified_report',
          format: newExportFormat,
          title: newExportTitle.trim() || 'Background Workspace Export',
          filters: {
            category: newReportCategory,
            preset: 'last_30_days',
          },
        };
      } else if (newJobType === 'validation.process') {
        payload = {};
      } else if (newJobType === 'submission.forward') {
        payload = { limit: 15 };
      } else if (newJobType === 'collect.sync_batch') {
        payload = { items: [] };
      } else if (newJobType === 'storage.cleanup') {
        payload = {};
      }

      const res = await apiClient.post<{
        job: BackgroundJobRecord;
        deduplicated: boolean;
      }>('/jobs', {
        jobType: newJobType,
        priority: newJobPriority,
        payload,
      });

      setNotice(
        `Background job ${res.data.job.jobCode} (${res.data.job.jobType}) queued.`,
      );
      await loadServerSyncAndJobs();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to enqueue background job.',
      );
    } finally {
      setEnqueuingJob(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{ job: BackgroundJobRecord }>(
        `/jobs/${jobId}/cancel`,
        {},
      );
      setNotice(`Job ${res.data.job.jobCode} updated (${res.data.job.status}).`);
      await loadServerSyncAndJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel job.');
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{ job: BackgroundJobRecord }>(
        `/jobs/${jobId}/retry`,
        {},
      );
      setNotice(`Job ${res.data.job.jobCode} requeued cleanly.`);
      await loadServerSyncAndJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retry job.');
    }
  };

  const handleDownloadJobOutput = async (job: BackgroundJobRecord) => {
    if (!job.outputFileId) return;
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/files/${job.outputFileId}/download`,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download =
        fileName ||
        (typeof job.resultSummary?.outputFileName === 'string'
          ? job.resultSummary.outputFileName
          : `${job.jobCode.toLowerCase()}.dat`);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download job output.',
      );
    }
  };

  if (loading) {
    return (
      <LoadingState
        label="Loading Offline Sync & Background Jobs workspace..."
        rows={4}
      />
    );
  }

  const queuedDrafts = localDrafts.filter((d) => d.syncState !== 'DRAFT');
  const opBySubmissionRef = new Map<string, OfflineSyncOperation>();
  for (const op of syncOperations) {
    opBySubmissionRef.set(op.submissionRef, op);
  }

  const pendingOrFailedCount = queuedDrafts.filter(
    (d) =>
      d.syncState === 'PENDING' ||
      d.syncState === 'SYNCING' ||
      d.syncState === 'FAILED',
  ).length;
  const needsActionCount = queuedDrafts.filter(
    (d) => d.syncState === 'REQUIRES_REVIEW' || d.syncState === 'CONFLICT',
  ).length;
  const syncedLocalCount = queuedDrafts.filter(
    (d) => d.syncState === 'SYNCED',
  ).length;
  const activeJobsCount =
    (jobsPage?.summary?.queued ?? 0) + (jobsPage?.summary?.running ?? 0);

  const filteredLocalItems = queuedDrafts.filter((d) => {
    if (syncFilter === 'PENDING_OR_FAILED') {
      return (
        d.syncState === 'PENDING' ||
        d.syncState === 'SYNCING' ||
        d.syncState === 'FAILED'
      );
    }
    if (syncFilter === 'NEEDS_ACTION') {
      return d.syncState === 'REQUIRES_REVIEW' || d.syncState === 'CONFLICT';
    }
    if (syncFilter === 'SYNCED') {
      return d.syncState === 'SYNCED';
    }
    return true;
  });

  const allowedJobTypes: { id: BackgroundJobType; label: string }[] = [
    { id: 'report.generate', label: 'Generate Unified Report' },
    { id: 'export.generate', label: 'Generate Export File (CSV/XLSX/PDF)' },
    { id: 'validation.process', label: 'Process Pending Validation Queue' },
    { id: 'collect.sync_batch', label: 'Verify Collect Batch Sync' },
    ...(isAdmin
      ? [
          {
            id: 'submission.forward' as BackgroundJobType,
            label: 'Forward Approved Submissions to Central Server',
          },
          {
            id: 'storage.cleanup' as BackgroundJobType,
            label: 'Run Storage & Expired Export Cleanup',
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-xs font-mono text-slate-500">
            MODULE 011 · SYNC & BACKGROUND JOBS
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Offline Synchronization & Job Queue
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Monitor device offline queues, resolve sync reviews or conflicts cleanly, and track durable background jobs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className={`min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-xs font-semibold ${
              isOnline
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : 'bg-amber-50 text-amber-900 border-amber-200'
            }`}
          >
            {isOnline ? (
              <Wifi className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            ) : (
              <WifiOff className="w-4 h-4 text-amber-700" aria-hidden="true" />
            )}
            <span>{isOnline ? 'Online · Server Reachable' : 'Offline Mode'}</span>
          </div>

          <button
            type="button"
            disabled={!isOnline}
            onClick={() => void loadServerSyncAndJobs()}
            className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      {/* Summary Metric Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Pending Sync</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
            {pendingOrFailedCount}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Waiting or scheduled retry on this device
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">
            Requires Review / Conflicts
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">
            {needsActionCount}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Validation or version resolution required
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">
            Synced (Local / Server)
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
            {syncedLocalCount}
            {serverSyncStatus
              ? ` / ${serverSyncStatus.counts.syncedCount}`
              : ''}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Confirmed server receipts preserved
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">
            Active Background Jobs
          </p>
          <p className="mt-1 text-2xl font-bold text-blue-700 tabular-nums">
            {activeJobsCount}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {jobsPage?.summary?.completed ?? 0} completed ·{' '}
            {jobsPage?.summary?.failed ?? 0} failed
          </p>
        </div>
      </section>

      {/* Primary Section Tabs */}
      <nav
        aria-label="Sync and Jobs sections"
        className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-slate-200"
      >
        <button
          type="button"
          onClick={() => setSectionTab('sync')}
          className={`min-h-[42px] inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 ${
            sectionTab === 'sync'
              ? 'bg-blue-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <UploadCloud className="w-4 h-4" aria-hidden="true" />
          <span>
            Offline Sync Queue ({pendingOrFailedCount + needsActionCount})
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSectionTab('jobs')}
          className={`min-h-[42px] inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 ${
            sectionTab === 'jobs'
              ? 'bg-blue-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Layers className="w-4 h-4" aria-hidden="true" />
          <span>Background Jobs ({jobsPage?.total ?? 0})</span>
        </button>
      </nav>

      {/* Section 1: Offline Sync Queue */}
      {sectionTab === 'sync' ? (
        !activeOrganizationId ? (
          <EmptyState
            title="Select an organization workspace"
            description="Choose an organization in the sidebar to view and synchronize its offline queue."
          />
        ) : (
          <div className="space-y-6">
            <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Durable Local Synchronization Queue
                </h2>
                <p className="text-xs text-slate-600 max-w-2xl">
                  Queued offline records retain pinned form versions, repeat groups, and encrypted answers locally until acknowledged by the server. Approved forwarding remains enforced by your Organization Admin.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {(
                    [
                      ['ALL', `All (${queuedDrafts.length})`],
                      [
                        'PENDING_OR_FAILED',
                        `Pending / Retry (${pendingOrFailedCount})`,
                      ],
                      ['NEEDS_ACTION', `Review / Conflicts (${needsActionCount})`],
                      ['SYNCED', `Synced (${syncedLocalCount})`],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSyncFilter(id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                        syncFilter === id
                          ? 'bg-blue-50 text-blue-800 border-blue-300'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:items-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={
                    !isOnline ||
                    isSyncingOfflineQueue ||
                    pendingOrFailedCount === 0
                  }
                  onClick={() => void handleSyncNow()}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap disabled:opacity-50"
                >
                  <UploadCloud className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isSyncingOfflineQueue ? 'Syncing Batch...' : 'Sync Now'}
                  </span>
                </button>

                {isSyncingOfflineQueue &&
                offlineSyncProgress &&
                offlineSyncProgress.total > 0 ? (
                  <div className="w-full sm:w-60 space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-600">
                      <span>
                        {offlineSyncProgress.completed}/
                        {offlineSyncProgress.total} items
                      </span>
                      <span>{offlineSyncProgress.percent}%</span>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-700 transition-all duration-200"
                        style={{ width: `${offlineSyncProgress.percent}%` }}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            {/* Queued Items List */}
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Queued Operations on This Device
                </h3>
                {onNavigate ? (
                  <button
                    type="button"
                    onClick={() => onNavigate('collect')}
                    className="text-xs font-semibold text-blue-700 hover:text-blue-800 inline-flex items-center gap-1"
                  >
                    <span>Open Collect Workspace</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </div>

              {filteredLocalItems.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No queued operations match this filter"
                    description="Create and submit records in M2 Collect while offline or online to monitor them here."
                  />
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {filteredLocalItems.map((item) => {
                    const op = opBySubmissionRef.get(item.clientSubmissionId);
                    const valErrors = op?.validationErrors ?? [];
                    return (
                      <div
                        key={item.localId}
                        className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {item.title}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-mono font-semibold ${syncStatusBadgeClass(
                                item.syncState,
                              )}`}
                            >
                              {item.syncState}
                            </span>
                          </div>

                          <p className="text-xs font-mono text-slate-500 break-all">
                            {op ? `${op.operationId} · ${op.operationType} · ` : ''}
                            {item.formCode} v{item.formVersionNumber} · Retries:{' '}
                            {item.retryCount}
                            {item.nextRetryAt
                              ? ` · Next Retry: ${new Date(
                                  item.nextRetryAt,
                                ).toLocaleTimeString()}`
                              : ''}
                          </p>

                          {item.lastError ? (
                            <p
                              className={`text-xs ${
                                item.syncState === 'REQUIRES_REVIEW' ||
                                item.syncState === 'CONFLICT'
                                  ? 'text-amber-800'
                                  : 'text-rose-700'
                              }`}
                            >
                              {item.lastError}
                            </p>
                          ) : null}

                          {item.syncState === 'REQUIRES_REVIEW' &&
                          valErrors.length > 0 ? (
                            <ul className="mt-1 space-y-0.5 text-xs text-amber-900 list-disc pl-4">
                              {valErrors.slice(0, 4).map((ve, idx) => (
                                <li key={`${ve.path}-${idx}`}>
                                  <span className="font-semibold">
                                    {ve.label || ve.fieldName}:
                                  </span>{' '}
                                  {ve.message}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {item.syncState === 'CONFLICT' ? (
                            <button
                              type="button"
                              onClick={() => setConflictModalDraft(item)}
                              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Resolve Conflict</span>
                            </button>
                          ) : null}

                          {item.syncState === 'REQUIRES_REVIEW' && onNavigate ? (
                            <button
                              type="button"
                              onClick={() => onNavigate('collect')}
                              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Edit in Collect</span>
                            </button>
                          ) : null}

                          {(item.syncState === 'PENDING' ||
                            item.syncState === 'FAILED') && (
                            <button
                              type="button"
                              disabled={!isOnline}
                              onClick={() =>
                                void handleRetrySingleDraft(item.localId)
                              }
                              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>Retry Now</span>
                            </button>
                          )}

                          {item.syncState !== 'SYNCING' ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDiscardLocalItem(item.localId)
                              }
                              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                              title="Remove from local list"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Server Sync Audit Logs */}
            {syncLogs.length > 0 ? (
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Server Synchronization Audit Trail
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 font-medium">Outcome</th>
                        <th className="px-4 py-3 font-medium">Operation ID</th>
                        <th className="px-4 py-3 font-medium">Attempt</th>
                        <th className="px-4 py-3 font-medium">Details</th>
                        <th className="px-4 py-3 font-medium">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {syncLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                            {log.outcome}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-600">
                            {log.operationId ?? log.clientSubmissionId}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums">
                            #{log.attemptNumber}
                          </td>
                          <td className="px-4 py-3 text-slate-600 max-w-md truncate">
                            {log.conflictReason ||
                              log.errorMessage ||
                              `Record #${log.recordId ?? '—'}`}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </div>
        )
      ) : (
        /* Section 2: Background Jobs Monitor */
        <div className="space-y-6">
          {/* Enqueue Background Job Panel */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Queue New Background Job
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Jobs persist in PostgreSQL, run asynchronously under bounded concurrency, and survive restarts cleanly.
              </p>
            </div>

            <form
              onSubmit={(e) => void handleEnqueueJob(e)}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end"
            >
              <div>
                <label
                  htmlFor="job-type-select"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Workload Type
                </label>
                <select
                  id="job-type-select"
                  value={newJobType}
                  onChange={(e) =>
                    setNewJobType(e.target.value as BackgroundJobType)
                  }
                  className="w-full min-h-[42px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                >
                  {allowedJobTypes.map((jt) => (
                    <option key={jt.id} value={jt.id}>
                      {jt.label}
                    </option>
                  ))}
                </select>
              </div>

              {(newJobType === 'report.generate' ||
                newJobType === 'export.generate') && (
                <div>
                  <label
                    htmlFor="job-report-cat"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Report Category
                  </label>
                  <select
                    id="job-report-cat"
                    value={newReportCategory}
                    onChange={(e) => setNewReportCategory(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                  >
                    <option value="validation_activities">
                      Validation Activities
                    </option>
                    <option value="collect_submissions">
                      Collect Submissions
                    </option>
                    <option value="analysis_summaries">
                      Analysis Summaries
                    </option>
                    <option value="approval_workflows">
                      Approval Workflows
                    </option>
                  </select>
                </div>
              )}

              {newJobType === 'export.generate' ? (
                <>
                  <div>
                    <label
                      htmlFor="job-export-title"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Export Title
                    </label>
                    <input
                      id="job-export-title"
                      type="text"
                      value={newExportTitle}
                      onChange={(e) => setNewExportTitle(e.target.value)}
                      className="w-full min-h-[42px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="job-export-fmt"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Format
                    </label>
                    <select
                      id="job-export-fmt"
                      value={newExportFormat}
                      onChange={(e) =>
                        setNewExportFormat(
                          e.target.value as 'csv' | 'xlsx' | 'pdf',
                        )
                      }
                      className="w-full min-h-[42px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                    >
                      <option value="csv">CSV</option>
                      <option value="xlsx">Excel (XLSX)</option>
                      <option value="pdf">PDF</option>
                    </select>
                  </div>
                </>
              ) : (
                <div>
                  <label
                    htmlFor="job-priority-select"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Priority (1–10)
                  </label>
                  <select
                    id="job-priority-select"
                    value={newJobPriority}
                    onChange={(e) => setNewJobPriority(Number(e.target.value))}
                    className="w-full min-h-[42px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                  >
                    <option value={8}>8 — High</option>
                    <option value={5}>5 — Standard</option>
                    <option value={2}>2 — Low</option>
                  </select>
                </div>
              )}

              <div>
                <button
                  type="submit"
                  disabled={!isOnline || enqueuingJob}
                  className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{enqueuingJob ? 'Queueing...' : 'Queue Job'}</span>
                </button>
              </div>
            </form>
          </section>

          {/* Job List & Filters */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Background Job Queue & History
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    'ALL',
                    'QUEUED',
                    'RUNNING',
                    'COMPLETED',
                    'FAILED',
                    'CANCELLED',
                  ] as const
                ).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      setJobStatusFilter(st);
                      setJobsPageNum(1);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                      jobStatusFilter === st
                        ? 'bg-blue-50 text-blue-800 border-blue-300'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {!jobsPage || jobsPage.items.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="No background jobs found"
                  description="Trigger a background report, export, validation, or maintenance job above to track its lifecycle."
                />
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {jobsPage.items.map((job) => (
                  <div
                    key={job.id}
                    className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="space-y-2 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          {job.jobCode}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">
                          {job.jobType}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded border text-[11px] font-mono font-semibold ${jobStatusBadgeClass(
                            job.status,
                          )}`}
                        >
                          {job.status}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500">
                          P{job.priority} · Retries {job.retryCount}/
                          {job.maxRetries}
                        </span>
                      </div>

                      {/* Progress Bar */}
                      <div className="max-w-md space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-600">
                          <span className="truncate">
                            {job.progressMessage ||
                              (job.status === 'QUEUED'
                                ? 'Waiting in durable queue'
                                : job.status)}
                          </span>
                          <span className="font-mono tabular-nums ml-2 shrink-0">
                            {job.progressPercent}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${
                              job.status === 'FAILED'
                                ? 'bg-rose-600'
                                : job.status === 'COMPLETED'
                                  ? 'bg-emerald-600'
                                  : job.status === 'CANCELLED'
                                    ? 'bg-slate-400'
                                    : 'bg-blue-700'
                            }`}
                            style={{
                              width: `${Math.max(
                                4,
                                Math.min(100, job.progressPercent),
                              )}%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" aria-hidden="true" />
                          {new Date(job.createdAt).toLocaleString()}
                        </span>
                        {job.createdByDisplayName || job.createdByEmail ? (
                          <span>
                            By:{' '}
                            {job.createdByDisplayName || job.createdByEmail}
                          </span>
                        ) : null}
                        {job.organizationName ? (
                          <span>Org: {job.organizationName}</span>
                        ) : null}
                      </div>

                      {job.errorMessage ? (
                        <p className="text-xs text-rose-700">
                          {job.errorMessage}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {job.status === 'COMPLETED' && job.outputFileId ? (
                        <button
                          type="button"
                          onClick={() => void handleDownloadJobOutput(job)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download Output</span>
                        </button>
                      ) : null}

                      {job.status === 'COMPLETED' &&
                      job.resultRefType === 'report_run' &&
                      onNavigate ? (
                        <button
                          type="button"
                          onClick={() => onNavigate('reports')}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                          <span>Open Reports</span>
                        </button>
                      ) : null}

                      {(job.status === 'QUEUED' || job.status === 'RUNNING') &&
                      !job.cancellationRequested ? (
                        <button
                          type="button"
                          disabled={!isOnline}
                          onClick={() => void handleCancelJob(job.id)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-white text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          <span>Cancel</span>
                        </button>
                      ) : null}

                      {(job.status === 'FAILED' ||
                        job.status === 'CANCELLED') && (
                        <button
                          type="button"
                          disabled={!isOnline}
                          onClick={() => void handleRetryJob(job.id)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Retry Job</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {jobsPage && jobsPage.totalPages > 1 ? (
              <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Page {jobsPage.page} of {jobsPage.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={jobsPageNum <= 1}
                    onClick={() => setJobsPageNum((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded border border-slate-200 disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={jobsPageNum >= jobsPage.totalPages}
                    onClick={() =>
                      setJobsPageNum((p) =>
                        Math.min(jobsPage.totalPages, p + 1),
                      )
                    }
                    className="px-3 py-1 rounded border border-slate-200 disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      )}

      {/* Conflict Resolution Modal */}
      {conflictModalDraft ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Resolve Collect Sync Conflict"
        >
          <div className="w-full max-w-2xl rounded-xl bg-white border border-slate-200 p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Sync Conflict — {conflictModalDraft.title}
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  {conflictModalDraft.conflictDetails?.reason ??
                    conflictModalDraft.lastError}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConflictModalDraft(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 space-y-2">
                <p className="font-semibold text-slate-900">
                  Local Version (v{conflictModalDraft.formVersionNumber})
                </p>
                <pre className="max-h-44 overflow-auto font-mono text-[11px] text-slate-700 whitespace-pre-wrap">
                  {JSON.stringify(conflictModalDraft.rootAnswers, null, 2)}
                </pre>
              </div>
              <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 space-y-2">
                <p className="font-semibold text-slate-900">
                  Server State (v
                  {conflictModalDraft.conflictDetails?.serverFormVersionNumber ??
                    conflictModalDraft.latestKnownVersionNumber}
                  )
                </p>
                <pre className="max-h-44 overflow-auto font-mono text-[11px] text-slate-700 whitespace-pre-wrap">
                  {conflictModalDraft.conflictDetails?.existingServerAnswers
                    ? JSON.stringify(
                        conflictModalDraft.conflictDetails.existingServerAnswers,
                        null,
                        2,
                      )
                    : 'Form version changed on server while this record was queued offline.'}
                </pre>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={resolvingConflict}
                onClick={() =>
                  void handleResolveConflict(
                    conflictModalDraft.localId,
                    'DISCARD',
                  )
                }
                className="min-h-[40px] px-3.5 rounded-lg border border-rose-200 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                Discard Local
              </button>
              <button
                type="button"
                disabled={resolvingConflict || !isOnline}
                onClick={() =>
                  void handleResolveConflict(
                    conflictModalDraft.localId,
                    'KEEP_LOCAL_PINNED',
                  )
                }
                className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Submit Using Pinned v{conflictModalDraft.formVersionNumber}
              </button>
              <button
                type="button"
                disabled={resolvingConflict || !isOnline}
                onClick={() =>
                  void handleResolveConflict(
                    conflictModalDraft.localId,
                    'UPGRADE_TO_LATEST',
                  )
                }
                className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800"
              >
                Upgrade to Latest & Sync
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
