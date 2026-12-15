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
  organizationAttendancePolicies,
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
  submissions,
  subscriptionApprovals,
  subscriptionAuditEvents,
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
import { setEmailProviderForTest } from '../src/server/services/registrationNotificationService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { Organization } from '../src/shared/types/tenant.ts';

describe('M2R-ORG-LOGIN-UID-005: First Email Login vs Subsequent Organization UID-Only Identity Enforcement', () => {
  const runId = crypto.randomBytes(3).toString('hex');
  const runUpper = runId.toUpperCase();
  const basePassword = 'M2LoginId#Strong2026';

  const superLoginId = `super_log5_${runId}`;
  const superEmail = `log5-super-${runId}@m2test.local`;
  const polyLgaCode = 'NG-LA-IKEJA';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  let insertedTestBoundary = false;

  let superUserId = 0;
  let superToken = '';

  let orgAId = '';
  let orgAUid = '';
  let orgAEmail = '';
  let orgAAdminUserId = 0;
  let orgAInitialPassword = '';

  let orgBId = '';
  let orgBUid = '';
  let orgBEmail = '';
  let orgBAdminUserId = 0;
  let orgBInitialPassword = '';
  const orgBNewPassword = 'M2NewAdmin#Changed2026';

  let server: http.Server;
  let baseUrl = '';

  async function postLogin(input: {
    identifier: string;
    password: string;
    accessScope?: 'super_admin' | 'team_admin' | 'user';
    loginStage?: 'first_login' | 'regular';
  }) {
    const anon = new M2ApiClient({ baseUrl });
    return anon.post<{
      token: string;
      firstLoginVerifiedNow?: boolean;
      permanentOrgUid?: string | null;
      principal: {
        userId: string;
        email: string;
        platformRole: string;
        mustChangePassword?: boolean;
        optionalPasswordChange?: boolean;
      };
      memberships: Array<{
        organizationId: string;
        organizationUid?: string | null;
        organizationName: string;
        firstLoginCompletedAt?: string | null;
        role: string;
      }>;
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
        webhookSecret: `m2_log5_${runId}`,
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

    setEmailProviderForTest(null);

    const pwdHash = await hashPassword(basePassword);
    const sUser = await createLocalUserWithCredentials({
      loginId: superLoginId,
      email: superEmail,
      displayName: 'Login5 Super Admin',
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
        boundaryReference: `ref-log5-${runId}`,
        status: 'ACTIVE',
        importedByUserId: superUserId,
      });
      insertedTestBoundary = true;
    }

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    orgAEmail = `orga-${runId}@m2test.local`;
    const resA = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `Org Five Alpha ${runId}`,
      code: `FIVEA-${runUpper}`,
      orgPrefix: `A5${runUpper.slice(0, 4)}`,
      contactEmail: orgAEmail,
      assignedWorkLgaCode: polyLgaCode,
      requireBoundaryConfigured: true,
    });
    orgAId = resA.data.organization.id;
    orgAUid = resA.data.organization.orgUid ?? '';
    orgAAdminUserId = Number(resA.data.primaryAdmin.userId);
    orgAInitialPassword = resA.data.initialPassword ?? '';
    createdOrgIds.push(Number(orgAId));
    createdUserIds.push(orgAAdminUserId);

    orgBEmail = `orgb-${runId}@m2test.local`;
    const resB = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `Org Five Beta ${runId}`,
      code: `FIVEB-${runUpper}`,
      orgPrefix: `B5${runUpper.slice(0, 4)}`,
      contactEmail: orgBEmail,
      assignedWorkLgaCode: polyLgaCode,
      requireBoundaryConfigured: true,
    });
    orgBId = resB.data.organization.id;
    orgBUid = resB.data.organization.orgUid ?? '';
    orgBAdminUserId = Number(resB.data.primaryAdmin.userId);
    orgBInitialPassword = resB.data.initialPassword ?? '';
    createdOrgIds.push(Number(orgBId));
    createdUserIds.push(orgBAdminUserId);
  }, 25_000);

  afterAll(async () => {
    setEmailProviderForTest(null);

    const dynMembers =
      createdOrgIds.length > 0
        ? await db
            .select({ userId: organizationMemberships.userId })
            .from(organizationMemberships)
            .where(inArray(organizationMemberships.organizationId, createdOrgIds))
        : [];

    const allUserIds = Array.from(
      new Set([...createdUserIds, ...dynMembers.map((m) => m.userId)]),
    );

    if (createdOrgIds.length > 0) {
      await db
        .delete(submissions)
        .where(inArray(submissions.organizationId, createdOrgIds));
      await db
        .delete(organizationAttendancePolicies)
        .where(
          inArray(organizationAttendancePolicies.organizationId, createdOrgIds),
        );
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

    if (insertedTestBoundary) {
      await db
        .delete(lgaBoundaries)
        .where(eq(lgaBoundaries.lgaCode, polyLgaCode));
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

  it('T1-T4: Blocks pre-activation Org UID login, allows Organization Email first login atomically, rejects repeated Email login afterward, and requires UID-only', async () => {
    // 1. Pre-first-login attempt with Organization UID MUST fail (403)
    await expect(
      postLogin({
        identifier: orgAUid,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      postLogin({
        identifier: orgAUid,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Wrong password on first email login MUST return 401 and leave firstLoginCompletedAt unset
    await expect(
      postLogin({
        identifier: orgAEmail,
        password: 'WrongPassword#123',
        accessScope: 'team_admin',
        loginStage: 'first_login',
      }),
    ).rejects.toMatchObject({ status: 401 });

    const [beforeVerifyRow] = await db
      .select({ firstLoginCompletedAt: organizations.firstLoginCompletedAt })
      .from(organizations)
      .where(eq(organizations.id, Number(orgAId)))
      .limit(1);
    expect(beforeVerifyRow?.firstLoginCompletedAt).toBeNull();

    // 2. Concurrent first-login email calls: strictly ONE verifies and succeeds, the other MUST be blocked
    const firstResults = await Promise.allSettled([
      postLogin({
        identifier: orgAEmail,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
        loginStage: 'first_login',
      }),
      postLogin({
        identifier: orgAEmail,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
        loginStage: 'first_login',
      }),
    ]);

    const fulfilled = firstResults.filter((r) => r.status === 'fulfilled');
    const rejected = firstResults.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    const firstSuccess = fulfilled[0] as PromiseFulfilledResult<
      Awaited<ReturnType<typeof postLogin>>
    >;
    expect(firstSuccess.value.data.firstLoginVerifiedNow).toBe(true);
    expect(firstSuccess.value.data.permanentOrgUid).toBe(orgAUid);
    expect(firstSuccess.value.data.principal.optionalPasswordChange).toBe(true);
    expect(firstSuccess.value.data.memberships[0]?.firstLoginCompletedAt).toBeTruthy();

    // 3. Repeated Organization Email login after activation MUST be blocked (403)
    await expect(
      postLogin({
        identifier: orgAEmail,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      postLogin({
        identifier: orgAEmail,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
        loginStage: 'first_login',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Audit log must record organization.first_login_verified with zero plaintext passwords
    const verifyAudits = await db
      .select()
      .from(organizationAuditEvents)
      .where(
        and(
          eq(organizationAuditEvents.organizationId, Number(orgAId)),
          eq(organizationAuditEvents.action, 'organization.first_login_verified'),
        ),
      );
    expect(verifyAudits.length).toBe(1);
    expect(JSON.stringify(verifyAudits[0]?.details ?? {})).not.toContain(
      orgAInitialPassword,
    );

    // 4. Optional password change -> Continue Without Changing preserves initial password for subsequent Org UID login
    const orgAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => firstSuccess.value.data.token,
      getOrganizationId: () => orgAId,
    });
    await orgAClient.post('/auth/first-login/continue', {});

    // Even after skipping password change, Organization Email MUST remain blocked
    await expect(
      postLogin({
        identifier: orgAEmail,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Subsequent login with ONLY Organization UID + Initial Password succeeds without email!
    const subsequentUidLogin = await postLogin({
      identifier: orgAUid,
      password: orgAInitialPassword,
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    expect(subsequentUidLogin.data.memberships[0]?.organizationId).toBe(orgAId);
    expect(subsequentUidLogin.data.principal.optionalPasswordChange).toBe(false);
    expect(subsequentUidLogin.data.firstLoginVerifiedNow).toBe(false);
  }, 25_000);

  it('T5-T8: Supports Change Password flow for subsequent UID logins, keeps Org UID/Email immutable, and prevents cross-tenant access', async () => {
    // Org B: First login via Organization Email + Initial Password
    const firstB = await postLogin({
      identifier: orgBEmail,
      password: orgBInitialPassword,
      accessScope: 'team_admin',
      loginStage: 'first_login',
    });
    expect(firstB.data.firstLoginVerifiedNow).toBe(true);
    expect(firstB.data.permanentOrgUid).toBe(orgBUid);

    // Org B Admin chooses Change Password after first login
    const orgBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => firstB.data.token,
      getOrganizationId: () => orgBId,
    });
    await orgBClient.post('/auth/change-password', {
      currentPassword: orgBInitialPassword,
      newPassword: orgBNewPassword,
    });

    // Old initial password MUST fail with Org UID
    await expect(
      postLogin({
        identifier: orgBUid,
        password: orgBInitialPassword,
        accessScope: 'team_admin',
        loginStage: 'regular',
      }),
    ).rejects.toMatchObject({ status: 401 });

    // New password succeeds with ONLY Org UID (and email remains blocked after first login)
    await expect(
      postLogin({
        identifier: orgBEmail,
        password: orgBNewPassword,
        accessScope: 'team_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    const uidLoginNewPwd = await postLogin({
      identifier: orgBUid,
      password: orgBNewPassword,
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    expect(uidLoginNewPwd.data.memberships[0]?.organizationId).toBe(orgBId);
    expect(uidLoginNewPwd.data.principal.optionalPasswordChange).toBe(false);

    // Org B Admin cannot modify Org UID or Registered Email
    const orgBAuthed = new M2ApiClient({
      baseUrl,
      getAccessToken: () => uidLoginNewPwd.data.token,
      getOrganizationId: () => orgBId,
    });
    await expect(
      orgBAuthed.patch(`/organizations/${orgBId}`, { orgUid: 'HACK-001-M2' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      orgBAuthed.patch(`/organizations/${orgBId}`, {
        contactEmail: `tamper-${runId}@m2test.local`,
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Cross-tenant access: Org B Admin CANNOT read or mutate Org A resources
    const crossTenantClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => uidLoginNewPwd.data.token,
      getOrganizationId: () => orgAId,
    });
    await expect(
      crossTenantClient.get(`/organizations/${orgAId}`),
    ).rejects.toMatchObject({ status: 403 });
  }, 25_000);
});
