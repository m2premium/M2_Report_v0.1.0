import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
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
import { evaluateOrganizationOnboardingState } from '../src/server/services/onboardingSubscriptionService.ts';
import {
  addCalendarDaysUtc,
  calculateOnboardingDeadlineMetrics,
} from '../src/shared/config/subscriptionTiers.ts';
import type {
  ActivePaymentAccountView,
  OnboardingSubscriptionSummary,
  SubscriptionPaymentAccountRecord,
  SubscriptionRequestPrefill,
  SubscriptionRequestRecord,
} from '../src/shared/types/subscriptionRequest.ts';

const MINIMAL_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n109\n%%EOF\n',
  'utf8',
);

function extractPdfText(pdfBuffer: Buffer): string {
  const chunks: string[] = [pdfBuffer.toString('latin1')];
  const raw = pdfBuffer.toString('binary');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(raw)) !== null) {
    try {
      const deflated = Buffer.from(match[1], 'binary');
      const inflated = zlib.inflateSync(deflated).toString('utf8');
      chunks.push(inflated);
      // Decode PDFKit hex-encoded TJ string arrays into plain ASCII text
      const tjRegex = /\[([\s\S]*?)\]\s*TJ/g;
      let tjMatch: RegExpExecArray | null;
      while ((tjMatch = tjRegex.exec(inflated)) !== null) {
        const hexParts = tjMatch[1].match(/<([0-9A-Fa-f]+)>/g) ?? [];
        const decoded = hexParts
          .map((h) => Buffer.from(h.slice(1, -1), 'hex').toString('latin1'))
          .join('');
        if (decoded) chunks.push(decoded);
      }
    } catch {
      // ignore non-deflate streams
    }
  }
  return chunks.join('\n');
}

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

describe('M2R-BANK-REGISTRATION-POLICY-020: Bank Account Settings & 10+5 Onboarding Deadline', () => {
  describe('Unit: calculateOnboardingDeadlineMetrics (pure UTC)', () => {
    const reg = new Date('2026-01-01T00:00:00.000Z');

    it('returns PENDING_SUBSCRIPTION during Days 1-10', () => {
      const m = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'PENDING_SUBSCRIPTION',
        hasEstablishedSubscription: false,
        hasSubmittedRequest: false,
        now: new Date('2026-01-05T12:00:00.000Z'),
      });
      expect(m.applies).toBe(true);
      expect(m.status).toBe('PENDING_SUBSCRIPTION');
      expect(m.isDashboardBlocked).toBe(false);
      expect(m.daysRemainingInInitial).toBe(6);
      expect(m.daysRemainingInRestricted).toBe(5);
    });

    it('returns RESTRICTED_NOTIFICATION_PERIOD during Days 11-15 when no request submitted', () => {
      const m = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'PENDING_SUBSCRIPTION',
        hasEstablishedSubscription: false,
        hasSubmittedRequest: false,
        now: new Date('2026-01-12T00:00:00.000Z'),
      });
      expect(m.status).toBe('RESTRICTED_NOTIFICATION_PERIOD');
      expect(m.phase).toBe('PHASE_B_RESTRICTED_5');
      expect(m.isDashboardBlocked).toBe(false);
      expect(m.daysRemainingInRestricted).toBe(4);
    });

    it('returns SUBSCRIPTION_REQUIRED on Day 16+ without submitted request or activation', () => {
      const m = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'RESTRICTED_NOTIFICATION_PERIOD',
        hasEstablishedSubscription: false,
        hasSubmittedRequest: false,
        now: new Date('2026-01-16T00:00:01.000Z'),
      });
      expect(m.status).toBe('SUBSCRIPTION_REQUIRED');
      expect(m.isDashboardBlocked).toBe(true);
      expect(m.daysRemainingInRestricted).toBe(0);
    });

    it('does NOT auto-activate when a request is submitted, and blocks dashboard after Day 15 if still unactivated', () => {
      const duringWindow = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'PENDING_SUBSCRIPTION',
        hasEstablishedSubscription: false,
        hasSubmittedRequest: true,
        now: new Date('2026-01-12T00:00:00.000Z'),
      });
      expect(duringWindow.status).toBe('PENDING_SUBSCRIPTION');
      expect(duringWindow.isDashboardBlocked).toBe(false);

      const afterWindow = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'PENDING_SUBSCRIPTION',
        hasEstablishedSubscription: false,
        hasSubmittedRequest: true,
        now: new Date('2026-01-17T00:00:00.000Z'),
      });
      expect(afterWindow.status).toBe('SUBSCRIPTION_REQUIRED');
      expect(afterWindow.isDashboardBlocked).toBe(true);
    });

    it('marks established subscribers and NOT_APPLICABLE orgs as unaffected', () => {
      const established = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'PENDING_SUBSCRIPTION',
        hasEstablishedSubscription: true,
        hasSubmittedRequest: false,
        now: new Date('2026-03-01T00:00:00.000Z'),
      });
      expect(established.applies).toBe(false);
      expect(established.status).toBe('COMPLETED');
      expect(established.isDashboardBlocked).toBe(false);

      const legacy = calculateOnboardingDeadlineMetrics({
        organizationCreatedAt: reg,
        storedStatus: 'NOT_APPLICABLE',
        hasEstablishedSubscription: false,
        hasSubmittedRequest: false,
        now: new Date('2026-03-01T00:00:00.000Z'),
      });
      expect(legacy.applies).toBe(false);
      expect(legacy.status).toBe('NOT_APPLICABLE');
      expect(legacy.isDashboardBlocked).toBe(false);
    });
  });

  describe('Integration: Bank Account Settings, Snapshot Preservation, 10+5 Policy, RBAC & Isolation', () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const testPassword = `TestPwd!${suffix}`;

    let server: http.Server;
    let baseUrl = '';

    let superUserId = 0;
    let orgNewId = 0;
    let orgExistingId = 0;
    let orgOtherId = 0;
    let adminNewId = 0;
    let adminExistingId = 0;
    let adminOtherId = 0;
    let userNewId = 0;

    let superToken = '';
    let adminNewToken = '';
    let adminExistingToken = '';
    let adminOtherToken = '';
    let userNewToken = '';

    let account1Id = 0;
    let account2Id = 0;
    let previouslyActiveIds: number[] = [];

    const createdUserIds: number[] = [];
    const createdOrgIds: number[] = [];
    const createdFileIds: number[] = [];
    const createdPlanIds: number[] = [];
    const createdAccountIds: number[] = [];

    let firstRequestId = '';
    let firstRequestSnapshotNumber = '';
    let lateRequestId = '';
    let rejectedRequestId = '';

    beforeAll(async () => {
      // Remember & temporarily deactivate any pre-existing active payment accounts
      const preExisting = await db
        .select({ id: subscriptionPaymentAccounts.id })
        .from(subscriptionPaymentAccounts)
        .where(eq(subscriptionPaymentAccounts.status, 'ACTIVE'));
      previouslyActiveIds = preExisting.map((r) => r.id);
      if (previouslyActiveIds.length > 0) {
        await db
          .update(subscriptionPaymentAccounts)
          .set({ status: 'INACTIVE' })
          .where(inArray(subscriptionPaymentAccounts.id, previouslyActiveIds));
      }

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

      const superUser = await createLocalUserWithCredentials({
        email: `super-020-${suffix}@m2test.local`,
        loginId: `super-020-${suffix}`,
        displayName: 'Super Admin 020',
        platformRole: 'super_admin',
        passwordHash: pwdHash,
      });
      superUserId = superUser.id;
      createdUserIds.push(superUser.id);

      const adminNew = await createLocalUserWithCredentials({
        email: `admin-new-020-${suffix}@m2test.local`,
        loginId: `admin-new-020-${suffix}`,
        displayName: 'Team Admin New 020',
        platformRole: 'org_admin',
        passwordHash: pwdHash,
      });
      adminNewId = adminNew.id;
      createdUserIds.push(adminNew.id);

      const adminExisting = await createLocalUserWithCredentials({
        email: `admin-ext-020-${suffix}@m2test.local`,
        loginId: `admin-ext-020-${suffix}`,
        displayName: 'Team Admin Existing 020',
        platformRole: 'org_admin',
        passwordHash: pwdHash,
      });
      adminExistingId = adminExisting.id;
      createdUserIds.push(adminExisting.id);

      const adminOther = await createLocalUserWithCredentials({
        email: `admin-oth-020-${suffix}@m2test.local`,
        loginId: `admin-oth-020-${suffix}`,
        displayName: 'Team Admin Other 020',
        platformRole: 'org_admin',
        passwordHash: pwdHash,
      });
      adminOtherId = adminOther.id;
      createdUserIds.push(adminOther.id);

      const userNew = await createLocalUserWithCredentials({
        email: `user-new-020-${suffix}@m2test.local`,
        loginId: `user-new-020-${suffix}`,
        displayName: 'Org User New 020',
        platformRole: 'org_user',
        passwordHash: pwdHash,
      });
      userNewId = userNew.id;
      createdUserIds.push(userNew.id);

      const now = new Date();
      const [orgNew] = await db
        .insert(organizations)
        .values({
          name: `New Org 020 ${suffix}`,
          code: `ORG-NEW-020-${suffix.toUpperCase()}`,
          slug: `org-new-020-${suffix}`,
          orgUid: `M20N-${suffix.toUpperCase()}-M2`,
          contactEmail: `orgnew-020-${suffix}@test.local`,
          contactPhone: '+2348010002020',
          status: 'ACTIVE',
          subscriptionStatus: 'pending_verification',
          subscriptionTier: 'starter',
          seatLimit: 25,
          organizationCreatedAt: now,
          subscriptionCompletionDeadline: addCalendarDaysUtc(now, 10),
          restrictedNotificationStartAt: addCalendarDaysUtc(now, 10),
          onboardingSubscriptionStatus: 'PENDING_SUBSCRIPTION',
        })
        .returning();
      orgNewId = orgNew.id;
      createdOrgIds.push(orgNew.id);

      const [orgExisting] = await db
        .insert(organizations)
        .values({
          name: `Existing Org 020 ${suffix}`,
          code: `ORG-EXT-020-${suffix.toUpperCase()}`,
          slug: `org-ext-020-${suffix}`,
          orgUid: `M20E-${suffix.toUpperCase()}-M2`,
          contactEmail: `orgext-020-${suffix}@test.local`,
          status: 'ACTIVE',
          subscriptionStatus: 'verified_active',
          subscriptionTier: 'starter',
          seatLimit: 25,
          onboardingSubscriptionStatus: 'NOT_APPLICABLE',
        })
        .returning();
      orgExistingId = orgExisting.id;
      createdOrgIds.push(orgExisting.id);

      const [orgOther] = await db
        .insert(organizations)
        .values({
          name: `Other Org 020 ${suffix}`,
          code: `ORG-OTH-020-${suffix.toUpperCase()}`,
          slug: `org-oth-020-${suffix}`,
          orgUid: `M20O-${suffix.toUpperCase()}-M2`,
          contactEmail: `orgoth-020-${suffix}@test.local`,
          status: 'ACTIVE',
          subscriptionStatus: 'pending_verification',
          subscriptionTier: 'starter',
          seatLimit: 25,
          organizationCreatedAt: now,
          subscriptionCompletionDeadline: addCalendarDaysUtc(now, 10),
          restrictedNotificationStartAt: addCalendarDaysUtc(now, 10),
          onboardingSubscriptionStatus: 'PENDING_SUBSCRIPTION',
        })
        .returning();
      orgOtherId = orgOther.id;
      createdOrgIds.push(orgOther.id);

      await db.insert(organizationSettings).values([
        { organizationId: orgNewId },
        { organizationId: orgExistingId },
        { organizationId: orgOtherId },
      ]);

      await db.insert(organizationMemberships).values([
        { organizationId: orgNewId, userId: adminNewId, role: 'org_admin', status: 'active' },
        { organizationId: orgNewId, userId: userNewId, role: 'org_user', status: 'active' },
        { organizationId: orgExistingId, userId: adminExistingId, role: 'org_admin', status: 'active' },
        { organizationId: orgOtherId, userId: adminOtherId, role: 'org_admin', status: 'active' },
      ]);

      await recordTermsAcceptance({
        userId: adminNewId,
        organizationId: orgNewId,
        actorRole: 'org_admin',
        termsVersionId: Number(activeTerms.id),
        versionCode: activeTerms.versionCode,
        documentHash: activeTerms.documentHash,
      });
      await recordTermsAcceptance({
        userId: adminExistingId,
        organizationId: orgExistingId,
        actorRole: 'org_admin',
        termsVersionId: Number(activeTerms.id),
        versionCode: activeTerms.versionCode,
        documentHash: activeTerms.documentHash,
      });
      await recordTermsAcceptance({
        userId: adminOtherId,
        organizationId: orgOtherId,
        actorRole: 'org_admin',
        termsVersionId: Number(activeTerms.id),
        versionCode: activeTerms.versionCode,
        documentHash: activeTerms.documentHash,
      });

      // Ensure Starter 1 Month plan exists
      const existingStarter = await resolveOfficialPlanByTierAndDuration(
        'm2_starter',
        1,
      ).catch(() => null);
      const starterPlan = await upsertOfficialTierPlan({
        tierCode: 'm2_starter',
        durationMonths: 1,
        priceCents: 3000000,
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
      if (!existingStarter) createdPlanIds.push(Number(starterPlan.id));

      // Seed existing org subscription currently inside the 25-day grace period
      const expiredFiveDaysAgo = new Date(now.getTime() - 5 * 24 * 3600 * 1000);
      const startedThirtyFiveDaysAgo = new Date(now.getTime() - 35 * 24 * 3600 * 1000);
      await db.insert(organizationSubscriptions).values({
        organizationId: orgExistingId,
        planId: Number(starterPlan.id),
        status: 'ACTIVE',
        startsAt: startedThirtyFiveDaysAgo,
        expiresAt: expiredFiveDaysAgo,
        approvedMaxUsers: 25,
        gracePeriodDays: 25,
        graceExpiresAt: addCalendarDaysUtc(expiredFiveDaysAgo, 25),
        approvedByUserId: superUserId,
        approvedAt: startedThirtyFiveDaysAgo,
        approvalType: 'MANUAL',
      });

      const login = async (email: string) => {
        const r = await callApi<{ token: string }>(baseUrl, '/auth/login', {
          json: { email, password: testPassword },
        });
        if (r.status !== 200 || !r.body.data?.token) {
          throw new Error(`Login failed for ${email}: ${JSON.stringify(r.body)}`);
        }
        return r.body.data.token;
      };

      superToken = await login(`super-020-${suffix}@m2test.local`);
      adminNewToken = await login(`admin-new-020-${suffix}@m2test.local`);
      adminExistingToken = await login(`admin-ext-020-${suffix}@m2test.local`);
      adminOtherToken = await login(`admin-oth-020-${suffix}@m2test.local`);
      userNewToken = await login(`user-new-020-${suffix}@m2test.local`);
    });

    afterAll(async () => {
      server?.close();
      if (createdOrgIds.length > 0) {
        await db
          .delete(subscriptionRequests)
          .where(inArray(subscriptionRequests.organizationId, createdOrgIds));
        await db
          .delete(workflowNotifications)
          .where(inArray(workflowNotifications.organizationId, createdOrgIds));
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
        await db
          .delete(organizationAuditEvents)
          .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
        await db
          .delete(termsAcceptances)
          .where(inArray(termsAcceptances.organizationId, createdOrgIds));
        await db
          .delete(organizationMemberships)
          .where(inArray(organizationMemberships.organizationId, createdOrgIds));
        await db
          .delete(organizationSettings)
          .where(inArray(organizationSettings.organizationId, createdOrgIds));
        await db
          .delete(organizations)
          .where(inArray(organizations.id, createdOrgIds));
      }
      if (createdAccountIds.length > 0) {
        await db
          .delete(subscriptionPaymentAccounts)
          .where(inArray(subscriptionPaymentAccounts.id, createdAccountIds));
      }
      if (previouslyActiveIds.length > 0) {
        await db
          .update(subscriptionPaymentAccounts)
          .set({ status: 'ACTIVE' })
          .where(inArray(subscriptionPaymentAccounts.id, previouslyActiveIds));
      }
      if (createdFileIds.length > 0) {
        await db
          .delete(storedFiles)
          .where(inArray(storedFiles.id, createdFileIds))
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
          .where(inArray(auditEvents.actorUserId, createdUserIds));
        await db
          .delete(authSessions)
          .where(inArray(authSessions.userId, createdUserIds));
        await db
          .delete(userRoleAssignments)
          .where(inArray(userRoleAssignments.userId, createdUserIds));
        await db
          .delete(userCredentials)
          .where(inArray(userCredentials.userId, createdUserIds));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
    });

    it('blocks subscription request creation when no active bank payment account exists', async () => {
      const activeCheck = await callApi<{ account: ActivePaymentAccountView | null }>(
        baseUrl,
        '/org/payment-account/active',
        { token: adminNewToken, orgId: String(orgNewId) },
      );
      expect(activeCheck.status).toBe(200);
      expect(activeCheck.body.data?.account).toBeNull();

      const blocked = await callApi(baseUrl, '/org/subscription-requests', {
        token: adminNewToken,
        orgId: String(orgNewId),
        json: {
          requestType: 'SUBSCRIBE',
          requestedTierCode: 'm2_starter',
          requestedDurationMonths: 1,
          amountPaidCents: 3000000,
          currency: 'NGN',
          bankTransactionReference: 'NO-ACCT-REF-001',
          paymentDate: new Date().toISOString().slice(0, 10),
          termsAccepted: true,
          accuracyDeclared: true,
          submitNow: false,
        },
      });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error?.code).toBe('CONFLICT');
      expect(blocked.body.error?.message).toMatch(/bank payment account/i);
    });

    it('enforces strict RBAC on Super Admin payment account endpoints', async () => {
      const orgAdminPost = await callApi(baseUrl, '/admin/payment-accounts', {
        token: adminNewToken,
        orgId: String(orgNewId),
        json: {
          bankName: 'Unauthorized Bank',
          accountName: 'Evil Corp',
          accountNumber: '0000000001',
          accountType: 'Current',
          paymentInstructions: 'Nope',
        },
      });
      expect(orgAdminPost.status).toBe(403);

      const orgUserList = await callApi(baseUrl, '/admin/payment-accounts', {
        token: userNewToken,
        orgId: String(orgNewId),
      });
      expect(orgUserList.status).toBe(403);
    });

    it('allows Super Admin to create an active payment account and exposes read-only active details to orgs', async () => {
      const created = await callApi<{ account: SubscriptionPaymentAccountRecord }>(
        baseUrl,
        '/admin/payment-accounts',
        {
          token: superToken,
          json: {
            bankName: 'First Test Bank PLC',
            accountName: 'M2 Report Holdings Ltd',
            accountNumber: '1122334455',
            accountType: 'Corporate Current',
            paymentInstructions: 'Use your immutable Organization UID as narration.',
            altBankName: 'Second Test Bank',
            altAccountName: 'M2 Report USD Account',
            altAccountNumber: '5544332211',
            altAccountType: 'Domiciliary USD',
            altPaymentInstructions: 'International wire reference required.',
            status: 'ACTIVE',
          },
        },
      );
      expect(created.status).toBe(201);
      const acct = created.body.data!.account;
      account1Id = Number(acct.id);
      createdAccountIds.push(account1Id);
      expect(acct.status).toBe('ACTIVE');

      // Org admin and org user can both read the active account (read-only)
      for (const tok of [adminNewToken, userNewToken]) {
        const res = await callApi<{ account: ActivePaymentAccountView | null }>(
          baseUrl,
          '/org/payment-account/active',
          { token: tok, orgId: String(orgNewId) },
        );
        expect(res.status).toBe(200);
        expect(res.body.data?.account?.bankName).toBe('First Test Bank PLC');
        expect(res.body.data?.account?.accountNumber).toBe('1122334455');
        expect(res.body.data?.account?.altAccountNumber).toBe('5544332211');
      }

      // Prefill exposes activePaymentAccount + onboardingSubscription
      const prefill = await callApi<SubscriptionRequestPrefill>(
        baseUrl,
        '/org/subscription-requests/prefill',
        { token: adminNewToken, orgId: String(orgNewId) },
      );
      expect(prefill.status).toBe(200);
      expect(prefill.body.data?.activePaymentAccount?.accountNumber).toBe('1122334455');
      expect(prefill.body.data?.onboarding?.status).toBe('PENDING_SUBSCRIPTION');
    });

    it('snapshots bank account on request creation and preserves snapshot when Super Admin changes active account', async () => {
      const created = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        '/org/subscription-requests',
        {
          token: adminNewToken,
          orgId: String(orgNewId),
          json: {
            requestType: 'SUBSCRIBE',
            requestedTierCode: 'm2_starter',
            requestedDurationMonths: 1,
            amountPaidCents: 3000000,
            currency: 'NGN',
            bankTransactionReference: `TRX-SNAP-${suffix}`,
            paymentDate: new Date().toISOString().slice(0, 10),
            termsAccepted: true,
            accuracyDeclared: true,
            submitNow: false,
          },
        },
      );
      expect(created.status).toBe(201);
      const reqRec = created.body.data!.request;
      firstRequestId = reqRec.id;
      firstRequestSnapshotNumber = reqRec.paymentAccountSnapshot!.accountNumber;
      expect(firstRequestSnapshotNumber).toBe('1122334455');
      expect(reqRec.paymentReference).toMatch(/^M2-PAY-\d{8}-[A-Z0-9]+$/);

      // Upload receipt & submit
      const upload = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        `/org/subscription-requests/${firstRequestId}/receipt`,
        {
          token: adminNewToken,
          orgId: String(orgNewId),
          binary: MINIMAL_PDF_BYTES,
          headers: {
            'Content-Type': 'application/pdf',
            'X-File-Name': encodeURIComponent('bank-receipt-020.pdf'),
            'X-Mime-Type': 'application/pdf',
          },
        },
      );
      expect(upload.status).toBe(200);
      if (upload.body.data?.request.receiptFileId) {
        createdFileIds.push(Number(upload.body.data.request.receiptFileId));
      }

      const submit = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        `/org/subscription-requests/${firstRequestId}/submit`,
        {
          token: adminNewToken,
          orgId: String(orgNewId),
          json: { termsAccepted: true, accuracyDeclared: true },
        },
      );
      expect(submit.status).toBe(200);
      expect(submit.body.data?.request.status).toBe('SUBMITTED');

      // Super Admin creates a NEW active payment account (automatically deactivates account1)
      const created2 = await callApi<{ account: SubscriptionPaymentAccountRecord }>(
        baseUrl,
        '/admin/payment-accounts',
        {
          token: superToken,
          json: {
            bankName: 'Updated Test Bank PLC',
            accountName: 'M2 Report Treasury',
            accountNumber: '9988776655',
            accountType: 'Corporate Current',
            paymentInstructions: 'Updated bank instructions for future requests.',
            status: 'ACTIVE',
          },
        },
      );
      expect(created2.status).toBe(201);
      account2Id = Number(created2.body.data!.account.id);
      createdAccountIds.push(account2Id);

      // Verify old request STILL holds original snapshot (1122334455)
      const adminList = await callApi<{ items: SubscriptionRequestRecord[] }>(
        baseUrl,
        `/admin/subscription-requests?q=${encodeURIComponent(reqRec.requestReference)}`,
        { token: superToken },
      );
      expect(adminList.status).toBe(200);
      const found = adminList.body.data?.items.find((r) => r.id === firstRequestId);
      expect(found?.paymentAccountSnapshot?.accountNumber).toBe('1122334455');
      expect(found?.paymentAccountSnapshot?.bankName).toBe('First Test Bank PLC');
      expect(found?.organizationOnboardingStatus).toBe('PENDING_SUBSCRIPTION');

      // Verify PDF renders snapshot and NEVER contains passwords
      const pdf = await callApi(
        baseUrl,
        `/org/subscription-requests/${firstRequestId}/pdf`,
        { token: adminNewToken, orgId: String(orgNewId), expectBinary: true },
      );
      expect(pdf.status).toBe(200);
      const pdfText = extractPdfText(pdf.rawBuffer!);
      expect(pdfText).toContain('1122334455');
      expect(pdfText).toContain(reqRec.paymentReference!);
      expect(pdfText).not.toContain(testPassword);

      // Cross-tenant isolation: Org Other cannot view or download Org New's request PDF
      const crossPdf = await callApi(
        baseUrl,
        `/org/subscription-requests/${firstRequestId}/pdf`,
        { token: adminOtherToken, orgId: String(orgOtherId) },
      );
      expect(crossPdf.status).toBe(404);
    });

    it('preserves rejection reason and allows resubmission; drafts/rejected do NOT stop 10+5 deadline', async () => {
      // Reject the first request
      const rejected = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        `/admin/subscription-requests/${firstRequestId}/reject`,
        {
          token: superToken,
          json: { reason: 'Transfer narration missing Organization UID.' },
        },
      );
      expect(rejected.status).toBe(200);
      expect(rejected.body.data?.request.status).toBe('REJECTED');
      expect(rejected.body.data?.request.rejectionReason).toBe(
        'Transfer narration missing Organization UID.',
      );
      rejectedRequestId = firstRequestId;

      // Move orgNew registration date back 16 days (Day 17)
      const sixteenDaysAgo = new Date(Date.now() - 16 * 24 * 3600 * 1000);
      await db
        .update(organizations)
        .set({
          organizationCreatedAt: sixteenDaysAgo,
          subscriptionCompletionDeadline: addCalendarDaysUtc(sixteenDaysAgo, 10),
          restrictedNotificationStartAt: addCalendarDaysUtc(sixteenDaysAgo, 10),
          onboardingSubscriptionStatus: 'PENDING_SUBSCRIPTION',
        })
        .where(eq(organizations.id, orgNewId));

      // Evaluate -> rejected request must NOT stop countdown; org must enter SUBSCRIPTION_REQUIRED
      const evalState = await evaluateOrganizationOnboardingState(orgNewId);
      expect(evalState.status).toBe('SUBSCRIPTION_REQUIRED');
      expect(evalState.isDashboardBlocked).toBe(true);

      // Restricted org status endpoint reflects SUBSCRIPTION_REQUIRED
      const statusRes = await callApi<{ onboarding: OnboardingSubscriptionSummary }>(
        baseUrl,
        '/org/onboarding-subscription-status',
        { token: adminNewToken, orgId: String(orgNewId) },
      );
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data?.onboarding.isDashboardBlocked).toBe(true);

      // Team Admin restricted mutation is blocked with SUBSCRIPTION_REQUIRED
      const blockedSettings = await callApi(baseUrl, '/org/settings', {
        method: 'PATCH',
        token: adminNewToken,
        orgId: String(orgNewId),
        json: { timezone: 'Africa/Lagos' },
      });
      expect(blockedSettings.status).toBe(403);
      expect(blockedSettings.body.error?.code).toBe('SUBSCRIPTION_REQUIRED');

      // Team Admin can still submit a late resubmission using the LATEST active bank account (9988776655)
      const lateCreate = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        '/org/subscription-requests',
        {
          token: adminNewToken,
          orgId: String(orgNewId),
          json: {
            requestType: 'SUBSCRIBE',
            requestedTierCode: 'm2_starter',
            requestedDurationMonths: 1,
            amountPaidCents: 3000000,
            currency: 'NGN',
            bankTransactionReference: `TRX-LATE-${suffix}`,
            paymentDate: new Date().toISOString().slice(0, 10),
            termsAccepted: true,
            accuracyDeclared: true,
            submitNow: false,
          },
        },
      );
      expect(lateCreate.status).toBe(201);
      lateRequestId = lateCreate.body.data!.request.id;
      expect(lateRequestId).not.toBe(rejectedRequestId);
      expect(lateCreate.body.data!.request.paymentAccountSnapshot?.accountNumber).toBe('9988776655');

      const uploadLate = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        `/org/subscription-requests/${lateRequestId}/receipt`,
        {
          token: adminNewToken,
          orgId: String(orgNewId),
          binary: MINIMAL_PDF_BYTES,
          headers: {
            'Content-Type': 'application/pdf',
            'X-File-Name': encodeURIComponent('late-receipt-020.pdf'),
            'X-Mime-Type': 'application/pdf',
          },
        },
      );
      expect(uploadLate.status).toBe(200);
      if (uploadLate.body.data?.request.receiptFileId) {
        createdFileIds.push(Number(uploadLate.body.data.request.receiptFileId));
      }

      const submitLate = await callApi<{ request: SubscriptionRequestRecord }>(
        baseUrl,
        `/org/subscription-requests/${lateRequestId}/submit`,
        {
          token: adminNewToken,
          orgId: String(orgNewId),
          json: { termsAccepted: true, accuracyDeclared: true },
        },
      );
      expect(submitLate.status).toBe(200);

      // Submitting alone does NOT auto-activate or unblock dashboard
      const stillBlocked = await evaluateOrganizationOnboardingState(orgNewId);
      expect(stillBlocked.status).toBe('SUBSCRIPTION_REQUIRED');
      expect(stillBlocked.isDashboardBlocked).toBe(true);

      // Super Admin manually verifies payment then activates subscription
      const verify = await callApi(
        baseUrl,
        `/admin/subscription-requests/${lateRequestId}/verify-payment`,
        {
          token: superToken,
          json: { decision: 'VERIFIED', notes: 'Matched bank statement deposit.' },
        },
      );
      expect(verify.status).toBe(200);

      const activate = await callApi(
        baseUrl,
        `/admin/subscription-requests/${lateRequestId}/activate`,
        { token: superToken, json: {} },
      );
      expect(activate.status).toBe(200);

      // Onboarding is now COMPLETED, dashboard unlocked, orgUid preserved
      const restored = await callApi<{ onboarding: OnboardingSubscriptionSummary }>(
        baseUrl,
        '/org/onboarding-subscription-status',
        { token: adminNewToken, orgId: String(orgNewId) },
      );
      expect(restored.status).toBe(200);
      expect(restored.body.data?.onboarding.status).toBe('COMPLETED');
      expect(restored.body.data?.onboarding.isDashboardBlocked).toBe(false);

      const [orgRow] = await db
        .select()
        .from(organizations)
        .where(eq(organizations.id, orgNewId));
      expect(orgRow.orgUid).toBe(`M20N-${suffix.toUpperCase()}-M2`);
      expect(orgRow.onboardingSubscriptionStatus).toBe('COMPLETED');

      const restoredSettings = await callApi(baseUrl, '/org/settings', {
        method: 'PATCH',
        token: adminNewToken,
        orgId: String(orgNewId),
        json: { timezone: 'Africa/Lagos' },
      });
      expect(restoredSettings.status).toBe(200);
    });

    it('keeps existing subscribers with 25-day grace period completely unaffected by the 10+5 deadline', async () => {
      const statusRes = await callApi<{ onboarding: OnboardingSubscriptionSummary }>(
        baseUrl,
        '/org/onboarding-subscription-status',
        { token: adminExistingToken, orgId: String(orgExistingId) },
      );
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data?.onboarding.applies).toBe(false);
      expect(statusRes.body.data?.onboarding.isDashboardBlocked).toBe(false);

      const billingRes = await callApi<{
        currentSubscription: { displayStatus?: string; inGracePeriod?: boolean } | null;
      }>(baseUrl, '/org/billing', {
        token: adminExistingToken,
        orgId: String(orgExistingId),
      });
      expect(billingRes.status).toBe(200);
      expect(billingRes.body.data?.currentSubscription?.inGracePeriod).toBe(true);
      expect(billingRes.body.data?.currentSubscription?.displayStatus).toBe('GRACE_PERIOD');
    });
  });
});
