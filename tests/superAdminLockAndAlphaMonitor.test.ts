import crypto from 'node:crypto';
import http from 'node:http';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLocalUserWithCredentials,
  ensureLockedPrimarySuperAdmin,
} from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  passwordResetTokens,
  securityAlerts,
  userCredentials,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import {
  LOCKED_SUPER_ADMIN_EMAIL,
  hashPassword,
} from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { M2ApiClient, M2ApiClientError } from '../src/shared/api/client.ts';
import type {
  AlphaMaintenanceExecutionResult,
  AlphaModuleHealthReport,
} from '../src/shared/types/alpha.ts';

describe('Locked Default Super Admin & Alpha Module Health Watchdog', () => {
  const runSuffix = `sa-mon-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const userPassword = 'StaffUserPass#2026!';
  const ephemeralSaPassword = `SaTest#${crypto.randomBytes(6).toString('hex')}!9`;

  let server: http.Server;
  let baseUrl = '';

  const createdUserIds: number[] = [];
  let lockedSuperAdminId = 0;
  let originalSaCred: typeof userCredentials.$inferSelect | null = null;
  let outsiderEmail = '';
  let outsiderUserId = 0;
  let orgUserEmail = '';
  let orgUserId = 0;

  let superAdminClient!: M2ApiClient;
  let orgUserClient!: M2ApiClient;
  let baselineAlertId = 0;

  beforeAll(async () => {
    const [latestAlert] = await db
      .select({ id: securityAlerts.id })
      .from(securityAlerts)
      .orderBy(desc(securityAlerts.id))
      .limit(1);
    baselineAlertId = latestAlert?.id ?? 0;

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '5mb' }));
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

    const lockedAdmin = await ensureLockedPrimarySuperAdmin();
    lockedSuperAdminId = lockedAdmin.id;

    // Snapshot any existing owner credential row so live DB credentials are preserved
    const [existingCred] = await db
      .select()
      .from(userCredentials)
      .where(eq(userCredentials.userId, lockedSuperAdminId))
      .limit(1);
    originalSaCred = existingCred ?? null;

    const ephemeralHash = await hashPassword(ephemeralSaPassword);
    if (existingCred) {
      await db
        .update(userCredentials)
        .set({
          passwordHash: ephemeralHash,
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
          optionalPasswordChange: false,
        })
        .where(eq(userCredentials.userId, lockedSuperAdminId));
    } else {
      await db.insert(userCredentials).values({
        userId: lockedSuperAdminId,
        passwordHash: ephemeralHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
        lockedUntil: null,
        mustChangePassword: false,
        optionalPasswordChange: false,
        passwordChangedAt: new Date(),
      });
    }

    const saAnon = new M2ApiClient({ baseUrl });
    const saLogin = await saAnon.post<{ token: string; principal: { email: string; platformRole: string } }>(
      '/auth/login',
      {
        email: LOCKED_SUPER_ADMIN_EMAIL,
        password: ephemeralSaPassword,
        accessScope: 'super_admin',
      },
    );
    expect(saLogin.data.principal.email).toBe(LOCKED_SUPER_ADMIN_EMAIL);
    expect(saLogin.data.principal.platformRole).toBe('super_admin');

    superAdminClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => saLogin.data.token,
    });

    const pwdHash = await hashPassword(userPassword);

    // Non-@m2test.local outsider email to verify strict production email exclusivity
    outsiderEmail = `outsider-${runSuffix}@example.org`;
    const outsider = await createLocalUserWithCredentials({
      email: outsiderEmail,
      loginId: `OUT-${runSuffix}`,
      displayName: 'Unauthorized User',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    outsiderUserId = outsider.id;
    createdUserIds.push(outsider.id);

    orgUserEmail = `staff-${runSuffix}@m2test.local`;
    const orgUser = await createLocalUserWithCredentials({
      email: orgUserEmail,
      loginId: `STF-${runSuffix}`,
      displayName: 'Standard Staff',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgUserId = orgUser.id;
    createdUserIds.push(orgUser.id);

    const staffAnon = new M2ApiClient({ baseUrl });
    const staffLogin = await staffAnon.post<{ token: string }>('/auth/login', {
      email: orgUserEmail,
      password: userPassword,
    });
    orgUserClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => staffLogin.data.token,
    });
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(passwordResetTokens)
        .where(inArray(passwordResetTokens.userId, createdUserIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (lockedSuperAdminId > 0) {
      if (originalSaCred) {
        await db
          .update(userCredentials)
          .set({
            passwordHash: originalSaCred.passwordHash,
            algorithm: originalSaCred.algorithm,
            failedAttempts: originalSaCred.failedAttempts,
            lockedUntil: originalSaCred.lockedUntil,
            lastFailedAt: originalSaCred.lastFailedAt,
            mustChangePassword: originalSaCred.mustChangePassword,
            optionalPasswordChange: originalSaCred.optionalPasswordChange,
            tempPasswordExpiresAt: originalSaCred.tempPasswordExpiresAt,
            passwordChangedAt: originalSaCred.passwordChangedAt,
          })
          .where(eq(userCredentials.userId, lockedSuperAdminId));
      } else {
        await db
          .delete(userCredentials)
          .where(eq(userCredentials.userId, lockedSuperAdminId));
      }
      await db
        .delete(securityAlerts)
        .where(
          and(
            gt(securityAlerts.id, baselineAlertId),
            eq(securityAlerts.targetUserId, lockedSuperAdminId),
            eq(securityAlerts.alertCode, 'FAILED_LOGIN_BURST'),
            sql`${securityAlerts.metadata}->>'ipSummary' = 'loopback'`,
          ),
        );
      await db
        .delete(authSessions)
        .where(eq(authSessions.userId, lockedSuperAdminId));
    }
    await db
      .delete(auditEvents)
      .where(eq(auditEvents.action, 'alpha.health_scanned'));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('locks Super Admin exclusively to m2premium.bus@gmail.com, blocks edits/demotions/resets, and enforces account lockout', async () => {
    expect(LOCKED_SUPER_ADMIN_EMAIL).toBe('m2premium.bus@gmail.com');

    // Non-authorized email is blocked from super_admin portal login
    const anonClient = new M2ApiClient({ baseUrl });
    await expect(
      anonClient.post('/auth/login', {
        email: outsiderEmail,
        password: userPassword,
        accessScope: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Promoting an outsider to super_admin is rejected
    await expect(
      superAdminClient.post('/admin/users/role', {
        userId: outsiderUserId,
        role: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Locked super admin cannot change password via self-service route
    await expect(
      superAdminClient.post('/auth/change-password', {
        currentPassword: ephemeralSaPassword,
        newPassword: 'NewChangedPass#2026!',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Locked super admin cannot be demoted, suspended, or password-reset
    await expect(
      superAdminClient.patch(`/admin/users/${lockedSuperAdminId}/status`, {
        accountStatus: 'suspended',
        reason: 'Attempted lock test',
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      superAdminClient.post(`/admin/users/${lockedSuperAdminId}/reset-password`, {
        newPassword: 'AttemptedReset#2026!',
        issueTemporaryPassword: false,
      }),
    ).rejects.toMatchObject({ status: 403 });

    const [beforeAttempts] = await db
      .select({ passwordHash: userCredentials.passwordHash })
      .from(userCredentials)
      .where(eq(userCredentials.userId, lockedSuperAdminId))
      .limit(1);

    // Repeated bad passwords trigger standard tracking & are NOT wiped by ensureLockedPrimarySuperAdmin()
    for (const badPwd of ['wrong-password-test', '123456', 'AnotherBad#1']) {
      await expect(
        anonClient.post('/auth/login', {
          email: LOCKED_SUPER_ADMIN_EMAIL,
          password: badPwd,
          accessScope: 'super_admin',
        }),
      ).rejects.toBeInstanceOf(M2ApiClientError);
    }

    await ensureLockedPrimarySuperAdmin();
    const [midCred] = await db
      .select({
        passwordHash: userCredentials.passwordHash,
        failedAttempts: userCredentials.failedAttempts,
      })
      .from(userCredentials)
      .where(eq(userCredentials.userId, lockedSuperAdminId))
      .limit(1);
    expect(midCred?.passwordHash).toBe(beforeAttempts?.passwordHash);
    expect(midCred?.failedAttempts).toBe(3);

    // Completing max failed attempts (default 5) engages real account lockout
    for (const badPwd of ['StillWrong#4', 'StillWrong#5']) {
      await expect(
        anonClient.post('/auth/login', {
          email: LOCKED_SUPER_ADMIN_EMAIL,
          password: badPwd,
          accessScope: 'super_admin',
        }),
      ).rejects.toBeInstanceOf(M2ApiClientError);
    }

    await ensureLockedPrimarySuperAdmin();
    const [lockedCred] = await db
      .select({
        failedAttempts: userCredentials.failedAttempts,
        lockedUntil: userCredentials.lockedUntil,
      })
      .from(userCredentials)
      .where(eq(userCredentials.userId, lockedSuperAdminId))
      .limit(1);
    expect(lockedCred?.failedAttempts).toBeGreaterThanOrEqual(5);
    expect(lockedCred?.lockedUntil).not.toBeNull();

    // Even valid password is blocked while lockout window is active
    await expect(
      anonClient.post('/auth/login', {
        email: LOCKED_SUPER_ADMIN_EMAIL,
        password: ephemeralSaPassword,
        accessScope: 'super_admin',
      }),
    ).rejects.toMatchObject({ status: 423 });

    // After authorized lockout clearance (simulated expiry), login works again
    await db
      .update(userCredentials)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(eq(userCredentials.userId, lockedSuperAdminId));

    const stillWorks = await anonClient.post<{
      principal: { email: string; mustChangePassword: boolean };
    }>('/auth/login', {
      email: LOCKED_SUPER_ADMIN_EMAIL,
      password: ephemeralSaPassword,
      accessScope: 'super_admin',
    });
    expect(stillWorks.data.principal.email).toBe(LOCKED_SUPER_ADMIN_EMAIL);
    expect(stillWorks.data.principal.mustChangePassword).toBe(false);
  });

  it('monitors all 12 M2 modules via Alpha Watchdog and enforces RBAC on maintenance execution', async () => {
    const healthRes = await superAdminClient.get<AlphaModuleHealthReport>(
      '/alpha/monitor/health',
    );
    const report = healthRes.data;

    expect(report.scope).toBe('platform');
    expect(report.summaryCounts.totalModules).toBe(12);
    expect(report.modules.length).toBe(12);
    expect(report.overallScore).toBeGreaterThanOrEqual(0);
    expect(report.overallScore).toBeLessThanOrEqual(100);

    const moduleIds = report.modules.map((m) => m.moduleId);
    expect(moduleIds).toContain('m2-core');
    expect(moduleIds).toContain('m2-users');
    expect(moduleIds).toContain('m2-sync-jobs');
    expect(moduleIds).toContain('m2-reporting');
    expect(moduleIds).toContain('m2-security');

    // Run full health check maintenance as Super Admin
    const maintRes = await superAdminClient.post<AlphaMaintenanceExecutionResult>(
      '/alpha/monitor/maintenance',
      {
        action: 'run_full_health_check',
        targetModuleId: null,
      },
    );
    expect(maintRes.data.action).toBe('run_full_health_check');
    expect(maintRes.data.status).toBe('COMPLETED');
    expect(maintRes.data.updatedReport.modules.length).toBe(12);

    // Org user only sees allowed modules (hidden modules excluded) and cannot execute maintenance
    const staffHealth = await orgUserClient.get<AlphaModuleHealthReport>(
      '/alpha/monitor/health',
    );
    const staffModuleIds = staffHealth.data.modules.map((m) => m.moduleId);
    expect(staffHealth.data.modules.length).toBe(9);
    expect(staffModuleIds).not.toContain('m2-sync-jobs');
    expect(staffModuleIds).not.toContain('m2-skin');
    expect(staffModuleIds).not.toContain('m2-security');
    expect(staffHealth.data.availableMaintenanceActions).toEqual([]);
    expect(staffHealth.data.scope).not.toBe('platform');

    await expect(
      orgUserClient.post('/alpha/monitor/maintenance', {
        action: 'recover_stuck_jobs',
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
