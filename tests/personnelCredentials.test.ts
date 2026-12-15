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
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  passwordResetTokens,
  paymentTransactions,
  paymentVerificationRecords,
  personnelProfiles,
  registrationNotifications,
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
import {
  type EmailProviderInterface,
  type OutgoingEmailMessage,
  setEmailProviderForTest,
} from '../src/server/services/registrationNotificationService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  Organization,
  OrganizationMemberRecord,
  PersonnelDirectoryEntry,
  PersonnelProfileBundle,
  RegistrationNotificationRecord,
} from '../src/shared/types/tenant.ts';

describe('M2 Report Registration, UID Activation & Personnel Credentials Integration', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_pc_${runId}`;
  const basePassword = 'M2Report#Strong2026';

  const superLoginId = `super_pc_${runId}`;
  const superEmail = `pc-super-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let server: http.Server;
  let baseUrl = '';
  let superToken = '';
  let planId = '';

  let orgAId = '';
  let orgBId = '';
  let orgAInitialPrefix = '';
  let orgAPrefix = '';
  let orgBPrefix = '';
  let orgAAdminUid = '';
  let orgAAdminUserId = '';
  let orgAAdminEmail = '';
  let orgAInviteToken = '';
  let orgAAdminToken = '';
  let orgAUser1Token = '';
  let orgAUser1Uid = '';
  let orgAUser1Id = '';
  let orgAUser2Id = '';
  let orgBAdminToken = '';
  let orgBAdminUserId = '';

  const sentEmails: OutgoingEmailMessage[] = [];

  const mockEmailProvider: EmailProviderInterface = {
    providerCode: 'test_smtp_provider',
    isConfigured: () => true,
    async sendEmail(message) {
      sentEmails.push(message);
      return {
        delivered: true,
        providerCode: 'test_smtp_provider',
        providerMessageId: `msg_${crypto.randomBytes(6).toString('hex')}`,
        requiresConfiguration: false,
        errorMessage: null,
      };
    },
  };

  async function loginWithScope(
    identifier: string,
    pwd: string,
    accessScope?: 'super_admin' | 'team_admin' | 'user',
  ) {
    const anon = new M2ApiClient({ baseUrl });
    return anon.post<{
      token: string;
      principal: {
        userId: string;
        loginId?: string | null;
        assignedUid?: string | null;
        mustChangePassword?: boolean;
        platformRole: string;
      };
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
        limit: '2mb',
        verify: (req, _res, buf) => {
          (req as express.Request).rawBody = buf;
        },
      }),
    );
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 400,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 400,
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
      displayName: 'Personnel Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    createdUserIds.push(sUser.id);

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

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `PC-PLAN-${runId.toUpperCase()}`,
      name: `Personnel Plan ${runId}`,
      priceCents: 4900,
      currency: 'USD',
      durationType: 'monthly',
      maxUsers: 25,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv', 'xlsx', 'pdf'],
        maxMonthlyRecords: 2000,
      },
      isActive: true,
    });
    planId = planRes.data.id;
    createdPlanIds.push(Number(planId));
  }, 25_000);

  afterAll(async () => {
    setEmailProviderForTest(null);

    const dynOrgMembers =
      createdOrgIds.length > 0
        ? await db
            .select({ userId: organizationMemberships.userId })
            .from(organizationMemberships)
            .where(inArray(organizationMemberships.organizationId, createdOrgIds))
        : [];

    const allUserIds = Array.from(
      new Set([...createdUserIds, ...dynOrgMembers.map((m) => m.userId)]),
    );

    if (allUserIds.length > 0) {
      await db
        .delete(personnelProfiles)
        .where(inArray(personnelProfiles.userId, allUserIds));
    }

    if (createdOrgIds.length > 0) {
      await db
        .delete(registrationNotifications)
        .where(inArray(registrationNotifications.organizationId, createdOrgIds));
      await db
        .delete(userInvitations)
        .where(inArray(userInvitations.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberPermissions)
        .where(
          inArray(organizationMemberPermissions.organizationId, createdOrgIds),
        );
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
        .delete(registrationNotifications)
        .where(inArray(registrationNotifications.userId, allUserIds));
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
  }, 25_000);

  async function activateOrgSubscription(orgId: string, adminClient: M2ApiClient) {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const initRes = await adminClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(planId),
      idempotencyKey: `pc-sub-${orgId}-${runId}`,
    });

    await adminClient.post(`/org/payments/${initRes.data.payment.id}/verify`, {
      simulateOutcome: 'succeeded',
    });

    await superClient.post(
      `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
      { reason: 'Approved for Personnel Credentials tests' },
    );

    const check = await superClient.get<
      Organization & { organization?: Organization }
    >(`/organizations/${orgId}`);
    const status =
      check.data.organization?.subscriptionStatus ??
      check.data.subscriptionStatus;
    expect(status).toBe('verified_active');
  }

  it('1) enforces prefix governance, creates pending-activation org/admin, and logs honest email failure when unconfigured', async () => {
    setEmailProviderForTest(null);
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Unique prefixes derived from runId so parallel/repeated runs never collide
    const prefixSuffix = runId.slice(0, 3).toUpperCase();
    orgAInitialPrefix = `P${prefixSuffix}A`;
    orgAPrefix = orgAInitialPrefix;
    orgBPrefix = `P${prefixSuffix}B`;

    // Register Org A using existing super_admin as owner
    const draftOrgRes = await superClient.post<{
      organization: Organization;
    }>('/organizations', {
      name: `Clinical Research Centre ${runId}`,
      code: `CRC-${runId.toUpperCase()}`,
      orgPrefix: orgAInitialPrefix,
      slug: `crc-${runId}`,
      contactEmail: `crc-ops-${runId}@m2test.local`,
      organizationType: 'research',
      initialStatus: 'ACTIVE',
      createInitialAdmin: false,
      initialAdminUserId: Number(createdUserIds[0]),
    });

    orgAId = draftOrgRes.data.organization.id;
    createdOrgIds.push(Number(orgAId));
    expect(draftOrgRes.data.organization.orgPrefix).toBe(orgAInitialPrefix);
    expect(draftOrgRes.data.organization.orgUid).toBe(
      `${orgAInitialPrefix}-001-M2`,
    );

    // M2R-ORG-REGISTRATION-UID-004: Generated Organization UID is permanent & immutable
    await expect(
      superClient.patch<Organization>(`/organizations/${orgAId}`, {
        orgPrefix: `P${prefixSuffix}X`,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Register Org B with its own prefix and sendActivationInvite: true while email provider is unconfigured
    const orgBAdminEmail = `orgb-admin-${runId}@m2test.local`;
    const orgBRes = await superClient.post<{
      organization: Organization;
      primaryAdmin: {
        userId: string;
        assignedUid?: string | null;
        status: string;
      };
      activationRequired: boolean;
      rawInviteToken?: string;
      notifications: {
        organization: RegistrationNotificationRecord | null;
        companyAdmin: RegistrationNotificationRecord | null;
      };
    }>('/organizations', {
      name: `Beta Health Lab ${runId}`,
      code: `BHL-${runId.toUpperCase()}`,
      orgPrefix: orgBPrefix,
      slug: `bhl-${runId}`,
      contactEmail: `bhl-ops-${runId}@m2test.local`,
      organizationType: 'healthcare',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminEmail: orgBAdminEmail,
      initialAdminName: 'Beta Team Admin',
      sendActivationInvite: true,
    });

    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));
    orgBAdminUserId = orgBRes.data.primaryAdmin.userId;
    createdUserIds.push(Number(orgBAdminUserId));

    expect(orgBRes.data.organization.orgUid).toBe(`${orgBPrefix}-001-M2`);
    expect(orgBRes.data.primaryAdmin.assignedUid).toBe(`${orgBPrefix}-002-M2`);
    expect(orgBRes.data.primaryAdmin.status).toBe('invited');
    expect(orgBRes.data.activationRequired).toBe(true);
    expect(orgBRes.data.rawInviteToken).toBeTruthy();

    // Unconfigured email provider must honestly mark FAILED & requiresConfiguration=true
    expect(orgBRes.data.notifications.companyAdmin?.status).toBe('FAILED');
    expect(orgBRes.data.notifications.companyAdmin?.requiresConfiguration).toBe(
      true,
    );

    // Registering another organization with the same approved prefix allocates the next sequential UID without collision
    const secondPrefixOrg = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
    }>('/organizations', {
      name: `Sequential Prefix Org ${runId}`,
      code: `SEQP-${runId.toUpperCase()}`,
      orgPrefix: orgBPrefix,
      slug: `seqp-${runId}`,
      contactEmail: `seqp-${runId}@m2test.local`,
      organizationType: 'enterprise',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminEmail: `seqp-admin-${runId}@m2test.local`,
      sendActivationInvite: true,
    });
    createdOrgIds.push(Number(secondPrefixOrg.data.organization.id));
    createdUserIds.push(Number(secondPrefixOrg.data.primaryAdmin.userId));
    expect(secondPrefixOrg.data.organization.orgUid).toBe(
      `${orgBPrefix}-003-M2`,
    );

    // Activate Org B admin and log in
    const anon = new M2ApiClient({ baseUrl });
    await anon.post('/auth/invitations/accept', {
      token: orgBRes.data.rawInviteToken!,
      displayName: 'Beta Admin Activated',
      password: basePassword,
    });
    const orgBLogin = await loginWithScope(
      `${orgBPrefix}-002-M2`,
      basePassword,
      'team_admin',
    );
    orgBAdminToken = orgBLogin.data.token;
  }, 25_000);

  it('2) sends M2-branded activation email, locks prefix once members exist, and prevents login before activation', async () => {
    setEmailProviderForTest(mockEmailProvider);
    sentEmails.length = 0;

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    orgAAdminEmail = `crc-admin-${runId}@m2test.local`;
    const teamAdminRes = await superClient.post<{
      member: OrganizationMemberRecord;
      activationRequired: boolean;
      rawInviteToken?: string;
      notification: RegistrationNotificationRecord | null;
    }>('/admin/team-admins', {
      organizationId: Number(orgAId),
      email: orgAAdminEmail,
      displayName: 'CRC Primary Admin',
      sendActivationInvite: true,
      makePrimaryAdmin: true,
    });

    expect(teamAdminRes.data.activationRequired).toBe(true);
    expect(teamAdminRes.data.member.assignedUid).toBe(`${orgAPrefix}-002-M2`);
    expect(teamAdminRes.data.member.accountStatus).toBe('pending_activation');
    expect(teamAdminRes.data.member.membershipStatus).toBe('invited');
    expect(teamAdminRes.data.rawInviteToken).toBeTruthy();
    expect(teamAdminRes.data.notification?.status).toBe('SENT');

    orgAAdminUserId = teamAdminRes.data.member.userId;
    orgAAdminUid = teamAdminRes.data.member.assignedUid!;
    orgAInviteToken = teamAdminRes.data.rawInviteToken!;
    createdUserIds.push(Number(orgAAdminUserId));

    // Verify M2-branded email body contains org name, generated UID, and /activate?token=... link without plaintext password
    const emailSent = sentEmails.find((e) => e.to === orgAAdminEmail);
    expect(emailSent).toBeTruthy();
    expect(emailSent!.textBody).toContain(orgAAdminUid);
    expect(emailSent!.textBody).toContain(`Clinical Research Centre ${runId}`);
    expect(emailSent!.textBody).toContain(`/activate?token=${orgAInviteToken}`);

    // Prefix is now LOCKED because member UID CRC-002-M2 exists
    await expect(
      superClient.patch(`/organizations/${orgAId}`, {
        orgPrefix: `L${runId.slice(0, 3).toUpperCase()}Z`,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Unactivated user attempting login before activation gets a clear activation message
    await expect(
      loginWithScope(orgAAdminUid, basePassword, 'team_admin'),
    ).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(/not yet activated/i),
    });

    // Preview activation token via /auth/invitations/validate returns assignedUid
    const anon = new M2ApiClient({ baseUrl });
    const preview = await anon.get<{
      assignedUid?: string | null;
      email: string;
      organizationName: string;
    }>(`/auth/invitations/validate?token=${encodeURIComponent(orgAInviteToken)}`);
    expect(preview.data.assignedUid).toBe(orgAAdminUid);
    expect(preview.data.email).toBe(orgAAdminEmail);

    // Accept activation token and verify single-use enforcement
    const accepted = await anon.post<{
      organizationName: string;
      member: {
        assignedUid?: string | null;
        accountStatus: string;
        membershipStatus: string;
      };
    }>('/auth/invitations/accept', {
      token: orgAInviteToken,
      displayName: 'CRC Team Lead',
      password: basePassword,
    });
    expect(accepted.data.member.assignedUid).toBe(orgAAdminUid);
    expect(accepted.data.member.accountStatus).toBe('active');
    expect(accepted.data.member.membershipStatus).toBe('active');

    await expect(
      anon.post('/auth/invitations/accept', {
        token: orgAInviteToken,
        password: basePassword,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Activated Team Admin logs in using Generated UID!
    const adminLogin = await loginWithScope(
      orgAAdminUid,
      basePassword,
      'team_admin',
    );
    expect(adminLogin.data.principal.assignedUid).toBe(orgAAdminUid);
    orgAAdminToken = adminLogin.data.token;

    // Activate Org A subscription so Org Admin can onboard org users
    const orgAAdminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgAAdminToken,
      getOrganizationId: () => orgAId,
    });
    await activateOrgSubscription(orgAId, orgAAdminClient);
  }, 25_000);

  it('3) generates sequential collision-free UIDs under concurrent user creation and supports password reset emails', async () => {
    setEmailProviderForTest(mockEmailProvider);
    sentEmails.length = 0;

    const orgAAdminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgAAdminToken,
      getOrganizationId: () => orgAId,
    });

    const userEmails = [
      `field1-${runId}@m2test.local`,
      `field2-${runId}@m2test.local`,
      `field3-${runId}@m2test.local`,
    ];

    const concurrentCreated = await Promise.all(
      userEmails.map((em, idx) =>
        orgAAdminClient.post<
          OrganizationMemberRecord & {
            rawInviteToken?: string;
            notification?: RegistrationNotificationRecord;
          }
        >('/org/users', {
          email: em,
          displayName: `Field Officer ${idx + 1}`,
          sendActivationInvite: true,
          memberRole: 'org_user',
        }),
      ),
    );

    const assignedUids = concurrentCreated.map((r) => r.data.assignedUid);
    expect(new Set(assignedUids).size).toBe(3);
    expect(assignedUids.every((u) => u?.startsWith(`${orgAPrefix}-`) && u?.endsWith('-M2'))).toBe(true);
    expect(assignedUids.slice().sort()).toEqual([
      `${orgAPrefix}-003-M2`,
      `${orgAPrefix}-004-M2`,
      `${orgAPrefix}-005-M2`,
    ]);

    for (const r of concurrentCreated) {
      createdUserIds.push(Number(r.data.userId));
    }

    const u1 = concurrentCreated[0].data;
    const u2 = concurrentCreated[1].data;
    orgAUser1Id = u1.userId;
    orgAUser1Uid = u1.assignedUid!;
    orgAUser2Id = u2.userId;

    // Activate User 1 via invite token and log in using Generated UID
    const anon = new M2ApiClient({ baseUrl });
    await anon.post('/auth/invitations/accept', {
      token: u1.rawInviteToken!,
      displayName: 'Field Officer One',
      password: basePassword,
    });

    const u1Login = await loginWithScope(orgAUser1Uid, basePassword, 'user');
    orgAUser1Token = u1Login.data.token;

    // Trigger password reset by UID and verify M2 password reset email with /reset-password?token=...
    sentEmails.length = 0;
    await anon.post('/auth/password-reset/request', {
      identifier: orgAUser1Uid,
    });
    const resetEmail = sentEmails.find((e) => e.to === u1.email);
    expect(resetEmail).toBeTruthy();
    expect(resetEmail!.textBody).toContain(orgAUser1Uid);
    expect(resetEmail!.textBody).toContain('/reset-password?token=');
  }, 25_000);

  it('4) manages Personnel Credentials registry, real completion %, avatar validation, encrypted bank details & audited reveal, and RBAC matrix', async () => {
    const u1Client = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgAUser1Token,
      getOrganizationId: () => orgAId,
    });
    const orgAAdminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgAAdminToken,
      getOrganizationId: () => orgAId,
    });
    const orgBAdminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgBAdminToken,
      getOrganizationId: () => orgBId,
    });
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Initial completion check
    const initial = await u1Client.get<PersonnelProfileBundle>('/personnel/me');
    expect(initial.data.assignedUid).toBe(orgAUser1Uid);
    expect(initial.data.financial.hasBankDetails).toBe(false);
    const initialPct = initial.data.completion.percentage;
    expect(initialPct).toBeLessThan(100);

    // Reject disallowed SVG avatar
    await expect(
      u1Client.put('/personnel/me', {
        avatarDataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Valid PNG avatar + fields increase completion percentage meaningfully
    const pngBase64 = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      crypto.randomBytes(64),
    ]).toString('base64');

    const updated = await u1Client.put<PersonnelProfileBundle>('/personnel/me', {
      displayName: 'Field Officer One',
      primaryPhone: '+234 800 555 0101',
      departmentTeam: 'Data Operations',
      address: '42 Research Way, Abuja',
      dateOfBirth: '1992-05-14',
      gender: 'Female',
      qualifications: 'B.Sc Statistics',
      emergencyContactName: 'Grace Officer',
      emergencyContactPhone: '+234 800 555 0199',
      bio: 'Lead field enumerator for Region North.',
      avatarDataUrl: `data:image/png;base64,${pngBase64}`,
    });

    expect(updated.data.completion.percentage).toBe(100);
    expect(updated.data.completion.completedFields).toBe(10);

    // Update Bank Details (AES-256-GCM encrypted at rest, masked by default)
    const rawAccountNo = '0123456789';
    const finUpdated = await u1Client.put<PersonnelProfileBundle>(
      '/personnel/me/financial',
      {
        bankName: 'First Research Bank',
        bankCode: '011',
        bankAccountName: 'Field Officer One',
        accountNumber: rawAccountNo,
      },
    );
    expect(finUpdated.data.financial.hasBankDetails).toBe(true);
    expect(finUpdated.data.financial.maskedAccountNumber).toBe('****6789');

    // Verify database column stores ciphertext prefix v1: and NOT plaintext digits
    const [dbProfile] = await db
      .select()
      .from(personnelProfiles)
      .where(eq(personnelProfiles.userId, Number(orgAUser1Id)))
      .limit(1);
    expect(dbProfile?.bankAccountNumberEncrypted?.startsWith('v1:')).toBe(true);
    expect(dbProfile?.bankAccountNumberEncrypted).not.toContain(rawAccountNo);

    // Explicit audited reveal decrypts account number and writes audit_events entry
    const revealed = await u1Client.post<{
      accountNumber: string;
      maskedAccountNumber: string;
    }>('/personnel/me/financial/reveal', {});
    expect(revealed.data.accountNumber).toBe(rawAccountNo);
    expect(revealed.data.maskedAccountNumber).toBe('****6789');

    const revealAuditRows = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.actorUserId, Number(orgAUser1Id)));
    const revealEvent = revealAuditRows.find(
      (ev) => ev.action === 'personnel.financial_revealed',
    );
    expect(revealEvent).toBeTruthy();
    expect(JSON.stringify(revealEvent?.metadata ?? {})).not.toContain(
      rawAccountNo,
    );

    // Strict Authorization Matrix:
    // 1. org_user CANNOT browse /personnel/directory or read/edit/reveal another user's profile
    await expect(u1Client.get('/personnel/directory')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      u1Client.get(`/personnel/${orgAUser2Id}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      u1Client.put(`/personnel/${orgAUser2Id}`, { departmentTeam: 'Hacked' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      u1Client.post(`/personnel/${orgAUser2Id}/financial/reveal`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 2. org_admin CAN view org directory and manage org_user in OWN org
    const orgADir = await orgAAdminClient.get<{
      items: PersonnelDirectoryEntry[];
    }>('/personnel/directory');
    expect(orgADir.data.items.some((e) => e.userId === orgAUser1Id)).toBe(
      true,
    );
    expect(orgADir.data.items.some((e) => e.userId === orgBAdminUserId)).toBe(
      false,
    );

    const adminViewUser1 = await orgAAdminClient.get<PersonnelProfileBundle>(
      `/personnel/${orgAUser1Id}`,
    );
    expect(adminViewUser1.data.financial.maskedAccountNumber).toBe('****6789');

    // 3. org_admin CANNOT view/modify super_admin or user in another organization
    await expect(
      orgAAdminClient.get(`/personnel/${createdUserIds[0]}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      orgBAdminClient.get(`/personnel/${orgAUser1Id}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      orgBAdminClient.put(`/personnel/${orgAUser1Id}`, { bio: 'Cross-tenant' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 4. super_admin CAN browse across organizations and inspect personnel profile
    const globalDir = await superClient.get<{
      items: PersonnelDirectoryEntry[];
    }>('/personnel/directory');
    expect(globalDir.data.items.some((e) => e.userId === orgAUser1Id)).toBe(
      true,
    );
    expect(globalDir.data.items.some((e) => e.userId === orgBAdminUserId)).toBe(
      true,
    );

    // 5. Existing active sessions remain valid throughout
    const stillValid = await u1Client.get<{
      principal: { userId: string; assignedUid?: string | null };
    }>('/auth/session');
    expect(stillValid.data.principal.userId).toBe(orgAUser1Id);
    expect(stillValid.data.principal.assignedUid).toBe(orgAUser1Uid);
  }, 25_000);
});
