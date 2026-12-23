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
import { M2ApiClient } from '../src/shared/api/client.ts';
import {
  OFFICIAL_SUBSCRIPTION_TIERS,
  addCalendarMonthsUtc,
  deriveSubscriptionDisplayStatus,
  isValidTierDurationCombination,
} from '../src/shared/config/subscriptionTiers.ts';
import type {
  OfficialTierCatalogEntry,
  Organization,
  OrganizationBillingOverview,
  OrganizationSubscriptionRecord,
  SubscriptionPlanRecord,
} from '../src/shared/types/tenant.ts';

describe('M2R-SUBSCRIPTION-TIERS-016: Unit Tests', () => {
  it('permits exactly the two official durations per tier and rejects cross-tier combos', () => {
    expect(OFFICIAL_SUBSCRIPTION_TIERS).toHaveLength(3);

    // Valid 6 combinations
    expect(isValidTierDurationCombination('m2_starter', 1)).toBe(true);
    expect(isValidTierDurationCombination('m2_starter', 2)).toBe(true);
    expect(isValidTierDurationCombination('m2_professional', 3)).toBe(true);
    expect(isValidTierDurationCombination('m2_professional', 6)).toBe(true);
    expect(isValidTierDurationCombination('m2_vip', 9)).toBe(true);
    expect(isValidTierDurationCombination('m2_vip', 12)).toBe(true);

    // Invalid combinations
    expect(isValidTierDurationCombination('m2_starter', 3)).toBe(false);
    expect(isValidTierDurationCombination('m2_starter', 6)).toBe(false);
    expect(isValidTierDurationCombination('m2_starter', 9)).toBe(false);
    expect(isValidTierDurationCombination('m2_starter', 12)).toBe(false);
    expect(isValidTierDurationCombination('m2_professional', 1)).toBe(false);
    expect(isValidTierDurationCombination('m2_professional', 2)).toBe(false);
    expect(isValidTierDurationCombination('m2_professional', 9)).toBe(false);
    expect(isValidTierDurationCombination('m2_professional', 12)).toBe(false);
    expect(isValidTierDurationCombination('m2_vip', 1)).toBe(false);
    expect(isValidTierDurationCombination('m2_vip', 2)).toBe(false);
    expect(isValidTierDurationCombination('m2_vip', 3)).toBe(false);
    expect(isValidTierDurationCombination('m2_vip', 6)).toBe(false);
    expect(isValidTierDurationCombination('unknown_tier', 1)).toBe(false);
  });

  it('computes exact UTC calendar-month expiries without overflow (including leap years)', () => {
    const nonLeapJan31 = new Date('2026-01-31T10:15:00.000Z');
    expect(addCalendarMonthsUtc(nonLeapJan31, 1).toISOString()).toBe(
      '2026-02-28T10:15:00.000Z',
    );
    expect(addCalendarMonthsUtc(nonLeapJan31, 2).toISOString()).toBe(
      '2026-03-31T10:15:00.000Z',
    );
    expect(addCalendarMonthsUtc(nonLeapJan31, 3).toISOString()).toBe(
      '2026-04-30T10:15:00.000Z',
    );
    expect(addCalendarMonthsUtc(nonLeapJan31, 6).toISOString()).toBe(
      '2026-07-31T10:15:00.000Z',
    );
    expect(addCalendarMonthsUtc(nonLeapJan31, 9).toISOString()).toBe(
      '2026-10-31T10:15:00.000Z',
    );
    expect(addCalendarMonthsUtc(nonLeapJan31, 12).toISOString()).toBe(
      '2027-01-31T10:15:00.000Z',
    );

    const leapJan31 = new Date('2028-01-31T08:00:00.000Z');
    expect(addCalendarMonthsUtc(leapJan31, 1).toISOString()).toBe(
      '2028-02-29T08:00:00.000Z',
    );
  });

  it('derives Active, Expiring Soon, Expired, Suspended, and Pending Renewal display statuses', () => {
    const now = new Date('2026-06-01T00:00:00.000Z');

    expect(
      deriveSubscriptionDisplayStatus({
        status: 'ACTIVE',
        expiresAt: '2026-08-01T00:00:00.000Z',
        renewalOfSubscriptionId: null,
        now,
      }),
    ).toBe('ACTIVE');

    expect(
      deriveSubscriptionDisplayStatus({
        status: 'ACTIVE',
        expiresAt: '2026-06-05T00:00:00.000Z',
        renewalOfSubscriptionId: null,
        now,
      }),
    ).toBe('EXPIRING_SOON');

    expect(
      deriveSubscriptionDisplayStatus({
        status: 'ACTIVE',
        expiresAt: '2026-05-31T23:59:59.000Z',
        renewalOfSubscriptionId: null,
        now,
      }),
    ).toBe('GRACE_PERIOD');

    expect(
      deriveSubscriptionDisplayStatus({
        status: 'ACTIVE',
        expiresAt: '2026-05-01T00:00:00.000Z',
        renewalOfSubscriptionId: null,
        now,
      }),
    ).toBe('EXPIRED');

    expect(
      deriveSubscriptionDisplayStatus({
        status: 'SUSPENDED',
        expiresAt: '2026-08-01T00:00:00.000Z',
        renewalOfSubscriptionId: null,
        now,
      }),
    ).toBe('SUSPENDED');

    expect(
      deriveSubscriptionDisplayStatus({
        status: 'PENDING_PAYMENT',
        expiresAt: null,
        renewalOfSubscriptionId: 42,
        now,
      }),
    ).toBe('PENDING_RENEWAL');
  });
});

describe('M2R-SUBSCRIPTION-TIERS-016: API Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const superEmail = `m2-t016-super-${runId}@m2test.local`;
  const orgAdminAEmail = `m2-t016-admin-a-${runId}@m2test.local`;
  const orgAdminBEmail = `m2-t016-admin-b-${runId}@m2test.local`;
  const orgUserAEmail = `m2-t016-user-a-${runId}@m2test.local`;
  const testPassword = `T016#${runId}!Test`;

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

  const validCombos: Array<{
    tierCode: 'm2_starter' | 'm2_professional' | 'm2_vip';
    durationMonths: 1 | 2 | 3 | 6 | 9 | 12;
    priceCents: number;
    currency: 'NGN' | 'USD';
    maxUsers: number;
  }> = [
    { tierCode: 'm2_starter', durationMonths: 1, priceCents: 1500000, currency: 'NGN', maxUsers: 10 },
    { tierCode: 'm2_starter', durationMonths: 2, priceCents: 2800000, currency: 'NGN', maxUsers: 15 },
    { tierCode: 'm2_professional', durationMonths: 3, priceCents: 4500, currency: 'USD', maxUsers: 30 },
    { tierCode: 'm2_professional', durationMonths: 6, priceCents: 8500, currency: 'USD', maxUsers: 50 },
    { tierCode: 'm2_vip', durationMonths: 9, priceCents: 25000000, currency: 'NGN', maxUsers: 100 },
    { tierCode: 'm2_vip', durationMonths: 12, priceCents: 19000, currency: 'USD', maxUsers: 250 },
  ];

  async function apiJson(
    path: string,
    options: {
      method?: string;
      token?: string;
      orgId?: string;
      body?: unknown;
    } = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method: options.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.orgId ? { 'x-organization-id': options.orgId } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const body = (await res.json()) as Record<string, unknown>;
    return { status: res.status, body };
  }

  beforeAll(async () => {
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

    const passwordHash = await hashPassword(testPassword);

    const makeUser = async (
      email: string,
      role: 'super_admin' | 'org_admin' | 'org_user',
      name: string,
    ) => {
      const created = await createLocalUserWithCredentials({
        email,
        displayName: name,
        platformRole: role,
        passwordHash,
      });
      createdUserIds.push(created.id);
      return created;
    };

    const superUser = await makeUser(superEmail, 'super_admin', 'T016 Super');
    const adminA = await makeUser(orgAdminAEmail, 'org_admin', 'T016 Admin A');
    const adminB = await makeUser(orgAdminBEmail, 'org_admin', 'T016 Admin B');
    const userA = await makeUser(orgUserAEmail, 'org_user', 'T016 User A');

    const anonClient = new M2ApiClient({ baseUrl });
    superToken = (
      await anonClient.post<{ token: string }>('/auth/login', {
        email: superEmail,
        password: testPassword,
      })
    ).data.token;

    adminAToken = (
      await anonClient.post<{ token: string }>('/auth/login', {
        email: orgAdminAEmail,
        password: testPassword,
      })
    ).data.token;

    adminBToken = (
      await anonClient.post<{ token: string }>('/auth/login', {
        email: orgAdminBEmail,
        password: testPassword,
      })
    ).data.token;

    userAToken = (
      await anonClient.post<{ token: string }>('/auth/login', {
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
        name: `T016 Org A ${runId}`,
        code: `T16A-${runId.slice(0, 4).toUpperCase()}`,
        contactEmail: `t16a-${runId}@m2test.local`,
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: orgAdminAEmail,
      },
    );
    orgAId = regA.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    await superClient.post(`/organizations/${orgAId}/admin`, {
      email: orgUserAEmail,
      role: 'org_user',
      makePrimaryAdmin: false,
    });

    for (const tok of [adminAToken, adminBToken]) {
      const cur = await apiJson('/terms/current', { token: tok });
      const activeVersion = (
        cur.body.data as {
          activeVersion: { id: string; versionCode: string; documentHash: string };
        }
      ).activeVersion;
      await apiJson('/terms/accept', {
        method: 'POST',
        token: tok,
        body: {
          termsVersionId: Number(activeVersion.id),
          versionCode: activeVersion.versionCode,
          documentHash: activeVersion.documentHash,
          accepted: true,
        },
      });
    }

    const regB = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `T016 Org B ${runId}`,
        code: `T16B-${runId.slice(0, 4).toUpperCase()}`,
        contactEmail: `t16b-${runId}@m2test.local`,
        organizationType: 'healthcare',
        initialStatus: 'ACTIVE',
        initialAdminEmail: orgAdminBEmail,
      },
    );
    orgBId = regB.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    expect(superUser.id).toBeGreaterThan(0);
    expect(adminA.id).toBeGreaterThan(0);
    expect(adminB.id).toBeGreaterThan(0);
    expect(userA.id).toBeGreaterThan(0);
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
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
        .delete(subscriptionAuditEvents)
        .where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds));
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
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
      await db.delete(auditEvents).where(inArray(auditEvents.actorUserId, createdUserIds));
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects all invalid tier-duration combinations on the server (400)', async () => {
    const invalidCombos = [
      { tierCode: 'm2_starter', durationMonths: 3 },
      { tierCode: 'm2_professional', durationMonths: 1 },
      { tierCode: 'm2_vip', durationMonths: 6 },
      { tierCode: 'm2_starter', durationMonths: 12 },
      { tierCode: 'invalid_tier', durationMonths: 1 },
    ];

    for (const combo of invalidCombos) {
      const cfgRes = await apiJson(
        `/admin/subscription-tiers/${combo.tierCode}/durations/${combo.durationMonths}`,
        {
          method: 'PUT',
          token: superToken,
          body: { priceCents: 10000, currency: 'NGN', isActive: true, maxUsers: 10 },
        },
      );
      expect(cfgRes.status).toBe(400);

      const assignRes = await apiJson('/admin/subscriptions/assign', {
        method: 'POST',
        token: superToken,
        body: {
          organizationId: Number(orgAId),
          tierCode: combo.tierCode,
          durationMonths: combo.durationMonths,
        },
      });
      expect(assignRes.status).toBe(400);

      const initRes = await apiJson('/org/subscriptions/initiate', {
        method: 'POST',
        token: adminAToken,
        orgId: orgAId,
        body: {
          tierCode: combo.tierCode,
          durationMonths: combo.durationMonths,
          currency: 'NGN',
        },
      });
      expect(initRes.status).toBe(400);
    }
  });

  it('enforces RBAC: non-super-admins cannot configure tiers or assign subscriptions', async () => {
    const res1 = await apiJson('/admin/subscription-tiers', { token: adminAToken });
    expect(res1.status).toBe(403);

    const res2 = await apiJson('/admin/subscription-tiers/m2_starter/durations/1', {
      method: 'PUT',
      token: adminAToken,
      body: { priceCents: 50000, currency: 'NGN', isActive: true, maxUsers: 10 },
    });
    expect(res2.status).toBe(403);

    const res3 = await apiJson('/admin/subscriptions/assign', {
      method: 'POST',
      token: userAToken,
      body: {
        organizationId: Number(orgAId),
        tierCode: 'm2_starter',
        durationMonths: 1,
      },
    });
    expect(res3.status).toBe(403);
  });

  it('rejects assigning an unconfigured duration (no invented prices)', async () => {
    const res = await apiJson('/admin/subscriptions/assign', {
      method: 'POST',
      token: superToken,
      body: {
        organizationId: Number(orgAId),
        tierCode: 'm2_starter',
        durationMonths: 1,
      },
    });
    expect(res.status).toBe(404);
  });

  it('configures and assigns all 6 valid tier-duration combinations with exact calendar-month expiry', async () => {
    for (const combo of validCombos) {
      const cfgRes = await apiJson(
        `/admin/subscription-tiers/${combo.tierCode}/durations/${combo.durationMonths}`,
        {
          method: 'PUT',
          token: superToken,
          body: {
            priceCents: combo.priceCents,
            currency: combo.currency,
            isActive: true,
            description: `Test ${combo.tierCode} ${combo.durationMonths}m`,
            maxUsers: combo.maxUsers,
            features: {
              validation: true,
              collect: true,
              analysis: true,
              exportFormats: ['csv', 'json', 'xlsx'],
              maxMonthlyRecords: 5000,
            },
          },
        },
      );
      expect(cfgRes.status).toBe(200);
      const plan = (cfgRes.body.data as SubscriptionPlanRecord);
      createdPlanIds.push(Number(plan.id));
      expect(plan.tierCode).toBe(combo.tierCode);
      expect(plan.durationMonths).toBe(combo.durationMonths);
      expect(plan.priceCents).toBe(combo.priceCents);
      expect(plan.currency).toBe(combo.currency);

      const startIso = '2026-01-31T12:00:00.000Z';
      const assignRes = await apiJson('/admin/subscriptions/assign', {
        method: 'POST',
        token: superToken,
        body: {
          organizationId: Number(orgAId),
          tierCode: combo.tierCode,
          durationMonths: combo.durationMonths,
          startsAt: startIso,
          reason: `Assign ${combo.tierCode} ${combo.durationMonths}m`,
        },
      });
      expect(assignRes.status).toBe(201);
      const sub = assignRes.body.data as OrganizationSubscriptionRecord;
      expect(sub.status).toBe('ACTIVE');
      expect(sub.tierCode).toBe(combo.tierCode);
      expect(sub.durationMonths).toBe(combo.durationMonths);
      expect(sub.expiresAt).toBe(
        addCalendarMonthsUtc(new Date(startIso), combo.durationMonths).toISOString(),
      );
    }

    // Verify organization catalog exposes strictly 3 tiers x 2 durations
    const orgTiersRes = await apiJson('/org/subscription-tiers', {
      token: adminAToken,
      orgId: orgAId,
    });
    expect(orgTiersRes.status).toBe(200);
    const catalog = (orgTiersRes.body.data as { tiers: OfficialTierCatalogEntry[] }).tiers;
    expect(catalog).toHaveLength(3);
    for (const entry of catalog) {
      expect(entry.durations).toHaveLength(2);
      expect(entry.durations.every((d) => d.configured)).toBe(true);
    }
  });

  it('tracks renewal chain, preserves payment history, and enforces tenant isolation', async () => {
    // Initiate a renewal checkout from Org A
    const initRes = await apiJson('/org/subscriptions/initiate', {
      method: 'POST',
      token: adminAToken,
      orgId: orgAId,
      body: {
        tierCode: 'm2_professional',
        durationMonths: 3,
        currency: 'USD',
      },
    });
    expect(initRes.status).toBe(201);
    const initData = initRes.body.data as {
      subscription: OrganizationSubscriptionRecord;
      payment: { id: string; amountCents: number; currency: string };
    };
    expect(initData.subscription.renewalOfSubscriptionId).not.toBeNull();
    expect(initData.subscription.displayStatus).toBe('PENDING_RENEWAL');
    expect(initData.payment.currency).toBe('USD');
    expect(initData.payment.amountCents).toBe(4500);

    // Tenant isolation: Org B cannot view Org A's billing or payment receipt
    const billingB = await apiJson('/org/billing', {
      token: adminBToken,
      orgId: orgBId,
    });
    expect(billingB.status).toBe(200);
    const overviewB = billingB.body.data as OrganizationBillingOverview;
    expect(overviewB.payments).toHaveLength(0);

    const crossReceipt = await apiJson(
      `/org/payments/${initData.payment.id}/receipt`,
      { token: adminBToken, orgId: orgBId },
    );
    expect(crossReceipt.status).toBe(404);

    // Audit records exist for assignment
    const auditRows = await db
      .select()
      .from(subscriptionAuditEvents)
      .where(eq(subscriptionAuditEvents.organizationId, Number(orgAId)));
    expect(auditRows.some((r) => r.action === 'subscription.admin_assigned')).toBe(true);
  });

  it('handles expired subscriptions cleanly without silent auto-renewal', async () => {
    const pastStart = '2025-01-01T00:00:00.000Z';
    const assignRes = await apiJson('/admin/subscriptions/assign', {
      method: 'POST',
      token: superToken,
      body: {
        organizationId: Number(orgBId),
        tierCode: 'm2_starter',
        durationMonths: 1,
        startsAt: pastStart,
      },
    });
    expect(assignRes.status).toBe(201);
    const sub = assignRes.body.data as OrganizationSubscriptionRecord;
    expect(sub.displayStatus).toBe('EXPIRED');
    expect(sub.expiresAt).toBe('2025-02-01T00:00:00.000Z');
  });
});
