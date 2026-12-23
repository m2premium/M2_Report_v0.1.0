import crypto from 'node:crypto';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  attendanceExceptions,
  attendanceIdempotencyKeys,
  attendanceSessions,
  auditEvents,
  authSessions,
  exportJobs,
  gpsCaptureLogs,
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
  personnelProfiles,
  registrationNotifications,
  reportRuns,
  staffRegistrationLinks,
  storedFiles,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userLgaAssignments,
  userRegistrationRequests,
  userRoleAssignments,
  users,
  workflowNotifications,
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
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  AttendanceGpsOverviewResponse,
  AttendanceSessionRecord,
} from '../src/shared/types/attendanceGps.ts';
import type {
  OrgAdminDashboardData,
  ReportExecutionResult,
} from '../src/shared/types/reporting.ts';
import type {
  ApproveUserRegistrationResult,
  ExportJobRecord,
  OrgUsersDashboardSummary,
  Organization,
  OrganizationMemberRecord,
  PersonnelProfileBundle,
  PublicRegistrationOrganizationInfo,
  PublicUserRegistrationConfirmation,
  StaffRegistrationLinkDetailBundle,
  StaffRegistrationLinkRecord,
  UserRegistrationRequestRecord,
  WorkflowNotificationRecord,
} from '../src/shared/types/tenant.ts';

describe('M2R-ORG-ADMIN-UPGRADE-007: Organization Admin Role Upgrade, Registration Links, Attendance & Alerts', () => {
  const runId = crypto.randomBytes(3).toString('hex');
  const runUpper = runId.toUpperCase();
  const basePassword = 'M2Admin007#Strong2026';

  const superLoginId = `super_oa7_${runId}`;
  const superEmail = `oa7-super-${runId}@m2test.local`;
  const ikejaCode = 'NG-LA-IKEJA';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  let createdPlanId = 0;
  let insertedTestBoundary = false;

  let superUserId = 0;
  let superToken = '';

  let orgAId = '';
  let orgAUid = '';
  let orgAEmail = '';
  let orgAInitialPassword = '';
  let orgAToken = '';
  let orgAAdminUserId = 0;

  let orgBId = '';
  let orgBUid = '';
  let orgBEmail = '';
  let orgBToken = '';

  let approvedStaffUserId = 0;
  let approvedStaffUid = '';
  let approvedStaffPassword = '';
  let approvedStaffToken = '';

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

  function clientFor(token: string, organizationId?: string | number) {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token,
      getOrganizationId: () =>
        organizationId !== undefined ? String(organizationId) : null,
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(
      express.json({
        limit: '3mb',
        verify: (req, _res, buf) => {
          (req as express.Request).rawBody = buf;
        },
      }),
    );
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 500,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 500,
          windowMs: 60_000,
        }),
        webhookSecret: `m2_oa7_${runId}`,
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
          providerMessageId: `oa7-msg-${sentEmails.length}`,
          requiresConfiguration: false,
          errorMessage: null,
        };
      },
    });

    const pwdHash = await hashPassword(basePassword);
    const sUser = await createLocalUserWithCredentials({
      loginId: superLoginId,
      email: superEmail,
      displayName: 'OA7 Super Admin',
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
      .where(eq(lgaBoundaries.lgaCode, ikejaCode))
      .limit(1);

    if (!existingBoundary) {
      await db.insert(lgaBoundaries).values({
        lgaCode: ikejaCode,
        stateCode: 'LA',
        stateName: 'Lagos',
        lgaName: 'Ikeja',
        lgaNormalized: 'ikeja',
        geometryType: 'Polygon',
        coordinatesJson: [
          [
            [3.31, 6.58],
            [3.38, 6.58],
            [3.38, 6.66],
            [3.31, 6.66],
            [3.31, 6.58],
          ],
        ],
        boundingBox: [6.58, 6.66, 3.31, 3.38],
        vertexCount: 5,
        sourceName: 'test-fixture-boundary',
        boundaryReference: `ref-oa7-${runId}`,
        status: 'ACTIVE',
        importedByUserId: superUserId,
      });
      insertedTestBoundary = true;
    }

    const superClient = clientFor(superToken);

    const [plan] = await db
      .insert(subscriptionPlans)
      .values({
        code: `OA7PLAN-${runUpper}`,
        name: `OA7 Growth Plan ${runUpper}`,
        priceCents: 15000,
        currency: 'USD',
        durationType: 'monthly',
        durationDays: 30,
        maxUsers: 10,
        features: {
          validation: true,
          collect: true,
          analysis: true,
          exportFormats: ['csv', 'xlsx', 'pdf'],
          maxMonthlyRecords: null,
        },
        isActive: true,
        createdByUserId: superUserId,
      })
      .returning();
    createdPlanId = plan.id;

    orgAEmail = `oa7-orga-${runId}@m2test.local`;
    const resA = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `OA7 Org Alpha ${runId}`,
      code: `OA7A-${runUpper}`,
      orgPrefix: `O7A${runUpper.slice(0, 3)}`,
      contactEmail: orgAEmail,
      assignedWorkLgaCode: ikejaCode,
      requireBoundaryConfigured: true,
    });
    orgAId = resA.data.organization.id;
    orgAUid = resA.data.organization.orgUid ?? '';
    orgAInitialPassword = resA.data.initialPassword ?? '';
    orgAAdminUserId = Number(resA.data.primaryAdmin.userId);
    createdOrgIds.push(Number(orgAId));
    createdUserIds.push(orgAAdminUserId);

    const now = new Date();
    await db.insert(organizationSubscriptions).values({
      organizationId: Number(orgAId),
      planId: createdPlanId,
      status: 'ACTIVE',
      startsAt: now,
      expiresAt: new Date(now.getTime() + 30 * 86400 * 1000),
      approvedAt: now,
    });
    await db
      .update(organizations)
      .set({ subscriptionStatus: 'verified_active', seatLimit: 10 })
      .where(eq(organizations.id, Number(orgAId)));

    orgBEmail = `oa7-orgb-${runId}@m2test.local`;
    const resB = await superClient.post<{
      organization: Organization;
      primaryAdmin: { userId: string };
      initialPassword?: string;
    }>('/organizations', {
      name: `OA7 Org Beta ${runId}`,
      code: `OA7B-${runUpper}`,
      orgPrefix: `O7B${runUpper.slice(0, 3)}`,
      contactEmail: orgBEmail,
      assignedWorkLgaCode: ikejaCode,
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
    await db
      .update(organizations)
      .set({ subscriptionStatus: 'verified_active', seatLimit: 10 })
      .where(eq(organizations.id, Number(orgBId)));

    const orgBFirstLogin = await postLogin({
      identifier: orgBUid,
      password: resB.data.initialPassword ?? '',
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    orgBToken = orgBFirstLogin.data.token;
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
        .delete(workflowNotifications)
        .where(inArray(workflowNotifications.organizationId, createdOrgIds));
      await db
        .delete(userRegistrationRequests)
        .where(inArray(userRegistrationRequests.organizationId, createdOrgIds));
      await db
        .delete(staffRegistrationLinks)
        .where(inArray(staffRegistrationLinks.organizationId, createdOrgIds));
      await db
        .delete(registrationNotifications)
        .where(inArray(registrationNotifications.organizationId, createdOrgIds));
      await db
        .delete(exportJobs)
        .where(inArray(exportJobs.organizationId, createdOrgIds));
      await db
        .delete(reportRuns)
        .where(inArray(reportRuns.organizationId, createdOrgIds));
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds));
      await db
        .delete(attendanceIdempotencyKeys)
        .where(inArray(attendanceIdempotencyKeys.organizationId, createdOrgIds));
      await db
        .delete(attendanceExceptions)
        .where(inArray(attendanceExceptions.organizationId, createdOrgIds));
      await db
        .delete(attendanceSessions)
        .where(inArray(attendanceSessions.organizationId, createdOrgIds));
      await db
        .delete(gpsCaptureLogs)
        .where(inArray(gpsCaptureLogs.organizationId, createdOrgIds));
      await db
        .delete(userLgaAssignments)
        .where(inArray(userLgaAssignments.organizationId, createdOrgIds));
      await db
        .delete(organizationAttendancePolicies)
        .where(
          inArray(organizationAttendancePolicies.organizationId, createdOrgIds),
        );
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
        .where(eq(lgaBoundaries.lgaCode, ikejaCode));
    }

    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('1. Org Admin uses UID-only login immediately (email login blocked), updates permitted org profile/settings with alerts, and is blocked from immutable fields & Super Admin controls', async () => {
    // Email login is disabled for Team Admin
    await expect(
      postLogin({
        identifier: orgAEmail,
        password: orgAInitialPassword,
        accessScope: 'team_admin',
        loginStage: 'first_login',
      }),
    ).rejects.toMatchObject({ status: 403 });

    const uidLogin = await postLogin({
      identifier: orgAUid,
      password: orgAInitialPassword,
      accessScope: 'team_admin',
      loginStage: 'regular',
    });
    expect(uidLogin.data.token).toBeTruthy();
    orgAToken = uidLogin.data.token;

    const orgAClient = clientFor(orgAToken, orgAId);

    // View Org Profile & Settings
    const orgDetails = await orgAClient.get<{
      organization: Organization;
      settings: Record<string, unknown> | null;
    }>(`/organizations/${orgAId}`);
    expect(orgDetails.data.organization.orgUid).toBe(orgAUid);
    expect(orgDetails.data.organization.contactEmail).toBe(orgAEmail);
    expect(orgDetails.data.organization.assignedWorkLgaCode).toBe(ikejaCode);
    expect(orgDetails.data.organization.seatLimit).toBe(10);

    // Immutable fields rejected for Org Admin
    await expect(
      orgAClient.patch('/org/profile', { orgUid: 'TAMPERED-UID-1' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      orgAClient.patch('/org/profile', { contactEmail: 'evil@example.com' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.patch('/org/profile', { assignedWorkLgaCode: 'NG-OY-IBN' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.patch('/org/profile', { seatLimit: 999 }),
    ).rejects.toMatchObject({ status: 403 });

    // Permitted Org Profile & Settings update succeeds and generates org.updated notifications
    const updatedProfile = await orgAClient.patch<Organization>('/org/profile', {
      contactPhone: '+234 809 555 0700',
      address: '12 Obafemi Awolowo Way, Ikeja',
    });
    expect(updatedProfile.data.contactPhone).toBe('+234 809 555 0700');
    expect(updatedProfile.data.orgUid).toBe(orgAUid);

    await orgAClient.patch('/org/settings', {
      timezone: 'Africa/Lagos',
      defaultExportFormat: 'xlsx',
    });

    const notifsAfterOrgUpdate = await orgAClient.get<{
      items: WorkflowNotificationRecord[];
      unreadCount: number;
    }>('/org/notifications?limit=20');
    expect(
      notifsAfterOrgUpdate.data.items.some(
        (n) =>
          n.eventType === 'org.updated' &&
          n.category === 'organization' &&
          n.targetView === 'org_profile',
      ),
    ).toBe(true);

    // Org Admin MUST NOT create/delete organizations or access Super Admin endpoints
    await expect(
      orgAClient.post('/organizations', {
        name: 'Rogue Org',
        code: 'ROGUE1',
        orgPrefix: 'ROG',
        contactEmail: `rogue-${runId}@m2test.local`,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.delete(`/organizations/${orgAId}`),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.get('/admin/registrations'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.get('/admin/updates/status'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('2. Staff Registration Links support creation, max limit enforcement, expiry, revocation, regeneration & cross-tenant isolation', async () => {
    const orgAClient = clientFor(orgAToken, orgAId);
    const orgBClient = clientFor(orgBToken, orgBId);
    const anon = new M2ApiClient({ baseUrl });

    const futureIso = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
    const createdLink = await orgAClient.post<{
      link: StaffRegistrationLinkRecord;
    }>('/org/registration-links', {
      description: 'Ikeja Field Cohort Batch A',
      expiresAt: futureIso,
      maxRegistrations: 2,
    });
    const link1 = createdLink.data.link;
    expect(link1.status).toBe('ACTIVE');
    expect(link1.maxRegistrations).toBe(2);
    expect(link1.registrationsCount).toBe(0);
    expect(link1.remainingRegistrations).toBe(2);

    const token1 = new URL(link1.registrationUrl).searchParams.get('token');
    expect(token1).toBeTruthy();

    // Public resolve by token works
    const resolved1 = await anon.get<{
      organization: PublicRegistrationOrganizationInfo;
    }>(`/auth/user-registration/organization?token=${encodeURIComponent(token1!)}`);
    expect(resolved1.data.organization.organizationUid).toBe(orgAUid);
    expect(resolved1.data.organization.linkCode).toBe(link1.linkCode);
    expect(resolved1.data.organization.remainingRegistrations).toBe(2);

    // Cross-tenant isolation: Org B cannot list/inspect/revoke/regenerate Org A's link
    const orgBLinks = await orgBClient.get<{
      items: StaffRegistrationLinkRecord[];
    }>('/org/registration-links');
    expect(orgBLinks.data.items.some((l) => l.id === link1.id)).toBe(false);

    await expect(
      orgBClient.get(`/org/registration-links/${link1.id}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      orgBClient.post(`/org/registration-links/${link1.id}/revoke`, {}),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      orgBClient.post(`/org/registration-links/${link1.id}/regenerate`, {}),
    ).rejects.toMatchObject({ status: 404 });

    // Submit 2 registrations up to maxRegistrations = 2
    const applicant1Email = `oa7-staff1-${runId}@m2test.local`;
    const applicant2Email = `oa7-staff2-${runId}@m2test.local`;
    const applicant3Email = `oa7-staff3-${runId}@m2test.local`;

    const sub1 = await anon.post<{
      registration: PublicUserRegistrationConfirmation;
    }>('/auth/user-registration', {
      token: token1,
      fullName: 'Sadiq Abdullahi',
      email: applicant1Email,
      phoneNumber: '+234 803 777 0101',
    });
    expect(sub1.data.registration.linkCode).toBe(link1.linkCode);

    const sub2 = await anon.post<{
      registration: PublicUserRegistrationConfirmation;
    }>('/auth/user-registration', {
      token: token1,
      fullName: 'Ngozi Eze',
      email: applicant2Email,
      phoneNumber: '+234 803 777 0102',
    });
    expect(sub2.data.registration.linkCode).toBe(link1.linkCode);

    // 3rd registration on link1 hits LIMIT_REACHED (409)
    await expect(
      anon.post('/auth/user-registration', {
        token: token1,
        fullName: 'Blocked Excess',
        email: applicant3Email,
        phoneNumber: '+234 803 777 0103',
      }),
    ).rejects.toMatchObject({ status: 409 });

    // View link details shows LIMIT_REACHED and both requests
    const detail1 = await orgAClient.get<StaffRegistrationLinkDetailBundle>(
      `/org/registration-links/${link1.id}`,
    );
    expect(detail1.data.link.effectiveStatus).toBe('LIMIT_REACHED');
    expect(detail1.data.link.registrationsCount).toBe(2);
    expect(detail1.data.requests.length).toBe(2);

    // Regenerate creates a usable new link and revokes link1
    const regen = await orgAClient.post<{
      revokedPreviousLink: StaffRegistrationLinkRecord;
      newLink: StaffRegistrationLinkRecord;
    }>(`/org/registration-links/${link1.id}/regenerate`, {
      description: 'Ikeja Field Cohort Batch B',
      maxRegistrations: 5,
    });
    expect(regen.data.revokedPreviousLink.effectiveStatus).toBe('REVOKED');
    expect(regen.data.newLink.effectiveStatus).toBe('ACTIVE');

    // Revoked old link fails public resolve
    await expect(
      anon.get(
        `/auth/user-registration/organization?token=${encodeURIComponent(token1!)}`,
      ),
    ).rejects.toMatchObject({ status: 403 });

    // Explicit revoke also blocks a link
    const link2 = regen.data.newLink;
    const token2 = new URL(link2.registrationUrl).searchParams.get('token')!;
    const revokedRes = await orgAClient.post<{
      link: StaffRegistrationLinkRecord;
    }>(`/org/registration-links/${link2.id}/revoke`, {});
    expect(revokedRes.data.link.effectiveStatus).toBe('REVOKED');

    await expect(
      anon.post('/auth/user-registration', {
        token: token2,
        fullName: 'After Revoke',
        email: applicant3Email,
        phoneNumber: '+234 803 777 0103',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Expired link fails cleanly
    const link3Res = await orgAClient.post<{
      link: StaffRegistrationLinkRecord;
    }>('/org/registration-links', {
      description: 'Short Expiry Test',
    });
    const link3 = link3Res.data.link;
    const token3 = new URL(link3.registrationUrl).searchParams.get('token')!;
    await db
      .update(staffRegistrationLinks)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(staffRegistrationLinks.id, Number(link3.id)));

    await expect(
      anon.get(
        `/auth/user-registration/organization?token=${encodeURIComponent(token3)}`,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('3. Pending Registrations approval/rejection emits unified alerts, issues User UID credentials, and supports permanent UID login & profile update', async () => {
    const orgAClient = clientFor(orgAToken, orgAId);
    const pendingRes = await orgAClient.get<
      PaginatedResult<UserRegistrationRequestRecord>
    >('/org/registrations?status=PENDING');

    const staff1Req = pendingRes.data.items.find(
      (r) => r.email === `oa7-staff1-${runId}@m2test.local`,
    );
    const staff2Req = pendingRes.data.items.find(
      (r) => r.email === `oa7-staff2-${runId}@m2test.local`,
    );
    expect(staff1Req).toBeDefined();
    expect(staff2Req).toBeDefined();
    expect(staff1Req!.registrationLinkCode).toBeTruthy();

    // Reject staff2Req cleanly
    const rejectRes = await orgAClient.post<{
      request: UserRegistrationRequestRecord;
    }>(`/org/registrations/${staff2Req!.id}/reject`, {
      reason: 'Duplicate regional assignment',
    });
    expect(rejectRes.data.request.status).toBe('REJECTED');

    // Approve staff1Req
    sentEmails.length = 0;
    const approveRes = await orgAClient.post<ApproveUserRegistrationResult>(
      `/org/registrations/${staff1Req!.id}/approve`,
      {},
    );
    approvedStaffUserId = Number(approveRes.data.member.userId);
    approvedStaffUid = approveRes.data.credentials.assignedUid;
    approvedStaffPassword = approveRes.data.credentials.initialPassword;

    expect(approvedStaffUid).toMatch(/^O7A[A-Z0-9]+-\d{3}-M2$/);
    expect(approveRes.data.member.memberRole).toBe('org_user');
    expect(approveRes.data.notification.status).toBe('SENT');
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0].textBody).toContain(approvedStaffUid);
    expect(sentEmails[0].textBody).toContain(approvedStaffPassword);

    // Replay approval returns 409
    await expect(
      orgAClient.post(`/org/registrations/${staff1Req!.id}/approve`, {}),
    ).rejects.toMatchObject({ status: 409 });

    // Notifications center holds registration_requested & registration_approved events; mark one read
    const notifsRes = await orgAClient.get<{
      items: WorkflowNotificationRecord[];
      unreadCount: number;
    }>('/org/notifications?limit=30');
    const approvalNotif = notifsRes.data.items.find(
      (n) =>
        n.eventType === 'user.registration_approved' &&
        n.category === 'staff_registration' &&
        n.targetView === 'users',
    );
    expect(
      notifsRes.data.items.some(
        (n) => n.eventType === 'user.registration_requested',
      ),
    ).toBe(true);
    expect(approvalNotif).toBeDefined();

    const readNotif = await orgAClient.post<WorkflowNotificationRecord>(
      `/org/notifications/${approvalNotif!.id}/read`,
      {},
    );
    expect(readNotif.data.isRead).toBe(true);

    // Approved user logs in via UID + initial password, updates profile & voluntarily changes password
    const userFirstLogin = await postLogin({
      identifier: approvedStaffUid,
      password: approvedStaffPassword,
      accessScope: 'user',
    });
    approvedStaffToken = userFirstLogin.data.token;

    const userClient = clientFor(approvedStaffToken, orgAId);
    const updatedUserProfile = await userClient.put<PersonnelProfileBundle>(
      '/personnel/me',
      {
        displayName: 'Sadiq Abdullahi Updated',
        departmentTeam: 'Ikeja Field Operations',
      },
    );
    expect(updatedUserProfile.data.assignedUid).toBe(approvedStaffUid);
    expect(updatedUserProfile.data.displayName).toBe(
      'Sadiq Abdullahi Updated',
    );
    expect(updatedUserProfile.data.departmentTeam).toBe(
      'Ikeja Field Operations',
    );

    const newStaffPassword = 'SadiqNewPass#2026!';
    await userClient.post('/auth/change-password', {
      currentPassword: approvedStaffPassword,
      newPassword: newStaffPassword,
    });

    const userReLogin = await postLogin({
      identifier: approvedStaffUid,
      password: newStaffPassword,
      accessScope: 'user',
    });
    approvedStaffToken = userReLogin.data.token;
    expect(userReLogin.data.principal.assignedUid).toBe(approvedStaffUid);
  });

  it('4. Staff Management supports summary, search, profile inspection, suspend/reactivate, and blocks privilege escalation & cross-tenant access', async () => {
    const orgAClient = clientFor(orgAToken, orgAId);
    const orgBClient = clientFor(orgBToken, orgBId);

    const summary = await orgAClient.get<OrgUsersDashboardSummary>(
      '/org/users/summary',
    );
    expect(summary.data.totalUsers).toBeGreaterThanOrEqual(2);
    expect(summary.data.activeUsers).toBeGreaterThanOrEqual(2);

    const searchRes = await orgAClient.get<
      PaginatedResult<OrganizationMemberRecord>
    >(`/org/users?q=${encodeURIComponent(approvedStaffUid)}`);
    expect(searchRes.data.items.length).toBe(1);
    expect(searchRes.data.items[0].userId).toBe(String(approvedStaffUserId));

    // Inspect individual staff profile via /personnel/:userId
    const staffProfile = await orgAClient.get<PersonnelProfileBundle>(
      `/personnel/${approvedStaffUserId}`,
    );
    expect(staffProfile.data.assignedUid).toBe(approvedStaffUid);

    // Org Admin updates permitted staff info & suspends staff
    const suspended = await orgAClient.patch<OrganizationMemberRecord>(
      `/org/users/${approvedStaffUserId}`,
      {
        displayName: 'Sadiq Field Lead',
        membershipStatus: 'suspended',
        reason: 'Routine verification hold',
      },
    );
    expect(suspended.data.membershipStatus).toBe('suspended');

    const summarySuspended = await orgAClient.get<OrgUsersDashboardSummary>(
      '/org/users/summary',
    );
    expect(summarySuspended.data.suspendedUsers).toBeGreaterThanOrEqual(1);

    // Reactivate staff
    const reactivated = await orgAClient.patch<OrganizationMemberRecord>(
      `/org/users/${approvedStaffUserId}`,
      {
        membershipStatus: 'active',
        reason: 'Verification completed',
      },
    );
    expect(reactivated.data.membershipStatus).toBe('active');

    // Cannot escalate org_user to org_admin or super_admin, nor modify Super Admin, nor touch Org B
    await expect(
      orgAClient.patch(`/org/users/${approvedStaffUserId}`, {
        memberRole: 'org_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.patch(`/org/users/${approvedStaffUserId}`, {
        memberRole: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      orgAClient.patch(`/org/users/${superUserId}`, {
        membershipStatus: 'suspended',
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      orgBClient.get(`/personnel/${approvedStaffUserId}`),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('5. Attendance Management, exception & override alerts, Dashboard KPIs, and attendance_activities Reporting + Export work end-to-end', async () => {
    const orgAClient = clientFor(orgAToken, orgAId);
    // Suspension in test 4 invalidated previous staff session; reactivated user signs in again via UID + new password
    const staffReLogin = await postLogin({
      identifier: approvedStaffUid,
      password: 'SadiqNewPass#2026!',
      accessScope: 'user',
    });
    approvedStaffToken = staffReLogin.data.token;
    const staffClient = clientFor(approvedStaffToken, orgAId);

    // Configure Org A Ikeja attendance policy & assign approved staff to Ikeja
    await orgAClient.put('/attendance-gps/policy', {
      defaultLgaCode: ikejaCode,
      maxGpsAccuracyMeters: 150,
      expectedClockInTime: '08:00',
      maxSpeedKmh: 250,
      requireExplicitConsent: true,
    });
    await orgAClient.post('/attendance-gps/assignments', {
      userId: approvedStaffUserId,
      lgaCode: ikejaCode,
      notes: 'Ikeja Field Hub',
    });

    // GPS exception triggers attendance.exception notification for Org Admin
    await staffClient.post('/attendance-gps/events/gps-status', {
      eventType: 'GPS_PERMISSION_DENIED',
      message: 'User briefly denied GPS access before enabling it.',
    });

    // Valid Clock In inside Ikeja polygon
    const clockInRes = await staffClient.post<{
      session: AttendanceSessionRecord;
    }>('/attendance-gps/clock-in', {
      latitude: 6.605,
      longitude: 3.35,
      accuracyMeters: 20,
      consentGranted: true,
    });
    const sessionId = Number(clockInRes.data.session.id);
    expect(clockInRes.data.session.clockInLga).toBe('Ikeja');

    // Org Admin inspects attendance overview & staff-filtered history
    const overview = await orgAClient.get<AttendanceGpsOverviewResponse>(
      '/attendance-gps/overview',
    );
    expect(
      overview.data.organizationSessions.some((s) => Number(s.id) === sessionId),
    ).toBe(true);

    const staffHistory = await orgAClient.get<{
      items: AttendanceSessionRecord[];
      total: number;
    }>(`/attendance-gps/history?filterUserId=${approvedStaffUserId}`);
    expect(staffHistory.data.total).toBeGreaterThanOrEqual(1);

    // Org Admin Dashboard reflects live attendance & registration metrics + new shortcuts
    const dashboard = await orgAClient.get<OrgAdminDashboardData>(
      '/reports/dashboard',
    );
    expect(dashboard.data.kpis.attendancePresentToday).toBeGreaterThanOrEqual(1);
    expect(dashboard.data.kpis.attendanceCurrentlyWorking).toBeGreaterThanOrEqual(
      1,
    );
    expect(dashboard.data.kpis.attendanceExceptionsCount).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      dashboard.data.shortcuts.some((s) => s.targetView === 'attendance_gps'),
    ).toBe(true);
    expect(
      dashboard.data.shortcuts.some((s) => s.targetView === 'notifications'),
    ).toBe(true);

    // Admin Override requires explicit >= 8-char reason, closes session, and logs alert + audit
    await expect(
      orgAClient.post(`/attendance-gps/sessions/${sessionId}/override`, {
        reason: 'short',
      }),
    ).rejects.toMatchObject({ status: 400 });

    const overrideRes = await orgAClient.post<AttendanceSessionRecord>(
      `/attendance-gps/sessions/${sessionId}/override`,
      {
        reason: 'Approved emergency field handover by Ikeja supervisor',
      },
    );
    expect(overrideRes.data.status).toBe('ADMIN_OVERRIDE');
    expect(overrideRes.data.clockInAt).toBe(clockInRes.data.session.clockInAt);

    // Unified notifications contain attendance.exception & attendance.override
    const notifsAfterAttendance = await orgAClient.get<{
      items: WorkflowNotificationRecord[];
    }>('/org/notifications?limit=40');
    expect(
      notifsAfterAttendance.data.items.some(
        (n) =>
          n.eventType === 'attendance.exception' &&
          n.category === 'attendance',
      ),
    ).toBe(true);
    expect(
      notifsAfterAttendance.data.items.some(
        (n) =>
          n.eventType === 'attendance.override' &&
          n.category === 'attendance',
      ),
    ).toBe(true);

    // Reporting Engine: attendance_activities report + CSV export
    const attReport = await orgAClient.post<ReportExecutionResult>(
      '/reports/generate',
      {
        category: 'attendance_activities',
        preset: 'this_month',
      },
    );
    expect(attReport.data.status).toBe('COMPLETED');
    expect(attReport.data.totalRows).toBeGreaterThanOrEqual(1);

    const attExport = await orgAClient.post<{ exportJob: ExportJobRecord }>(
      '/reports/export',
      {
        format: 'csv',
        title: 'Org A Attendance Activity Report',
        processImmediately: true,
        filters: {
          category: 'attendance_activities',
          preset: 'this_month',
        },
      },
    );
    expect(attExport.data.exportJob.id).toBeTruthy();

    // Ensure initial staff password never leaked in audit events
    const orgAudits = await db
      .select()
      .from(organizationAuditEvents)
      .where(eq(organizationAuditEvents.organizationId, Number(orgAId)));
    expect(JSON.stringify(orgAudits)).not.toContain(approvedStaffPassword);
    expect(JSON.stringify(orgAudits)).not.toContain(orgAInitialPassword);
  });
});
