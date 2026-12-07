import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  CollectCachedFormVersion,
  CollectLocalDraft,
} from '../../shared/types/collect.ts';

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

interface M2CollectIDBSchema extends DBSchema {
  cachedForms: {
    key: string;
    value: CollectCachedFormVersion;
    indexes: { 'by-org': string; 'by-org-form': [string, string] };
  };
  drafts: {
    key: string;
    value: CollectLocalDraft;
    indexes: { 'by-org': string; 'by-form': [string, string] };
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
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<M2CollectIDBSchema>> | null = null;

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
        if (!db.objectStoreNames.contains('stagedAttachments')) {
          const attStore = db.createObjectStore('stagedAttachments', {
            keyPath: 'attachmentKey',
          });
          attStore.createIndex('by-draft', 'localDraftId');
        }
        if (!db.objectStoreNames.contains('syncMeta')) {
          db.createObjectStore('syncMeta', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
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
      return (await db.get('drafts', localId)) ?? null;
    },

    async listDraftsForOrg(organizationId, userId) {
      const db = await getCollectDb();
      const rows = await db.getAllFromIndex('drafts', 'by-org', organizationId);
      const filtered = userId ? rows.filter((d) => d.userId === userId) : rows;
      return filtered.sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
    },

    async putDraft(draft) {
      const db = await getCollectDb();
      await db.put('drafts', draft);
    },

    async deleteDraft(localId) {
      const db = await getCollectDb();
      await db.delete('drafts', localId);
      await this.deleteStagedAttachmentsForDraft(localId);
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
