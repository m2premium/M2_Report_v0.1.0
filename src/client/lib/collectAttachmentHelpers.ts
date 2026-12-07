import type { CollectAttachmentRef } from '../../shared/types/collect.ts';
import {
  getDefaultCollectOfflineStore,
  type CollectOfflineStorageBackend,
} from './collectOfflineStore.ts';

function generateAttachmentKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `att_${crypto.randomUUID()}`;
  }
  return `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function createStagedAttachment(input: {
  store?: CollectOfflineStorageBackend;
  localDraftId: string;
  organizationId: string;
  fieldPath: string;
  repeatEntryKey: string | null;
  file: File;
}): Promise<CollectAttachmentRef> {
  const store = input.store ?? getDefaultCollectOfflineStore();
  const attachmentKey = generateAttachmentKey();
  const mimeType = input.file.type || 'application/octet-stream';

  await store.putStagedAttachment({
    attachmentKey,
    localDraftId: input.localDraftId,
    organizationId: input.organizationId,
    fileName: input.file.name,
    mimeType,
    sizeBytes: input.file.size,
    blob: input.file,
    createdAt: new Date().toISOString(),
  });

  return {
    attachmentKey,
    fieldPath: input.fieldPath,
    repeatEntryKey: input.repeatEntryKey,
    fileName: input.file.name,
    mimeType,
    sizeBytes: input.file.size,
    storedFileId: null,
    fileKey: null,
    checksumSha256: null,
    uploadStatus: 'STAGED_LOCAL',
  };
}
