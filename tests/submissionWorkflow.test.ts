import crypto from 'node:crypto';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  centralServerAcknowledgements,
  forwardingAttempts,
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizations,
  submissionDecisions,
  submissionForwardingQueue,
  submissions,
  submissionVersions,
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
import { processPendingForwardingJobs } from '../src/server/services/submissionWorkflowService.ts';
import { signModuleUpdateManifest } from '../src/server/services/updateEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ModuleUpdateStatusRecord,
  Organization,
  SubmissionDetailBundle,
  SubmissionQueueSummary,
  SubmissionRecord,
  SubmissionSourceCapability,
  WorkflowNotificationRecord,
} from '../src/shared/types/tenant.ts';

describe('Module 005: Approval & Submission Workflow Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = 'M2Report#Workflow2026';
  const hmacSecret = `m2_central_hmac_${runId}`;
  const centralApiToken = `m2_central_tok_${runId}`;

  const superEmail = `mod005-super-${runId}@m2test.local`;
  const adminAEmail = `mod005-admin-a-${runId}@m2test.local`;
  const adminBEmail = `mod005-admin-b-${runId}@m2test.local`;
  const userA1Email = `mod005-user-a1-${runId}@m2test.local`;
  const userA2Email = `mod005-user-a2-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];

  let superId = 0;
  let adminAId = 0;
  let adminBId = 0;
  let userA1Id = 0;
  let userA2Id = 0;

  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let userA1Token = '';
  let userA2Token = '';

  let orgAId = '';
  let orgBId = '';

  let appServer: http.Server;
  let baseUrl = '';

  // Mock Central Server state
  let centralServer: http.Server;
  let centralServerUrl = '';
  let centralServerMode: 'ok' | 'fail_503' = 'ok';
  const centralReceiptMap = new Map<string, string>();
  const centralCallCountByKey = new Map<string, number>();

  async function loginAs(email: string): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      email,
      password,
    });
    return res.data.token;
  }

  function clearCentralEnv() {
    delete process.env.CENTRAL_SERVER_URL;
    delete process.env.CENTRAL_SERVER_API_TOKEN;
    delete process.env.CENTRAL_SERVER_HMAC_SECRET;
    delete process.env.CENTRAL_SERVER_ALLOWED_HOSTS;
    delete process.env.CENTRAL_FORWARDING_MAX_ATTEMPTS;
    resetServerEnvCacheForTest();
  }

  function enableCentralEnv(maxAttempts = 2) {
    process.env.CENTRAL_SERVER_URL = centralServerUrl;
    process.env.CENTRAL_SERVER_API_TOKEN = centralApiToken;
    process.env.CENTRAL_SERVER_HMAC_SECRET = hmacSecret;
    process.env.CENTRAL_SERVER_ALLOWED_HOSTS = '127.0.0.1';
    process.env.CENTRAL_FORWARDING_MAX_ATTEMPTS = String(maxAttempts);
    resetServerEnvCacheForTest();
  }

  beforeAll(async () => {
    // Start real HTTP central server endpoint for end-to-end forwarding verification
    centralServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const idempotencyKey = String(req.headers['x-idempotency-key'] ?? '');
        const timestamp = String(req.headers['x-m2-timestamp'] ?? '');
        const signature = String(req.headers['x-m2-signature'] ?? '');
        const authHeader = String(req.headers.authorization ?? '');

        if (authHeader !== `Bearer ${centralApiToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Invalid central bearer token.' }));
          return;
        }

        const expectedSig = crypto
          .createHmac('sha256', hmacSecret)
          .update(`${timestamp}.${idempotencyKey}.${rawBody}`)
          .digest('hex');

        if (signature !== expectedSig) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Invalid central HMAC signature.' }));
          return;
        }

        if (centralServerMode === 'fail_503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Central ingestion temporarily unavailable.' }));
          return;
        }

        const body = JSON.parse(rawBody) as { organizationId: string; submissionId: string };
        const prevCount = centralCallCountByKey.get(idempotencyKey) ?? 0;
        centralCallCountByKey.set(idempotencyKey, prevCount + 1);

        let receiptId = centralReceiptMap.get(idempotencyKey);
        if (!receiptId) {
          receiptId = `RCPT-${body.organizationId}-${body.submissionId}-${crypto.randomBytes(3).toString('hex')}`;
          centralReceiptMap.set(idempotencyKey, receiptId);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accepted: true,
            receiptId,
            organizationId: body.organizationId,
            idempotencyKey,
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      centralServer.listen(0, '127.0.0.1', () => {
        const addr = centralServer.address();
        if (addr && typeof addr !== 'string') {
          centralServerUrl = `http://127.0.0.1:${addr.port}/ingest`;
        }
        resolve();
      });
    });

    clearCentralEnv();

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

    const sUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'Mod005 Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    superId = sUser.id;
    createdUserIds.push(sUser.id);

    const aAdmin = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'Org A Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    adminAId = aAdmin.id;
    createdUserIds.push(aAdmin.id);

    const bAdmin = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'Org B Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    adminBId = bAdmin.id;
    createdUserIds.push(bAdmin.id);

    const uA1 = await createLocalUserWithCredentials({
      email: userA1Email,
      displayName: 'Org A User One',
      platformRole: 'org_user',
      passwordHash,
    });
    userA1Id = uA1.id;
    createdUserIds.push(uA1.id);

    const uA2 = await createLocalUserWithCredentials({
      email: userA2Email,
      displayName: 'Org A User Two',
      platformRole: 'org_user',
      passwordHash,
    });
    userA2Id = uA2.id;
    createdUserIds.push(uA2.id);

    superToken = await loginAs(superEmail);
    adminAToken = await loginAs(adminAEmail);
    adminBToken = await loginAs(adminBEmail);
    userA1Token = await loginAs(userA1Email);
    userA2Token = await loginAs(userA2Email);

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    const orgARes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Mod005 Org Alpha ${runId}`,
        code: `M5A-${runId.toUpperCase()}`,
        slug: `m5a-${runId}`,
        contactEmail: 'ops@m5a.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: adminAId,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Mod005 Org Beta ${runId}`,
        code: `M5B-${runId.toUpperCase()}`,
        slug: `m5b-${runId}`,
        contactEmail: 'ops@m5b.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: adminBId,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    await db.insert(organizationMemberships).values([
      {
        organizationId: Number(orgAId),
        userId: userA1Id,
        role: 'org_user',
        status: 'active',
      },
      {
        organizationId: Number(orgAId),
        userId: userA2Id,
        role: 'org_user',
        status: 'active',
      },
    ]);
  });

  afterAll(async () => {
    clearCentralEnv();

    if (createdOrgIds.length > 0) {
      await db
        .delete(workflowNotifications)
        .where(inArray(workflowNotifications.organizationId, createdOrgIds));
      await db
        .delete(centralServerAcknowledgements)
        .where(inArray(centralServerAcknowledgements.organizationId, createdOrgIds));
      await db
        .delete(forwardingAttempts)
        .where(inArray(forwardingAttempts.organizationId, createdOrgIds));
      await db
        .delete(submissionForwardingQueue)
        .where(inArray(submissionForwardingQueue.organizationId, createdOrgIds));
      await db
        .delete(submissionDecisions)
        .where(inArray(submissionDecisions.organizationId, createdOrgIds));
      await db
        .delete(submissionVersions)
        .where(inArray(submissionVersions.organizationId, createdOrgIds));
      await db
        .delete(submissions)
        .where(inArray(submissions.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberPermissions)
        .where(inArray(organizationMemberPermissions.organizationId, createdOrgIds));
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }

    if (createdUserIds.length > 0) {
      await db
        .delete(moduleUpdateHistory)
        .where(inArray(moduleUpdateHistory.actorUserId, createdUserIds));
      await db
        .update(moduleRegistryStates)
        .set({
          installedVersion: '0.5.0',
          previousVersion: null,
          schemaVersion: 5,
          previousSchemaVersion: null,
          status: 'installed',
          updatedByUserId: null,
        })
        .where(eq(moduleRegistryStates.moduleId, 'm2-approval'));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }

    await new Promise<void>((resolve, reject) => {
      appServer.close((err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      centralServer.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('executes full draft, submit, review, reject, resubmit, approve, central forwarding, retry, RBAC, isolation, and update safety workflows', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
      getOrganizationId: () => orgBId,
    });
    const adminACrossTenantClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
      getOrganizationId: () => orgAId,
    });
    const userA1Client = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userA1Token,
      getOrganizationId: () => orgAId,
    });
    const userA2Client = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userA2Token,
      getOrganizationId: () => orgAId,
    });

    // 1) Source module capability check reports m2-validation and m2-collect active, and future m2-analysis pending
    const capsRes = await userA1Client.get<{
      capabilities: SubmissionSourceCapability[];
      centralServerConfigured: boolean;
    }>('/org/submissions/capabilities');
    expect(capsRes.data.capabilities).toHaveLength(3);
    const valCap = capsRes.data.capabilities.find(
      (c) => c.sourceModuleId === 'm2-validation',
    );
    const collectCap = capsRes.data.capabilities.find(
      (c) => c.sourceModuleId === 'm2-collect',
    );
    expect(valCap?.integrationState).toBe('active');
    expect(collectCap?.integrationState).toBe('active');
    expect(
      capsRes.data.capabilities
        .filter(
          (c) =>
            c.sourceModuleId !== 'm2-validation' &&
            c.sourceModuleId !== 'm2-collect',
        )
        .every((c) => c.integrationState === 'interface_ready_pending_module'),
    ).toBe(true);
    expect(capsRes.data.centralServerConfigured).toBe(false);

    // 2) Draft creation, editing, withdrawal, and submission across all 3 submission types
    const draftRes = await userA1Client.post<SubmissionRecord>(
      '/org/submissions',
      {
        submissionType: 'validation_report',
        title: 'Initial Draft Validation',
        summary: 'Draft summary',
        sourceRecordRef: 'VAL-DRAFT-01',
        payload: { datasetName: 'Clinic Sample', rulesChecked: 10, passCount: 9 },
        action: 'draft',
      },
    );
    expect(draftRes.data.status).toBe('DRAFT');

    const editedDraft = await userA1Client.patch<SubmissionRecord>(
      `/org/submissions/${draftRes.data.id}`,
      {
        title: 'Refined Validation Report',
        payload: { datasetName: 'Clinic Sample', rulesChecked: 10, passCount: 10 },
      },
    );
    expect(editedDraft.data.title).toBe('Refined Validation Report');

    const submittedVal = await userA1Client.post<SubmissionRecord>(
      `/org/submissions/${draftRes.data.id}/submit`,
      {},
    );
    expect(submittedVal.data.status).toBe('SUBMITTED');
    expect(submittedVal.data.currentVersion).toBe(1);

    // User A1 submits a second draft to withdraw
    const withdrawDraft = await userA1Client.post<SubmissionRecord>(
      '/org/submissions',
      {
        submissionType: 'analysis_report',
        title: 'Withdrawable Analysis Draft',
        payload: { reportScope: 'Quarterly', period: '2026-Q4' },
        action: 'draft',
      },
    );
    const withdrawnRes = await userA1Client.post<SubmissionRecord>(
      `/org/submissions/${withdrawDraft.data.id}/withdraw`,
      { reason: 'Superseded locally' },
    );
    expect(withdrawnRes.data.status).toBe('WITHDRAWN');

    // User A1 submits a collect_submission directly
    const collectSub = await userA1Client.post<SubmissionRecord>(
      '/org/submissions',
      {
        submissionType: 'collect_submission',
        title: 'Field Collect Batch Q4',
        payload: { formCode: 'FC-10', recordCount: 25 },
        action: 'submit',
      },
    );
    expect(collectSub.data.status).toBe('SUBMITTED');

    // Notifications generated for submitter (submission.received) and admin (submission.awaiting_review)
    const userNotifs1 = await userA1Client.get<{
      items: WorkflowNotificationRecord[];
      unreadCount: number;
    }>('/org/notifications?unreadOnly=true');
    expect(
      userNotifs1.data.items.some((n) => n.eventType === 'submission.received'),
    ).toBe(true);

    const adminNotifs1 = await adminAClient.get<{
      items: WorkflowNotificationRecord[];
      unreadCount: number;
    }>('/org/notifications?unreadOnly=true');
    expect(
      adminNotifs1.data.items.some(
        (n) => n.eventType === 'submission.awaiting_review',
      ),
    ).toBe(true);

    // 3) Admin A views queue with filters
    const queueList = await adminAClient.get<
      PaginatedResult<SubmissionRecord> & { summary: SubmissionQueueSummary }
    >('/org/submissions/queue?submissionType=validation_report');
    expect(
      queueList.data.items.some((i) => i.id === submittedVal.data.id),
    ).toBe(true);
    expect(queueList.data.summary.pendingCount).toBeGreaterThanOrEqual(2);

    // 4) Authorization & Cross-Tenant Checks
    // Org User cannot view review queue or approve/reject
    await expect(
      userA1Client.get('/org/submissions/queue'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      userA2Client.post(`/org/submissions/${submittedVal.data.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      userA2Client.post(`/org/submissions/${submittedVal.data.id}/reject`, {
        reason: 'Unauthorized reject attempt',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Another Org User cannot read, edit, or withdraw User A1's submission
    await expect(
      userA2Client.get(`/org/submissions/${submittedVal.data.id}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      userA2Client.post(`/org/submissions/${submittedVal.data.id}/withdraw`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Cross-tenant Org B Admin cannot access Org A submission
    await expect(
      adminACrossTenantClient.get(`/org/submissions/${submittedVal.data.id}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminBClient.get(`/org/submissions/${submittedVal.data.id}`),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // Self-approval prevention: Admin A creates a submission and tries to approve it
    const adminOwnSub = await adminAClient.post<SubmissionRecord>(
      '/org/submissions',
      {
        submissionType: 'analysis_report',
        title: 'Admin Own Analysis',
        payload: { reportScope: 'SelfCheck', metricsSummary: { ok: true } },
        action: 'submit',
      },
    );
    await expect(
      adminAClient.post(`/org/submissions/${adminOwnSub.data.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 5) Admin A starts review and rejects with reason
    const underReview = await adminAClient.post<SubmissionRecord>(
      `/org/submissions/${submittedVal.data.id}/review`,
      { notes: 'Checking validation counts' },
    );
    expect(underReview.data.status).toBe('UNDER_REVIEW');

    // Empty rejection reason fails validation
    await expect(
      adminAClient.post(`/org/submissions/${submittedVal.data.id}/reject`, {
        reason: 'no',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    const rejected = await adminAClient.post<SubmissionRecord>(
      `/org/submissions/${submittedVal.data.id}/reject`,
      { reason: 'Missing regional breakdown field' },
    );
    expect(rejected.data.status).toBe('REJECTED');
    expect(rejected.data.rejectionReason).toBe('Missing regional breakdown field');

    // User A1 sees rejection notification and can resubmit (creating immutable v2 while preserving v1)
    const userNotifsAfterReject = await userA1Client.get<{
      items: WorkflowNotificationRecord[];
    }>('/org/notifications?unreadOnly=true');
    expect(
      userNotifsAfterReject.data.items.some(
        (n) => n.eventType === 'submission.rejected',
      ),
    ).toBe(true);

    const resubmitted = await userA1Client.post<SubmissionRecord>(
      `/org/submissions/${submittedVal.data.id}/resubmit`,
      {
        title: 'Refined Validation Report (Corrected)',
        payload: {
          datasetName: 'Clinic Sample',
          region: 'West-2',
          rulesChecked: 10,
          passCount: 10,
        },
      },
    );
    expect(resubmitted.data.status).toBe('SUBMITTED');
    expect(resubmitted.data.currentVersion).toBe(2);

    // 6) Unconfigured Central Server MUST NOT fake success: fails explicitly with FORWARD_FAILED
    clearCentralEnv();
    const approveUnconfigured = await adminAClient.post<{
      submission: SubmissionRecord;
    }>(`/org/submissions/${collectSub.data.id}/approve`, {
      dispatchSynchronously: true,
    });
    expect(approveUnconfigured.data.submission.status).toBe('FORWARD_FAILED');
    expect(approveUnconfigured.data.submission.lockedAfterApproval).toBe(true);

    const unconfDetail = await adminAClient.get<SubmissionDetailBundle>(
      `/org/submissions/${collectSub.data.id}`,
    );
    expect(unconfDetail.data.acknowledgement).toBeNull();
    expect(unconfDetail.data.forwardingAttempts[0]?.outcome).toBe(
      'CONFIG_MISSING',
    );

    // Duplicate approval on already approved/forward_failed submission rejected with 409 CONFLICT
    await expect(
      adminAClient.post(`/org/submissions/${collectSub.data.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Immutable post-approval guard: cannot edit draft or resubmit or withdraw after approval
    await expect(
      userA1Client.patch(`/org/submissions/${collectSub.data.id}`, {
        title: 'Tampered',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    await expect(
      userA1Client.post(`/org/submissions/${collectSub.data.id}/resubmit`, {
        payload: { tampered: true },
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // New revision after approval creates a linked child submission referencing parentSubmissionId
    const postApprovalRevision = await userA1Client.post<SubmissionRecord>(
      '/org/submissions',
      {
        submissionType: 'collect_submission',
        title: 'Field Collect Batch Q4 Revision',
        payload: { formCode: 'FC-10', recordCount: 28 },
        parentSubmissionId: Number(collectSub.data.id),
        action: 'submit',
      },
    );
    expect(postApprovalRevision.data.parentSubmissionId).toBe(
      collectSub.data.id,
    );

    // 7) Configure real Central Server endpoint: manual retry succeeds on previously failed collectSub with SAME idempotency key
    enableCentralEnv(2);
    centralServerMode = 'ok';

    const retryCollect = await adminAClient.post<{
      submission: SubmissionRecord;
      acknowledgement: { centralReceiptId: string; idempotencyKey: string };
    }>(`/org/submissions/${collectSub.data.id}/forward/retry`, {
      dispatchSynchronously: true,
    });
    expect(retryCollect.data.submission.status).toBe('FORWARDED');
    expect(retryCollect.data.acknowledgement.centralReceiptId).toMatch(
      /^RCPT-/,
    );
    const collectKey = retryCollect.data.acknowledgement.idempotencyKey;
    expect(centralCallCountByKey.get(collectKey)).toBe(1);

    // 8) Simulate transient 503 network outage -> retryable failure -> automatic/scheduled retry succeeds on attempt 2 without duplicate central submission
    centralServerMode = 'fail_503';
    const approveResubmitted = await adminAClient.post<{
      submission: SubmissionRecord;
      forwardingJobId: string;
    }>(`/org/submissions/${resubmitted.data.id}/approve`, {
      dispatchSynchronously: true,
    });
    expect(approveResubmitted.data.submission.status).toBe('FORWARDING');

    const failDetail = await adminAClient.get<SubmissionDetailBundle>(
      `/org/submissions/${resubmitted.data.id}`,
    );
    expect(failDetail.data.forwardingJob?.status).toBe('RETRY_SCHEDULED');
    expect(failDetail.data.forwardingAttempts[0]?.outcome).toBe(
      'RETRYABLE_FAILURE',
    );

    // Central server recovers -> scheduled processor picks up retry job once due
    centralServerMode = 'ok';
    await processPendingForwardingJobs({
      specificJobId: Number(approveResubmitted.data.forwardingJobId),
      now: new Date(Date.now() + 120_000),
    });

    const okDetail = await adminAClient.get<SubmissionDetailBundle>(
      `/org/submissions/${resubmitted.data.id}`,
    );
    expect(okDetail.data.submission.status).toBe('FORWARDED');
    expect(okDetail.data.versions).toHaveLength(2);
    expect(okDetail.data.acknowledgement?.centralReceiptId).toMatch(/^RCPT-/);
    expect(
      centralCallCountByKey.get(
        okDetail.data.acknowledgement!.idempotencyKey,
      ),
    ).toBe(1);

    // History filter check
    const historyRes = await adminAClient.get<PaginatedResult<SubmissionRecord>>(
      '/org/submissions/queue?view=history&status=FORWARDED',
    );
    expect(
      historyRes.data.items.some((i) => i.id === resubmitted.data.id),
    ).toBe(true);

    // 9) Granular Module 004 permission enforcement check: revoke collect:create for userA1
    await adminAClient.put(`/org/users/${userA1Id}/permissions`, {
      permissions: ['validation:view', 'validation:create'],
    });
    await expect(
      userA1Client.post('/org/submissions', {
        submissionType: 'collect_submission',
        title: 'Blocked Collect Submission',
        payload: { formCode: 'FC-99', recordCount: 1 },
        action: 'submit',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 10) Central Update Engine: active IN_PROGRESS forwarding blocks module update/rollback
    await db
      .update(submissionForwardingQueue)
      .set({ status: 'IN_PROGRESS' })
      .where(
        eq(
          submissionForwardingQueue.id,
          Number(approveResubmitted.data.forwardingJobId),
        ),
      );

    const m005Manifest = signModuleUpdateManifest({
      moduleId: 'm2-approval',
      version: '0.5.1',
      minCoreVersion: '0.1.0',
      targetSchemaVersion: 5,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['005_patch'],
      releaseNotes: 'Forwarding retry backoff tuning',
      issuedAt: new Date().toISOString(),
    });

    await expect(
      superClient.post('/admin/updates/install', m005Manifest),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Restore queue status -> install & rollback succeed and preserve all Module 005 data
    await db
      .update(submissionForwardingQueue)
      .set({ status: 'SUCCEEDED' })
      .where(
        eq(
          submissionForwardingQueue.id,
          Number(approveResubmitted.data.forwardingJobId),
        ),
      );

    const installedUpdate = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/install',
      m005Manifest,
    );
    expect(installedUpdate.data.installedVersion).toBe('0.5.1');

    const rolledBack = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/rollback',
      { moduleId: 'm2-approval', reason: 'Verification rollback test' },
    );
    expect(rolledBack.data.installedVersion).toBe('0.5.0');

    const preservedDetail = await adminAClient.get<SubmissionDetailBundle>(
      `/org/submissions/${resubmitted.data.id}`,
    );
    expect(preservedDetail.data.submission.status).toBe('FORWARDED');
    expect(preservedDetail.data.acknowledgement?.centralReceiptId).toBeTruthy();
  }, 30_000);
});
