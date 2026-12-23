import { M2ApiClient, M2ApiClientError } from '../../shared/api/client.ts';
import { migrateDraftAnswersToVersion } from '../../shared/collect/formEngine.ts';
import type {
  CollectAttachmentRef,
  CollectCachedFormVersion,
  CollectConflictDetails,
  CollectFieldValidationError,
  CollectFormRecord,
  CollectFormUpdateCheckItem,
  CollectFormVersionRecord,
  CollectLocalDraft,
  CollectSubmissionRecord,
} from '../../shared/types/collect.ts';
import type {
  BatchSyncItemInput,
  BatchSyncResponse,
  OfflineSyncOperation,
  OfflineSyncOperationType,
  OfflineSyncProgressSnapshot,
  OfflineSyncStatus,
} from '../../shared/types/syncJobs.ts';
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
  readonly validationErrors?: CollectFieldValidationError[];
  readonly autoSubmittedSubmissionId?: string | null;
  readonly archivedStorageFile?: StoredFileRecord | null;
  readonly storageArchiveError?: string | null;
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
  readonly requiresReview: number;
  readonly conflicts: number;
  readonly abortedByAuthExpiry?: boolean;
  readonly results: Array<{
    localId: string;
    operationId: string;
    status: 'SYNCED' | 'FAILED' | 'REQUIRES_REVIEW' | 'CONFLICT';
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

function buildOperationIdForDraft(draft: CollectLocalDraft): string {
  return `op_${draft.clientSubmissionId}`;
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

function draftStateToOperationStatus(
  syncState: CollectLocalDraft['syncState'],
): OfflineSyncStatus {
  if (syncState === 'SYNCING') return 'SYNCING';
  if (syncState === 'SYNCED') return 'SYNCED';
  if (syncState === 'FAILED') return 'FAILED';
  if (syncState === 'REQUIRES_REVIEW') return 'REQUIRES_REVIEW';
  if (syncState === 'CONFLICT') return 'CONFLICT';
  return 'PENDING';
}

export async function upsertSyncOperationForDraft(input: {
  store: CollectOfflineStorageBackend;
  draft: CollectLocalDraft;
  operationType?: OfflineSyncOperationType;
  statusOverride?: OfflineSyncStatus;
  lastAttemptAt?: string | null;
  syncedAt?: string | null;
  validationErrors?: readonly CollectFieldValidationError[] | null;
}): Promise<OfflineSyncOperation> {
  const existing = await input.store.getSyncOperationBySubmissionRef(
    input.draft.organizationId,
    input.draft.clientSubmissionId,
  );
  const now = new Date().toISOString();
  const status =
    input.statusOverride ?? draftStateToOperationStatus(input.draft.syncState);

  const op: OfflineSyncOperation = {
    operationId: existing?.operationId ?? buildOperationIdForDraft(input.draft),
    organizationId: input.draft.organizationId,
    userId: input.draft.userId,
    formId: input.draft.formId,
    formCode: input.draft.formCode,
    formTitle: input.draft.formTitle,
    formVersionId: input.draft.formVersionId,
    formVersionNumber: input.draft.formVersionNumber,
    submissionRef: input.draft.clientSubmissionId,
    idempotencyKey: input.draft.idempotencyKey,
    operationType:
      input.operationType ??
      existing?.operationType ??
      (input.draft.serverRecordId
        ? 'COLLECT_RECORD_UPDATE'
        : 'COLLECT_RECORD_CREATE'),
    payloadRef: input.draft.localId,
    payloadDigest: existing?.payloadDigest ?? null,
    status,
    retryCount: input.draft.retryCount,
    maxRetries: existing?.maxRetries ?? 5,
    nextRetryAt: input.draft.nextRetryAt,
    lastAttemptAt:
      input.lastAttemptAt !== undefined
        ? input.lastAttemptAt
        : (existing?.lastAttemptAt ?? null),
    syncedAt:
      input.syncedAt !== undefined
        ? input.syncedAt
        : status === 'SYNCED'
          ? now
          : (existing?.syncedAt ?? null),
    lastError: input.draft.lastError,
    conflictDetails: input.draft.conflictDetails ?? null,
    validationErrors:
      input.validationErrors !== undefined
        ? input.validationErrors
        : (existing?.validationErrors ?? null),
    serverRecordId: input.draft.serverRecordId,
    createdAt: existing?.createdAt ?? input.draft.createdAt,
    updatedAt: now,
  };

  await input.store.putSyncOperation(op);
  return op;
}

/**
 * Queues a completed offline draft into both drafts store AND durable syncQueue store.
 */
export async function enqueueDraftForOfflineSync(input: {
  store?: CollectOfflineStorageBackend;
  draft: CollectLocalDraft;
  operationType?: OfflineSyncOperationType;
}): Promise<{ draft: CollectLocalDraft; operation: OfflineSyncOperation }> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const now = new Date().toISOString();
  const queuedDraft: CollectLocalDraft = {
    ...input.draft,
    syncState: 'PENDING',
    nextRetryAt: null,
    lastError: null,
    updatedAt: now,
  };
  await store.putDraft(queuedDraft);
  const operation = await upsertSyncOperationForDraft({
    store,
    draft: queuedDraft,
    operationType: input.operationType,
    statusOverride: 'PENDING',
  });
  return { draft: queuedDraft, operation };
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
  if (updatedDraft.syncState !== 'DRAFT') {
    await upsertSyncOperationForDraft({
      store,
      draft: updatedDraft,
      statusOverride:
        updatedDraft.syncState === 'PENDING' ? 'PENDING' : undefined,
      validationErrors: null,
    });
  }

  return {
    draft: updatedDraft,
    preservedFieldCount: migrated.preservedFieldCount,
    droppedKeys: migrated.droppedKeys,
  };
}

async function uploadStagedAttachmentsForDraft(input: {
  apiClient: M2ApiClient;
  store: CollectOfflineStorageBackend;
  draft: CollectLocalDraft;
}): Promise<{
  draft: CollectLocalDraft;
  attachmentError: string | null;
  authExpired: boolean;
}> {
  const updatedAttachments: CollectAttachmentRef[] = [];
  let attachmentError: string | null = null;
  let authExpired = false;

  for (let i = 0; i < input.draft.attachments.length; i += 1) {
    const att = input.draft.attachments[i];
    if (att.storedFileId && att.uploadStatus === 'UPLOADED') {
      updatedAttachments.push(att);
      continue;
    }

    if (attachmentError) {
      updatedAttachments.push(att);
      continue;
    }

    try {
      const staged = await input.store.getStagedAttachment(att.attachmentKey);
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
      if (err instanceof M2ApiClientError && err.status === 401) {
        authExpired = true;
        updatedAttachments.push(att);
        attachmentError = err.message;
      } else {
        attachmentError =
          err instanceof Error
            ? err.message
            : `Failed to upload attachment "${att.fileName}".`;
        updatedAttachments.push({
          ...att,
          uploadStatus: 'FAILED',
        });
      }
    }
  }

  const nextDraft: CollectLocalDraft = {
    ...input.draft,
    attachments: updatedAttachments,
  };
  await input.store.putDraft(nextDraft);

  return { draft: nextDraft, attachmentError, authExpired };
}

/**
 * Attempts to upload all staged attachments to Module 006 and then sync the queued record JSON.
 * Guarantees:
 * - Never marks a draft SYNCED without a confirmed HTTP 200 acknowledgement.
 * - Preserves local draft data & uploaded storedFileIds on partial failures.
 * - Transitions HTTP 422 validation errors to REQUIRES_REVIEW (does not burn infinite retries).
 * - Preserves PENDING status without consuming retry count on HTTP 401 session expiration.
 */
export async function syncSingleDraft(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  localId: string;
  strictVersionCheck?: boolean;
  autoSubmitToAdmin?: boolean;
  conflictResolution?:
    | 'KEEP_LOCAL_FORCE_VERSION'
    | 'UPGRADE_TO_LATEST_VERSION';
}): Promise<{
  status: 'SYNCED' | 'FAILED' | 'REQUIRES_REVIEW' | 'CONFLICT';
  draft: CollectLocalDraft;
  operation: OfflineSyncOperation;
  record?: CollectSubmissionRecord;
  autoSubmittedSubmissionId?: string | null;
  archivedStorageFile?: StoredFileRecord | null;
  storageArchiveError?: string | null;
  message?: string;
  authExpired?: boolean;
}> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const existing = await store.getDraft(input.localId);
  if (!existing) {
    throw new Error('Queued draft was not found in offline storage.');
  }

  if (existing.syncState === 'SYNCED') {
    const existingOp = await upsertSyncOperationForDraft({
      store,
      draft: existing,
      statusOverride: 'SYNCED',
    });
    return { status: 'SYNCED', draft: existing, operation: existingOp };
  }

  const attemptNumber = existing.retryCount + 1;
  const attemptTimestamp = new Date().toISOString();
  let workingDraft: CollectLocalDraft = {
    ...existing,
    syncState: 'SYNCING',
    lastError: null,
    updatedAt: attemptTimestamp,
  };
  await store.putDraft(workingDraft);
  await upsertSyncOperationForDraft({
    store,
    draft: workingDraft,
    statusOverride: 'SYNCING',
    lastAttemptAt: attemptTimestamp,
  });

  // Step 1: Upload staged attachments
  const attResult = await uploadStagedAttachmentsForDraft({
    apiClient: input.apiClient,
    store,
    draft: workingDraft,
  });
  workingDraft = attResult.draft;

  if (attResult.authExpired) {
    const reverted: CollectLocalDraft = {
      ...workingDraft,
      syncState: 'PENDING',
      lastError: 'Session expired — sign in again to resume syncing.',
      updatedAt: new Date().toISOString(),
    };
    await store.putDraft(reverted);
    const op = await upsertSyncOperationForDraft({
      store,
      draft: reverted,
      statusOverride: 'PENDING',
      lastAttemptAt: attemptTimestamp,
    });
    return {
      status: 'FAILED',
      draft: reverted,
      operation: op,
      message: reverted.lastError ?? undefined,
      authExpired: true,
    };
  }

  if (attResult.attachmentError) {
    const failedDraft: CollectLocalDraft = {
      ...workingDraft,
      syncState: 'FAILED',
      retryCount: attemptNumber,
      nextRetryAt: new Date(
        Date.now() + computeExponentialBackoffMs(attemptNumber),
      ).toISOString(),
      lastError: attResult.attachmentError,
      updatedAt: new Date().toISOString(),
    };
    await store.putDraft(failedDraft);
    const op = await upsertSyncOperationForDraft({
      store,
      draft: failedDraft,
      statusOverride: 'FAILED',
      lastAttemptAt: attemptTimestamp,
    });
    return {
      status: 'FAILED',
      draft: failedDraft,
      operation: op,
      message: attResult.attachmentError,
    };
  }

  // Step 2: Sync structured JSON payload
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
        autoSubmitToAdmin: input.autoSubmitToAdmin ?? false,
        conflictResolution: input.conflictResolution,
      },
    );

    const completedAt = new Date().toISOString();
    const syncedDraft: CollectLocalDraft = {
      ...workingDraft,
      syncState: 'SYNCED',
      retryCount: attemptNumber,
      nextRetryAt: null,
      lastError: null,
      conflictDetails: null,
      serverRecordId: syncRes.data.record?.id ?? workingDraft.serverRecordId,
      updatedAt: completedAt,
    };
    await store.putDraft(syncedDraft);
    await store.deleteStagedAttachmentsForDraft(syncedDraft.localId);
    const op = await upsertSyncOperationForDraft({
      store,
      draft: syncedDraft,
      statusOverride: 'SYNCED',
      lastAttemptAt: attemptTimestamp,
      syncedAt: completedAt,
      validationErrors: null,
    });

    return {
      status: 'SYNCED',
      draft: syncedDraft,
      operation: op,
      record: syncRes.data.record,
      autoSubmittedSubmissionId: syncRes.data.autoSubmittedSubmissionId ?? null,
      archivedStorageFile: syncRes.data.archivedStorageFile ?? null,
      storageArchiveError: syncRes.data.storageArchiveError ?? null,
    };
  } catch (err) {
    if (err instanceof M2ApiClientError && err.status === 401) {
      const reverted: CollectLocalDraft = {
        ...workingDraft,
        syncState: 'PENDING',
        lastError: 'Session expired — sign in again to resume syncing.',
        updatedAt: new Date().toISOString(),
      };
      await store.putDraft(reverted);
      const op = await upsertSyncOperationForDraft({
        store,
        draft: reverted,
        statusOverride: 'PENDING',
        lastAttemptAt: attemptTimestamp,
      });
      return {
        status: 'FAILED',
        draft: reverted,
        operation: op,
        message: reverted.lastError ?? undefined,
        authExpired: true,
      };
    }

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
      const op = await upsertSyncOperationForDraft({
        store,
        draft: conflictDraft,
        statusOverride: 'CONFLICT',
        lastAttemptAt: attemptTimestamp,
      });
      return {
        status: 'CONFLICT',
        draft: conflictDraft,
        operation: op,
        message: conflictDetails.reason,
      };
    }

    if (
      err instanceof M2ApiClientError &&
      (err.status === 422 || err.code === 'VALIDATION_FAILED')
    ) {
      const outcomeData = err.details as
        | SyncRecordServerResponse
        | undefined;
      const validationErrors = outcomeData?.validationErrors ?? [];
      const reviewDraft: CollectLocalDraft = {
        ...workingDraft,
        syncState: 'REQUIRES_REVIEW',
        retryCount: attemptNumber,
        nextRetryAt: null,
        lastError:
          err.message ||
          'Validation failed. Review and update fields before retrying.',
        updatedAt: new Date().toISOString(),
      };
      await store.putDraft(reviewDraft);
      const op = await upsertSyncOperationForDraft({
        store,
        draft: reviewDraft,
        statusOverride: 'REQUIRES_REVIEW',
        lastAttemptAt: attemptTimestamp,
        validationErrors,
      });
      return {
        status: 'REQUIRES_REVIEW',
        draft: reviewDraft,
        operation: op,
        message: reviewDraft.lastError ?? undefined,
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
    const op = await upsertSyncOperationForDraft({
      store,
      draft: failedDraft,
      statusOverride: 'FAILED',
      lastAttemptAt: attemptTimestamp,
    });
    return {
      status: 'FAILED',
      draft: failedDraft,
      operation: op,
      message: msg,
    };
  }
}

/**
 * Resumable chunked/batched queue execution:
 * - Processes items in bounded chunks (default 5) using `/sync/queue/batch` after staging attachments
 * - Reports live progress via `onProgress`
 * - Respects exponential backoff windows when `respectBackoff` is true
 */
export async function processCollectSyncQueue(input: {
  apiClient: M2ApiClient;
  store?: CollectOfflineStorageBackend;
  organizationId: string;
  userId?: string;
  includeFailed?: boolean;
  respectBackoff?: boolean;
  chunkSize?: number;
  onProgress?: (progress: OfflineSyncProgressSnapshot) => void;
}): Promise<SyncQueueBatchResult> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const drafts = await store.listDraftsForOrg(
    input.organizationId,
    input.userId,
  );

  // Backfill syncQueue records for any queued drafts that don't have one yet
  for (const draft of drafts) {
    if (draft.syncState !== 'DRAFT') {
      const existingOp = await store.getSyncOperationBySubmissionRef(
        draft.organizationId,
        draft.clientSubmissionId,
      );
      if (!existingOp) {
        await upsertSyncOperationForDraft({ store, draft });
      }
    }
  }

  const nowMs = Date.now();
  const queue = drafts.filter((d) => {
    const eligibleState =
      d.syncState === 'PENDING' ||
      (input.includeFailed !== false && d.syncState === 'FAILED');
    if (!eligibleState) {
      return false;
    }
    if (input.respectBackoff && d.nextRetryAt) {
      return new Date(d.nextRetryAt).getTime() <= nowMs;
    }
    return true;
  });

  const total = queue.length;
  let completed = 0;
  let synced = 0;
  let failed = 0;
  let requiresReview = 0;
  let conflicts = 0;
  let abortedByAuthExpiry = false;
  const results: SyncQueueBatchResult['results'] = [];

  const emitProgress = (activeOperationId: string | null) => {
    if (input.onProgress) {
      input.onProgress({
        total,
        completed,
        synced,
        failed,
        requiresReview,
        conflicts,
        percent: total === 0 ? 100 : Math.round((completed / total) * 100),
        activeOperationId,
      });
    }
  };

  emitProgress(queue[0] ? buildOperationIdForDraft(queue[0]) : null);

  const boundedChunk = Math.max(1, Math.min(10, input.chunkSize ?? 5));

  for (let start = 0; start < queue.length; start += boundedChunk) {
    if (abortedByAuthExpiry) {
      break;
    }
    const chunk = queue.slice(start, start + boundedChunk);
    const batchItems: BatchSyncItemInput[] = [];
    const draftByOpId = new Map<string, CollectLocalDraft>();

    for (const item of chunk) {
      const attemptAt = new Date().toISOString();
      const op = await upsertSyncOperationForDraft({
        store,
        draft: { ...item, syncState: 'SYNCING' },
        statusOverride: 'SYNCING',
        lastAttemptAt: attemptAt,
      });

      const attRes = await uploadStagedAttachmentsForDraft({
        apiClient: input.apiClient,
        store,
        draft: { ...item, syncState: 'SYNCING' },
      });

      if (attRes.authExpired) {
        abortedByAuthExpiry = true;
        const reverted: CollectLocalDraft = {
          ...attRes.draft,
          syncState: 'PENDING',
          lastError: 'Session expired — sign in again to resume syncing.',
          updatedAt: new Date().toISOString(),
        };
        await store.putDraft(reverted);
        await upsertSyncOperationForDraft({
          store,
          draft: reverted,
          statusOverride: 'PENDING',
          lastAttemptAt: attemptAt,
        });
        break;
      }

      if (attRes.attachmentError) {
        const nextRetryCount = item.retryCount + 1;
        const failedDraft: CollectLocalDraft = {
          ...attRes.draft,
          syncState: 'FAILED',
          retryCount: nextRetryCount,
          nextRetryAt: new Date(
            Date.now() + computeExponentialBackoffMs(nextRetryCount),
          ).toISOString(),
          lastError: attRes.attachmentError,
          updatedAt: new Date().toISOString(),
        };
        await store.putDraft(failedDraft);
        await upsertSyncOperationForDraft({
          store,
          draft: failedDraft,
          statusOverride: 'FAILED',
          lastAttemptAt: attemptAt,
        });
        failed += 1;
        completed += 1;
        results.push({
          localId: item.localId,
          operationId: op.operationId,
          status: 'FAILED',
          message: attRes.attachmentError,
        });
        emitProgress(op.operationId);
        continue;
      }

      draftByOpId.set(op.operationId, attRes.draft);
      batchItems.push({
        operationId: op.operationId,
        operationType: op.operationType,
        payloadRef: item.localId,
        formId: Number(attRes.draft.formId),
        formVersionId: Number(attRes.draft.formVersionId),
        clientSubmissionId: attRes.draft.clientSubmissionId,
        idempotencyKey: attRes.draft.idempotencyKey,
        title: attRes.draft.title,
        rootAnswers: attRes.draft.rootAnswers,
        repeatEntries: attRes.draft.repeatEntries.map((r) => ({ ...r })),
        attachments: attRes.draft.attachments.map((a) => ({ ...a })),
        gps: { ...attRes.draft.gps },
        clientCreatedAt: attRes.draft.createdAt,
        clientUpdatedAt: attRes.draft.updatedAt,
        attemptNumber: attRes.draft.retryCount + 1,
        strictVersionCheck: false,
      });
    }

    if (abortedByAuthExpiry || batchItems.length === 0) {
      continue;
    }

    try {
      const batchRes = await input.apiClient.post<BatchSyncResponse>(
        '/sync/queue/batch',
        { items: batchItems },
      );
      const finishedAt = new Date().toISOString();

      for (const outcome of batchRes.data.results) {
        const draft = draftByOpId.get(outcome.operationId);
        if (!draft) continue;
        const nextRetryCount = draft.retryCount + 1;

        if (outcome.status === 'SYNCED' || outcome.status === 'DEDUPLICATED') {
          const syncedDraft: CollectLocalDraft = {
            ...draft,
            syncState: 'SYNCED',
            retryCount: nextRetryCount,
            nextRetryAt: null,
            lastError: null,
            conflictDetails: null,
            serverRecordId: outcome.record?.id ?? draft.serverRecordId,
            updatedAt: finishedAt,
          };
          await store.putDraft(syncedDraft);
          await store.deleteStagedAttachmentsForDraft(syncedDraft.localId);
          await upsertSyncOperationForDraft({
            store,
            draft: syncedDraft,
            statusOverride: 'SYNCED',
            lastAttemptAt: finishedAt,
            syncedAt: finishedAt,
            validationErrors: null,
          });
          synced += 1;
          results.push({
            localId: draft.localId,
            operationId: outcome.operationId,
            status: 'SYNCED',
            recordId: outcome.record?.id,
          });
        } else if (outcome.status === 'CONFLICT') {
          const conflictDetails: CollectConflictDetails =
            outcome.conflictDetails ?? {
              reason:
                outcome.message ??
                'Version or submission conflict detected on server.',
              serverFormVersionNumber: draft.latestKnownVersionNumber,
              clientFormVersionNumber: draft.formVersionNumber,
            };
          const conflictDraft: CollectLocalDraft = {
            ...draft,
            syncState: 'CONFLICT',
            retryCount: nextRetryCount,
            nextRetryAt: null,
            lastError: conflictDetails.reason,
            conflictDetails,
            latestKnownVersionNumber: Math.max(
              draft.latestKnownVersionNumber,
              conflictDetails.serverFormVersionNumber ?? 0,
            ),
            updatedAt: finishedAt,
          };
          await store.putDraft(conflictDraft);
          await upsertSyncOperationForDraft({
            store,
            draft: conflictDraft,
            statusOverride: 'CONFLICT',
            lastAttemptAt: finishedAt,
          });
          conflicts += 1;
          results.push({
            localId: draft.localId,
            operationId: outcome.operationId,
            status: 'CONFLICT',
            message: conflictDetails.reason,
          });
        } else if (outcome.status === 'REQUIRES_REVIEW') {
          const reviewDraft: CollectLocalDraft = {
            ...draft,
            syncState: 'REQUIRES_REVIEW',
            retryCount: nextRetryCount,
            nextRetryAt: null,
            lastError:
              outcome.message ??
              'Validation failed. Review and update fields before retrying.',
            updatedAt: finishedAt,
          };
          await store.putDraft(reviewDraft);
          await upsertSyncOperationForDraft({
            store,
            draft: reviewDraft,
            statusOverride: 'REQUIRES_REVIEW',
            lastAttemptAt: finishedAt,
            validationErrors: outcome.validationErrors ?? [],
          });
          requiresReview += 1;
          results.push({
            localId: draft.localId,
            operationId: outcome.operationId,
            status: 'REQUIRES_REVIEW',
            message: reviewDraft.lastError ?? undefined,
          });
        } else {
          const failedDraft: CollectLocalDraft = {
            ...draft,
            syncState: 'FAILED',
            retryCount: nextRetryCount,
            nextRetryAt: new Date(
              Date.now() + computeExponentialBackoffMs(nextRetryCount),
            ).toISOString(),
            lastError: outcome.message ?? 'Sync failed cleanly; retry queued.',
            updatedAt: finishedAt,
          };
          await store.putDraft(failedDraft);
          await upsertSyncOperationForDraft({
            store,
            draft: failedDraft,
            statusOverride: 'FAILED',
            lastAttemptAt: finishedAt,
          });
          failed += 1;
          results.push({
            localId: draft.localId,
            operationId: outcome.operationId,
            status: 'FAILED',
            message: failedDraft.lastError ?? undefined,
          });
        }

        completed += 1;
        emitProgress(outcome.operationId);
      }
    } catch (err) {
      if (err instanceof M2ApiClientError && err.status === 401) {
        abortedByAuthExpiry = true;
        for (const [opId, draft] of draftByOpId.entries()) {
          const reverted: CollectLocalDraft = {
            ...draft,
            syncState: 'PENDING',
            lastError: 'Session expired — sign in again to resume syncing.',
            updatedAt: new Date().toISOString(),
          };
          await store.putDraft(reverted);
          await upsertSyncOperationForDraft({
            store,
            draft: reverted,
            statusOverride: 'PENDING',
          });
          completed += 1;
          emitProgress(opId);
        }
        break;
      }

      // Network / batch endpoint unavailability -> fall back per-item state to FAILED with exponential backoff
      const msg =
        err instanceof Error
          ? err.message
          : 'Network error during batch sync.';
      const nowIso = new Date().toISOString();
      for (const [opId, draft] of draftByOpId.entries()) {
        const nextRetryCount = draft.retryCount + 1;
        const failedDraft: CollectLocalDraft = {
          ...draft,
          syncState: 'FAILED',
          retryCount: nextRetryCount,
          nextRetryAt: new Date(
            Date.now() + computeExponentialBackoffMs(nextRetryCount),
          ).toISOString(),
          lastError: msg,
          updatedAt: nowIso,
        };
        await store.putDraft(failedDraft);
        await upsertSyncOperationForDraft({
          store,
          draft: failedDraft,
          statusOverride: 'FAILED',
          lastAttemptAt: nowIso,
        });
        failed += 1;
        completed += 1;
        results.push({
          localId: draft.localId,
          operationId: opId,
          status: 'FAILED',
          message: msg,
        });
        emitProgress(opId);
      }
    }
  }

  return {
    processed: total,
    synced,
    failed,
    requiresReview,
    conflicts,
    abortedByAuthExpiry,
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
  action: 'SYNCED' | 'FAILED' | 'REQUIRES_REVIEW' | 'CONFLICT' | 'DISCARDED';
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

  const targetDraft = await store.getDraft(input.localId);
  if (!targetDraft) {
    throw new Error('Offline draft was not found.');
  }

  await downloadAndCacheFormVersion({
    apiClient: input.apiClient,
    store,
    organizationId: input.organizationId,
    formId: targetDraft.formId,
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
