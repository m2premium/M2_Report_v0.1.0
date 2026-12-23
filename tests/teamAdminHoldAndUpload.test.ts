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
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  registrationNotifications,
  submissionDecisions,
  submissionForwardingQueue,
  submissionVersions,
  submissions,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
  workflowNotifications,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { errorHandlerMiddleware } from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import {
  setCentralServerTransportOverrideForTest,
  type CentralForwardingEnvelope,
  type EphemeralServerCredentials,
} from '../src/server/services/centralServerClient.ts';
import type {
  Organization,
  OrganizationMemberRecord,
  SubmissionQueueSummary,
  SubmissionRecord,
} from '../src/shared/types/tenant.ts';

describe('Team Admin Holding Queue, Edit, Download & Exclusive Server Upload', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const pwd = `M2HoldTest#${runId}9`;
  const superEmail = `hold-super-${runId}@m2test.local`;
  const adminEmail = `hold-admin-${runId}@m2test.local`;
  const userEmail = `hold-user-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let server: http.Server;
  let baseUrl = '';
  let superToken = '';
  let adminToken = '';
  let userToken = '';
  let orgId = '';
  let orgUid = '';
  const capturedDispatches: Array<{
    envelope: CentralForwardingEnvelope;
    auth?: EphemeralServerCredentials;
  }> = [];

  function makeClient(token?: string, activeOrgId?: string) {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token ?? null,
      getOrganizationId: () => activeOrgId ?? null,
    });
  }

  async function loginAs(
    identifier: string,
    accessScope: 'super_admin' | 'team_admin' | 'user',
  ) {
    const anon = makeClient();
    const res = await anon.post<{ token: string }>('/auth/login', {
      identifier,
      password: pwd,
      accessScope,
    });
    return res.data.token;
  }

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/v1', createV1Router());
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const pwdHash = await hashPassword(pwd);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'Hold Super',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    const adminUser = await createLocalUserWithCredentials({
      email: adminEmail,
      displayName: 'Hold Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    createdUserIds.push(superUser.id, adminUser.id);

    superToken = await loginAs(superEmail, 'super_admin');
    const superClient = makeClient(superToken);

    const orgRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Hold Org ${runId}`,
        code: `HLD-${runId.slice(-4).toUpperCase()}`,
        slug: `hold-org-${runId}`,
        contactEmail: `hold-org-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0188',
        address: '20 Hold Street',
        country: 'United Kingdom',
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminEmail,
      },
    );
    orgId = orgRes.data.organization.id;
    orgUid = orgRes.data.organization.orgUid ?? orgRes.data.organization.code;
    createdOrgIds.push(Number(orgId));

    setCentralServerTransportOverrideForTest({
      isConfigured: () => true,
      getTargetEndpointLabel: () => 'https://central.test.local/ingest',
      forwardApprovedSubmission: async (envelope, ephemeralOrgAuth) => {
        capturedDispatches.push({ envelope, auth: ephemeralOrgAuth });
        return {
          outcome: 'SUCCEEDED',
          endpointUrl: 'https://central.test.local/ingest',
          httpStatus: 200,
          centralReceiptId: `REC-${envelope.submissionId}`,
          responseDigest: 'sha256-test',
          remoteOrganizationVerified: true,
          durationMs: 5,
        };
      },
    });

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `HLD-PLAN-${runId}`,
      name: 'Hold Plan',
      description: 'Plan for hold/upload test',
      priceCents: 4900,
      currency: 'USD',
      durationType: 'monthly',
      maxUsers: 10,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv'],
        maxMonthlyRecords: 10000,
      },
      isActive: true,
    });
    createdPlanIds.push(Number(planRes.data.id));

    adminToken = await loginAs(
      orgRes.data.organization.orgUid ?? orgRes.data.organization.code,
      'team_admin',
    );
    const adminClient = makeClient(adminToken, orgId);

    const curTerms = await adminClient.get<{
      activeVersion: { id: string; versionCode: string; documentHash: string };
    }>('/terms/current');
    await adminClient.post('/terms/accept', {
      termsVersionId: Number(curTerms.data.activeVersion.id),
      versionCode: curTerms.data.activeVersion.versionCode,
      documentHash: curTerms.data.activeVersion.documentHash,
      accepted: true,
    });

    const initRes = await adminClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(planRes.data.id),
      idempotencyKey: `hold-init-${runId}`,
    });
    await adminClient.post(`/org/payments/${initRes.data.payment.id}/verify`, {
      simulateOutcome: 'succeeded',
    });
    await superClient.post(
      `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
      { reason: 'Hold test approval' },
    );

    const genUid = await adminClient.get<{ uid: string }>(
      '/org/users/generate-uid?mode=emergency',
    );
    const userRes = await adminClient.post<OrganizationMemberRecord>(
      '/org/users',
      {
        loginId: genUid.data.uid,
        email: userEmail,
        displayName: 'Field User',
        password: pwd,
        emergencyCredentials: true,
        memberRole: 'org_user',
      },
    );
    createdUserIds.push(Number(userRes.data.userId));
    userToken = await loginAs(genUid.data.uid, 'user');
  });

  afterAll(async () => {
    setCentralServerTransportOverrideForTest(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));

    if (createdOrgIds.length > 0) {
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
        .delete(workflowNotifications)
        .where(inArray(workflowNotifications.organizationId, createdOrgIds));
      await db
        .delete(submissions)
        .where(inArray(submissions.organizationId, createdOrgIds));
      await db
        .delete(registrationNotifications)
        .where(inArray(registrationNotifications.organizationId, createdOrgIds));
      await db
        .delete(subscriptionApprovals)
        .where(inArray(subscriptionApprovals.organizationId, createdOrgIds));
      await db
        .delete(subscriptionAuditEvents)
        .where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(paymentVerificationRecords)
        .where(inArray(paymentVerificationRecords.organizationId, createdOrgIds));
      await db
        .delete(paymentTransactions)
        .where(inArray(paymentTransactions.organizationId, createdOrgIds));
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds));
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberPermissions)
        .where(inArray(organizationMemberPermissions.organizationId, createdOrgIds));
      await db
        .delete(userInvitations)
        .where(inArray(userInvitations.organizationId, createdOrgIds));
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
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds));
    }
  });

  it('holds all user validation, collect, and report submissions at Team Admin, supports edit & download, blocks user server upload, and lets Team Admin upload explicitly', async () => {
    const userClient = makeClient(userToken, orgId);
    const adminClient = makeClient(adminToken, orgId);

    // 1. User submits validation, collection, and report -> all stop at Team Admin (SUBMITTED)
    const valSub = await userClient.post<SubmissionRecord>('/org/submissions', {
      submissionType: 'validation_report',
      title: 'Ward 4 Validation Report',
      summary: 'Initial validation batch',
      payload: { validRows: 120, note: '=SUM(1+1)' },
      action: 'submit',
    });
    const colSub = await userClient.post<SubmissionRecord>('/org/submissions', {
      submissionType: 'collect_submission',
      title: 'Ward 4 Field Collection',
      summary: 'Initial collection batch',
      payload: { records: 45 },
      action: 'submit',
    });
    const repSub = await userClient.post<SubmissionRecord>('/org/submissions', {
      submissionType: 'analysis_report',
      title: 'Ward 4 Monthly Report',
      summary: 'Generated reporting summary',
      payload: { totalRows: 165 },
      action: 'submit',
    });

    for (const s of [valSub.data, colSub.data, repSub.data]) {
      expect(s.status).toBe('SUBMITTED');
      const queued = await db
        .select()
        .from(submissionForwardingQueue)
        .where(eq(submissionForwardingQueue.submissionId, Number(s.id)));
      expect(queued).toHaveLength(0);
    }

    // 2. Team Admin accepts report -> held as APPROVED (NOT forwarded!)
    const acceptRes = await adminClient.post<{
      submission: SubmissionRecord;
      forwardingJobId: string | null;
      heldAtTeamAdmin: boolean;
    }>(`/org/submissions/${valSub.data.id}/approve`, {});
    expect(acceptRes.data.submission.status).toBe('APPROVED');
    expect(acceptRes.data.forwardingJobId).toBeNull();
    expect(acceptRes.data.heldAtTeamAdmin).toBe(true);

    const queuedAfterAccept = await db
      .select()
      .from(submissionForwardingQueue)
      .where(eq(submissionForwardingQueue.submissionId, Number(valSub.data.id)));
    expect(queuedAfterAccept).toHaveLength(0);

    // Ready-to-upload queue shows the accepted item and exposes non-secret serverUsername = orgUid
    const readyList = await adminClient.get<{
      items: SubmissionRecord[];
      summary: SubmissionQueueSummary;
      serverUsername: string | null;
      organizationUid: string | null;
    }>('/org/submissions/queue?view=ready');
    expect(readyList.data.summary.readyToUploadCount).toBe(1);
    expect(readyList.data.items.some((i) => i.id === valSub.data.id)).toBe(true);
    expect(readyList.data.serverUsername).toBe(orgUid);
    expect(readyList.data.organizationUid).toBe(orgUid);

    // 3. Regular user is strictly BLOCKED (403) from accept, edit, download, single upload, batch upload
    await expect(
      userClient.post(`/org/submissions/${colSub.data.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      userClient.patch(`/org/submissions/${valSub.data.id}/admin-edit`, {
        title: 'User Tamper',
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      userClient.downloadBlob(`/org/submissions/${valSub.data.id}/download?format=json`),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      userClient.post(`/org/submissions/${valSub.data.id}/upload-to-server`, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      userClient.post('/org/submissions/upload-batch', {
        submissionIds: [Number(valSub.data.id)],
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 4. Team Admin downloads JSON & CSV (with formula injection neutralized)
    const jsonDl = await adminClient.downloadBlob(
      `/org/submissions/${valSub.data.id}/download?format=json`,
    );
    const jsonText = await jsonDl.blob.text();
    expect(JSON.parse(jsonText).submission.id).toBe(valSub.data.id);

    const csvDl = await adminClient.downloadBlob(
      `/org/submissions/${valSub.data.id}/download?format=csv`,
    );
    const csvText = await csvDl.blob.text();
    expect(csvText).toContain('"\'=SUM(1+1)"');

    // 5. Team Admin edits the accepted report -> creates v2, stays APPROVED
    const editedRes = await adminClient.patch<{ submission: SubmissionRecord }>(
      `/org/submissions/${valSub.data.id}/admin-edit`,
      {
        title: 'Ward 4 Validation Report (Reviewed)',
        summary: 'Verified and cleaned by Team Admin',
        payload: { validRows: 122, reviewedByAdmin: true },
        editNotes: 'Adjusted row count after field check',
      },
    );
    expect(editedRes.data.submission.currentVersion).toBe(2);
    expect(editedRes.data.submission.title).toBe(
      'Ward 4 Validation Report (Reviewed)',
    );
    expect(editedRes.data.submission.status).toBe('APPROVED');

    // 6. Verify Org UID + Password serve as Server Credentials (reject wrong username or password)
    await expect(
      adminClient.post('/org/submissions/verify-server-credentials', {
        serverUsername: 'WRONG-UID',
        serverPassword: pwd,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      adminClient.post('/org/submissions/verify-server-credentials', {
        serverUsername: orgUid,
        serverPassword: 'wrong-password-123',
      }),
    ).rejects.toMatchObject({ status: 403 });
    const verifyOk = await adminClient.post<{
      verified: boolean;
      serverUsername: string;
    }>('/org/submissions/verify-server-credentials', {
      serverUsername: orgUid,
      serverPassword: pwd,
    });
    expect(verifyOk.data.verified).toBe(true);
    expect(verifyOk.data.serverUsername).toBe(orgUid);

    // Reject batch upload with wrong server password without queuing anything
    await expect(
      adminClient.post('/org/submissions/upload-batch', {
        submissionIds: [Number(valSub.data.id)],
        serverUsername: orgUid,
        serverPassword: 'wrong-password-123',
      }),
    ).rejects.toMatchObject({ status: 403 });
    const queuedAfterFailedCred = await db
      .select()
      .from(submissionForwardingQueue)
      .where(eq(submissionForwardingQueue.submissionId, Number(valSub.data.id)));
    expect(queuedAfterFailedCred).toHaveLength(0);

    // 7. Accept second report & batch upload selected accepted reports with valid Org UID + password
    await adminClient.post(`/org/submissions/${repSub.data.id}/approve`, {});
    const batchRes = await adminClient.post<{
      requestedCount: number;
      queuedCount: number;
      results: Array<{ submissionId: string; status: string; forwardingJobId?: string }>;
    }>('/org/submissions/upload-batch', {
      submissionIds: [Number(valSub.data.id), Number(repSub.data.id)],
      serverUsername: orgUid,
      serverPassword: pwd,
      dispatchSynchronously: true,
    });
    expect(batchRes.data.requestedCount).toBe(2);
    expect(batchRes.data.queuedCount).toBe(2);
    expect(capturedDispatches).toHaveLength(2);
    for (const d of capturedDispatches) {
      expect(d.envelope.organizationUid).toBe(orgUid);
      expect(d.auth?.username).toBe(orgUid);
      expect(d.auth?.password).toBe(pwd);
    }

    // Confirm forwarding queue rows were created ONLY now (after Team Admin upload)
    for (const id of [Number(valSub.data.id), Number(repSub.data.id)]) {
      const qRows = await db
        .select()
        .from(submissionForwardingQueue)
        .where(eq(submissionForwardingQueue.submissionId, id));
      expect(qRows).toHaveLength(1);
    }

    // Confirm un-uploaded collection submission is STILL sitting at Team Admin with zero forwarding queue rows
    const untouchedCol = await db
      .select()
      .from(submissionForwardingQueue)
      .where(eq(submissionForwardingQueue.submissionId, Number(colSub.data.id)));
    expect(untouchedCol).toHaveLength(0);
  });
});
