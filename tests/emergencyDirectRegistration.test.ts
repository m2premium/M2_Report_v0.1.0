import crypto from 'node:crypto';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizations,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
  organizationSubscriptions,
  paymentTransactions,
  paymentVerificationRecords,
  auditEvents,
  authSessions,
  registrationNotifications,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { errorHandlerMiddleware } from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { Organization, OrganizationMemberRecord } from '../src/shared/types/tenant.ts';

describe('Team Admin Direct Emergency User Registration & Unique ID Generator', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const basePwd = `M2EmgTest#${runId}9`;
  const superEmail = `emg-super-${runId}@m2test.local`;
  const adminEmail = `emg-admin-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let server: http.Server;
  let baseUrl = '';
  let superToken = '';
  let adminToken = '';
  let orgId = '';
  let orgPrefix = '';

  function makeClient(token?: string, activeOrgId?: string) {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token ?? null,
      getOrganizationId: () => activeOrgId ?? null,
    });
  }

  async function loginAs(
    identifier: string,
    password: string,
    accessScope?: 'super_admin' | 'team_admin' | 'user',
  ) {
    const anon = makeClient();
    const res = await anon.post<{
      token: string;
      principal: { userId: string; mustChangePassword?: boolean; optionalPasswordChange?: boolean; assignedUid?: string | null };
    }>('/auth/login', {
      identifier,
      password,
      ...(accessScope ? { accessScope } : {}),
    });
    return res.data;
  }

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/v1', createV1Router());
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const pwdHash = await hashPassword(basePwd);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'EMG Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    const adminUser = await createLocalUserWithCredentials({
      email: adminEmail,
      displayName: 'EMG Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    createdUserIds.push(superUser.id, adminUser.id);

    const superLogin = await loginAs(superEmail, basePwd, 'super_admin');
    superToken = superLogin.token;
    const superClient = makeClient(superToken);

    const orgRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Emergency Org ${runId}`,
        code: `EMG-${runId.slice(-4).toUpperCase()}`,
        slug: `emg-org-${runId}`,
        contactEmail: `emg-org-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0199',
        address: '10 Emergency Way',
        country: 'United Kingdom',
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminEmail,
      },
    );
    orgId = orgRes.data.organization.id;
    orgPrefix = orgRes.data.organization.orgPrefix ?? 'EMG';
    createdOrgIds.push(Number(orgId));

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `EMG-PLAN-${runId}`,
      name: 'Emergency Test Plan',
      description: 'Plan for emergency registration tests',
      priceCents: 4900,
      currency: 'USD',
      durationType: 'monthly',
      maxUsers: 10,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv'],
        maxMonthlyRecords: 10000,
      },
      isActive: true,
    });
    createdPlanIds.push(Number(planRes.data.id));

    const adminLogin = await loginAs(
      orgRes.data.organization.orgUid ?? orgRes.data.organization.code,
      basePwd,
      'team_admin',
    );
    adminToken = adminLogin.token;

    const adminClient = makeClient(adminToken, orgId);
    const curTerms = await adminClient.get<{
      activeVersion: { id: string; versionCode: string; documentHash: string };
    }>('/terms/current');
    if (curTerms.data.activeVersion) {
      await adminClient.post('/terms/accept', {
        termsVersionId: Number(curTerms.data.activeVersion.id),
        versionCode: curTerms.data.activeVersion.versionCode,
        documentHash: curTerms.data.activeVersion.documentHash,
        accepted: true,
      });
    }
    const initRes = await adminClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(planRes.data.id),
      idempotencyKey: `emg-init-${runId}`,
    });
    await adminClient.post(`/org/payments/${initRes.data.payment.id}/verify`, {
      simulateOutcome: 'succeeded',
    });
    await superClient.post(
      `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
      { reason: 'Approved for emergency registration test' },
    );
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    if (createdOrgIds.length > 0) {
      await db
        .delete(registrationNotifications)
        .where(inArray(registrationNotifications.organizationId, createdOrgIds));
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
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds));
    }
  });

  it('generates unique emergency/sequential UIDs, registers user directly without link/email, and allows continuous UID+password login', async () => {
    const adminClient = makeClient(adminToken, orgId);

    // 1. Generate Unique Emergency ID & Sequential ID
    const emgUidRes = await adminClient.get<{
      uid: string;
      orgPrefix: string;
      mode: string;
    }>('/org/users/generate-uid?mode=emergency');
    expect(emgUidRes.data.mode).toBe('emergency');
    expect(emgUidRes.data.uid).toMatch(new RegExp(`^${orgPrefix}-E[A-Z0-9]{6}-M2$`));

    const seqUidRes = await adminClient.get<{
      uid: string;
      orgPrefix: string;
      mode: string;
    }>('/org/users/generate-uid?mode=sequential');
    expect(seqUidRes.data.mode).toBe('sequential');
    expect(seqUidRes.data.uid).toMatch(new RegExp(`^${orgPrefix}-\\d{3,}-M2$`));

    const emergencyUid = emgUidRes.data.uid;
    const emergencyPassword = `EmgUser#${runId}!7`;

    // 2. Team Admin cannot escalate emergency user to org_admin or super_admin
    await expect(
      adminClient.post('/org/users', {
        loginId: emergencyUid,
        password: emergencyPassword,
        emergencyCredentials: true,
        memberRole: 'org_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 3. Direct registration without link or email
    const createdRes = await adminClient.post<
      OrganizationMemberRecord & {
        temporaryPassword?: string;
        rawInviteToken?: string;
        activationRequired?: boolean;
        notification?: unknown;
      }
    >('/org/users', {
      loginId: emergencyUid,
      email: null,
      displayName: 'Field Emergency User',
      password: emergencyPassword,
      emergencyCredentials: true,
      sendActivationInvite: false,
      issueTemporaryPassword: false,
      memberRole: 'org_user',
    });

    createdUserIds.push(Number(createdRes.data.userId));
    expect(createdRes.data.assignedUid).toBe(emergencyUid);
    expect(createdRes.data.loginId).toBe(emergencyUid.toLowerCase());
    expect(createdRes.data.accountStatus).toBe('active');
    expect(createdRes.data.membershipStatus).toBe('active');
    expect(createdRes.data.mustChangePassword).toBe(false);
    expect(createdRes.data.activationRequired).toBe(false);
    expect(createdRes.data.rawInviteToken).toBeUndefined();
    expect(createdRes.data.temporaryPassword).toBeUndefined();
    expect(createdRes.data.notification).toBeUndefined();

    // No email notification or invite created for emergency direct registration
    const invites = await db
      .select()
      .from(userInvitations)
      .where(eq(userInvitations.assignedUid, emergencyUid));
    expect(invites).toHaveLength(0);

    const notifs = await db
      .select()
      .from(registrationNotifications)
      .where(eq(registrationNotifications.userId, Number(createdRes.data.userId)));
    expect(notifs).toHaveLength(0);

    // 4. Duplicate Emergency UID is rejected (409)
    await expect(
      adminClient.post('/org/users', {
        loginId: emergencyUid,
        password: emergencyPassword,
        emergencyCredentials: true,
        memberRole: 'org_user',
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 5. User can sign in repeatedly with exact Emergency UID + password and is NOT forced to change password
    const login1 = await loginAs(emergencyUid, emergencyPassword, 'user');
    expect(login1.principal.assignedUid).toBe(emergencyUid);
    expect(login1.principal.mustChangePassword).toBe(false);
    expect(login1.principal.optionalPasswordChange).toBe(false);

    const login2 = await loginAs(emergencyUid, emergencyPassword, 'user');
    expect(login2.principal.assignedUid).toBe(emergencyUid);
    expect(login2.principal.mustChangePassword).toBe(false);

    // 6. Regular org_user cannot use the UID generator (403)
    const userClient = makeClient(login1.token, orgId);
    await expect(
      userClient.get('/org/users/generate-uid?mode=emergency'),
    ).rejects.toMatchObject({ status: 403 });
  });
});
