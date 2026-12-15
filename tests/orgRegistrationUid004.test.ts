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
import type {
  EligibleAdminCandidate,
  Organization,
  OrganizationDeleteImpact,
} from '../src/shared/types/tenant.ts';

describe('M2R-ORG-REGISTRATION-UID-004: Organization Registration, Auto UID, Work LGA & Safe Lifecycle', () => {
  const runId = crypto.randomBytes(3).toString('hex'); // 6 hex chars
  const runUpper = runId.toUpperCase();
  const basePassword = 'M2OrgUpgrade#Strong2026';

  const superLoginId = `super_org4_${runId}`;
  const superEmail = `org4-super-${runId}@m2test.local`;

  // Unique 2-8 uppercase alphanumeric prefix for concurrent sequential UID verification
  const seqPrefix = `U4${runUpper}`; // e.g., U4A1B2C3 (8 chars)
  const concurrentPrefix = `C4${runUpper}`; // e.g., C4A1B2C3 (8 chars)
  const polyLgaCode = 'NG-LA-IKEJA';
  const unconfiguredLgaCode = 'NG-LA-SURULERE';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdSubmissionIds: number[] = [];
  let insertedTestBoundary = false;

  let superUserId = 0;
  let superToken = '';

  let org1Id = '';
  let org1Uid = '';
  let org1Email = '';
  let org1AdminUserId = 0;
  let org1InitialPassword = '';

  let org2Id = '';
  let org2Uid = '';
  let org2Email = '';
  let org2InitialPassword = '';

  let cleanOrgId = '';

  let server: http.Server;
  let baseUrl = '';

  async function loginUser(
    identifier: string,
    password: string,
    accessScope?: 'super_admin' | 'team_admin' | 'user',
  ) {
    const anon = new M2ApiClient({ baseUrl });
    return anon.post<{
      token: string;
      principal: {
        userId: string;
        loginId?: string | null;
        email?: string | null;
        assignedUid?: string | null;
        mustChangePassword?: boolean;
        optionalPasswordChange?: boolean;
        platformRole: string;
      };
      memberships: Array<{
        organizationId: string;
        organizationName: string;
        role: string;
        status: string;
      }>;
    }>('/auth/login', {
      identifier,
      password,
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
        webhookSecret: `m2_org4_${runId}`,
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
      displayName: 'Org4 Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superUserId = sUser.id;
    createdUserIds.push(superUserId);

    const superLogin = await loginUser(superLoginId, basePassword, 'super_admin');
    superToken = superLogin.data.token;

    // Seed temporary polygon boundary for Ikeja ONLY if not already present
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
        boundaryReference: `ref-${runId}`,
        status: 'ACTIVE',
        importedByUserId: superUserId,
      });
      insertedTestBoundary = true;
    }
  }, 25_000);

  afterAll(async () => {
    setEmailProviderForTest(null);

    if (createdSubmissionIds.length > 0) {
      await db
        .delete(submissions)
        .where(inArray(submissions.id, createdSubmissionIds));
    }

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

  it('T1-T4: Generates sequential -M2 UIDs safely under concurrency, validates Nigerian Work LGA & boundary availability without fabricating polygons', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Reject unknown / fabricated Work LGA code
    await expect(
      superClient.post('/organizations', {
        name: `Invalid LGA Org ${runId}`,
        code: `BADLGA-${runUpper}`,
        orgPrefix: seqPrefix,
        contactEmail: `badlga-${runId}@m2test.local`,
        assignedWorkLgaCode: 'NG-XX-NOT_REAL',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Reject when requireBoundaryConfigured=true and LGA boundary is missing
    const dirCheck = await superClient.get<{
      lgas: Array<{ lgaCode: string; hasBoundary: boolean }>;
    }>(`/organizations/work-lga-directory?search=Surulere`);
    const surulereEntry = dirCheck.data.lgas.find(
      (item) => item.lgaCode === unconfiguredLgaCode,
    );
    expect(surulereEntry).toBeTruthy();

    if (!surulereEntry?.hasBoundary) {
      await expect(
        superClient.post('/organizations', {
          name: `Strict Boundary Missing ${runId}`,
          code: `STRICT-${runUpper}`,
          orgPrefix: seqPrefix,
          contactEmail: `strict-${runId}@m2test.local`,
          assignedWorkLgaCode: unconfiguredLgaCode,
          requireBoundaryConfigured: true,
        }),
      ).rejects.toMatchObject({ status: 400 });
    }

    // Register Org 1 with active polygon LGA (NG-LA-IKEJA) & standard initial credentials
    org1Email = `org1-${runId}@m2test.local`;
    const createOrg1 = await superClient.post<{
      organization: Organization;
      primaryAdmin: {
        userId: string;
        email: string;
        loginId: string | null;
        assignedUid: string | null;
      };
      initialPassword?: string;
      temporaryPassword?: string;
      optionalPasswordChange?: boolean;
      workLgaGeofenceConfigured: boolean;
    }>('/organizations', {
      name: `Alpha Research Institute ${runId}`,
      code: `ALPHA-${runUpper}`,
      orgPrefix: seqPrefix,
      contactEmail: org1Email,
      contactPhone: '+2348011112222',
      country: 'Nigeria',
      stateName: 'Lagos',
      lgaName: 'Ikeja',
      address: '14 Allen Avenue, Ikeja',
      organizationType: 'research',
      subscriptionReference: `SUB-REF-${runUpper}`,
      assignedWorkLgaCode: polyLgaCode,
      requireBoundaryConfigured: true,
      initialAdminName: 'Alpha Primary Admin',
    });

    org1Id = createOrg1.data.organization.id;
    org1Uid = createOrg1.data.organization.orgUid ?? '';
    org1AdminUserId = Number(createOrg1.data.primaryAdmin.userId);
    org1InitialPassword = createOrg1.data.initialPassword ?? '';
    createdOrgIds.push(Number(org1Id));
    createdUserIds.push(org1AdminUserId);

    expect(org1Uid).toBe(`${seqPrefix}-001-M2`);
    expect(org1Uid.endsWith('-M2')).toBe(true);
    expect(createOrg1.data.organization.geofenceConfigured).toBe(true);
    expect(createOrg1.data.workLgaGeofenceConfigured).toBe(true);
    expect(createOrg1.data.organization.assignedWorkLgaCode).toBe(polyLgaCode);
    expect(createOrg1.data.organization.assignedWorkLgaName).toBe('Ikeja');
    expect(createOrg1.data.organization.assignedWorkStateName).toBe('Lagos');
    expect(org1InitialPassword.length).toBeGreaterThanOrEqual(12);
    expect(createOrg1.data.optionalPasswordChange).toBe(true);

    // Organization attendance policy synchronized with assigned Work LGA
    const [policyRow] = await db
      .select()
      .from(organizationAttendancePolicies)
      .where(
        eq(organizationAttendancePolicies.organizationId, Number(org1Id)),
      )
      .limit(1);
    expect(policyRow?.defaultLgaCode).toBe(polyLgaCode);
    expect(policyRow?.defaultStateName).toBe('Lagos');

    // Register Org 2 with same prefix -> sequential UID (<PREFIX>-002-M2 or 003 depending on admin UID sequence)
    org2Email = `org2-${runId}@m2test.local`;
    const createOrg2 = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `Beta Health Hub ${runId}`,
      code: `BETA-${runUpper}`,
      orgPrefix: seqPrefix,
      contactEmail: org2Email,
      country: 'Nigeria',
      stateName: 'Lagos',
      lgaName: 'Surulere',
      organizationType: 'healthcare',
      assignedWorkLgaCode: unconfiguredLgaCode,
      requireBoundaryConfigured: false,
      createInitialAdmin: true,
    });
    org2Id = createOrg2.data.organization.id;
    org2Uid = createOrg2.data.organization.orgUid ?? '';
    org2InitialPassword = createOrg2.data.initialPassword ?? '';
    createdOrgIds.push(Number(org2Id));
    createdUserIds.push(Number(createOrg2.data.primaryAdmin.userId));

    expect(org2Uid).not.toBe(org1Uid);
    expect(org2Uid.startsWith(`${seqPrefix}-`)).toBe(true);
    expect(org2Uid.endsWith('-M2')).toBe(true);

    // Concurrent registration with same prefix must never collide or fail
    const [concA, concB] = await Promise.all([
      superClient.post<{
        organization: Organization;
        primaryAdmin: { userId: string };
      }>('/organizations', {
        name: `Concurrent Org A ${runId}`,
        code: `CONCA-${runUpper}`,
        orgPrefix: concurrentPrefix,
        contactEmail: `conca-${runId}@m2test.local`,
        assignedWorkLgaCode: polyLgaCode,
        organizationType: 'enterprise',
      }),
      superClient.post<{
        organization: Organization;
        primaryAdmin: { userId: string };
      }>('/organizations', {
        name: `Concurrent Org B ${runId}`,
        code: `CONCB-${runUpper}`,
        orgPrefix: concurrentPrefix,
        contactEmail: `concb-${runId}@m2test.local`,
        assignedWorkLgaCode: polyLgaCode,
        organizationType: 'enterprise',
      }),
    ]);

    createdOrgIds.push(
      Number(concA.data.organization.id),
      Number(concB.data.organization.id),
    );
    createdUserIds.push(
      Number(concA.data.primaryAdmin.userId),
      Number(concB.data.primaryAdmin.userId),
    );

    const concUids = [
      concA.data.organization.orgUid,
      concB.data.organization.orgUid,
    ];
    expect(new Set(concUids).size).toBe(2);
    expect(concUids.every((u) => u?.startsWith(`${concurrentPrefix}-`) && u.endsWith('-M2'))).toBe(
      true,
    );
  }, 25_000);

  it('T5-T11: No plaintext password persisted; login works via Org UID or Org Email; supports optional first-login password prompt and suspended-org block', async () => {
    // Ensure initial password never leaked into audit_events, organization_audit_events, or registration_notifications
    const orgAudits = await db
      .select()
      .from(organizationAuditEvents)
      .where(eq(organizationAuditEvents.organizationId, Number(org1Id)));
    const orgNotifs = await db
      .select()
      .from(registrationNotifications)
      .where(eq(registrationNotifications.organizationId, Number(org1Id)));

    for (const ev of orgAudits) {
      expect(JSON.stringify(ev.details ?? {})).not.toContain(
        org1InitialPassword,
      );
    }
    for (const nf of orgNotifs) {
      expect(JSON.stringify(nf)).not.toContain(org1InitialPassword);
    }
    expect(orgAudits.some((e) => e.action === 'organization.uid_generated')).toBe(
      true,
    );
    expect(orgAudits.some((e) => e.action === 'attendance.work_lga_assigned')).toBe(
      true,
    );

    // Before first email login, attempting to use Organization UID directly must be rejected (403)
    await expect(
      loginUser(org1Uid.toLowerCase(), org1InitialPassword),
    ).rejects.toMatchObject({ status: 403 });

    // First login MUST use registered Organization Email + Initial Password (case-insensitive)
    const emailLogin = await loginUser(
      org1Email.toUpperCase(),
      org1InitialPassword,
    );
    expect(emailLogin.data.memberships[0]?.organizationId).toBe(org1Id);
    expect(emailLogin.data.principal.mustChangePassword).toBe(false);
    expect(emailLogin.data.principal.optionalPasswordChange).toBe(true);

    // After first login, repeating email login is rejected (must use Org UID)
    await expect(
      loginUser(org1Email, org1InitialPassword),
    ).rejects.toMatchObject({ status: 403 });

    // Subsequent login works using ONLY Organization UID + Password
    const uidLogin = await loginUser(
      org1Uid.toLowerCase(),
      org1InitialPassword,
    );
    expect(uidLogin.data.memberships[0]?.organizationId).toBe(org1Id);
    expect(uidLogin.data.principal.optionalPasswordChange).toBe(true);

    // Optional first-login flow: Continue Without Changing clears optionalPasswordChange & audits skip
    const adminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => emailLogin.data.token,
      getOrganizationId: () => org1Id,
    });

    // Protected route works immediately (optional change doesn't block API calls like forced temp password does)
    const profileCheck = await adminClient.get<{ organization: Organization }>(
      `/organizations/${org1Id}`,
    );
    expect(profileCheck.data.organization.orgUid).toBe(org1Uid);

    const skipRes = await adminClient.post<{
      dismissed: boolean;
      optionalPasswordChange: boolean;
    }>('/auth/first-login/continue', {});
    expect(skipRes.data.dismissed).toBe(true);
    expect(skipRes.data.optionalPasswordChange).toBe(false);

    const [skipAudit] = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, org1AdminUserId),
          eq(auditEvents.action, 'auth.first_login_password_skipped'),
        ),
      )
      .limit(1);
    expect(skipAudit).toBeTruthy();

    const sessionAfterSkip = await adminClient.get<{
      principal: { optionalPasswordChange?: boolean; mustChangePassword?: boolean };
    }>('/auth/session');
    expect(sessionAfterSkip.data.principal.optionalPasswordChange).toBe(false);
    expect(sessionAfterSkip.data.principal.mustChangePassword).toBe(false);

    // Subsequent login no longer prompts for first-login password change
    const secondLogin = await loginUser(org1Uid, org1InitialPassword);
    expect(secondLogin.data.principal.optionalPasswordChange).toBe(false);

    // Suspending the organization must reject subsequent Org Email / Org UID logins with 403
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    await superClient.patch(`/organizations/${org2Id}/status`, {
      status: 'SUSPENDED',
      reason: 'Compliance check',
    });

    await expect(
      loginUser(org2Email, org2InitialPassword),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      loginUser(org2Uid, org2InitialPassword),
    ).rejects.toMatchObject({ status: 403 });

    // Re-activate Org 2
    await superClient.patch(`/organizations/${org2Id}/status`, {
      status: 'ACTIVE',
      reason: 'Cleared compliance check',
    });
  }, 25_000);

  it('T12-T17: Enforces immutable UID/Email for Org Admin, allows audited Super Admin email correction & Work LGA update, searches eligible admins, and filters registry', async () => {
    const adminLogin = await loginUser(org1Uid, org1InitialPassword);
    const adminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminLogin.data.token,
      getOrganizationId: () => org1Id,
    });
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const superOrg1Client = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
      getOrganizationId: () => org1Id,
    });

    // Direct attempt to mutate orgUid is rejected
    await expect(
      superOrg1Client.patch(`/organizations/${org1Id}`, {
        orgUid: 'TAMPER-999-M2',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Org Admin is blocked (403) from changing contactEmail, orgPrefix, or assignedWorkLgaCode
    await expect(
      adminClient.patch('/org/profile', {
        contactEmail: `hijack-${runId}@m2test.local`,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      adminClient.patch(`/organizations/${org1Id}`, {
        assignedWorkLgaCode: unconfiguredLgaCode,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Org Admin CAN still update allowed profile fields (phone/address) while orgUid remains immutable
    const profileUpdate = await adminClient.patch<Organization>('/org/profile', {
      contactPhone: '+2348099988877',
      address: '99 Broad Street, Lagos',
    });
    expect(profileUpdate.data.contactPhone).toBe('+2348099988877');
    expect(profileUpdate.data.orgUid).toBe(org1Uid);

    // Super Admin performs audited email identity correction
    const correctedEmail = `corrected-org1-${runId}@m2test.local`;
    const correctionRes = await superClient.post<{
      previousEmail: string | null;
      newEmail: string;
      primaryAdminSynced: boolean;
    }>(`/organizations/${org1Id}/email-correction`, {
      newEmail: correctedEmail,
      syncPrimaryAdminEmail: true,
      reason: 'Typo in registered corporate domain',
    });
    expect(correctionRes.data.previousEmail).toBe(org1Email);
    expect(correctionRes.data.newEmail).toBe(correctedEmail);
    expect(correctionRes.data.primaryAdminSynced).toBe(true);
    org1Email = correctedEmail;

    // Organization already completed first login, so subsequent authentication remains UID-only
    await expect(
      loginUser(org1Email, org1InitialPassword),
    ).rejects.toMatchObject({ status: 403 });
    const loginAfterCorrection = await loginUser(org1Uid, org1InitialPassword);
    expect(loginAfterCorrection.data.memberships[0]?.organizationId).toBe(org1Id);

    // Super Admin updates Work LGA & verifies audit event + policy sync
    const wLgaUpdate = await superClient.patch<{
      organization: Organization;
      geofenceConfigured: boolean;
    }>(`/organizations/${org1Id}/work-lga`, {
      assignedWorkLgaCode: unconfiguredLgaCode,
      requireBoundaryConfigured: false,
    });
    expect(wLgaUpdate.data.organization.assignedWorkLgaCode).toBe(
      unconfiguredLgaCode,
    );
    expect(wLgaUpdate.data.geofenceConfigured).toBe(false);

    // Search eligible admin candidates without creating duplicates
    const eligibleRes = await superClient.get<{
      items: EligibleAdminCandidate[];
    }>(`/admin/users/eligible?search=${encodeURIComponent(org1Email)}`);
    expect(
      eligibleRes.data.items.some((u) => Number(u.userId) === org1AdminUserId),
    ).toBe(true);

    // Search and filter organization registry by query, stateName, and assignedWorkLgaCode
    const searchByUid = await superClient.get<{ items: Organization[] }>(
      `/organizations?q=${encodeURIComponent(org1Uid)}&stateName=Lagos&assignedWorkLgaCode=${encodeURIComponent(unconfiguredLgaCode)}`,
    );
    expect(searchByUid.data.items.map((o) => o.id)).toContain(org1Id);
    expect(searchByUid.data.items.map((o) => o.id)).not.toContain(cleanOrgId);
  }, 25_000);

  it('T18-T19: Checks delete impact, blocks hard delete on protected operational history, supports safe archival preserving history, and deletes clean unreferenced orgs', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    // Attach a real operational submission row to org1 so it has protected workflow history
    const [insertedSub] = await db
      .insert(submissions)
      .values({
        organizationId: Number(org1Id),
        submissionType: 'validation_report',
        sourceModuleId: 'm2-validation',
        title: `Protected Submission ${runId}`,
        status: 'SUBMITTED',
        submittedByUserId: org1AdminUserId,
        submittedAt: new Date(),
      })
      .returning({ id: submissions.id });
    createdSubmissionIds.push(insertedSub.id);

    // Check delete impact for org1
    const impact1 = await superClient.get<OrganizationDeleteImpact>(
      `/organizations/${org1Id}/delete-impact`,
    );
    expect(impact1.data.canHardDelete).toBe(false);
    expect(impact1.data.submissionCount).toBeGreaterThanOrEqual(1);
    expect(impact1.data.protectedRecordCount).toBeGreaterThanOrEqual(1);

    // Hard delete attempt must return 409 CONFLICT
    await expect(
      superClient.delete(`/organizations/${org1Id}?mode=delete`),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Safe archival succeeds while preserving submission & audit records
    const archivedRes = await superClient.delete<{
      outcome: 'deleted' | 'archived';
      organization: Organization;
    }>(
      `/organizations/${org1Id}?mode=archive&reason=${encodeURIComponent('End of pilot phase')}`,
    );
    expect(archivedRes.data.outcome).toBe('archived');
    expect(archivedRes.data.organization.status).toBe('CLOSED');
    expect(archivedRes.data.organization.archivedAt).toBeTruthy();

    const [preservedSub] = await db
      .select({ id: submissions.id })
      .from(submissions)
      .where(eq(submissions.id, insertedSub.id))
      .limit(1);
    expect(preservedSub?.id).toBe(insertedSub.id);

    // Clean brand-new organization with zero protected history & never signed in
    const createClean = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
    }>('/organizations', {
      name: `Clean Disposable Org ${runId}`,
      code: `CLEAN-${runUpper}`,
      orgPrefix: `CL${runUpper.slice(0, 4)}`,
      contactEmail: `clean-${runId}@m2test.local`,
      assignedWorkLgaCode: polyLgaCode,
      organizationType: 'ngo',
    });
    cleanOrgId = createClean.data.organization.id;
    createdOrgIds.push(Number(cleanOrgId));
    createdUserIds.push(Number(createClean.data.primaryAdmin.userId));

    const cleanImpact = await superClient.get<OrganizationDeleteImpact>(
      `/organizations/${cleanOrgId}/delete-impact`,
    );
    expect(cleanImpact.data.canHardDelete).toBe(true);
    expect(cleanImpact.data.protectedRecordCount).toBe(0);

    const deletedRes = await superClient.delete<{
      outcome: 'deleted' | 'archived';
      organization: Organization;
    }>(
      `/organizations/${cleanOrgId}?mode=delete&reason=${encodeURIComponent('Registered in error before use')}`,
    );
    expect(deletedRes.data.outcome).toBe('deleted');
    expect(deletedRes.data.organization.deletedAt).toBeTruthy();

    // Deleted organization is hidden from active organization registry while audit record remains intact
    const listAfterDelete = await superClient.get<{ items: Organization[] }>(
      `/organizations?q=${encodeURIComponent(`CLEAN-${runUpper}`)}`,
    );
    expect(listAfterDelete.data.items.map((o) => o.id)).not.toContain(cleanOrgId);

    const deleteAudit = await db
      .select()
      .from(organizationAuditEvents)
      .where(
        and(
          eq(organizationAuditEvents.organizationId, Number(cleanOrgId)),
          eq(organizationAuditEvents.action, 'organization.deleted'),
        ),
      );
    expect(deleteAudit.length).toBeGreaterThanOrEqual(1);
  }, 25_000);
});
