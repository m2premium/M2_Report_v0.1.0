import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  claimQueuedExportJobs,
  createExportJobRecord,
  createFileShareLinkRecord,
  createStoredFileRecord,
  createUploadSession,
  getEffectiveStoragePolicy,
  getExportJobById,
  getStoredFileById,
  getStoredFileRawById,
  getUploadSessionById,
  listExpiredCompletedExports,
  listExpiredUploadSessions,
  listFileAccessLogsPaginated,
  listFileShareLinksForFile,
  markExportJobCompleted,
  markExportJobExpired,
  markExportJobFailed,
  recalculateOrganizationStorageUsage,
  recordFileAccessLog,
  recordUploadedChunk,
  requeueFailedExportJob,
  resolveAndConsumeShareLinkByHash,
  revokeFileShareLinkRecord,
  updateFileScanOutcome,
  updateStoredFileLifecycle,
  updateUploadSessionStatus,
  upsertStoragePolicy,
} from '../../db/storageRepository.ts';
import { users } from '../../db/schema.ts';
import type {
  ExportJobRecord,
  ExportResourceType,
  ExportSourceModuleId,
  FileShareLinkRecord,
  OrganizationStorageUsageRecord,
  PdfFormattingOptions,
  StoragePolicyRecord,
  StoredFileRecord,
  UploadSessionInitResult,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import {
  AuthorizationError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { createLogger } from '../logging/logger.ts';
import { generateStreamingExportObject } from './exportEngine.ts';
import {
  HttpMalwareScannerClient,
  type MalwareScanner,
  buildPrivateObjectKey,
  createSignedShareToken,
  hashShareToken,
  validateDeclaredFormatMetadata,
  verifyMagicBytesMatchesFormat,
  verifySignedShareTokenFormat,
} from './fileSecurity.ts';
import { auditLogger } from './platformServices.ts';
import {
  type StorageProvider,
  resolveStorageProvider,
} from './storageProvider.ts';

let exportSchedulerHandle: NodeJS.Timeout | null = null;
let exportCycleInProgress = false;

export interface StorageServiceDeps {
  storageProvider?: StorageProvider;
  malwareScanner?: MalwareScanner;
}

export async function uploadDirectFile(
  input: {
    organizationId: number;
    userId: number;
    actorRole: string;
    fileName: string;
    mimeType: string;
    payload: Buffer;
    sourceModuleId?: string | null;
    linkedSubmissionId?: number | null;
    retentionProtected?: boolean;
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string;
  },
  deps: StorageServiceDeps = {},
): Promise<StoredFileRecord> {
  const policy = await getEffectiveStoragePolicy(input.organizationId);
  const provider = deps.storageProvider ?? resolveStorageProvider();
  const scanner = deps.malwareScanner ?? new HttpMalwareScannerClient();

  if (input.payload.length === 0) {
    throw new ValidationError('Uploaded file cannot be empty.');
  }

  if (input.payload.length > policy.maxFileSizeBytes) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'file.upload_rejected',
      result: 'denied',
      targetType: 'stored_file',
      details: {
        reason: 'MAX_FILE_SIZE_EXCEEDED',
        sizeBytes: input.payload.length,
        maxFileSizeBytes: policy.maxFileSizeBytes,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new ValidationError(
      `File size (${input.payload.length} bytes) exceeds maximum permitted upload size (${policy.maxFileSizeBytes} bytes).`,
    );
  }

  const usage = await recalculateOrganizationStorageUsage(input.organizationId);
  if (usage.totalBytesUsed + input.payload.length > usage.quotaBytes) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'file.upload_rejected',
      result: 'denied',
      targetType: 'stored_file',
      details: {
        reason: 'ORG_STORAGE_QUOTA_EXCEEDED',
        sizeBytes: input.payload.length,
        totalBytesUsed: usage.totalBytesUsed,
        quotaBytes: usage.quotaBytes,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new ConflictError(
      'Organization storage quota exceeded. Archive or remove unused files, or contact your platform administrator.',
    );
  }

  let validatedMeta;
  let magicResult;
  try {
    validatedMeta = validateDeclaredFormatMetadata({
      fileName: input.fileName,
      declaredMimeType: input.mimeType,
      allowedExtensions: policy.allowedExtensions,
    });
    magicResult = verifyMagicBytesMatchesFormat(
      input.payload.subarray(0, 512),
      validatedMeta.rule,
    );
  } catch (err) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'file.upload_rejected',
      result: 'denied',
      targetType: 'stored_file',
      details: {
        reason: err instanceof Error ? err.message : 'VALIDATION_FAILED',
        fileName: input.fileName,
        declaredMimeType: input.mimeType,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw err;
  }

  const { fileKey, objectKey } = buildPrivateObjectKey(
    input.organizationId,
    validatedMeta.extension,
  );

  const stored = await provider.putObjectFromBuffer(
    objectKey,
    input.payload,
    magicResult.detectedMimeType,
  );

  const scan = await scanner.scan({
    fileKey,
    safeName: validatedMeta.safeName,
    mimeType: magicResult.detectedMimeType,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    openStream: () => provider.openReadStream(objectKey),
  });

  if (scan.status === 'INFECTED') {
    await provider.deleteObject(objectKey);
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'file.upload_rejected',
      result: 'denied',
      targetType: 'stored_file',
      details: {
        reason: 'MALWARE_DETECTED',
        details: scan.details,
        safeName: validatedMeta.safeName,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new ValidationError(
      'Upload rejected by security scanner due to detected malware.',
    );
  }

  const record = await createStoredFileRecord({
    fileKey,
    organizationId: input.organizationId,
    uploadedByUserId: input.userId,
    originalName: validatedMeta.originalName,
    safeName: validatedMeta.safeName,
    extension: validatedMeta.extension,
    mimeType: magicResult.detectedMimeType,
    detectedMimeType: magicResult.detectedMimeType,
    sizeBytes: stored.sizeBytes,
    checksumSha256: stored.sha256,
    storageProvider: provider.kind,
    bucketName: provider.bucketName,
    objectKey,
    status: 'ACTIVE',
    scanStatus: scan.status,
    scanDetails: scan.details,
    sourceModuleId: input.sourceModuleId ?? null,
    linkedSubmissionId: input.linkedSubmissionId ?? null,
    retentionProtected: input.retentionProtected ?? false,
  });

  await recordFileAccessLog({
    organizationId: input.organizationId,
    fileId: Number(record.id),
    actorUserId: input.userId,
    accessType: 'UPLOAD',
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    status: 'SUCCESS',
  }).catch(() => undefined);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'file.uploaded',
    result: 'success',
    targetType: 'stored_file',
    targetId: record.id,
    details: {
      safeName: record.safeName,
      extension: record.extension,
      sizeBytes: record.sizeBytes,
      checksumSha256: record.checksumSha256,
      scanStatus: record.scanStatus,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return record;
}

export async function initChunkedUpload(input: {
  organizationId: number;
  userId: number;
  fileName: string;
  mimeType: string;
  totalBytes: number;
  chunkSizeBytes?: number;
  sourceModuleId?: string | null;
}): Promise<UploadSessionInitResult> {
  const policy = await getEffectiveStoragePolicy(input.organizationId);

  if (input.totalBytes <= 0) {
    throw new ValidationError('File size must be greater than zero bytes.');
  }
  if (input.totalBytes > policy.maxFileSizeBytes) {
    throw new ValidationError(
      `File size (${input.totalBytes} bytes) exceeds maximum permitted upload size (${policy.maxFileSizeBytes} bytes).`,
    );
  }

  const usage = await recalculateOrganizationStorageUsage(input.organizationId);
  if (usage.totalBytesUsed + input.totalBytes > usage.quotaBytes) {
    throw new ConflictError('Organization storage quota exceeded.');
  }

  const validatedMeta = validateDeclaredFormatMetadata({
    fileName: input.fileName,
    declaredMimeType: input.mimeType,
    allowedExtensions: policy.allowedExtensions,
  });

  const chunkSizeBytes = Math.min(
    2 * 1024 * 1024,
    Math.max(64 * 1024, input.chunkSizeBytes ?? 512 * 1024),
  );
  const totalChunks = Math.ceil(input.totalBytes / chunkSizeBytes);

  return createUploadSession({
    organizationId: input.organizationId,
    userId: input.userId,
    sourceModuleId: input.sourceModuleId ?? null,
    originalName: validatedMeta.originalName,
    safeName: validatedMeta.safeName,
    declaredMimeType: validatedMeta.rule.canonicalMime,
    totalBytes: input.totalBytes,
    chunkSizeBytes,
    totalChunks,
  });
}

export async function uploadChunkPart(
  input: {
    organizationId: number;
    userId: number;
    sessionId: number;
    chunkIndex: number;
    payload: Buffer;
  },
  deps: StorageServiceDeps = {},
): Promise<{ receivedChunks: number; totalChunks: number }> {
  const session = await getUploadSessionById(input.organizationId, input.sessionId);
  if (!session) {
    throw new NotFoundError('Upload session was not found.');
  }
  if (session.userId !== input.userId) {
    throw new AuthorizationError('Only the session owner can upload chunks.');
  }
  if (
    !Number.isInteger(input.chunkIndex) ||
    input.chunkIndex < 0 ||
    input.chunkIndex >= session.totalChunks
  ) {
    throw new ValidationError('Invalid chunk index.');
  }
  if (input.payload.length === 0 || input.payload.length > session.chunkSizeBytes) {
    throw new ValidationError('Chunk byte length is invalid.');
  }

  const provider = deps.storageProvider ?? resolveStorageProvider();
  await provider.writeChunk(
    session.tempObjectKey,
    input.chunkIndex,
    input.payload,
  );

  return recordUploadedChunk({
    sessionId: session.id,
    chunkIndex: input.chunkIndex,
    byteLength: input.payload.length,
  });
}

export async function finalizeChunkedUpload(
  input: {
    organizationId: number;
    userId: number;
    actorRole: string;
    sessionId: number;
    linkedSubmissionId?: number | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string;
  },
  deps: StorageServiceDeps = {},
): Promise<StoredFileRecord> {
  const session = await getUploadSessionById(input.organizationId, input.sessionId);
  if (!session) {
    throw new NotFoundError('Upload session was not found.');
  }
  if (session.userId !== input.userId) {
    throw new AuthorizationError('Only the session owner can finalize this upload.');
  }
  if (session.status !== 'UPLOADING') {
    throw new ConflictError(`Upload session is in ${session.status} state.`);
  }
  if (session.receivedChunks < session.totalChunks) {
    throw new ValidationError(
      `Upload incomplete: received ${session.receivedChunks} of ${session.totalChunks} chunks.`,
    );
  }

  const policy = await getEffectiveStoragePolicy(input.organizationId);
  const provider = deps.storageProvider ?? resolveStorageProvider();
  const scanner = deps.malwareScanner ?? new HttpMalwareScannerClient();

  const validatedMeta = validateDeclaredFormatMetadata({
    fileName: session.originalName,
    declaredMimeType: session.declaredMimeType,
    allowedExtensions: policy.allowedExtensions,
  });

  await updateUploadSessionStatus(session.id, 'FINALIZING');
  const { fileKey, objectKey } = buildPrivateObjectKey(
    input.organizationId,
    validatedMeta.extension,
  );

  try {
    const assembled = await provider.assembleChunks(
      session.tempObjectKey,
      session.totalChunks,
      objectKey,
    );

    if (assembled.sizeBytes !== session.totalBytes) {
      await provider.deleteObject(objectKey);
      await updateUploadSessionStatus(session.id, 'FAILED');
      throw new ValidationError(
        `Assembled file size (${assembled.sizeBytes}) does not match declared total (${session.totalBytes}).`,
      );
    }

    const magicResult = verifyMagicBytesMatchesFormat(
      assembled.headerBytes,
      validatedMeta.rule,
    );

    const scan = await scanner.scan({
      fileKey,
      safeName: validatedMeta.safeName,
      mimeType: magicResult.detectedMimeType,
      sizeBytes: assembled.sizeBytes,
      sha256: assembled.sha256,
      openStream: () => provider.openReadStream(objectKey),
    });

    if (scan.status === 'INFECTED') {
      await provider.deleteObject(objectKey);
      await updateUploadSessionStatus(session.id, 'FAILED');
      throw new ValidationError(
        'Upload rejected by security scanner due to detected malware.',
      );
    }

    const record = await createStoredFileRecord({
      fileKey,
      organizationId: input.organizationId,
      uploadedByUserId: input.userId,
      originalName: validatedMeta.originalName,
      safeName: validatedMeta.safeName,
      extension: validatedMeta.extension,
      mimeType: magicResult.detectedMimeType,
      detectedMimeType: magicResult.detectedMimeType,
      sizeBytes: assembled.sizeBytes,
      checksumSha256: assembled.sha256,
      storageProvider: provider.kind,
      bucketName: provider.bucketName,
      objectKey,
      status: 'ACTIVE',
      scanStatus: scan.status,
      scanDetails: scan.details,
      sourceModuleId: session.sourceModuleId,
      linkedSubmissionId: input.linkedSubmissionId ?? null,
    });

    await updateUploadSessionStatus(session.id, 'COMPLETED');

    await recordFileAccessLog({
      organizationId: input.organizationId,
      fileId: Number(record.id),
      actorUserId: input.userId,
      accessType: 'UPLOAD',
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      status: 'SUCCESS',
    }).catch(() => undefined);

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'file.uploaded',
      result: 'success',
      targetType: 'stored_file',
      targetId: record.id,
      details: {
        safeName: record.safeName,
        sizeBytes: record.sizeBytes,
        checksumSha256: record.checksumSha256,
        chunked: true,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    return record;
  } catch (err) {
    await provider.deleteObject(objectKey).catch(() => undefined);
    await provider.cleanupTempChunks(session.tempObjectKey).catch(() => undefined);
    await updateUploadSessionStatus(session.id, 'FAILED').catch(() => undefined);
    throw err;
  }
}

export async function openAuthorizedFileDownload(
  input: {
    organizationId: number;
    fileId: number;
    actorUserId: number;
    actorRole: string;
    disposition?: 'attachment' | 'inline';
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string;
  },
  deps: StorageServiceDeps = {},
): Promise<{
  stream: Readable;
  file: StoredFileRecord;
}> {
  const raw = await getStoredFileRawById(input.organizationId, input.fileId);
  if (!raw || raw.status === 'DELETED') {
    throw new NotFoundError('File was not found in this organization.');
  }
  if (raw.status === 'QUARANTINED' || raw.scanStatus === 'INFECTED') {
    throw new ConflictError('Quarantined file cannot be downloaded.');
  }

  const provider =
    deps.storageProvider ??
    resolveStorageProvider(raw.storageProvider as 'local' | 'cloud_object');

  const computedHash = await provider.computeSha256(raw.objectKey);
  if (computedHash !== raw.checksumSha256) {
    throw new InternalServerError(
      'File integrity verification failed: checksum mismatch.',
    );
  }

  const stream = await provider.openReadStream(raw.objectKey);
  const file = await getStoredFileById(input.organizationId, raw.id);

  await recordFileAccessLog({
    organizationId: input.organizationId,
    fileId: raw.id,
    actorUserId: input.actorUserId,
    accessType: input.disposition === 'inline' ? 'PREVIEW' : 'DOWNLOAD',
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    status: 'SUCCESS',
  }).catch(() => undefined);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'file.downloaded',
    result: 'success',
    targetType: 'stored_file',
    targetId: String(raw.id),
    details: {
      safeName: raw.safeName,
      disposition: input.disposition ?? 'attachment',
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return { stream, file: file! };
}

export async function performFileLifecycleTransition(input: {
  organizationId: number;
  fileId: number;
  action: 'archive' | 'delete' | 'restore';
  actorUserId: number;
  actorRole: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string;
}): Promise<StoredFileRecord> {
  const updated = await updateStoredFileLifecycle({
    organizationId: input.organizationId,
    fileId: input.fileId,
    action: input.action,
    actorUserId: input.actorUserId,
  });

  const accessType =
    input.action === 'archive'
      ? 'ARCHIVE'
      : input.action === 'delete'
        ? 'DELETE'
        : 'RESTORE';

  const auditAction =
    input.action === 'archive'
      ? 'file.archived'
      : input.action === 'delete'
        ? 'file.deleted'
        : 'file.restored';

  await recordFileAccessLog({
    organizationId: input.organizationId,
    fileId: Number(updated.id),
    actorUserId: input.actorUserId,
    accessType,
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    status: 'SUCCESS',
  }).catch(() => undefined);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: auditAction,
    result: 'success',
    targetType: 'stored_file',
    targetId: updated.id,
    details: { safeName: updated.safeName, status: updated.status },
    requestId: input.requestId,
  }).catch(() => undefined);

  return updated;
}

export async function createExpiringShareLink(input: {
  organizationId: number;
  fileId: number;
  actorUserId: number;
  actorRole: string;
  permissionScope: 'download' | 'preview';
  expiresInHours?: number;
  maxDownloads?: number | null;
  requestId?: string;
}): Promise<FileShareLinkRecord> {
  const raw = await getStoredFileRawById(input.organizationId, input.fileId);
  if (!raw || raw.status === 'DELETED') {
    throw new NotFoundError('File was not found in this organization.');
  }
  if (raw.status === 'QUARANTINED' || raw.scanStatus === 'INFECTED') {
    throw new ConflictError('Quarantined files cannot be shared.');
  }

  const policy = await getEffectiveStoragePolicy(input.organizationId);
  const ttlHours = Math.min(
    720,
    Math.max(1, input.expiresInHours ?? policy.defaultShareTtlHours),
  );
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  const { shareToken, tokenHash } = createSignedShareToken();
  const shareUrl = `/api/v1/shared/files/${encodeURIComponent(shareToken)}`;

  const created = await createFileShareLinkRecord({
    organizationId: input.organizationId,
    fileId: raw.id,
    createdByUserId: input.actorUserId,
    tokenHash,
    permissionScope: input.permissionScope,
    maxDownloads: input.maxDownloads ?? null,
    expiresAt,
    shareUrl,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'file.share_created',
    result: 'success',
    targetType: 'file_share_link',
    targetId: created.id,
    details: {
      fileId: String(raw.id),
      permissionScope: input.permissionScope,
      expiresAt: expiresAt.toISOString(),
      maxDownloads: input.maxDownloads ?? null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return created;
}

export async function revokeExpiringShareLink(input: {
  organizationId: number;
  shareId: number;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<FileShareLinkRecord> {
  const revoked = await revokeFileShareLinkRecord({
    organizationId: input.organizationId,
    shareId: input.shareId,
    actorUserId: input.actorUserId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'file.share_revoked',
    result: 'success',
    targetType: 'file_share_link',
    targetId: revoked.id,
    details: { fileId: revoked.fileId },
    requestId: input.requestId,
  }).catch(() => undefined);

  return revoked;
}

export async function openSharedFileDownload(
  input: {
    shareToken: string;
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string;
  },
  deps: StorageServiceDeps = {},
): Promise<{
  stream: Readable;
  safeName: string;
  mimeType: string;
  sizeBytes: number;
  permissionScope: 'download' | 'preview';
}> {
  if (!verifySignedShareTokenFormat(input.shareToken)) {
    throw new NotFoundError('Shared file link is invalid.');
  }

  const tokenHash = hashShareToken(input.shareToken);
  const resolved = await resolveAndConsumeShareLinkByHash(tokenHash);
  const provider =
    deps.storageProvider ??
    resolveStorageProvider(
      resolved.file.storageProvider as 'local' | 'cloud_object',
    );

  const computedHash = await provider.computeSha256(resolved.file.objectKey);
  if (computedHash !== resolved.file.checksumSha256) {
    throw new InternalServerError(
      'File integrity verification failed: checksum mismatch.',
    );
  }

  const stream = await provider.openReadStream(resolved.file.objectKey);

  await recordFileAccessLog({
    organizationId: resolved.file.organizationId,
    fileId: resolved.file.id,
    shareLinkId: resolved.link.id,
    actorUserId: null,
    accessType: 'SHARE_DOWNLOAD',
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    status: 'SUCCESS',
  }).catch(() => undefined);

  await recordOrganizationAuditEvent({
    organizationId: resolved.file.organizationId,
    actorUserId: null,
    actorRole: 'shared_link',
    action: 'file.share_accessed',
    result: 'success',
    targetType: 'file_share_link',
    targetId: String(resolved.link.id),
    details: {
      fileId: String(resolved.file.id),
      downloadCount: resolved.link.downloadCount,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    stream,
    safeName: resolved.file.safeName,
    mimeType: resolved.file.mimeType,
    sizeBytes: resolved.file.sizeBytes,
    permissionScope:
      resolved.link.permissionScope === 'preview' ? 'preview' : 'download',
  };
}

export async function requestBackgroundExport(input: {
  organizationId: number;
  requestedByUserId: number;
  actorRole: string;
  sourceModuleId: ExportSourceModuleId;
  resourceType: ExportResourceType;
  format: 'xlsx' | 'csv' | 'pdf';
  title: string;
  filters?: Record<string, unknown>;
  formattingOptions?: PdfFormattingOptions;
  requestId?: string;
}): Promise<ExportJobRecord> {
  const job = await createExportJobRecord({
    organizationId: input.organizationId,
    requestedByUserId: input.requestedByUserId,
    sourceModuleId: input.sourceModuleId,
    resourceType: input.resourceType,
    format: input.format,
    title: input.title,
    filters: input.filters,
    formattingOptions: input.formattingOptions,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.requestedByUserId,
    actorRole: input.actorRole,
    action: 'export.requested',
    result: 'success',
    targetType: 'export_job',
    targetId: job.id,
    details: {
      exportCode: job.exportCode,
      sourceModuleId: job.sourceModuleId,
      resourceType: job.resourceType,
      format: job.format,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return job;
}

export async function processExportQueueBatch(
  deps: StorageServiceDeps & { minQueueAgeMs?: number } = {},
): Promise<{
  processedCount: number;
  completedCount: number;
  failedCount: number;
}> {
  const env = getServerEnv();
  const provider = deps.storageProvider ?? resolveStorageProvider();
  const scanner = deps.malwareScanner ?? new HttpMalwareScannerClient();
  const jobs = await claimQueuedExportJobs(
    env.exportWorkerConcurrency,
    deps.minQueueAgeMs ?? 0,
  );

  let completedCount = 0;
  let failedCount = 0;

  await Promise.all(
    jobs.map(async (job) => {
      const { fileKey, objectKey } = buildPrivateObjectKey(
        job.organizationId,
        job.format,
      );

      try {
        const policy = await getEffectiveStoragePolicy(job.organizationId);
        const [requester] = await db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, job.requestedByUserId))
          .limit(1);

        const generated = await generateStreamingExportObject({
          organizationId: job.organizationId,
          exportCode: job.exportCode,
          sourceModuleId: job.sourceModuleId as ExportSourceModuleId,
          resourceType: job.resourceType as ExportResourceType,
          format: job.format as 'xlsx' | 'csv' | 'pdf',
          title: job.title,
          filters: (job.filters ?? {}) as Record<string, unknown>,
          formattingOptions: (job.formattingOptions ?? {}) as PdfFormattingOptions,
          requestedByEmail: requester?.email ?? null,
          targetObjectKey: objectKey,
          storageProvider: provider,
        });

        const scan = await scanner.scan({
          fileKey,
          safeName: generated.safeFileName,
          mimeType: generated.mimeType,
          sizeBytes: generated.stored.sizeBytes,
          sha256: generated.stored.sha256,
          openStream: () => provider.openReadStream(objectKey),
        });

        const storedRecord = await createStoredFileRecord({
          fileKey,
          organizationId: job.organizationId,
          uploadedByUserId: job.requestedByUserId,
          originalName: generated.safeFileName,
          safeName: generated.safeFileName,
          extension: generated.extension,
          mimeType: generated.mimeType,
          detectedMimeType: generated.mimeType,
          sizeBytes: generated.stored.sizeBytes,
          checksumSha256: generated.stored.sha256,
          storageProvider: provider.kind,
          bucketName: provider.bucketName,
          objectKey,
          status: 'ACTIVE',
          scanStatus: scan.status,
          scanDetails: scan.details,
          sourceModuleId: 'export-engine',
          retentionProtected: false,
        });

        const expiresAt = new Date(
          Date.now() + policy.exportRetentionHours * 60 * 60 * 1000,
        );

        await markExportJobCompleted({
          exportJobId: job.id,
          rowCount: generated.rowCount,
          outputFileId: Number(storedRecord.id),
          expiresAt,
        });

        await recordOrganizationAuditEvent({
          organizationId: job.organizationId,
          actorUserId: job.requestedByUserId,
          actorRole: 'system',
          action: 'export.completed',
          result: 'success',
          targetType: 'export_job',
          targetId: String(job.id),
          details: {
            exportCode: job.exportCode,
            rowCount: generated.rowCount,
            outputFileId: storedRecord.id,
          },
        }).catch(() => undefined);

        completedCount += 1;
      } catch (err) {
        await provider.deleteObject(objectKey).catch(() => undefined);
        const message =
          err instanceof Error ? err.message : 'Export generation failed.';
        await markExportJobFailed({
          exportJobId: job.id,
          errorMessage: message,
        });

        await recordOrganizationAuditEvent({
          organizationId: job.organizationId,
          actorUserId: job.requestedByUserId,
          actorRole: 'system',
          action: 'export.failed',
          result: 'failure',
          targetType: 'export_job',
          targetId: String(job.id),
          details: {
            exportCode: job.exportCode,
            error: message,
          },
        }).catch(() => undefined);

        failedCount += 1;
      }
    }),
  );

  return {
    processedCount: jobs.length,
    completedCount,
    failedCount,
  };
}

export async function retryExportJob(input: {
  organizationId: number;
  exportId: number;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<ExportJobRecord> {
  const retried = await requeueFailedExportJob({
    organizationId: input.organizationId,
    exportJobId: input.exportId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'export.retried',
    result: 'success',
    targetType: 'export_job',
    targetId: retried.id,
    details: { exportCode: retried.exportCode },
    requestId: input.requestId,
  }).catch(() => undefined);

  return retried;
}

export async function runStorageAndExportMaintenanceCycle(
  deps: StorageServiceDeps & { minQueueAgeMs?: number } = {},
): Promise<{
  expiredUploadSessions: number;
  expiredExports: number;
  exportsProcessed: number;
}> {
  const provider = deps.storageProvider ?? resolveStorageProvider();

  // 1. Cleanup expired upload sessions & temp chunk files
  const staleSessions = await listExpiredUploadSessions();
  for (const session of staleSessions) {
    await provider.cleanupTempChunks(session.tempObjectKey).catch(() => undefined);
    await updateUploadSessionStatus(session.id, 'EXPIRED').catch(() => undefined);
  }

  // 2. Expire old completed exports
  const expiredExports = await listExpiredCompletedExports();
  for (const exp of expiredExports) {
    await markExportJobExpired(exp.id).catch(() => undefined);
  }

  // 3. Process queued exports
  const exportBatch = await processExportQueueBatch(deps);

  return {
    expiredUploadSessions: staleSessions.length,
    expiredExports: expiredExports.length,
    exportsProcessed: exportBatch.processedCount,
  };
}

export async function updatePlatformOrOrgStoragePolicy(input: {
  organizationId?: number | null;
  maxFileSizeBytes?: number;
  orgStorageQuotaBytes?: number;
  allowedExtensions?: string[];
  defaultShareTtlHours?: number;
  exportRetentionHours?: number;
  actorUserId: number;
  requestId?: string;
}): Promise<StoragePolicyRecord> {
  const updated = await upsertStoragePolicy({
    organizationId: input.organizationId ?? null,
    maxFileSizeBytes: input.maxFileSizeBytes,
    orgStorageQuotaBytes: input.orgStorageQuotaBytes,
    allowedExtensions: input.allowedExtensions,
    defaultShareTtlHours: input.defaultShareTtlHours,
    exportRetentionHours: input.exportRetentionHours,
    updatedByUserId: input.actorUserId,
  });

  await auditLogger
    .record({
      organizationId: input.organizationId ? String(input.organizationId) : null,
      actorUserId: String(input.actorUserId),
      actorRole: 'super_admin',
      action: 'storage.policy_updated',
      resourceType: 'storage_policy',
      resourceId: updated.id,
      metadata: {
        maxFileSizeBytes: updated.maxFileSizeBytes,
        orgStorageQuotaBytes: updated.orgStorageQuotaBytes,
        allowedExtensions: updated.allowedExtensions,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return updated;
}

export function startStorageAndExportScheduler(): void {
  if (exportSchedulerHandle) {
    return;
  }
  const env = getServerEnv();
  if (!env.isDatabaseConfigured || env.nodeEnv === 'test') {
    return;
  }

  const logger = createLogger('storage-export-worker', env.logLevel);
  exportSchedulerHandle = setInterval(() => {
    if (exportCycleInProgress) {
      return;
    }
    exportCycleInProgress = true;
    runStorageAndExportMaintenanceCycle({ minQueueAgeMs: 45_000 })
      .then((res) => {
        if (
          res.exportsProcessed > 0 ||
          res.expiredUploadSessions > 0 ||
          res.expiredExports > 0
        ) {
          logger.info('Storage & export maintenance cycle completed', res);
        }
      })
      .catch((err) => {
        logger.warn('Storage & export maintenance cycle failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        exportCycleInProgress = false;
      });
  }, 30_000);
  exportSchedulerHandle.unref();
}

export {
  getEffectiveStoragePolicy,
  getExportJobById,
  getStoredFileById,
  listFileAccessLogsPaginated,
  listFileShareLinksForFile,
  recalculateOrganizationStorageUsage,
  updateFileScanOutcome,
};
export type { OrganizationStorageUsageRecord };
