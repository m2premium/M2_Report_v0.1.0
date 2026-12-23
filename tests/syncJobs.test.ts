import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryCollectStore } from '../src/client/lib/collectOfflineStore.ts';
import {
  createNewLocalDraft,
  downloadAndCacheFormVersion,
  enqueueDraftForOfflineSync,
  processCollectSyncQueue,
  resolveCollectDraftConflict,
  syncSingleDraft,
} from '../src/client/lib/collectSyncEngine.ts';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import {
  enqueuePersistentBackgroundJob,
  markBackgroundJobForcedRunningForTest,
} from '../src/db/backgroundJobRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  backgroundJobs,
  collectFormAssignments,
  collectForms,
  collectFormVersions,
  collectRecords,
  collectRepeatEntries,
  collectSyncLogs,
  exportJobs,
  forwardingAttempts,
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationStorageUsage,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  reportRuns,
  storedFiles,
  submissionDecisions,
  submissionForwardingQueue,
  submissions,
  submissionVersions,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userRoleAssignments,
  users,
  workflowNotifications,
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
  processBackgroundJobBatch,
  recoverJobsOnStartup,
} from '../src/server/services/backgroundJobService.ts';
import { signModuleUpdateManifest } from '../src/server/services/updateEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  CollectFormRecord,
  CollectFormSchema,
  CollectSubmissionRecord,
  CollectSyncLogRecord,
} from '../src/shared/types/collect.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  BackgroundJobQueueSummary,
  BackgroundJobRecord,
  BatchSyncResponse,
  OfflineSyncProgressSnapshot,
  ServerSyncStatusOverview,
} from '../src/shared/types/syncJobs.ts';
import type {
  Organization,
  SubmissionDetailBundle,
} from '../src/shared/types/tenant.ts';

describe('Module 011: Offline Synchronization & Background Jobs Engine', () => {
  const runId = `m11-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const testStorageDir = path.resolve(
    process.cwd(),
    `.test-storage-m011-${runId}`,
  );
  const password = 'SyncJobsPass#2026!';

  let appServer: http.Server;
  let mockCentralServer: http.Server;
  let baseUrl = '';
  let mockCentralUrl = '';
  const centralReceipts: Array<{ receiptId: string; body: unknown }> = [];

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  const superEmail = `sa-${runId}@m2test.local`;
  const adminAEmail = `adma-${runId}@m2test.local`;
  const adminBEmail = `admb-${runId}@m2test.local`;
  const user1Email = `u1-${runId}@m2test.local`;
  const user2Email = `u2-${runId}@m2test.local`;

  let superId = 0;
  let adminAId = 0;
  let adminBId = 0;
  let user1Id = 0;
  let user2Id = 0;

  let orgAId = '';
  let orgBId = '';

  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let user1Token = '';
  let user2Token = '';

  let formId = '';
  let formV1Id = '';
  let formV2Id = '';

  async function loginAs(email: string): Promise<string> {
    const client = new M2ApiClient({ baseUrl });
    const res = await client.post<{ token: string }>('/auth/login', {
      email,
      password,
    });
    return res.data.token;
  }

  function makeClient(
    token: string,
    orgId?: string,
    customBaseUrl?: string,
  ): M2ApiClient {
    return new M2ApiClient({
      baseUrl: customBaseUrl ?? baseUrl,
      getAccessToken: () => token,
      getOrganizationId: () => orgId ?? null,
    });
  }

  beforeAll(async () => {
    const centralApp = express();
    centralApp.use(express.json({ limit: '2mb' }));
    centralApp.post('/ingest', (req, res) => {
      const receiptId = `M2-CENT-M11-${centralReceipts.length + 1}`;
      centralReceipts.push({ receiptId, body: req.body });
      res.status(200).json({
        receiptId,
        accepted: true,
      });
    });

    await new Promise<void>((resolve) => {
      mockCentralServer = centralApp.listen(0, '127.0.0.1', () => {
        const addr = mockCentralServer.address();
        if (addr && typeof addr !== 'string') {
          mockCentralUrl = `http://127.0.0.1:${addr.port}/ingest`;
        }
        resolve();
      });
    });

    process.env.STORAGE_PROVIDER = 'local';
    process.env.STORAGE_LOCAL_DIR = testStorageDir;
    process.env.CENTRAL_SERVER_ALLOWED_HOSTS = '127.0.0.1';
    process.env.CENTRAL_SERVER_URL = mockCentralUrl;
    process.env.CENTRAL_SERVER_API_TOKEN = `central-m11-${runId}`;
    resetServerEnvCacheForTest();

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '5mb' }));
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

    const pwdHash = await hashPassword(password);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'M11 Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    const adminAUser = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'M11 Alpha Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    const adminBUser = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'M11 Beta Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });

    superId = superUser.id;
    adminAId = adminAUser.id;
    adminBId = adminBUser.id;
    createdUserIds.push(superId, adminAId, adminBId);

    superToken = await loginAs(superEmail);
    const superClient = makeClient(superToken);

    const orgARes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Sync Alpha Org ${runId}`,
        code: `SYNA-${runId.slice(-6)}`,
        slug: `sync-alpha-${runId}`,
        contactEmail: `alpha-sync-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0101',
        address: '100 Offline Way',
        country: 'United Kingdom',
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminAEmail,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Sync Beta Org ${runId}`,
        code: `SYNB-${runId.slice(-6)}`,
        slug: `sync-beta-${runId}`,
        contactEmail: `beta-sync-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0102',
        address: '200 Isolated St',
        country: 'United Kingdom',
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminBEmail,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `M11-PLAN-${runId}`,
      name: 'M11 Sync & Jobs Enterprise',
      description: 'Supports Collect, Reporting, Storage, and Background Jobs',
      priceCents: 7900,
      currency: 'USD',
      durationType: 'monthly',
      maxUsers: 25,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['xlsx', 'csv', 'pdf'],
        maxMonthlyRecords: 500000,
      },
      isActive: true,
    });
    createdPlanIds.push(Number(planRes.data.id));

    adminAToken = await loginAs(
      orgARes.data.organization.orgUid ?? orgARes.data.organization.code,
    );
    adminBToken = await loginAs(
      orgBRes.data.organization.orgUid ?? orgBRes.data.organization.code,
    );

    for (const entry of [
      { orgId: orgAId, token: adminAToken, label: 'a' },
      { orgId: orgBId, token: adminBToken, label: 'b' },
    ]) {
      const orgAdminClient = makeClient(entry.token, entry.orgId);
      const initRes = await orgAdminClient.post<{
        subscription: { id: string };
        payment: { id: string };
      }>('/org/subscriptions/initiate', {
        planId: Number(planRes.data.id),
        idempotencyKey: `m011-init-${entry.label}-${runId}`,
      });
      await orgAdminClient.post(
        `/org/payments/${initRes.data.payment.id}/verify`,
        { simulateOutcome: 'succeeded' },
      );
      await superClient.post(
        `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
        { reason: 'Approved for Module 011 tests' },
      );
    }

    const adminAClient = makeClient(adminAToken, orgAId);
    const u1Res = await adminAClient.post<{ userId: string }>('/org/users', {
      email: user1Email,
      displayName: 'Collector Alpha One',
      password,
      memberRole: 'org_user',
      initialPermissions: [
        'collect:view',
        'collect:create',
        'collect:edit',
        'collect:export',
        'reports:view',
        'reports:export',
      ],
    });
    user1Id = Number(u1Res.data.userId);
    createdUserIds.push(user1Id);
    user1Token = await loginAs(user1Email);

    const u2Res = await adminAClient.post<{ userId: string }>('/org/users', {
      email: user2Email,
      displayName: 'Collector Alpha Two',
      password,
      memberRole: 'org_user',
      initialPermissions: [
        'collect:view',
        'collect:create',
        'collect:edit',
      ],
    });
    user2Id = Number(u2Res.data.userId);
    createdUserIds.push(user2Id);
    user2Token = await loginAs(user2Email);

    // Create a Collect Form with required validation rules & repeatable group
    const schemaV1: CollectFormSchema = {
      schemaFormatVersion: 1,
      title: 'Community Water Inspection',
      description: 'Offline inspection with repeatable water points',
      nodes: [
        {
          kind: 'question',
          id: 'fld_ward',
          name: 'ward_code',
          label: 'Ward Code',
          type: 'text',
          validation: {
            required: true,
            pattern: '^W-[0-9]{3}$',
            patternMessage: 'Ward Code must follow W-### format',
          },
        },
        {
          kind: 'question',
          id: 'fld_households',
          name: 'households_served',
          label: 'Households Served',
          type: 'number',
          validation: {
            required: true,
            min: 1,
            max: 10000,
          },
        },
        {
          kind: 'repeat_group',
          id: 'grp_points',
          name: 'water_points',
          label: 'Water Points',
          minRepeat: 0,
          maxRepeat: 20,
          children: [
            {
              kind: 'question',
              id: 'fld_pt_name',
              name: 'point_name',
              label: 'Pump / Borehole Name',
              type: 'text',
              validation: {
                required: true,
              },
            },
          ],
        },
      ],
    };

    const formRes = await adminAClient.post<{
      form: CollectFormRecord;
      version: { id: string };
    }>('/collect/forms', {
      formCode: `WTR-${runId.slice(-5).toUpperCase()}`,
      title: 'Community Water Inspection',
      description: 'Offline field survey for Module 011',
      schema: schemaV1,
      assignedUserIds: [user1Id, user2Id],
    });
    formId = formRes.data.form.id;
    formV1Id = formRes.data.version.id;
  }, 40_000);

  afterAll(async () => {
    delete process.env.STORAGE_PROVIDER;
    delete process.env.STORAGE_LOCAL_DIR;
    delete process.env.CENTRAL_SERVER_ALLOWED_HOSTS;
    delete process.env.CENTRAL_SERVER_URL;
    delete process.env.CENTRAL_SERVER_API_TOKEN;
    resetServerEnvCacheForTest();

    await Promise.all([
      new Promise<void>((resolve) =>
        appServer ? appServer.close(() => resolve()) : resolve(),
      ),
      new Promise<void>((resolve) =>
        mockCentralServer ? mockCentralServer.close(() => resolve()) : resolve(),
      ),
    ]);

    if (createdOrgIds.length > 0) {
      await db
        .delete(backgroundJobs)
        .where(inArray(backgroundJobs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(reportRuns)
        .where(inArray(reportRuns.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectSyncLogs)
        .where(inArray(collectSyncLogs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectRepeatEntries)
        .where(inArray(collectRepeatEntries.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectRecords)
        .where(inArray(collectRecords.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectFormAssignments)
        .where(inArray(collectFormAssignments.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectFormVersions)
        .where(inArray(collectFormVersions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectForms)
        .where(inArray(collectForms.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(exportJobs)
        .where(inArray(exportJobs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(workflowNotifications)
        .where(inArray(workflowNotifications.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(forwardingAttempts)
        .where(inArray(forwardingAttempts.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissionForwardingQueue)
        .where(inArray(submissionForwardingQueue.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissionDecisions)
        .where(inArray(submissionDecisions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissionVersions)
        .where(inArray(submissionVersions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissions)
        .where(inArray(submissions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(subscriptionAuditEvents)
        .where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(subscriptionApprovals)
        .where(inArray(subscriptionApprovals.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(paymentVerificationRecords)
        .where(inArray(paymentVerificationRecords.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(paymentTransactions)
        .where(inArray(paymentTransactions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationMemberPermissions)
        .where(inArray(organizationMemberPermissions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationStorageUsage)
        .where(inArray(organizationStorageUsage.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds))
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
        .delete(backgroundJobs)
        .where(inArray(backgroundJobs.createdByUserId, createdUserIds))
        .catch(() => undefined);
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

    await db
      .delete(moduleUpdateHistory)
      .where(eq(moduleUpdateHistory.moduleId, 'm2-sync-jobs'))
      .catch(() => undefined);
    await db
      .delete(moduleRegistryStates)
      .where(eq(moduleRegistryStates.moduleId, 'm2-sync-jobs'))
      .catch(() => undefined);

    await fsp
      .rm(testStorageDir, { recursive: true, force: true })
      .catch(() => undefined);
  });

  it('1. Offline draft persistence, durable syncQueue operations, network outage exponential backoff, chunked batch recovery, idempotency, REQUIRES_REVIEW & version conflicts', async () => {
    const collector1 = makeClient(user1Token, orgAId);
    const offlineStore = createMemoryCollectStore();

    // Download form while online and pin version
    const cachedV1 = await downloadAndCacheFormVersion({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      formId,
    });
    expect(cachedV1.formVersionId).toBe(formV1Id);
    expect(cachedV1.versionNumber).toBe(1);

    // Create two offline drafts while disconnected (with repeatable section)
    const baseDraft1 = createNewLocalDraft({
      organizationId: orgAId,
      userId: String(user1Id),
      form: cachedV1,
      title: 'Offline Pump Survey A',
    });
    const draft1 = {
      ...baseDraft1,
      rootAnswers: { ward_code: 'W-101', households_served: 45 },
      repeatEntries: [
        {
          entryKey: 'wp_1',
          parentEntryKey: null,
          groupPath: 'water_points',
          groupLabel: 'Water Points',
          repeatIndex: 0,
          depth: 1,
          answers: { point_name: 'North Solar Borehole' },
        },
      ],
    };

    const baseDraft2 = createNewLocalDraft({
      organizationId: orgAId,
      userId: String(user1Id),
      form: cachedV1,
      title: 'Offline Invalid Draft B',
    });
    const draft2 = {
      ...baseDraft2,
      rootAnswers: { ward_code: 'INVALID', households_served: 12 }, // invalid regex triggers REQUIRES_REVIEW
      repeatEntries: [
        {
          entryKey: 'wp_2',
          parentEntryKey: null,
          groupPath: 'water_points',
          groupLabel: 'Water Points',
          repeatIndex: 0,
          depth: 1,
          answers: { point_name: 'East Handpump' },
        },
      ],
    };

    // Save & resume locally before queueing (ensuring local persistence & non-overwrite)
    await offlineStore.putDraft(draft1);
    const resumed = await offlineStore.getDraft(draft1.localId);
    expect(resumed?.repeatEntries[0].answers.point_name).toBe(
      'North Solar Borehole',
    );
    expect(resumed?.formVersionNumber).toBe(1);

    // Enqueue both into durable syncQueue
    const q1 = await enqueueDraftForOfflineSync({
      store: offlineStore,
      draft: draft1,
    });
    const q2 = await enqueueDraftForOfflineSync({
      store: offlineStore,
      draft: draft2,
    });
    expect(q1.operation.status).toBe('PENDING');
    expect(q1.operation.submissionRef).toBe(draft1.clientSubmissionId);
    expect(q2.operation.payloadRef).toBe(draft2.localId);

    // Simulate unreachable network -> FAILED + exponential backoff nextRetryAt
    const offlineClient = makeClient(
      user1Token,
      orgAId,
      'http://127.0.0.1:9', // closed discard port fails fast
    );
    const failedRun = await processCollectSyncQueue({
      apiClient: offlineClient,
      store: offlineStore,
      organizationId: orgAId,
      userId: String(user1Id),
      includeFailed: true,
      chunkSize: 5,
    });
    expect(failedRun.processed).toBe(2);
    expect(failedRun.failed).toBe(2);

    const op1AfterFail = await offlineStore.getSyncOperation(
      q1.operation.operationId,
    );
    expect(op1AfterFail?.status).toBe('FAILED');
    expect(op1AfterFail?.retryCount).toBe(1);
    expect(op1AfterFail?.nextRetryAt).toBeTruthy();

    // Respecting backoff immediately skips items still inside cooldown window
    const skippedByBackoff = await processCollectSyncQueue({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      userId: String(user1Id),
      includeFailed: true,
      respectBackoff: true,
    });
    expect(skippedByBackoff.processed).toBe(0);

    // Reconnected manual/auto Sync Now (respectBackoff: false) -> batch executes via /sync/queue/batch with live progress
    const progressSnapshots: OfflineSyncProgressSnapshot[] = [];
    const recoveredRun = await processCollectSyncQueue({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      userId: String(user1Id),
      includeFailed: true,
      respectBackoff: false,
      chunkSize: 1, // force multi-chunk resumable batching
      onProgress: (snap) => progressSnapshots.push(snap),
    });
    expect(recoveredRun.processed).toBe(2);
    expect(recoveredRun.synced).toBe(1);
    expect(recoveredRun.requiresReview).toBe(1);
    expect(progressSnapshots.at(-1)?.percent).toBe(100);

    const syncedOp1 = await offlineStore.getSyncOperation(
      q1.operation.operationId,
    );
    expect(syncedOp1?.status).toBe('SYNCED');
    expect(syncedOp1?.serverRecordId).toBeTruthy();

    // draft2 transitioned cleanly to REQUIRES_REVIEW with field validationErrors
    const reviewOp2 = await offlineStore.getSyncOperation(
      q2.operation.operationId,
    );
    expect(reviewOp2?.status).toBe('REQUIRES_REVIEW');
    expect(reviewOp2?.validationErrors?.length).toBeGreaterThanOrEqual(1);
    expect(reviewOp2?.validationErrors?.[0]?.fieldName).toBe('ward_code');

    // Fix invalid field in draft2 and re-queue -> syncs cleanly
    const storedDraft2 = await offlineStore.getDraft(draft2.localId);
    expect(storedDraft2).toBeTruthy();
    await enqueueDraftForOfflineSync({
      store: offlineStore,
      draft: {
        ...storedDraft2!,
        rootAnswers: { ...storedDraft2!.rootAnswers, ward_code: 'W-202' },
      },
      operationType: 'COLLECT_RECORD_RESUBMIT',
    });
    const fixedRes = await syncSingleDraft({
      apiClient: collector1,
      store: offlineStore,
      localId: draft2.localId,
    });
    expect(fixedRes.status).toBe('SYNCED');

    // Idempotency protection: replaying identical batch operation returns DEDUPLICATED without creating duplicate server records
    const replayBatch = await collector1.post<BatchSyncResponse>(
      '/sync/queue/batch',
      {
        items: [
          {
            operationId: q1.operation.operationId,
            operationType: 'COLLECT_RECORD_CREATE',
            payloadRef: draft1.localId,
            formId: Number(formId),
            formVersionId: Number(formV1Id),
            clientSubmissionId: draft1.clientSubmissionId,
            idempotencyKey: draft1.idempotencyKey,
            title: draft1.title,
            rootAnswers: draft1.rootAnswers,
            repeatEntries: draft1.repeatEntries,
            attachments: [],
            gps: draft1.gps,
          },
        ],
      },
    );
    expect(replayBatch.data.deduplicated).toBe(1);
    expect(replayBatch.data.results[0].status).toBe('DEDUPLICATED');

    // Synchronization monitoring endpoints are hidden/forbidden for collector & Team Admin
    const adminClient = makeClient(adminAToken, orgAId);
    const superOrgAClient = makeClient(superToken, orgAId);

    await expect(collector1.get('/sync/status')).rejects.toMatchObject({
      status: 403,
    });
    await expect(adminClient.get('/sync/status')).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      collector1.get('/sync/logs?page=1&limit=20'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      adminClient.get('/sync/logs?page=1&limit=20'),
    ).rejects.toMatchObject({ status: 403 });

    // Server sync status & audit logs include operationId for Super Admin
    const syncStatusRes = await superOrgAClient.get<ServerSyncStatusOverview>(
      '/sync/status',
    );
    expect(syncStatusRes.data.serverOnline).toBe(true);
    expect(syncStatusRes.data.counts.syncedCount).toBeGreaterThanOrEqual(2);

    const logsRes = await superOrgAClient.get<
      PaginatedResult<CollectSyncLogRecord>
    >('/sync/logs?page=1&limit=20');
    expect(
      logsRes.data.items.some(
        (l) => l.operationId === q1.operation.operationId,
      ),
    ).toBe(true);

    // Version Conflict & Resolution workflow
    const v2Res = await adminClient.post<{ version: { id: string } }>(
      `/collect/forms/${formId}/versions`,
      {
        versionLabel: 'v2 Field Update',
        schema: {
          schemaFormatVersion: 1,
          title: 'Community Water Inspection',
          nodes: [
            ...cachedV1.schema.nodes,
            {
              kind: 'question',
              id: 'fld_water_safe',
              name: 'is_potable',
              label: 'Water Safe?',
              type: 'text',
              validation: { required: false },
            },
          ],
        },
      },
    );
    formV2Id = v2Res.data.version.id;

    const v1DraftConflict = createNewLocalDraft({
      organizationId: orgAId,
      userId: String(user1Id),
      form: cachedV1,
      title: 'Pinned v1 Conflict Survey',
    });
    const draftWithData = {
      ...v1DraftConflict,
      rootAnswers: { ward_code: 'W-303', households_served: 88 },
    };
    await enqueueDraftForOfflineSync({
      store: offlineStore,
      draft: draftWithData,
    });
    const conflictOut = await syncSingleDraft({
      apiClient: collector1,
      store: offlineStore,
      localId: draftWithData.localId,
      strictVersionCheck: true,
    });
    expect(conflictOut.status).toBe('CONFLICT');

    const resolvedOut = await resolveCollectDraftConflict({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      localId: draftWithData.localId,
      resolution: 'UPGRADE_TO_LATEST',
    });
    expect(resolvedOut.action).toBe('SYNCED');
    expect(resolvedOut.draft?.formVersionId).toBe(formV2Id);
  }, 30_000);

  it('2. Preserves approval workflow: synced offline record -> reject & resubmit -> org_user blocked from approval/forwarding -> org_admin approves & forwards', async () => {
    const collector1 = makeClient(user1Token, orgAId);
    const adminClient = makeClient(adminAToken, orgAId);
    const offlineStore = createMemoryCollectStore();

    const cached = await downloadAndCacheFormVersion({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      formId,
    });
    const draft = createNewLocalDraft({
      organizationId: orgAId,
      userId: String(user1Id),
      form: cached,
      title: 'Approval Workflow Verification',
    });
    const readyDraft = {
      ...draft,
      rootAnswers: { ward_code: 'W-404', households_served: 30 },
    };
    await enqueueDraftForOfflineSync({
      store: offlineStore,
      draft: readyDraft,
    });
    const synced = await syncSingleDraft({
      apiClient: collector1,
      store: offlineStore,
      localId: readyDraft.localId,
    });
    expect(synced.status).toBe('SYNCED');
    const recordId = synced.record!.id;

    // Submit to Organization Admin review queue
    const subRes = await collector1.post<{
      submission: SubmissionDetailBundle;
    }>('/collect/records/submit', {
      recordIds: [Number(recordId)],
      title: 'M11 Water Approval Batch',
    });
    const submissionId = subRes.data.submission.submission.id;

    // org_user CANNOT approve or trigger central forwarding
    await expect(
      collector1.post(`/org/submissions/${submissionId}/approve`, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      collector1.post('/jobs', {
        jobType: 'submission.forward',
        payload: { limit: 5 },
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Org Admin rejects with note -> collector edits & resubmits -> Org Admin approves
    await adminClient.post(`/org/submissions/${submissionId}/reject`, {
      reason: 'Update household count verification before approval.',
    });

    const editBatch = await collector1.post<BatchSyncResponse>(
      '/sync/queue/batch',
      {
        items: [
          {
            operationId: `op_resub_${readyDraft.clientSubmissionId}`,
            operationType: 'COLLECT_RECORD_RESUBMIT',
            payloadRef: readyDraft.localId,
            formId: Number(formId),
            formVersionId: Number(formV1Id),
            clientSubmissionId: readyDraft.clientSubmissionId,
            idempotencyKey: `idem_resub_${readyDraft.clientSubmissionId}`,
            title: 'Approval Workflow Verification (Corrected)',
            rootAnswers: { ward_code: 'W-404', households_served: 35 },
            repeatEntries: [],
            attachments: [],
            gps: readyDraft.gps,
            conflictResolution: 'KEEP_LOCAL_FORCE_VERSION',
          },
        ],
      },
    );
    expect(editBatch.data.synced).toBe(1);

    await collector1.post(`/org/submissions/${submissionId}/resubmit`, {
      title: 'M11 Water Approval Batch (Corrected)',
      summary: 'Household count verified on site.',
      payload: {
        collectRecordIds: [Number(recordId)],
        correctedHouseholdsServed: 35,
      },
    });

    await adminClient.post(`/org/submissions/${submissionId}/approve`, {
      notes: 'Verified and approved for forwarding.',
    });

    // Team Admin also cannot enqueue background jobs (Super Admin-only module)
    await expect(
      adminClient.post('/jobs', {
        jobType: 'submission.forward',
        payload: { limit: 10 },
        processImmediately: true,
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Forward approved submission cleanly via persistent background job (Super Admin)
    const superOrgAClient = makeClient(superToken, orgAId);
    const fwdJobRes = await superOrgAClient.post<{ job: BackgroundJobRecord }>(
      '/jobs',
      {
        jobType: 'submission.forward',
        payload: { limit: 10 },
        processImmediately: true,
      },
    );
    expect(fwdJobRes.data.job.status).toBe('COMPLETED');
    expect(fwdJobRes.data.job.progressPercent).toBe(100);

    const finalRec = await adminClient.get<CollectSubmissionRecord>(
      `/collect/records/${recordId}`,
    );
    expect(['APPROVED', 'FORWARDING', 'FORWARDED']).toContain(
      finalRec.data.approvalStatus,
    );
    expect(centralReceipts.length).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it('3. Persistent Background Jobs: lifecycle, domain handlers, priority order, deduplication, retry/failure, cancellation, crash recovery, RBAC/tenancy & update block', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const collector1 = makeClient(user1Token, orgAId);
    const collector2 = makeClient(user2Token, orgAId);
    const adminBClient = makeClient(adminBToken, orgBId);
    const superClient = makeClient(superToken, orgAId);
    const unauthClient = new M2ApiClient({ baseUrl });

    // 1. Enqueue & run real report.generate job + idempotency deduplication (Super Admin)
    const reportJobKey = `idem-rpt-${runId}`;
    const rpt1 = await superClient.post<{
      job: BackgroundJobRecord;
      deduplicated: boolean;
    }>('/jobs', {
      jobType: 'report.generate',
      idempotencyKey: reportJobKey,
      priority: 7,
      payload: {
        filters: {
          category: 'collect_submissions',
          preset: 'last_30_days',
          module: 'm2-collect',
        },
      },
      processImmediately: true,
    });
    expect(rpt1.data.deduplicated).toBe(false);
    expect(rpt1.data.job.status).toBe('COMPLETED');
    expect(rpt1.data.job.progressPercent).toBe(100);
    expect(rpt1.data.job.resultRefType).toBe('report_run');

    const rptDup = await superClient.post<{
      job: BackgroundJobRecord;
      deduplicated: boolean;
    }>('/jobs', {
      jobType: 'report.generate',
      idempotencyKey: reportJobKey,
      payload: {},
    });
    expect(rptDup.data.deduplicated).toBe(true);
    expect(rptDup.data.job.id).toBe(rpt1.data.job.id);

    // 2. Enqueue & run real export.generate job producing downloadable stored file (Super Admin)
    const expJob = await superClient.post<{ job: BackgroundJobRecord }>('/jobs', {
      jobType: 'export.generate',
      payload: {
        sourceModuleId: 'm2-reporting',
        resourceType: 'unified_report',
        format: 'csv',
        title: `M11 Background Export ${runId}`,
        filters: { category: 'collect_submissions', preset: 'last_30_days' },
      },
      processImmediately: true,
    });
    expect(expJob.data.job.status).toBe('COMPLETED');
    expect(expJob.data.job.outputFileId).toBeTruthy();

    // 3. Super Admin storage.cleanup job succeeds; org_user and org_admin get 403
    await expect(
      collector1.post('/jobs', { jobType: 'storage.cleanup', payload: {} }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      adminClient.post('/jobs', { jobType: 'storage.cleanup', payload: {} }),
    ).rejects.toMatchObject({ status: 403 });

    const cleanupRes = await superClient.post<{ job: BackgroundJobRecord }>(
      '/jobs',
      {
        jobType: 'storage.cleanup',
        payload: {},
        processImmediately: true,
      },
    );
    expect(cleanupRes.data.job.status).toBe('COMPLETED');

    // 4. Priority ordering: low priority (2) vs high priority (9) queued simultaneously -> high priority executes first
    const lowEnq = await enqueuePersistentBackgroundJob({
      organizationId: Number(orgAId),
      moduleId: 'm2-collect',
      jobType: 'collect.sync_batch',
      priority: 2,
      payload: { items: [], actorRole: 'org_user' },
      createdByUserId: user1Id,
    });
    const highEnq = await enqueuePersistentBackgroundJob({
      organizationId: Number(orgAId),
      moduleId: 'm2-collect',
      jobType: 'collect.sync_batch',
      priority: 9,
      payload: { items: [], actorRole: 'org_user' },
      createdByUserId: user1Id,
    });
    expect(lowEnq.job.status).toBe('QUEUED');
    expect(highEnq.job.status).toBe('QUEUED');

    // Claim & run 1 job -> must be high priority first
    const batch1 = await processBackgroundJobBatch({ maxJobs: 1 });
    expect(batch1.processedCount).toBe(1);
    const highCheck = await superClient.get<{ job: BackgroundJobRecord }>(
      `/jobs/${highEnq.job.id}`,
    );
    const lowCheck = await superClient.get<{ job: BackgroundJobRecord }>(
      `/jobs/${lowEnq.job.id}`,
    );
    expect(highCheck.data.job.status).toBe('COMPLETED');
    // Note: live server scheduler may begin claiming low-priority job concurrently after batch1
    expect(['QUEUED', 'RUNNING', 'COMPLETED']).toContain(
      lowCheck.data.job.status,
    );

    // Drain low priority job
    await processBackgroundJobBatch({ maxJobs: 2 });

    // 5. Cooperative cancellation on QUEUED job & manual retry back to COMPLETED
    const cancelTarget = await enqueuePersistentBackgroundJob({
      organizationId: Number(orgAId),
      moduleId: 'm2-collect',
      jobType: 'collect.sync_batch',
      payload: { items: [], actorRole: 'org_user' },
      createdByUserId: user1Id,
    });
    const cancelledRes = await superClient.post<{ job: BackgroundJobRecord }>(
      `/jobs/${cancelTarget.job.id}/cancel`,
      {},
    );
    expect(cancelledRes.data.job.status).toBe('CANCELLED');

    const retriedCancelRes = await superClient.post<{
      job: BackgroundJobRecord;
    }>(`/jobs/${cancelTarget.job.id}/retry`, {
      processImmediately: true,
    });
    expect(retriedCancelRes.data.job.status).toBe('COMPLETED');

    // Cannot cancel already COMPLETED job -> 409
    await expect(
      superClient.post(`/jobs/${retriedCancelRes.data.job.id}/cancel`, {}),
    ).rejects.toMatchObject({ status: 409 });

    // 6. Failure retry scheduling & exhaustion on invalid validationJobId
    const failJob = await superClient.post<{ job: BackgroundJobRecord }>(
      '/jobs',
      {
        jobType: 'validation.process',
        maxRetries: 1,
        payload: { validationJobId: 999999999 },
        processImmediately: true,
      },
    );
    // Attempt 1 schedules retry (retryCount = 1, status = QUEUED, future nextAttemptAt)
    expect(failJob.data.job.status).toBe('QUEUED');
    expect(failJob.data.job.retryCount).toBe(1);
    expect(failJob.data.job.errorMessage).toContain('not found');

    // Force immediate retry & exhaust retries -> status = FAILED
    await db
      .update(backgroundJobs)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(backgroundJobs.id, Number(failJob.data.job.id)));
    await processBackgroundJobBatch({
      specificJobId: Number(failJob.data.job.id),
      maxJobs: 1,
    });
    const exhaustedDetail = await superClient.get<{ job: BackgroundJobRecord }>(
      `/jobs/${failJob.data.job.id}`,
    );
    expect(exhaustedDetail.data.job.status).toBe('FAILED');

    // 7. Simulated server crash recovery + Update Engine active job protection
    const crashTarget = await enqueuePersistentBackgroundJob({
      organizationId: Number(orgAId),
      moduleId: 'm2-collect',
      jobType: 'collect.sync_batch',
      payload: { items: [], actorRole: 'org_user' },
      createdByUserId: user1Id,
    });
    await markBackgroundJobForcedRunningForTest(Number(crashTarget.job.id));

    // Active RUNNING job blocks module update install (409)
    const blockManifest = signModuleUpdateManifest({
      moduleId: 'm2-sync-jobs',
      version: '0.11.1',
      minCoreVersion: '0.3.0',
      targetSchemaVersion: 11,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['011_test_patch'],
      releaseNotes: 'Verify active background job protection',
      issuedAt: new Date().toISOString(),
    });
    await expect(
      superClient.post('/admin/updates/install', blockManifest),
    ).rejects.toMatchObject({ status: 409 });

    // Startup crash recovery resets RUNNING -> QUEUED and processes cleanly
    const recoveryRes = await recoverJobsOnStartup();
    expect(recoveryRes.recoveredJobIds).toContain(
      Number(crashTarget.job.id),
    );
    await processBackgroundJobBatch({
      specificJobId: Number(crashTarget.job.id),
      maxJobs: 1,
    });
    let recoveredDetail = await superClient.get<{ job: BackgroundJobRecord }>(
      `/jobs/${crashTarget.job.id}`,
    );
    for (
      let attempt = 0;
      attempt < 20 &&
      (recoveredDetail.data.job.status === 'QUEUED' ||
        recoveredDetail.data.job.status === 'RUNNING');
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      recoveredDetail = await superClient.get<{ job: BackgroundJobRecord }>(
        `/jobs/${crashTarget.job.id}`,
      );
    }
    expect(recoveredDetail.data.job.status).toBe('COMPLETED');

    // 8. Strict RBAC: unauthenticated -> 401; Team Admin & User -> 403 on all sync_jobs routes
    await expect(unauthClient.get('/jobs')).rejects.toMatchObject({
      status: 401,
    });
    await expect(unauthClient.get('/sync/status')).rejects.toMatchObject({
      status: 401,
    });

    await expect(collector1.get('/jobs?page=1&limit=20')).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(
      collector2.get(`/jobs/${rpt1.data.job.id}`),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      collector2.post(`/jobs/${rpt1.data.job.id}/cancel`, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      adminClient.get('/jobs?page=1&limit=20'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      adminBClient.get(`/jobs/${rpt1.data.job.id}`),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      adminBClient.post(`/jobs/${rpt1.data.job.id}/retry`, {}),
    ).rejects.toMatchObject({ status: 403 });

    // Super Admin can list jobs cleanly
    const superList = await superClient.get<
      PaginatedResult<BackgroundJobRecord> & {
        summary: BackgroundJobQueueSummary;
      }
    >('/jobs?page=1&limit=20');
    expect(superList.data.items.some((j) => j.id === rpt1.data.job.id)).toBe(
      true,
    );
  }, 40_000);
});
