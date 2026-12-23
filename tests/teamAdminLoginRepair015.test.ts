import crypto from 'node:crypto';
import http from 'node:http';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLocalUserWithCredentials,
  ensureLockedPrimarySuperAdmin,
} from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  assignOrganizationMemberRole,
  registerOrganizationWithInitialAdmin,
  resetOrganizationPrimaryAdminCredentials,
} from '../src/db/organizationRepository.ts';
import {
  auditEvents,
  authSessions,
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizations,
  passwordResetTokens,
  securityAlerts,
  userCredentials,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import {
  LOCKED_SUPER_ADMIN_EMAIL,
  hashPassword,
} from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';

describe('M2R-TEAM-ADMIN-LOGIN-REPAIR-015: Team Admin Membership & Login Enforcement', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const testPassword = `TaRepair#${runId}A1`;
  const ephemeralSaPassword = `SaRepair#${runId}Z9!`;

  const orgAEmail = `ta-repair-a-${runId}@m2test.local`;
  const orgBEmail = `ta-repair-b-${runId}@m2test.local`;
  const regularUserEmail = `ta-repair-u-${runId}@m2test.local`;
  const unassignedEmail = `ta-repair-unassigned-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  let baselineAlertId = 0;

  let server: http.Server;
  let baseUrl = '';
  let superAdminUserId = 0;
  let originalSaCred: typeof userCredentials.$inferSelect | null = null;

  let orgAId = 0;
  let orgAUid = '';
  let adminAUserId = 0;

  let orgBId = 0;
  let orgBUid = '';
  let adminBUserId = 0;

  let regularUserId = 0;
  let unassignedUserId = 0;

  beforeAll(async () => {
    const [latestAlert] = await db
      .select({ id: securityAlerts.id })
      .from(securityAlerts)
      .orderBy(desc(securityAlerts.id))
      .limit(1);
    baselineAlertId = latestAlert?.id ?? 0;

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
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const lockedSuper = await ensureLockedPrimarySuperAdmin();
    superAdminUserId = lockedSuper.id;

    // Snapshot any existing owner credential row so live DB credentials are preserved
    const [existingSaCred] = await db
      .select()
      .from(userCredentials)
      .where(eq(userCredentials.userId, superAdminUserId))
      .limit(1);
    originalSaCred = existingSaCred ?? null;

    const ephemeralSaHash = await hashPassword(ephemeralSaPassword);
    if (existingSaCred) {
      await db
        .update(userCredentials)
        .set({
          passwordHash: ephemeralSaHash,
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
          optionalPasswordChange: false,
        })
        .where(eq(userCredentials.userId, superAdminUserId));
    } else {
      await db.insert(userCredentials).values({
        userId: superAdminUserId,
        passwordHash: ephemeralSaHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
        lockedUntil: null,
        mustChangePassword: false,
        optionalPasswordChange: false,
        passwordChangedAt: new Date(),
      });
    }

    const orgARes = await registerOrganizationWithInitialAdmin({
      name: `TA Repair Alpha ${runId}`,
      code: `TARA-${runId.toUpperCase()}`,
      orgPrefix: `TA${runId.slice(0, 4).toUpperCase()}`,
      slug: `ta-repair-alpha-${runId}`,
      contactEmail: orgAEmail,
      organizationType: 'enterprise',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminEmail: orgAEmail,
      initialAdminName: 'Repair Alpha Admin',
      initialAdminPassword: testPassword,
      actorUserId: superAdminUserId,
    });
    orgAId = Number(orgARes.organization.id);
    orgAUid = orgARes.organization.orgUid ?? '';
    adminAUserId = Number(orgARes.primaryAdmin.userId);
    createdOrgIds.push(orgAId);
    createdUserIds.push(adminAUserId);

    const orgBRes = await registerOrganizationWithInitialAdmin({
      name: `TA Repair Beta ${runId}`,
      code: `TARB-${runId.toUpperCase()}`,
      orgPrefix: `TB${runId.slice(0, 4).toUpperCase()}`,
      slug: `ta-repair-beta-${runId}`,
      contactEmail: orgBEmail,
      organizationType: 'enterprise',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminEmail: orgBEmail,
      initialAdminName: 'Repair Beta Admin',
      initialAdminPassword: testPassword,
      actorUserId: superAdminUserId,
    });
    orgBId = Number(orgBRes.organization.id);
    orgBUid = orgBRes.organization.orgUid ?? '';
    adminBUserId = Number(orgBRes.primaryAdmin.userId);
    createdOrgIds.push(orgBId);
    createdUserIds.push(adminBUserId);

    const pwdHash = await hashPassword(testPassword);
    const regUser = await createLocalUserWithCredentials({
      loginId: `tar_u_${runId}`,
      email: regularUserEmail,
      displayName: 'Regular Staff User',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    regularUserId = regUser.id;
    createdUserIds.push(regularUserId);

    await db.insert(organizationMemberships).values({
      organizationId: orgAId,
      userId: regularUserId,
      role: 'org_user',
      status: 'active',
    });

    const unassigned = await createLocalUserWithCredentials({
      loginId: `tar_none_${runId}`,
      email: unassignedEmail,
      displayName: 'Unassigned User',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    unassignedUserId = unassigned.id;
    createdUserIds.push(unassignedUserId);

    // Team Admins now log in immediately using Organization UID + password only (no email first-login step)
    const anon = new M2ApiClient({ baseUrl });
    await expect(
      anon.post('/auth/login', {
        identifier: orgAEmail,
        password: testPassword,
        accessScope: 'team_admin',
        loginStage: 'first_login',
      }),
    ).rejects.toMatchObject({ status: 403 });
  }, 30_000);

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db
        .delete(securityAlerts)
        .where(inArray(securityAlerts.targetUserId, createdUserIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds));
      await db
        .delete(passwordResetTokens)
        .where(inArray(passwordResetTokens.userId, createdUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds));
    }
    if (createdOrgIds.length > 0) {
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
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (superAdminUserId > 0) {
      if (originalSaCred) {
        await db
          .update(userCredentials)
          .set({
            passwordHash: originalSaCred.passwordHash,
            algorithm: originalSaCred.algorithm,
            failedAttempts: originalSaCred.failedAttempts,
            lockedUntil: originalSaCred.lockedUntil,
            lastFailedAt: originalSaCred.lastFailedAt,
            mustChangePassword: originalSaCred.mustChangePassword,
            optionalPasswordChange: originalSaCred.optionalPasswordChange,
            tempPasswordExpiresAt: originalSaCred.tempPasswordExpiresAt,
            passwordChangedAt: originalSaCred.passwordChangedAt,
          })
          .where(eq(userCredentials.userId, superAdminUserId));
      } else {
        await db
          .delete(userCredentials)
          .where(eq(userCredentials.userId, superAdminUserId));
      }
      await db
        .delete(authSessions)
        .where(eq(authSessions.userId, superAdminUserId));
    }
    await db
      .delete(securityAlerts)
      .where(
        and(
          gt(securityAlerts.id, baselineAlertId),
          eq(securityAlerts.category, 'auth'),
          sql`${securityAlerts.metadata}->>'ipSummary' = 'loopback'`,
        ),
      );
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('verifies active Team Admin login, dashboard permissions, tenant isolation, and auth guards', async () => {
    const anon = new M2ApiClient({ baseUrl });

    // 1 & 7) Active Team Admin logs in with permanent Org UID and gets Team Admin permissions
    const loginA = await anon.post<{
      token: string;
      permanentOrgUid: string;
      principal: { platformRole: string; userId: string };
      permissions: string[];
      memberships: { organizationId: string; role: string; status: string }[];
    }>('/auth/login', {
      identifier: orgAUid,
      password: testPassword,
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    expect(loginA.data.principal.platformRole).toBe('org_admin');
    expect(loginA.data.permanentOrgUid).toBe(orgAUid);
    expect(loginA.data.permissions).toContain('org:manage');
    expect(loginA.data.permissions).not.toContain('platform:manage');
    expect(loginA.data.memberships[0]).toMatchObject({
      organizationId: String(orgAId),
      role: 'org_admin',
      status: 'active',
    });

    // Org A dashboard opens cleanly (after accepting active Terms version)
    const orgAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => loginA.data.token,
      getOrganizationId: () => String(orgAId),
    });
    const curTerms = await orgAClient.get<{
      activeVersion: { id: string; versionCode: string; documentHash: string };
    }>('/terms/current');
    if (curTerms.data.activeVersion) {
      await orgAClient.post('/terms/accept', {
        termsVersionId: Number(curTerms.data.activeVersion.id),
        versionCode: curTerms.data.activeVersion.versionCode,
        documentHash: curTerms.data.activeVersion.documentHash,
        accepted: true,
      });
    }
    const dash = await orgAClient.get('/org/dashboard');
    expect(dash.ok).toBe(true);

    // 5) Cross-tenant isolation: Org A Team Admin cannot access Org B
    const crossClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => loginA.data.token,
      getOrganizationId: () => String(orgBId),
    });
    await expect(crossClient.get('/org/dashboard')).rejects.toMatchObject({
      status: 403,
    });

    // 4) Wrong Organization UID is rejected
    await expect(
      anon.post('/auth/login', {
        identifier: `INVALID-${runId.toUpperCase()}-M2`,
        password: testPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({ status: 401 });

    // 6) Regular User cannot obtain Team Admin privileges
    await expect(
      anon.post('/auth/login', {
        identifier: regularUserEmail,
        password: testPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 8) Regular User can sign in via User scope and Super Admin remains functional
    const userLogin = await anon.post<{
      token: string;
      principal: { platformRole: string };
    }>('/auth/login', {
      identifier: regularUserEmail,
      password: testPassword,
      accessScope: 'user',
      loginStage: 'regular',
    });
    expect(userLogin.data.principal.platformRole).toBe('org_user');

    const saLogin = await anon.post<{
      token: string;
      principal: { platformRole: string; email: string };
    }>('/auth/login', {
      identifier: LOCKED_SUPER_ADMIN_EMAIL,
      password: ephemeralSaPassword,
      accessScope: 'super_admin',
      loginStage: 'regular',
    });
    expect(saLogin.data.principal.platformRole).toBe('super_admin');
    expect(saLogin.data.principal.email).toBe(LOCKED_SUPER_ADMIN_EMAIL);

    // 2) Inactive (suspended) Team Admin is rejected + audited
    await db
      .update(organizationMemberships)
      .set({ status: 'suspended' })
      .where(
        and(
          eq(organizationMemberships.organizationId, orgBId),
          eq(organizationMemberships.userId, adminBUserId),
        ),
      );
    await expect(
      anon.post('/auth/login', {
        identifier: orgBUid,
        password: testPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: 'Your account is not an active member of that organization.',
    });

    const [deniedAudit] = await db
      .select({ action: auditEvents.action, metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, orgBId),
          eq(auditEvents.actorUserId, adminBUserId),
          eq(auditEvents.action, 'authorization.denied'),
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(1);
    expect(deniedAudit?.metadata).toMatchObject({
      reason: 'not_active_org_member',
    });

    // 3) Missing membership blocks credential reset (no misleading active status) and blocks login
    await db
      .delete(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, orgBId),
          eq(organizationMemberships.userId, adminBUserId),
        ),
      );
    await expect(
      resetOrganizationPrimaryAdminCredentials({
        organizationId: orgBId,
        mode: 'default',
        actorUserId: superAdminUserId,
      }),
    ).rejects.toMatchObject({ reason: 'MEMBERSHIP_MISSING' });

    await expect(
      anon.post('/auth/login', {
        identifier: orgBUid,
        password: testPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: 'Your account is not an active member of that organization.',
    });

    // Unassigned user cannot sign in as Team Admin either
    await expect(
      anon.post('/auth/login', {
        identifier: unassignedEmail,
        password: testPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Authorized repair via assignOrganizationMemberRole restores Org B Team Admin login cleanly
    await assignOrganizationMemberRole({
      organizationId: orgBId,
      targetUserId: adminBUserId,
      role: 'org_admin',
      makePrimaryAdmin: true,
      assignedByUserId: superAdminUserId,
    });
    const repairedLoginB = await anon.post<{
      token: string;
      principal: { platformRole: string };
    }>('/auth/login', {
      identifier: orgBUid,
      password: testPassword,
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    expect(repairedLoginB.data.principal.platformRole).toBe('org_admin');

    // 9) Password reset revokes prior session and allows login with reset password
    const resetRes = await resetOrganizationPrimaryAdminCredentials({
      organizationId: orgBId,
      mode: 'custom',
      newPassword: `ResetPass#${runId}Z9`,
      actorUserId: superAdminUserId,
    });
    expect(resetRes.primaryAdmin.status).toBe('active');
    expect(resetRes.revokedSessions).toBeGreaterThanOrEqual(1);

    const oldSessionClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => repairedLoginB.data.token,
    });
    await expect(oldSessionClient.get('/auth/session')).rejects.toMatchObject({
      status: 401,
    });

    const afterReset = await anon.post<{
      token: string;
      principal: { platformRole: string };
    }>('/auth/login', {
      identifier: orgBUid,
      password: `ResetPass#${runId}Z9`,
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    expect(afterReset.data.principal.platformRole).toBe('org_admin');
  }, 30_000);
});
