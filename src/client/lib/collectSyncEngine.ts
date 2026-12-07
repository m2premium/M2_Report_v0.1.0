import { M2ApiClient, M2ApiClientError } from '../../shared/api/client.ts';
import { migrateDraftAnswersToVersion } from '../../shared/collect/formEngine.ts';
import type {
  CollectAttachmentRef,
  CollectCachedFormVersion,
  CollectConflictDetails,
  CollectFormRecord,
  CollectFormUpdateCheckItem,
  CollectFormVersionRecord,
  CollectLocalDraft,
  CollectSubmissionRecord,
} from '../../shared/types/collect.ts';
import type { StoredFileRecord } from '../../shared/types/tenant.ts';
import {
  buildCollectFormCacheKey,
  getDefaultCollectOfflineStore,
  type CollectOfflineStorageBackend,
} from './collectOfflineStore.ts';

export interface SyncRecordServerResponse {
  readonly outcome: 'SYNCED' | 'DEDUPLICATED' | 'CONFLICT' | 'VALIDATION_FAILED';
  readonly record?: CollectSubmissionRecord;
  readonly conflictDetails?: CollectConflictDetails;
  readonly validationErrors?: Array<{
    path: string;
    fieldName: string;
    label: string;
    repeatEntryKey: string | null;
    message: string;
  }>;
}

export interface ManualUpdateResult {
  readonly checkedAt: string;
  readonly updates: CollectFormUpdateCheckItem[];
  readonly downloadedFormIds: string[];
  readonly downloadedCount: number;
  readonly pinnedDraftCount: number;
}

export interface SyncQueueBatchResult {
  readonly processed: number;
  readonly synced: number;
  readonly failed: number;
  readonly conflicts: number;
  readonly results: Array<{
    localId: string;
    status: 'SYNCED' | 'FAILED' | 'CONFLICT';
    message?: string;
    recordId?: string;
  }>;
}

function generateClientUuid(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `m2c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createNewLocalDraft(input: {
  organizationId: string;
  userId: string;
  form: CollectCachedFormVersion;
  title?: string;
}): CollectLocalDraft {
  const now = new Date().toISOString();
  const clientSubmissionId = generateClientUuid();
  return {
    localId: clientSubmissionId,
    organizationId: input.organizationId,
    userId: input.userId,
    formId: input.form.formId,
    formCode: input.form.formCode,
    formTitle: input.form.title,
    formVersionId: input.form.formVersionId,
    formVersionNumber: input.form.versionNumber,
    latestKnownVersionNumber: input.form.versionNumber,
    title:
      input.title?.trim() ||
      `${input.form.title} (${new Date().toLocaleDateString()})`,
    rootAnswers: {},
    repeatEntries: [],
    attachments: [],
    gps: {
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      status: 'none',
      capturedAt: null,
    },
    clientSubmissionId,
    idempotencyKey: `idem_${clientSubmissionId}`,
    syncState: 'DRAFT',
    retryCount: 0,
    nextRetryAt: null,
    lastError: null,
    conflictDetails: null,
    serverRecordId: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function computeExponentialBackoffMs(retryCount: number): number {
  const baseMs = 3_000;
  const maxMs = 120_000;
  return Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, retryCount - 1)));
}

export async function cacheFormPackageOffline(input: {
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  form: CollectFormRecord;
  version: CollectFormVersionRecord;
  markLatest?: boolean;
}): Promise<CollectCachedFormVersion> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const markLatest = input.markLatest ?? true;

  const cached: CollectCachedFormVersion = {
    cacheKey: buildCollectFormCacheKey(
      input.organizationId,
      input.form.id,
      input.version.id,
    ),
    organizationId: input.organizationId,
    formId: input.form.id,
    formCode: input.form.formCode,
    title: input.form.title,
    description: input.form.description,
    sourceType: input.form.sourceType,
    formVersionId: input.version.id,
    versionNumber: input.version.versionNumber,
    versionLabel: input.version.versionLabel,
    sourceVersionHash: input.version.sourceVersionHash,
    schema: input.version.schema,
    fieldCount: input.version.fieldCount,
    hasRepeatGroups: input.version.hasRepeatGroups,
    downloadedAt: new Date().toISOString(),
    isLatestForForm: markLatest,
  };

  await store.putCachedForm(cached);
  if (markLatest) {
    await store.markPreviousVersionsNotLatest(
      input.organizationId,
      input.form.id,
      input.version.id,
    );
  }
  return cached;
}

export async function downloadAndCacheFormVersion(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  formId: string;
  versionId?: string;
}): Promise<CollectCachedFormVersion> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const suffix = input.versionId
    ? `?versionId=${encodeURIComponent(input.versionId)}`
    : '';
  const res = await input.apiClient.get<{
    form: CollectFormRecord;
    version: CollectFormVersionRecord;
  }>(`/collect/forms/${input.formId}/download${suffix}`);

  const cached = await cacheFormPackageOffline({
    store,
    organizationId: input.organizationId,
    form: res.data.form,
    version: res.data.version,
    markLatest: !input.versionId,
  });

  // Refresh latestKnownVersionNumber on pinned drafts without changing their pinned formVersionId
  const drafts = await store.listDraftsForOrg(input.organizationId);
  for (const draft of drafts) {
    if (
      draft.formId === input.formId &&
      draft.latestKnownVersionNumber < res.data.version.versionNumber
    ) {
      await store.putDraft({
        ...draft,
        latestKnownVersionNumber: res.data.version.versionNumber,
      });
    }
  }

  return cached;
}

/**
 * Manual "Check & Update Forms" action:
 * - Compares cached versions + active pinned draft counts against server forms
 * - Downloads new/changed form versions into IndexedDB
 * - NEVER silently overwrites or alters any active draft's pinned formVersionId
 */
export async function checkAndDownloadFormUpdates(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  userId?: string;
}): Promise<ManualUpdateResult> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const [cachedForms, drafts] = await Promise.all([
    store.listCachedFormsForOrg(input.organizationId),
    store.listDraftsForOrg(input.organizationId, input.userId),
  ]);

  // Determine latest cached version per formId
  const latestByForm = new Map<string, CollectCachedFormVersion>();
  for (const cf of cachedForms) {
    const prev = latestByForm.get(cf.formId);
    if (!prev || cf.versionNumber > prev.versionNumber) {
      latestByForm.set(cf.formId, cf);
    }
  }

  const activeDrafts = drafts.filter((d) => d.syncState !== 'SYNCED');
  const localVersions = Array.from(latestByForm.values()).map((cf) => ({
    formId: cf.formId,
    versionNumber: cf.versionNumber,
    sourceVersionHash: cf.sourceVersionHash,
    activeDraftCount: activeDrafts.filter(
      (d) => d.formId === cf.formId && d.formVersionId === cf.formVersionId,
    ).length,
  }));

  const checkRes = await input.apiClient.post<{
    items: CollectFormUpdateCheckItem[];
  }>('/collect/forms/update-check', { localVersions });

  const downloadedFormIds: string[] = [];
  for (const item of checkRes.data.items) {
    if (item.updateAvailable) {
      await downloadAndCacheFormVersion({
        apiClient: input.apiClient,
        store,
        organizationId: input.organizationId,
        formId: item.formId,
      });
      downloadedFormIds.push(item.formId);
    }
  }

  const checkedAt = new Date().toISOString();
  await store.setSyncMeta(`lastUpdateCheck:${input.organizationId}`, checkedAt);

  return {
    checkedAt,
    updates: checkRes.data.items,
    downloadedFormIds,
    downloadedCount: downloadedFormIds.length,
    pinnedDraftCount: activeDrafts.length,
  };
}

/**
 * Explicit user action to upgrade a pinned draft to the latest downloaded form version.
 */
export async function upgradePinnedDraftToLatestVersion(input: {
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  localId: string;
}): Promise<{
  draft: CollectLocalDraft;
  preservedFieldCount: number;
  droppedKeys: string[];
}> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const draft = await store.getDraft(input.localId);
  if (!draft) {
    throw new Error('Offline draft was not found.');
  }

  const latestCached = await store.getLatestCachedFormForForm(
    input.organizationId,
    draft.formId,
  );
  if (!latestCached) {
    throw new Error('Latest form version is not cached locally yet.');
  }

  const migrated = migrateDraftAnswersToVersion({
    rootAnswers: draft.rootAnswers,
    repeatEntries: draft.repeatEntries,
    targetSchema: latestCached.schema,
  });

  const updatedDraft: CollectLocalDraft = {
    ...draft,
    formVersionId: latestCached.formVersionId,
    formVersionNumber: latestCached.versionNumber,
    latestKnownVersionNumber: latestCached.versionNumber,
    formTitle: latestCached.title,
    rootAnswers: migrated.rootAnswers,
    repeatEntries: migrated.repeatEntries,
    conflictDetails: null,
    lastError: null,
    syncState: draft.syncState === 'CONFLICT' ? 'PENDING' : draft.syncState,
    updatedAt: new Date().toISOString(),
  };

  await store.putDraft(updatedDraft);
  return {
    draft: updatedDraft,
    preservedFieldCount: migrated.preservedFieldCount,
    droppedKeys: migrated.droppedKeys,
  };
}

/**
 * Attempts to upload all staged attachments to Module 006 and then sync the queued record JSON.
 * Guarantees:
 * - Never marks a draft SYNCED without a confirmed HTTP 200 acknowledgement.
 * - Never discards local draft data or uploaded storedFileIds when a partial failure occurs.
 */
export async function syncSingleDraft(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  localId: string;
  strictVersionCheck?: boolean;
  conflictResolution?:
    | 'KEEP_LOCAL_FORCE_VERSION'
    | 'UPGRADE_TO_LATEST_VERSION';
}): Promise<{
  status: 'SYNCED' | 'FAILED' | 'CONFLICT';
  draft: CollectLocalDraft;
  record?: CollectSubmissionRecord;
  message?: string;
}> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const existing = await store.getDraft(input.localId);
  if (!existing) {
    throw new Error('Queued draft was not found in offline storage.');
  }

  if (existing.syncState === 'SYNCED') {
    return { status: 'SYNCED', draft: existing };
  }

  const attemptNumber = existing.retryCount + 1;
  let workingDraft: CollectLocalDraft = {
    ...existing,
    syncState: 'SYNCING',
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
  await store.putDraft(workingDraft);

  // Step 1: Upload any staged binary attachments to Module 006 BEFORE syncing JSON
  const updatedAttachments: CollectAttachmentRef[] = [];
  let attachmentUploadFailure: string | null = null;

  for (let i = 0; i < workingDraft.attachments.length; i += 1) {
    const att = workingDraft.attachments[i];
    if (att.storedFileId && att.uploadStatus === 'UPLOADED') {
      updatedAttachments.push(att);
      continue;
    }

    if (attachmentUploadFailure) {
      // Preserve remaining attachments unchanged for next retry
      updatedAttachments.push(att);
      continue;
    }

    try {
      const staged = await store.getStagedAttachment(att.attachmentKey);
      if (!staged) {
        throw new Error(
          `Local attachment binary "${att.fileName}" is missing from device cache.`,
        );
      }

      const uploadRes = await input.apiClient.uploadBinary<StoredFileRecord>(
        '/org/files/upload',
        staged.blob,
        {
          'X-File-Name': encodeURIComponent(att.fileName),
          'X-Mime-Type': att.mimeType,
          'X-Source-Module-Id': 'm2-collect',
        },
      );

      updatedAttachments.push({
        ...att,
        storedFileId: String(uploadRes.data.id),
        fileKey: uploadRes.data.fileKey,
        checksumSha256: uploadRes.data.checksumSha256,
        sizeBytes: Number(uploadRes.data.sizeBytes),
        mimeType: uploadRes.data.mimeType,
        uploadStatus: 'UPLOADED',
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : `Failed to upload attachment "${att.fileName}".`;
      attachmentUploadFailure = msg;
      updatedAttachments.push({
        ...att,
        uploadStatus: 'FAILED',
      });
    }
  }

  // Persist partial attachment upload progress immediately so subsequent retries skip already-uploaded files
  workingDraft = {
    ...workingDraft,
    attachments: updatedAttachments,
  };
  await store.putDraft(workingDraft);

  if (attachmentUploadFailure) {
    const failedDraft: CollectLocalDraft = {
      ...workingDraft,
      syncState: 'FAILED',
      retryCount: attemptNumber,
      nextRetryAt: new Date(
        Date.now() + computeExponentialBackoffMs(attemptNumber),
      ).toISOString(),
      lastError: attachmentUploadFailure,
      updatedAt: new Date().toISOString(),
    };
    await store.putDraft(failedDraft);
    return {
      status: 'FAILED',
      draft: failedDraft,
      message: attachmentUploadFailure,
    };
  }

  // Step 2: Sync structured JSON payload + verified storedFileIds
  try {
    const syncRes = await input.apiClient.post<SyncRecordServerResponse>(
      '/collect/records/sync',
      {
        formId: Number(workingDraft.formId),
        formVersionId: Number(workingDraft.formVersionId),
        clientSubmissionId: workingDraft.clientSubmissionId,
        idempotencyKey: workingDraft.idempotencyKey,
        title: workingDraft.title,
        rootAnswers: workingDraft.rootAnswers,
        repeatEntries: workingDraft.repeatEntries,
        attachments: workingDraft.attachments,
        gps: workingDraft.gps,
        clientCreatedAt: workingDraft.createdAt,
        clientUpdatedAt: workingDraft.updatedAt,
        attemptNumber,
        strictVersionCheck: input.strictVersionCheck ?? false,
        conflictResolution: input.conflictResolution,
      },
    );

    const syncedDraft: CollectLocalDraft = {
      ...workingDraft,
      syncState: 'SYNCED',
      retryCount: attemptNumber,
      nextRetryAt: null,
      lastError: null,
      conflictDetails: null,
      serverRecordId: syncRes.data.record?.id ?? workingDraft.serverRecordId,
      updatedAt: new Date().toISOString(),
    };
    await store.putDraft(syncedDraft);
    await store.deleteStagedAttachmentsForDraft(syncedDraft.localId);

    return {
      status: 'SYNCED',
      draft: syncedDraft,
      record: syncRes.data.record,
    };
  } catch (err) {
    if (err instanceof M2ApiClientError && err.status === 409) {
      const outcomeData = err.details as
        | SyncRecordServerResponse
        | undefined;
      const conflictDetails: CollectConflictDetails =
        outcomeData?.conflictDetails ?? {
          reason: err.message,
          serverFormVersionNumber: workingDraft.latestKnownVersionNumber,
          clientFormVersionNumber: workingDraft.formVersionNumber,
        };
      const conflictDraft: CollectLocalDraft = {
        ...workingDraft,
        syncState: 'CONFLICT',
        retryCount: attemptNumber,
        nextRetryAt: null,
        lastError: conflictDetails.reason,
        conflictDetails,
        latestKnownVersionNumber: Math.max(
          workingDraft.latestKnownVersionNumber,
          conflictDetails.serverFormVersionNumber ?? 0,
        ),
        updatedAt: new Date().toISOString(),
      };
      await store.putDraft(conflictDraft);
      return {
        status: 'CONFLICT',
        draft: conflictDraft,
        message: conflictDetails.reason,
      };
    }

    const msg =
      err instanceof Error
        ? err.message
        : 'Network error while syncing collected record.';
    const failedDraft: CollectLocalDraft = {
      ...workingDraft,
      syncState: 'FAILED',
      retryCount: attemptNumber,
      nextRetryAt: new Date(
        Date.now() + computeExponentialBackoffMs(attemptNumber),
      ).toISOString(),
      lastError: msg,
      updatedAt: new Date().toISOString(),
    };
    await store.putDraft(failedDraft);
    return {
      status: 'FAILED',
      draft: failedDraft,
      message: msg,
    };
  }
}

export async function processCollectSyncQueue(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  userId?: string;
  includeFailed?: boolean;
}): Promise<SyncQueueBatchResult> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const drafts = await store.listDraftsForOrg(
    input.organizationId,
    input.userId,
  );
  const queue = drafts.filter(
    (d) =>
      d.syncState === 'PENDING' ||
      (input.includeFailed !== false && d.syncState === 'FAILED'),
  );

  let synced = 0;
  let failed = 0;
  let conflicts = 0;
  const results: SyncQueueBatchResult['results'] = [];

  for (const item of queue) {
    const res = await syncSingleDraft({
      apiClient: input.apiClient,
      store,
      localId: item.localId,
    });
    if (res.status === 'SYNCED') {
      synced += 1;
    } else if (res.status === 'CONFLICT') {
      conflicts += 1;
    } else {
      failed += 1;
    }
    results.push({
      localId: item.localId,
      status: res.status,
      message: res.message,
      recordId: res.record?.id,
    });
  }

  return {
    processed: queue.length,
    synced,
    failed,
    conflicts,
    results,
  };
}

export async function resolveCollectDraftConflict(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  localId: string;
  resolution: 'KEEP_LOCAL_PINNED' | 'UPGRADE_TO_LATEST' | 'DISCARD';
}): Promise<{
  action: 'SYNCED' | 'FAILED' | 'CONFLICT' | 'DISCARDED';
  draft?: CollectLocalDraft;
  record?: CollectSubmissionRecord;
  message?: string;
}> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  if (input.resolution === 'DISCARD') {
    await store.deleteDraft(input.localId);
    return { action: 'DISCARDED' };
  }

  if (input.resolution === 'KEEP_LOCAL_PINNED') {
    const res = await syncSingleDraft({
      apiClient: input.apiClient,
      store,
      localId: input.localId,
      strictVersionCheck: false,
      conflictResolution: 'KEEP_LOCAL_FORCE_VERSION',
    });
    return {
      action: res.status,
      draft: res.draft,
      record: res.record,
      message: res.message,
    };
  }

  // Upgrade to latest downloaded form version first, then sync
  await downloadAndCacheFormVersion({
    apiClient: input.apiClient,
    store,
    organizationId: input.organizationId,
    formId: (await store.getDraft(input.localId))!.formId,
  });
  await upgradePinnedDraftToLatestVersion({
    store,
    organizationId: input.organizationId,
    localId: input.localId,
  });
  const res = await syncSingleDraft({
    apiClient: input.apiClient,
    store,
    localId: input.localId,
    strictVersionCheck: false,
    conflictResolution: 'UPGRADE_TO_LATEST_VERSION',
  });
  return {
    action: res.status,
    draft: res.draft,
    record: res.record,
    message: res.message,
  };
}
