import crypto from 'node:crypto';
import http from 'node:http';
import { and, desc, eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  recordOrganizationAuditEvent,
  registerOrganizationWithInitialAdmin,
  transitionOrganizationStatus,
} from '../src/db/organizationRepository.ts';
import { recordAuditEvent } from '../src/db/repositories.ts';
import {
  auditEvents,
  authSessions,
  dataRetentionRuns,
  exportJobs,
  fileUploadSessions,
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  platformBackups,
  securityAlerts,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import { addUserDirectlyToOrganization } from '../src/db/userManagementRepository.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import {
  runBackupRestoreVerificationTest,
  runDataRetentionCycle,
} from '../src/server/services/backupRetentionService.ts';
import { checkStorageHealth } from '../src/server/services/monitoringEngine.ts';
import { verifyAuditChainIntegrity } from '../src/server/services/securityEngine.ts';
import {
  iframeSafeSecurityHeadersMiddleware,
  redactSensitiveData,
} from '../src/server/services/securityUtils.ts';
import {
  installVerifiedModuleUpdate,
  signModuleUpdateManifest,
} from '../src/server/services/updateEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  DataRetentionRunRecord,
  PlatformBackupRecord,
  SecurityOverviewOrgAdmin,
  SecurityOverviewSuperAdmin,
  SecurityOverviewUser,
  SystemHealthOverview,
} from '../src/shared/types/security.ts';

describe('Module 012: Security, Audit & Monitoring Engine Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_mod12_secret_${runId}`;
  const password = 'M2Security#Strong2026';

  const superEmail = `mod12-super-${runId}@m2test.local`;
  const superLoginId = `mod12_super_${runId}`;
  const adminAEmail = `mod12-admin-a-${runId}@m2test.local`;
  const adminALoginId = `mod12_adm_a_${runId}`;
  const adminBEmail = `mod12-admin-b-${runId}@m2test.local`;
  const adminBLoginId = `mod12_adm_b_${runId}`;
  const userAEmail = `mod12-user-a-${runId}@m2test.local`;
  const userALoginId = `mod12_usr_a_${runId}`;
  const lockTargetEmail = `mod12-lock-${runId}@m2test.local`;
  const lockTargetLoginId = `mod12_lock_${runId}`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];
  const createdBackupIds: number[] = [];
  const createdRetentionRunIds: number[] = [];
  const createdAlertIds: number[] = [];

  let superUserId = 0;
  let adminAUserId = 0;
  let adminBUserId = 0;
  let userAUserId = 0;
  let lockTargetUserId = 0;

  let orgAId = '';
  let orgBId = '';

  let superToken = '';
  let adminAToken = '';
  let adminBToken = '';
  let userAToken = '';

  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(iframeSafeSecurityHeadersMiddleware);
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

    const pwdHash = await hashPassword(password);

    const superUser = await createLocalUserWithCredentials({
      loginId: superLoginId,
      email: superEmail,
      displayName: 'Mod12 Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superUserId = superUser.id;
    createdUserIds.push(superUser.id);

    const orgARes = await registerOrganizationWithInitialAdmin({
      name: `Mod12 Alpha ${runId}`,
      code: `M12A_${runId.toUpperCase()}`,
      orgPrefix: `MA${runId.slice(0, 4).toUpperCase()}`,
      slug: `mod12-alpha-${runId}`,
      contactEmail: `alpha-${runId}@m2test.local`,
      organizationType: 'enterprise',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminEmail: adminAEmail,
      initialAdminName: 'Mod12 Alpha Admin',
      initialAdminLoginId: adminALoginId,
      initialAdminPassword: password,
      actorUserId: superUserId,
    });
    orgAId = orgARes.organization.id;
    createdOrgIds.push(Number(orgAId));
    adminAUserId = Number(orgARes.primaryAdmin.userId);
    createdUserIds.push(adminAUserId);

    const orgBRes = await registerOrganizationWithInitialAdmin({
      name: `Mod12 Beta ${runId}`,
      code: `M12B_${runId.toUpperCase()}`,
      orgPrefix: `MB${runId.slice(0, 4).toUpperCase()}`,
      slug: `mod12-beta-${runId}`,
      contactEmail: `beta-${runId}@m2test.local`,
      organizationType: 'enterprise',
      initialStatus: 'ACTIVE',
      createInitialAdmin: true,
      initialAdminEmail: adminBEmail,
      initialAdminName: 'Mod12 Beta Admin',
      initialAdminLoginId: adminBLoginId,
      initialAdminPassword: password,
      actorUserId: superUserId,
    });
    orgBId = orgBRes.organization.id;
    createdOrgIds.push(Number(orgBId));
    adminBUserId = Number(orgBRes.primaryAdmin.userId);
    createdUserIds.push(adminBUserId);

    const anon = new M2ApiClient({ baseUrl });
    superToken = (
      await anon.post<{ token: string }>('/auth/login', {
        identifier: superLoginId,
        password,
        accessScope: 'super_admin',
      })
    ).data.token;

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `MOD12-PLAN-${runId.toUpperCase()}`,
      name: `Mod12 Test Plan ${runId}`,
      priceCents: 4900,
      currency: 'GBP',
      durationType: 'monthly',
      maxUsers: 10,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv', 'xlsx', 'pdf'],
        maxMonthlyRecords: 5000,
      },
      isActive: true,
    });
    const planId = Number(planRes.data.id);
    createdPlanIds.push(planId);

    for (const targetOrgId of [orgAId, orgBId]) {
      const superOrgClient = new M2ApiClient({
        baseUrl,
        getAccessToken: () => superToken,
        getOrganizationId: () => targetOrgId,
      });
      const initSub = await superOrgClient.post<{
        subscription: { id: string };
        payment: { id: string };
      }>('/org/subscriptions/initiate', {
        planId,
        idempotencyKey: `mod12-sub-${targetOrgId}-${runId}`,
      });
      await superOrgClient.post(
        `/org/payments/${initSub.data.payment.id}/verify`,
        { simulateOutcome: 'succeeded' },
      );
      await superClient.post(
        `/admin/subscriptions/${initSub.data.subscription.id}/approve`,
        { reason: 'Mod12 automated test subscription approval' },
      );
    }

    const userAdded = await addUserDirectlyToOrganization({
      organizationId: Number(orgAId),
      email: userAEmail,
      loginId: userALoginId,
      displayName: 'Mod12 Regular User',
      memberRole: 'org_user',
      password,
      issueTemporaryPassword: false,
      actorUserId: adminAUserId,
      actorRole: 'org_admin',
    });
    userAUserId = Number(userAdded.userId);
    createdUserIds.push(userAUserId);

    const lockUserAdded = await addUserDirectlyToOrganization({
      organizationId: Number(orgAId),
      email: lockTargetEmail,
      loginId: lockTargetLoginId,
      displayName: 'Mod12 Lock Target',
      memberRole: 'org_user',
      password,
      issueTemporaryPassword: false,
      actorUserId: adminAUserId,
      actorRole: 'org_admin',
    });
    lockTargetUserId = Number(lockUserAdded.userId);
    createdUserIds.push(lockTargetUserId);

    adminAToken = (
      await anon.post<{ token: string }>('/auth/login', {
        identifier: adminALoginId,
        password,
        accessScope: 'team_admin',
      })
    ).data.token;

    adminBToken = (
      await anon.post<{ token: string }>('/auth/login', {
        identifier: adminBLoginId,
        password,
        accessScope: 'team_admin',
      })
    ).data.token;

    userAToken = (
      await anon.post<{ token: string }>('/auth/login', {
        identifier: userALoginId,
        password,
        accessScope: 'user',
      })
    ).data.token;
  }, 25_000);

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (createdRetentionRunIds.length > 0) {
      await db
        .delete(dataRetentionRuns)
        .where(inArray(dataRetentionRuns.id, createdRetentionRunIds));
    }
    if (createdBackupIds.length > 0) {
      await db
        .delete(platformBackups)
        .where(inArray(platformBackups.id, createdBackupIds));
    }
    if (createdAlertIds.length > 0) {
      await db
        .delete(securityAlerts)
        .where(inArray(securityAlerts.id, createdAlertIds));
    }
    if (createdOrgIds.length > 0) {
      await db
        .delete(securityAlerts)
        .where(inArray(securityAlerts.organizationId, createdOrgIds));
      await db
        .delete(dataRetentionRuns)
        .where(inArray(dataRetentionRuns.organizationId, createdOrgIds));
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds));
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
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db
        .delete(userInvitations)
        .where(inArray(userInvitations.organizationId, createdOrgIds));
      await db
        .delete(exportJobs)
        .where(inArray(exportJobs.organizationId, createdOrgIds));
      await db
        .delete(fileUploadSessions)
        .where(inArray(fileUploadSessions.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }
    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds));
    }
    if (createdUserIds.length > 0) {
      await db
        .delete(securityAlerts)
        .where(inArray(securityAlerts.targetUserId, createdUserIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await db
      .delete(moduleUpdateHistory)
      .where(eq(moduleUpdateHistory.actorUserId, superUserId));
  });

  it('1) emits iframe-safe HTTP security headers without X-Frame-Options or frame-ancestors', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('content-security-policy') ?? '').not.toContain(
      'frame-ancestors',
    );

    const body = (await res.json()) as {
      ok: boolean;
      data: {
        status: string;
        registryValid: boolean;
        databaseStatus: string;
        databaseLatencyMs: number | null;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.registryValid).toBe(true);
    expect(body.data.databaseStatus).toBe('OPERATIONAL');
    expect(typeof body.data.databaseLatencyMs).toBe('number');
  });

  it('2) enforces accessScope boundaries and persists accessScope=user in auth_sessions across subsequent requests', async () => {
    const anon = new M2ApiClient({ baseUrl });
    await expect(
      anon.post('/auth/login', {
        identifier: adminALoginId,
        password,
        accessScope: 'user',
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    const userScopedLogin = await anon.post<{
      token: string;
      principal: { platformRole: string; sessionId?: string };
    }>('/auth/login', {
      identifier: userALoginId,
      password,
      accessScope: 'user',
    });

    expect(userScopedLogin.data.principal.platformRole).toBe('org_user');

    const [storedSession] = await db
      .select({ accessScope: authSessions.accessScope })
      .from(authSessions)
      .where(
        eq(
          authSessions.sessionId,
          userScopedLogin.data.principal.sessionId ?? '',
        ),
      )
      .limit(1);
    expect(storedSession?.accessScope).toBe('user');

    const scopedClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userScopedLogin.data.token,
      getOrganizationId: () => orgAId,
    });

    const sessionCheck = await scopedClient.get<{
      principal: { platformRole: string };
    }>('/auth/session');
    expect(sessionCheck.data.principal.platformRole).toBe('org_user');

    await expect(scopedClient.get('/org/users')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    const overview = await scopedClient.get<SecurityOverviewUser>(
      '/security/overview',
    );
    expect(overview.data.scope).toBe('org_user');
  });

  it('3) logs failed login with primary org ID, detects burst/lockout, and revokes sessions on org suspension', async () => {
    const anon = new M2ApiClient({ baseUrl });

    for (let i = 0; i < 5; i++) {
      await expect(
        anon.post('/auth/login', {
          identifier: lockTargetLoginId,
          password: 'WrongPassword!999',
          accessScope: 'user',
        }),
      ).rejects.toMatchObject({
        status: i === 4 ? 423 : 401,
      });
    }

    const [failedEvent] = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, lockTargetUserId),
          eq(auditEvents.action, 'auth.login.failed'),
        ),
      )
      .orderBy(desc(auditEvents.createdAt))
      .limit(1);

    expect(failedEvent).toBeDefined();
    expect(failedEvent.organizationId).toBe(Number(orgAId));
    expect(failedEvent.organizationId).not.toBe(lockTargetUserId);
    expect(failedEvent.eventHash).toBeTruthy();

    const lockoutAlerts = await db
      .select()
      .from(securityAlerts)
      .where(
        and(
          eq(securityAlerts.targetUserId, lockTargetUserId),
          inArray(securityAlerts.alertCode, [
            'ACCOUNT_LOCKED',
            'FAILED_LOGIN_BURST',
          ]),
        ),
      );
    expect(lockoutAlerts.length).toBeGreaterThanOrEqual(1);
    for (const a of lockoutAlerts) {
      createdAlertIds.push(a.id);
    }

    // Create a temporary active session for Org B user and verify org suspension revokes it
    const orgBUserAdded = await addUserDirectlyToOrganization({
      organizationId: Number(orgBId),
      email: `mod12-b-mem-${runId}@m2test.local`,
      loginId: `mod12_bmem_${runId}`,
      displayName: 'Org B Temporary Member',
      memberRole: 'org_user',
      password,
      issueTemporaryPassword: false,
      actorUserId: adminBUserId,
      actorRole: 'org_admin',
    });
    createdUserIds.push(Number(orgBUserAdded.userId));

    const bMemberLogin = await anon.post<{ token: string }>('/auth/login', {
      identifier: `mod12_bmem_${runId}`,
      password,
      accessScope: 'user',
    });

    await transitionOrganizationStatus({
      organizationId: Number(orgBId),
      targetStatus: 'SUSPENDED',
    });

    const suspendedMemberClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => bMemberLogin.data.token,
      getOrganizationId: () => orgBId,
    });
    await expect(
      suspendedMemberClient.get('/auth/session'),
    ).rejects.toMatchObject({
      status: 401,
    });

    // Reactivate Org B and verify previous adminBToken was revoked by suspension, then re-authenticate
    await transitionOrganizationStatus({
      organizationId: Number(orgBId),
      targetStatus: 'ACTIVE',
    });
    const staleAdminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
      getOrganizationId: () => orgBId,
    });
    await expect(
      staleAdminBClient.get('/auth/session'),
    ).rejects.toMatchObject({
      status: 401,
    });

    adminBToken = (
      await anon.post<{ token: string }>('/auth/login', {
        identifier: adminBLoginId,
        password,
        accessScope: 'team_admin',
      })
    ).data.token;
  });

  it('4) redacts sensitive fields, verifies SHA-256 hash chain, and detects tampered audit rows', async () => {
    const redacted = redactSensitiveData({
      password: 'PlainPassword123',
      token: 'Bearer abcdef1234567890',
      accountNumber: '0123456789',
      faceCaptureData: 'data:image/png;base64,secretface',
      safeField: 'visible',
    });

    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.token).toBe('[REDACTED]');
    expect(redacted.accountNumber).toBe('******6789');
    expect(redacted.faceCaptureData).toBe('[REDACTED]');
    expect(redacted.safeField).toBe('visible');

    const orgAudit1 = await recordOrganizationAuditEvent({
      organizationId: Number(orgAId),
      actorUserId: adminAUserId,
      actorRole: 'org_admin',
      action: 'personnel.financial_updated',
      result: 'success',
      targetType: 'personnel',
      targetId: String(userAUserId),
      details: {
        accountNumber: '9876543210',
        secretNote: 'should-not-leak',
      },
    });
    expect(orgAudit1.details.accountNumber).toBe('******3210');
    expect(orgAudit1.details.secretNote).toBe('[REDACTED]');

    await recordAuditEvent({
      organizationId: orgAId,
      actorUserId: String(adminAUserId),
      actorRole: 'org_admin',
      action: 'security.alert_created',
      resourceType: 'security',
      resourceId: 'probe',
      metadata: {
        apiKey: 'secret-api-key-99',
        token: 'raw-session-token-val',
      },
    });

    const integrityBefore = await verifyAuditChainIntegrity({
      organizationId: Number(orgAId),
      limit: 200,
    });
    expect(integrityBefore.verified).toBe(true);
    expect(integrityBefore.chainedCount).toBeGreaterThanOrEqual(1);

    // Simulate direct SQL tampering on an org audit entry and confirm detector catches it
    await db
      .update(organizationAuditEvents)
      .set({
        details: { tampered: true },
      })
      .where(eq(organizationAuditEvents.id, Number(orgAudit1.id)));

    const integrityAfter = await verifyAuditChainIntegrity({
      organizationId: Number(orgAId),
      limit: 200,
    });
    expect(integrityAfter.verified).toBe(false);
    expect(integrityAfter.brokenEntryIds).toContain(orgAudit1.id);
  });

  it('5) enforces strict role/tenant scoping across Super Admin, Team Admin, and User views + hides internals from User', async () => {
    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const adminBClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminBToken,
      getOrganizationId: () => orgBId,
    });
    const userAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userAToken,
      getOrganizationId: () => orgAId,
    });

    // Cross-tenant access probe by Org A user trying Org B
    const crossProbeClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userAToken,
      getOrganizationId: () => orgBId,
    });
    await expect(
      crossProbeClient.get('/org/dashboard'),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Super Admin overview includes live health & configuration readiness
    const superOverview = await superClient.get<SecurityOverviewSuperAdmin>(
      '/security/overview',
    );
    expect(superOverview.data.scope).toBe('super_admin');
    expect(superOverview.data.systemHealth.checks.length).toBeGreaterThanOrEqual(
      6,
    );
    expect(
      superOverview.data.systemHealth.securityConfiguration.items.some(
        (item) => item.key === 'EMAIL_PROVIDER_MODE',
      ),
    ).toBe(true);

    const storageProbe = await checkStorageHealth();
    expect(storageProbe.status).toBe('OPERATIONAL');

    const healthRes = await superClient.get<SystemHealthOverview>(
      '/security/health',
    );
    expect(healthRes.data.migrationParity.allExpectedTablesPresent).toBe(true);

    // Org Admin overview is strictly org-scoped and cannot view backups or global health
    const adminAOverview = await adminAClient.get<SecurityOverviewOrgAdmin>(
      '/security/overview',
    );
    expect(adminAOverview.data.scope).toBe('org_admin');
    expect(adminAOverview.data.organizationId).toBe(orgAId);

    await expect(adminAClient.get('/security/backups')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Org B Admin cannot acknowledge Org A alert or revoke Org A session
    const orgAAlert = adminAOverview.data.alerts[0];
    if (orgAAlert) {
      await expect(
        adminBClient.post(`/security/alerts/${orgAAlert.id}/acknowledge`, {}),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }

    const orgASession = adminAOverview.data.activeSessions.find(
      (s) => s.userId === String(userAUserId),
    );
    if (orgASession) {
      await expect(
        adminBClient.post(`/security/sessions/${orgASession.sessionId}/revoke`, {}),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }

    // Ordinary user overview has zero technical internals and cannot call /security/health or /audit/integrity
    const userOverview = await userAClient.get<SecurityOverviewUser>(
      '/security/overview',
    );
    expect(userOverview.data.scope).toBe('org_user');
    const serialized = JSON.stringify(userOverview.data);
    expect(serialized).not.toMatch(/background_jobs|audit_events|moduleRegistry|databaseLatency|SELECT 1|m2-security|0\.12\.0|schemaVersion/i);

    await expect(userAClient.get('/security/health')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      userAClient.get('/security/audit/integrity'),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // User cannot revoke someone else's session
    if (adminAOverview.data.activeSessions[0]) {
      const otherSession = adminAOverview.data.activeSessions.find(
        (s) => s.userId !== String(userAUserId),
      );
      if (otherSession) {
        await expect(
          userAClient.post(`/security/sessions/${otherSession.sessionId}/revoke`, {}),
        ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
      }
    }
  });

  it('6) creates pre-update backup snapshot automatically on signed module update and verifies backup restoration', async () => {
    const manifest = signModuleUpdateManifest(
      {
        moduleId: 'm2-reporting',
        version: '0.10.1',
        minCoreVersion: '0.3.0',
        targetSchemaVersion: 10,
        compatibleApiVersions: ['v1'],
        migrationKeys: ['010_dashboard_and_reporting_engine'],
        releaseNotes: 'Security patch compatibility verification',
        issuedAt: new Date().toISOString(),
      },
      webhookSecret,
    );

    const installed = await installVerifiedModuleUpdate({
      manifest,
      actorUserId: superUserId,
      secretOverride: webhookSecret,
    });
    expect(installed.installedVersion).toBe('0.10.1');

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superToken,
    });

    const backupsList = await superClient.get<{
      backups: PlatformBackupRecord[];
    }>('/security/backups');
    const preUpdateSnapshot = backupsList.data.backups.find(
      (b) =>
        b.backupType === 'PRE_UPDATE' && b.triggerModuleId === 'm2-reporting',
    );
    expect(preUpdateSnapshot).toBeDefined();
    createdBackupIds.push(Number(preUpdateSnapshot!.id));

    const restoreVerified = await runBackupRestoreVerificationTest({
      backupId: Number(preUpdateSnapshot!.id),
      actorUserId: superUserId,
    });
    expect(restoreVerified.status).toBe('RESTORE_TESTED');
    expect(restoreVerified.restoreTestPassed).toBe(true);

    // Restore moduleRegistryStates cleanly back to 0.10.0 so global state matches code registry
    await db
      .update(moduleRegistryStates)
      .set({
        installedVersion: '0.10.0',
        previousVersion: null,
        status: 'active',
      })
      .where(eq(moduleRegistryStates.moduleId, 'm2-reporting'));
  });

  it('7) runs dry-run and live data retention cycle purging expired sessions/invites/uploads/exports while preserving audit trails', async () => {
    const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const expiredSessionId = `mod12_exp_sess_${runId}`;

    await db.insert(authSessions).values({
      sessionId: expiredSessionId,
      userId: userAUserId,
      activeOrganizationId: Number(orgAId),
      authMethod: 'password',
      accessScope: 'user',
      tokenHash: crypto.randomBytes(32).toString('hex'),
      expiresAt: past,
    });

    const [expiredInvite] = await db
      .insert(userInvitations)
      .values({
        organizationId: Number(orgAId),
        email: `expired-${runId}@m2test.local`,
        invitedRole: 'org_user',
        tokenHash: crypto.randomBytes(32).toString('hex'),
        status: 'PENDING',
        expiresAt: past,
        invitedByUserId: adminAUserId,
      })
      .returning();

    const dryRun = await runDataRetentionCycle({
      scope: 'organization',
      organizationId: Number(orgAId),
      dryRun: true,
      actorUserId: adminAUserId,
      actorRole: 'org_admin',
    });
    createdRetentionRunIds.push(Number(dryRun.id));
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.purgedSessions).toBeGreaterThanOrEqual(1);
    expect(dryRun.purgedExpiredInvites).toBeGreaterThanOrEqual(1);

    const execRun = await runDataRetentionCycle({
      scope: 'organization',
      organizationId: Number(orgAId),
      dryRun: false,
      actorUserId: adminAUserId,
      actorRole: 'org_admin',
    });
    createdRetentionRunIds.push(Number(execRun.id));
    expect(execRun.dryRun).toBe(false);
    expect(execRun.purgedSessions).toBeGreaterThanOrEqual(1);
    expect(execRun.purgedExpiredInvites).toBeGreaterThanOrEqual(1);

    const remainingSessions = await db
      .select()
      .from(authSessions)
      .where(eq(authSessions.sessionId, expiredSessionId));
    expect(remainingSessions).toHaveLength(0);

    const [updatedInvite] = await db
      .select()
      .from(userInvitations)
      .where(eq(userInvitations.id, expiredInvite.id));
    expect(updatedInvite.status).toBe('EXPIRED');

    // Audit trail remains preserved after retention cleanup
    const auditLogs = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, Number(orgAId)));
    expect(auditLogs.length).toBeGreaterThan(0);

    // Ensure Super Admin API endpoint for retention also validates cleanly
    const adminAClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminAToken,
      getOrganizationId: () => orgAId,
    });
    const historyRes = await adminAClient.get<{
      runs: DataRetentionRunRecord[];
    }>('/security/retention');
    expect(historyRes.data.runs.length).toBeGreaterThanOrEqual(2);
  });
});
