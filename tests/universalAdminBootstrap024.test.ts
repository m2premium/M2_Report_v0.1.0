import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureLockedPrimarySuperAdmin } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import { userCredentials, users } from '../src/db/schema.ts';
import * as passwordModule from '../src/server/auth/password.ts';
import {
  getServerEnv,
  resetServerEnvCacheForTest,
} from '../src/server/config/env.ts';
import { ROLE_PERMISSIONS } from '../src/shared/types/tenant.ts';

describe('M2-UNIVERSAL-ADMIN-024: Protected Owner Bootstrap & Secret Hygiene', () => {
  let ownerUserId = 0;
  let originalCred: typeof userCredentials.$inferSelect | null = null;
  let originalSecretEnv: string | undefined;

  beforeAll(async () => {
    originalSecretEnv = process.env.M2_BOOTSTRAP_ADMIN_PASSWORD;

    const existingOwnerRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, passwordModule.LOCKED_SUPER_ADMIN_EMAIL))
      .limit(1);

    if (existingOwnerRows[0]) {
      ownerUserId = existingOwnerRows[0].id;
      const [cred] = await db
        .select()
        .from(userCredentials)
        .where(eq(userCredentials.userId, ownerUserId))
        .limit(1);
      originalCred = cred ?? null;
    }
  });

  afterAll(async () => {
    if (originalSecretEnv === undefined) {
      delete process.env.M2_BOOTSTRAP_ADMIN_PASSWORD;
    } else {
      process.env.M2_BOOTSTRAP_ADMIN_PASSWORD = originalSecretEnv;
    }
    resetServerEnvCacheForTest();

    if (ownerUserId > 0) {
      if (originalCred) {
        await db
          .update(userCredentials)
          .set({
            passwordHash: originalCred.passwordHash,
            algorithm: originalCred.algorithm,
            failedAttempts: originalCred.failedAttempts,
            lockedUntil: originalCred.lockedUntil,
            lastFailedAt: originalCred.lastFailedAt,
            mustChangePassword: originalCred.mustChangePassword,
            optionalPasswordChange: originalCred.optionalPasswordChange,
            tempPasswordExpiresAt: originalCred.tempPasswordExpiresAt,
            passwordChangedAt: originalCred.passwordChangedAt,
          })
          .where(eq(userCredentials.userId, ownerUserId));
      } else {
        await db
          .delete(userCredentials)
          .where(eq(userCredentials.userId, ownerUserId));
      }
    }
  });

  it('auto-detects the canonical owner role strictly from RBAC definitions', () => {
    const canonicalRoles = Object.keys(ROLE_PERMISSIONS);
    expect(canonicalRoles.length).toBe(3);
    expect(passwordModule.resolveBootstrapOwnerRole(canonicalRoles)).toBe(
      'super_admin',
    );
    expect(passwordModule.resolveBootstrapOwnerRole(['admin', 'user'])).toBe(
      'admin',
    );
    expect(() =>
      passwordModule.resolveBootstrapOwnerRole(['only_one']),
    ).toThrow(/Ambiguous RBAC/);
    expect(() =>
      passwordModule.resolveBootstrapOwnerRole(['org_admin', 'org_user']),
    ).toThrow(/Ambiguous RBAC/);
    expect(() =>
      passwordModule.resolveBootstrapOwnerRole(['owner', 'manager', 'user']),
    ).toThrow(/Ambiguous RBAC/);
  });

  it('does not expose any hardcoded owner password in the password module', () => {
    expect(passwordModule.LOCKED_SUPER_ADMIN_EMAIL).toBe(
      'm2premium.bus@gmail.com',
    );
    expect(
      Object.prototype.hasOwnProperty.call(
        passwordModule,
        'LOCKED_SUPER_ADMIN_PASSWORD',
      ),
    ).toBe(false);
  });

  it('reads M2_BOOTSTRAP_ADMIN_PASSWORD cleanly through server env configuration', () => {
    const testSecret = `EnvTest#${crypto.randomBytes(6).toString('hex')}!9`;

    delete process.env.M2_BOOTSTRAP_ADMIN_PASSWORD;
    resetServerEnvCacheForTest();
    expect(getServerEnv().bootstrapAdminPasswordConfigured).toBe(false);
    expect(getServerEnv().bootstrapAdminPassword).toBe('');

    process.env.M2_BOOTSTRAP_ADMIN_PASSWORD = testSecret;
    resetServerEnvCacheForTest();
    expect(getServerEnv().bootstrapAdminPasswordConfigured).toBe(true);
    expect(getServerEnv().bootstrapAdminPassword).toBe(testSecret);
  });

  it('is idempotent on repeated calls and never overwrites an existing hash or lockout state', async () => {
    const initialSecret = `BootInit#${crypto.randomBytes(6).toString('hex')}!9`;
    process.env.M2_BOOTSTRAP_ADMIN_PASSWORD = initialSecret;
    resetServerEnvCacheForTest();

    const first = await ensureLockedPrimarySuperAdmin();
    ownerUserId = first.id;
    expect(first.email).toBe('m2premium.bus@gmail.com');
    expect(first.role).toBe('super_admin');
    expect(first.credentialConfigured).toBe(true);
    expect(first.secretMissing).toBe(false);

    // Ensure a controlled credential state with simulated failed attempts & lockout
    const sentinelHash = await passwordModule.hashPassword(
      `Sentinel#${crypto.randomBytes(6).toString('hex')}!9`,
    );
    const futureLock = new Date(Date.now() + 10 * 60_000);
    await db
      .update(userCredentials)
      .set({
        passwordHash: sentinelHash,
        failedAttempts: 4,
        lockedUntil: futureLock,
      })
      .where(eq(userCredentials.userId, ownerUserId));

    // Rotating env secret or re-running bootstrap MUST NOT reset passwordHash or clear lockout
    process.env.M2_BOOTSTRAP_ADMIN_PASSWORD = `RotatedEnv#${crypto.randomBytes(6).toString('hex')}!9`;
    resetServerEnvCacheForTest();

    const second = await ensureLockedPrimarySuperAdmin();
    expect(second.id).toBe(first.id);
    expect(second.role).toBe('super_admin');

    const matchingUsers = await db
      .select({ id: users.id, platformRole: users.platformRole })
      .from(users)
      .where(eq(users.email, 'm2premium.bus@gmail.com'));
    expect(matchingUsers.length).toBe(1);
    expect(matchingUsers[0]?.platformRole).toBe('super_admin');

    const [credAfter] = await db
      .select({
        passwordHash: userCredentials.passwordHash,
        failedAttempts: userCredentials.failedAttempts,
        lockedUntil: userCredentials.lockedUntil,
      })
      .from(userCredentials)
      .where(eq(userCredentials.userId, ownerUserId))
      .limit(1);

    expect(credAfter?.passwordHash).toBe(sentinelHash);
    expect(credAfter?.failedAttempts).toBe(4);
    expect(credAfter?.lockedUntil?.getTime()).toBe(futureLock.getTime());
  });
});
