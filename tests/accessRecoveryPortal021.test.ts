import crypto from 'node:crypto';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  alphaAttachments,
  alphaConversationParticipants,
  alphaConversations,
  alphaMessageReceipts,
  alphaMessages,
  auditEvents,
  authSessions,
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  storedFiles,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPaymentAccounts,
  subscriptionRequests,
  termsAcceptances,
  userCredentials,
  userRoleAssignments,
  users,
  workflowNotifications,
} from '../src/db/schema.ts';
import {
  resolveOfficialPlanByTierAndDuration,
  upsertOfficialTierPlan,
} from '../src/db/subscriptionRepository.ts';
import {
  ensureDefaultTermsVersionSeeded,
  getActivePublishedTerms,
  recordTermsAcceptance,
} from '../src/db/termsRepository.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import type {
  SubscriptionRecoveryPortalStatus,
  SubscriptionRequestRecord,
} from '../src/shared/types/subscriptionRequest.ts';

const MINIMAL_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n109\n%%EOF\n',
  'utf8',
);

interface ApiResp<T = unknown> {
  status: number;
  body: {
    success: boolean;
    data?: T;
    error?: { code?: string; message?: string };
  };
  rawBuffer?: Buffer;
  contentType?: string | null;
}

async function callApi<T = unknown>(
  baseUrl: string,
  path: string,
  opts: {
    method?: string;
    token?: string;
    orgId?: string;
    json?: unknown;
    binary?: Buffer;
    headers?: Record<string, string>;
    expectBinary?: boolean;
  } = {},
): Promise<ApiResp<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers['X-Organization-Id'] = opts.orgId;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.binary !== undefined) {
    body = new Uint8Array(opts.binary);
  }

  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method: opts.method ?? (opts.json !== undefined || opts.binary ? 'POST' : 'GET'),
    headers,
    body,
  });

  if (opts.expectBinary) {
    const ab = await res.arrayBuffer();
    return {
      status: res.status,
      body: { success: res.ok },
      rawBuffer: Buffer.from(ab),
      contentType: res.headers.get('content-type'),
    };
  }

  const parsed = (await res.json()) as ApiResp<T>['body'];
  return { status: res.status, body: parsed, contentType: res.headers.get('content-type') };
}

describe('M2R-ACCESS-RECOVERY-021: Subscription Recovery Portal after Access Blocking', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = `RecPass#${runId}!`;

  let server: http.Server;
  let baseUrl = '';

  let superAdminId = 0;
  let superAdminToken = '';
  let orgAId = 0;
  let orgAAdminId = 0;
  let orgAAdminToken = '';
  let orgAUserId = 0;
  let orgAUserToken = '';

  let orgBId = 0;
  let orgBAdminId = 0;
  let orgBAdminToken = '';

  let paymentAccountId = 0;
  let expectedProMaxUsers = 100;
  let createdRequestId = '';
  let changePlanRequestId = '';
  let supportConvId = '';
  const createdConvIds: number[] = [];

  async function acceptTermsFor(userId: number, orgId: number) {
    const activeTerms = await getActivePublishedTerms();
    if (!activeTerms) return;
    await recordTermsAcceptance({
      userId,
      organizationId: orgId,
      actorRole: 'org_admin',
      termsVersionId: Number(activeTerms.id),
      versionCode: activeTerms.versionCode,
      documentHash: activeTerms.documentHash,
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '4mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({ maxAttempts: 1000, windowMs: 60_000 }),
        resetLimiter: new SlidingWindowRateLimiter({ maxAttempts: 1000, windowMs: 60_000 }),
        webhookSecret: `whsec_rec021_${runId}`,
      }),
    );
    app.use((req, _res, next) => {
      next(new NotFoundError(`Not found: ${req.path}`));
    });
    app.use(errorHandlerMiddleware);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Server failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await ensureDefaultTermsVersionSeeded();

    const pwHash = await hashPassword(password);

    // Super Admin
    const sa = await createLocalUserWithCredentials({
      email: `sa_rec021_${runId}@m2test.local`,
      loginId: `sa_rec021_${runId}`,
      displayName: 'Recovery Test Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwHash,
    });
    superAdminId = sa.id;

    // Ensure Starter 1m and Professional 3m are configured & active
    const existingStarter = await resolveOfficialPlanByTierAndDuration(
      'm2_starter',
      1,
    ).catch(() => null);
    const starterPlan =
      existingStarter ??
      (await upsertOfficialTierPlan({
        tierCode: 'm2_starter',
        durationMonths: 1,
        priceCents: 2500000,
        currency: 'NGN',
        maxUsers: 25,
        isActive: true,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['pdf', 'csv'],
          maxMonthlyRecords: null,
        },
        actorUserId: superAdminId,
      }));
    const existingPro = await resolveOfficialPlanByTierAndDuration(
      'm2_professional',
      3,
    ).catch(() => null);
    const proPlan =
      existingPro ??
      (await upsertOfficialTierPlan({
        tierCode: 'm2_professional',
        durationMonths: 3,
        priceCents: 6500000,
        currency: 'NGN',
        maxUsers: 100,
        isActive: true,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['pdf', 'csv'],
          maxMonthlyRecords: null,
        },
        actorUserId: superAdminId,
      }));
    expectedProMaxUsers = proPlan.maxUsers;

    const saLogin = await callApi<{ token: string }>(baseUrl, '/auth/login', {
      json: { identifier: sa.email, password, accessScope: 'super_admin' },
    });
    expect(saLogin.status).toBe(200);
    superAdminToken = saLogin.body.data!.token;

    // Seed active Super Admin bank account
    const [existingAccount] = await db
      .select()
      .from(subscriptionPaymentAccounts)
      .where(eq(subscriptionPaymentAccounts.status, 'ACTIVE'))
      .limit(1);
    if (!existingAccount) {
      const accRes = await callApi<{ account: { id: string } }>(
        baseUrl,
        '/admin/payment-accounts',
        {
          token: superAdminToken,
          json: {
            bankName: 'Recovery Test Bank',
            accountName: 'M2 Report Recovery Ltd',
            accountNumber: '0987654321',
            accountType: 'Corporate Current',
            paymentInstructions: 'Include Org UID in narration for verification.',
            status: 'ACTIVE',
          },
        },
      );
      expect(accRes.status).toBe(201);
      paymentAccountId = Number(accRes.body.data!.account.id);
    }

    // Org A: Established subscription EXPIRED past 25-day grace period
    const nowMs = Date.now();
    const pastStart = new Date(nowMs - 120 * 24 * 3600 * 1000);
    const pastEnd = new Date(nowMs - 60 * 24 * 3600 * 1000);
    const pastGrace = new Date(nowMs - 35 * 24 * 3600 * 1000);

    const [orgA] = await db
      .insert(organizations)
      .values({
        code: `RECA-${runId.toUpperCase()}`,
        orgUid: `M2-RECA-${runId.toUpperCase()}`,
        slug: `rec-a-${runId}`,
        name: `Recovery Expired Org ${runId}`,
        contactEmail: `admin_a_${runId}@m2test.local`,
        status: 'ACTIVE',
        subscriptionStatus: 'expired',
        organizationCreatedAt: pastStart,
        onboardingSubscriptionStatus: 'COMPLETED',
      })
      .returning();
    orgAId = orgA.id;

    await db.insert(organizationSubscriptions).values({
      organizationId: orgAId,
      planId: Number(starterPlan.id),
      status: 'EXPIRED',
      startsAt: pastStart,
      expiresAt: pastEnd,
      gracePeriodDays: 25,
      graceExpiresAt: pastGrace,
      approvedMaxUsers: 25,
      approvedByUserId: superAdminId,
      approvedAt: pastStart,
      approvalType: 'MANUAL',
    });

    const adminA = await createLocalUserWithCredentials({
      email: `admin_a_${runId}@m2test.local`,
      loginId: `M2-RECA-${runId.toUpperCase()}`,
      displayName: 'Org A Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwHash,
    });
    orgAAdminId = adminA.id;
    await db.insert(organizationMemberships).values({
      organizationId: orgAId,
      userId: orgAAdminId,
      role: 'org_admin',
      status: 'active',
    });
    await acceptTermsFor(orgAAdminId, orgAId);

    // Org A regular user (MUST remain unaffected)
    const userA = await createLocalUserWithCredentials({
      email: `user_a_${runId}@m2test.local`,
      loginId: `user_a_${runId}`,
      displayName: 'Org A Field User',
      platformRole: 'org_user',
      passwordHash: pwHash,
    });
    orgAUserId = userA.id;
    await db.insert(organizationMemberships).values({
      organizationId: orgAId,
      userId: orgAUserId,
      role: 'org_user',
      status: 'active',
    });

    // Org B: Tenant isolation check
    const [orgB] = await db
      .insert(organizations)
      .values({
        code: `RECB-${runId.toUpperCase()}`,
        orgUid: `M2-RECB-${runId.toUpperCase()}`,
        slug: `rec-b-${runId}`,
        name: `Recovery Other Org ${runId}`,
        contactEmail: `admin_b_${runId}@m2test.local`,
        status: 'ACTIVE',
        subscriptionStatus: 'verified_active',
        organizationCreatedAt: new Date(),
        onboardingSubscriptionStatus: 'COMPLETED',
      })
      .returning();
    orgBId = orgB.id;

    const adminB = await createLocalUserWithCredentials({
      email: `admin_b_${runId}@m2test.local`,
      loginId: `M2-RECB-${runId.toUpperCase()}`,
      displayName: 'Org B Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwHash,
    });
    orgBAdminId = adminB.id;
    await db.insert(organizationMemberships).values({
      organizationId: orgBId,
      userId: orgBAdminId,
      role: 'org_admin',
      status: 'active',
    });
    await acceptTermsFor(orgBAdminId, orgBId);

    const bLogin = await callApi<{ token: string }>(baseUrl, '/auth/login', {
      json: { identifier: `M2-RECB-${runId.toUpperCase()}`, password, accessScope: 'team_admin' },
    });
    expect(bLogin.status).toBe(200);
    orgBAdminToken = bLogin.body.data!.token;
  });

  afterAll(async () => {
    try {
      const orgIds = [orgAId, orgBId].filter((id) => id > 0);
      const userIds = [superAdminId, orgAAdminId, orgAUserId, orgBAdminId].filter(
        (id) => id > 0,
      );

      if (createdConvIds.length > 0) {
        await db
          .delete(alphaMessageReceipts)
          .where(inArray(alphaMessageReceipts.userId, userIds))
          .catch(() => undefined);
        await db
          .delete(alphaMessages)
          .where(inArray(alphaMessages.conversationId, createdConvIds))
          .catch(() => undefined);
        await db
          .delete(alphaAttachments)
          .where(inArray(alphaAttachments.conversationId, createdConvIds))
          .catch(() => undefined);
        await db
          .delete(alphaConversationParticipants)
          .where(inArray(alphaConversationParticipants.conversationId, createdConvIds))
          .catch(() => undefined);
        await db
          .delete(alphaConversations)
          .where(inArray(alphaConversations.id, createdConvIds))
          .catch(() => undefined);
      }

      if (orgIds.length > 0) {
        await db.delete(workflowNotifications).where(inArray(workflowNotifications.organizationId, orgIds)).catch(() => undefined);
        await db.delete(subscriptionAuditEvents).where(inArray(subscriptionAuditEvents.organizationId, orgIds)).catch(() => undefined);
        const orgSubs = await db
          .select({ id: organizationSubscriptions.id })
          .from(organizationSubscriptions)
          .where(inArray(organizationSubscriptions.organizationId, orgIds))
          .catch(() => []);
        if (orgSubs.length > 0) {
          await db
            .delete(subscriptionApprovals)
            .where(inArray(subscriptionApprovals.subscriptionId, orgSubs.map((s) => s.id)))
            .catch(() => undefined);
        }
        await db.delete(paymentVerificationRecords).where(inArray(paymentVerificationRecords.organizationId, orgIds)).catch(() => undefined);
        await db.delete(paymentTransactions).where(inArray(paymentTransactions.organizationId, orgIds)).catch(() => undefined);
        await db.delete(subscriptionRequests).where(inArray(subscriptionRequests.organizationId, orgIds)).catch(() => undefined);
        await db.delete(organizationSubscriptions).where(inArray(organizationSubscriptions.organizationId, orgIds)).catch(() => undefined);
        await db.delete(storedFiles).where(inArray(storedFiles.organizationId, orgIds)).catch(() => undefined);
        await db.delete(organizationAuditEvents).where(inArray(organizationAuditEvents.organizationId, orgIds)).catch(() => undefined);
        await db.delete(organizationSettings).where(inArray(organizationSettings.organizationId, orgIds)).catch(() => undefined);
        await db.delete(organizationMemberships).where(inArray(organizationMemberships.organizationId, orgIds)).catch(() => undefined);
        await db.delete(termsAcceptances).where(inArray(termsAcceptances.organizationId, orgIds)).catch(() => undefined);
        await db.delete(organizations).where(inArray(organizations.id, orgIds)).catch(() => undefined);
      }
      if (userIds.length > 0) {
        await db.delete(auditEvents).where(inArray(auditEvents.actorUserId, userIds)).catch(() => undefined);
        await db.delete(authSessions).where(inArray(authSessions.userId, userIds)).catch(() => undefined);
        await db.delete(userRoleAssignments).where(inArray(userRoleAssignments.userId, userIds)).catch(() => undefined);
        await db.delete(userCredentials).where(inArray(userCredentials.userId, userIds)).catch(() => undefined);
        await db.delete(users).where(inArray(users.id, userIds)).catch(() => undefined);
      }
      if (paymentAccountId > 0) {
        await db
          .delete(subscriptionPaymentAccounts)
          .where(eq(subscriptionPaymentAccounts.id, paymentAccountId))
          .catch(() => undefined);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('1. Allows blocked Team Admin login and directs to Recovery Portal status with bank & expiry info', async () => {
    const loginRes = await callApi<{ token: string }>(baseUrl, '/auth/login', {
      json: {
        identifier: `M2-RECA-${runId.toUpperCase()}`,
        password,
        accessScope: 'team_admin',
      },
    });
    expect(loginRes.status).toBe(200);
    orgAAdminToken = loginRes.body.data!.token;

    const statusRes = await callApi<{ recovery: SubscriptionRecoveryPortalStatus }>(
      baseUrl,
      '/org/recovery-portal/status',
      { token: orgAAdminToken, orgId: String(orgAId) },
    );
    expect(statusRes.status).toBe(200);
    const rec = statusRes.body.data!.recovery;
    expect(rec.isBlocked).toBe(true);
    expect(rec.blockReason).toBe('SUBSCRIPTION_EXPIRED');
    expect(rec.organization.orgUid).toBe(`M2-RECA-${runId.toUpperCase()}`);
    expect(rec.subscription?.status).toBe('EXPIRED');
    expect(rec.activePaymentAccount).not.toBeNull();
    expect(rec.chatAvailable).toBe(true);
    expect(rec.tiers.length).toBe(3);
  });

  it('2. Keeps Organization User unaffected while Team Admin is blocked', async () => {
    const userLogin = await callApi<{ token: string }>(baseUrl, '/auth/login', {
      json: {
        identifier: `user_a_${runId}`,
        password,
        accessScope: 'user',
      },
    });
    expect(userLogin.status).toBe(200);
    orgAUserToken = userLogin.body.data!.token;

    const sessionRes = await callApi(baseUrl, '/auth/session', {
      token: orgAUserToken,
    });
    expect(sessionRes.status).toBe(200);

    // Org User cannot open Team Admin recovery portal
    const deniedRecovery = await callApi(baseUrl, '/org/recovery-portal/status', {
      token: orgAUserToken,
      orgId: String(orgAId),
    });
    expect(deniedRecovery.status).toBe(403);
  });

  it('3. Blocks privileged admin actions, bank config routes, and broadcast chat while in recovery mode', async () => {
    // Restricted org settings mutation
    const settingsRes = await callApi(baseUrl, '/org/settings', {
      method: 'PATCH',
      token: orgAAdminToken,
      orgId: String(orgAId),
      json: { timezone: 'Africa/Lagos' },
    });
    expect([402, 403]).toContain(settingsRes.status);

    // Team Admin cannot access Super Admin bank configuration
    const adminBankRes = await callApi(baseUrl, '/admin/payment-accounts', {
      token: orgAAdminToken,
    });
    expect(adminBankRes.status).toBe(403);

    // Team Admin cannot open org_broadcast chat while blocked
    const broadcastRes = await callApi(baseUrl, '/alpha/chat/conversations', {
      token: orgAAdminToken,
      orgId: String(orgAId),
      json: { conversationType: 'org_broadcast', title: 'Bypass Attempt' },
    });
    expect([402, 403]).toContain(broadcastRes.status);

    // Contacts list during recovery is limited to Super Admin support only
    const contactsRes = await callApi<{
      items: Array<{ platformRole: string }>;
      recoveryModeOnly?: boolean;
    }>(baseUrl, '/alpha/chat/contacts', {
      token: orgAAdminToken,
      orgId: String(orgAId),
    });
    expect(contactsRes.status).toBe(200);
    expect(contactsRes.body.data!.recoveryModeOnly).toBe(true);
    expect(
      contactsRes.body.data!.items.every((c) => c.platformRole === 'super_admin'),
    ).toBe(true);
  });

  it('4. Allows Renew Subscription & Change Plan requests with receipt upload and PDF download without auto-activation', async () => {
    // RENEWAL request
    const renewDraft = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      '/org/subscription-requests',
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        json: {
          requestType: 'RENEWAL',
          requestedTierCode: 'm2_starter',
          requestedDurationMonths: 1,
          amountPaidCents: 2500000,
          currency: 'NGN',
          bankTransactionReference: `TXN-REN-${runId}`,
          paymentDate: new Date().toISOString().slice(0, 10),
          termsAccepted: true,
          accuracyDeclared: true,
          submitNow: false,
        },
      },
    );
    expect(renewDraft.status).toBe(201);
    createdRequestId = renewDraft.body.data!.request.id;

    // Upload private receipt
    const rcptRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${createdRequestId}/receipt`,
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        binary: MINIMAL_PDF_BYTES,
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent(`renew-receipt-${runId}.pdf`),
          'X-Mime-Type': 'application/pdf',
        },
      },
    );
    expect(rcptRes.status).toBe(200);

    // Submit request
    const submitRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${createdRequestId}/submit`,
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        json: { termsAccepted: true, accuracyDeclared: true },
      },
    );
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data!.request.status).toBe('SUBMITTED');

    // Submitting NEVER auto-activates access
    const stillBlocked = await callApi<{ recovery: SubscriptionRecoveryPortalStatus }>(
      baseUrl,
      '/org/recovery-portal/status',
      { token: orgAAdminToken, orgId: String(orgAId) },
    );
    expect(stillBlocked.body.data!.recovery.isBlocked).toBe(true);

    // Download PDF copy
    const pdfRes = await callApi(
      baseUrl,
      `/org/subscription-requests/${createdRequestId}/pdf`,
      { token: orgAAdminToken, orgId: String(orgAId), expectBinary: true },
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.contentType).toContain('application/pdf');
    expect(pdfRes.rawBuffer!.length).toBeGreaterThan(200);

    // Cross-tenant receipt access MUST fail
    const crossTenantReceipt = await callApi(
      baseUrl,
      `/org/subscription-requests/${createdRequestId}/receipt`,
      { token: orgBAdminToken, orgId: String(orgBId), expectBinary: true },
    );
    expect([403, 404]).toContain(crossTenantReceipt.status);

    // CHANGE_PLAN request
    const changeDraft = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      '/org/subscription-requests',
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        json: {
          requestType: 'CHANGE_PLAN',
          requestedTierCode: 'm2_professional',
          requestedDurationMonths: 3,
          amountPaidCents: 6500000,
          currency: 'NGN',
          bankTransactionReference: `TXN-CHG-${runId}`,
          paymentDate: new Date().toISOString().slice(0, 10),
          termsAccepted: true,
          accuracyDeclared: true,
          submitNow: false,
        },
      },
    );
    expect(changeDraft.status).toBe(201);
    changePlanRequestId = changeDraft.body.data!.request.id;

    const changeRcpt = await callApi(
      baseUrl,
      `/org/subscription-requests/${changePlanRequestId}/receipt`,
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        binary: MINIMAL_PDF_BYTES,
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent(`change-plan-receipt-${runId}.pdf`),
          'X-Mime-Type': 'application/pdf',
        },
      },
    );
    expect(changeRcpt.status).toBe(200);

    const submitChange = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${changePlanRequestId}/submit`,
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        json: { termsAccepted: true, accuracyDeclared: true },
      },
    );
    expect(submitChange.status).toBe(200);
    expect(submitChange.body.data!.request.status).toBe('SUBMITTED');
  }, 20_000);

  it('5. Keeps Super Admin platform_support chat operational while blocked (text + evidence + reply)', async () => {
    const convRes = await callApi<{ conversation: { id: string } }>(
      baseUrl,
      '/alpha/chat/conversations',
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        json: {
          conversationType: 'platform_support',
          title: `Recovery Help ${runId}`,
        },
      },
    );
    expect(convRes.status).toBe(201);
    supportConvId = convRes.body.data!.conversation.id;
    createdConvIds.push(Number(supportConvId));

    // Attach receipt evidence in support chat
    const attRes = await callApi<{ attachment: { alphaAttachmentId: string } }>(
      baseUrl,
      `/alpha/chat/conversations/${supportConvId}/attachments`,
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        binary: MINIMAL_PDF_BYTES,
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent(`chat-evidence-${runId}.pdf`),
          'X-Mime-Type': 'application/pdf',
        },
      },
    );
    expect(attRes.status).toBe(201);

    // Send text message with attachment
    const msgRes = await callApi<{ message: { id: string } }>(
      baseUrl,
      `/alpha/chat/conversations/${supportConvId}/messages`,
      {
        token: orgAAdminToken,
        orgId: String(orgAId),
        json: {
          messageType: 'document',
          body: 'Please verify our renewal payment evidence.',
          alphaAttachmentId: Number(attRes.body.data!.attachment.alphaAttachmentId),
        },
      },
    );
    expect(msgRes.status).toBe(201);

    // Super Admin replies
    const replyRes = await callApi<{ message: { id: string; body: string } }>(
      baseUrl,
      `/alpha/chat/conversations/${supportConvId}/messages`,
      {
        token: superAdminToken,
        json: {
          messageType: 'text',
          body: 'Received. Verifying your transfer now.',
        },
      },
    );
    expect(replyRes.status).toBe(201);

    // Team Admin reads messages including Super Admin reply
    const listRes = await callApi<{ messages: Array<{ body: string }> }>(
      baseUrl,
      `/alpha/chat/conversations/${supportConvId}/messages`,
      { token: orgAAdminToken, orgId: String(orgAId) },
    );
    expect(listRes.status).toBe(200);
    expect(
      listRes.body.data!.messages.some((m) =>
        m.body.includes('Verifying your transfer now'),
      ),
    ).toBe(true);
  });

  it('6. Allows Super Admin to reject one request (stays blocked) and approve Change Plan to restore normal dashboard', async () => {
    // Reject Renewal request -> Team Admin must remain blocked
    const rejectRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/admin/subscription-requests/${createdRequestId}/reject`,
      {
        token: superAdminToken,
        json: { reason: 'Superseded by Change Plan request.' },
      },
    );
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data!.request.status).toBe('REJECTED');

    const stillBlocked = await callApi<{ recovery: SubscriptionRecoveryPortalStatus }>(
      baseUrl,
      '/org/recovery-portal/status',
      { token: orgAAdminToken, orgId: String(orgAId) },
    );
    expect(stillBlocked.body.data!.recovery.isBlocked).toBe(true);

    // Verify payment & activate Change Plan request
    const verifyRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/admin/subscription-requests/${changePlanRequestId}/verify-payment`,
      {
        token: superAdminToken,
        json: {
          decision: 'VERIFIED',
          notes: 'Bank transfer matched statement.',
        },
      },
    );
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data!.request.paymentVerificationStatus).toBe('VERIFIED');

    const activateRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/admin/subscription-requests/${changePlanRequestId}/activate`,
      {
        token: superAdminToken,
        json: { reason: 'Verified Change Plan activation via Recovery Portal.' },
      },
    );
    expect(activateRes.status).toBe(200);
    expect(activateRes.body.data!.request.status).toBe('COMPLETED');

    // Recovery status now reports UNBLOCKED & restores normal dashboard!
    const restoredRes = await callApi<{ recovery: SubscriptionRecoveryPortalStatus }>(
      baseUrl,
      '/org/recovery-portal/status',
      { token: orgAAdminToken, orgId: String(orgAId) },
    );
    expect(restoredRes.status).toBe(200);
    const restored = restoredRes.body.data!.recovery;
    expect(restored.isBlocked).toBe(false);
    expect(restored.blockReason).toBe('NONE');
    expect(restored.subscription?.tierCode).toBe('m2_professional');
    expect(restored.subscription?.durationMonths).toBe(3);
    expect(restored.subscription?.approvedMaxUsers).toBe(expectedProMaxUsers);
    // History preserved!
    expect(restored.requestsCount).toBe(2);

    // Normal administrative endpoint now succeeds
    const settingsOk = await callApi(baseUrl, '/org/settings', {
      method: 'PATCH',
      token: orgAAdminToken,
      orgId: String(orgAId),
      json: { timezone: 'Africa/Lagos' },
    });
    expect(settingsOk.status).toBe(200);
  });
});
