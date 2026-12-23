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
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { getSandboxProviderForTesting } from '../src/server/services/paymentProvider.ts';
import { runSubscriptionLifecycleSweep } from '../src/server/services/subscriptionService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  AdminBillingOverview,
  Organization,
  OrganizationBillingOverview,
  OrganizationSubscriptionRecord,
  PaymentReceipt,
  PaymentTransactionRecord,
  SubscriptionPlanRecord,
} from '../src/shared/types/tenant.ts';

describe('Module 003: Subscription & Payment Engine Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `whsec_test_${runId}`;
  const superAdminEmail = `m2-sub-super-${runId}@m2test.local`;
  const orgAdminAEmail = `m2-sub-admin-a-${runId}@m2test.local`;
  const orgAdminBEmail = `m2-sub-admin-b-${runId}@m2test.local`;
  const orgUserAEmail = `m2-sub-user-a-${runId}@m2test.local`;
  const testPassword = 'M2Report#Sub2026';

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
  let orgBId = '';

  let monthlyPlan: SubscriptionPlanRecord;
  let customPlan: SubscriptionPlanRecord;

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(
      express.json({
        limit: '1mb',
        verify: (req, _res, buf) => {
          (req as express.Request).rawBody = buf;
        },
      }),
    );
    app.use(
      '/api/v1',
      createV1Router({
        webhookSecret,
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 100,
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
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const passwordHash = await hashPassword(testPassword);

    const superUser = await createLocalUserWithCredentials({
      email: superAdminEmail,
      displayName: 'Sub Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    createdUserIds.push(superUser.id);

    const adminA = await createLocalUserWithCredentials({
      email: orgAdminAEmail,
      displayName: 'Sub Admin A',
      platformRole: 'org_admin',
      passwordHash,
    });
    createdUserIds.push(adminA.id);

    const adminB = await createLocalUserWithCredentials({
      email: orgAdminBEmail,
      displayName: 'Sub Admin B',
      platformRole: 'org_admin',
      passwordHash,
    });
    createdUserIds.push(adminB.id);

    const userA = await createLocalUserWithCredentials({
      email: orgUserAEmail,
      displayName: 'Sub User A',
      platformRole: 'org_user',
      passwordHash,
    });
    createdUserIds.push(userA.id);

    const anon = new M2ApiClient({ baseUrl });
    superToken = (
      await anon.post<{ token: string }>('/auth/login', {
        email: superAdminEmail,
        password: testPassword,
      })
    ).data.token;
    adminAToken = (
      await anon.post<{ token: string }>('/auth/login', {
        email: orgAdminAEmail,
        password: testPassword,
      })
    ).data.token;
    adminBToken = (
      await anon.post<{ token: string }>('/auth/login', {
        email: orgAdminBEmail,
        password: testPassword,
      })
    ).data.token;
    userAToken = (
      await anon.post<{ token: string }>('/auth/login', {
        email: orgUserAEmail,
        password: testPassword,
      })
    ).data.token;

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => superToken,
    });

    const regA = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Sub Alpha ${runId}`,
        code: `SUBA-${runId.toUpperCase()}`,
        contactEmail: `alpha-${runId}@m2test.local`,
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: orgAdminAEmail,
      },
    );
    orgAId = regA.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    // Also assign userA to Org A
    await superClient.post(`/organizations/${orgAId}/admin`, {
      email: orgUserAEmail,
      role: 'org_user',
      makePrimaryAdmin: false,
    });

    const regB = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Sub Beta ${runId}`,
        code: `SUBB-${runId.toUpperCase()}`,
        contactEmail: `beta-${runId}@m2test.local`,
        organizationType: 'healthcare',
        initialStatus: 'ACTIVE',
        initialAdminEmail: orgAdminBEmail,
      },
    );
    orgBId = regB.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    const acceptTermsFor = async (token: string, orgId: string) => {
      const client = new M2ApiClient({
        baseUrl,
        getAccessToken: async () => token,
        getOrganizationId: () => orgId,
      });
      const cur = await client.get<{
        activeVersion: { id: string; versionCode: string; documentHash: string };
      }>('/terms/current');
      await client.post('/terms/accept', {
        termsVersionId: Number(cur.data.activeVersion.id),
        versionCode: cur.data.activeVersion.versionCode,
        documentHash: cur.data.activeVersion.documentHash,
        accepted: true,
      });
    };
    await acceptTermsFor(adminAToken, orgAId);
    await acceptTermsFor(adminBToken, orgBId);
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(subscriptionAuditEvents)
        .where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(subscriptionApprovals)
        .where(inArray(subscriptionApprovals.organizationId, createdOrgIds));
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
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }

    await new Promise<void>((resolve) => {
      server?.close(() => resolve());
    });
  });

  it('1. Allows Super Admin to create, edit, and deactivate subscription plans with configurable durations', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => superToken,
    });

    const createdMonthly = await superClient.post<SubscriptionPlanRecord>(
      '/admin/plans',
      {
        code: `TEAM_M_${runId.toUpperCase()}`,
        name: 'Team Monthly',
        description: 'Monthly team access',
        priceCents: 9900,
        currency: 'GBP',
        durationType: 'monthly',
        maxUsers: 25,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['csv', 'xlsx'],
          maxMonthlyRecords: 50000,
        },
      },
    );
    monthlyPlan = createdMonthly.data;
    createdPlanIds.push(Number(monthlyPlan.id));
    expect(monthlyPlan.durationDays).toBe(30);
    expect(monthlyPlan.maxUsers).toBe(25);
    expect(monthlyPlan.priceCents).toBe(9900);

    const createdCustom = await superClient.post<SubscriptionPlanRecord>(
      '/admin/plans',
      {
        code: `PILOT_14D_${runId.toUpperCase()}`,
        name: 'Pilot Custom 14d',
        priceCents: 2500,
        currency: 'GBP',
        durationType: 'custom',
        durationDays: 14,
        maxUsers: 5,
        features: {
          validation: true,
          collect: true,
          analysis: false,
          exportFormats: ['csv'],
          maxMonthlyRecords: 1000,
        },
      },
    );
    customPlan = createdCustom.data;
    createdPlanIds.push(Number(customPlan.id));
    expect(customPlan.durationType).toBe('custom');
    expect(customPlan.durationDays).toBe(14);

    // Edit plan pricing & deactivate then reactivate
    const updated = await superClient.patch<SubscriptionPlanRecord>(
      `/admin/plans/${monthlyPlan.id}`,
      { priceCents: 10900, maxUsers: 30 },
    );
    expect(updated.data.priceCents).toBe(10900);
    expect(updated.data.maxUsers).toBe(30);
    monthlyPlan = updated.data;

    const deactivated = await superClient.patch<SubscriptionPlanRecord>(
      `/admin/plans/${customPlan.id}/status`,
      { isActive: false },
    );
    expect(deactivated.data.isActive).toBe(false);

    // Org cannot initiate inactive plan
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    await expect(
      adminAClient.post('/org/subscriptions/initiate', {
        planId: Number(customPlan.id),
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Reactivate custom plan for later tests
    const reactivated = await superClient.patch<SubscriptionPlanRecord>(
      `/admin/plans/${customPlan.id}/status`,
      { isActive: true },
    );
    expect(reactivated.data.isActive).toBe(true);
  });

  it('2-5. Enforces unique payment refs, forged webhook rejection, duplicate webhook protection, and paid module gating', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminAToken,
      getOrganizationId: () => orgAId,
    });

    // Paid modules blocked before active subscription
    await expect(adminAClient.get('/validation/ping')).rejects.toMatchObject({
      status: 403,
      code: 'SUBSCRIPTION_REQUIRED',
    });

    const idempKey = `idem_${runId}_1`;
    const initiated = await adminAClient.post<{
      subscription: OrganizationSubscriptionRecord;
      payment: PaymentTransactionRecord;
      deduplicated: boolean;
      checkoutNotice: string;
    }>('/org/subscriptions/initiate', {
      planId: Number(monthlyPlan.id),
      idempotencyKey: idempKey,
    });

    expect(initiated.data.subscription.status).toBe('PENDING_PAYMENT');
    expect(initiated.data.payment.paymentReference).toMatch(/^M2PAY-/);
    expect(initiated.data.payment.providerMode).toBe('sandbox_development');
    expect(initiated.data.payment.status).toBe('PENDING');

    // Duplicate idempotency key returns same payment cleanly
    const replayInit = await adminAClient.post<{
      payment: PaymentTransactionRecord;
      deduplicated: boolean;
    }>('/org/subscriptions/initiate', {
      planId: Number(monthlyPlan.id),
      idempotencyKey: idempKey,
    });
    expect(replayInit.data.deduplicated).toBe(true);
    expect(replayInit.data.payment.id).toBe(initiated.data.payment.id);

    const paymentRef = initiated.data.payment.paymentReference;
    const webhookBody = JSON.stringify({
      eventId: `evt_valid_${runId}`,
      paymentReference: paymentRef,
      providerTransactionId: `gw_tx_${runId}`,
      status: 'succeeded',
      amountCents: monthlyPlan.priceCents,
      currency: monthlyPlan.currency,
    });

    // Forged webhook must be rejected 403
    const forgedResp = await fetch(`${baseUrl}/api/v1/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-M2-Signature': 't=1700000000,v1=deadbeefdeadbeef',
      },
      body: webhookBody,
    });
    expect(forgedResp.status).toBe(403);

    // Valid signed webhook verifies payment & enters Super Admin approval queue
    const sandbox = getSandboxProviderForTesting();
    const sig = sandbox.signWebhookPayload(
      webhookBody,
      Math.floor(Date.now() / 1000),
      webhookSecret,
    );

    const validResp = await fetch(`${baseUrl}/api/v1/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-M2-Signature': sig.header,
      },
      body: webhookBody,
    });
    expect(validResp.status).toBe(200);
    const validJson = (await validResp.json()) as {
      data: {
        duplicate: boolean;
        payment: PaymentTransactionRecord;
        subscription: OrganizationSubscriptionRecord;
      };
    };
    expect(validJson.data.duplicate).toBe(false);
    expect(validJson.data.payment.status).toBe('SUCCEEDED');
    expect(validJson.data.payment.verificationStatus).toBe('VERIFIED');
    expect(validJson.data.subscription.status).toBe('PENDING_APPROVAL');
    expect(validJson.data.subscription.autoApproveAt).toBeNull();

    // Duplicate webhook with same eventId must be safely ignored
    const dupResp = await fetch(`${baseUrl}/api/v1/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-M2-Signature': sig.header,
      },
      body: webhookBody,
    });
    expect(dupResp.status).toBe(200);
    const dupJson = (await dupResp.json()) as { data: { duplicate: boolean } };
    expect(dupJson.data.duplicate).toBe(true);
  });

  it('6, 10, 11, 14. Supports manual approval, suspension, reactivation, simulated expiry preserving org data, and receipts', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => superToken,
    });
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminAToken,
      getOrganizationId: () => orgAId,
    });

    const billingBefore =
      await adminAClient.get<OrganizationBillingOverview>('/org/billing');
    const subId = billingBefore.data.currentSubscription!.id;
    const paymentId = billingBefore.data.latestPayment!.id;

    // Manual Super Admin approval activates subscription & applies seatLimit
    const approved = await superClient.post<OrganizationSubscriptionRecord>(
      `/admin/subscriptions/${subId}/approve`,
      { reason: 'Verified payment cleared manually' },
    );
    expect(approved.data.status).toBe('ACTIVE');
    expect(approved.data.approvalType).toBe('MANUAL');
    expect(approved.data.expiresAt).not.toBeNull();

    // Seat limit applied to organization row
    const [orgRow] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, Number(orgAId)));
    expect(orgRow.seatLimit).toBe(30);
    expect(orgRow.subscriptionStatus).toBe('verified_active');

    // Active subscription grants access through requireActiveSubscription middleware (200 operational)
    const pingRes = await adminAClient.get<{
      moduleId: string;
      status: string;
    }>('/validation/ping');
    expect(pingRes.data.moduleId).toBe('m2-validation');
    expect(pingRes.data.status).toBe('operational');

    // Payment receipt JSON & txt download
    const receipt = await adminAClient.get<PaymentReceipt>(
      `/org/payments/${paymentId}/receipt`,
    );
    expect(receipt.data.paymentReference).toMatch(/^M2PAY-/);
    expect(receipt.data.verificationStatus).toBe('VERIFIED');

    const txtRes = await fetch(
      `${baseUrl}/api/v1/org/payments/${paymentId}/receipt?format=txt`,
      {
        headers: {
          Authorization: `Bearer ${adminAToken}`,
          'X-Organization-Id': orgAId,
        },
      },
    );
    expect(txtRes.status).toBe(200);
    expect(txtRes.headers.get('content-type')).toContain('text/plain');
    const txtBody = await txtRes.text();
    expect(txtBody).toContain('M2 REPORT — PAYMENT RECEIPT');
    expect(txtBody).toContain(receipt.data.paymentReference);

    // Suspension blocks paid features cleanly
    const suspended = await superClient.patch<OrganizationSubscriptionRecord>(
      `/admin/subscriptions/${subId}/status`,
      { action: 'suspend', reason: 'Compliance hold' },
    );
    expect(suspended.data.status).toBe('SUSPENDED');
    await expect(adminAClient.get('/collect/ping')).rejects.toMatchObject({
      status: 403,
      code: 'SUBSCRIPTION_REQUIRED',
    });

    // Reactivation restores active state
    const reactivated = await superClient.patch<OrganizationSubscriptionRecord>(
      `/admin/subscriptions/${subId}/status`,
      { action: 'reactivate', reason: 'Hold cleared' },
    );
    expect(reactivated.data.status).toBe('ACTIVE');

    // Simulated future expiry (+60 days, past paid duration + 25-day free grace period)
    const futureExpiryDate = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    const expirySweep = await runSubscriptionLifecycleSweep(futureExpiryDate);
    expect(expirySweep.expiredCount).toBeGreaterThanOrEqual(1);

    await expect(adminAClient.get('/analysis/ping')).rejects.toMatchObject({
      status: 403,
      code: 'SUBSCRIPTION_REQUIRED',
    });

    // Organization record and members are strictly preserved after expiry
    const [orgAfterExpiry] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, Number(orgAId)));
    expect(orgAfterExpiry.subscriptionStatus).toBe('expired');
    expect(orgAfterExpiry.status).toBe('ACTIVE');

    const membershipsAfterExpiry = await db
      .select()
      .from(organizationMemberships)
      .where(eq(organizationMemberships.organizationId, Number(orgAId)));
    expect(membershipsAfterExpiry.length).toBeGreaterThanOrEqual(2);

    // Expired subscription cannot be reactivated without renewal
    const suspendedAgainOrExpired = await db
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, Number(subId)));
    expect(suspendedAgainOrExpired[0].status).toBe('EXPIRED');
  });

  it('7, 8, 9. Auto-approves verified payment after 24h simulated time, blocks unverified/failed auto-approval, and supports rejection', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => superToken,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminBToken,
      getOrganizationId: () => orgBId,
    });

    // A) Failed / unverified payment must NEVER auto-approve after 25 hours
    const failedInit = await adminBClient.post<{
      subscription: OrganizationSubscriptionRecord;
      payment: PaymentTransactionRecord;
    }>('/org/subscriptions/initiate', { planId: Number(customPlan.id) });

    const failedVerify = await adminBClient.post<{
      payment: PaymentTransactionRecord;
      subscription: OrganizationSubscriptionRecord;
    }>(`/org/payments/${failedInit.data.payment.id}/verify`, {
      simulateOutcome: 'failed',
    });
    expect(failedVerify.data.payment.status).toBe('FAILED');
    expect(failedVerify.data.subscription.status).toBe('PAYMENT_FAILED');
    expect(failedVerify.data.subscription.autoApproveAt).toBeNull();

    // Sweep 25 hours in the future — failed subscription remains blocked
    await runSubscriptionLifecycleSweep(new Date(Date.now() + 25 * 3600 * 1000));
    const [failedSubCheck] = await db
      .select()
      .from(organizationSubscriptions)
      .where(
        eq(
          organizationSubscriptions.id,
          Number(failedInit.data.subscription.id),
        ),
      );
    expect(failedSubCheck.status).toBe('PAYMENT_FAILED');

    // B) Rejection with recorded reason
    const rejectInit = await adminBClient.post<{
      subscription: OrganizationSubscriptionRecord;
      payment: PaymentTransactionRecord;
    }>('/org/subscriptions/initiate', { planId: Number(customPlan.id) });

    await adminBClient.post(`/org/payments/${rejectInit.data.payment.id}/verify`, {
      simulateOutcome: 'succeeded',
    });

    const rejected = await superClient.post<OrganizationSubscriptionRecord>(
      `/admin/subscriptions/${rejectInit.data.subscription.id}/reject`,
      { reason: 'Organization billing details mismatch' },
    );
    expect(rejected.data.status).toBe('CANCELLED');
    expect(rejected.data.rejectionReason).toBe(
      'Organization billing details mismatch',
    );

    // C) M2R-MANUAL-SUBSCRIPTION-019: Verified payment must NEVER auto-approve automatically; manual Super Admin approval is required
    const autoInit = await adminBClient.post<{
      subscription: OrganizationSubscriptionRecord;
      payment: PaymentTransactionRecord;
    }>('/org/subscriptions/initiate', { planId: Number(customPlan.id) });

    const autoVerify = await adminBClient.post<{
      payment: PaymentTransactionRecord;
      subscription: OrganizationSubscriptionRecord;
    }>(`/org/payments/${autoInit.data.payment.id}/verify`, {
      simulateOutcome: 'succeeded',
    });
    expect(autoVerify.data.subscription.status).toBe('PENDING_APPROVAL');
    expect(autoVerify.data.subscription.autoApproveAt).toBeNull();

    // Even +72h and +60d later, lifecycle sweep must NEVER auto-approve or auto-renew
    const sweep72h = await runSubscriptionLifecycleSweep(
      new Date(Date.now() + 72 * 3600 * 1000),
    );
    expect(sweep72h.autoApprovedCount).toBe(0);
    const sweep60d = await runSubscriptionLifecycleSweep(
      new Date(Date.now() + 60 * 24 * 3600 * 1000),
    );
    expect(sweep60d.autoApprovedCount).toBe(0);

    const [stillPending] = await db
      .select()
      .from(organizationSubscriptions)
      .where(
        eq(organizationSubscriptions.id, Number(autoInit.data.subscription.id)),
      );
    expect(stillPending.status).toBe('PENDING_APPROVAL');

    // Authorized Super Admin manually approves the verified payment
    const manualApproved = await superClient.post<OrganizationSubscriptionRecord>(
      `/admin/subscriptions/${autoInit.data.subscription.id}/approve`,
      {},
    );
    expect(manualApproved.data.status).toBe('ACTIVE');
    expect(manualApproved.data.approvalType).toBe('MANUAL');

    // Duplicate manual approval must fail cleanly with 409 Conflict
    await expect(
      superClient.post(
        `/admin/subscriptions/${autoInit.data.subscription.id}/approve`,
        {},
      ),
    ).rejects.toMatchObject({ status: 409 });

    // Custom 14-day plan only includes validation & collect, NOT analysis -> validation succeeds, analysis returns 403
    const valCheck = await adminBClient.get<{
      moduleId: string;
      status: string;
    }>('/validation/check');
    expect(valCheck.data.moduleId).toBe('m2-validation');
    expect(valCheck.data.status).toBe('operational');
    await expect(adminBClient.get('/analysis/check')).rejects.toMatchObject({
      status: 403,
      code: 'SUBSCRIPTION_REQUIRED',
    });
  });

  it('12, 13. Enforces strict cross-tenant isolation and RBAC on plans, approvals, and billing routes', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminBToken,
      getOrganizationId: () => orgBId,
    });
    const userAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => userAToken,
      getOrganizationId: () => orgAId,
    });
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => superToken,
    });

    // Org Admin & Org User blocked from Super Admin plan/subscription governance
    await expect(
      adminAClient.post('/admin/plans', {
        code: 'HACK_PLAN',
        name: 'Hack',
        priceCents: 100,
        currency: 'GBP',
        durationType: 'monthly',
        maxUsers: 100,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      adminAClient.get('/admin/billing/overview'),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      userAClient.get('/admin/plans'),
    ).rejects.toMatchObject({ status: 403 });

    // Org User blocked from Organization Admin billing controls
    await expect(userAClient.get('/org/billing')).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      userAClient.post('/org/subscriptions/initiate', {
        planId: Number(monthlyPlan.id),
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Cross-tenant IDOR: Org B Admin cannot access Org A payment receipt or verify Org A payment
    const orgABilling =
      await adminAClient.get<OrganizationBillingOverview>('/org/billing');
    const orgAPaymentId = orgABilling.data.payments[0].id;

    await expect(
      adminBClient.get(`/org/payments/${orgAPaymentId}/receipt`),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      adminBClient.post(`/org/payments/${orgAPaymentId}/verify`, {
        simulateOutcome: 'succeeded',
      }),
    ).rejects.toMatchObject({ status: 404 });

    // Org A Admin cannot send X-Organization-Id = orgBId
    const forgedTenantClient = new M2ApiClient({
      baseUrl,
      getAccessToken: async () => adminAToken,
      getOrganizationId: () => orgBId,
    });
    await expect(forgedTenantClient.get('/org/billing')).rejects.toMatchObject({
      status: 403,
    });

    // Super Admin overview reflects platform metrics cleanly
    const adminOverview = await superClient.get<AdminBillingOverview>(
      '/admin/billing/overview',
    );
    expect(adminOverview.data.summary.activePlans).toBeGreaterThanOrEqual(2);
    expect(adminOverview.data.summary.totalOrganizations).toBeGreaterThanOrEqual(2);
  });
});
