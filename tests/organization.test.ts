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
  organizations,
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
import type {
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../src/shared/types/common.ts';
import type {
  Organization,
  OrganizationDashboardData,
  OrganizationMemberRecord,
  OrganizationProfileDetails,
} from '../src/shared/types/tenant.ts';

describe('Module 002: Organization & Tenant Management Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const superAdminEmail = `m2-super-${runId}@m2test.local`;
  const orgAdminAEmail = `m2-admin-a-${runId}@m2test.local`;
  const orgAdminBEmail = `m2-admin-b-${runId}@m2test.local`;
  const orgUserAEmail = `m2-user-a-${runId}@m2test.local`;
  const testPassword = 'M2Report#Org2026';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];

  let superAdminId = 0;
  let orgAdminAId = 0;
  let orgAdminBId = 0;
  let orgUserAId = 0;

  let orgAId = '';
  let orgBId = '';

  let server: http.Server;
  let baseUrl = '';

  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let userAToken = '';

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 50,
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
      displayName: 'Platform Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    superAdminId = superUser.id;
    createdUserIds.push(superUser.id);

    // Start adminA as org_user to verify automatic promotion to org_admin on initial org registration
    const adminAUser = await createLocalUserWithCredentials({
      email: orgAdminAEmail,
      displayName: 'Org A Admin',
      platformRole: 'org_user',
      passwordHash,
    });
    orgAdminAId = adminAUser.id;
    createdUserIds.push(adminAUser.id);

    const adminBUser = await createLocalUserWithCredentials({
      email: orgAdminBEmail,
      displayName: 'Org B Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    orgAdminBId = adminBUser.id;
    createdUserIds.push(adminBUser.id);

    const userA = await createLocalUserWithCredentials({
      email: orgUserAEmail,
      displayName: 'Org A User',
      platformRole: 'org_user',
      passwordHash,
    });
    orgUserAId = userA.id;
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
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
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

    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('1-3. Super Admin registers organizations with unique codes, assigns initial Org Admin, and blocks duplicate registration or non-Super Admin creation', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
    });
    const userAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userAToken,
    });

    // Non-Super Admins cannot register new organizations
    await expect(
      adminBClient.post('/organizations', {
        name: 'Unauthorized Org',
        code: `UNAUTH-${runId.toUpperCase()}`,
        contactEmail: 'unauth@m2test.local',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      userAClient.post('/organizations', {
        name: 'User Org Attempt',
        code: `USERORG-${runId.toUpperCase()}`,
        contactEmail: 'userorg@m2test.local',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Super Admin registers Org A with initial Org Admin A
    const codeA = `ALPHA-${runId.toUpperCase()}`;
    const regA = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string; email: string; role: string };
      verifiedTenantAccess: {
        organizationId: string;
        userId: string;
        membershipRole: string;
        verified: boolean;
      };
    }>('/organizations', {
      name: `Alpha Research ${runId}`,
      code: codeA,
      slug: `alpha-research-${runId}`,
      contactEmail: 'ops@alpha.m2test.local',
      contactPhone: '+44 20 7946 0001',
      address: '10 Fleet Street, London',
      country: 'United Kingdom',
      organizationType: 'research',
      initialStatus: 'ACTIVE',
      initialAdminEmail: orgAdminAEmail,
    });

    orgAId = regA.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    expect(regA.data.organization.code).toBe(codeA);
    expect(regA.data.organization.status).toBe('ACTIVE');
    expect(regA.data.primaryAdmin.email).toBe(orgAdminAEmail);
    expect(regA.data.verifiedTenantAccess.verified).toBe(true);
    expect(regA.data.verifiedTenantAccess.membershipRole).toBe('org_admin');

    // Duplicate code must be rejected with 409 CONFLICT
    await expect(
      superClient.post('/organizations', {
        name: 'Duplicate Code Org',
        code: codeA,
        slug: `unique-slug-${runId}`,
        contactEmail: 'dup@m2test.local',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Duplicate slug must be rejected with 409 CONFLICT
    await expect(
      superClient.post('/organizations', {
        name: 'Duplicate Slug Org',
        code: `UNIQ-${runId.toUpperCase()}`,
        slug: `alpha-research-${runId}`,
        contactEmail: 'dupslug@m2test.local',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Super Admin registers Org B in PENDING state with Org Admin B
    const regB = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Beta Healthcare ${runId}`,
        code: `BETA-${runId.toUpperCase()}`,
        slug: `beta-healthcare-${runId}`,
        contactEmail: 'ops@beta.m2test.local',
        country: 'Germany',
        organizationType: 'healthcare',
        initialStatus: 'PENDING',
        initialAdminEmail: orgAdminBEmail,
      },
    );
    orgBId = regB.data.organization.id;
    createdOrgIds.push(Number(orgBId));
    expect(regB.data.organization.status).toBe('PENDING');

    // Prevent accidental assignment of a Super Admin as an ordinary Organization User
    await expect(
      superClient.post(`/organizations/${orgAId}/admin`, {
        userId: superAdminId,
        role: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Assign Org User A to Org A
    const assignUser = await superClient.post<{
      member: { userId: string; role: string };
    }>(`/organizations/${orgAId}/admin`, {
      userId: orgUserAId,
      role: 'org_user',
      makePrimaryAdmin: false,
    });
    expect(assignUser.data.member.role).toBe('org_user');
  });

  it('4-7. Enforces Organization Admin own-org management, blocks cross-tenant access and direct API IDOR', async () => {
    const adminAOnA = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const adminAOnB = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgBId,
    });
    const userAOnA = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userAToken,
      getOrganizationId: () => orgAId,
    });
    const userAOnB = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userAToken,
      getOrganizationId: () => orgBId,
    });

    // Org Admin A views own dashboard and updates permitted profile + settings
    const dashA = await adminAOnA.get<OrganizationDashboardData>('/org/dashboard');
    expect(dashA.data.organization.id).toBe(orgAId);
    expect(dashA.data.userCount).toBe(2);
    expect(dashA.data.subscriptionPlaceholder.billingConnected).toBe(false);

    const updatedA = await adminAOnA.patch<Organization>('/org/profile', {
      contactPhone: '+44 20 7946 0999',
      address: '25 Bishopsgate, London',
    });
    expect(updatedA.data.contactPhone).toBe('+44 20 7946 0999');

    const updatedSettings = await adminAOnA.patch<{
      timezone: string;
      defaultExportFormat: string;
    }>('/org/settings', {
      timezone: 'Europe/London',
      defaultExportFormat: 'xlsx',
    });
    expect(updatedSettings.data.timezone).toBe('Europe/London');

    // Org Admin A CANNOT overwrite platform-controlled fields (status, code, subscription)
    await expect(
      adminAOnA.patch('/org/profile', {
        status: 'SUSPENDED',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Org Admin A can list Org A users (scoped strictly to Org A, zero passwords exposed)
    const membersA = await adminAOnA.get<PaginatedResult<OrganizationMemberRecord>>(
      '/org/users?page=1&limit=20',
    );
    expect(membersA.data.total).toBe(2);
    expect(JSON.stringify(membersA.data)).not.toContain('passwordHash');

    // Cross-tenant isolation: Org Admin A CANNOT access Org B via header or direct IDOR URL
    await expect(adminAOnB.get('/org/dashboard')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      adminAOnA.get(`/organizations/${orgBId}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminAOnA.get(`/organizations/${orgBId}/users`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminAOnA.patch(`/organizations/${orgBId}`, { name: 'Hijacked Org B' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Organization User A CANNOT access Org B or Org A admin settings/audit
    await expect(userAOnB.get('/org/dashboard')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      userAOnA.get(`/organizations/${orgBId}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      userAOnA.patch('/org/profile', { name: 'Member Hack' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(userAOnA.get('/org/users')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Org B audit log recorded the denied cross-tenant attempt
    const superOnB = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const auditB = await superOnB.get<
      PaginatedResult<OrganizationAuditEventRecord>
    >(`/organizations/${orgBId}/audit-events?page=1&limit=10`);
    expect(
      auditB.data.items.some(
        (ev) => ev.action === 'authorization.denied' && ev.result === 'denied',
      ),
    ).toBe(true);
  });

  it('8-9. Enforces safe status transitions, Super Admin search/filtering, and DB unique constraints', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const adminAOnA = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });

    // Search and status filter work for Super Admin
    const searchRes = await superClient.get<PaginatedResult<Organization>>(
      `/organizations?q=${encodeURIComponent(`Alpha Research ${runId}`)}&status=ACTIVE`,
    );
    expect(searchRes.data.items.some((o) => o.id === orgAId)).toBe(true);

    // Transition Org A to SUSPENDED -> non-Super Admin access is blocked
    const suspended = await superClient.patch<{
      previousStatus: string;
      organization: Organization;
    }>(`/organizations/${orgAId}/status`, {
      status: 'SUSPENDED',
      reason: 'Compliance hold test',
    });
    expect(suspended.data.previousStatus).toBe('ACTIVE');
    expect(suspended.data.organization.status).toBe('SUSPENDED');

    // Module 012 security hardening revokes active sessions upon org suspension
    await expect(adminAOnA.get('/org/dashboard')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });

    // Reactivate Org A -> re-authenticating restores access
    const reactivated = await superClient.patch<{
      organization: Organization;
    }>(`/organizations/${orgAId}/status`, { status: 'ACTIVE' });
    expect(reactivated.data.organization.status).toBe('ACTIVE');

    const restoredToken = (
      await new M2ApiClient({ baseUrl }).post<{ token: string }>(
        '/auth/login',
        {
          email: orgAdminAEmail,
          password: testPassword,
        },
      )
    ).data.token;
    const restoredClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => restoredToken,
      getOrganizationId: () => orgAId,
    });
    const restoredDash = await restoredClient.get<OrganizationProfileDetails>(
      `/organizations/${orgAId}`,
    );
    expect(restoredDash.data.organization.status).toBe('ACTIVE');

    // Transition Org B to CLOSED -> terminal state cannot reopen
    await superClient.patch(`/organizations/${orgBId}/status`, {
      status: 'CLOSED',
    });
    await expect(
      superClient.patch(`/organizations/${orgBId}/status`, {
        status: 'ACTIVE',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Direct PostgreSQL unique constraint check prevents duplicate code at DB layer
    await expect(
      db.insert(organizations).values({
        code: `ALPHA-${runId.toUpperCase()}`,
        slug: `db-unique-check-${runId}`,
        name: 'DB Constraint Check',
        status: 'PENDING',
      }),
    ).rejects.toThrow();

    // Verify organization_audit_events contains lifecycle history
    const orgAAudit = await superClient.get<
      PaginatedResult<OrganizationAuditEventRecord>
    >(`/organizations/${orgAId}/audit-events?page=1&limit=20`);
    const actions = orgAAudit.data.items.map((e) => e.action);
    expect(actions).toContain('organization.created');
    expect(actions).toContain('organization.status_changed');
    expect(actions).toContain('organization.updated');
    expect(actions).toContain('organization.settings_updated');

    // Confirm primary admin user was cleanly promoted from org_user to org_admin
    const [promotedRow] = await db
      .select({ platformRole: users.platformRole })
      .from(users)
      .where(eq(users.id, orgAdminAId))
      .limit(1);
    expect(promotedRow?.platformRole).toBe('org_admin');
    expect(orgAdminBId).toBeGreaterThan(0);
  });
});
