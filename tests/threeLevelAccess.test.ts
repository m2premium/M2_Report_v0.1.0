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
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  passwordResetTokens,
  paymentTransactions,
  paymentVerificationRecords,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userInvitations,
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
import { signModuleUpdateManifest } from '../src/server/services/updateEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { ModuleDefinition } from '../src/shared/registry/moduleRegistry.ts';
import type {
  ModuleUpdateStatusRecord,
  Organization,
  OrganizationMemberRecord,
} from '../src/shared/types/tenant.ts';

describe('M2 Report Three-Level Access, Hierarchy & Update Compatibility Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_3lvl_secret_${runId}`;
  const basePassword = 'M2Report#Strong2026';

  const superLoginId = `super_${runId}`;
  const superEmail = `3lvl-super-${runId}@m2test.local`;
  const teamAdminALoginId = `ta_alpha_${runId}`;
  const teamAdminAEmail = `3lvl-ta-a-${runId}@m2test.local`;
  const teamAdminBLoginId = `ta_beta_${runId}`;
  const teamAdminBEmail = `3lvl-ta-b-${runId}@m2test.local`;
  const userALoginId = `user_alpha_${runId}`;
  const secondTeamAdminLoginId = `ta_second_${runId}`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superId = 0;
  let teamAdminBId = 0;
  let provisionedTeamAdminAId = 0;
  let userAId = 0;

  let superToken = '';
  let orgAId = '';
  let orgBId = '';
  let limitedPlanId = '';

  let server: http.Server;
  let baseUrl = '';

  async function loginWithScope(
    identifier: string,
    pwd: string,
    accessScope?: 'super_admin' | 'team_admin' | 'user',
  ) {
    const anon = new M2ApiClient({ baseUrl });
    return anon.post<{
      token: string;
      principal: { userId: string; loginId?: string | null; platformRole: string };
    }>('/auth/login', {
      identifier,
      password: pwd,
      accessScope,
    });
  }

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
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
        webhookSecret,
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

    const pwdHash = await hashPassword(basePassword);

    const sUser = await createLocalUserWithCredentials({
      loginId: superLoginId,
      email: superEmail,
      displayName: '3Lvl Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superId = sUser.id;
    createdUserIds.push(sUser.id);

    const bUser = await createLocalUserWithCredentials({
      loginId: teamAdminBLoginId,
      email: teamAdminBEmail,
      displayName: 'Org B Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    teamAdminBId = bUser.id;
    createdUserIds.push(bUser.id);

    const superLogin = await loginWithScope(
      superLoginId,
      basePassword,
      'super_admin',
    );
    superToken = superLogin.data.token;

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Create Org A (initially with Super Admin, then Super Admin provisions Team Admin A)
    const orgARes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `3Lvl Alpha ${runId}`,
        code: `3LA-${runId.toUpperCase()}`,
        slug: `3la-${runId}`,
        contactEmail: 'ops@3la.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: superId,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    // Create Org B owned by Team Admin B
    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `3Lvl Beta ${runId}`,
        code: `3LB-${runId.toUpperCase()}`,
        slug: `3lb-${runId}`,
        contactEmail: 'ops@3lb.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: teamAdminBId,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    // Plan with validation=true, collect=true, analysis=false to verify subscription boundary checks
    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `3LVL-LIM-${runId.toUpperCase()}`,
      name: `Validation+Collect Plan ${runId}`,
      priceCents: 4900,
      currency: 'GBP',
      durationType: 'monthly',
      maxUsers: 5,
      features: {
        validation: true,
        collect: true,
        analysis: false,
        exportFormats: ['csv', 'xlsx'],
        maxMonthlyRecords: 2000,
      },
      isActive: true,
    });
    limitedPlanId = planRes.data.id;
    createdPlanIds.push(Number(limitedPlanId));

    // Activate subscription for Org A
    const superOrgAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
      getOrganizationId: () => orgAId,
    });
    const initRes = await superOrgAClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(limitedPlanId),
      idempotencyKey: `3lvl-init-${runId}`,
    });
    await superOrgAClient.post(
      `/org/payments/${initRes.data.payment.id}/verify`,
      { simulateOutcome: 'succeeded' },
    );
    await superClient.post(
      `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
      { reason: 'Approved for 3-level test' },
    );
  }, 20_000);

  afterAll(async () => {
    const dynUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(
        inArray(users.loginId, [
          teamAdminALoginId,
          userALoginId,
          secondTeamAdminLoginId,
        ]),
      );
    const allUserIds = Array.from(
      new Set([...createdUserIds, ...dynUsers.map((u) => u.id)]),
    );

    if (createdOrgIds.length > 0) {
      await db
        .delete(userInvitations)
        .where(inArray(userInvitations.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberPermissions)
        .where(inArray(organizationMemberPermissions.organizationId, createdOrgIds));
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

    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds));
    }

    if (allUserIds.length > 0) {
      await db
        .delete(moduleUpdateHistory)
        .where(inArray(moduleUpdateHistory.actorUserId, allUserIds));
      await db
        .update(moduleRegistryStates)
        .set({
          installedVersion: '0.4.0',
          previousVersion: null,
          schemaVersion: 4,
          previousSchemaVersion: null,
          status: 'installed',
          updatedByUserId: null,
        })
        .where(eq(moduleRegistryStates.moduleId, 'm2-users'));
      await db
        .delete(passwordResetTokens)
        .where(inArray(passwordResetTokens.userId, allUserIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, allUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, allUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, allUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, allUserIds));
      await db.delete(users).where(inArray(users.id, allUserIds));
    }

    await new Promise<void>((resolve) => {
      server?.close(() => resolve());
    });
  }, 20_000);

  it('1. Super Admin provisions Team Admin, resets credentials, suspends/reactivates, and enforces Super Admin portal boundaries', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Super Admin cannot sign in via organization Team Admin or User portal
    await expect(
      loginWithScope(superLoginId, basePassword, 'team_admin'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      loginWithScope(superLoginId, basePassword, 'user'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Super Admin provisions Team Admin A with Login ID
    const createdTA = await superClient.post<{
      member: OrganizationMemberRecord;
    }>('/admin/team-admins', {
      organizationId: Number(orgAId),
      loginId: teamAdminALoginId,
      email: teamAdminAEmail,
      displayName: 'Alpha Team Lead',
      password: basePassword,
      makePrimaryAdmin: true,
    });
    expect(createdTA.data.member.userId).toBeTruthy();
    expect(createdTA.data.member.loginId).toBe(teamAdminALoginId);
    expect(createdTA.data.member.memberRole).toBe('org_admin');
    provisionedTeamAdminAId = Number(createdTA.data.member.userId);
    createdUserIds.push(provisionedTeamAdminAId);

    // Team Admin A cannot sign in on Super Admin or User portals
    await expect(
      loginWithScope(teamAdminALoginId, basePassword, 'super_admin'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      loginWithScope(teamAdminALoginId, basePassword, 'user'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Team Admin A signs in with Login ID on Team Admin portal
    const taLogin1 = await loginWithScope(
      teamAdminALoginId,
      basePassword,
      'team_admin',
    );
    expect(taLogin1.data.principal.loginId).toBe(teamAdminALoginId);

    // Team Admin A cannot access Super Admin provisioning or update endpoints
    const taClient1 = new M2ApiClient({
      baseUrl,
      getAccessToken: () => taLogin1.data.token,
      getOrganizationId: () => orgAId,
    });
    await expect(
      taClient1.post('/admin/team-admins', {
        organizationId: Number(orgAId),
        loginId: secondTeamAdminLoginId,
        password: basePassword,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      taClient1.post(`/admin/users/${teamAdminBId}/reset-password`, {
        newPassword: 'AnotherStrong#Pass2026',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Super Admin resets Team Admin A password directly -> previous session token invalidated
    const updatedTaPassword = 'TeamAdmin#Reset2026';
    await superClient.post(
      `/admin/users/${provisionedTeamAdminAId}/reset-password`,
      { newPassword: updatedTaPassword },
    );
    await expect(taClient1.get('/auth/session')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });

    // Old password rejected, new password works
    await expect(
      loginWithScope(teamAdminALoginId, basePassword, 'team_admin'),
    ).rejects.toMatchObject({ status: 401 });

    // Super Admin suspends Team Admin A -> login blocked; reactivates -> login works
    await superClient.patch(`/admin/users/${provisionedTeamAdminAId}/status`, {
      accountStatus: 'suspended',
      reason: 'Verification hold',
    });
    await expect(
      loginWithScope(teamAdminALoginId, updatedTaPassword, 'team_admin'),
    ).rejects.toMatchObject({ status: 403 });

    await superClient.patch(`/admin/users/${provisionedTeamAdminAId}/status`, {
      accountStatus: 'active',
    });
    const taLogin2 = await loginWithScope(
      teamAdminALoginId,
      updatedTaPassword,
      'team_admin',
    );
    expect(taLogin2.data.token).toBeTruthy();
  }, 20_000);

  it('2. Team Admin creates User with Login ID, enforces role/subscription/cross-tenant limits, resets password, and User access boundaries hold', async () => {
    const taLogin = await loginWithScope(
      teamAdminALoginId,
      'TeamAdmin#Reset2026',
      'team_admin',
    );
    const taClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => taLogin.data.token,
      getOrganizationId: () => orgAId,
    });

    // Team Admin CANNOT create another Team Admin or Super Admin
    await expect(
      taClient.post('/org/users', {
        loginId: secondTeamAdminLoginId,
        password: basePassword,
        memberRole: 'org_admin',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      taClient.post('/org/users', {
        loginId: secondTeamAdminLoginId,
        password: basePassword,
        memberRole: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      taClient.post('/org/invites', {
        email: `ta-invite-${runId}@m2test.local`,
        invitedRole: 'org_admin',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Team Admin creates User with Login ID (no explicit email required) and validation permissions
    const createdUser = await taClient.post<OrganizationMemberRecord>(
      '/org/users',
      {
        loginId: userALoginId,
        displayName: 'Alpha Field User',
        password: basePassword,
        memberRole: 'org_user',
        initialPermissions: ['validation:view', 'validation:create'],
      },
    );
    expect(createdUser.data.userId).toBeTruthy();
    expect(createdUser.data.loginId).toBe(userALoginId);
    expect(createdUser.data.memberRole).toBe('org_user');
    userAId = Number(createdUser.data.userId);
    createdUserIds.push(userAId);

    // Team Admin CANNOT assign analysis permission because Org A's plan has analysis=false
    await expect(
      taClient.put(`/org/users/${userAId}/permissions`, {
        permissions: ['validation:view', 'analysis:view'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Team Admin CANNOT grant admin-only ceiling permission (user_management:view)
    await expect(
      taClient.put(`/org/users/${userAId}/permissions`, {
        permissions: ['validation:view', 'user_management:view'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Cross-tenant rejection: Team Admin B (Org B) cannot view, edit, reset password, or set permissions in Org A
    const tbLogin = await loginWithScope(
      teamAdminBLoginId,
      basePassword,
      'team_admin',
    );
    const tbTryingOrgAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => tbLogin.data.token,
      getOrganizationId: () => orgAId,
    });
    await expect(tbTryingOrgAClient.get('/org/users')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      tbTryingOrgAClient.post(`/org/users/${userAId}/password-reset`, {
        newPassword: 'CrossTenant#Hack2026',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      tbTryingOrgAClient.put(`/org/users/${userAId}/permissions`, {
        permissions: ['validation:view'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // User cannot sign in via Super Admin or Team Admin portals
    await expect(
      loginWithScope(userALoginId, basePassword, 'super_admin'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      loginWithScope(userALoginId, basePassword, 'team_admin'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Invalid password rejected
    await expect(
      loginWithScope(userALoginId, 'WrongPass999!', 'user'),
    ).rejects.toMatchObject({ status: 401 });

    // User signs in via User portal
    const userLogin = await loginWithScope(userALoginId, basePassword, 'user');
    const userClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userLogin.data.token,
      getOrganizationId: () => orgAId,
    });

    // User cannot create accounts or assign permissions
    await expect(
      userClient.post('/org/users', {
        loginId: `unauth_${runId}`,
        password: basePassword,
        memberRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      userClient.put(`/org/users/${userAId}/permissions`, {
        permissions: ['validation:view', 'collect:view'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // /modules dynamically reflects User's assigned module permissions (validation=true, collect=false, analysis=false)
    const userMods = await userClient.get<{
      modules: (ModuleDefinition & { authorized?: boolean })[];
    }>('/modules');
    const valMod = userMods.data.modules.find((m) => m.id === 'm2-validation');
    const colMod = userMods.data.modules.find((m) => m.id === 'm2-collect');
    const anaMod = userMods.data.modules.find((m) => m.id === 'm2-analysis');
    expect(valMod?.authorized).toBe(true);
    expect(colMod?.authorized).toBe(false);
    expect(anaMod?.authorized).toBe(false);

    // Team Admin resets User password directly -> active User session invalidated
    const newUserPass = 'UserPass#Reset2026';
    await taClient.post(`/org/users/${userAId}/password-reset`, {
      newPassword: newUserPass,
    });
    await expect(userClient.get('/auth/session')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });

    // User logs in with new password, then gets deactivated -> blocked; reactivated -> allowed
    await taClient.patch(`/org/users/${userAId}`, {
      membershipStatus: 'deactivated',
    });
    await expect(
      loginWithScope(userALoginId, newUserPass, 'user'),
    ).rejects.toMatchObject({ status: 403 });

    await taClient.patch(`/org/users/${userAId}`, {
      membershipStatus: 'active',
    });
    const userReLogin = await loginWithScope(userALoginId, newUserPass, 'user');
    expect(userReLogin.data.token).toBeTruthy();
  }, 20_000);

  it('3. Central Update Engine remains compatible with three-level access upgrade and supports signed install & rollback', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    const status = await superClient.get<{
      coreVersion: string;
      modules: ModuleUpdateStatusRecord[];
    }>('/admin/updates/status');
    expect(status.data.modules.every((m) => m.compatible)).toBe(true);

    const manifest = signModuleUpdateManifest({
      moduleId: 'm2-users',
      version: '0.4.2',
      minCoreVersion: '0.1.0',
      targetSchemaVersion: 4,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['004_three_level_access_upgrade'],
      releaseNotes: 'Three-level access and Login ID compatibility patch',
      issuedAt: new Date().toISOString(),
    });

    const installed = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/install',
      manifest,
    );
    expect(installed.data.installedVersion).toBe('0.4.2');

    const rolledBack = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/rollback',
      { moduleId: 'm2-users', reason: 'Post-verification rollback check' },
    );
    expect(rolledBack.data.installedVersion).toBe('0.4.0');
  }, 20_000);
});
