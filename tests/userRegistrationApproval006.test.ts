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
  lgaBoundaries,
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
  userRegistrationRequests,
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
  setEmailProviderForTest,
  type OutgoingEmailMessage,
} from '../src/server/services/registrationNotificationService.ts';
import { PERMANENT_USER_UID_EMAIL_SENTENCE } from '../src/server/services/userRegistrationService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  ApiSuccessResponse,
  PaginatedResult,
} from '../src/shared/types/common.ts';
import type {
  ApproveUserRegistrationResult,
  Organization,
  PersonnelProfileBundle,
  PublicRegistrationOrganizationInfo,
  PublicUserRegistrationConfirmation,
  UserRegistrationRequestRecord,
  UserRegistrationSummaryCounts,
} from '../src/shared/types/tenant.ts';

describe('M2R-USER-REGISTRATION-APPROVAL-006: User Self-Registration, Admin Approval, Auto UID Credentials & Profile Hardening', () => {
  const runId = crypto.randomBytes(3).toString('hex');
  const runUpper = runId.toUpperCase();
  const basePassword = 'M2Reg006#Strong2026';

  const superLoginId = `super_reg6_${runId}`;
  const superEmail = `reg6-super-${runId}@m2test.local`;
  const polyLgaCode = 'NG-LA-IKEJA';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  let createdPlanId = 0;
  let orgASubId = 0;
  let insertedTestBoundary = false;

  let superUserId = 0;
  let superToken = '';

  let orgAId = '';
  let orgAUid = '';
  let orgACode = '';
  let orgAEmail = '';
  let orgAToken = '';

  let orgBId = '';
  let orgBUid = '';
  let orgBEmail = '';
  let orgBToken = '';

  let orgSuspendedUid = '';
  let orgSuspendedId = 0;

  let server: http.Server;
  let baseUrl = '';

  const sentEmails: OutgoingEmailMessage[] = [];

  async function postLogin(input: {
    identifier: string;
    password: string;
    accessScope?: 'super_admin' | 'team_admin' | 'user';
    loginStage?: 'first_login' | 'regular';
  }) {
    const anon = new M2ApiClient({ baseUrl });
    return anon.post<{
      token: string;
      principal: {
        userId: string;
        assignedUid?: string | null;
        email: string;
        platformRole: string;
        mustChangePassword?: boolean;
        optionalPasswordChange?: boolean;
      };
    }>('/auth/login', input);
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
        webhookSecret: `m2_reg6_${runId}`,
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

    setEmailProviderForTest({
      providerCode: 'test_capture',
      isConfigured: () => true,
      sendEmail: async (msg) => {
        sentEmails.push(msg);
        return {
          delivered: true,
          providerCode: 'test_capture',
          providerMessageId: `test-msg-${sentEmails.length}`,
          requiresConfiguration: false,
          errorMessage: null,
        };
      },
    });

    const pwdHash = await hashPassword(basePassword);
    const sUser = await createLocalUserWithCredentials({
      loginId: superLoginId,
      email: superEmail,
      displayName: 'Reg6 Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superUserId = sUser.id;
    createdUserIds.push(superUserId);

    const superLogin = await postLogin({
      identifier: superLoginId,
      password: basePassword,
      accessScope: 'super_admin',
    });
    superToken = superLogin.data.token;

    const [existingBoundary] = await db
      .select({ id: lgaBoundaries.id })
      .from(lgaBoundaries)
      .where(eq(lgaBoundaries.lgaCode, polyLgaCode))
      .limit(1);

    if (!existingBoundary) {
      await db.insert(lgaBoundaries).values({
        lgaCode: polyLgaCode,
        stateCode: 'LA',
        stateName: 'Lagos',
        lgaName: 'Ikeja',
        lgaNormalized: 'ikeja',
        geometryType: 'Polygon',
        coordinatesJson: [
          [
            [3.32, 6.58],
            [3.38, 6.58],
            [3.38, 6.64],
            [3.32, 6.64],
            [3.32, 6.58],
          ],
        ],
        boundingBox: [6.58, 6.64, 3.32, 3.38],
        vertexCount: 5,
        sourceName: 'test-fixture-boundary',
        boundaryReference: `ref-reg6-${runId}`,
        status: 'ACTIVE',
        importedByUserId: superUserId,
      });
      insertedTestBoundary = true;
    }

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    const [plan] = await db
      .insert(subscriptionPlans)
      .values({
        code: `REG6PLAN-${runUpper}`,
        name: `Reg6 Plan ${runUpper}`,
        priceCents: 10000,
        currency: 'USD',
        durationType: 'monthly',
        durationDays: 30,
        maxUsers: 4,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['csv', 'pdf'],
          maxMonthlyRecords: null,
        },
        isActive: true,
        createdByUserId: superUserId,
      })
      .returning();
    createdPlanId = plan.id;

    orgAEmail = `reg6-orga-${runId}@m2test.local`;
    orgACode = `REG6A-${runUpper}`;
    const resA = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `Reg6 Org Alpha ${runId}`,
      code: orgACode,
      orgPrefix: `R6A${runUpper.slice(0, 3)}`,
      contactEmail: orgAEmail,
      assignedWorkLgaCode: polyLgaCode,
      requireBoundaryConfigured: true,
    });
    orgAId = resA.data.organization.id;
    orgAUid = resA.data.organization.orgUid ?? '';
    createdOrgIds.push(Number(orgAId));
    createdUserIds.push(Number(resA.data.primaryAdmin.userId));

    const now = new Date();
    const [subA] = await db
      .insert(organizationSubscriptions)
      .values({
        organizationId: Number(orgAId),
        planId: createdPlanId,
        status: 'ACTIVE',
        startsAt: now,
        expiresAt: new Date(now.getTime() + 30 * 86400 * 1000),
        approvedAt: now,
      })
      .returning();
    orgASubId = subA.id;
    await db
      .update(organizations)
      .set({ subscriptionStatus: 'verified_active', seatLimit: 4 })
      .where(eq(organizations.id, Number(orgAId)));

    // Org A Admin logs in directly with Organization UID + password
    const orgALogin = await postLogin({
      identifier: orgAUid,
      password: resA.data.initialPassword ?? '',
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    orgAToken = orgALogin.data.token;

    orgBEmail = `reg6-orgb-${runId}@m2test.local`;
    const resB = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `Reg6 Org Beta ${runId}`,
      code: `REG6B-${runUpper}`,
      orgPrefix: `R6B${runUpper.slice(0, 3)}`,
      contactEmail: orgBEmail,
      assignedWorkLgaCode: polyLgaCode,
      requireBoundaryConfigured: true,
    });
    orgBId = resB.data.organization.id;
    orgBUid = resB.data.organization.orgUid ?? '';
    createdOrgIds.push(Number(orgBId));
    createdUserIds.push(Number(resB.data.primaryAdmin.userId));

    await db.insert(organizationSubscriptions).values({
      organizationId: Number(orgBId),
      planId: createdPlanId,
      status: 'ACTIVE',
      startsAt: now,
      expiresAt: new Date(now.getTime() + 30 * 86400 * 1000),
      approvedAt: now,
    });

    const orgBLogin = await postLogin({
      identifier: orgBUid,
      password: resB.data.initialPassword ?? '',
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    orgBToken = orgBLogin.data.token;

    const resSusp = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
    }>('/organizations', {
      name: `Reg6 Suspended ${runId}`,
      code: `REG6S-${runUpper}`,
      orgPrefix: `R6S${runUpper.slice(0, 3)}`,
      contactEmail: `reg6-orgs-${runId}@m2test.local`,
      assignedWorkLgaCode: polyLgaCode,
      requireBoundaryConfigured: true,
    });
    orgSuspendedId = Number(resSusp.data.organization.id);
    orgSuspendedUid = resSusp.data.organization.orgUid ?? '';
    createdOrgIds.push(orgSuspendedId);
    createdUserIds.push(Number(resSusp.data.primaryAdmin.userId));
    await superClient.patch(`/organizations/${orgSuspendedId}/status`, {
      status: 'SUSPENDED',
      reason: 'Registration block check',
    });
  }, 30_000);

  afterAll(async () => {
    setEmailProviderForTest(null);

    if (createdOrgIds.length > 0) {
      const regUsers = await db
        .select({ createdUserId: userRegistrationRequests.createdUserId })
        .from(userRegistrationRequests)
        .where(inArray(userRegistrationRequests.organizationId, createdOrgIds));
      for (const r of regUsers) {
        if (r.createdUserId) createdUserIds.push(r.createdUserId);
      }
      const dynMembers = await db
        .select({ userId: organizationMemberships.userId })
        .from(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      for (const m of dynMembers) {
        createdUserIds.push(m.userId);
      }
    }

    const allUserIds = Array.from(new Set(createdUserIds));

    if (createdOrgIds.length > 0) {
      await db
        .delete(userRegistrationRequests)
        .where(inArray(userRegistrationRequests.organizationId, createdOrgIds));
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
        .delete(organizationMemberPermissions)
        .where(inArray(organizationMemberPermissions.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds));
    }

    if (allUserIds.length > 0) {
      await db
        .delete(personnelProfiles)
        .where(inArray(personnelProfiles.userId, allUserIds));
      await db
        .delete(registrationNotifications)
        .where(inArray(registrationNotifications.userId, allUserIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, allUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, allUserIds));
      await db
        .delete(passwordResetTokens)
        .where(inArray(passwordResetTokens.userId, allUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, allUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, allUserIds));
    }

    if (createdOrgIds.length > 0) {
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }

    if (allUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, allUserIds));
    }

    if (createdPlanId > 0) {
      await db
        .delete(subscriptionPlans)
        .where(eq(subscriptionPlans.id, createdPlanId));
    }

    if (insertedTestBoundary) {
      await db
        .delete(lgaBoundaries)
        .where(eq(lgaBoundaries.lgaCode, polyLgaCode));
    }

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. resolves authorized active organization link publicly while blocking unknown or suspended organizations', async () => {
    const anon = new M2ApiClient({ baseUrl });

    const byUid = await anon.get<{
      organization: PublicRegistrationOrganizationInfo;
    }>(`/auth/user-registration/organization?org=${encodeURIComponent(orgAUid)}`);
    expect(byUid.data.organization.organizationName).toContain('Reg6 Org Alpha');
    expect(byUid.data.organization.organizationUid).toBe(orgAUid);
    expect(byUid.data.organization.status).toBe('ACTIVE');
    // Must never leak internal numeric DB IDs
    expect(
      (byUid.data.organization as unknown as Record<string, unknown>).id,
    ).toBeUndefined();

    const byCode = await anon.get<{
      organization: PublicRegistrationOrganizationInfo;
    }>(
      `/auth/user-registration/organization?org=${encodeURIComponent(orgACode.toLowerCase())}`,
    );
    expect(byCode.data.organization.organizationUid).toBe(orgAUid);

    await expect(
      anon.get('/auth/user-registration/organization?org=DOES-NOT-EXIST-999'),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      anon.get(
        `/auth/user-registration/organization?org=${encodeURIComponent(orgSuspendedUid)}`,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('2. validates 3-field submission, creates NO user account on submit, and prevents duplicate or conflicting registrations', async () => {
    const anon = new M2ApiClient({ baseUrl });
    const applicant1Email = `applicant1-${runId}@m2test.local`;

    // Invalid inputs
    await expect(
      anon.post('/auth/user-registration', {
        org: orgAUid,
        fullName: 'A',
        email: 'not-an-email',
        phoneNumber: '123',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Unauthorized extra fields (strict schema prevents tampering)
    await expect(
      anon.post('/auth/user-registration', {
        org: orgAUid,
        fullName: 'Tamper User',
        email: `tamper-${runId}@m2test.local`,
        phoneNumber: '+234 800 555 1212',
        organizationId: orgBId,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Valid submission
    const submitted = await anon.post<{
      registration: PublicUserRegistrationConfirmation;
    }>('/auth/user-registration', {
      org: orgAUid,
      fullName: 'Amina Bello',
      email: applicant1Email,
      phoneNumber: '+234 803 555 0144',
    });

    expect(submitted.data.registration.requestReference).toMatch(/^REG-/);
    expect(submitted.data.registration.status).toBe('PENDING');
    expect(submitted.data.registration.organizationUid).toBe(orgAUid);
    expect(
      (submitted.data.registration as unknown as Record<string, unknown>).id,
    ).toBeUndefined();

    // Verify NO user account was created yet
    const [preApprovalUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, applicant1Email))
      .limit(1);
    expect(preApprovalUser).toBeUndefined();

    // Duplicate PENDING request for same org & email rejected
    await expect(
      anon.post('/auth/user-registration', {
        org: orgAUid,
        fullName: 'Amina Bello',
        email: applicant1Email,
        phoneNumber: '+234 803 555 0144',
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Existing user email (Org A admin) rejected as conflicting account
    await expect(
      anon.post('/auth/user-registration', {
        org: orgAUid,
        fullName: 'Existing Admin',
        email: orgAEmail,
        phoneNumber: '+234 803 555 0199',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('3 & 4. enforces tenant isolation, allows viewing and rejecting requests without creating accounts', async () => {
    const anon = new M2ApiClient({ baseUrl });
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgAToken,
      getOrganizationId: () => orgAId,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgBToken,
      getOrganizationId: () => orgBId,
    });
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    const rejectEmail = `reject-${runId}@m2test.local`;
    await anon.post('/auth/user-registration', {
      org: orgAUid,
      fullName: 'Chidi Okafor',
      email: rejectEmail,
      phoneNumber: '+234 802 111 2233',
    });

    const listA = await adminAClient.get<
      PaginatedResult<UserRegistrationRequestRecord> & {
        summary: UserRegistrationSummaryCounts;
      }
    >('/org/registrations?status=PENDING');

    expect(listA.data.summary.pending).toBeGreaterThanOrEqual(2);
    const chidiReq = listA.data.items.find((r) => r.email === rejectEmail);
    expect(chidiReq).toBeDefined();

    // Org B Admin cannot inspect or manage Org A requests
    const listB = await adminBClient.get<
      PaginatedResult<UserRegistrationRequestRecord>
    >('/org/registrations');
    expect(listB.data.items.some((r) => r.email === rejectEmail)).toBe(false);

    await expect(
      adminBClient.get(`/org/registrations/${chidiReq!.id}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      adminBClient.post(`/org/registrations/${chidiReq!.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      adminBClient.post(`/org/registrations/${chidiReq!.id}/reject`, {
        reason: 'Cross-tenant attempt',
      }),
    ).rejects.toMatchObject({ status: 404 });

    // Super Admin oversight works
    const superList = await superClient.get<
      PaginatedResult<UserRegistrationRequestRecord>
    >(`/admin/registrations?organizationId=${orgAId}`);
    expect(superList.data.items.some((r) => r.email === rejectEmail)).toBe(true);

    // Org A Admin views & rejects Chidi's request
    const detail = await adminAClient.get<{
      request: UserRegistrationRequestRecord;
    }>(`/org/registrations/${chidiReq!.id}`);
    expect(detail.data.request.fullName).toBe('Chidi Okafor');

    const rejected = await adminAClient.post<{
      request: UserRegistrationRequestRecord;
    }>(`/org/registrations/${chidiReq!.id}/reject`, {
      reason: 'Outside assigned field cohort',
    });
    expect(rejected.data.request.status).toBe('REJECTED');
    expect(rejected.data.request.rejectionReason).toBe(
      'Outside assigned field cohort',
    );

    // Verify NO user created and duplicate reject/approve returns 409
    const [rejectedUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, rejectEmail))
      .limit(1);
    expect(rejectedUser).toBeUndefined();

    await expect(
      adminAClient.post(`/org/registrations/${chidiReq!.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('5, 6, 7 & 8. approves atomically, sends exact welcome email, enforces UID-only login, supports optional password change & hardened profile photo upload', async () => {
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => orgAToken,
      getOrganizationId: () => orgAId,
    });
    const applicant1Email = `applicant1-${runId}@m2test.local`;

    const listA = await adminAClient.get<
      PaginatedResult<UserRegistrationRequestRecord>
    >('/org/registrations?status=PENDING');
    const aminaReq = listA.data.items.find((r) => r.email === applicant1Email);
    expect(aminaReq).toBeDefined();

    sentEmails.length = 0;

    // Concurrent approval attempt — exactly one succeeds (201) and the other gets 409
    const [r1, r2] = await Promise.allSettled([
      adminAClient.post<ApproveUserRegistrationResult>(
        `/org/registrations/${aminaReq!.id}/approve`,
        {},
      ),
      adminAClient.post<ApproveUserRegistrationResult>(
        `/org/registrations/${aminaReq!.id}/approve`,
        {},
      ),
    ]);

    const fulfilled = [r1, r2].filter(
      (
        r,
      ): r is PromiseFulfilledResult<
        ApiSuccessResponse<ApproveUserRegistrationResult>
      > => r.status === 'fulfilled',
    );
    const rejected = [r1, r2].filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect((rejected[0].reason as { status: number }).status).toBe(409);

    const approval = fulfilled[0].value.data;
    const assignedUid = approval.credentials.assignedUid;
    const initialPassword = approval.credentials.initialPassword;

    expect(assignedUid).toMatch(/^R6A[A-Z0-9]+-\d{3}-M2$/);
    expect(initialPassword).toBe('123456');
    expect(approval.request.status).toBe('APPROVED');
    expect(approval.request.assignedUid).toBe(assignedUid);
    expect(approval.member.memberRole).toBe('org_user');
    expect(approval.member.accountStatus).toBe('active');
    expect(approval.notification.status).toBe('SENT');

    // Verify email payload content & mandatory sentence
    expect(sentEmails.length).toBe(1);
    const welcomeEmail = sentEmails[0];
    expect(welcomeEmail.to).toBe(applicant1Email);
    expect(welcomeEmail.textBody).toContain('Reg6 Org Alpha');
    expect(welcomeEmail.textBody).toContain(assignedUid);
    expect(welcomeEmail.textBody).toContain(initialPassword);
    expect(welcomeEmail.textBody).toContain('/login');
    expect(welcomeEmail.textBody).toContain(PERMANENT_USER_UID_EMAIL_SENTENCE);

    // Verify plaintext password NEVER appears in DB tables or audit logs
    const [dbRequest] = await db
      .select()
      .from(userRegistrationRequests)
      .where(eq(userRegistrationRequests.id, Number(aminaReq!.id)));
    expect(JSON.stringify(dbRequest)).not.toContain(initialPassword);

    const [dbNotif] = await db
      .select()
      .from(registrationNotifications)
      .where(eq(registrationNotifications.id, Number(approval.notification.id)));
    expect(JSON.stringify(dbNotif)).not.toContain(initialPassword);

    const orgAudits = await db
      .select()
      .from(organizationAuditEvents)
      .where(eq(organizationAuditEvents.organizationId, Number(orgAId)));
    expect(JSON.stringify(orgAudits)).not.toContain(initialPassword);

    // Email login MUST be rejected for approved self-registered user
    await expect(
      postLogin({
        identifier: applicant1Email,
        password: initialPassword,
        accessScope: 'user',
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      postLogin({
        identifier: applicant1Email,
        password: initialPassword,
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Login using User UID + initial password succeeds without email
    const firstUserLogin = await postLogin({
      identifier: assignedUid,
      password: initialPassword,
      accessScope: 'user',
    });
    expect(firstUserLogin.data.principal.assignedUid).toBe(assignedUid);
    expect(firstUserLogin.data.principal.mustChangePassword).toBe(false);
    expect(firstUserLogin.data.principal.optionalPasswordChange).toBe(true);

    const userClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => firstUserLogin.data.token,
      getOrganizationId: () => orgAId,
    });

    // Continue Without Changing keeps initial password valid and clears prompt
    await userClient.post('/auth/first-login/continue', {});
    const secondLogin = await postLogin({
      identifier: assignedUid,
      password: initialPassword,
      accessScope: 'user',
    });
    expect(secondLogin.data.principal.optionalPasswordChange).toBe(false);

    // User cannot access Org Admin registration management endpoints
    await expect(
      new M2ApiClient({
        baseUrl,
        getAccessToken: () => secondLogin.data.token,
        getOrganizationId: () => orgAId,
      }).get('/org/registrations'),
    ).rejects.toMatchObject({ status: 403 });

    // User profile: Full Name & Phone pre-populated, editable; Photo upload hardened
    const userAuthedClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => secondLogin.data.token,
      getOrganizationId: () => orgAId,
    });
    const myProfile =
      await userAuthedClient.get<PersonnelProfileBundle>('/personnel/me');
    expect(myProfile.data.assignedUid).toBe(assignedUid);
    expect(myProfile.data.email).toBe(applicant1Email);
    expect(myProfile.data.primaryPhone).toBe('+234 803 555 0144');

    // Forged PNG magic bytes rejected
    const fakePng = Buffer.from('MZ_NOT_REALLY_A_PNG_EXECUTABLE_12345').toString(
      'base64',
    );
    await expect(
      userAuthedClient.put('/personnel/me', {
        avatarDataUrl: `data:image/png;base64,${fakePng}`,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Attempting to mutate email or assignedUid rejected
    await expect(
      userAuthedClient.put('/personnel/me', {
        email: `hijack-${runId}@m2test.local`,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Valid PNG magic bytes accepted along with name & phone update
    const validPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      crypto.randomBytes(64),
    ]).toString('base64');

    const updatedProfile = await userAuthedClient.put<PersonnelProfileBundle>(
      '/personnel/me',
      {
        displayName: 'Amina Bello-Updated',
        primaryPhone: '+234 803 555 9999',
        avatarDataUrl: `data:image/png;base64,${validPng}`,
      },
    );
    expect(updatedProfile.data.displayName).toBe('Amina Bello-Updated');
    expect(updatedProfile.data.primaryPhone).toBe('+234 803 555 9999');
    expect(updatedProfile.data.assignedUid).toBe(assignedUid);
    expect(updatedProfile.data.email).toBe(applicant1Email);

    // Voluntary password change works and preserves permanent User UID
    const voluntaryNewPassword = 'AminaNewPass#2026Strong';
    await userAuthedClient.post('/auth/change-password', {
      currentPassword: initialPassword,
      newPassword: voluntaryNewPassword,
    });

    const postChangeLogin = await postLogin({
      identifier: assignedUid,
      password: voluntaryNewPassword,
      accessScope: 'user',
    });
    expect(postChangeLogin.data.principal.assignedUid).toBe(assignedUid);

    // Honest unconfigured email handling + safe Retry Email without duplicate user
    const anon = new M2ApiClient({ baseUrl });
    const unconfEmail = `unconf-${runId}@m2test.local`;
    await anon.post('/auth/user-registration', {
      org: orgAUid,
      fullName: 'Musa Danjuma',
      email: unconfEmail,
      phoneNumber: '+234 809 333 4444',
    });

    const listPending2 = await adminAClient.get<
      PaginatedResult<UserRegistrationRequestRecord>
    >('/org/registrations?status=PENDING');
    const musaReq = listPending2.data.items.find((r) => r.email === unconfEmail);
    expect(musaReq).toBeDefined();

    // Temporarily disable email provider to simulate unconfigured state
    setEmailProviderForTest(null);
    const unconfApproval = await adminAClient.post<ApproveUserRegistrationResult>(
      `/org/registrations/${musaReq!.id}/approve`,
      {},
    );
    expect(unconfApproval.data.notification.status).toBe('FAILED');
    expect(unconfApproval.data.notification.requiresConfiguration).toBe(true);

    // Re-enable email provider and retry email safely
    sentEmails.length = 0;
    setEmailProviderForTest({
      providerCode: 'test_capture',
      isConfigured: () => true,
      sendEmail: async (msg) => {
        sentEmails.push(msg);
        return {
          delivered: true,
          providerCode: 'test_capture',
          providerMessageId: 'retry-msg-1',
          requiresConfiguration: false,
          errorMessage: null,
        };
      },
    });

    const retried = await adminAClient.post<{
      request: UserRegistrationRequestRecord;
      notification: ApproveUserRegistrationResult['notification'];
    }>(`/org/registrations/${musaReq!.id}/retry-email`, {});
    expect(retried.data.notification.status).toBe('SENT');
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0].textBody).toContain(
      unconfApproval.data.credentials.assignedUid,
    );

    // Seat limit enforcement blocks further approvals when plan seats are full
    // Currently Org A has Admin + Amina + Musa = 3 active users on maxUsers=4; tighten plan to 3
    await db
      .update(subscriptionPlans)
      .set({ maxUsers: 3 })
      .where(eq(subscriptionPlans.id, createdPlanId));

    const seatLimitEmail = `seatlimit-${runId}@m2test.local`;
    await anon.post('/auth/user-registration', {
      org: orgAUid,
      fullName: 'Seat Limit Applicant',
      email: seatLimitEmail,
      phoneNumber: '+234 805 111 0000',
    });
    const listPending3 = await adminAClient.get<
      PaginatedResult<UserRegistrationRequestRecord>
    >('/org/registrations?status=PENDING');
    const seatReq = listPending3.data.items.find(
      (r) => r.email === seatLimitEmail,
    );
    expect(seatReq).toBeDefined();

    await expect(
      adminAClient.post(`/org/registrations/${seatReq!.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 403, code: 'SUBSCRIPTION_REQUIRED' });

    // Restore maxUsers for clean state
    await db
      .update(subscriptionPlans)
      .set({ maxUsers: 4 })
      .where(eq(subscriptionPlans.id, createdPlanId));
    expect(orgASubId).toBeGreaterThan(0);
    expect(orgBUid.length).toBeGreaterThan(0);
  }, 30_000);
});
