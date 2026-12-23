import crypto from 'node:crypto';
import http from 'node:http';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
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
  securityAlerts,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import {
  expireDueSubscriptions,
  setOrganizationSubscriptionSuspension,
} from '../src/db/subscriptionRepository.ts';
import { expireDueInvitations } from '../src/db/userManagementRepository.ts';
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
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ModuleUpdateStatusRecord,
  OrgUsersDashboardSummary,
  Organization,
  OrganizationMemberRecord,
  PlatformUserStatistics,
  UserInvitationRecord,
} from '../src/shared/types/tenant.ts';

describe('Module 004: User Management, Permissions, Limits & Updates Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_mod004_secret_${runId}`;
  const password = 'M2Report#User2026';

  const superEmail = `mod004-super-${runId}@m2test.local`;
  const adminAEmail = `mod004-admin-a-${runId}@m2test.local`;
  const adminBEmail = `mod004-admin-b-${runId}@m2test.local`;
  const directUserEmail = `mod004-direct-${runId}@m2test.local`;
  const invitedUserEmail = `mod004-invited-${runId}@m2test.local`;
  const extraInviteEmail = `mod004-extra-${runId}@m2test.local`;
  const revokedInviteEmail = `mod004-revoked-${runId}@m2test.local`;
  const expiredInviteEmail = `mod004-expired-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superId = 0;
  let adminAId = 0;
  let adminBId = 0;

  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';

  let orgAId = '';
  let orgBId = '';
  let planSeat3Id = '';
  let orgASubId = '';

  let server: http.Server;
  let baseUrl = '';
  let baselineAlertId = 0;

  async function loginAs(email: string, pwd = password): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      email,
      password: pwd,
    });
    return res.data.token;
  }

  beforeAll(async () => {
    const [latestAlert] = await db
      .select({ id: securityAlerts.id })
      .from(securityAlerts)
      .orderBy(desc(securityAlerts.id))
      .limit(1);
    baselineAlertId = latestAlert?.id ?? 0;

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

    const passwordHash = await hashPassword(password);

    const sUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'M004 Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    superId = sUser.id;
    createdUserIds.push(sUser.id);

    const aUser = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'Org A Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    adminAId = aUser.id;
    createdUserIds.push(aUser.id);

    const bUser = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'Org B Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    adminBId = bUser.id;
    createdUserIds.push(bUser.id);

    superToken = await loginAs(superEmail);
    adminAToken = await loginAs(adminAEmail);
    adminBToken = await loginAs(adminBEmail);

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Register Org A and Org B
    const orgARes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Mod004 Org Alpha ${runId}`,
        code: `M4A-${runId.toUpperCase()}`,
        slug: `m4a-${runId}`,
        contactEmail: 'ops@m4a.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: adminAId,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Mod004 Org Beta ${runId}`,
        code: `M4B-${runId.toUpperCase()}`,
        slug: `m4b-${runId}`,
        contactEmail: 'ops@m4b.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: adminBId,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    // Create 3-seat Subscription Plan
    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `SEAT3-${runId.toUpperCase()}`,
      name: `3-Seat Team Plan ${runId}`,
      priceCents: 9900,
      currency: 'GBP',
      durationType: 'monthly',
      maxUsers: 3,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv', 'json'],
        maxMonthlyRecords: 5000,
      },
      isActive: true,
    });
    planSeat3Id = planRes.data.id;
    createdPlanIds.push(Number(planSeat3Id));

    // Activate subscription for Org A via verified payment + Super Admin approval
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const initRes = await adminAClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(planSeat3Id),
      idempotencyKey: `m004-init-${runId}`,
    });
    orgASubId = initRes.data.subscription.id;

    await adminAClient.post(
      `/org/payments/${initRes.data.payment.id}/verify`,
      { simulateOutcome: 'succeeded' },
    );
    await superClient.post(`/admin/subscriptions/${orgASubId}/approve`, {
      reason: 'Approved for Module 004 tests',
    });
  });

  afterAll(async () => {
    // Track any dynamically created users so cleanup removes all test rows
    const dynUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(
        inArray(users.email, [
          directUserEmail,
          invitedUserEmail,
          extraInviteEmail,
          revokedInviteEmail,
          expiredInviteEmail,
        ]),
      );
    const allUserIds = Array.from(
      new Set([...createdUserIds, ...dynUsers.map((u) => u.id)]),
    );

    if (allUserIds.length > 0) {
      await db
        .delete(securityAlerts)
        .where(
          and(
            gt(securityAlerts.id, baselineAlertId),
            eq(securityAlerts.category, 'update'),
            inArray(securityAlerts.targetUserId, allUserIds),
            inArray(securityAlerts.alertCode, [
              'UPDATE_SIGNATURE_FAILED',
              'UPDATE_VERIFICATION_FAILED',
            ]),
          ),
        );
    }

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
      await db.delete(users).where(inArray(users.id, allUserIds));
    }

    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  let directUserId = '';
  let invitedUserId = '';
  let acceptedInviteToken = '';

  it('1-2 & 5a. Org Admin adds a user directly, issues single-use invite, enforces seat limits, and rejects reused/revoked/expired tokens', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const anonClient = new M2ApiClient({ baseUrl });

    // Org B has NO subscription -> adding user blocked
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
      getOrganizationId: () => orgBId,
    });
    await expect(
      adminBClient.post('/org/users', {
        email: `unsub-${runId}@m2test.local`,
        password,
        memberRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'SUBSCRIPTION_REQUIRED' });

    // Initial summary for Org A: 1 active admin, 0 pending invites, 2 available seats (max 3)
    const sumBefore = await adminAClient.get<OrgUsersDashboardSummary>(
      '/org/users/summary',
    );
    expect(sumBefore.data.activeUsers).toBe(1);
    expect(sumBefore.data.availableSeats).toBe(2);

    // 1) Add direct user (Seat 2/3)
    const directRes = await adminAClient.post<OrganizationMemberRecord>(
      '/org/users',
      {
        email: directUserEmail,
        displayName: 'Direct User One',
        password,
        memberRole: 'org_user',
      },
    );
    directUserId = directRes.data.userId;
    expect(directRes.data.email).toBe(directUserEmail);
    expect(directRes.data.membershipStatus).toBe('active');

    // 2) Create invitation (Seat 3/3 reserved by pending invite)
    const inviteRes = await adminAClient.post<{
      invitation: UserInvitationRecord;
      rawInviteToken: string;
    }>('/org/invites', {
      email: invitedUserEmail,
      displayName: 'Invited User Two',
      invitedRole: 'org_user',
      initialPermissions: ['validation:view', 'collect:view', 'analysis:view'],
    });
    acceptedInviteToken = inviteRes.data.rawInviteToken;
    expect(acceptedInviteToken.length).toBeGreaterThan(20);

    // Invite listing MUST NOT expose raw token
    const listInvites = await adminAClient.get<{
      items: UserInvitationRecord[];
    }>('/org/invites');
    expect(JSON.stringify(listInvites.data)).not.toContain(acceptedInviteToken);

    // 3) Subscription limit reached (2 active + 1 pending = 3/3) -> block extra add & invite
    await expect(
      adminAClient.post('/org/users', {
        email: extraInviteEmail,
        password,
        memberRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'SUBSCRIPTION_REQUIRED' });

    await expect(
      adminAClient.post('/org/invites', {
        email: extraInviteEmail,
        invitedRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'SUBSCRIPTION_REQUIRED' });

    // 4) Validate & accept invitation (converts pending seat -> active seat)
    const preview = await anonClient.get<{ email: string; organizationName: string }>(
      `/auth/invitations/validate?token=${encodeURIComponent(acceptedInviteToken)}`,
    );
    expect(preview.data.email).toBe(invitedUserEmail);

    const acceptRes = await anonClient.post<{
      member: OrganizationMemberRecord;
    }>('/auth/invitations/accept', {
      token: acceptedInviteToken,
      displayName: 'Invited User Accepted',
      password,
    });
    invitedUserId = acceptRes.data.member.userId;
    expect(acceptRes.data.member.membershipStatus).toBe('active');

    // Reusing the already-accepted token must fail
    await expect(
      anonClient.post('/auth/invitations/accept', {
        token: acceptedInviteToken,
        password,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Temporarily deactivate directUser to test revoke + expiry token rejection
    await adminAClient.patch(`/org/users/${directUserId}`, {
      membershipStatus: 'deactivated',
    });

    const revInvite = await adminAClient.post<{
      invitation: UserInvitationRecord;
      rawInviteToken: string;
    }>('/org/invites', {
      email: revokedInviteEmail,
      invitedRole: 'org_user',
    });
    await adminAClient.post(
      `/org/invites/${revInvite.data.invitation.id}/revoke`,
      {},
    );
    await expect(
      anonClient.post('/auth/invitations/accept', {
        token: revInvite.data.rawInviteToken,
        password,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Create invite that will expire and verify background sweep + rejection
    const expInvite = await adminAClient.post<{
      invitation: UserInvitationRecord;
      rawInviteToken: string;
    }>('/org/invites', {
      email: expiredInviteEmail,
      invitedRole: 'org_user',
      expiresInHours: 1,
    });
    await expireDueInvitations(new Date(Date.now() + 2 * 3600 * 1000));
    await expect(
      anonClient.post('/auth/invitations/accept', {
        token: expInvite.data.rawInviteToken,
        password,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Reactivate directUser back to active (3/3 active seats)
    await adminAClient.patch(`/org/users/${directUserId}`, {
      membershipStatus: 'active',
    });
  }, 20_000);

  it('4 & 8. Server enforces granular permissions on /validation, /collect, /analysis and blocks privilege escalation', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const invitedToken = await loginAs(invitedUserEmail);
    const invitedClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => invitedToken,
      getOrganizationId: () => orgAId,
    });

    // Initially invitedUser has validation:view -> passes auth, permissions & active subscription (200 operational)
    const valCheckRes = await invitedClient.get<{
      moduleId: string;
      status: string;
    }>('/validation/check');
    expect(valCheckRes.data.moduleId).toBe('m2-validation');
    expect(valCheckRes.data.status).toBe('operational');

    // Revoke validation:view from invitedUser
    await adminAClient.put(`/org/users/${invitedUserId}/permissions`, {
      permissions: ['collect:view', 'analysis:view'],
    });

    // Now /validation/check MUST return 403 FORBIDDEN even though subscription is active
    await expect(invitedClient.get('/validation/check')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    // Collect remains accessible (passes auth, permissions & active subscription -> 200 operational)
    const collectCheckRes = await invitedClient.get<{
      moduleId: string;
      status: string;
    }>('/collect/check');
    expect(collectCheckRes.data.moduleId).toBe('m2-collect');
    expect(collectCheckRes.data.status).toBe('operational');

    // Block assigning admin-level permissions to org_user (privilege ceiling enforcement)
    await expect(
      adminAClient.put(`/org/users/${invitedUserId}/permissions`, {
        permissions: ['validation:view', 'user_management:edit'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      adminAClient.put(`/org/users/${invitedUserId}/permissions`, {
        permissions: ['validation:view', 'org_settings:edit'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Org User cannot call permission assignment or self-escalate via direct API
    await expect(
      invitedClient.put(`/org/users/${invitedUserId}/permissions`, {
        permissions: ['validation:view', 'collect:view'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Org User can inspect own permissions
    const mePerms = await invitedClient.get<{
      grantedPermissions: string[];
    }>('/org/users/me/permissions');
    expect(mePerms.data.grantedPermissions).toContain('collect:view');
    expect(mePerms.data.grantedPermissions).not.toContain('validation:view');

    // Restore validation:view
    await adminAClient.put(`/org/users/${invitedUserId}/permissions`, {
      permissions: ['validation:view', 'collect:view', 'analysis:view'],
    });
  }, 20_000);

  it('3, 6, 7, 9, 12 & 14. Cross-tenant IDOR blocked, unauthorized role changes blocked, immediate session revocation on suspend, Org User restrictions, password reset & search', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
      getOrganizationId: () => orgAId, // Attempting cross-tenant access on Org A
    });

    // 7) Cross-tenant IDOR blocked
    await expect(adminBClient.get('/org/users')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      adminBClient.patch(`/org/users/${directUserId}`, {
        displayName: 'Tampered',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminBClient.put(`/org/users/${directUserId}/permissions`, {
        permissions: [],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminBClient.post(`/org/users/${directUserId}/password-reset`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 6) Block unauthorized role escalation to super_admin or modifying Super Admin
    await expect(
      adminAClient.post('/org/users', {
        email: `escalate-${runId}@m2test.local`,
        password,
        memberRole: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminAClient.patch(`/org/users/${directUserId}`, {
        memberRole: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      adminAClient.patch(`/org/users/${superId}`, {
        displayName: 'Cannot Touch Super',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // 14) Org Admin triggers password reset & searches users
    const resetRes = await adminAClient.post<{ accepted: true }>(
      `/org/users/${directUserId}/password-reset`,
      {},
    );
    expect(resetRes.data.accepted).toBe(true);

    const searchRes = await adminAClient.get<
      PaginatedResult<OrganizationMemberRecord>
    >(`/org/users?q=${encodeURIComponent(directUserEmail)}`);
    expect(searchRes.data.items.length).toBe(1);
    expect(searchRes.data.items[0].email).toBe(directUserEmail);

    // 12) Org User blocked from user management endpoints
    const directToken = await loginAs(directUserEmail);
    const directClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => directToken,
      getOrganizationId: () => orgAId,
    });
    await expect(directClient.get('/org/users')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(directClient.get('/org/invites')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Touch lastActivity via an org-scoped request
    await directClient.get('/org/users/me/permissions');

    // 3 & 9) Suspend directUser -> immediate session revocation
    await adminAClient.patch(`/org/users/${directUserId}`, {
      membershipStatus: 'suspended',
      reason: 'Security review',
    });

    await expect(directClient.get('/auth/session')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });
    await expect(
      directClient.get('/org/users/me/permissions'),
    ).rejects.toMatchObject({ status: 401, code: 'SESSION_EXPIRED' });

    // Restore account to active
    await adminAClient.patch(`/org/users/${directUserId}`, {
      membershipStatus: 'active',
    });
  }, 20_000);

  it('5b. Subscription suspension & expiry blocks adding or inviting users', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });

    // Free 1 seat by suspending directUser (leaving 2 active / 3 max)
    await adminAClient.patch(`/org/users/${directUserId}`, {
      membershipStatus: 'suspended',
    });

    // Org Admin cannot add a Super Admin account even when a seat is open
    await expect(
      adminAClient.post('/org/users', {
        email: superEmail,
        password,
        memberRole: 'org_admin',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Suspend Org A subscription -> adding/inviting must be blocked
    await setOrganizationSubscriptionSuspension({
      subscriptionId: Number(orgASubId),
      action: 'suspend',
      actorUserId: superId,
      reason: 'Suspended test',
    });

    await expect(
      adminAClient.post('/org/invites', {
        email: extraInviteEmail,
        invitedRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'SUBSCRIPTION_REQUIRED' });

    // Reactivate subscription and verify expiry enforcement
    await setOrganizationSubscriptionSuspension({
      subscriptionId: Number(orgASubId),
      action: 'reactivate',
      actorUserId: superId,
    });

    await db
      .update(organizationSubscriptions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(organizationSubscriptions.id, Number(orgASubId)));
    await expireDueSubscriptions(new Date());

    await expect(
      adminAClient.post('/org/users', {
        email: extraInviteEmail,
        password,
        memberRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'SUBSCRIPTION_REQUIRED' });

    // Restore active expiry for remainder of suite
    await db
      .update(organizationSubscriptions)
      .set({
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
      })
      .where(eq(organizationSubscriptions.id, Number(orgASubId)));
    await db
      .update(organizations)
      .set({ subscriptionStatus: 'verified_active' })
      .where(eq(organizations.id, Number(orgAId)));
  }, 20_000);

  it('10, 11 & 13. Super Admin global user stats, status governance, Org Admin restriction, and Central Update Engine verify/install/rollback', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });

    // 11) Org Admin cannot access Super Admin platform user governance or Central Update Engine
    await expect(adminAClient.get('/admin/users/stats')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      adminAClient.get('/admin/updates/status'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 10) Super Admin global stats
    const stats = await superClient.get<PlatformUserStatistics>(
      '/admin/users/stats',
    );
    expect(stats.data.totalUsers).toBeGreaterThanOrEqual(4);
    expect(stats.data.superAdmins).toBeGreaterThanOrEqual(1);

    // Super Admin cannot disable self
    await expect(
      superClient.patch(`/admin/users/${superId}/status`, {
        accountStatus: 'disabled',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Super Admin disables & reactivates invitedUser globally (revoking active sessions)
    const invToken = await loginAs(invitedUserEmail);
    const invClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => invToken,
    });
    await superClient.patch(`/admin/users/${invitedUserId}/status`, {
      accountStatus: 'disabled',
      reason: 'Platform audit hold',
    });
    await expect(invClient.get('/auth/session')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });
    await superClient.patch(`/admin/users/${invitedUserId}/status`, {
      accountStatus: 'active',
    });

    // 13) Central Update Engine: compatibility status, reject forged manifest, install verified manifest preserving data, rollback
    const compat = await superClient.get<{
      coreVersion: string;
      modules: ModuleUpdateStatusRecord[];
    }>('/admin/updates/status');
    expect(compat.data.modules.some((m) => m.moduleId === 'm2-users')).toBe(
      true,
    );

    const forgedManifest = {
      moduleId: 'm2-users',
      version: '0.4.1',
      minCoreVersion: '0.1.0',
      targetSchemaVersion: 4,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['004_patch'],
      releaseNotes: 'Tampered package',
      issuedAt: new Date().toISOString(),
      signature: '00000000000000000000000000000000',
    };
    await expect(
      superClient.post('/admin/updates/install', forgedManifest),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    const validManifest = signModuleUpdateManifest({
      moduleId: 'm2-users',
      version: '0.4.1',
      minCoreVersion: '0.1.0',
      targetSchemaVersion: 4,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['004_non_destructive_patch'],
      releaseNotes: 'Security hardening patch',
      issuedAt: new Date().toISOString(),
    });
    const installed = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/install',
      validManifest,
    );
    expect(installed.data.installedVersion).toBe('0.4.1');
    expect(installed.data.previousVersion).toBe('0.4.0');

    // Existing members & permissions remain preserved after update
    const preservedMembers = await adminAClient.get<
      PaginatedResult<OrganizationMemberRecord>
    >('/org/users');
    expect(preservedMembers.data.total).toBeGreaterThanOrEqual(3);

    // Safe rollback restores 0.4.0 without data loss
    const rolledBack = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/rollback',
      { moduleId: 'm2-users', reason: 'Verification test rollback' },
    );
    expect(rolledBack.data.installedVersion).toBe('0.4.0');
  }, 20_000);
});
