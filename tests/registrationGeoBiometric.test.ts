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
  passwordResetTokens,
  paymentTransactions,
  paymentVerificationRecords,
  registrationNotifications,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  userVerificationRecords,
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
import { purgeExpiredVerificationRecords } from '../src/server/services/verificationService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  Organization,
  OrganizationMemberRecord,
  RegistrationNotificationRecord,
  UserInvitationRecord,
  UserVerificationRecordSummary,
} from '../src/shared/types/tenant.ts';

describe('M2 Report Registration, UID Generation, Notification Engine & Geo-Biometric Security', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_reg_bio_${runId}`;
  const basePassword = 'M2Report#Strong2026';

  const superLoginId = `super_rgb_${runId}`;
  const superEmail = `rgb-super-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superToken = '';
  let planId = '';
  let crcOrgId = '';
  let kanoOrgId = '';
  let crcAdminUserId = 0;
  let crcAdminLoginId = '';
  let crcAdminCurrentPassword = '';
  let crcUserAId = 0;
  let crcUserBId = 0;
  let crcUserALoginId = '';
  let crcUserAPassword = '';
  let expiredTempUserId = 0;
  let expiredTempLoginId = '';

  let server: http.Server;
  let baseUrl = '';

  // Minimal 80+ byte valid PNG data URL for Face Capture Engine validation
  const sampleFacePngBase64 = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crypto.randomBytes(96),
  ]).toString('base64');
  const sampleFaceDataUrl = `data:image/png;base64,${sampleFacePngBase64}`;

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
        limit: '4mb',
        verify: (req, _res, buf) => {
          (req as express.Request).rawBody = buf;
        },
      }),
    );
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 300,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 300,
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
      displayName: 'RGB Super Admin',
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
      code: `RGB-PLAN-${runId.toUpperCase()}`,
      name: `RGB Full Plan ${runId}`,
      priceCents: 9900,
      currency: 'GBP',
      durationType: 'monthly',
      maxUsers: 25,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv', 'xlsx', 'pdf'],
        maxMonthlyRecords: 5000,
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
      new Set([
        ...createdUserIds,
        ...dynOrgMembers.map((m) => m.userId),
      ]),
    );

    if (createdOrgIds.length > 0) {
      await db
        .delete(userVerificationRecords)
        .where(inArray(userVerificationRecords.organizationId, createdOrgIds));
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

  it('1. Super Admin registers Clinical Research Centre (CRC) & custom-prefix org, generates transactional server UIDs, and rejects client-forged UIDs', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Unconfigured email provider honestly reports FAILED + requiresConfiguration=true
    setEmailProviderForTest(null);

    const crcCode = `CRC-${runId.toUpperCase()}`;
    const crcAdminEmail = `crc-admin-${runId}@m2test.local`;
    crcAdminLoginId = `crc_lead_${runId}`;

    // Register Clinical Research Centre with approved prefix CRC + inline Team Admin + forged browser UID attempt (ignored)
    const crcRes = await superClient.post<{
      organization: Organization;
      primaryAdmin: {
        userId: string;
        loginId: string | null;
        assignedUid: string | null;
        email: string;
      };
      temporaryPassword?: string;
      notifications: {
        organization: RegistrationNotificationRecord | null;
        companyAdmin: RegistrationNotificationRecord | null;
      };
    }>('/organizations', {
      name: `Clinical Research Centre ${runId}`,
      code: crcCode,
      orgPrefix: 'CRC',
      orgUid: 'FAKE-999-M2', // Must never be trusted
      slug: `crc-${runId}`,
      contactEmail: `contact-crc-${runId}@m2test.local`,
      organizationType: 'research',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminName: 'CRC Primary Admin',
      initialAdminEmail: crcAdminEmail,
      initialAdminLoginId: crcAdminLoginId,
      issueTemporaryPassword: true,
    });

    crcOrgId = crcRes.data.organization.id;
    createdOrgIds.push(Number(crcOrgId));
    crcAdminUserId = Number(crcRes.data.primaryAdmin.userId);
    createdUserIds.push(crcAdminUserId);
    crcAdminCurrentPassword = crcRes.data.temporaryPassword ?? '';

    expect(crcRes.data.organization.orgPrefix).toBe('CRC');
    expect(crcRes.data.organization.orgUid).toBe('CRC-001-M2');
    expect(crcRes.data.organization.orgUid).not.toBe('FAKE-999-M2');
    expect(crcRes.data.primaryAdmin.assignedUid).toBe('CRC-002-M2');
    expect(crcRes.data.temporaryPassword).toBeTruthy();

    // Unconfigured provider recorded honest FAILED notification with requiresConfiguration=true
    expect(crcRes.data.notifications.organization?.status).toBe('FAILED');
    expect(
      crcRes.data.notifications.organization?.requiresConfiguration,
    ).toBe(true);
    expect(crcRes.data.notifications.companyAdmin?.status).toBe('FAILED');
    expect(
      crcRes.data.notifications.companyAdmin?.requiresConfiguration,
    ).toBe(true);

    // Ensure non-CRC organizations get their own approved prefix (e.g., KANO -> KANO-001-M2)
    const kanoRes = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string; assignedUid: string | null };
    }>('/organizations', {
      name: `Kano Field Hub ${runId}`,
      code: `KANO-${runId.toUpperCase()}`,
      orgPrefix: 'KANO',
      slug: `kano-${runId}`,
      contactEmail: `kano-${runId}@m2test.local`,
      organizationType: 'healthcare',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminName: 'Kano Admin',
      initialAdminEmail: `kano-admin-${runId}@m2test.local`,
      initialAdminLoginId: `kano_lead_${runId}`,
      issueTemporaryPassword: true,
    });
    kanoOrgId = kanoRes.data.organization.id;
    createdOrgIds.push(Number(kanoOrgId));
    createdUserIds.push(Number(kanoRes.data.primaryAdmin.userId));

    expect(kanoRes.data.organization.orgPrefix).toBe('KANO');
    expect(kanoRes.data.organization.orgUid).toBe('KANO-001-M2');
    expect(kanoRes.data.primaryAdmin.assignedUid).toBe('KANO-002-M2');

    // Activate subscription for Clinical Research Centre so Team Admin can register users
    const superOrgClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
      getOrganizationId: () => crcOrgId,
    });
    const initSub = await superOrgClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(planId),
      idempotencyKey: `rgb-sub-${runId}`,
    });
    await superOrgClient.post(
      `/org/payments/${initSub.data.payment.id}/verify`,
      { simulateOutcome: 'succeeded' },
    );
    await superClient.post(
      `/admin/subscriptions/${initSub.data.subscription.id}/approve`,
      { reason: 'Approved for RGB test suite' },
    );
  }, 25_000);

  it('2. Enforces temporary password change on first login, rejects expired temp credentials, and records onboarding lifecycle events', async () => {
    // Login with CSPRNG temporary password for CRC Admin
    const tempLogin = await loginWithScope(
      crcAdminLoginId,
      crcAdminCurrentPassword,
      'team_admin',
    );
    expect(tempLogin.data.principal.mustChangePassword).toBe(true);
    expect(tempLogin.data.principal.assignedUid).toBe('CRC-002-M2');

    const tempClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => tempLogin.data.token,
      getOrganizationId: () => crcOrgId,
    });

    // Protected routes must block until password is changed
    await expect(tempClient.get('/org/users')).rejects.toMatchObject({
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });

    // Updating password unlocks protected access cleanly without invalidating session
    const nextAdminPassword = 'CRC#ChangedAdmin2026!';
    const changed = await tempClient.post<{
      changed: boolean;
      revokedOtherSessions: number;
    }>('/auth/change-password', {
      currentPassword: crcAdminCurrentPassword,
      newPassword: nextAdminPassword,
    });
    expect(changed.data.changed).toBe(true);
    crcAdminCurrentPassword = nextAdminPassword;

    const sessionAfter = await tempClient.get<{
      principal: { mustChangePassword?: boolean };
    }>('/auth/session');
    expect(sessionAfter.data.principal.mustChangePassword).toBe(false);

    // Now /org/users succeeds
    const listAfterChange = await tempClient.get<{ items: unknown[] }>(
      '/org/users',
    );
    expect(listAfterChange.data.items.length).toBeGreaterThanOrEqual(1);

    // Check Registration Notification Engine recorded login.first_succeeded & password.changed_after_initial
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const notifRes = await superClient.get<{
      items: RegistrationNotificationRecord[];
      isEmailProviderConfigured: boolean;
    }>(`/admin/notifications/registration?organizationId=${crcOrgId}`);
    const eventTypes = notifRes.data.items.map((n) => n.eventType);
    expect(eventTypes).toContain('org.registered');
    expect(eventTypes).toContain('company_admin.created');
    expect(eventTypes).toContain('login.first_succeeded');
    expect(eventTypes).toContain('password.changed_after_initial');
    expect(notifRes.data.isEmailProviderConfigured).toBe(false);

    // Resend failed org notification using a configured mock provider and verify NO permanent passwords leak
    const sentMessages: OutgoingEmailMessage[] = [];
    const mockProvider: EmailProviderInterface = {
      providerCode: 'mock_smtp',
      isConfigured: () => true,
      async sendEmail(msg) {
        sentMessages.push(msg);
        return {
          delivered: true,
          providerCode: 'mock_smtp',
          providerMessageId: `mock-${Date.now()}`,
          requiresConfiguration: false,
          errorMessage: null,
        };
      },
    };
    setEmailProviderForTest(mockProvider);
    try {
      const failedNotif = notifRes.data.items.find(
        (n) => n.status === 'FAILED',
      );
      expect(failedNotif).toBeTruthy();

      const retried = await superClient.post<{
        notification: RegistrationNotificationRecord;
      }>(`/admin/notifications/registration/${failedNotif!.id}/resend`, {});
      expect(retried.data.notification.status).toBe('SENT');
      expect(retried.data.notification.attemptCount).toBeGreaterThanOrEqual(2);
      expect(sentMessages.length).toBe(1);
      expect(sentMessages[0].textBody).not.toContain(crcAdminCurrentPassword);
      expect(sentMessages[0].textBody).not.toContain(basePassword);
    } finally {
      setEmailProviderForTest(null);
    }

    // Expired temporary password must fail login and record activation.failed_or_expired EXPIRED notification
    expiredTempLoginId = `expired_tmp_${runId}`;
    const expiredPassHash = await hashPassword(basePassword);
    const expiredUser = await createLocalUserWithCredentials({
      loginId: expiredTempLoginId,
      email: `expired-tmp-${runId}@m2test.local`,
      displayName: 'Expired Temp User',
      platformRole: 'org_user',
      passwordHash: expiredPassHash,
    });
    expiredTempUserId = expiredUser.id;
    createdUserIds.push(expiredTempUserId);

    await db
      .update(userCredentials)
      .set({
        mustChangePassword: true,
        tempPasswordExpiresAt: new Date(Date.now() - 3_600_000),
      })
      .where(eq(userCredentials.userId, expiredTempUserId));

    await expect(
      loginWithScope(expiredTempLoginId, basePassword),
    ).rejects.toMatchObject({ status: 401, code: 'SESSION_EXPIRED' });

    const [expiredLog] = await db
      .select()
      .from(registrationNotifications)
      .where(
        and(
          eq(registrationNotifications.userId, expiredTempUserId),
          eq(registrationNotifications.eventType, 'activation.failed_or_expired'),
        ),
      )
      .limit(1);
    expect(expiredLog?.status).toBe('EXPIRED');
  }, 25_000);

  it('3. Company Admin generates concurrent collision-free sequential UIDs (CRC-003..005-M2), manages single-use/expiring invites, and upholds tenant isolation', async () => {
    const sentEmails: OutgoingEmailMessage[] = [];
    setEmailProviderForTest({
      providerCode: 'mock_smtp',
      isConfigured: () => true,
      async sendEmail(msg) {
        sentEmails.push(msg);
        return {
          delivered: true,
          providerCode: 'mock_smtp',
          providerMessageId: `mock-${sentEmails.length}`,
          requiresConfiguration: false,
          errorMessage: null,
        };
      },
    });

    try {
      const taLogin = await loginWithScope(
        crcAdminLoginId,
        crcAdminCurrentPassword,
        'team_admin',
      );
      const taClient = new M2ApiClient({
        baseUrl,
        getAccessToken: () => taLogin.data.token,
        getOrganizationId: () => crcOrgId,
      });

      // Concurrent registrations must yield distinct sequential UIDs: CRC-003-M2, CRC-004-M2, CRC-005-M2
      const [u1, u2, u3] = await Promise.all([
        taClient.post<OrganizationMemberRecord & { temporaryPassword?: string }>(
          '/org/users',
          {
            loginId: `crc_user1_${runId}`,
            email: `crc-user1-${runId}@m2test.local`,
            displayName: 'CRC User 1',
            issueTemporaryPassword: true,
            memberRole: 'org_user',
            initialPermissions: ['validation:view', 'collect:view'],
          },
        ),
        taClient.post<OrganizationMemberRecord & { temporaryPassword?: string }>(
          '/org/users',
          {
            loginId: `crc_user2_${runId}`,
            email: `crc-user2-${runId}@m2test.local`,
            displayName: 'CRC User 2',
            issueTemporaryPassword: true,
            memberRole: 'org_user',
            initialPermissions: ['validation:view'],
          },
        ),
        taClient.post<OrganizationMemberRecord & { temporaryPassword?: string }>(
          '/org/users',
          {
            loginId: `crc_user3_${runId}`,
            email: `crc-user3-${runId}@m2test.local`,
            displayName: 'CRC User 3',
            issueTemporaryPassword: true,
            memberRole: 'org_user',
            initialPermissions: ['validation:view'],
          },
        ),
      ]);

      crcUserAId = Number(u1.data.userId);
      crcUserBId = Number(u2.data.userId);
      createdUserIds.push(crcUserAId, crcUserBId, Number(u3.data.userId));

      const allocatedUids = [
        u1.data.assignedUid,
        u2.data.assignedUid,
        u3.data.assignedUid,
      ].sort();
      expect(allocatedUids).toEqual(['CRC-003-M2', 'CRC-004-M2', 'CRC-005-M2']);
      expect(new Set(allocatedUids).size).toBe(3);

      // Update crcUserA password via temp password change so crcUserA has full access for Geo-Biometric tests
      crcUserALoginId = u1.data.loginId ?? '';
      const tempU1Login = await loginWithScope(
        crcUserALoginId,
        u1.data.temporaryPassword!,
        'user',
      );
      const u1Client = new M2ApiClient({
        baseUrl,
        getAccessToken: () => tempU1Login.data.token,
        getOrganizationId: () => crcOrgId,
      });
      crcUserAPassword = 'CrcFieldUser#2026!';
      await u1Client.post('/auth/change-password', {
        currentPassword: u1.data.temporaryPassword!,
        newPassword: crcUserAPassword,
      });

      // Single-use & resend invitation workflow
      const inviteCreate = await taClient.post<{
        invitation: UserInvitationRecord;
        rawInviteToken: string;
        notification?: RegistrationNotificationRecord;
      }>('/org/invites', {
        email: `crc-invitee-${runId}@m2test.local`,
        displayName: 'Invited Field Analyst',
        invitedRole: 'org_user',
        initialPermissions: ['validation:view'],
      });
      expect(inviteCreate.data.invitation.assignedUid).toBe('CRC-006-M2');
      expect(inviteCreate.data.notification?.status).toBe('SENT');

      // Resending generates a new single-use token, increments resendCount, and invalidates old token
      const inviteResend = await taClient.post<{
        invitation: UserInvitationRecord;
        rawInviteToken: string;
      }>(`/org/invites/${inviteCreate.data.invitation.id}/resend`, {
        expiresInHours: 48,
      });
      expect(inviteResend.data.invitation.resendCount).toBe(1);
      expect(inviteResend.data.rawInviteToken).not.toBe(
        inviteCreate.data.rawInviteToken,
      );

      // Old token rejected after resend rotation
      const anonClient = new M2ApiClient({ baseUrl });
      await expect(
        anonClient.post('/auth/invitations/accept', {
          token: inviteCreate.data.rawInviteToken,
          password: basePassword,
        }),
      ).rejects.toMatchObject({ status: 404 });

      // New token activates account once and cannot be reused
      const accepted = await anonClient.post<{
        member: OrganizationMemberRecord;
      }>('/auth/invitations/accept', {
        token: inviteResend.data.rawInviteToken,
        password: 'InvitedUser#Strong2026',
      });
      expect(accepted.data.member.assignedUid).toBe('CRC-006-M2');
      createdUserIds.push(Number(accepted.data.member.userId));

      await expect(
        anonClient.post('/auth/invitations/accept', {
          token: inviteResend.data.rawInviteToken,
          password: 'InvitedUser#Strong2026',
        }),
      ).rejects.toMatchObject({ status: 409 });

      // Team Admin cannot view or manage Kano organization notifications or create Super Admin
      await expect(
        taClient.post('/org/users', {
          loginId: `illegal_sa_${runId}`,
          password: basePassword,
          memberRole: 'super_admin',
        }),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

      const taTryingKano = new M2ApiClient({
        baseUrl,
        getAccessToken: () => taLogin.data.token,
        getOrganizationId: () => kanoOrgId,
      });
      await expect(
        taTryingKano.get('/org/notifications/registration'),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

      // Ensure no plaintext permanent password was ever placed in sent email bodies
      for (const email of sentEmails) {
        expect(email.textBody).not.toContain(crcUserAPassword);
        expect(email.textBody).not.toContain(crcAdminCurrentPassword);
      }
    } finally {
      setEmailProviderForTest(null);
    }
  }, 25_000);

  it('4. Face Capture & GPS Authorization enforce consent, encrypt stored records at rest, report NOT VERIFIED honestly, isolate RBAC, and purge expired retention', async () => {
    const u1Login = await loginWithScope(
      crcUserALoginId,
      crcUserAPassword,
      'user',
    );
    const u1Client = new M2ApiClient({
      baseUrl,
      getAccessToken: () => u1Login.data.token,
      getOrganizationId: () => crcOrgId,
    });

    // Reject capture without explicit user consent
    await expect(
      u1Client.post('/org/verification/capture', {
        consentGranted: false,
        faceCaptureDataUrl: sampleFaceDataUrl,
        gpsLatitude: 12.0022,
        gpsLongitude: 8.5919,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Save authorized Face Capture (FACE_CAPTURE_ONLY) + live GPS coordinates
    const saved = await u1Client.post<{ record: UserVerificationRecordSummary }>(
      '/org/verification/capture',
      {
        consentGranted: true,
        consentTimestamp: new Date().toISOString(),
        faceCaptureDataUrl: sampleFaceDataUrl,
        gpsLatitude: 12.0022,
        gpsLongitude: 8.5919,
        gpsAccuracyMeters: 14.5,
        gpsCaptureTimestamp: new Date().toISOString(),
      },
    );

    expect(saved.data.record.faceCaptureStatus).toBe('FACE_CAPTURE_ONLY');
    expect(saved.data.record.verificationStatus).toBe('NOT_VERIFIED');
    expect(saved.data.record.verificationNote).toContain('FACE CAPTURE ONLY');
    expect(saved.data.record.gpsLatitude).toBeCloseTo(12.0022, 4);
    expect(saved.data.record.gpsLongitude).toBeCloseTo(8.5919, 4);
    expect(saved.data.record.consentGranted).toBe(true);

    // Verify encrypted payload in DB is NOT stored as raw plaintext coordinates/image
    const [dbRow] = await db
      .select()
      .from(userVerificationRecords)
      .where(
        and(
          eq(userVerificationRecords.organizationId, Number(crcOrgId)),
          eq(userVerificationRecords.userId, crcUserAId),
        ),
      )
      .limit(1);

    expect(dbRow).toBeTruthy();
    expect(dbRow.faceCaptureEncryptedPayload?.startsWith('v1:')).toBe(true);
    expect(dbRow.faceCaptureEncryptedPayload).not.toContain('data:image/png');
    expect(dbRow.gpsLatitudeEncrypted?.startsWith('v1:')).toBe(true);
    expect(dbRow.gpsLatitudeEncrypted).not.toContain('12.0022');
    expect(dbRow.gpsLongitudeEncrypted?.startsWith('v1:')).toBe(true);
    expect(dbRow.gpsLongitudeEncrypted).not.toContain('8.5919');

    // RBAC isolation: Standard user cannot list org verification records or read another user's record
    await expect(
      u1Client.get('/org/verification/records'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      u1Client.get(`/org/verification/records/${crcUserBId}`),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // CRC Team Admin CAN inspect verification summary in their org, Kano Team Admin CANNOT
    const taLogin = await loginWithScope(
      crcAdminLoginId,
      crcAdminCurrentPassword,
      'team_admin',
    );
    const taClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => taLogin.data.token,
      getOrganizationId: () => crcOrgId,
    });
    const orgRecords = await taClient.get<{
      items: UserVerificationRecordSummary[];
    }>('/org/verification/records');
    expect(
      orgRecords.data.items.some(
        (r) =>
          Number(r.userId) === crcUserAId &&
          r.faceCaptureStatus === 'FACE_CAPTURE_ONLY' &&
          r.verificationStatus === 'NOT_VERIFIED',
      ),
    ).toBe(true);

    const taCrossTenant = new M2ApiClient({
      baseUrl,
      getAccessToken: () => taLogin.data.token,
      getOrganizationId: () => kanoOrgId,
    });
    await expect(
      taCrossTenant.get('/org/verification/records'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Owner deletion clears stored face & GPS fields
    const deleted = await u1Client.delete<{ deleted: boolean }>(
      '/org/verification/me',
    );
    expect(deleted.data.deleted).toBe(true);

    const afterDelete = await u1Client.get<{
      record: UserVerificationRecordSummary | null;
    }>('/org/verification/me');
    expect(afterDelete.data.record?.hasFaceCapture).toBe(false);
    expect(afterDelete.data.record?.gpsLatitude).toBeNull();
    expect(afterDelete.data.record?.deletedAt).toBeTruthy();

    // Re-capture and test retention purge clears expired verification rows
    await u1Client.post('/org/verification/capture', {
      consentGranted: true,
      gpsLatitude: 9.0765,
      gpsLongitude: 7.3986,
    });
    await db
      .update(userVerificationRecords)
      .set({ retentionExpiresAt: new Date(Date.now() - 60_000) })
      .where(
        and(
          eq(userVerificationRecords.organizationId, Number(crcOrgId)),
          eq(userVerificationRecords.userId, crcUserAId),
        ),
      );

    const purgedCount = await purgeExpiredVerificationRecords(new Date());
    expect(purgedCount).toBeGreaterThanOrEqual(1);

    const afterPurge = await u1Client.get<{
      record: UserVerificationRecordSummary | null;
    }>('/org/verification/me');
    expect(afterPurge.data.record?.gpsLatitude).toBeNull();
    expect(afterPurge.data.record?.deletedAt).toBeTruthy();
  }, 25_000);
});
