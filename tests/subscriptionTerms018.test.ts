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
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  termsAcceptances,
  termsVersions,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import {
  ensureDefaultTermsVersionSeeded,
  getActivePublishedTerms,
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
import {
  OFFICIAL_DEFAULT_USER_LIMITS,
  OFFICIAL_GRACE_PERIOD_DAYS,
  addCalendarDaysUtc,
  calculateGracePeriodMetrics,
  deriveSubscriptionDisplayStatus,
  getDefaultUserLimitForSlot,
} from '../src/shared/config/subscriptionTiers.ts';
import type { OrgAdminDashboardData } from '../src/shared/types/reporting.ts';
import type {
  OfficialTierCatalogEntry,
  Organization,
  OrganizationBillingOverview,
  OrganizationSubscriptionRecord,
  TermsAdminMonitoringOverview,
  TermsVersionRecord,
} from '../src/shared/types/tenant.ts';

describe('M2R-SUBSCRIPTION-TERMS-018: Unit Tests', () => {
  it('defines the exact six official default Organization User limits', () => {
    expect(OFFICIAL_DEFAULT_USER_LIMITS).toEqual({
      m2_starter: { 1: 25, 2: 50 },
      m2_professional: { 3: 100, 6: 200 },
      m2_vip: { 9: 300, 12: 500 },
    });
    expect(getDefaultUserLimitForSlot('m2_starter', 1)).toBe(25);
    expect(getDefaultUserLimitForSlot('m2_starter', 2)).toBe(50);
    expect(getDefaultUserLimitForSlot('m2_professional', 3)).toBe(100);
    expect(getDefaultUserLimitForSlot('m2_professional', 6)).toBe(200);
    expect(getDefaultUserLimitForSlot('m2_vip', 9)).toBe(300);
    expect(getDefaultUserLimitForSlot('m2_vip', 12)).toBe(500);
    expect(OFFICIAL_GRACE_PERIOD_DAYS).toBe(25);
  });

  it('calculates exact 25-calendar-day UTC grace period without timezone drift', () => {
    const paidExpiresAt = new Date('2026-01-01T12:00:00.000Z');
    const graceExpiresAt = addCalendarDaysUtc(paidExpiresAt, 25);
    expect(graceExpiresAt.toISOString()).toBe('2026-01-26T12:00:00.000Z');

    // Final hour before grace ends -> still GRACE_PERIOD
    const lastDayMetrics = calculateGracePeriodMetrics({
      paidExpiresAt,
      gracePeriodDays: 25,
      graceExpiresAt,
      now: new Date('2026-01-26T11:00:00.000Z'),
    });
    expect(lastDayMetrics.inGracePeriod).toBe(true);
    expect(lastDayMetrics.isFullyExpired).toBe(false);
    expect(lastDayMetrics.graceDaysRemaining).toBe(1);
    expect(
      deriveSubscriptionDisplayStatus({
        status: 'ACTIVE',
        expiresAt: paidExpiresAt,
        graceExpiresAt,
        gracePeriodDays: 25,
        renewalOfSubscriptionId: null,
        now: new Date('2026-01-26T11:00:00.000Z'),
      }),
    ).toBe('GRACE_PERIOD');

    // Exact boundary at grace expiry -> EXPIRED
    const afterGraceMetrics = calculateGracePeriodMetrics({
      paidExpiresAt,
      gracePeriodDays: 25,
      graceExpiresAt,
      now: new Date('2026-01-26T12:00:00.000Z'),
    });
    expect(afterGraceMetrics.inGracePeriod).toBe(false);
    expect(afterGraceMetrics.isFullyExpired).toBe(true);
    expect(afterGraceMetrics.graceDaysRemaining).toBe(0);
    expect(
      deriveSubscriptionDisplayStatus({
        status: 'ACTIVE',
        expiresAt: paidExpiresAt,
        graceExpiresAt,
        gracePeriodDays: 25,
        renewalOfSubscriptionId: null,
        now: new Date('2026-01-26T12:00:00.000Z'),
      }),
    ).toBe('EXPIRED');
  });
});

describe('M2R-SUBSCRIPTION-TERMS-018: API Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const testPassword = `T018#${runId}!Sec`;
  const superEmail = `m2-t018-super-${runId}@m2test.local`;
  const adminAEmail = `m2-t018-admin-a-${runId}@m2test.local`;
  const adminBEmail = `m2-t018-admin-b-${runId}@m2test.local`;
  const userA1Email = `m2-t018-user-a1-${runId}@m2test.local`;
  const userA2Email = `m2-t018-user-a2-${runId}@m2test.local`;
  const customTermsCode = `M2-TC-TEST-${runId.toUpperCase()}`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];
  const createdTermsVersionIds: number[] = [];
  const savedStarter1mPlanBackup: {
    existed: boolean;
    row?: typeof subscriptionPlans.$inferSelect;
  } = { existed: false };

  let server: http.Server;
  let baseUrl = '';
  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let userA1Token = '';
  let orgAId = '';
  let orgAUid = '';
  let orgBId = '';
  let orgBUid = '';
  let subAId = 0;
  let subBId = 0;
  let originalTermsVersionId = 0;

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
    };
  }

  async function loginAs(
    identifier: string,
    accessScope?: 'super_admin' | 'team_admin' | 'user',
  ) {
    return apiJson<{
      token: string;
      principal: {
        termsAcceptanceRequired?: boolean;
        activeTermsVersionCode?: string | null;
      };
    }>('/auth/login', {
      method: 'POST',
      body: {
        identifier,
        password: testPassword,
        ...(accessScope ? { accessScope } : {}),
      },
    });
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

    await ensureDefaultTermsVersionSeeded();
    const seeded = await getActivePublishedTerms();
    if (!seeded) throw new Error('Expected active published default Terms version.');
    originalTermsVersionId = Number(seeded.id);

    // Back up existing M2_STARTER_1M plan row so we leave the DB in its prior state
    const [existingStarter1m] = await db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.code, 'M2_STARTER_1M'));
    if (existingStarter1m) {
      savedStarter1mPlanBackup.existed = true;
      savedStarter1mPlanBackup.row = existingStarter1m;
    }

    const passwordHash = await hashPassword(testPassword);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'T018 Super',
      platformRole: 'super_admin',
      passwordHash,
    });
    const adminA = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'T018 Admin A',
      platformRole: 'org_admin',
      passwordHash,
    });
    const adminB = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'T018 Admin B',
      platformRole: 'org_admin',
      passwordHash,
    });
    createdUserIds.push(superUser.id, adminA.id, adminB.id);

    const superLogin = await loginAs(superEmail, 'super_admin');
    expect(superLogin.status).toBe(200);
    // Super Admin is never blocked by Team Admin Terms gate
    expect(superLogin.data.principal.termsAcceptanceRequired).toBeFalsy();
    superToken = superLogin.data.token;

    const orgARes = await apiJson<{ organization: Organization }>('/organizations', {
      method: 'POST',
      token: superToken,
      body: {
        name: `T018 Alpha ${runId}`,
        code: `T18A-${runId.slice(-4).toUpperCase()}`,
        slug: `t018-alpha-${runId}`,
        contactEmail: `t18a-${runId}@m2test.local`,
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
        name: `T018 Beta ${runId}`,
        code: `T18B-${runId.slice(-4).toUpperCase()}`,
        slug: `t018-beta-${runId}`,
        contactEmail: `t18b-${runId}@m2test.local`,
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminBEmail,
      },
    });
    expect(orgBRes.status).toBe(201);
    orgBId = orgBRes.data.organization.id;
    orgBUid = orgBRes.data.organization.orgUid ?? orgBRes.data.organization.code;
    createdOrgIds.push(Number(orgBId));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    // Restore original seeded Terms version to PUBLISHED before removing test versions
    if (originalTermsVersionId > 0) {
      await db
        .update(termsVersions)
        .set({ status: 'PUBLISHED' })
        .where(eq(termsVersions.id, originalTermsVersionId));
    }

    if (createdTermsVersionIds.length > 0) {
      await db
        .delete(termsAcceptances)
        .where(inArray(termsAcceptances.termsVersionId, createdTermsVersionIds));
      await db
        .delete(termsVersions)
        .where(inArray(termsVersions.id, createdTermsVersionIds));
    }

    if (createdUserIds.length > 0) {
      await db
        .delete(termsAcceptances)
        .where(inArray(termsAcceptances.userId, createdUserIds));
    }

    if (createdOrgIds.length > 0) {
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

    // Restore M2_STARTER_1M plan row to original state
    if (savedStarter1mPlanBackup.existed && savedStarter1mPlanBackup.row) {
      const r = savedStarter1mPlanBackup.row;
      await db
        .update(subscriptionPlans)
        .set({
          priceCents: r.priceCents,
          currency: r.currency,
          maxUsers: r.maxUsers,
          isActive: r.isActive,
          description: r.description,
          features: r.features,
        })
        .where(eq(subscriptionPlans.id, r.id));
    } else if (!savedStarter1mPlanBackup.existed) {
      await db
        .delete(subscriptionPlans)
        .where(eq(subscriptionPlans.code, 'M2_STARTER_1M'));
    }

    if (createdUserIds.length > 0) {
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  it('A. Exposes official default limits, validates custom limits, snapshots approvedMaxUsers, and isolates explicit limit adjustments', async () => {
    const tiersRes = await apiJson<{ tiers: OfficialTierCatalogEntry[] }>(
      '/admin/subscription-tiers',
      { token: superToken },
    );
    expect(tiersRes.status).toBe(200);
    const starter = tiersRes.data.tiers.find((t) => t.tierCode === 'm2_starter');
    const pro = tiersRes.data.tiers.find((t) => t.tierCode === 'm2_professional');
    const vip = tiersRes.data.tiers.find((t) => t.tierCode === 'm2_vip');
    expect(starter?.durations.map((d) => [d.durationMonths, d.defaultMaxUsers])).toEqual([
      [1, 25],
      [2, 50],
    ]);
    expect(pro?.durations.map((d) => [d.durationMonths, d.defaultMaxUsers])).toEqual([
      [3, 100],
      [6, 200],
    ]);
    expect(vip?.durations.map((d) => [d.durationMonths, d.defaultMaxUsers])).toEqual([
      [9, 300],
      [12, 500],
    ]);

    // Backend rejects invalid maxUsers (0 / negative)
    const badLimit = await apiJson(
      '/admin/subscription-tiers/m2_starter/durations/1',
      {
        method: 'PUT',
        token: superToken,
        body: { priceCents: 1500000, currency: 'NGN', maxUsers: 0, isActive: true },
      },
    );
    expect(badLimit.status).toBe(400);

    // Configure M2 Starter 1 Month with limit = 1 (so we can verify Team Admin exclusion!)
    const cfg1 = await apiJson('/admin/subscription-tiers/m2_starter/durations/1', {
      method: 'PUT',
      token: superToken,
      body: {
        priceCents: 1500000,
        currency: 'NGN',
        maxUsers: 1,
        isActive: true,
        description: 'T018 snapshot test',
      },
    });
    expect(cfg1.status).toBe(200);

    // Assign Org A -> snapshots approvedMaxUsers = 1
    const assignA = await apiJson<OrganizationSubscriptionRecord>(
      '/admin/subscriptions/assign',
      {
        method: 'POST',
        token: superToken,
        body: {
          organizationId: Number(orgAId),
          tierCode: 'm2_starter',
          durationMonths: 1,
        },
      },
    );
    expect(assignA.status).toBe(201);
    expect(assignA.data.approvedMaxUsers).toBe(1);
    expect(assignA.data.gracePeriodDays).toBe(25);
    expect(assignA.data.graceExpiresAt).toBeTruthy();
    subAId = Number(assignA.data.id);

    // Change plan default limit to 40 later -> MUST NOT silently alter Org A's snapshot
    const cfg40 = await apiJson('/admin/subscription-tiers/m2_starter/durations/1', {
      method: 'PUT',
      token: superToken,
      body: {
        priceCents: 1500000,
        currency: 'NGN',
        maxUsers: 40,
        isActive: true,
      },
    });
    expect(cfg40.status).toBe(200);

    // Assign Org B -> gets new snapshot approvedMaxUsers = 40
    const assignB = await apiJson<OrganizationSubscriptionRecord>(
      '/admin/subscriptions/assign',
      {
        method: 'POST',
        token: superToken,
        body: {
          organizationId: Number(orgBId),
          tierCode: 'm2_starter',
          durationMonths: 1,
        },
      },
    );
    expect(assignB.status).toBe(201);
    expect(assignB.data.approvedMaxUsers).toBe(40);
    subBId = Number(assignB.data.id);

    // Verify Org A's snapshot remained 1
    const [subARow] = await db
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, subAId));
    expect(subARow.approvedMaxUsers).toBe(1);

    // Explicit authorized adjustment updates ONLY Org B and logs audit event
    const adjustB = await apiJson<OrganizationSubscriptionRecord>(
      `/admin/subscriptions/${subBId}/limit`,
      {
        method: 'PATCH',
        token: superToken,
        body: {
          approvedMaxUsers: 60,
          gracePeriodDays: 25,
          reason: 'Explicit pilot expansion for Beta organization',
        },
      },
    );
    expect(adjustB.status).toBe(200);
    expect(adjustB.data.approvedMaxUsers).toBe(60);

    const [subARowAfter] = await db
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, subAId));
    expect(subARowAfter.approvedMaxUsers).toBe(1);

    const limitAudits = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, Number(orgBId)),
          eq(auditEvents.action, 'subscription.limit_updated'),
        ),
      );
    expect(limitAudits.length).toBeGreaterThanOrEqual(1);
  });

  it('B. Enforces mandatory Team Admin Terms acceptance server-side without blocking org_user/super_admin and without granting device GPS permission', async () => {
    // 1. Fresh Team Admin A logs in -> termsAcceptanceRequired MUST be true
    const adminALogin = await loginAs(orgAUid, 'team_admin');
    expect(adminALogin.status).toBe(200);
    expect(adminALogin.data.principal.termsAcceptanceRequired).toBe(true);
    adminAToken = adminALogin.data.token;

    // 2. Direct API bypass before accepting Terms MUST return 403 TERMS_ACCEPTANCE_REQUIRED
    const blockedDash = await apiJson('/reports/dashboards/org-admin', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(blockedDash.status).toBe(403);
    expect(blockedDash.error?.code).toBe('TERMS_ACCEPTANCE_REQUIRED');

    const blockedBilling = await apiJson('/org/billing', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(blockedBilling.status).toBe(403);
    expect(blockedBilling.error?.code).toBe('TERMS_ACCEPTANCE_REQUIRED');

    // 3. /terms/current IS accessible to unaccepted Team Admin
    const currentTerms = await apiJson<{
      required: boolean;
      acceptedCurrent: boolean;
      gpsConsentSeparate: boolean;
      activeVersion: TermsVersionRecord;
    }>('/terms/current', { token: adminAToken, orgId: orgAId });
    expect(currentTerms.status).toBe(200);
    expect(currentTerms.data.required).toBe(true);
    expect(currentTerms.data.acceptedCurrent).toBe(false);
    expect(currentTerms.data.gpsConsentSeparate).toBe(true);
    expect(currentTerms.data.activeVersion.sections.length).toBeGreaterThanOrEqual(15);

    // 4. Rejects un-checked acceptance (accepted: false)
    const rejectedAccept = await apiJson('/terms/accept', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        termsVersionId: Number(currentTerms.data.activeVersion.id),
        versionCode: currentTerms.data.activeVersion.versionCode,
        documentHash: currentTerms.data.activeVersion.documentHash,
        accepted: false,
      },
    });
    expect(rejectedAccept.status).toBe(400);

    // 5. Team Admin accepts current Terms -> stored in DB with deviceGpsPermissionGranted = false
    const accepted = await apiJson<{
      acceptance: {
        versionCode: string;
        documentHash: string;
        deviceGpsPermissionGranted: boolean;
      };
    }>('/terms/accept', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        termsVersionId: Number(currentTerms.data.activeVersion.id),
        versionCode: currentTerms.data.activeVersion.versionCode,
        documentHash: currentTerms.data.activeVersion.documentHash,
        accepted: true,
      },
    });
    expect(accepted.status).toBe(201);
    expect(accepted.data.acceptance.versionCode).toBe(
      currentTerms.data.activeVersion.versionCode,
    );
    expect(accepted.data.acceptance.deviceGpsPermissionGranted).toBe(false);

    // 6. Verify dashboard & re-login no longer prompt again
    const allowedDash = await apiJson('/reports/dashboards/org-admin', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(allowedDash.status).toBe(200);

    const relogin = await loginAs(orgAUid, 'team_admin');
    expect(relogin.status).toBe(200);
    expect(relogin.data.principal.termsAcceptanceRequired).toBe(false);

    // 7. Team Admin & Org User blocked from Super Admin Terms management endpoints
    const adminForbidden = await apiJson('/admin/terms/overview', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(adminForbidden.status).toBe(403);
  });

  it('C. Excludes Team Admin from Organization User limit count (approvedMaxUsers = 1 allows 1 org_user + 1 Team Admin)', async () => {
    const createUser1 = await apiJson<{ userId: string }>('/org/users', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        email: userA1Email,
        displayName: 'Org User One',
        password: testPassword,
        memberRole: 'org_user',
      },
    });
    expect(createUser1.status).toBe(201);
    createdUserIds.push(Number(createUser1.data.userId));

    // Second org_user MUST be blocked because approvedMaxUsers snapshot = 1
    const createUser2 = await apiJson('/org/users', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        email: userA2Email,
        displayName: 'Org User Two (Over Limit)',
        password: testPassword,
        memberRole: 'org_user',
      },
    });
    expect(createUser2.status).toBe(403);
    expect(createUser2.error?.code).toBe('SUBSCRIPTION_REQUIRED');

    // Organization User logs in — NOT blocked by Team Admin Terms gate
    const userLogin = await loginAs(userA1Email, 'user');
    expect(userLogin.status).toBe(200);
    expect(userLogin.data.principal.termsAcceptanceRequired).toBeFalsy();
    userA1Token = userLogin.data.token;

    const userPing = await apiJson('/validation/ping', {
      token: userA1Token,
      orgId: orgAId,
    });
    expect(userPing.status).toBe(200);
  });

  it('D. Keeps Team Admin and Org User fully active during 25-day grace period, then restricts ONLY Team Admin after grace ends', async () => {
    // Move Org A paid expiry 5 days into the past, grace expiry 20 days into the future
    const paidExpInGrace = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    const graceExpFuture = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    await db
      .update(organizationSubscriptions)
      .set({
        status: 'ACTIVE',
        expiresAt: paidExpInGrace,
        gracePeriodDays: 25,
        graceExpiresAt: graceExpFuture,
      })
      .where(eq(organizationSubscriptions.id, subAId));

    // Sweep must NOT expire Org A while still inside its 25-day free grace period
    await runSubscriptionLifecycleSweep(new Date());
    const [duringGraceRow] = await db
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, subAId));
    expect(duringGraceRow.status).toBe('ACTIVE');

    // Dashboard & billing expose GRACE_PERIOD with separate paid/grace expiry dates
    const graceDash = await apiJson<OrgAdminDashboardData>(
      '/reports/dashboards/org-admin',
      { token: adminAToken, orgId: orgAId },
    );
    expect(graceDash.status).toBe(200);
    expect(graceDash.data.organization.subscriptionSummary?.inGracePeriod).toBe(true);
    expect(graceDash.data.organization.subscriptionSummary?.isRestricted).toBe(false);
    expect(graceDash.data.organization.subscriptionSummary?.graceDaysRemaining).toBeGreaterThan(0);

    const graceBilling = await apiJson<OrganizationBillingOverview>('/org/billing', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(graceBilling.status).toBe(200);
    expect(graceBilling.data.currentSubscription?.displayStatus).toBe('GRACE_PERIOD');
    expect(graceBilling.data.currentSubscription?.graceExpiresAt).toBeTruthy();

    // Team Admin retains authorized admin access during grace period
    const settingsDuringGrace = await apiJson('/org/settings', {
      method: 'PATCH',
      token: adminAToken,
      orgId: orgAId,
      body: { defaultExportFormat: 'csv' },
    });
    expect(settingsDuringGrace.status).toBe(200);

    // Move grace expiry into the past -> sweep transitions Org A to EXPIRED
    await db
      .update(organizationSubscriptions)
      .set({
        expiresAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        graceExpiresAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      })
      .where(eq(organizationSubscriptions.id, subAId));

    await runSubscriptionLifecycleSweep(new Date());

    // Team Admin is now restricted (403 SUBSCRIPTION_REQUIRED) on admin mutations
    const settingsAfterGrace = await apiJson('/org/settings', {
      method: 'PATCH',
      token: adminAToken,
      orgId: orgAId,
      body: { defaultExportFormat: 'xlsx' },
    });
    expect(settingsAfterGrace.status).toBe(403);
    expect(settingsAfterGrace.error?.code).toBe('SUBSCRIPTION_REQUIRED');

    // Organization User STILL retains continuous access after grace period ends
    const userAfterGrace = await apiJson('/validation/ping', {
      token: userA1Token,
      orgId: orgAId,
    });
    expect(userAfterGrace.status).toBe(200);
  });

  it('E. Super Admin Terms monitoring tracks accepted vs pending orgs, and publishing a new version re-triggers acceptance while preserving history', async () => {
    const overviewBefore = await apiJson<TermsAdminMonitoringOverview>(
      '/admin/terms/overview',
      { token: superToken },
    );
    expect(overviewBefore.status).toBe(200);
    const orgARow = overviewBefore.data.organizations.find(
      (o) => o.organizationId === orgAId,
    );
    const orgBRow = overviewBefore.data.organizations.find(
      (o) => o.organizationId === orgBId,
    );
    expect(orgARow?.acceptanceStatus).toBe('ACCEPTED');
    expect(orgBRow?.acceptanceStatus).toBe('PENDING');

    // Create & publish a new mandatory Terms version
    const draftRes = await apiJson<TermsVersionRecord>('/admin/terms/versions', {
      method: 'POST',
      token: superToken,
      body: {
        versionCode: customTermsCode,
        title: `M2 Report Terms Test ${runId}`,
        summary: 'Automated verification update',
        isMandatory: true,
        sections: [
          {
            id: 'intro',
            order: 1,
            heading: 'Updated Test Section',
            body: 'This test Terms version verifies mandatory re-acceptance and history preservation.',
          },
        ],
      },
    });
    expect(draftRes.status).toBe(201);
    const newVersionId = Number(draftRes.data.id);
    createdTermsVersionIds.push(newVersionId);

    const publishRes = await apiJson<TermsVersionRecord>(
      `/admin/terms/versions/${newVersionId}/publish`,
      { method: 'POST', token: superToken },
    );
    expect(publishRes.status).toBe(200);
    expect(publishRes.data.status).toBe('PUBLISHED');

    // Previously accepted Team Admin A MUST be blocked until accepting the new version
    const adminARecheck = await apiJson('/org/billing', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(adminARecheck.status).toBe(403);
    expect(adminARecheck.error?.code).toBe('TERMS_ACCEPTANCE_REQUIRED');

    // Organization User A is STILL unaffected by the new Terms version
    const userStillOk = await apiJson('/analysis/ping', {
      token: userA1Token,
      orgId: orgAId,
    });
    expect(userStillOk.status).toBe(200);

    // Team Admin B logs in and accepts the new version
    const adminBLogin = await loginAs(orgBUid, 'team_admin');
    expect(adminBLogin.data.principal.termsAcceptanceRequired).toBe(true);
    adminBToken = adminBLogin.data.token;

    const acceptNewB = await apiJson('/terms/accept', {
      method: 'POST',
      token: adminBToken,
      orgId: orgBId,
      body: {
        termsVersionId: newVersionId,
        versionCode: customTermsCode,
        documentHash: publishRes.data.documentHash,
        accepted: true,
      },
    });
    expect(acceptNewB.status).toBe(201);

    // Historical acceptance from Admin A for the old version is permanently preserved
    const adminAHistory = await db
      .select()
      .from(termsAcceptances)
      .where(eq(termsAcceptances.termsVersionId, originalTermsVersionId));
    expect(adminAHistory.length).toBeGreaterThanOrEqual(1);
    for (const row of adminAHistory) {
      expect(row.deviceGpsPermissionGranted).toBe(false);
    }
  });
});
