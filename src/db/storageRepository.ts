import crypto from 'node:crypto';
import {
  and,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import type { PaginatedResult } from '../shared/types/common.ts';
import type {
  ExportJobRecord,
  ExportJobStatus,
  ExportResourceType,
  ExportSourceModuleId,
  FileAccessLogRecord,
  FileScanStatus,
  FileShareLinkRecord,
  OrganizationStorageUsageRecord,
  PdfFormattingOptions,
  StoragePolicyRecord,
  StorageProviderKind,
  StoredFileRecord,
  StoredFileStatus,
  UploadSessionInitResult,
} from '../shared/types/tenant.ts';
import { getServerEnv } from '../server/config/env.ts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../server/errors/AppError.ts';
import { db } from './index.ts';
import {
  exportJobs,
  fileAccessLogs,
  fileShareLinks,
  fileUploadSessions,
  organizationStorageUsage,
  organizations,
  storagePolicies,
  storedFiles,
  submissions,
  submissionVersions,
  users,
} from './schema.ts';

function toStoragePolicyRecord(
  row: typeof storagePolicies.$inferSelect,
): StoragePolicyRecord {
  const env = getServerEnv();
  return {
    id: String(row.id),
    organizationId:
      row.organizationId !== null ? String(row.organizationId) : null,
    maxFileSizeBytes: row.maxFileSizeBytes,
    orgStorageQuotaBytes: row.orgStorageQuotaBytes,
    allowedExtensions: row.allowedExtensions,
    defaultShareTtlHours: row.defaultShareTtlHours,
    exportRetentionHours: row.exportRetentionHours,
    storageProviderMode: env.storageProvider,
    isMalwareScannerConfigured: env.isMalwareScannerConfigured,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStoredFileRecord(
  row: typeof storedFiles.$inferSelect,
  uploader?: { email: string | null; displayName: string | null } | null,
): StoredFileRecord {
  return {
    id: String(row.id),
    fileKey: row.fileKey,
    organizationId: String(row.organizationId),
    uploadedByUserId: String(row.uploadedByUserId),
    uploadedByEmail: uploader?.email ?? null,
    uploadedByName: uploader?.displayName ?? null,
    originalName: row.originalName,
    safeName: row.safeName,
    extension: row.extension,
    mimeType: row.mimeType,
    detectedMimeType: row.detectedMimeType,
    sizeBytes: row.sizeBytes,
    checksumSha256: row.checksumSha256,
    status: row.status as StoredFileStatus,
    scanStatus: row.scanStatus as FileScanStatus,
    scanMessage: row.scanDetails,
    sourceModuleId: row.sourceModuleId,
    linkedSubmissionId:
      row.linkedSubmissionId !== null ? String(row.linkedSubmissionId) : null,
    retentionProtected: row.retentionProtected,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    restoredAt: row.restoredAt ? row.restoredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function deriveShareStatus(
  row: typeof fileShareLinks.$inferSelect,
): FileShareLinkRecord['status'] {
  if (row.revokedAt) {
    return 'REVOKED';
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    return 'EXPIRED';
  }
  if (row.maxDownloads !== null && row.downloadCount >= row.maxDownloads) {
    return 'EXHAUSTED';
  }
  return 'ACTIVE';
}

function toFileShareLinkRecord(
  row: typeof fileShareLinks.$inferSelect,
  creatorEmail?: string | null,
  shareUrl?: string,
): FileShareLinkRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    fileId: String(row.fileId),
    createdByUserId: String(row.createdByUserId),
    createdByEmail: creatorEmail ?? null,
    permissionScope:
      row.permissionScope === 'preview' ? 'preview' : 'download',
    maxDownloads: row.maxDownloads,
    downloadCount: row.downloadCount,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    ...(shareUrl ? { shareUrl } : {}),
    status: deriveShareStatus(row),
    createdAt: row.createdAt.toISOString(),
  };
}

function toExportJobRecord(
  row: typeof exportJobs.$inferSelect,
  extra?: {
    requestedByEmail?: string | null;
    outputFileName?: string | null;
    outputFileSizeBytes?: number | null;
  },
): ExportJobRecord {
  return {
    id: String(row.id),
    exportCode: row.exportCode,
    organizationId: String(row.organizationId),
    requestedByUserId: String(row.requestedByUserId),
    requestedByEmail: extra?.requestedByEmail ?? null,
    sourceModuleId: row.sourceModuleId as ExportSourceModuleId,
    resourceType: row.resourceType as ExportResourceType,
    format: row.format as 'xlsx' | 'csv' | 'pdf',
    title: row.title,
    status: row.status as ExportJobStatus,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    rowCount: row.rowCount,
    outputFileId: row.outputFileId !== null ? String(row.outputFileId) : null,
    outputFileName: extra?.outputFileName ?? null,
    outputFileSizeBytes: extra?.outputFileSizeBytes ?? null,
    errorMessage: row.errorMessage,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function ensurePlatformDefaultStoragePolicy(): Promise<StoragePolicyRecord> {
  const env = getServerEnv();
  const [existing] = await db
    .select()
    .from(storagePolicies)
    .where(
      and(
        eq(storagePolicies.policyScope, 'platform'),
        isNull(storagePolicies.organizationId),
      ),
    )
    .limit(1);

  if (existing) {
    return toStoragePolicyRecord(existing);
  }

  const [created] = await db
    .insert(storagePolicies)
    .values({
      policyScope: 'platform',
      organizationId: null,
      maxFileSizeBytes: env.defaultMaxFileSizeBytes,
      orgStorageQuotaBytes: env.defaultOrgStorageQuotaBytes,
      allowedExtensions: [
        'xlsx',
        'csv',
        'pdf',
        'png',
        'jpg',
        'jpeg',
        'webp',
        'txt',
        'json',
        'docx',
      ],
      defaultShareTtlHours: 24,
      exportRetentionHours: 72,
    })
    .returning();

  return toStoragePolicyRecord(created);
}

export async function getEffectiveStoragePolicy(
  organizationId?: number,
): Promise<StoragePolicyRecord> {
  if (organizationId) {
    const [orgPolicy] = await db
      .select()
      .from(storagePolicies)
      .where(eq(storagePolicies.organizationId, organizationId))
      .limit(1);
    if (orgPolicy) {
      return toStoragePolicyRecord(orgPolicy);
    }
  }
  return ensurePlatformDefaultStoragePolicy();
}

export async function upsertStoragePolicy(input: {
  organizationId?: number | null;
  maxFileSizeBytes?: number;
  orgStorageQuotaBytes?: number;
  allowedExtensions?: string[];
  defaultShareTtlHours?: number;
  exportRetentionHours?: number;
  updatedByUserId: number;
}): Promise<StoragePolicyRecord> {
  const base = await ensurePlatformDefaultStoragePolicy();

  if (input.organizationId) {
    const [existingOrg] = await db
      .select()
      .from(storagePolicies)
      .where(eq(storagePolicies.organizationId, input.organizationId))
      .limit(1);

    const now = new Date();
    if (existingOrg) {
      const [updated] = await db
        .update(storagePolicies)
        .set({
          maxFileSizeBytes:
            input.maxFileSizeBytes ?? existingOrg.maxFileSizeBytes,
          orgStorageQuotaBytes:
            input.orgStorageQuotaBytes ?? existingOrg.orgStorageQuotaBytes,
          allowedExtensions:
            input.allowedExtensions ?? existingOrg.allowedExtensions,
          defaultShareTtlHours:
            input.defaultShareTtlHours ?? existingOrg.defaultShareTtlHours,
          exportRetentionHours:
            input.exportRetentionHours ?? existingOrg.exportRetentionHours,
          updatedByUserId: input.updatedByUserId,
          updatedAt: now,
        })
        .where(eq(storagePolicies.id, existingOrg.id))
        .returning();
      return toStoragePolicyRecord(updated);
    }

    const [created] = await db
      .insert(storagePolicies)
      .values({
        policyScope: 'organization',
        organizationId: input.organizationId,
        maxFileSizeBytes: input.maxFileSizeBytes ?? base.maxFileSizeBytes,
        orgStorageQuotaBytes:
          input.orgStorageQuotaBytes ?? base.orgStorageQuotaBytes,
        allowedExtensions:
          input.allowedExtensions ?? [...base.allowedExtensions],
        defaultShareTtlHours:
          input.defaultShareTtlHours ?? base.defaultShareTtlHours,
        exportRetentionHours:
          input.exportRetentionHours ?? base.exportRetentionHours,
        updatedByUserId: input.updatedByUserId,
      })
      .returning();
    return toStoragePolicyRecord(created);
  }

  const [updatedPlatform] = await db
    .update(storagePolicies)
    .set({
      maxFileSizeBytes: input.maxFileSizeBytes ?? base.maxFileSizeBytes,
      orgStorageQuotaBytes:
        input.orgStorageQuotaBytes ?? base.orgStorageQuotaBytes,
      allowedExtensions: input.allowedExtensions ?? [...base.allowedExtensions],
      defaultShareTtlHours:
        input.defaultShareTtlHours ?? base.defaultShareTtlHours,
      exportRetentionHours:
        input.exportRetentionHours ?? base.exportRetentionHours,
      updatedByUserId: input.updatedByUserId,
      updatedAt: new Date(),
    })
    .where(eq(storagePolicies.id, Number(base.id)))
    .returning();

  return toStoragePolicyRecord(updatedPlatform);
}

export async function recalculateOrganizationStorageUsage(
  organizationId: number,
): Promise<OrganizationStorageUsageRecord> {
  const policy = await getEffectiveStoragePolicy(organizationId);
  const rows = await db
    .select({
      status: storedFiles.status,
      sourceModuleId: storedFiles.sourceModuleId,
      sizeBytes: storedFiles.sizeBytes,
    })
    .from(storedFiles)
    .where(
      and(
        eq(storedFiles.organizationId, organizationId),
        inArray(storedFiles.status, ['ACTIVE', 'ARCHIVED']),
      ),
    );

  let activeFileCount = 0;
  let archivedFileCount = 0;
  let totalBytesUsed = 0;
  let exportBytesUsed = 0;

  for (const row of rows) {
    totalBytesUsed += Number(row.sizeBytes);
    if (row.status === 'ACTIVE') {
      activeFileCount += 1;
    } else if (row.status === 'ARCHIVED') {
      archivedFileCount += 1;
    }
    if (row.sourceModuleId === 'export-engine') {
      exportBytesUsed += Number(row.sizeBytes);
    }
  }

  const now = new Date();
  await db
    .insert(organizationStorageUsage)
    .values({
      organizationId,
      activeFileCount,
      archivedFileCount,
      totalBytesUsed,
      exportBytesUsed,
      lastCalculatedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: organizationStorageUsage.organizationId,
      set: {
        activeFileCount,
        archivedFileCount,
        totalBytesUsed,
        exportBytesUsed,
        lastCalculatedAt: now,
        updatedAt: now,
      },
    });

  const utilizationPercent =
    policy.orgStorageQuotaBytes > 0
      ? Math.min(
          100,
          Math.round((totalBytesUsed / policy.orgStorageQuotaBytes) * 1000) / 10,
        )
      : 0;

  return {
    organizationId: String(organizationId),
    activeFileCount,
    archivedFileCount,
    totalBytesUsed,
    exportBytesUsed,
    quotaBytes: policy.orgStorageQuotaBytes,
    maxFileSizeBytes: policy.maxFileSizeBytes,
    utilizationPercent,
    lastCalculatedAt: now.toISOString(),
  };
}

export async function createStoredFileRecord(input: {
  fileKey: string;
  organizationId: number;
  uploadedByUserId: number;
  originalName: string;
  safeName: string;
  extension: string;
  mimeType: string;
  detectedMimeType: string | null;
  sizeBytes: number;
  checksumSha256: string;
  storageProvider: StorageProviderKind;
  bucketName: string | null;
  objectKey: string;
  status?: StoredFileStatus;
  scanStatus: FileScanStatus;
  scanDetails: string | null;
  sourceModuleId?: string | null;
  linkedSubmissionId?: number | null;
  retentionProtected?: boolean;
}): Promise<StoredFileRecord> {
  const [inserted] = await db
    .insert(storedFiles)
    .values({
      fileKey: input.fileKey,
      organizationId: input.organizationId,
      uploadedByUserId: input.uploadedByUserId,
      originalName: input.originalName,
      safeName: input.safeName,
      extension: input.extension,
      mimeType: input.mimeType,
      detectedMimeType: input.detectedMimeType,
      sizeBytes: input.sizeBytes,
      checksumSha256: input.checksumSha256,
      storageProvider: input.storageProvider,
      bucketName: input.bucketName,
      objectKey: input.objectKey,
      status: input.status ?? 'ACTIVE',
      scanStatus: input.scanStatus,
      scanDetails: input.scanDetails,
      sourceModuleId: input.sourceModuleId ?? null,
      linkedSubmissionId: input.linkedSubmissionId ?? null,
      retentionProtected: Boolean(input.retentionProtected),
    })
    .returning();

  await recalculateOrganizationStorageUsage(input.organizationId);
  const [uploader] = await db
    .select({ email: users.email, displayName: users.displayName })
    .from(users)
    .where(eq(users.id, input.uploadedByUserId))
    .limit(1);

  return toStoredFileRecord(inserted, uploader);
}

export async function getStoredFileRawById(
  organizationId: number,
  fileId: number,
): Promise<typeof storedFiles.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(storedFiles)
    .where(
      and(
        eq(storedFiles.id, fileId),
        eq(storedFiles.organizationId, organizationId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getStoredFileById(
  organizationId: number,
  fileId: number,
): Promise<StoredFileRecord | null> {
  const row = await getStoredFileRawById(organizationId, fileId);
  if (!row) {
    return null;
  }
  const [uploader] = await db
    .select({ email: users.email, displayName: users.displayName })
    .from(users)
    .where(eq(users.id, row.uploadedByUserId))
    .limit(1);

  return toStoredFileRecord(row, uploader);
}

export async function listStoredFilesPaginated(input: {
  organizationId: number;
  page: number;
  limit: number;
  status?: StoredFileStatus | 'ALL';
  search?: string;
  extension?: string;
  sourceModuleId?: string;
}): Promise<PaginatedResult<StoredFileRecord>> {
  const conditions = [eq(storedFiles.organizationId, input.organizationId)];

  if (input.status && input.status !== 'ALL') {
    conditions.push(eq(storedFiles.status, input.status));
  } else {
    // Default list hides permanently deleted unless filtered to DELETED
    conditions.push(inArray(storedFiles.status, ['ACTIVE', 'ARCHIVED', 'DELETED', 'QUARANTINED']));
  }

  if (input.extension) {
    conditions.push(eq(storedFiles.extension, input.extension.toLowerCase()));
  }

  if (input.sourceModuleId) {
    conditions.push(eq(storedFiles.sourceModuleId, input.sourceModuleId));
  }

  if (input.search && input.search.trim().length > 0) {
    const term = `%${input.search.trim()}%`;
    conditions.push(
      or(
        ilike(storedFiles.originalName, term),
        ilike(storedFiles.safeName, term),
        ilike(storedFiles.fileKey, term),
      )!,
    );
  }

  const whereClause = and(...conditions);
  const offset = (input.page - 1) * input.limit;

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(storedFiles)
    .where(whereClause);

  const rows = await db
    .select({
      file: storedFiles,
      uploaderEmail: users.email,
      uploaderName: users.displayName,
    })
    .from(storedFiles)
    .leftJoin(users, eq(storedFiles.uploadedByUserId, users.id))
    .where(whereClause)
    .orderBy(desc(storedFiles.createdAt))
    .limit(input.limit)
    .offset(offset);

  const totalPages = Math.max(1, Math.ceil(total / input.limit));

  return {
    items: rows.map((r) =>
      toStoredFileRecord(r.file, {
        email: r.uploaderEmail,
        displayName: r.uploaderName,
      }),
    ),
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function isFileProtectedBySubmission(
  organizationId: number,
  fileRow: typeof storedFiles.$inferSelect,
): Promise<{ protected: boolean; reason: string | null }> {
  if (fileRow.retentionProtected) {
    return {
      protected: true,
      reason: 'File is protected by audit/retention policy and cannot be deleted.',
    };
  }

  if (fileRow.linkedSubmissionId !== null) {
    const [sub] = await db
      .select({ id: submissions.id, status: submissions.status })
      .from(submissions)
      .where(
        and(
          eq(submissions.id, fileRow.linkedSubmissionId),
          eq(submissions.organizationId, organizationId),
        ),
      )
      .limit(1);

    if (
      sub &&
      [
        'SUBMITTED',
        'UNDER_REVIEW',
        'APPROVED',
        'FORWARDING',
        'FORWARDED',
        'FORWARD_FAILED',
      ].includes(sub.status)
    ) {
      return {
        protected: true,
        reason: `File is referenced by ${sub.status.toLowerCase().replace('_', ' ')} submission #${sub.id} and must be preserved.`,
      };
    }
  }

  // Also check submission_versions fileReferences JSONB for references to this file ID or fileKey
  const versions = await db
    .select({
      submissionId: submissionVersions.submissionId,
      fileReferences: submissionVersions.fileReferences,
      subStatus: submissions.status,
    })
    .from(submissionVersions)
    .innerJoin(submissions, eq(submissionVersions.submissionId, submissions.id))
    .where(eq(submissionVersions.organizationId, organizationId));

  const targetIdStr = String(fileRow.id);
  for (const v of versions) {
    if (
      ![
        'SUBMITTED',
        'UNDER_REVIEW',
        'APPROVED',
        'FORWARDING',
        'FORWARDED',
        'FORWARD_FAILED',
      ].includes(v.subStatus)
    ) {
      continue;
    }
    const refs = Array.isArray(v.fileReferences) ? v.fileReferences : [];
    const matched = refs.some(
      (ref) =>
        ref.fileId === targetIdStr ||
        ref.fileId === fileRow.fileKey ||
        ref.storageRef === fileRow.fileKey,
    );
    if (matched) {
      return {
        protected: true,
        reason: `File is referenced by ${v.subStatus.toLowerCase().replace('_', ' ')} submission #${v.submissionId} and must be preserved.`,
      };
    }
  }

  return { protected: false, reason: null };
}

export async function updateStoredFileLifecycle(input: {
  organizationId: number;
  fileId: number;
  action: 'archive' | 'delete' | 'restore';
  actorUserId: number;
}): Promise<StoredFileRecord> {
  const existing = await getStoredFileRawById(input.organizationId, input.fileId);
  if (!existing) {
    throw new NotFoundError('File was not found in this organization.');
  }

  const now = new Date();

  if (input.action === 'archive') {
    if (existing.status === 'DELETED' || existing.status === 'QUARANTINED') {
      throw new ConflictError(
        `Cannot archive a file in ${existing.status} state.`,
      );
    }
    const [updated] = await db
      .update(storedFiles)
      .set({
        status: 'ARCHIVED',
        archivedAt: now,
        updatedAt: now,
      })
      .where(eq(storedFiles.id, existing.id))
      .returning();

    await recalculateOrganizationStorageUsage(input.organizationId);
    return toStoredFileRecord(updated);
  }

  if (input.action === 'delete') {
    if (existing.status === 'DELETED') {
      throw new ConflictError('File is already deleted.');
    }
    const protection = await isFileProtectedBySubmission(
      input.organizationId,
      existing,
    );
    if (protection.protected) {
      throw new ConflictError(
        protection.reason ??
          'File is referenced by an audited or active submission and cannot be deleted.',
      );
    }

    const [updated] = await db
      .update(storedFiles)
      .set({
        status: 'DELETED',
        deletedAt: now,
        deletedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(storedFiles.id, existing.id))
      .returning();

    await recalculateOrganizationStorageUsage(input.organizationId);
    return toStoredFileRecord(updated);
  }

  // Restore
  if (existing.status !== 'DELETED' && existing.status !== 'ARCHIVED') {
    throw new ConflictError('Only archived or soft-deleted files can be restored.');
  }

  if (existing.status === 'DELETED') {
    const usage = await recalculateOrganizationStorageUsage(input.organizationId);
    if (usage.totalBytesUsed + existing.sizeBytes > usage.quotaBytes) {
      throw new ConflictError(
        'Restoring this file would exceed the organization storage quota.',
      );
    }
  }

  const [updated] = await db
    .update(storedFiles)
    .set({
      status: 'ACTIVE',
      restoredAt: now,
      deletedAt: null,
      deletedByUserId: null,
      updatedAt: now,
    })
    .where(eq(storedFiles.id, existing.id))
    .returning();

  await recalculateOrganizationStorageUsage(input.organizationId);
  return toStoredFileRecord(updated);
}

export async function updateFileScanOutcome(input: {
  fileId: number;
  scanStatus: FileScanStatus;
  scanDetails: string;
  quarantineIfInfected?: boolean;
}): Promise<void> {
  const now = new Date();
  const nextStatus =
    input.quarantineIfInfected && input.scanStatus === 'INFECTED'
      ? 'QUARANTINED'
      : undefined;

  await db
    .update(storedFiles)
    .set({
      scanStatus: input.scanStatus,
      scanDetails: input.scanDetails,
      ...(nextStatus ? { status: nextStatus } : {}),
      updatedAt: now,
    })
    .where(eq(storedFiles.id, input.fileId));
}

// --- Upload Sessions ---

export async function createUploadSession(input: {
  organizationId: number;
  userId: number;
  sourceModuleId?: string | null;
  originalName: string;
  safeName: string;
  declaredMimeType: string;
  totalBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
}): Promise<UploadSessionInitResult> {
  const sessionToken = `ups_${crypto.randomBytes(24).toString('hex')}`;
  const tempObjectKey = `org-${input.organizationId}/${sessionToken}`;
  const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);

  const [inserted] = await db
    .insert(fileUploadSessions)
    .values({
      sessionToken,
      organizationId: input.organizationId,
      userId: input.userId,
      sourceModuleId: input.sourceModuleId ?? null,
      originalName: input.originalName,
      safeName: input.safeName,
      declaredMimeType: input.declaredMimeType,
      totalBytes: input.totalBytes,
      chunkSizeBytes: input.chunkSizeBytes,
      totalChunks: input.totalChunks,
      receivedChunks: 0,
      chunkMap: {},
      tempObjectKey,
      status: 'UPLOADING',
      expiresAt,
    })
    .returning();

  return {
    sessionId: String(inserted.id),
    sessionToken: inserted.sessionToken,
    organizationId: String(inserted.organizationId),
    safeName: inserted.safeName,
    totalBytes: inserted.totalBytes,
    chunkSizeBytes: inserted.chunkSizeBytes,
    totalChunks: inserted.totalChunks,
    expiresAt: inserted.expiresAt.toISOString(),
  };
}

export async function getUploadSessionById(
  organizationId: number,
  sessionId: number,
): Promise<typeof fileUploadSessions.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(fileUploadSessions)
    .where(
      and(
        eq(fileUploadSessions.id, sessionId),
        eq(fileUploadSessions.organizationId, organizationId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function recordUploadedChunk(input: {
  sessionId: number;
  chunkIndex: number;
  byteLength: number;
}): Promise<{ receivedChunks: number; totalChunks: number }> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(fileUploadSessions)
      .where(eq(fileUploadSessions.id, input.sessionId))
      .limit(1);

    if (!session) {
      throw new NotFoundError('Upload session was not found.');
    }
    if (session.status !== 'UPLOADING') {
      throw new ConflictError(`Upload session is in ${session.status} state.`);
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      throw new ConflictError('Upload session has expired.');
    }

    const updatedMap = { ...(session.chunkMap ?? {}) };
    updatedMap[String(input.chunkIndex)] = input.byteLength;
    const receivedChunks = Object.keys(updatedMap).length;

    await tx
      .update(fileUploadSessions)
      .set({
        chunkMap: updatedMap,
        receivedChunks,
        updatedAt: new Date(),
      })
      .where(eq(fileUploadSessions.id, session.id));

    return {
      receivedChunks,
      totalChunks: session.totalChunks,
    };
  });
}

export async function updateUploadSessionStatus(
  sessionId: number,
  status: 'UPLOADING' | 'FINALIZING' | 'COMPLETED' | 'FAILED' | 'EXPIRED',
): Promise<void> {
  await db
    .update(fileUploadSessions)
    .set({ status, updatedAt: new Date() })
    .where(eq(fileUploadSessions.id, sessionId));
}

export async function listExpiredUploadSessions(): Promise<
  (typeof fileUploadSessions.$inferSelect)[]
> {
  const now = new Date();
  return db
    .select()
    .from(fileUploadSessions)
    .where(
      and(
        inArray(fileUploadSessions.status, ['UPLOADING', 'FINALIZING']),
        lt(fileUploadSessions.expiresAt, now),
      ),
    );
}

// --- Share Links & Access Logs ---

export async function createFileShareLinkRecord(input: {
  organizationId: number;
  fileId: number;
  createdByUserId: number;
  tokenHash: string;
  permissionScope: 'download' | 'preview';
  maxDownloads: number | null;
  expiresAt: Date;
  shareUrl: string;
}): Promise<FileShareLinkRecord> {
  const [inserted] = await db
    .insert(fileShareLinks)
    .values({
      organizationId: input.organizationId,
      fileId: input.fileId,
      createdByUserId: input.createdByUserId,
      tokenHash: input.tokenHash,
      permissionScope: input.permissionScope,
      maxDownloads: input.maxDownloads,
      expiresAt: input.expiresAt,
    })
    .returning();

  return toFileShareLinkRecord(inserted, null, input.shareUrl);
}

export async function listFileShareLinksForFile(
  organizationId: number,
  fileId: number,
): Promise<FileShareLinkRecord[]> {
  const rows = await db
    .select({
      link: fileShareLinks,
      creatorEmail: users.email,
    })
    .from(fileShareLinks)
    .leftJoin(users, eq(fileShareLinks.createdByUserId, users.id))
    .where(
      and(
        eq(fileShareLinks.organizationId, organizationId),
        eq(fileShareLinks.fileId, fileId),
      ),
    )
    .orderBy(desc(fileShareLinks.createdAt))
    .limit(50);

  return rows.map((r) => toFileShareLinkRecord(r.link, r.creatorEmail));
}

export async function revokeFileShareLinkRecord(input: {
  organizationId: number;
  shareId: number;
  actorUserId: number;
}): Promise<FileShareLinkRecord> {
  const [existing] = await db
    .select()
    .from(fileShareLinks)
    .where(
      and(
        eq(fileShareLinks.id, input.shareId),
        eq(fileShareLinks.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new NotFoundError('Share link was not found.');
  }
  if (existing.revokedAt) {
    return toFileShareLinkRecord(existing);
  }

  const now = new Date();
  const [updated] = await db
    .update(fileShareLinks)
    .set({
      revokedAt: now,
      revokedByUserId: input.actorUserId,
      updatedAt: now,
    })
    .where(eq(fileShareLinks.id, existing.id))
    .returning();

  return toFileShareLinkRecord(updated);
}

export async function resolveAndConsumeShareLinkByHash(
  tokenHash: string,
): Promise<{
  link: typeof fileShareLinks.$inferSelect;
  file: typeof storedFiles.$inferSelect;
  organizationStatus: string;
}> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        link: fileShareLinks,
        file: storedFiles,
        orgStatus: organizations.status,
      })
      .from(fileShareLinks)
      .innerJoin(storedFiles, eq(fileShareLinks.fileId, storedFiles.id))
      .innerJoin(
        organizations,
        eq(fileShareLinks.organizationId, organizations.id),
      )
      .where(eq(fileShareLinks.tokenHash, tokenHash))
      .limit(1);

    if (!row) {
      throw new NotFoundError('Shared file link is invalid or has expired.');
    }
    if (row.orgStatus !== 'ACTIVE') {
      throw new ConflictError('Organization workspace is not active.');
    }
    if (row.link.revokedAt) {
      throw new ConflictError('This share link has been revoked.');
    }
    if (row.link.expiresAt.getTime() <= Date.now()) {
      throw new ConflictError('This share link has expired.');
    }
    if (
      row.link.maxDownloads !== null &&
      row.link.downloadCount >= row.link.maxDownloads
    ) {
      throw new ConflictError('This share link has reached its maximum download limit.');
    }
    if (row.file.status !== 'ACTIVE' && row.file.status !== 'ARCHIVED') {
      throw new NotFoundError('Shared file is no longer available.');
    }
    if (row.file.scanStatus === 'INFECTED') {
      throw new ConflictError('Shared file is quarantined and cannot be downloaded.');
    }

    const [updatedLink] = await tx
      .update(fileShareLinks)
      .set({
        downloadCount: sql`${fileShareLinks.downloadCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(fileShareLinks.id, row.link.id))
      .returning();

    return {
      link: updatedLink,
      file: row.file,
      organizationStatus: row.orgStatus,
    };
  });
}

export async function recordFileAccessLog(input: {
  organizationId: number;
  fileId: number;
  shareLinkId?: number | null;
  actorUserId?: number | null;
  accessType: FileAccessLogRecord['accessType'];
  ipAddress?: string | null;
  userAgent?: string | null;
  status?: 'SUCCESS' | 'DENIED' | 'FAILED';
}): Promise<void> {
  await db.insert(fileAccessLogs).values({
    organizationId: input.organizationId,
    fileId: input.fileId,
    shareLinkId: input.shareLinkId ?? null,
    actorUserId: input.actorUserId ?? null,
    accessType: input.accessType,
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    status: input.status ?? 'SUCCESS',
  });
}

export async function listFileAccessLogsPaginated(input: {
  organizationId: number;
  fileId: number;
  page: number;
  limit: number;
}): Promise<PaginatedResult<FileAccessLogRecord>> {
  const whereClause = and(
    eq(fileAccessLogs.organizationId, input.organizationId),
    eq(fileAccessLogs.fileId, input.fileId),
  );
  const offset = (input.page - 1) * input.limit;

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(fileAccessLogs)
    .where(whereClause);

  const rows = await db
    .select({
      log: fileAccessLogs,
      actorEmail: users.email,
    })
    .from(fileAccessLogs)
    .leftJoin(users, eq(fileAccessLogs.actorUserId, users.id))
    .where(whereClause)
    .orderBy(desc(fileAccessLogs.createdAt))
    .limit(input.limit)
    .offset(offset);

  const totalPages = Math.max(1, Math.ceil(total / input.limit));
  return {
    items: rows.map((r) => ({
      id: String(r.log.id),
      organizationId: String(r.log.organizationId),
      fileId: String(r.log.fileId),
      shareLinkId:
        r.log.shareLinkId !== null ? String(r.log.shareLinkId) : null,
      actorUserId:
        r.log.actorUserId !== null ? String(r.log.actorUserId) : null,
      actorEmail: r.actorEmail ?? null,
      accessType: r.log.accessType as FileAccessLogRecord['accessType'],
      status: r.log.status as FileAccessLogRecord['status'],
      createdAt: r.log.createdAt.toISOString(),
    })),
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

// --- Export Jobs ---

export async function createExportJobRecord(input: {
  organizationId: number;
  requestedByUserId: number;
  sourceModuleId: ExportSourceModuleId;
  resourceType: ExportResourceType;
  format: 'xlsx' | 'csv' | 'pdf';
  title: string;
  filters?: Record<string, unknown>;
  formattingOptions?: PdfFormattingOptions;
}): Promise<ExportJobRecord> {
  const exportCode = `EXP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
    .randomBytes(4)
    .toString('hex')
    .toUpperCase()}`;

  const [inserted] = await db
    .insert(exportJobs)
    .values({
      exportCode,
      organizationId: input.organizationId,
      requestedByUserId: input.requestedByUserId,
      sourceModuleId: input.sourceModuleId,
      resourceType: input.resourceType,
      format: input.format,
      title: input.title,
      filters: input.filters ?? {},
      formattingOptions: input.formattingOptions ?? {},
      status: 'QUEUED',
      attemptCount: 0,
      maxAttempts: 3,
    })
    .returning();

  return toExportJobRecord(inserted);
}

export async function getExportJobById(
  organizationId: number,
  exportId: number,
): Promise<ExportJobRecord | null> {
  const [row] = await db
    .select({
      job: exportJobs,
      requestedByEmail: users.email,
      outputFileName: storedFiles.safeName,
      outputFileSizeBytes: storedFiles.sizeBytes,
    })
    .from(exportJobs)
    .leftJoin(users, eq(exportJobs.requestedByUserId, users.id))
    .leftJoin(storedFiles, eq(exportJobs.outputFileId, storedFiles.id))
    .where(
      and(
        eq(exportJobs.id, exportId),
        eq(exportJobs.organizationId, organizationId),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  return toExportJobRecord(row.job, {
    requestedByEmail: row.requestedByEmail,
    outputFileName: row.outputFileName,
    outputFileSizeBytes: row.outputFileSizeBytes,
  });
}

export async function listExportJobsPaginated(input: {
  organizationId: number;
  page: number;
  limit: number;
  status?: ExportJobStatus;
}): Promise<PaginatedResult<ExportJobRecord>> {
  const conditions = [eq(exportJobs.organizationId, input.organizationId)];
  if (input.status) {
    conditions.push(eq(exportJobs.status, input.status));
  }
  const whereClause = and(...conditions);
  const offset = (input.page - 1) * input.limit;

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(exportJobs)
    .where(whereClause);

  const rows = await db
    .select({
      job: exportJobs,
      requestedByEmail: users.email,
      outputFileName: storedFiles.safeName,
      outputFileSizeBytes: storedFiles.sizeBytes,
    })
    .from(exportJobs)
    .leftJoin(users, eq(exportJobs.requestedByUserId, users.id))
    .leftJoin(storedFiles, eq(exportJobs.outputFileId, storedFiles.id))
    .where(whereClause)
    .orderBy(desc(exportJobs.createdAt))
    .limit(input.limit)
    .offset(offset);

  const totalPages = Math.max(1, Math.ceil(total / input.limit));
  return {
    items: rows.map((r) =>
      toExportJobRecord(r.job, {
        requestedByEmail: r.requestedByEmail,
        outputFileName: r.outputFileName,
        outputFileSizeBytes: r.outputFileSizeBytes,
      }),
    ),
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function claimQueuedExportJobs(
  limit: number,
  minQueueAgeMs = 0,
): Promise<(typeof exportJobs.$inferSelect)[]> {
  const now = new Date();
  // Release any stuck RUNNING locks older than 5 minutes
  const staleBefore = new Date(now.getTime() - 5 * 60 * 1000);
  await db
    .update(exportJobs)
    .set({ status: 'QUEUED', lockedAt: null, updatedAt: now })
    .where(
      and(eq(exportJobs.status, 'RUNNING'), lt(exportJobs.lockedAt, staleBefore)),
    );

  const queueCond =
    minQueueAgeMs > 0
      ? and(
          eq(exportJobs.status, 'QUEUED'),
          lt(exportJobs.updatedAt, new Date(now.getTime() - minQueueAgeMs)),
        )
      : eq(exportJobs.status, 'QUEUED');

  const candidates = await db
    .select()
    .from(exportJobs)
    .where(queueCond)
    .orderBy(exportJobs.createdAt)
    .limit(limit);

  const claimed: (typeof exportJobs.$inferSelect)[] = [];
  for (const job of candidates) {
    const [locked] = await db
      .update(exportJobs)
      .set({
        status: 'RUNNING',
        lockedAt: now,
        attemptCount: sql`${exportJobs.attemptCount} + 1`,
        updatedAt: now,
      })
      .where(and(eq(exportJobs.id, job.id), eq(exportJobs.status, 'QUEUED')))
      .returning();

    if (locked) {
      claimed.push(locked);
    }
  }

  return claimed;
}

export async function markExportJobCompleted(input: {
  exportJobId: number;
  rowCount: number;
  outputFileId: number;
  expiresAt: Date;
}): Promise<ExportJobRecord> {
  const now = new Date();
  const [updated] = await db
    .update(exportJobs)
    .set({
      status: 'COMPLETED',
      rowCount: input.rowCount,
      outputFileId: input.outputFileId,
      errorMessage: null,
      lockedAt: null,
      expiresAt: input.expiresAt,
      completedAt: now,
      updatedAt: now,
    })
    .where(eq(exportJobs.id, input.exportJobId))
    .returning();

  return toExportJobRecord(updated);
}

export async function markExportJobFailed(input: {
  exportJobId: number;
  errorMessage: string;
}): Promise<ExportJobRecord> {
  const now = new Date();
  const [updated] = await db
    .update(exportJobs)
    .set({
      status: 'FAILED',
      errorMessage: input.errorMessage.slice(0, 1000),
      lockedAt: null,
      updatedAt: now,
    })
    .where(eq(exportJobs.id, input.exportJobId))
    .returning();

  return toExportJobRecord(updated);
}

export async function requeueFailedExportJob(input: {
  organizationId: number;
  exportJobId: number;
}): Promise<ExportJobRecord> {
  const [existing] = await db
    .select()
    .from(exportJobs)
    .where(
      and(
        eq(exportJobs.id, input.exportJobId),
        eq(exportJobs.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new NotFoundError('Export job was not found.');
  }
  if (existing.status !== 'FAILED' && existing.status !== 'EXPIRED') {
    throw new ValidationError(
      `Only FAILED or EXPIRED export jobs can be retried (current status: ${existing.status}).`,
    );
  }
  if (existing.attemptCount >= existing.maxAttempts) {
    throw new ConflictError(
      `Export job has reached maximum retry attempts (${existing.maxAttempts}).`,
    );
  }

  const [updated] = await db
    .update(exportJobs)
    .set({
      status: 'QUEUED',
      errorMessage: null,
      lockedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(exportJobs.id, existing.id))
    .returning();

  return toExportJobRecord(updated);
}

export async function listExpiredCompletedExports(): Promise<
  (typeof exportJobs.$inferSelect)[]
> {
  const now = new Date();
  return db
    .select()
    .from(exportJobs)
    .where(
      and(
        eq(exportJobs.status, 'COMPLETED'),
        lt(exportJobs.expiresAt, now),
      ),
    );
}

export async function markExportJobExpired(exportJobId: number): Promise<void> {
  await db
    .update(exportJobs)
    .set({
      status: 'EXPIRED',
      updatedAt: new Date(),
    })
    .where(eq(exportJobs.id, exportJobId));
}

export async function countActiveInFlightStorageAndExportOperations(): Promise<number> {
  const now = new Date();
  const [{ activeUploads }] = await db
    .select({ activeUploads: sql<number>`count(*)::int` })
    .from(fileUploadSessions)
    .where(
      and(
        inArray(fileUploadSessions.status, ['UPLOADING', 'FINALIZING']),
        sql`${fileUploadSessions.expiresAt} > ${now}`,
      ),
    );

  const [{ activeExports }] = await db
    .select({ activeExports: sql<number>`count(*)::int` })
    .from(exportJobs)
    .where(inArray(exportJobs.status, ['QUEUED', 'RUNNING']));

  return Number(activeUploads ?? 0) + Number(activeExports ?? 0);
}
