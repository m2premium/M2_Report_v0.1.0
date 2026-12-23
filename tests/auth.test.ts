import crypto from 'node:crypto';
import http from 'node:http';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLocalUserWithCredentials,
  createPasswordResetTokenRecord,
  findSessionWithUserByTokenHash,
} from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  createOrganizationWithAdmin,
} from '../src/db/repositories.ts';
import {
  auditEvents,
  authSessions,
  organizationMemberships,
  organizations,
  passwordResetTokens,
  securityAlerts,
  userCredentials,
  users,
} from '../src/db/schema.ts';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  validatePasswordStrength,
  verifyDummyPassword,
  verifyPassword,
} from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';

describe('Module 001: Password Hashing & Rate Limiter Unit Tests', () => {
  it('hashes passwords with scrypt + unique random salt and verifies securely', async () => {
    const plain = 'M2Report!Strong2026';
    const h1 = await hashPassword(plain);
    const h2 = await hashPassword(plain);

    expect(h1).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain(plain);

    expect(await verifyPassword(plain, h1)).toBe(true);
    expect(await verifyPassword('WrongPass123!', h1)).toBe(false);
    expect(await verifyPassword(plain, 'invalid-format')).toBe(false);
    await expect(verifyDummyPassword(plain)).resolves.toBeUndefined();
  });

  it('enforces password strength rules', () => {
    expect(validatePasswordStrength('short1A').valid).toBe(false);
    expect(validatePasswordStrength('alllowercase12').valid).toBe(false);
    expect(validatePasswordStrength('ALLUPPERCASE12').valid).toBe(false);
    expect(validatePasswordStrength('NoDigitsHereAtAll').valid).toBe(false);
    expect(validatePasswordStrength('ValidStrongPass123').valid).toBe(true);
  });

  it('enforces sliding-window rate limits with Retry-After seconds', () => {
    const limiter = new SlidingWindowRateLimiter({
      maxAttempts: 3,
      windowMs: 60_000,
    });
    expect(limiter.consume('ip:user', 1000).allowed).toBe(true);
    expect(limiter.consume('ip:user', 2000).allowed).toBe(true);
    expect(limiter.consume('ip:user', 3000).allowed).toBe(true);

    const blocked = limiter.consume('ip:user', 4000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Window expires after 60s
    expect(limiter.consume('ip:user', 62_000).allowed).toBe(true);
  });
});

describe('Module 001: Full-Stack Auth, Sessions, RBAC & Tenant Isolation Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const superAdminEmail = `super-${runId}@m2test.local`;
  const orgAdminEmail = `orgadmin-${runId}@m2test.local`;
  const orgUserEmail = `orguser-${runId}@m2test.local`;
  const validPassword = 'M2Report#Test2026';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];

  let superAdminUserId = 0;
  let orgAdminUserId = 0;
  let orgUserId = 0;
  let orgAId = '';
  let orgBId = '';

  let server: http.Server;
  let baseUrl = '';
  let loginLimiter: SlidingWindowRateLimiter;
  let baselineAlertId = 0;

  beforeAll(async () => {
    const [latestAlert] = await db
      .select({ id: securityAlerts.id })
      .from(securityAlerts)
      .orderBy(desc(securityAlerts.id))
      .limit(1);
    baselineAlertId = latestAlert?.id ?? 0;

    loginLimiter = new SlidingWindowRateLimiter({
      maxAttempts: 25,
      windowMs: 60_000,
    });

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/v1', createV1Router({ loginLimiter }));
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

    const passwordHash = await hashPassword(validPassword);

    const superUser = await createLocalUserWithCredentials({
      email: superAdminEmail,
      displayName: 'Test Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    superAdminUserId = superUser.id;
    createdUserIds.push(superUser.id);

    const adminUser = await createLocalUserWithCredentials({
      email: orgAdminEmail,
      displayName: 'Test Org Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    orgAdminUserId = adminUser.id;
    createdUserIds.push(adminUser.id);

    const normalUser = await createLocalUserWithCredentials({
      email: orgUserEmail,
      displayName: 'Test Org User',
      platformRole: 'org_user',
      passwordHash,
    });
    orgUserId = normalUser.id;
    createdUserIds.push(normalUser.id);

    const orgA = await createOrganizationWithAdmin({
      name: `Org Alpha ${runId}`,
      slug: `org-alpha-${runId}`,
      creatorUserId: orgAdminUserId,
      creatorCurrentPlatformRole: 'org_admin',
    });
    orgAId = orgA.id;
    createdOrgIds.push(Number(orgA.id));

    const orgB = await createOrganizationWithAdmin({
      name: `Org Beta ${runId}`,
      slug: `org-beta-${runId}`,
      creatorUserId: superAdminUserId,
      creatorCurrentPlatformRole: 'super_admin',
    });
    orgBId = orgB.id;
    createdOrgIds.push(Number(orgB.id));

    // Assign orgUser strictly to Org Alpha
    await db.insert(organizationMemberships).values({
      organizationId: Number(orgAId),
      userId: orgUserId,
      role: 'org_user',
      status: 'active',
    });
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db
        .delete(securityAlerts)
        .where(inArray(securityAlerts.targetUserId, createdUserIds));
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds));
      await db
        .delete(passwordResetTokens)
        .where(inArray(passwordResetTokens.userId, createdUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds));
    }
    if (createdOrgIds.length > 0) {
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await db
      .delete(securityAlerts)
      .where(
        and(
          gt(securityAlerts.id, baselineAlertId),
          eq(securityAlerts.category, 'auth'),
          inArray(securityAlerts.alertCode, [
            'ACCOUNT_LOCKED',
            'FAILED_LOGIN_BURST',
          ]),
          sql`${securityAlerts.metadata}->>'ipSummary' = 'loopback'`,
        ),
      );

    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('authenticates Super Admin, Organization Admin, and Organization User with hashed session tokens', async () => {
    const anonClient = new M2ApiClient({ baseUrl });

    const superRes = await anonClient.post<{
      token: string;
      sessionId: string;
      principal: { platformRole: string; email: string };
    }>('/auth/login', { email: superAdminEmail, password: validPassword });
    expect(superRes.data.principal.platformRole).toBe('super_admin');
    expect(superRes.data.token.length).toBeGreaterThan(20);

    // Session token stored in DB must be hashed (never plaintext)
    const dbSession = await findSessionWithUserByTokenHash(
      hashToken(superRes.data.token),
    );
    expect(dbSession).not.toBeNull();
    expect(dbSession?.session.tokenHash).not.toBe(superRes.data.token);

    const orgAdminRes = await anonClient.post<{
      token: string;
      principal: { platformRole: string };
    }>('/auth/login', { email: orgAdminEmail, password: validPassword });
    expect(orgAdminRes.data.principal.platformRole).toBe('org_admin');

    const orgUserRes = await anonClient.post<{
      token: string;
      principal: { platformRole: string };
    }>('/auth/login', { email: orgUserEmail, password: validPassword });
    expect(orgUserRes.data.principal.platformRole).toBe('org_user');
  });

  it('enforces RBAC route permissions and blocks cross-tenant access', async () => {
    const anonClient = new M2ApiClient({ baseUrl });

    const superLogin = await anonClient.post<{ token: string }>(
      '/auth/login',
      { email: superAdminEmail, password: validPassword },
    );
    const adminLogin = await anonClient.post<{ token: string }>(
      '/auth/login',
      { email: orgAdminEmail, password: validPassword },
    );
    const userLogin = await anonClient.post<{ token: string }>(
      '/auth/login',
      { email: orgUserEmail, password: validPassword },
    );

    const superClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => superLogin.data.token,
    });
    const orgAdminOnOrgA = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminLogin.data.token,
      getOrganizationId: () => orgAId,
    });
    const orgAdminOnOrgB = new M2ApiClient({
      baseUrl,
      getAccessToken: () => adminLogin.data.token,
      getOrganizationId: () => orgBId,
    });
    const orgUserOnOrgA = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userLogin.data.token,
      getOrganizationId: () => orgAId,
    });
    const orgUserOnOrgB = new M2ApiClient({
      baseUrl,
      getAccessToken: () => userLogin.data.token,
      getOrganizationId: () => orgBId,
    });

    // Super Admin can access /admin/roles
    const rolesRes = await superClient.get<{ roles: unknown[] }>('/admin/roles');
    expect(rolesRes.data.roles).toHaveLength(3);

    // Org Admin & Org User CANNOT access /admin/roles
    await expect(orgAdminOnOrgA.get('/admin/roles')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(orgUserOnOrgA.get('/admin/roles')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Org Admin CAN access their own Org A queue & audit events
    const queueRes = await orgAdminOnOrgA.get<{ organizationId: string }>(
      '/org/submissions/queue',
    );
    expect(queueRes.data.organizationId).toBe(orgAId);
    await expect(orgAdminOnOrgA.get('/audit-events')).resolves.toMatchObject({
      ok: true,
    });

    // Org User CANNOT access Org A approval queue or Org A audit log
    await expect(
      orgUserOnOrgA.get('/org/submissions/queue'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(orgUserOnOrgA.get('/audit-events')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Org User CAN access their own personal activity
    await expect(orgUserOnOrgA.get('/user/activity')).resolves.toMatchObject({
      ok: true,
    });

    // Cross-tenant isolation: neither Org Admin nor Org User of Org A can access Org B
    await expect(
      orgAdminOnOrgB.get('/org/submissions/queue'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(orgUserOnOrgB.get('/modules')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
  });

  it('rejects expired sessions, supports logout revocation, and blocks invalid credentials', async () => {
    const anonClient = new M2ApiClient({ baseUrl });

    // Invalid credentials
    await expect(
      anonClient.post('/auth/login', {
        email: orgUserEmail,
        password: 'WrongPassword123',
      }),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });

    // Valid login + logout termination
    const loginRes = await anonClient.post<{
      token: string;
      sessionId: string;
    }>('/auth/login', { email: orgUserEmail, password: validPassword });

    const userClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => loginRes.data.token,
    });

    await expect(userClient.get('/auth/session')).resolves.toMatchObject({
      ok: true,
    });

    await userClient.post('/auth/logout');

    // Token must no longer work after logout
    await expect(userClient.get('/auth/session')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });

    // Force-expire another session in DB and verify SESSION_EXPIRED
    const loginRes2 = await anonClient.post<{
      token: string;
      sessionId: string;
    }>('/auth/login', { email: orgUserEmail, password: validPassword });

    await db
      .update(authSessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(authSessions.sessionId, loginRes2.data.sessionId));

    const expiredClient = new M2ApiClient({
      baseUrl,
      getAccessToken: () => loginRes2.data.token,
    });
    await expect(expiredClient.get('/auth/session')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    });
  });

  it('enforces account lockout after repeated failed attempts and completes password reset', async () => {
    const lockoutEmail = `locktest-${runId}@m2test.local`;
    const initialHash = await hashPassword(validPassword);
    const lockUser = await createLocalUserWithCredentials({
      email: lockoutEmail,
      displayName: 'Lock Test User',
      platformRole: 'org_user',
      passwordHash: initialHash,
    });
    createdUserIds.push(lockUser.id);

    const anonClient = new M2ApiClient({ baseUrl });

    // 4 failed attempts return 401; 5th locks account (423)
    for (let i = 0; i < 4; i++) {
      await expect(
        anonClient.post('/auth/login', {
          email: lockoutEmail,
          password: 'BadPassword99',
        }),
      ).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    }

    await expect(
      anonClient.post('/auth/login', {
        email: lockoutEmail,
        password: 'BadPassword99',
      }),
    ).rejects.toMatchObject({ status: 423, code: 'ACCOUNT_LOCKED' });

    // Even correct password is blocked while locked
    await expect(
      anonClient.post('/auth/login', {
        email: lockoutEmail,
        password: validPassword,
      }),
    ).rejects.toMatchObject({ status: 423, code: 'ACCOUNT_LOCKED' });

    // Non-enumerating password reset request
    const resetReq = await anonClient.post<{ accepted: boolean }>(
      '/auth/password-reset/request',
      { email: lockoutEmail },
    );
    expect(resetReq.data.accepted).toBe(true);

    // Confirm password reset using issued token clears lockout & accepts new password
    const rawResetToken = generateOpaqueToken(32);
    await createPasswordResetTokenRecord({
      userId: lockUser.id,
      tokenHash: hashToken(rawResetToken),
      expiresAt: new Date(Date.now() + 300_000),
      requestedIp: '127.0.0.1',
    });

    const newPass = 'M2Report#Reset2026';
    await anonClient.post('/auth/password-reset/confirm', {
      token: rawResetToken,
      newPassword: newPass,
    });

    const loginAfterReset = await anonClient.post<{
      token: string;
      principal: { email: string };
    }>('/auth/login', { email: lockoutEmail, password: newPass });
    expect(loginAfterReset.data.principal.email).toBe(lockoutEmail);
  });

  it('rate limits excessive login requests with 429 RATE_LIMITED', async () => {
    const strictLimiter = new SlidingWindowRateLimiter({
      maxAttempts: 2,
      windowMs: 60_000,
    });

    const rateApp = express();
    rateApp.use(requestContextMiddleware);
    rateApp.use(express.json());
    rateApp.use('/api/v1', createV1Router({ loginLimiter: strictLimiter }));
    rateApp.use(errorHandlerMiddleware);

    let rateServer: http.Server;
    let rateBaseUrl = '';
    await new Promise<void>((resolve) => {
      rateServer = rateApp.listen(0, '127.0.0.1', () => {
        const addr = rateServer.address();
        if (addr && typeof addr !== 'string') {
          rateBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    try {
      const client = new M2ApiClient({ baseUrl: rateBaseUrl });
      await expect(
        client.post('/auth/login', {
          email: 'nobody@m2test.local',
          password: 'BadPassword1',
        }),
      ).rejects.toMatchObject({ status: 401 });

      await expect(
        client.post('/auth/login', {
          email: 'nobody@m2test.local',
          password: 'BadPassword1',
        }),
      ).rejects.toMatchObject({ status: 401 });

      await expect(
        client.post('/auth/login', {
          email: 'nobody@m2test.local',
          password: 'BadPassword1',
        }),
      ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    } finally {
      await new Promise<void>((resolve, reject) => {
        rateServer!.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
