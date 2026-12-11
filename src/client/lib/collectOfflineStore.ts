import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  CollectCachedFormVersion,
  CollectGpsCoordinate,
  CollectLocalDraft,
  CollectRepeatEntryInput,
} from '../../shared/types/collect.ts';
import type { OfflineSyncOperation } from '../../shared/types/syncJobs.ts';

export interface CollectStagedAttachment {
  readonly attachmentKey: string;
  readonly localDraftId: string;
  readonly organizationId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly blob: Blob | Uint8Array;
  readonly createdAt: string;
}

export interface CollectSyncMetaEntry {
  readonly key: string;
  readonly value: string;
  readonly updatedAt: string;
}

interface EncryptedDraftEnvelope {
  readonly alg: 'AES-GCM-256';
  readonly ivBase64: string;
  readonly cipherBase64: string;
}

type StoredDraftRecord = CollectLocalDraft & {
  readonly encryptedPayload?: EncryptedDraftEnvelope;
};

interface DeviceKeyEntry {
  readonly id: string;
  readonly key: CryptoKey;
  readonly createdAt: string;
}

interface M2CollectIDBSchema extends DBSchema {
  cachedForms: {
    key: string;
    value: CollectCachedFormVersion;
    indexes: { 'by-org': string; 'by-org-form': [string, string] };
  };
  drafts: {
    key: string;
    value: StoredDraftRecord;
    indexes: { 'by-org': string; 'by-form': [string, string] };
  };
  syncQueue: {
    key: string;
    value: OfflineSyncOperation;
    indexes: {
      'by-org': string;
      'by-org-status': [string, string];
      'by-sub': string;
    };
  };
  stagedAttachments: {
    key: string;
    value: CollectStagedAttachment;
    indexes: { 'by-draft': string };
  };
  syncMeta: {
    key: string;
    value: CollectSyncMetaEntry;
  };
  deviceKeys: {
    key: string;
    value: DeviceKeyEntry;
  };
}

export interface CollectOfflineStorageBackend {
  getCachedForm(cacheKey: string): Promise<CollectCachedFormVersion | null>;
  getLatestCachedFormForForm(
    organizationId: string,
    formId: string,
  ): Promise<CollectCachedFormVersion | null>;
  listCachedFormsForOrg(
    organizationId: string,
  ): Promise<CollectCachedFormVersion[]>;
  putCachedForm(form: CollectCachedFormVersion): Promise<void>;
  markPreviousVersionsNotLatest(
    organizationId: string,
    formId: string,
    keepVersionId: string,
  ): Promise<void>;

  getDraft(localId: string): Promise<CollectLocalDraft | null>;
  listDraftsForOrg(
    organizationId: string,
    userId?: string,
  ): Promise<CollectLocalDraft[]>;
  putDraft(draft: CollectLocalDraft): Promise<void>;
  deleteDraft(localId: string): Promise<void>;

  putSyncOperation(op: OfflineSyncOperation): Promise<void>;
  getSyncOperation(operationId: string): Promise<OfflineSyncOperation | null>;
  getSyncOperationBySubmissionRef(
    organizationId: string,
    submissionRef: string,
  ): Promise<OfflineSyncOperation | null>;
  listSyncOperationsForOrg(
    organizationId: string,
    userId?: string,
  ): Promise<OfflineSyncOperation[]>;
  deleteSyncOperation(operationId: string): Promise<void>;

  putStagedAttachment(att: CollectStagedAttachment): Promise<void>;
  getStagedAttachment(
    attachmentKey: string,
  ): Promise<CollectStagedAttachment | null>;
  listStagedAttachmentsForDraft(
    localDraftId: string,
  ): Promise<CollectStagedAttachment[]>;
  deleteStagedAttachmentsForDraft(localDraftId: string): Promise<void>;

  getSyncMeta(key: string): Promise<string | null>;
  setSyncMeta(key: string, value: string): Promise<void>;
}

const DB_NAME = 'm2-collect-offline';
const DB_VERSION = 2;
const DEVICE_KEY_ID = 'collect-local-draft-aes-gcm-v1';

let dbPromise: Promise<IDBPDatabase<M2CollectIDBSchema>> | null = null;
let cachedCryptoKeyPromise: Promise<CryptoKey | null> | null = null;

function notifyOfflineQueueChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('m2-offline-queue-updated'));
  }
}

function getCollectDb(): Promise<IDBPDatabase<M2CollectIDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<M2CollectIDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('cachedForms')) {
          const formsStore = db.createObjectStore('cachedForms', {
            keyPath: 'cacheKey',
          });
          formsStore.createIndex('by-org', 'organizationId');
          formsStore.createIndex('by-org-form', ['organizationId', 'formId']);
        }
        if (!db.objectStoreNames.contains('drafts')) {
          const draftsStore = db.createObjectStore('drafts', {
            keyPath: 'localId',
          });
          draftsStore.createIndex('by-org', 'organizationId');
          draftsStore.createIndex('by-form', ['organizationId', 'formId']);
        }
        if (!db.objectStoreNames.contains('syncQueue')) {
          const queueStore = db.createObjectStore('syncQueue', {
            keyPath: 'operationId',
          });
          queueStore.createIndex('by-org', 'organizationId');
          queueStore.createIndex('by-org-status', ['organizationId', 'status']);
          queueStore.createIndex('by-sub', 'submissionRef');
        }
        if (!db.objectStoreNames.contains('stagedAttachments')) {
          const attStore = db.createObjectStore('stagedAttachments', {
            keyPath: 'attachmentKey',
          });
          attStore.createIndex('by-draft', 'localDraftId');
        }
        if (!db.objectStoreNames.contains('syncMeta')) {
          db.createObjectStore('syncMeta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('deviceKeys')) {
          db.createObjectStore('deviceKeys', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function getOrCreateDeviceDraftKey(
  db: IDBPDatabase<M2CollectIDBSchema>,
): Promise<CryptoKey | null> {
  if (
    typeof crypto === 'undefined' ||
    !crypto.subtle ||
    typeof btoa !== 'function' ||
    typeof atob !== 'function'
  ) {
    return null;
  }

  if (!cachedCryptoKeyPromise) {
    cachedCryptoKeyPromise = (async () => {
      try {
        const existing = await db.get('deviceKeys', DEVICE_KEY_ID);
        if (existing?.key) {
          return existing.key;
        }
        const generated = await crypto.subtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        );
        await db.put('deviceKeys', {
          id: DEVICE_KEY_ID,
          key: generated,
          createdAt: new Date().toISOString(),
        });
        return generated;
      } catch {
        return null;
      }
    })();
  }

  return cachedCryptoKeyPromise;
}

async function sealDraftForStorage(
  db: IDBPDatabase<M2CollectIDBSchema>,
  draft: CollectLocalDraft,
): Promise<StoredDraftRecord> {
  const key = await getOrCreateDeviceDraftKey(db);
  if (!key) {
    return draft;
  }

  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sensitive = JSON.stringify({
      rootAnswers: draft.rootAnswers,
      repeatEntries: draft.repeatEntries,
      gps: draft.gps,
    });
    const encoded = new TextEncoder().encode(sensitive);
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoded,
    );

    return {
      ...draft,
      rootAnswers: {},
      repeatEntries: [],
      gps: {
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        status: draft.gps.status,
        capturedAt: draft.gps.capturedAt ?? null,
      },
      encryptedPayload: {
        alg: 'AES-GCM-256',
        ivBase64: bytesToBase64(iv),
        cipherBase64: bytesToBase64(new Uint8Array(cipherBuf)),
      },
    };
  } catch {
    return draft;
  }
}

async function unsealDraftFromStorage(
  db: IDBPDatabase<M2CollectIDBSchema>,
  stored: StoredDraftRecord,
): Promise<CollectLocalDraft> {
  if (!stored.encryptedPayload) {
    return stored;
  }

  const key = await getOrCreateDeviceDraftKey(db);
  if (!key) {
    return stored;
  }

  try {
    const iv = base64ToBytes(stored.encryptedPayload.ivBase64);
    const cipherBytes = base64ToBytes(stored.encryptedPayload.cipherBase64);
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv as unknown as BufferSource,
      },
      key,
      cipherBytes as unknown as BufferSource,
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as {
      rootAnswers?: Record<string, unknown>;
      repeatEntries?: CollectRepeatEntryInput[];
      gps?: CollectGpsCoordinate;
    };

    const { encryptedPayload: _ignored, ...rest } = stored;
    return {
      ...rest,
      rootAnswers: parsed.rootAnswers ?? {},
      repeatEntries: parsed.repeatEntries ?? [],
      gps: parsed.gps ?? rest.gps,
    };
  } catch {
    const { encryptedPayload: _ignored, ...rest } = stored;
    return {
      ...rest,
      lastError:
        rest.lastError ??
        'Unable to decrypt protected local payload on this browser profile.',
    };
  }
}

export function buildCollectFormCacheKey(
  organizationId: string,
  formId: string,
  formVersionId: string,
): string {
  return `${organizationId}:${formId}:${formVersionId}`;
}

export function createIndexedDbCollectStore(): CollectOfflineStorageBackend {
  return {
    async getCachedForm(cacheKey) {
      const db = await getCollectDb();
      return (await db.get('cachedForms', cacheKey)) ?? null;
    },

    async getLatestCachedFormForForm(organizationId, formId) {
      const db = await getCollectDb();
      const rows = await db.getAllFromIndex('cachedForms', 'by-org-form', [
        organizationId,
        formId,
      ]);
      if (rows.length === 0) return null;
      const latestFlag = rows.find((r) => r.isLatestForForm);
      if (latestFlag) return latestFlag;
      return [...rows].sort((a, b) => b.versionNumber - a.versionNumber)[0];
    },

    async listCachedFormsForOrg(organizationId) {
      const db = await getCollectDb();
      const rows = await db.getAllFromIndex(
        'cachedForms',
        'by-org',
        organizationId,
      );
      return rows.sort((a, b) => {
        if (a.formId !== b.formId) {
          return a.title.localeCompare(b.title);
        }
        return b.versionNumber - a.versionNumber;
      });
    },

    async putCachedForm(form) {
      const db = await getCollectDb();
      await db.put('cachedForms', form);
    },

    async markPreviousVersionsNotLatest(organizationId, formId, keepVersionId) {
      const db = await getCollectDb();
      const tx = db.transaction('cachedForms', 'readwrite');
      const index = tx.store.index('by-org-form');
      const rows = await index.getAll([organizationId, formId]);
      for (const row of rows) {
        const shouldBeLatest = row.formVersionId === keepVersionId;
        if (row.isLatestForForm !== shouldBeLatest) {
          await tx.store.put({
            ...row,
            isLatestForForm: shouldBeLatest,
          });
        }
      }
      await tx.done;
    },

    async getDraft(localId) {
      const db = await getCollectDb();
      const raw = await db.get('drafts', localId);
      if (!raw) return null;
      return unsealDraftFromStorage(db, raw);
    },

    async listDraftsForOrg(organizationId, userId) {
      const db = await getCollectDb();
      const rows = await db.getAllFromIndex('drafts', 'by-org', organizationId);
      const filtered = userId ? rows.filter((d) => d.userId === userId) : rows;
      const unsealed = await Promise.all(
        filtered.map((row) => unsealDraftFromStorage(db, row)),
      );
      return unsealed.sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
    },

    async putDraft(draft) {
      const db = await getCollectDb();
      const sealed = await sealDraftForStorage(db, draft);
      await db.put('drafts', sealed);
      notifyOfflineQueueChanged();
    },

    async deleteDraft(localId) {
      const db = await getCollectDb();
      await db.delete('drafts', localId);
      await this.deleteStagedAttachmentsForDraft(localId);
      const ops = await db.getAllFromIndex('syncQueue', 'by-sub', localId);
      for (const op of ops) {
        await db.delete('syncQueue', op.operationId);
      }
      notifyOfflineQueueChanged();
    },

    async putSyncOperation(op) {
      const db = await getCollectDb();
      await db.put('syncQueue', op);
      notifyOfflineQueueChanged();
    },

    async getSyncOperation(operationId) {
      const db = await getCollectDb();
      return (await db.get('syncQueue', operationId)) ?? null;
    },

    async getSyncOperationBySubmissionRef(organizationId, submissionRef) {
      const db = await getCollectDb();
      const rows = await db.getAllFromIndex('syncQueue', 'by-sub', submissionRef);
      return rows.find((r) => r.organizationId === organizationId) ?? null;
    },

    async listSyncOperationsForOrg(organizationId, userId) {
      const db = await getCollectDb();
      const rows = await db.getAllFromIndex('syncQueue', 'by-org', organizationId);
      const filtered = userId ? rows.filter((r) => r.userId === userId) : rows;
      return filtered.sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
    },

    async deleteSyncOperation(operationId) {
      const db = await getCollectDb();
      await db.delete('syncQueue', operationId);
      notifyOfflineQueueChanged();
    },

    async putStagedAttachment(att) {
      const db = await getCollectDb();
      await db.put('stagedAttachments', att);
    },

    async getStagedAttachment(attachmentKey) {
      const db = await getCollectDb();
      return (await db.get('stagedAttachments', attachmentKey)) ?? null;
    },

    async listStagedAttachmentsForDraft(localDraftId) {
      const db = await getCollectDb();
      return db.getAllFromIndex('stagedAttachments', 'by-draft', localDraftId);
    },

    async deleteStagedAttachmentsForDraft(localDraftId) {
      const db = await getCollectDb();
      const tx = db.transaction('stagedAttachments', 'readwrite');
      const items = await tx.store.index('by-draft').getAll(localDraftId);
      for (const item of items) {
        await tx.store.delete(item.attachmentKey);
      }
      await tx.done;
    },

    async getSyncMeta(key) {
      const db = await getCollectDb();
      const entry = await db.get('syncMeta', key);
      return entry?.value ?? null;
    },

    async setSyncMeta(key, value) {
      const db = await getCollectDb();
      await db.put('syncMeta', {
        key,
        value,
        updatedAt: new Date().toISOString(),
      });
    },
  };
}

/**
 * In-memory offline backend sharing the exact CollectOfflineStorageBackend contract.
 * Used in Vitest integration tests where IndexedDB globals are unavailable.
 */
export function createMemoryCollectStore(): CollectOfflineStorageBackend {
  const cachedForms = new Map<string, CollectCachedFormVersion>();
  const drafts = new Map<string, CollectLocalDraft>();
  const syncQueue = new Map<string, OfflineSyncOperation>();
  const attachments = new Map<string, CollectStagedAttachment>();
  const syncMeta = new Map<string, CollectSyncMetaEntry>();

  return {
    async getCachedForm(cacheKey) {
      return cachedForms.get(cacheKey) ?? null;
    },

    async getLatestCachedFormForForm(organizationId, formId) {
      const matches = Array.from(cachedForms.values()).filter(
        (f) => f.organizationId === organizationId && f.formId === formId,
      );
      if (matches.length === 0) return null;
      return (
        matches.find((m) => m.isLatestForForm) ??
        [...matches].sort((a, b) => b.versionNumber - a.versionNumber)[0]
      );
    },

    async listCachedFormsForOrg(organizationId) {
      return Array.from(cachedForms.values())
        .filter((f) => f.organizationId === organizationId)
        .sort((a, b) =>
          a.formId !== b.formId
            ? a.title.localeCompare(b.title)
            : b.versionNumber - a.versionNumber,
        );
    },

    async putCachedForm(form) {
      cachedForms.set(form.cacheKey, form);
    },

    async markPreviousVersionsNotLatest(organizationId, formId, keepVersionId) {
      for (const [k, row] of cachedForms.entries()) {
        if (row.organizationId === organizationId && row.formId === formId) {
          cachedForms.set(k, {
            ...row,
            isLatestForForm: row.formVersionId === keepVersionId,
          });
        }
      }
    },

    async getDraft(localId) {
      return drafts.get(localId) ?? null;
    },

    async listDraftsForOrg(organizationId, userId) {
      return Array.from(drafts.values())
        .filter(
          (d) =>
            d.organizationId === organizationId &&
            (!userId || d.userId === userId),
        )
        .sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
    },

    async putDraft(draft) {
      drafts.set(draft.localId, draft);
    },

    async deleteDraft(localId) {
      drafts.delete(localId);
      await this.deleteStagedAttachmentsForDraft(localId);
      for (const [opId, op] of syncQueue.entries()) {
        if (op.submissionRef === localId) {
          syncQueue.delete(opId);
        }
      }
    },

    async putSyncOperation(op) {
      syncQueue.set(op.operationId, op);
    },

    async getSyncOperation(operationId) {
      return syncQueue.get(operationId) ?? null;
    },

    async getSyncOperationBySubmissionRef(organizationId, submissionRef) {
      return (
        Array.from(syncQueue.values()).find(
          (op) =>
            op.organizationId === organizationId &&
            op.submissionRef === submissionRef,
        ) ?? null
      );
    },

    async listSyncOperationsForOrg(organizationId, userId) {
      return Array.from(syncQueue.values())
        .filter(
          (op) =>
            op.organizationId === organizationId &&
            (!userId || op.userId === userId),
        )
        .sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
    },

    async deleteSyncOperation(operationId) {
      syncQueue.delete(operationId);
    },

    async putStagedAttachment(att) {
      attachments.set(att.attachmentKey, att);
    },

    async getStagedAttachment(attachmentKey) {
      return attachments.get(attachmentKey) ?? null;
    },

    async listStagedAttachmentsForDraft(localDraftId) {
      return Array.from(attachments.values()).filter(
        (a) => a.localDraftId === localDraftId,
      );
    },

    async deleteStagedAttachmentsForDraft(localDraftId) {
      for (const [k, a] of attachments.entries()) {
        if (a.localDraftId === localDraftId) {
          attachments.delete(k);
        }
      }
    },

    async getSyncMeta(key) {
      return syncMeta.get(key)?.value ?? null;
    },

    async setSyncMeta(key, value) {
      syncMeta.set(key, {
        key,
        value,
        updatedAt: new Date().toISOString(),
      });
    },
  };
}

let defaultStore: CollectOfflineStorageBackend | null = null;

export function getDefaultCollectOfflineStore(): CollectOfflineStorageBackend {
  if (!defaultStore) {
    defaultStore =
      typeof indexedDB !== 'undefined'
        ? createIndexedDbCollectStore()
        : createMemoryCollectStore();
  }
  return defaultStore;
}
