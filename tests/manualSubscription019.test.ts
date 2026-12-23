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
  storedFiles,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPaymentAccounts,
  subscriptionPlans,
  subscriptionRequests,
  termsAcceptances,
  userCredentials,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import {
  createPaymentAccount,
  getActivePaymentAccount,
} from '../src/db/paymentAccountRepository.ts';
import {
  autoApproveDueSubscriptions,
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
import { runSubscriptionLifecycleSweep } from '../src/server/services/subscriptionService.ts';
import { addCalendarDaysUtc } from '../src/shared/config/subscriptionTiers.ts';
import type { SubscriptionRequestRecord } from '../src/shared/types/subscriptionRequest.ts';

// Minimal valid PDF payload (passes magic-byte validation in storageService)
const MINIMAL_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n109\n%%EOF\n',
  'utf8',
);

// Minimal valid 1x1 PNG payload (passes magic-byte validation)
const MINIMAL_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex',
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
  if (opts.binary !== undefined) {
    body = new Uint8Array(opts.binary);
  } else if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }

  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method: opts.method ?? (opts.json || opts.binary ? 'POST' : 'GET'),
    headers,
    body,
  });

  const contentType = res.headers.get('content-type');
  if (opts.expectBinary && res.ok) {
    const arr = await res.arrayBuffer();
    return {
      status: res.status,
      body: { success: true },
      rawBuffer: Buffer.from(arr),
      contentType,
    };
  }
  const text = await res.text();
  let parsed: ApiResp<T>['body'];
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { success: res.ok, error: { message: text } };
  }
  return { status: res.status, body: parsed, contentType };
}

describe('M2R-MANUAL-SUBSCRIPTION-019: Manual Renewal, Change Plan & Super Admin Approval', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const testPassword = `TestPwd!${suffix}`;

  let server: http.Server;
  let baseUrl = '';

  let superUserId = 0;
  let adminAUserId = 0;
  let adminBUserId = 0;
  let userAId = 0;

  let orgAId = 0;
  let orgBId = 0;

  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let userAToken = '';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdFileIds: number[] = [];
  const createdPlanIds: number[] = [];
  let createdPaymentAccountId: number | null = null;

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '5mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({ maxAttempts: 200, windowMs: 60_000 }),
        resetLimiter: new SlidingWindowRateLimiter({ maxAttempts: 200, windowMs: 60_000 }),
      }),
    );
    app.use((req, _res, next) => next(new NotFoundError(`No route ${req.path}`)));
    app.use(errorHandlerMiddleware);

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Server failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await ensureDefaultTermsVersionSeeded();
    const activeTerms = await getActivePublishedTerms();
    if (!activeTerms) throw new Error('Active terms version missing');

    const pwdHash = await hashPassword(testPassword);

    // Create Super Admin, Admin A, Admin B, User A
    const superUser = await createLocalUserWithCredentials({
      email: `super-019-${suffix}@m2test.local`,
      loginId: `super-019-${suffix}`,
      displayName: 'Super Admin 019',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superUserId = superUser.id;
    createdUserIds.push(superUser.id);

    const adminA = await createLocalUserWithCredentials({
      email: `admin-a-019-${suffix}@m2test.local`,
      loginId: `admin-a-019-${suffix}`,
      displayName: 'Team Admin A 019',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    adminAUserId = adminA.id;
    createdUserIds.push(adminA.id);

    const adminB = await createLocalUserWithCredentials({
      email: `admin-b-019-${suffix}@m2test.local`,
      loginId: `admin-b-019-${suffix}`,
      displayName: 'Team Admin B 019',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    adminBUserId = adminB.id;
    createdUserIds.push(adminB.id);

    const userA = await createLocalUserWithCredentials({
      email: `user-a-019-${suffix}@m2test.local`,
      loginId: `user-a-019-${suffix}`,
      displayName: 'Org User A 019',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    userAId = userA.id;
    createdUserIds.push(userA.id);

    // Create Org A and Org B
    const [orgA] = await db
      .insert(organizations)
      .values({
        name: `Org A Manual ${suffix}`,
        code: `ORG-A-019-${suffix.toUpperCase()}`,
        slug: `org-a-019-${suffix}`,
        orgUid: `M19A-${suffix.toUpperCase()}-M2`,
        contactEmail: `orga-019-${suffix}@test.local`,
        contactPhone: '+2348011112222',
        status: 'ACTIVE',
        subscriptionStatus: 'verified_active',
        subscriptionTier: 'starter',
        seatLimit: 25,
      })
      .returning();
    orgAId = orgA.id;
    createdOrgIds.push(orgA.id);

    const [orgB] = await db
      .insert(organizations)
      .values({
        name: `Org B Manual ${suffix}`,
        code: `ORG-B-019-${suffix.toUpperCase()}`,
        slug: `org-b-019-${suffix}`,
        orgUid: `M19B-${suffix.toUpperCase()}-M2`,
        contactEmail: `orgb-019-${suffix}@test.local`,
        contactPhone: '+2348033334444',
        status: 'ACTIVE',
        subscriptionStatus: 'verified_active',
        subscriptionTier: 'starter',
        seatLimit: 25,
      })
      .returning();
    orgBId = orgB.id;
    createdOrgIds.push(orgB.id);

    await db.insert(organizationMemberships).values([
      {
        organizationId: orgAId,
        userId: adminAUserId,
        role: 'org_admin',
        status: 'active',
      },
      {
        organizationId: orgAId,
        userId: userAId,
        role: 'org_user',
        status: 'active',
      },
      {
        organizationId: orgBId,
        userId: adminBUserId,
        role: 'org_admin',
        status: 'active',
      },
    ]);

    // Accept mandatory terms for both Team Admins so API calls proceed cleanly
    await recordTermsAcceptance({
      userId: adminAUserId,
      organizationId: orgAId,
      actorRole: 'org_admin',
      termsVersionId: Number(activeTerms.id),
      versionCode: activeTerms.versionCode,
      documentHash: activeTerms.documentHash,
    });
    await recordTermsAcceptance({
      userId: adminBUserId,
      organizationId: orgBId,
      actorRole: 'org_admin',
      termsVersionId: Number(activeTerms.id),
      versionCode: activeTerms.versionCode,
      documentHash: activeTerms.documentHash,
    });

    // Ensure official starter 1mo & professional 3mo plans are priced & active
    const existingStarterPlan = await resolveOfficialPlanByTierAndDuration(
      'm2_starter',
      1,
    ).catch(() => null);
    const starterPlan = await upsertOfficialTierPlan({
      tierCode: 'm2_starter',
      durationMonths: 1,
      priceCents: 2500000,
      currency: 'NGN',
      isActive: true,
      maxUsers: 25,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['pdf', 'csv'],
        maxMonthlyRecords: null,
      },
      actorUserId: superUserId,
    });
    if (!existingStarterPlan) {
      createdPlanIds.push(Number(starterPlan.id));
    }

    const existingProPlan = await resolveOfficialPlanByTierAndDuration(
      'm2_professional',
      3,
    ).catch(() => null);
    const proPlan = await upsertOfficialTierPlan({
      tierCode: 'm2_professional',
      durationMonths: 3,
      priceCents: 6500000,
      currency: 'NGN',
      isActive: true,
      maxUsers: 100,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['pdf', 'csv', 'xlsx'],
        maxMonthlyRecords: null,
      },
      actorUserId: superUserId,
    });
    if (!existingProPlan) {
      createdPlanIds.push(Number(proPlan.id));
    }

    // Seed an active subscription for Org A (with 10 days remaining)
    const starterPlanId = Number(starterPlan.id);
    const activeStarts = new Date(Date.now() - 20 * 24 * 3600 * 1000);
    const activeExpires = new Date(Date.now() + 10 * 24 * 3600 * 1000);
    await db.insert(organizationSubscriptions).values({
      organizationId: orgAId,
      planId: starterPlanId,
      status: 'ACTIVE',
      startsAt: activeStarts,
      expiresAt: activeExpires,
      approvedMaxUsers: 25,
      gracePeriodDays: 25,
      graceExpiresAt: addCalendarDaysUtc(activeExpires, 25),
      approvedByUserId: superUserId,
      approvedAt: activeStarts,
      approvalType: 'MANUAL',
    });

    // Seed an EXPIRED (post-grace) subscription for Org B
    const expiredPaid = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    const expiredGrace = addCalendarDaysUtc(expiredPaid, 25); // 15 days ago
    await db.insert(organizationSubscriptions).values({
      organizationId: orgBId,
      planId: starterPlanId,
      status: 'EXPIRED',
      startsAt: new Date(Date.now() - 70 * 24 * 3600 * 1000),
      expiresAt: expiredPaid,
      approvedMaxUsers: 25,
      gracePeriodDays: 25,
      graceExpiresAt: expiredGrace,
      approvedByUserId: superUserId,
      approvedAt: expiredPaid,
      approvalType: 'MANUAL',
    });

    // Log in all four users
    const login = async (email: string) => {
      const r = await callApi<{ token: string }>(baseUrl, '/auth/login', {
        json: { email, password: testPassword },
      });
      if (r.status !== 200 || !r.body.data?.token) {
        throw new Error(`Login failed for ${email}: ${JSON.stringify(r.body)}`);
      }
      return r.body.data.token;
    };

    const existingActiveAcct = await getActivePaymentAccount();
    if (!existingActiveAcct) {
      const createdAcct = await createPaymentAccount({
        bankName: 'Test Zenith Bank PLC',
        accountName: 'M2 Report Test Account',
        accountNumber: `1019${suffix.slice(0, 6).replace(/[^0-9]/g, '7').padEnd(6, '7')}`,
        accountType: 'Corporate Current',
        paymentInstructions: 'Include Org UID in narration for test verification.',
        status: 'ACTIVE',
        actorUserId: superUserId,
        actorRole: 'super_admin',
      });
      createdPaymentAccountId = Number(createdAcct.id);
    }

    superToken = await login(`super-019-${suffix}@m2test.local`);
    adminAToken = await login(`admin-a-019-${suffix}@m2test.local`);
    adminBToken = await login(`admin-b-019-${suffix}@m2test.local`);
    userAToken = await login(`user-a-019-${suffix}@m2test.local`);
  });

  afterAll(async () => {
    server?.close();
    if (createdOrgIds.length > 0) {
      await db
        .delete(subscriptionRequests)
        .where(inArray(subscriptionRequests.organizationId, createdOrgIds));
      if (createdPaymentAccountId !== null) {
        await db
          .delete(subscriptionPaymentAccounts)
          .where(eq(subscriptionPaymentAccounts.id, createdPaymentAccountId));
      }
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
        .delete(subscriptionApprovals)
        .where(inArray(subscriptionApprovals.organizationId, createdOrgIds));
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds));
      if (createdPlanIds.length > 0) {
        await db
          .delete(subscriptionPlans)
          .where(inArray(subscriptionPlans.id, createdPlanIds))
          .catch(() => undefined);
      }
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds));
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
        .delete(termsAcceptances)
        .where(inArray(termsAcceptances.organizationId, createdOrgIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }
    if (createdFileIds.length > 0) {
      await db.delete(storedFiles).where(inArray(storedFiles.id, createdFileIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  it('1. Disables automatic approval and automatic renewal completely', async () => {
    const directAuto = await autoApproveDueSubscriptions(
      new Date(Date.now() + 90 * 24 * 3600 * 1000),
    );
    expect(directAuto).toBe(0);

    const sweepRes = await runSubscriptionLifecycleSweep(new Date());
    expect(sweepRes.autoApprovedCount).toBe(0);
  });

  it('2. Supports full Team Admin Renewal request workflow (draft, receipt validation, submit, PDF, private isolation, no auto-activate)', async () => {
    // Prefill loads immutable UID and never leaks password fields
    const prefill = await callApi<Record<string, unknown>>(
      baseUrl,
      '/org/subscription-requests/prefill',
      { token: adminAToken, orgId: String(orgAId) },
    );
    expect(prefill.status).toBe(200);
    expect(JSON.stringify(prefill.body.data)).not.toContain(testPassword);
    expect(JSON.stringify(prefill.body.data)).not.toMatch(/password/i);

    // Org User cannot access subscription request endpoints
    const userAttempt = await callApi(baseUrl, '/org/subscription-requests/prefill', {
      token: userAToken,
      orgId: String(orgAId),
    });
    expect(userAttempt.status).toBe(403);

    // Create draft
    const created = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      '/org/subscription-requests',
      {
        token: adminAToken,
        orgId: String(orgAId),
        json: {
          requestType: 'RENEWAL',
          requestedTierCode: 'm2_starter',
          requestedDurationMonths: 1,
          amountPaidCents: 2500000,
          currency: 'NGN',
          bankTransactionReference: `NIP-A-${suffix}`,
          paymentDate: '2026-12-20',
          notes: 'Bank transfer via Zenith',
          submitNow: false,
        },
      },
    );
    expect(created.status).toBe(201);
    const reqRecord = created.body.data!.request;
    expect(reqRecord.status).toBe('DRAFT');
    expect(reqRecord.requestReference).toMatch(/^M2-SUBREQ-\d{8}-[A-Z0-9]{6}$/);
    expect(reqRecord.organizationUid).toBe(`M19A-${suffix.toUpperCase()}-M2`);

    // Reject disallowed receipt extension (.exe)
    const badExt = await callApi(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/receipt`,
      {
        token: adminAToken,
        orgId: String(orgAId),
        binary: Buffer.from('MZfake'),
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent('malware.exe'),
          'X-Mime-Type': 'application/octet-stream',
        },
      },
    );
    expect(badExt.status).toBe(400);

    // Reject empty receipt payload
    const emptyFile = await callApi(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/receipt`,
      {
        token: adminAToken,
        orgId: String(orgAId),
        binary: Buffer.alloc(0),
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent('receipt.pdf'),
          'X-Mime-Type': 'application/pdf',
        },
      },
    );
    expect(emptyFile.status).toBe(400);

    // Upload valid PDF receipt into private storage
    const uploaded = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/receipt`,
      {
        token: adminAToken,
        orgId: String(orgAId),
        binary: MINIMAL_PDF_BYTES,
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent('bank-receipt-a.pdf'),
          'X-Mime-Type': 'application/pdf',
        },
      },
    );
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.data!.request.receiptFileId).toBeTruthy();

    // Update draft amount slightly before submitting
    const updated = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}`,
      {
        method: 'PATCH',
        token: adminAToken,
        orgId: String(orgAId),
        json: { notes: 'Updated depositor name: M19A Ops' },
      },
    );
    expect(updated.status).toBe(200);

    // Submit request (must NOT auto-activate)
    const submitted = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/submit`,
      {
        token: adminAToken,
        orgId: String(orgAId),
        json: { termsAccepted: true, accuracyDeclared: true },
      },
    );
    expect(submitted.status).toBe(200);
    expect(submitted.body.data!.request.status).toBe('SUBMITTED');
    expect(submitted.body.data!.request.paymentVerificationStatus).toBe('PENDING');

    // Cross-tenant isolation: Org B Admin cannot read Org A's request or receipt
    const crossReq = await callApi(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}`,
      { token: adminBToken, orgId: String(orgBId) },
    );
    expect([403, 404]).toContain(crossReq.status);

    const crossReceipt = await callApi(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/receipt`,
      { token: adminBToken, orgId: String(orgBId), expectBinary: true },
    );
    expect([403, 404]).toContain(crossReceipt.status);

    // Org A Admin & Super Admin CAN download private receipt
    const ownerReceipt = await callApi(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/receipt`,
      { token: adminAToken, orgId: String(orgAId), expectBinary: true },
    );
    expect(ownerReceipt.status).toBe(200);
    expect(ownerReceipt.rawBuffer?.subarray(0, 5).toString()).toBe('%PDF-');

    const superReceipt = await callApi(
      baseUrl,
      `/admin/subscription-requests/${reqRecord.id}/receipt`,
      { token: superToken, expectBinary: true },
    );
    expect(superReceipt.status).toBe(200);
    expect(superReceipt.rawBuffer?.subarray(0, 5).toString()).toBe('%PDF-');

    // PDF download returns valid PDF bytes with reference & title and ZERO passwords
    const pdfResp = await callApi(
      baseUrl,
      `/org/subscription-requests/${reqRecord.id}/pdf`,
      { token: adminAToken, orgId: String(orgAId), expectBinary: true },
    );
    expect(pdfResp.status).toBe(200);
    expect(pdfResp.contentType).toContain('application/pdf');
    expect(pdfResp.rawBuffer?.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfResp.rawBuffer?.toString('latin1')).not.toContain(testPassword);

    // Unverified request cannot be renewed by Super Admin
    const prematureRenew = await callApi(
      baseUrl,
      `/admin/subscription-requests/${reqRecord.id}/renew`,
      { token: superToken, json: {} },
    );
    expect(prematureRenew.status).toBe(400);

    // Super Admin reviews -> verifies payment -> renews (preserving remaining paid time!)
    const prevActiveSubs = await db
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.organizationId, orgAId));
    const prevExpiry = prevActiveSubs[0].expiresAt!;

    const reviewRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/admin/subscription-requests/${reqRecord.id}/review`,
      { token: superToken, json: {} },
    );
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.data!.request.status).toBe('UNDER_REVIEW');

    const verifyRes = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/admin/subscription-requests/${reqRecord.id}/verify-payment`,
      {
        token: superToken,
        json: { decision: 'VERIFIED', notes: 'Confirmed on bank statement' },
      },
    );
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data!.request.status).toBe('PAYMENT_VERIFIED');

    const renewRes = await callApi<{
      request: SubscriptionRequestRecord;
      subscriptionId: string;
      startsAt: string;
      expiresAt: string;
      graceExpiresAt: string;
    }>(baseUrl, `/admin/subscription-requests/${reqRecord.id}/renew`, {
      token: superToken,
      json: {},
    });
    expect(renewRes.status).toBe(200);
    expect(renewRes.body.data!.request.status).toBe('COMPLETED');
    const [renewedSubRow] = await db
      .select()
      .from(organizationSubscriptions)
      .where(
        eq(organizationSubscriptions.id, Number(renewRes.body.data!.subscriptionId)),
      )
      .limit(1);
    expect(renewedSubRow?.approvalType).toBe('MANUAL');
    expect(renewedSubRow?.autoApproveAt).toBeNull();

    // Remaining paid time preserved: new expiry must be >= prevExpiry + 25 days
    const newExpiry = new Date(renewRes.body.data!.expiresAt);
    expect(newExpiry.getTime()).toBeGreaterThan(
      prevExpiry.getTime() + 25 * 24 * 3600 * 1000,
    );

    // Duplicate renewal MUST be blocked with 409 Conflict
    const dupRenew = await callApi(
      baseUrl,
      `/admin/subscription-requests/${reqRecord.id}/renew`,
      { token: superToken, json: {} },
    );
    expect(dupRenew.status).toBe(409);
  });

  it('3. Allows post-grace expired Team Admin (Org B) to submit Change Plan request & supports Super Admin Change Plan and Rejection', async () => {
    // Org B is post-grace EXPIRED, yet /org/subscription-requests/* MUST stay accessible
    const created = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      '/org/subscription-requests',
      {
        token: adminBToken,
        orgId: String(orgBId),
        json: {
          requestType: 'CHANGE_PLAN',
          requestedTierCode: 'm2_professional',
          requestedDurationMonths: 3,
          amountPaidCents: 6500000,
          currency: 'NGN',
          bankTransactionReference: `NIP-B-${suffix}`,
          paymentDate: '2026-12-20',
          submitNow: false,
        },
      },
    );
    expect(created.status).toBe(201);
    const reqB = created.body.data!.request;

    // Upload valid PNG receipt
    const pngUpload = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${reqB.id}/receipt`,
      {
        token: adminBToken,
        orgId: String(orgBId),
        binary: MINIMAL_PNG_BYTES,
        headers: {
          'Content-Type': 'image/png',
          'X-File-Name': encodeURIComponent('transfer-proof.png'),
          'X-Mime-Type': 'image/png',
        },
      },
    );
    expect(pngUpload.status).toBe(200);

    const submittedB = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/org/subscription-requests/${reqB.id}/submit`,
      {
        token: adminBToken,
        orgId: String(orgBId),
        json: { termsAccepted: true, accuracyDeclared: true },
      },
    );
    expect(submittedB.status).toBe(200);

    // Super Admin verifies & executes Change Plan
    await callApi(
      baseUrl,
      `/admin/subscription-requests/${reqB.id}/verify-payment`,
      {
        token: superToken,
        json: { decision: 'VERIFIED', notes: 'Matched NGN 65,000 credit' },
      },
    );
    const changeRes = await callApi<{
      request: SubscriptionRequestRecord;
      subscriptionId: string;
      startsAt: string;
      expiresAt: string;
      graceExpiresAt: string;
    }>(baseUrl, `/admin/subscription-requests/${reqB.id}/change-plan`, {
      token: superToken,
      json: {},
    });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body.data!.request.status).toBe('COMPLETED');
    const [changedSubRow] = await db
      .select()
      .from(organizationSubscriptions)
      .where(
        eq(organizationSubscriptions.id, Number(changeRes.body.data!.subscriptionId)),
      )
      .limit(1);
    expect(changedSubRow?.approvedMaxUsers).toBe(100);
    expect(changedSubRow?.approvalType).toBe('MANUAL');

    // Rejection requires a reason and records it
    const rejectCandidate = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      '/org/subscription-requests',
      {
        token: adminBToken,
        orgId: String(orgBId),
        json: {
          requestType: 'RENEWAL',
          requestedTierCode: 'm2_starter',
          requestedDurationMonths: 1,
          amountPaidCents: 2500000,
          currency: 'NGN',
          bankTransactionReference: `NIP-REJ-${suffix}`,
          paymentDate: '2026-12-20',
          termsAccepted: true,
          accuracyDeclared: true,
          submitNow: true,
        },
      },
    );
    const rejId = rejectCandidate.body.data!.request.id;

    const noReasonReject = await callApi(
      baseUrl,
      `/admin/subscription-requests/${rejId}/reject`,
      { token: superToken, json: { reason: '' } },
    );
    expect(noReasonReject.status).toBe(400);

    const rejected = await callApi<{ request: SubscriptionRequestRecord }>(
      baseUrl,
      `/admin/subscription-requests/${rejId}/reject`,
      {
        token: superToken,
        json: { reason: 'Duplicate bank transfer reference provided' },
      },
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body.data!.request.status).toBe('REJECTED');
    expect(rejected.body.data!.request.rejectionReason).toContain('Duplicate');
  });

  it('4. Enforces verification, explicit confirmation, and Super Admin RBAC on direct Organization Registry actions', async () => {
    // Non-super_admin rejected with 403
    const teamAdminAttempt = await callApi(
      baseUrl,
      `/admin/organizations/${orgAId}/renew-subscription`,
      {
        token: adminAToken,
        orgId: String(orgAId),
        json: {
          tierCode: 'm2_starter',
          durationMonths: 1,
          bankTransactionReference: `DIR-BAD-${suffix}`,
          amountPaidCents: 2500000,
          currency: 'NGN',
          paymentVerified: true,
          confirmed: true,
        },
      },
    );
    expect(teamAdminAttempt.status).toBe(403);

    // Missing paymentVerified / confirmed rejected with 400
    const missingVerify = await callApi(
      baseUrl,
      `/admin/organizations/${orgAId}/renew-subscription`,
      {
        token: superToken,
        json: {
          tierCode: 'm2_starter',
          durationMonths: 1,
          bankTransactionReference: `DIR-NOVER-${suffix}`,
          amountPaidCents: 2500000,
          currency: 'NGN',
          paymentVerified: false,
          confirmed: true,
        },
      },
    );
    expect(missingVerify.status).toBe(400);

    // Direct Change Plan succeeds when verified & confirmed
    const directChange = await callApi<{
      subscriptionId: string;
      paymentId: string;
      paymentReference: string;
    }>(baseUrl, `/admin/organizations/${orgAId}/change-plan`, {
      token: superToken,
      json: {
        tierCode: 'm2_professional',
        durationMonths: 3,
        bankTransactionReference: `DIR-OK-${suffix}`,
        amountPaidCents: 6500000,
        currency: 'NGN',
        paymentVerified: true,
        confirmed: true,
        reason: 'Verified direct bank wire',
      },
    });
    expect(directChange.status).toBe(201);
    const [directSubRow] = await db
      .select()
      .from(organizationSubscriptions)
      .where(
        eq(
          organizationSubscriptions.id,
          Number(directChange.body.data!.subscriptionId),
        ),
      )
      .limit(1);
    expect(directSubRow?.approvedMaxUsers).toBe(100);
    expect(directSubRow?.approvalType).toBe('MANUAL');
  });
});
