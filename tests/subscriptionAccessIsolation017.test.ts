import crypto from 'node:crypto';
import http from 'node:http';
import { and, eq, inArray } from 'drizzle-orm';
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
  organizationSettings,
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
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { setCentralServerTransportOverrideForTest } from '../src/server/services/centralServerClient.ts';
import { runSubscriptionLifecycleSweep } from '../src/server/services/subscriptionService.ts';
import type { OrgAdminDashboardData } from '../src/shared/types/reporting.ts';
import type {
  Organization,
  OrganizationBillingOverview,
  OrganizationMemberRecord,
  SubmissionRecord,
} from '../src/shared/types/tenant.ts';

describe('M2R-SUBSCRIPTION-ACCESS-017: Team Admin Subscription Isolation & User Continuous Access', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const testPassword = `Iso017#${runId}!9`;
  const superEmail = `m2-iso-super-${runId}@m2test.local`;
  const adminAEmail = `m2-iso-admin-a-${runId}@m2test.local`;
  const adminBEmail = `m2-iso-admin-b-${runId}@m2test.local`;
  const userAEmail = `m2-iso-user-a-${runId}@m2test.local`;
  const extraUserAEmail = `m2-iso-extra-a-${runId}@m2test.local`;
  const blockedUserEmail = `m2-iso-blocked-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let server: http.Server;
  let baseUrl = '';
  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let userAToken = '';

  let orgAId = '';
  let orgAUid = '';
  let orgBId = '';
  let userAId = '';
  let userALoginId = '';
  let planId = 0;
  let activeSubId = 0;
  let activePhaseSubmissionId = '';
  let expiredPhaseSubmissionId = '';
  let acceptedBeforeExpiryId = '';

  async function apiJson<T = unknown>(
    path: string,
    options: {
      method?: string;
      token?: string;
      orgId?: string;
      body?: unknown;
    } = {},
  ): Promise<{
    status: number;
    data: T;
    error?: { code?: string; message?: string };
    raw: Record<string, unknown>;
  }> {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method: options.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.orgId ? { 'x-organization-id': options.orgId } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const raw = (await res.json()) as Record<string, unknown>;
    return {
      status: res.status,
      data: raw.data as T,
      error: raw.error as { code?: string; message?: string } | undefined,
      raw,
    };
  }

  async function loginAs(
    identifier: string,
    accessScope?: 'super_admin' | 'team_admin' | 'user',
  ) {
    const res = await apiJson<{ token: string }>('/auth/login', {
      method: 'POST',
      body: {
        identifier,
        password: testPassword,
        ...(accessScope ? { accessScope } : {}),
      },
    });
    expect(res.status).toBe(200);
    return res.data.token;
  }

  async function acceptCurrentTerms(token: string, orgId?: string) {
    const cur = await apiJson<{
      activeVersion: { id: string; versionCode: string; documentHash: string };
    }>('/terms/current', { token, orgId });
    expect(cur.status).toBe(200);
    const acc = await apiJson('/terms/accept', {
      method: 'POST',
      token,
      orgId,
      body: {
        termsVersionId: Number(cur.data.activeVersion.id),
        versionCode: cur.data.activeVersion.versionCode,
        documentHash: cur.data.activeVersion.documentHash,
        accepted: true,
      },
    });
    expect(acc.status).toBe(201);
  }

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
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
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl =
          typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
        resolve();
      });
    });

    setCentralServerTransportOverrideForTest({
      isConfigured: () => true,
      getTargetEndpointLabel: () => 'https://central.test.local/ingest',
      forwardApprovedSubmission: async (envelope) => ({
        outcome: 'SUCCEEDED',
        endpointUrl: 'https://central.test.local/ingest',
        httpStatus: 200,
        centralReceiptId: `REC-ISO-${envelope.submissionId}`,
        responseDigest: 'sha256-iso-test',
        remoteOrganizationVerified: true,
        durationMs: 4,
      }),
    });

    const passwordHash = await hashPassword(testPassword);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'ISO Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    const adminA = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'ISO Team Admin A',
      platformRole: 'org_admin',
      passwordHash,
    });
    const adminB = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'ISO Team Admin B',
      platformRole: 'org_admin',
      passwordHash,
    });
    createdUserIds.push(superUser.id, adminA.id, adminB.id);

    superToken = await loginAs(superEmail, 'super_admin');

    const orgARes = await apiJson<{ organization: Organization }>('/organizations', {
      method: 'POST',
      token: superToken,
      body: {
        name: `ISO Alpha ${runId}`,
        code: `ISOA-${runId.slice(-4).toUpperCase()}`,
        slug: `iso-alpha-${runId}`,
        contactEmail: `iso-alpha-${runId}@m2test.local`,
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminAEmail,
      },
    });
    expect(orgARes.status).toBe(201);
    orgAId = orgARes.data.organization.id;
    orgAUid = orgARes.data.organization.orgUid ?? orgARes.data.organization.code;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await apiJson<{ organization: Organization }>('/organizations', {
      method: 'POST',
      token: superToken,
      body: {
        name: `ISO Beta ${runId}`,
        code: `ISOB-${runId.slice(-4).toUpperCase()}`,
        slug: `iso-beta-${runId}`,
        contactEmail: `iso-beta-${runId}@m2test.local`,
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminBEmail,
      },
    });
    expect(orgBRes.status).toBe(201);
    orgBId = orgBRes.data.organization.id;
    const orgBUid = orgBRes.data.organization.orgUid ?? orgBRes.data.organization.code;
    createdOrgIds.push(Number(orgBId));

    const planRes = await apiJson<{ id: string }>('/admin/plans', {
      method: 'POST',
      token: superToken,
      body: {
        code: `ISO-PLAN-${runId}`,
        name: `ISO Isolation Plan ${runId}`,
        description: 'Plan for M2R-SUBSCRIPTION-ACCESS-017 verification',
        priceCents: 2500000,
        currency: 'NGN',
        durationType: 'monthly',
        maxUsers: 25,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['csv', 'xlsx', 'pdf'],
          maxMonthlyRecords: 50000,
        },
        isActive: true,
      },
    });
    expect(planRes.status).toBe(201);
    planId = Number(planRes.data.id);
    createdPlanIds.push(planId);

    adminAToken = await loginAs(orgAUid, 'team_admin');
    adminBToken = await loginAs(orgBUid, 'team_admin');
    await acceptCurrentTerms(adminAToken, orgAId);
    await acceptCurrentTerms(adminBToken, orgBId);

    // Activate initial subscription for Org A through verified payment + Super Admin approval
    const initRes = await apiJson<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        planId,
        idempotencyKey: `iso-init-${runId}`,
      },
    });
    expect(initRes.status).toBe(201);
    activeSubId = Number(initRes.data.subscription.id);

    const verifyRes = await apiJson(`/org/payments/${initRes.data.payment.id}/verify`, {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: { simulateOutcome: 'succeeded' },
    });
    expect(verifyRes.status).toBe(200);

    const approveSubRes = await apiJson(
      `/admin/subscriptions/${activeSubId}/approve`,
      {
        method: 'POST',
        token: superToken,
        body: { reason: 'Initial active subscription for isolation test' },
      },
    );
    expect(approveSubRes.status).toBe(200);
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
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }

    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds));
    }

    if (createdUserIds.length > 0) {
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  it('A. Active subscription allows both Team Admin and Organization User full authorized workflows', async () => {
    const genUid = await apiJson<{ uid: string }>(
      '/org/users/generate-uid?mode=emergency',
      { token: adminAToken, orgId: orgAId },
    );
    expect(genUid.status).toBe(200);
    userALoginId = genUid.data.uid;

    const userCreate = await apiJson<OrganizationMemberRecord>('/org/users', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        loginId: userALoginId,
        email: userAEmail,
        displayName: 'Field Operator A',
        password: testPassword,
        emergencyCredentials: true,
        memberRole: 'org_user',
      },
    });
    expect(userCreate.status).toBe(201);
    userAId = userCreate.data.userId;
    createdUserIds.push(Number(userAId));

    const settingsRes = await apiJson('/org/settings', {
      method: 'PATCH',
      token: adminAToken,
      orgId: orgAId,
      body: { requireAdminApproval: true, defaultExportFormat: 'csv' },
    });
    expect(settingsRes.status).toBe(200);

    const dashActive = await apiJson<OrgAdminDashboardData>('/reports/dashboards/org-admin', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(dashActive.status).toBe(200);
    expect(dashActive.data.organization.subscriptionSummary?.isRestricted).toBe(false);
    expect(dashActive.data.organization.subscriptionSummary?.isActive).toBe(true);

    // Org User logs in and accesses all 3 work modules
    userAToken = await loginAs(userALoginId, 'user');
    for (const ping of ['/validation/ping', '/collect/ping', '/analysis/ping']) {
      const pingRes = await apiJson(ping, { token: userAToken, orgId: orgAId });
      expect(pingRes.status).toBe(200);
    }

    // Create two submissions: one accepted before expiry, one left pending
    const s1 = await apiJson<SubmissionRecord>('/org/submissions', {
      method: 'POST',
      token: userAToken,
      orgId: orgAId,
      body: {
        submissionType: 'validation_report',
        title: 'Pre-Expiry Accepted Validation',
        summary: 'Accepted while active for upload test during expiry',
        payload: { validRows: 10 },
        action: 'submit',
      },
    });
    expect(s1.status).toBe(201);
    acceptedBeforeExpiryId = s1.data.id;

    const acceptS1 = await apiJson(`/org/submissions/${acceptedBeforeExpiryId}/approve`, {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: { uploadNow: false },
    });
    expect(acceptS1.status).toBe(200);

    const s2 = await apiJson<SubmissionRecord>('/org/submissions', {
      method: 'POST',
      token: userAToken,
      orgId: orgAId,
      body: {
        submissionType: 'collect_submission',
        title: 'Pre-Expiry Pending Field Batch',
        summary: 'Pending review before expiry',
        payload: { records: 24 },
        action: 'submit',
      },
    });
    expect(s2.status).toBe(201);
    activePhaseSubmissionId = s2.data.id;
  });

  it('B. Expired subscription restricts ONLY Team Admin admin actions while Organization User retains full continuous access', async () => {
    // Expire Org A's subscription cleanly past the 25-day free grace period in DB and run lifecycle sweep
    const pastExpiry = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const pastGraceExpiry = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    await db
      .update(organizationSubscriptions)
      .set({ expiresAt: pastExpiry, graceExpiresAt: pastGraceExpiry })
      .where(eq(organizationSubscriptions.id, activeSubId));

    await runSubscriptionLifecycleSweep(new Date());

    // 1. Organization User can STILL log in normally while org subscription is EXPIRED
    const freshUserToken = await loginAs(userALoginId, 'user');
    expect(freshUserToken).toBeTruthy();

    // 2. Organization User retains full access to Validation, Collect, Analysis
    for (const ping of ['/validation/ping', '/collect/ping', '/analysis/ping']) {
      const pingRes = await apiJson(ping, {
        token: freshUserToken,
        orgId: orgAId,
      });
      expect(pingRes.status).toBe(200);
    }

    // 3. Organization User can create and submit NEW completed work to Team Admin while expired
    const duringExpirySub = await apiJson<SubmissionRecord>('/org/submissions', {
      method: 'POST',
      token: freshUserToken,
      orgId: orgAId,
      body: {
        submissionType: 'analysis_report',
        title: 'Submitted During Subscription Expiry',
        summary: 'Must be delivered and preserved in Team Admin inbox',
        payload: { totalRows: 77, submittedDuringExpiry: true },
        action: 'submit',
      },
    });
    expect(duringExpirySub.status).toBe(201);
    expect(duringExpirySub.data.status).toBe('SUBMITTED');
    expiredPhaseSubmissionId = duringExpirySub.data.id;

    // 4. Organization User can view own history & notifications
    const mySubs = await apiJson<{ items: SubmissionRecord[] }>(
      '/org/submissions/mine',
      { token: freshUserToken, orgId: orgAId },
    );
    expect(mySubs.status).toBe(200);
    expect(mySubs.data.items.some((i) => i.id === expiredPhaseSubmissionId)).toBe(true);

    const userNotifs = await apiJson('/org/notifications', {
      token: freshUserToken,
      orgId: orgAId,
    });
    expect(userNotifs.status).toBe(200);

    // 5. Team Admin can STILL authenticate and access restricted dashboard, billing, org info, notifications, and read-only inbox
    const freshAdminToken = await loginAs(orgAUid, 'team_admin');
    expect(freshAdminToken).toBeTruthy();

    const billingRes = await apiJson<OrganizationBillingOverview>('/org/billing', {
      token: freshAdminToken,
      orgId: orgAId,
    });
    expect(billingRes.status).toBe(200);
    expect(billingRes.data.currentSubscription?.status).toBe('EXPIRED');

    const dashExpired = await apiJson<OrgAdminDashboardData>('/reports/dashboards/org-admin', {
      token: freshAdminToken,
      orgId: orgAId,
    });
    expect(dashExpired.status).toBe(200);
    expect(dashExpired.data.organization.subscriptionSummary?.isRestricted).toBe(true);
    expect(dashExpired.data.organization.subscriptionSummary?.status).toBe('EXPIRED');
    expect(dashExpired.data.organization.subscriptionSummary?.displayStatus).toContain(
      'EXPIRED',
    );

    const orgProfileRead = await apiJson('/org/dashboard', {
      token: freshAdminToken,
      orgId: orgAId,
    });
    expect(orgProfileRead.status).toBe(200);

    const adminNotifs = await apiJson('/org/notifications', {
      token: freshAdminToken,
      orgId: orgAId,
    });
    expect(adminNotifs.status).toBe(200);

    const queueExpired = await apiJson<{
      readOnlyExpired: boolean;
      items: SubmissionRecord[];
      subscriptionSummary?: { isActive: boolean; status: string };
    }>('/org/submissions/queue?view=all', {
      token: freshAdminToken,
      orgId: orgAId,
    });
    expect(queueExpired.status).toBe(200);
    expect(queueExpired.data.readOnlyExpired).toBe(true);
    expect(queueExpired.data.subscriptionSummary?.isActive).toBe(false);
    expect(queueExpired.data.items.some((i) => i.id === expiredPhaseSubmissionId)).toBe(true);
    expect(queueExpired.data.items.some((i) => i.id === activePhaseSubmissionId)).toBe(true);

    // 6. All restricted Team Admin administrative mutations MUST return 403 SUBSCRIPTION_REQUIRED
    const blockedCalls: Array<{
      name: string;
      path: string;
      method: string;
      body: unknown;
    }> = [
      {
        name: 'create user',
        path: '/org/users',
        method: 'POST',
        body: {
          email: blockedUserEmail,
          displayName: 'Should Fail',
          password: testPassword,
          memberRole: 'org_user',
        },
      },
      {
        name: 'update user',
        path: `/org/users/${userAId}`,
        method: 'PATCH',
        body: { status: 'SUSPENDED' },
      },
      {
        name: 'update permissions',
        path: `/org/users/${userAId}/permissions`,
        method: 'PUT',
        body: { permissions: [] },
      },
      {
        name: 'update org settings',
        path: '/org/settings',
        method: 'PATCH',
        body: { requireAdminApproval: false },
      },
      {
        name: 'update org profile',
        path: '/org/profile',
        method: 'PATCH',
        body: { address: 'Attempted Expired Edit' },
      },
      {
        name: 'start review',
        path: `/org/submissions/${expiredPhaseSubmissionId}/review`,
        method: 'POST',
        body: {},
      },
      {
        name: 'approve submission',
        path: `/org/submissions/${expiredPhaseSubmissionId}/approve`,
        method: 'POST',
        body: {},
      },
      {
        name: 'reject submission',
        path: `/org/submissions/${expiredPhaseSubmissionId}/reject`,
        method: 'POST',
        body: { reason: 'Blocked during expiry' },
      },
      {
        name: 'admin edit submission',
        path: `/org/submissions/${expiredPhaseSubmissionId}/admin-edit`,
        method: 'PATCH',
        body: { title: 'Blocked Edit' },
      },
      {
        name: 'upload single submission',
        path: `/org/submissions/${acceptedBeforeExpiryId}/upload-to-server`,
        method: 'POST',
        body: { serverUsername: orgAUid, serverPassword: testPassword },
      },
      {
        name: 'batch upload submissions',
        path: '/org/submissions/upload-batch',
        method: 'POST',
        body: {
          submissionIds: [Number(acceptedBeforeExpiryId)],
          serverUsername: orgAUid,
          serverPassword: testPassword,
        },
      },
    ];

    for (const call of blockedCalls) {
      const res = await apiJson(call.path, {
        method: call.method,
        token: freshAdminToken,
        orgId: orgAId,
        body: call.body,
      });
      expect(res.status, `${call.name} should return 403`).toBe(403);
      expect(res.error?.code, `${call.name} error code`).toBe('SUBSCRIPTION_REQUIRED');
    }

    // Verify restricted admin attempts were recorded in organizationAuditEvents
    const auditRows = await db
      .select()
      .from(organizationAuditEvents)
      .where(
        and(
          eq(organizationAuditEvents.organizationId, Number(orgAId)),
          eq(organizationAuditEvents.action, 'authorization.denied'),
        ),
      );
    expect(auditRows.length).toBeGreaterThanOrEqual(blockedCalls.length);
  });

  it('C. Verified renewal payment automatically restores Team Admin access without re-login and preserves all pending submissions', async () => {
    // Initiate renewal (PENDING_PAYMENT) — unverified renewal must NOT unlock Team Admin!
    const renewInit = await apiJson<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        planId,
        idempotencyKey: `iso-renew-${runId}`,
      },
    });
    expect(renewInit.status).toBe(201);
    const renewSubId = Number(renewInit.data.subscription.id);

    // Still restricted while unverified
    const stillBlocked = await apiJson('/org/settings', {
      method: 'PATCH',
      token: adminAToken,
      orgId: orgAId,
      body: { defaultExportFormat: 'xlsx' },
    });
    expect(stillBlocked.status).toBe(403);
    expect(stillBlocked.error?.code).toBe('SUBSCRIPTION_REQUIRED');

    // Verify payment via trusted server-side payment verification + Super Admin approval
    const verifyRenew = await apiJson(
      `/org/payments/${renewInit.data.payment.id}/verify`,
      {
        method: 'POST',
        token: adminAToken,
        orgId: orgAId,
        body: { simulateOutcome: 'succeeded' },
      },
    );
    expect(verifyRenew.status).toBe(200);

    const approveRenew = await apiJson(
      `/admin/subscriptions/${renewSubId}/approve`,
      {
        method: 'POST',
        token: superToken,
        body: { reason: 'Verified renewal for isolation test' },
      },
    );
    expect(approveRenew.status).toBe(200);

    // Existing adminAToken works immediately (no re-login required!)
    const dashRestored = await apiJson<OrgAdminDashboardData>('/reports/dashboards/org-admin', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(dashRestored.status).toBe(200);
    expect(dashRestored.data.organization.subscriptionSummary?.isRestricted).toBe(false);
    expect(dashRestored.data.organization.subscriptionSummary?.isActive).toBe(true);

    const queueRestored = await apiJson<{
      readOnlyExpired: boolean;
      items: SubmissionRecord[];
    }>('/org/submissions/queue?view=all', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(queueRestored.status).toBe(200);
    expect(queueRestored.data.readOnlyExpired).toBe(false);
    expect(queueRestored.data.items.some((i) => i.id === expiredPhaseSubmissionId)).toBe(
      true,
    );

    // Admin can now approve the submission created while expired AND update settings
    const approveDeferred = await apiJson<{ submission: SubmissionRecord }>(
      `/org/submissions/${expiredPhaseSubmissionId}/approve`,
      {
        method: 'POST',
        token: adminAToken,
        orgId: orgAId,
        body: { uploadNow: false },
      },
    );
    expect(approveDeferred.status).toBe(200);
    expect(approveDeferred.data.submission.status).toBe('APPROVED');

    const settingsRestored = await apiJson('/org/settings', {
      method: 'PATCH',
      token: adminAToken,
      orgId: orgAId,
      body: { defaultExportFormat: 'xlsx' },
    });
    expect(settingsRestored.status).toBe(200);

    // Org User continues working seamlessly with existing token
    const userAfterRenew = await apiJson('/validation/ping', {
      token: userAToken,
      orgId: orgAId,
    });
    expect(userAfterRenew.status).toBe(200);
  });

  it('D. Enforces tenant isolation and prevents org_user privilege escalation', async () => {
    // Org User A cannot access Team Admin queue, create users, or approve submissions
    const userQueue = await apiJson('/org/submissions/queue', {
      token: userAToken,
      orgId: orgAId,
    });
    expect(userQueue.status).toBe(403);

    const userCreateUser = await apiJson('/org/users', {
      method: 'POST',
      token: userAToken,
      orgId: orgAId,
      body: {
        email: extraUserAEmail,
        displayName: 'Unauthorized Create',
        password: testPassword,
        memberRole: 'org_user',
      },
    });
    expect(userCreateUser.status).toBe(403);

    const userApprove = await apiJson(
      `/org/submissions/${activePhaseSubmissionId}/approve`,
      {
        method: 'POST',
        token: userAToken,
        orgId: orgAId,
        body: {},
      },
    );
    expect(userApprove.status).toBe(403);

    // Team Admin B (different tenant) cannot access Org A's submissions
    const crossRead = await apiJson(
      `/org/submissions/${expiredPhaseSubmissionId}`,
      {
        token: adminBToken,
        orgId: orgBId,
      },
    );
    expect([403, 404]).toContain(crossRead.status);

    const crossApprove = await apiJson(
      `/org/submissions/${activePhaseSubmissionId}/approve`,
      {
        method: 'POST',
        token: adminBToken,
        orgId: orgBId,
        body: {},
      },
    );
    expect([403, 404]).toContain(crossApprove.status);

    // Cross-org header spoofing rejected
    const spoofedHeader = await apiJson('/org/submissions/queue', {
      token: adminBToken,
      orgId: orgAId,
    });
    expect(spoofedHeader.status).toBe(403);
  });
});
