import {
  CloudDownload,
  ClipboardList,
  Database,
  RefreshCw,
  Settings2,
  UploadCloud,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  CollectCachedFormVersion,
  CollectFormRecord,
  CollectFormSourceRecord,
  CollectLocalDraft,
  CollectSubmissionRecord,
  CollectSyncLogRecord,
} from '../../shared/types/collect.ts';
import type { OfflineSyncOperation } from '../../shared/types/syncJobs.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import { CollectFormRenderer } from '../components/collect/CollectFormRenderer.tsx';
import { CollectRecordsPanel } from '../components/collect/CollectRecordsPanel.tsx';
import { DraftsUpdatePanel } from '../components/collect/DraftsUpdatePanel.tsx';
import { FormsManagerPanel } from '../components/collect/FormsManagerPanel.tsx';
import { SyncQueuePanel } from '../components/collect/SyncQueuePanel.tsx';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import { getDefaultCollectOfflineStore } from '../lib/collectOfflineStore.ts';
import {
  checkAndDownloadFormUpdates,
  createNewLocalDraft,
  downloadAndCacheFormVersion,
  enqueueDraftForOfflineSync,
  resolveCollectDraftConflict,
  syncSingleDraft,
  upgradePinnedDraftToLatestVersion,
  type ManualUpdateResult,
} from '../lib/collectSyncEngine.ts';

type CollectTab =
  | 'capture'
  | 'offline'
  | 'queue'
  | 'records'
  | 'manage';

export default function CollectView() {
  const {
    apiClient,
    activeOrganizationId,
    principal,
    effectiveRole,
    isOnline,
    isSyncingOfflineQueue,
    offlineSyncProgress,
    triggerOfflineSyncNow,
  } = usePlatform();
  const isAdmin =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const [activeTab, setActiveTab] = useState<CollectTab>('capture');
  const [forms, setForms] = useState<CollectFormRecord[]>([]);
  const [sources, setSources] = useState<CollectFormSourceRecord[]>([]);
  const [cachedForms, setCachedForms] = useState<CollectCachedFormVersion[]>(
    [],
  );
  const [drafts, setDrafts] = useState<CollectLocalDraft[]>([]);
  const [syncOperations, setSyncOperations] = useState<OfflineSyncOperation[]>(
    [],
  );
  const [recordsPage, setRecordsPage] =
    useState<PaginatedResult<CollectSubmissionRecord> | null>(null);
  const [syncLogs, setSyncLogs] = useState<CollectSyncLogRecord[]>([]);

  const [recordsFormFilter, setRecordsFormFilter] = useState('');
  const [recordsPageNum, setRecordsPageNum] = useState(1);

  const [activeCapture, setActiveCapture] = useState<{
    cachedForm: CollectCachedFormVersion;
    draft: CollectLocalDraft;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [lastUpdateResult, setLastUpdateResult] =
    useState<ManualUpdateResult | null>(null);

  const refreshLocalOfflineData = useCallback(async () => {
    if (!activeOrganizationId) {
      setCachedForms([]);
      setDrafts([]);
      setSyncOperations([]);
      return;
    }
    const store = getDefaultCollectOfflineStore();
    const [cached, localDrafts, ops] = await Promise.all([
      store.listCachedFormsForOrg(activeOrganizationId),
      store.listDraftsForOrg(activeOrganizationId, principal?.userId),
      store.listSyncOperationsForOrg(activeOrganizationId, principal?.userId),
    ]);
    setCachedForms(cached);
    setDrafts(localDrafts);
    setSyncOperations(ops);
  }, [activeOrganizationId, principal?.userId]);

  const loadWorkspaceData = useCallback(async () => {
    if (!activeOrganizationId) {
      setLoading(false);
      return;
    }
    setError(null);
    await refreshLocalOfflineData();

    if (!isOnline) {
      setLoading(false);
      return;
    }

    try {
      const formFilterParam = recordsFormFilter
        ? `&formId=${encodeURIComponent(recordsFormFilter)}`
        : '';

      const [formsRes, recordsRes, logsRes, sourcesRes] = await Promise.all([
        apiClient.get<{ items: CollectFormRecord[] }>(
          `/collect/forms${isAdmin ? '?includeDisabled=true' : ''}`,
        ),
        apiClient.get<PaginatedResult<CollectSubmissionRecord>>(
          `/collect/records?page=${recordsPageNum}&limit=15${formFilterParam}`,
        ),
        apiClient.get<PaginatedResult<CollectSyncLogRecord>>(
          '/collect/sync-logs?page=1&limit=20',
        ),
        isAdmin
          ? apiClient.get<{ items: CollectFormSourceRecord[] }>('/collect/sources')
          : Promise.resolve(null),
      ]);

      setForms(formsRes.data.items);
      setRecordsPage(recordsRes.data);
      setSyncLogs([...logsRes.data.items]);
      if (sourcesRes) {
        setSources(sourcesRes.data.items);
      }
    } catch (err) {
      // Do not block offline field collection if the network request fails temporarily
      setError(
        err instanceof Error
          ? err.message
          : 'Network unavailable — showing cached offline forms and drafts.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    activeOrganizationId,
    apiClient,
    isAdmin,
    isOnline,
    recordsFormFilter,
    recordsPageNum,
    refreshLocalOfflineData,
  ]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onQueueUpdate = () => {
      void refreshLocalOfflineData();
    };
    window.addEventListener('m2-offline-queue-updated', onQueueUpdate);
    return () => {
      window.removeEventListener('m2-offline-queue-updated', onQueueUpdate);
    };
  }, [refreshLocalOfflineData]);

  const handleDownloadFormOffline = async (formId: string) => {
    if (!activeOrganizationId) return;
    setError(null);
    try {
      const cached = await downloadAndCacheFormVersion({
        apiClient,
        organizationId: activeOrganizationId,
        formId,
      });
      setNotice(
        `Downloaded "${cached.title}" v${cached.versionNumber} for offline capture.`,
      );
      await refreshLocalOfflineData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to cache form offline.',
      );
    }
  };

  const handleOpenFormToFill = async (formId: string) => {
    if (!activeOrganizationId || !principal) return;
    setError(null);
    const store = getDefaultCollectOfflineStore();
    try {
      let cached = await store.getLatestCachedFormForForm(
        activeOrganizationId,
        formId,
      );
      if (!cached && isOnline) {
        cached = await downloadAndCacheFormVersion({
          apiClient,
          store,
          organizationId: activeOrganizationId,
          formId,
        });
      }
      if (!cached) {
        throw new Error(
          'Form package is not cached locally yet. Download it while online first.',
        );
      }
      const draft = createNewLocalDraft({
        organizationId: activeOrganizationId,
        userId: principal.userId,
        form: cached,
      });
      setActiveCapture({ cachedForm: cached, draft });
      setActiveTab('capture');
      await refreshLocalOfflineData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open form.');
    }
  };

  const handleResumeDraft = async (draft: CollectLocalDraft) => {
    if (!activeOrganizationId) return;
    setError(null);
    const store = getDefaultCollectOfflineStore();
    try {
      let cached = await store.getCachedForm(
        `${activeOrganizationId}:${draft.formId}:${draft.formVersionId}`,
      );
      if (!cached && isOnline) {
        cached = await downloadAndCacheFormVersion({
          apiClient,
          store,
          organizationId: activeOrganizationId,
          formId: draft.formId,
          versionId: draft.formVersionId,
        });
      }
      if (!cached) {
        throw new Error(
          `Pinned version v${draft.formVersionNumber} is missing from offline cache.`,
        );
      }
      setActiveCapture({ cachedForm: cached, draft });
      setActiveTab('capture');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume draft.');
    }
  };

  const handleManualUpdateCheck = async () => {
    if (!activeOrganizationId) return;
    setError(null);
    setCheckingUpdates(true);
    try {
      const result = await checkAndDownloadFormUpdates({
        apiClient,
        organizationId: activeOrganizationId,
        userId: principal?.userId,
      });
      setLastUpdateResult(result);
      setNotice(
        result.downloadedCount > 0
          ? `Downloaded ${result.downloadedCount} updated form(s). Active drafts remained pinned safely.`
          : 'All offline forms are up to date.',
      );
      await loadWorkspaceData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to check form updates.',
      );
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleSyncAllQueued = async () => {
    if (!activeOrganizationId) return;
    setError(null);
    setSyncingAll(true);
    try {
      const res = await triggerOfflineSyncNow({
        includeFailed: true,
        respectBackoff: false,
      });
      if (res) {
        setNotice(
          `Processed ${res.processed} queued item(s): ${res.synced} synced, ${res.requiresReview} review needed, ${res.conflicts} conflict(s), ${res.failed} failed.`,
        );
      }
      await loadWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Queue sync encountered an error.');
    } finally {
      setSyncingAll(false);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No active organization selected"
        description="Select an organization workspace in the sidebar to access M2 Collect."
      />
    );
  }

  if (loading && forms.length === 0 && cachedForms.length === 0) {
    return <LoadingState label="Loading M2 Collect workspace..." rows={3} />;
  }

  const queueDrafts = drafts.filter((d) => d.syncState !== 'DRAFT');
  const waitingCount = drafts.filter(
    (d) =>
      d.syncState === 'PENDING' ||
      d.syncState === 'FAILED' ||
      d.syncState === 'REQUIRES_REVIEW' ||
      d.syncState === 'CONFLICT',
  ).length;
  const activeFormsList = forms.filter((f) => f.status === 'ACTIVE');

  // Latest cached version per form for offline fallback list
  const latestOfflineForms = Array.from(
    cachedForms.reduce((map, cf) => {
      const prev = map.get(cf.formId);
      if (!prev || cf.versionNumber > prev.versionNumber) {
        map.set(cf.formId, cf);
      }
      return map;
    }, new Map<string, CollectCachedFormVersion>()).values(),
  );

  return (
    <div className="space-y-6">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-xs font-mono text-slate-500">MODULE 008 · M2 COLLECT</p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Field Data Collection
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Capture offline-resilient records with nested repeats, GPS, and attachments, then sync to Organization Admin approval and exports.
          </p>
        </div>

        <button
          type="button"
          disabled={!isOnline || checkingUpdates}
          onClick={() => void handleManualUpdateCheck()}
          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw
            className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`}
          />
          <span>Update Forms</span>
        </button>
      </section>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      {/* Navigation Tabs */}
      <nav
        aria-label="M2 Collect sections"
        className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-slate-200"
      >
        <button
          type="button"
          onClick={() => setActiveTab('capture')}
          className={`min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            activeTab === 'capture'
              ? 'bg-blue-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <ClipboardList className="w-4 h-4" />
          <span>Capture & Forms</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('offline')}
          className={`min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            activeTab === 'offline'
              ? 'bg-blue-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <CloudDownload className="w-4 h-4" />
          <span>
            Offline & Drafts ({drafts.filter((d) => d.syncState === 'DRAFT').length})
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('queue')}
          className={`min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            activeTab === 'queue'
              ? 'bg-blue-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <UploadCloud className="w-4 h-4" />
          <span>Sync Queue ({waitingCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('records')}
          className={`min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
            activeTab === 'records'
              ? 'bg-blue-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Database className="w-4 h-4" />
          <span>Records & Submit</span>
        </button>

        {isAdmin ? (
          <button
            type="button"
            onClick={() => setActiveTab('manage')}
            className={`min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'manage'
                ? 'bg-blue-700 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Settings2 className="w-4 h-4" />
            <span>Manage Forms & Sources</span>
          </button>
        ) : null}
      </nav>

      {/* Tab Content */}
      {activeTab === 'capture' ? (
        activeCapture ? (
          <CollectFormRenderer
            cachedForm={activeCapture.cachedForm}
            initialDraft={activeCapture.draft}
            organizationId={activeOrganizationId}
            userId={principal?.userId ?? '0'}
            onSaveDraft={async (draft) => {
              const store = getDefaultCollectOfflineStore();
              await store.putDraft(draft);
              setActiveCapture((prev) => (prev ? { ...prev, draft } : null));
              await refreshLocalOfflineData();
            }}
            onQueueAndSync={async (draft) => {
              const store = getDefaultCollectOfflineStore();
              const { draft: queuedDraft } = await enqueueDraftForOfflineSync({
                store,
                draft,
              });
              setActiveCapture(null);

              if (isOnline) {
                const syncRes = await syncSingleDraft({
                  apiClient,
                  store,
                  localId: queuedDraft.localId,
                });
                if (syncRes.status === 'SYNCED') {
                  setNotice(
                    `Record synced cleanly (${syncRes.record?.recordCode ?? 'saved'}).`,
                  );
                } else if (syncRes.status === 'REQUIRES_REVIEW') {
                  setError(
                    syncRes.message ??
                      'Validation failed on one or more fields. Review and fix the record in the Sync Queue tab.',
                  );
                  setActiveTab('queue');
                } else if (syncRes.status === 'CONFLICT') {
                  setError(
                    syncRes.message ??
                      'Sync conflict detected. Resolve it in the Sync Queue tab.',
                  );
                  setActiveTab('queue');
                } else {
                  setNotice(
                    'Queued in Sync Queue for automatic retry (server temporarily unreachable).',
                  );
                  setActiveTab('queue');
                }
                await loadWorkspaceData();
              } else {
                setNotice(
                  'Saved to Offline Sync Queue. It will upload automatically when back online.',
                );
                await refreshLocalOfflineData();
                setActiveTab('queue');
              }
            }}
            onCancel={() => setActiveCapture(null)}
          />
        ) : (
          <div className="space-y-5">
            {activeFormsList.length === 0 && latestOfflineForms.length === 0 ? (
              <EmptyState
                title="No forms assigned yet"
                description={
                  isAdmin
                    ? 'Switch to "Manage Forms & Sources" to build an internal form or import from ODK, Kobo, XLSForm, or Google Forms.'
                    : 'Ask your Organization Admin to assign a collection form to your account.'
                }
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(isOnline && activeFormsList.length > 0
                  ? activeFormsList
                  : latestOfflineForms.map((cf) => ({
                      id: cf.formId,
                      formCode: cf.formCode,
                      title: cf.title,
                      description: cf.description,
                      sourceType: cf.sourceType,
                      currentVersionNumber: cf.versionNumber,
                    }))
                ).map((item) => {
                  const isCached = latestOfflineForms.some(
                    (c) => c.formId === item.id,
                  );
                  return (
                    <div
                      key={item.id}
                      className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                    >
                      <div>
                        <p className="text-xs font-mono text-slate-500">
                          {item.formCode} · v{item.currentVersionNumber} ·{' '}
                          {item.sourceType.toUpperCase()}
                        </p>
                        <h3 className="mt-1 text-base font-semibold text-slate-900">
                          {item.title}
                        </h3>
                        {item.description ? (
                          <p className="mt-1 text-xs text-slate-600 line-clamp-2">
                            {item.description}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                        <span className="text-xs font-medium text-slate-600">
                          {isCached ? 'Cached Offline' : 'Online Only'}
                        </span>
                        <div className="flex items-center gap-2">
                          {isOnline ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDownloadFormOffline(item.id)
                              }
                              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Cache Offline
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void handleOpenFormToFill(item.id)}
                            className="min-h-[38px] px-4 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white"
                          >
                            Start Entry
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )
      ) : activeTab === 'offline' ? (
        <DraftsUpdatePanel
          cachedForms={cachedForms}
          drafts={drafts}
          lastUpdateResult={lastUpdateResult}
          checkingUpdates={checkingUpdates}
          isOnline={isOnline}
          onManualUpdateCheck={handleManualUpdateCheck}
          onResumeDraft={(draft) => void handleResumeDraft(draft)}
          onUpgradeDraft={async (draft) => {
            const res = await upgradePinnedDraftToLatestVersion({
              organizationId: activeOrganizationId,
              localId: draft.localId,
            });
            setNotice(
              `Upgraded "${res.draft.title}" to v${res.draft.formVersionNumber} (${res.preservedFieldCount} answer(s) preserved).`,
            );
            await refreshLocalOfflineData();
          }}
          onDiscardDraft={async (localId) => {
            await getDefaultCollectOfflineStore().deleteDraft(localId);
            await refreshLocalOfflineData();
          }}
        />
      ) : activeTab === 'queue' ? (
        <SyncQueuePanel
          queueDrafts={queueDrafts}
          syncOperations={syncOperations}
          syncLogs={syncLogs}
          isOnline={isOnline}
          syncingAll={syncingAll || isSyncingOfflineQueue}
          syncProgress={offlineSyncProgress}
          onSyncAll={handleSyncAllQueued}
          onRetrySingle={async (localId) => {
            const res = await syncSingleDraft({ apiClient, localId });
            if (res.status === 'SYNCED') {
              setNotice('Queued record synced cleanly.');
            } else if (res.status === 'REQUIRES_REVIEW') {
              setError(res.message ?? 'Validation failed — edit & fix fields before retrying.');
            } else {
              setNotice(res.message ?? 'Retry could not finish yet.');
            }
            await loadWorkspaceData();
          }}
          onEditDraft={(draft) => void handleResumeDraft(draft)}
          onResolveConflict={async (localId, resolution) => {
            const res = await resolveCollectDraftConflict({
              apiClient,
              organizationId: activeOrganizationId,
              localId,
              resolution,
            });
            setNotice(
              res.action === 'DISCARDED'
                ? 'Conflicting local item discarded.'
                : res.action === 'SYNCED'
                  ? 'Conflict resolved and record synced cleanly.'
                  : res.message ?? 'Conflict updated.',
            );
            await loadWorkspaceData();
          }}
          onDiscardDraft={async (localId) => {
            await getDefaultCollectOfflineStore().deleteDraft(localId);
            await refreshLocalOfflineData();
          }}
        />
      ) : activeTab === 'records' ? (
        <CollectRecordsPanel
          recordsPage={recordsPage}
          forms={forms}
          selectedFormFilter={recordsFormFilter}
          onChangeFormFilter={(val) => {
            setRecordsFormFilter(val);
            setRecordsPageNum(1);
          }}
          page={recordsPageNum}
          onChangePage={(nextPage) => setRecordsPageNum(nextPage)}
          onReload={loadWorkspaceData}
        />
      ) : activeTab === 'manage' && isAdmin ? (
        <FormsManagerPanel
          forms={forms}
          sources={sources}
          onReload={loadWorkspaceData}
          onDownloadOffline={handleDownloadFormOffline}
          onOpenCollectForm={handleOpenFormToFill}
        />
      ) : null}
    </div>
  );
}
