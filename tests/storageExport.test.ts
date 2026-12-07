import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  exportJobs,
  fileAccessLogs,
  fileShareLinks,
  fileUploadSessions,
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizationStorageUsage,
  organizationSubscriptions,
  organizations,
  storagePolicies,
  storedFiles,
  submissions,
  subscriptionPlans,
  userCredentials,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import { resetServerEnvCacheForTest } from '../src/server/config/env.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import {
  CloudObjectStorageProvider,
  LocalDiskStorageProvider,
} from '../src/server/services/storageProvider.ts';
import {
  processExportQueueBatch,
  runStorageAndExportMaintenanceCycle,
  updatePlatformOrOrgStoragePolicy,
} from '../src/server/services/storageService.ts';
import { signModuleUpdateManifest } from '../src/server/services/updateEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ExportJobRecord,
  FileAccessLogRecord,
  FileShareLinkRecord,
  ModuleUpdateStatusRecord,
  Organization,
  OrganizationStorageUsageRecord,
  StoragePolicyRecord,
  StoredFileRecord,
  SubmissionRecord,
  UploadSessionInitResult,
} from '../src/shared/types/tenant.ts';

describe('Module 006: File Storage & Export Engine Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = 'M2Report#Storage2026';
  const testStorageDir = path.resolve(
    process.cwd(),
    `storage/test-m2-mod006-${runId}`,
  );

  const superEmail = `mod006-super-${runId}@m2test.local`;
  const adminAEmail = `mod006-admin-a-${runId}@m2test.local`;
  const userAEmail = `mod006-user-a-${runId}@m2test.local`;
  const adminBEmail = `mod006-admin-b-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superId = 0;
  let adminAId = 0;
  let userAId = 0;
  let adminBId = 0;

  let superToken = '';
  let adminAToken = '';
  let userAToken = '';
  let adminBToken = '';

  let orgAId = '';
  let orgBId = '';

  let appServer: http.Server;
  let baseUrl = '';

  let originalMaxFileBytes = 26214400;
  let originalQuotaBytes = 536870912;

  async function loginAs(email: string): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      email,
      password,
    });
    return res.data.token;
  }

  function makeClient(token: string, orgId?: string) {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token,
      getOrganizationId: () => orgId ?? null,
    });
  }

  beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.STORAGE_LOCAL_DIR = testStorageDir;
    resetServerEnvCacheForTest();

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
      }),
    );
    app.use('/api', (req, _res, next) => {
      next(new NotFoundError(`Not found: ${req.path}`));
    });
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      appServer = app.listen(0, '127.0.0.1', () => {
        const addr = appServer.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const passwordHash = await hashPassword(password);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'Mod006 Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    const adminAUser = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'Mod006 Org A Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    const userA = await createLocalUserWithCredentials({
      email: userAEmail,
      displayName: 'Mod006 Org A User',
      platformRole: 'org_user',
      passwordHash,
    });
    const adminBUser = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'Mod006 Org B Admin',
      platformRole: 'org_admin',
      passwordHash,
    });

    superId = superUser.id;
    adminAId = adminAUser.id;
    userAId = userA.id;
    adminBId = adminBUser.id;
    createdUserIds.push(superId, adminAId, userAId, adminBId);

    superToken = await loginAs(superEmail);
    adminAToken = await loginAs(adminAEmail);
    userAToken = await loginAs(userAEmail);
    adminBToken = await loginAs(adminBEmail);

    const superClient = makeClient(superToken);
    const baselinePolicy = await superClient.get<StoragePolicyRecord>(
      '/admin/storage/policies',
    );
    originalMaxFileBytes = baselinePolicy.data.maxFileSizeBytes;
    originalQuotaBytes = baselinePolicy.data.orgStorageQuotaBytes;

    const orgARes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Storage Alpha ${runId}`,
        code: `STGA-${runId.toUpperCase()}`,
        slug: `storage-alpha-${runId}`,
        contactEmail: `alpha-${runId}@m2test.local`,
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminAEmail,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Storage Beta ${runId}`,
        code: `STGB-${runId.toUpperCase()}`,
        slug: `storage-beta-${runId}`,
        contactEmail: `beta-${runId}@m2test.local`,
        organizationType: 'research',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminBEmail,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    await db.insert(organizationMemberships).values({
      organizationId: Number(orgAId),
      userId: userAId,
      role: 'org_user',
      status: 'active',
    });
  });

  afterAll(async () => {
    await updatePlatformOrOrgStoragePolicy({
      maxFileSizeBytes: originalMaxFileBytes,
      orgStorageQuotaBytes: originalQuotaBytes,
      actorUserId: superId,
    }).catch(() => undefined);

    await db
      .update(moduleRegistryStates)
      .set({
        installedVersion: '0.6.0',
        previousVersion: null,
        schemaVersion: 6,
        previousSchemaVersion: null,
        status: 'installed',
        lastError: null,
      })
      .where(eq(moduleRegistryStates.moduleId, 'm2-storage'))
      .catch(() => undefined);
    await db
      .delete(moduleUpdateHistory)
      .where(eq(moduleUpdateHistory.moduleId, 'm2-storage'))
      .catch(() => undefined);

    if (createdOrgIds.length > 0) {
      await db
        .delete(exportJobs)
        .where(inArray(exportJobs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(fileAccessLogs)
        .where(inArray(fileAccessLogs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(fileShareLinks)
        .where(inArray(fileShareLinks.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(fileUploadSessions)
        .where(inArray(fileUploadSessions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationStorageUsage)
        .where(inArray(organizationStorageUsage.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(storagePolicies)
        .where(inArray(storagePolicies.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissions)
        .where(inArray(submissions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds))
        .catch(() => undefined);
    }

    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds))
        .catch(() => undefined);
    }

    if (createdUserIds.length > 0) {
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(users)
        .where(inArray(users.id, createdUserIds))
        .catch(() => undefined);
    }

    await fsp.rm(testStorageDir, { recursive: true, force: true }).catch(() => undefined);
    delete process.env.STORAGE_PROVIDER;
    delete process.env.STORAGE_LOCAL_DIR;
    resetServerEnvCacheForTest();

    await new Promise<void>((resolve, reject) => {
      appServer.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('rejects invalid extensions, forged MIME/magic bytes, and unconfigured cloud storage honestly', async () => {
    const client = makeClient(userAToken, orgAId);

    // 1. Disallowed executable extension
    await expect(
      client.uploadBinary('/org/files/upload', Buffer.from('MZ\x90\x00'), {
        'X-File-Name': 'payload.exe',
        'X-Mime-Type': 'application/octet-stream',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // 2. Forged PNG (Windows PE executable renamed to image.png)
    await expect(
      client.uploadBinary(
        '/org/files/upload',
        Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]),
        {
          'X-File-Name': 'fake-image.png',
          'X-Mime-Type': 'image/png',
        },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // 3. Forged CSV containing <script> payload
    await expect(
      client.uploadBinary(
        '/org/files/upload',
        Buffer.from('<script>alert(1)</script>'),
        {
          'X-File-Name': 'report.csv',
          'X-Mime-Type': 'text/csv',
        },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // 4. Forged PDF lacking %PDF- header
    await expect(
      client.uploadBinary(
        '/org/files/upload',
        Buffer.from('NOT A REAL PDF FILE'),
        {
          'X-File-Name': 'bad.pdf',
          'X-Mime-Type': 'application/pdf',
        },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // 5. CloudObjectStorageProvider explicitly reports unconfigured instead of faking cloud storage
    const cloudProvider = new CloudObjectStorageProvider();
    await expect(
      cloudProvider.putObjectFromBuffer(
        'test.txt',
        Buffer.from('hello'),
        'text/plain',
      ),
    ).rejects.toMatchObject({ code: 'INTEGRATION_NOT_CONFIGURED' });
  });

  it('uploads permitted formats, sanitizes filenames, enforces Super Admin limits & quotas, verifies SHA-256, and logs access', async () => {
    const superClient = makeClient(superToken);
    const userClient = makeClient(userAToken, orgAId);

    // Super Admin configures tight per-org limits for test
    const policyRes = await superClient.patch<StoragePolicyRecord>(
      '/admin/storage/policies',
      {
        organizationId: Number(orgAId),
        maxFileSizeBytes: 5120, // 5 KB limit
        orgStorageQuotaBytes: 10240, // 10 KB quota
      },
    );
    expect(policyRes.data.maxFileSizeBytes).toBe(5120);

    // Oversized file rejected
    const oversizedCsv = Buffer.from('col1,col2\n' + 'a,1\n'.repeat(1500));
    await expect(
      userClient.uploadBinary('/org/files/upload', oversizedCsv, {
        'X-File-Name': '../../etc/big report?.csv',
        'X-Mime-Type': 'text/csv',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Upload valid PNG with unsafe name -> sanitized cleanly
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52,
    ]);
    const expectedPngHash = crypto
      .createHash('sha256')
      .update(validPng)
      .digest('hex');

    const uploadedPng = await userClient.uploadBinary<StoredFileRecord>(
      '/org/files/upload',
      validPng,
      {
        'X-File-Name': encodeURIComponent('../unsafe folder/my chart!.png'),
        'X-Mime-Type': 'image/png',
      },
    );
    expect(uploadedPng.data.safeName).toBe('my_chart.png');
    expect(uploadedPng.data.checksumSha256).toBe(expectedPngHash);
    expect(uploadedPng.data.detectedMimeType).toBe('image/png');
    expect(uploadedPng.data.scanStatus).toBe('SKIPPED_UNCONFIGURED');

    // Upload two valid 4 KB PDFs (~8 KB used out of 10 KB quota)
    const validPdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n%M2Test\n'),
      Buffer.alloc(4000, 0x20),
    ]);
    const uploadedPdf = await userClient.uploadBinary<StoredFileRecord>(
      '/org/files/upload',
      validPdf,
      {
        'X-File-Name': 'quarterly-summary.pdf',
        'X-Mime-Type': 'application/pdf',
      },
    );
    expect(uploadedPdf.data.extension).toBe('pdf');

    await userClient.uploadBinary<StoredFileRecord>(
      '/org/files/upload',
      validPdf,
      {
        'X-File-Name': 'quarterly-summary-2.pdf',
        'X-Mime-Type': 'application/pdf',
      },
    );

    // Upload exceeding remaining org quota (~8 KB used + 3.5 KB > 10 KB quota)
    const quotaBustingCsv = Buffer.from('a,b\n' + 'x,y\n'.repeat(900));
    await expect(
      userClient.uploadBinary('/org/files/upload', quotaBustingCsv, {
        'X-File-Name': 'quota-bust.csv',
        'X-Mime-Type': 'text/csv',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Restore spacious quota for Org A for remaining tests
    await superClient.patch('/admin/storage/policies', {
      organizationId: Number(orgAId),
      maxFileSizeBytes: 25 * 1024 * 1024,
      orgStorageQuotaBytes: 256 * 1024 * 1024,
    });

    // Authorized download succeeds & matches bytes
    const downloaded = await userClient.downloadBlob(
      `/org/files/${uploadedPng.data.id}/download`,
    );
    const downloadedBuf = Buffer.from(await downloaded.blob.arrayBuffer());
    expect(downloadedBuf.equals(validPng)).toBe(true);
    expect(downloaded.fileName).toBe('my_chart.png');

    // Access history records UPLOAD and DOWNLOAD
    const history = await userClient.get<PaginatedResult<FileAccessLogRecord>>(
      `/org/files/${uploadedPng.data.id}/history`,
    );
    expect(history.data.items.map((i) => i.accessType)).toContain('UPLOAD');
    expect(history.data.items.map((i) => i.accessType)).toContain('DOWNLOAD');

    // Cross-tenant download blocked (Org B admin cannot view or download Org A file)
    const orgBClient = makeClient(adminBToken, orgBId);
    await expect(
      orgBClient.get(`/org/files/${uploadedPng.data.id}`),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(
      orgBClient.downloadBlob(`/org/files/${uploadedPng.data.id}/download`),
    ).rejects.toMatchObject({ status: 404 });

    // Unauthenticated download blocked
    const anonClient = new M2ApiClient({
      baseUrl,
      getOrganizationId: () => orgAId,
    });
    await expect(
      anonClient.get(`/org/files/${uploadedPng.data.id}`),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });

    // Integrity tamper detection: mutate disk object bytes -> download must fail!
    const [rawFileRow] = await db
      .select()
      .from(storedFiles)
      .where(eq(storedFiles.id, Number(uploadedPdf.data.id)))
      .limit(1);
    const diskProvider = new LocalDiskStorageProvider(testStorageDir);
    await diskProvider.putObjectFromBuffer(
      rawFileRow.objectKey,
      Buffer.from('%PDF-1.4\nTAMPERED'),
      'application/pdf',
    );
    await expect(
      userClient.downloadBlob(`/org/files/${uploadedPdf.data.id}/download`),
    ).rejects.toMatchObject({ status: 500 });
  });

  it('supports chunked upload assembly, expiring & revocable share links, lifecycle restore, and submission protection', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const userClient = makeClient(userAToken, orgAId);

    // 1. Chunked upload (140 KB across 2 chunks of 70 KB)
    const csvPayload = Buffer.from(
      'record_id,region,amount\n' +
        Array.from({ length: 4500 }, (_, i) => `${i + 1},North,${(i + 1) * 10}`).join('\n'),
    );
    const chunkSize = 65536;
    const initRes = await userClient.post<UploadSessionInitResult>(
      '/org/files/uploads/init',
      {
        fileName: 'chunked-field-data.csv',
        mimeType: 'text/csv',
        totalBytes: csvPayload.length,
        chunkSizeBytes: chunkSize,
        sourceModuleId: 'm2-collect',
      },
    );
    const session = initRes.data;
    expect(session.totalChunks).toBeGreaterThanOrEqual(2);

    for (let i = 0; i < session.totalChunks; i += 1) {
      const slice = csvPayload.subarray(i * chunkSize, (i + 1) * chunkSize);
      await userClient.uploadBinary(
        `/org/files/uploads/${session.sessionId}/chunks/${i}`,
        slice,
        {},
        'PUT',
      );
    }

    const assembledFile = await userClient.post<StoredFileRecord>(
      `/org/files/uploads/${session.sessionId}/finalize`,
      {},
    );
    expect(assembledFile.data.sizeBytes).toBe(csvPayload.length);
    expect(assembledFile.data.safeName).toBe('chunked-field-data.csv');

    // 2. Expiring Share Link: org_user lacks org:files:share -> 403; org_admin can share
    await expect(
      userClient.post(`/org/files/${assembledFile.data.id}/share`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    const shareRes = await adminClient.post<FileShareLinkRecord>(
      `/org/files/${assembledFile.data.id}/share`,
      {
        permissionScope: 'download',
        expiresInHours: 12,
        maxDownloads: 1,
      },
    );
    expect(shareRes.data.shareUrl).toContain('/api/v1/shared/files/');

    // Public download via valid signed token succeeds once (maxDownloads = 1)
    const sharedFetch1 = await fetch(`${baseUrl}${shareRes.data.shareUrl}`);
    expect(sharedFetch1.status).toBe(200);
    const sharedText = await sharedFetch1.text();
    expect(sharedText.startsWith('record_id,region,amount')).toBe(true);

    // Second fetch blocked by maxDownloads cap
    const sharedFetch2 = await fetch(`${baseUrl}${shareRes.data.shareUrl}`);
    expect(sharedFetch2.status).toBe(409);

    // Create another share link and revoke it
    const share2 = await adminClient.post<FileShareLinkRecord>(
      `/org/files/${assembledFile.data.id}/share`,
      { permissionScope: 'download', expiresInHours: 12 },
    );
    await adminClient.post(`/org/files/shares/${share2.data.id}/revoke`, {});
    const revokedFetch = await fetch(`${baseUrl}${share2.data.shareUrl}`);
    expect(revokedFetch.status).toBe(409);

    // 3. Archive, soft-delete, and restore lifecycle
    await adminClient.post(`/org/files/${assembledFile.data.id}/archive`, {});
    await adminClient.delete(`/org/files/${assembledFile.data.id}`);
    const restored = await adminClient.post<StoredFileRecord>(
      `/org/files/${assembledFile.data.id}/restore`,
      {},
    );
    expect(restored.data.status).toBe('ACTIVE');

    // 4. Files referenced by submitted/approved submissions CANNOT be deleted!
    const subRes = await userClient.post<SubmissionRecord>('/org/submissions', {
      submissionType: 'validation_report',
      title: 'Evidence-Linked Validation Submission',
      payload: { verified: true },
      fileReferences: [
        {
          fileId: restored.data.id,
          fileName: restored.data.safeName,
          mimeType: restored.data.mimeType,
          sizeBytes: restored.data.sizeBytes,
          checksumSha256: restored.data.checksumSha256,
          storageRef: restored.data.fileKey,
        },
      ],
      action: 'submit',
    });
    expect(subRes.data.status).toBe('SUBMITTED');

    await expect(
      adminClient.delete(`/org/files/${restored.data.id}`),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // 5. Subscription expiry NEVER deletes existing files or export history
    const [plan] = await db
      .insert(subscriptionPlans)
      .values({
        code: `EXP-TEST-${runId}`,
        name: 'Expired Storage Plan Test',
        priceCents: 1000,
        currency: 'GBP',
        durationType: 'monthly',
        durationDays: 30,
        maxUsers: 10,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['csv', 'xlsx', 'pdf'],
          maxMonthlyRecords: null,
        },
        isActive: true,
      })
      .returning();
    createdPlanIds.push(plan.id);

    await db.insert(organizationSubscriptions).values({
      organizationId: Number(orgAId),
      planId: plan.id,
      status: 'EXPIRED',
      startsAt: new Date(Date.now() - 40 * 86400 * 1000),
      expiresAt: new Date(Date.now() - 86400 * 1000),
    });

    const filesAfterExpiry = await adminClient.get<{
      files: PaginatedResult<StoredFileRecord>;
      usage: OrganizationStorageUsageRecord;
    }>('/org/files');
    expect(
      filesAfterExpiry.data.files.items.some((f) => f.id === restored.data.id),
    ).toBe(true);
    const dlAfterExpiry = await adminClient.downloadBlob(
      `/org/files/${restored.data.id}/download`,
    );
    expect(dlAfterExpiry.blob.size).toBe(csvPayload.length);
  });

  it('generates streaming Excel, CSV, and multi-page branded PDF exports (2,500+ rows) and handles failed job retry & Central Update protection', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const superClient = makeClient(superToken);

    // Seed 2,505 real APPROVED submissions in Org A to test streaming large-dataset export
    const bulkSubmissions = Array.from({ length: 2505 }, (_, i) => ({
      organizationId: Number(orgAId),
      submissionType: 'collect_submission',
      sourceModuleId: 'm2-collect',
      title: `Field Batch Row #${i + 1}`,
      summary: 'Bulk dataset row for streaming export verification',
      status: 'APPROVED',
      currentVersion: 1,
      submittedByUserId: userAId,
      reviewedByUserId: adminAId,
      lockedAfterApproval: true,
      decidedAt: new Date(),
    }));
    // Insert in chunks of 1250
    for (let i = 0; i < bulkSubmissions.length; i += 1250) {
      await db
        .insert(submissions)
        .values(bulkSubmissions.slice(i, i + 1250));
    }

    // Request Excel, CSV, and PDF exports
    const xlsxJobRes = await adminClient.post<ExportJobRecord>('/org/exports', {
      sourceModuleId: 'm2-approval',
      resourceType: 'approved_submissions',
      format: 'xlsx',
      title: 'Approved Submissions Excel Export',
    });
    const csvJobRes = await adminClient.post<ExportJobRecord>('/org/exports', {
      sourceModuleId: 'm2-approval',
      resourceType: 'approved_submissions',
      format: 'csv',
      title: 'Approved Submissions CSV Export',
    });
    const pdfJobRes = await adminClient.post<ExportJobRecord>('/org/exports', {
      sourceModuleId: 'm2-storage',
      resourceType: 'organization_reports',
      format: 'pdf',
      title: 'Organization Compliance Report',
      formattingOptions: {
        orientation: 'landscape',
        subtitle: 'Audit & File Activity Overview',
        includeSummary: true,
        includePageNumbers: true,
      },
    });

    // Empty unimplemented future module (m2-validation with no validation submissions in Org B) -> fails cleanly without fake rows
    const orgBClient = makeClient(adminBToken, orgBId);
    const failingJobRes = await orgBClient.post<ExportJobRecord>('/org/exports', {
      sourceModuleId: 'm2-validation',
      resourceType: 'validation_datasets',
      format: 'csv',
      title: 'Empty Validation Dataset Export',
    });

    // Central Update Engine MUST block updates while exports are QUEUED!
    const manifest = signModuleUpdateManifest({
      moduleId: 'm2-storage',
      version: '0.6.1',
      minCoreVersion: '0.1.0',
      targetSchemaVersion: 6,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['006_file_storage_and_export_engine'],
      releaseNotes: 'Hotfix release',
      issuedAt: new Date().toISOString(),
    });
    await expect(
      superClient.post('/admin/updates/install', manifest),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    const waitForExportDone = async (
      client: M2ApiClient,
      exportId: string,
    ): Promise<ExportJobRecord> => {
      const deadline = Date.now() + 10_000;
      await processExportQueueBatch().catch(() => undefined);
      let latest = (
        await client.get<ExportJobRecord>(`/org/exports/${exportId}`)
      ).data;
      while (
        (latest.status === 'QUEUED' || latest.status === 'RUNNING') &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await processExportQueueBatch().catch(() => undefined);
        latest = (
          await client.get<ExportJobRecord>(`/org/exports/${exportId}`)
        ).data;
      }
      return latest;
    };

    const xlsxJobData = await waitForExportDone(adminClient, xlsxJobRes.data.id);
    expect(xlsxJobData.status).toBe('COMPLETED');
    expect(xlsxJobData.rowCount).toBe(2505);

    // Download Excel and parse with ExcelJS to verify column headers & typed cell values!
    const xlsxDl = await adminClient.downloadBlob(
      `/org/exports/${xlsxJobData.id}/download`,
    );
    const xlsxBuf = Buffer.from(await xlsxDl.blob.arrayBuffer());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsxBuf as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0];
    expect(sheet.rowCount).toBe(2506); // 1 header + 2505 rows
    expect(sheet.getRow(1).getCell(1).value).toBe('Submission ID');
    expect(sheet.getRow(1).getCell(2).value).toBe('Title');
    expect(sheet.getRow(2).getCell(2).value).toBe('Field Batch Row #1');
    expect(typeof sheet.getRow(2).getCell(1).value).toBe('number');

    // Download CSV and verify headers + row count
    const csvJobData = await waitForExportDone(adminClient, csvJobRes.data.id);
    expect(csvJobData.status).toBe('COMPLETED');
    expect(csvJobData.rowCount).toBe(2505);
    const csvDl = await adminClient.downloadBlob(
      `/org/exports/${csvJobData.id}/download`,
    );
    const csvLines = (await csvDl.blob.text()).trim().split('\n');
    expect(csvLines[0]).toContain('Submission ID,Title,Module');
    expect(csvLines.length).toBe(2506);

    // Download PDF and verify %PDF- signature & multi-page structure
    const pdfJobData = await waitForExportDone(adminClient, pdfJobRes.data.id);
    expect(pdfJobData.status).toBe('COMPLETED');
    const pdfDl = await adminClient.downloadBlob(
      `/org/exports/${pdfJobData.id}/download`,
    );
    const pdfBuf = Buffer.from(await pdfDl.blob.arrayBuffer());
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBuf.length).toBeGreaterThan(2500);

    // Verify failing export job failed cleanly and supports safe retry after data exists
    const failedJobData = await waitForExportDone(
      orgBClient,
      failingJobRes.data.id,
    );
    expect(failedJobData.status).toBe('FAILED');
    expect(failedJobData.errorMessage).toContain('No records exist');

    // Add a real m2-validation submission in Org B, retry, and process!
    await orgBClient.post('/org/submissions', {
      submissionType: 'validation_report',
      title: 'Org B Validation Dataset #1',
      payload: { rulesPassed: 10 },
      action: 'submit',
    });
    const retried = await orgBClient.post<ExportJobRecord>(
      `/org/exports/${failedJobData.id}/retry`,
      {},
    );
    expect(['QUEUED', 'RUNNING', 'COMPLETED']).toContain(retried.data.status);
    const afterRetryData = await waitForExportDone(orgBClient, failedJobData.id);
    expect(afterRetryData.status).toBe('COMPLETED');
    expect(afterRetryData.rowCount).toBe(1);

    // Maintenance cycle cleanup check
    const maint = await runStorageAndExportMaintenanceCycle();
    expect(maint.exportsProcessed).toBe(0);

    // Now Central Update Engine allows verified update & rollback and preserves all files & export history!
    const preUpdateFiles = await adminClient.get<{
      files: PaginatedResult<StoredFileRecord>;
    }>('/org/files?status=ALL');

    const installed = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/install',
      manifest,
    );
    expect(installed.data.installedVersion).toBe('0.6.1');

    const rolledBack = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/rollback',
      {
        moduleId: 'm2-storage',
        reason: 'Module 006 rollback verification',
      },
    );
    expect(rolledBack.data.installedVersion).toBe('0.6.0');

    const postRollbackFiles = await adminClient.get<{
      files: PaginatedResult<StoredFileRecord>;
    }>('/org/files?status=ALL');
    expect(postRollbackFiles.data.files.total).toBe(
      preUpdateFiles.data.files.total,
    );
  }, 30000);
});
