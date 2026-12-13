import crypto from 'node:crypto';
import { and, count, desc, eq, gt, isNull, ne, or } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  authSessions,
  passwordResetTokens,
  permissionDefinitions,
  roleDefinitions,
  rolePermissions,
  userCredentials,
  userRoleAssignments,
  users,
} from './schema.ts';
import type { AuditEventRecord, PaginatedResult } from '../shared/types/common.ts';
import {
  ROLE_PERMISSIONS,
  type AccountStatus,
  type ActiveSessionSummary,
  type PermissionKey,
  type PlatformRole,
  type UserSummaryRecord,
} from '../shared/types/tenant.ts';

function normalizeRole(value: string): PlatformRole {
  if (value === 'super_admin' || value === 'org_admin' || value === 'org_user') {
    return value;
  }
  return 'org_user';
}

function normalizeStatus(value: string): AccountStatus {
  if (
    value === 'active' ||
    value === 'invited' ||
    value === 'pending_activation' ||
    value === 'locked' ||
    value === 'suspended' ||
    value === 'disabled'
  ) {
    return value;
  }
  return 'active';
}

export function normalizeLoginId(value?: string | null): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export async function hasSuperAdminCredential(): Promise<boolean> {
  try {
    const rows = await db
      .select({ id: users.id })
      .from(users)
      .innerJoin(userCredentials, eq(userCredentials.userId, users.id))
      .where(eq(users.platformRole, 'super_admin'))
      .limit(1);

    return rows.length > 0;
  } catch (error) {
    throw new Error('Failed to check bootstrap state.', { cause: error });
  }
}

export async function bootstrapSuperAdminAccount(input: {
  email: string;
  loginId?: string | null;
  displayName: string | null;
  passwordHash: string;
}) {
  try {
    const normalizedEmail = input.email.trim().toLowerCase();
    const normalizedLoginId = normalizeLoginId(input.loginId);

    return await db.transaction(async (tx) => {
      const existingAdmins = await tx
        .select({ id: users.id })
        .from(users)
        .innerJoin(userCredentials, eq(userCredentials.userId, users.id))
        .where(eq(users.platformRole, 'super_admin'))
        .limit(1);

      if (existingAdmins.length > 0) {
        throw new Error('BOOTSTRAP_ALREADY_CLAIMED');
      }

      const existingByEmail = await tx
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      let userRow = existingByEmail[0];
      if (userRow) {
        const updated = await tx
          .update(users)
          .set({
            loginId: normalizedLoginId ?? userRow.loginId,
            displayName: input.displayName ?? userRow.displayName,
            platformRole: 'super_admin',
            accountStatus: 'active',
            updatedAt: new Date(),
          })
          .where(eq(users.id, userRow.id))
          .returning();
        userRow = updated[0];
      } else {
        const inserted = await tx
          .insert(users)
          .values({
            uid: `local_${crypto.randomUUID()}`,
            loginId: normalizedLoginId,
            email: normalizedEmail,
            displayName: input.displayName,
            platformRole: 'super_admin',
            accountStatus: 'active',
          })
          .returning();
        userRow = inserted[0];
      }

      await tx
        .insert(userCredentials)
        .values({
          userId: userRow.id,
          passwordHash: input.passwordHash,
          algorithm: 'scrypt',
          failedAttempts: 0,
        })
        .onConflictDoUpdate({
          target: userCredentials.userId,
          set: {
            passwordHash: input.passwordHash,
            failedAttempts: 0,
            lockedUntil: null,
            passwordChangedAt: new Date(),
            updatedAt: new Date(),
          },
        });

      return {
        id: userRow.id,
        uid: userRow.uid,
        loginId: userRow.loginId,
        email: userRow.email,
        displayName: userRow.displayName,
        platformRole: normalizeRole(userRow.platformRole),
        accountStatus: normalizeStatus(userRow.accountStatus),
      };
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'BOOTSTRAP_ALREADY_CLAIMED') {
      throw error;
    }
    throw new Error('Failed to create initial Super Admin account.', {
      cause: error,
    });
  }
}

export async function createLocalUserWithCredentials(input: {
  email: string;
  loginId?: string | null;
  displayName: string | null;
  platformRole: PlatformRole;
  passwordHash: string;
}) {
  try {
    const normalizedEmail = input.email.trim().toLowerCase();
    const normalizedLoginId = normalizeLoginId(input.loginId);
    return await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(users)
        .values({
          uid: `local_${crypto.randomUUID()}`,
          loginId: normalizedLoginId,
          email: normalizedEmail,
          displayName: input.displayName,
          platformRole: input.platformRole,
          accountStatus: 'active',
        })
        .returning();

      const userRow = inserted[0];
      await tx.insert(userCredentials).values({
        userId: userRow.id,
        passwordHash: input.passwordHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
      });

      return {
        id: userRow.id,
        uid: userRow.uid,
        loginId: userRow.loginId,
        email: userRow.email,
        displayName: userRow.displayName,
        platformRole: normalizeRole(userRow.platformRole),
        accountStatus: normalizeStatus(userRow.accountStatus),
      };
    });
  } catch (error) {
    throw new Error('Failed to create user account.', { cause: error });
  }
}

export async function findUserWithCredentialsByIdentifier(identifier: string) {
  try {
    const trimmed = identifier.trim();
    const normalizedLower = trimmed.toLowerCase();
    const normalizedUpper = trimmed.toUpperCase();
    if (!normalizedLower) {
      return null;
    }
    const rows = await db
      .select({
        user: users,
        credential: userCredentials,
      })
      .from(users)
      .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
      .where(
        or(
          eq(users.loginId, normalizedLower),
          eq(users.email, normalizedLower),
          eq(users.assignedUid, normalizedUpper),
        ),
      )
      .limit(1);

    if (rows.length === 0) {
      return null;
    }

    const { user, credential } = rows[0];
    return {
      user: {
        id: user.id,
        uid: user.uid,
        loginId: user.loginId,
        assignedUid: user.assignedUid ?? null,
        email: user.email,
        displayName: user.displayName,
        platformRole: normalizeRole(user.platformRole),
        accountStatus: normalizeStatus(user.accountStatus),
        lastLoginAt: user.lastLoginAt,
      },
      credential: credential
        ? {
            id: credential.id,
            passwordHash: credential.passwordHash,
            failedAttempts: credential.failedAttempts,
            lockedUntil: credential.lockedUntil,
            mustChangePassword: credential.mustChangePassword,
            tempPasswordExpiresAt: credential.tempPasswordExpiresAt,
          }
        : null,
    };
  } catch (error) {
    throw new Error('Failed to look up user credentials.', { cause: error });
  }
}

export async function findUserWithCredentialsById(userId: number) {
  try {
    const rows = await db
      .select({
        user: users,
        credential: userCredentials,
      })
      .from(users)
      .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);

    if (rows.length === 0) {
      return null;
    }

    const { user, credential } = rows[0];
    return {
      user: {
        id: user.id,
        uid: user.uid,
        loginId: user.loginId,
        assignedUid: user.assignedUid ?? null,
        email: user.email,
        displayName: user.displayName,
        platformRole: normalizeRole(user.platformRole),
        accountStatus: normalizeStatus(user.accountStatus),
        lastLoginAt: user.lastLoginAt,
      },
      credential: credential
        ? {
            id: credential.id,
            passwordHash: credential.passwordHash,
            failedAttempts: credential.failedAttempts,
            lockedUntil: credential.lockedUntil,
            mustChangePassword: credential.mustChangePassword,
            tempPasswordExpiresAt: credential.tempPasswordExpiresAt,
          }
        : null,
    };
  } catch (error) {
    throw new Error('Failed to look up user credentials.', { cause: error });
  }
}

export async function findUserWithCredentialsByEmail(email: string) {
  return findUserWithCredentialsByIdentifier(email);
}

export async function recordFailedLoginAttempt(input: {
  userId: number;
  maxAttempts: number;
  lockoutMinutes: number;
}) {
  try {
    const rows = await db
      .select()
      .from(userCredentials)
      .where(eq(userCredentials.userId, input.userId))
      .limit(1);

    if (rows.length === 0) {
      return { failedAttempts: 0, lockedUntil: null, lockedJustNow: false };
    }

    const current = rows[0];
    const now = new Date();
    const nextAttempts = current.failedAttempts + 1;
    const shouldLock = nextAttempts >= input.maxAttempts;
    const lockedUntil = shouldLock
      ? new Date(now.getTime() + input.lockoutMinutes * 60 * 1000)
      : current.lockedUntil;

    await db
      .update(userCredentials)
      .set({
        failedAttempts: nextAttempts,
        lockedUntil,
        lastFailedAt: now,
        updatedAt: now,
      })
      .where(eq(userCredentials.userId, input.userId));

    return {
      failedAttempts: nextAttempts,
      lockedUntil,
      lockedJustNow: shouldLock,
    };
  } catch (error) {
    throw new Error('Failed to update login attempt tracking.', {
      cause: error,
    });
  }
}

export async function resetFailedLoginAttempts(userId: number): Promise<void> {
  try {
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(userCredentials)
        .set({
          failedAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(userCredentials.userId, userId));

      await tx
        .update(users)
        .set({
          lastLoginAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, userId));
    });
  } catch (error) {
    throw new Error('Failed to record successful login state.', {
      cause: error,
    });
  }
}

export async function createAuthSession(input: {
  sessionId: string;
  tokenHash: string;
  userId: number;
  activeOrganizationId: number | null;
  authMethod: 'password' | 'firebase';
  ipAddress: string | null;
  userAgent: string | null;
  expiresAt: Date;
}) {
  try {
    const inserted = await db
      .insert(authSessions)
      .values({
        sessionId: input.sessionId,
        tokenHash: input.tokenHash,
        userId: input.userId,
        activeOrganizationId: input.activeOrganizationId,
        authMethod: input.authMethod,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        expiresAt: input.expiresAt,
      })
      .returning();

    return inserted[0];
  } catch (error) {
    throw new Error('Failed to create authenticated session.', {
      cause: error,
    });
  }
}

export async function findSessionWithUserByTokenHash(tokenHash: string) {
  try {
    const rows = await db
      .select({
        session: authSessions,
        user: users,
        credentialMustChange: userCredentials.mustChangePassword,
      })
      .from(authSessions)
      .innerJoin(users, eq(authSessions.userId, users.id))
      .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
      .where(eq(authSessions.tokenHash, tokenHash))
      .limit(1);

    if (rows.length === 0) {
      return null;
    }

    const { session, user, credentialMustChange } = rows[0];
    return {
      session,
      user: {
        id: user.id,
        uid: user.uid,
        loginId: user.loginId,
        assignedUid: user.assignedUid ?? null,
        email: user.email,
        displayName: user.displayName,
        platformRole: normalizeRole(user.platformRole),
        accountStatus: normalizeStatus(user.accountStatus),
        mustChangePassword: Boolean(credentialMustChange),
      },
    };
  } catch (error) {
    throw new Error('Failed to validate session.', { cause: error });
  }
}

export async function touchAuthSessionActivity(sessionId: string): Promise<void> {
  try {
    await db
      .update(authSessions)
      .set({ lastActivityAt: new Date() })
      .where(eq(authSessions.sessionId, sessionId));
  } catch {
    // Non-fatal activity timestamp update
  }
}

export async function revokeAuthSessionByTokenHash(
  tokenHash: string,
  reason: string,
): Promise<boolean> {
  try {
    const updated = await db
      .update(authSessions)
      .set({
        revokedAt: new Date(),
        revokedReason: reason,
      })
      .where(
        and(
          eq(authSessions.tokenHash, tokenHash),
          isNull(authSessions.revokedAt),
        ),
      )
      .returning({ sessionId: authSessions.sessionId });

    return updated.length > 0;
  } catch (error) {
    throw new Error('Failed to terminate session.', { cause: error });
  }
}

export async function revokeAuthSessionByIdForUser(
  sessionId: string,
  userId: number,
  reason: string,
): Promise<boolean> {
  try {
    const updated = await db
      .update(authSessions)
      .set({
        revokedAt: new Date(),
        revokedReason: reason,
      })
      .where(
        and(
          eq(authSessions.sessionId, sessionId),
          eq(authSessions.userId, userId),
          isNull(authSessions.revokedAt),
        ),
      )
      .returning({ sessionId: authSessions.sessionId });

    return updated.length > 0;
  } catch (error) {
    throw new Error('Failed to revoke session.', { cause: error });
  }
}

export async function listUserSessions(
  userId: number,
  currentSessionId?: string,
): Promise<ActiveSessionSummary[]> {
  try {
    const now = new Date();
    const rows = await db
      .select()
      .from(authSessions)
      .where(
        and(
          eq(authSessions.userId, userId),
          isNull(authSessions.revokedAt),
          gt(authSessions.expiresAt, now),
        ),
      )
      .orderBy(desc(authSessions.lastActivityAt))
      .limit(20);

    return rows.map((row) => ({
      sessionId: row.sessionId,
      authMethod: row.authMethod === 'firebase' ? 'firebase' : 'password',
      createdAt: row.createdAt.toISOString(),
      lastActivityAt: row.lastActivityAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: Boolean(currentSessionId && row.sessionId === currentSessionId),
    }));
  } catch (error) {
    throw new Error('Failed to list active sessions.', { cause: error });
  }
}

export async function createPasswordResetTokenRecord(input: {
  userId: number;
  tokenHash: string;
  expiresAt: Date;
  requestedIp: string | null;
}): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      // Invalidate any prior unused reset tokens for this user
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(passwordResetTokens.userId, input.userId),
            isNull(passwordResetTokens.usedAt),
          ),
        );

      await tx.insert(passwordResetTokens).values({
        userId: input.userId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        requestedIp: input.requestedIp,
      });
    });
  } catch (error) {
    throw new Error('Failed to issue password reset token.', { cause: error });
  }
}

export async function consumePasswordResetTokenRecord(input: {
  tokenHash: string;
  newPasswordHash: string;
}): Promise<{ userId: number; email: string } | null> {
  try {
    const now = new Date();
    return await db.transaction(async (tx) => {
      const rows = await tx
        .select({
          reset: passwordResetTokens,
          user: users,
        })
        .from(passwordResetTokens)
        .innerJoin(users, eq(passwordResetTokens.userId, users.id))
        .where(
          and(
            eq(passwordResetTokens.tokenHash, input.tokenHash),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, now),
          ),
        )
        .limit(1);

      if (rows.length === 0) {
        return null;
      }

      const { reset, user } = rows[0];

      await tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(eq(passwordResetTokens.id, reset.id));

      await tx
        .insert(userCredentials)
        .values({
          userId: user.id,
          passwordHash: input.newPasswordHash,
          algorithm: 'scrypt',
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
          tempPasswordExpiresAt: null,
          passwordChangedAt: now,
        })
        .onConflictDoUpdate({
          target: userCredentials.userId,
          set: {
            passwordHash: input.newPasswordHash,
            failedAttempts: 0,
            lockedUntil: null,
            mustChangePassword: false,
            tempPasswordExpiresAt: null,
            passwordChangedAt: now,
            updatedAt: now,
          },
        });

      // Revoke all active sessions on password reset
      await tx
        .update(authSessions)
        .set({
          revokedAt: now,
          revokedReason: 'password_reset',
        })
        .where(
          and(
            eq(authSessions.userId, user.id),
            isNull(authSessions.revokedAt),
          ),
        );

      return { userId: user.id, email: user.email };
    });
  } catch (error) {
    throw new Error('Failed to complete password reset.', { cause: error });
  }
}

export async function updateUserPasswordClearTempFlag(input: {
  userId: number;
  newPasswordHash: string;
  preserveSessionId?: string;
}): Promise<{ revokedOtherSessions: number }> {
  try {
    const now = new Date();
    return await db.transaction(async (tx) => {
      await tx
        .insert(userCredentials)
        .values({
          userId: input.userId,
          passwordHash: input.newPasswordHash,
          algorithm: 'scrypt',
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
          tempPasswordExpiresAt: null,
          passwordChangedAt: now,
        })
        .onConflictDoUpdate({
          target: userCredentials.userId,
          set: {
            passwordHash: input.newPasswordHash,
            failedAttempts: 0,
            lockedUntil: null,
            mustChangePassword: false,
            tempPasswordExpiresAt: null,
            passwordChangedAt: now,
            updatedAt: now,
          },
        });

      const sessionCond = input.preserveSessionId
        ? and(
            eq(authSessions.userId, input.userId),
            isNull(authSessions.revokedAt),
            ne(authSessions.sessionId, input.preserveSessionId),
          )
        : and(
            eq(authSessions.userId, input.userId),
            isNull(authSessions.revokedAt),
          );

      const revoked = await tx
        .update(authSessions)
        .set({
          revokedAt: now,
          revokedReason: 'password_changed',
        })
        .where(sessionCond)
        .returning({ sessionId: authSessions.sessionId });

      return { revokedOtherSessions: revoked.length };
    });
  } catch (error) {
    throw new Error('Failed to update user password.', { cause: error });
  }
}

const ROLE_METADATA: Record<
  PlatformRole,
  { displayName: string; description: string }
> = {
  super_admin: {
    displayName: 'Super Admin',
    description:
      'Platform-level governance, multi-tenant administration, role assignment, and global audit visibility.',
  },
  org_admin: {
    displayName: 'Organization Admin',
    description:
      'Organization-scoped administration, member oversight, submission reviews, and organization audit visibility.',
  },
  org_user: {
    displayName: 'Organization User',
    description:
      'Assigned organization member accessing M2 Validation, Collect, Analysis, and personal activity.',
  },
};

export async function syncRbacDefinitionsToDatabase(): Promise<void> {
  try {
    const allPermissionKeys = new Set<PermissionKey>();
    for (const perms of Object.values(ROLE_PERMISSIONS)) {
      for (const p of perms) {
        allPermissionKeys.add(p);
      }
    }

    const permissionIdByKey = new Map<string, number>();
    for (const key of allPermissionKeys) {
      const inserted = await db
        .insert(permissionDefinitions)
        .values({
          key,
          description: `Permission: ${key}`,
        })
        .onConflictDoUpdate({
          target: permissionDefinitions.key,
          set: { description: `Permission: ${key}` },
        })
        .returning({ id: permissionDefinitions.id });
      permissionIdByKey.set(key, inserted[0].id);
    }

    for (const [code, meta] of Object.entries(ROLE_METADATA) as [
      PlatformRole,
      { displayName: string; description: string },
    ][]) {
      const insertedRole = await db
        .insert(roleDefinitions)
        .values({
          code,
          displayName: meta.displayName,
          description: meta.description,
        })
        .onConflictDoUpdate({
          target: roleDefinitions.code,
          set: {
            displayName: meta.displayName,
            description: meta.description,
          },
        })
        .returning({ id: roleDefinitions.id });

      const roleId = insertedRole[0].id;
      for (const permKey of ROLE_PERMISSIONS[code]) {
        const permId = permissionIdByKey.get(permKey);
        if (permId) {
          await db
            .insert(rolePermissions)
            .values({ roleId, permissionId: permId })
            .onConflictDoNothing();
        }
      }
    }
  } catch (error) {
    throw new Error('Failed to synchronize RBAC definitions.', { cause: error });
  }
}

export async function listUsersPaginatedForAdmin(input: {
  page: number;
  limit: number;
}): Promise<PaginatedResult<UserSummaryRecord>> {
  try {
    const offset = (input.page - 1) * input.limit;
    const [totalRow] = await db.select({ total: count() }).from(users);
    const total = Number(totalRow?.total ?? 0);

    const rows = await db
      .select()
      .from(users)
      .orderBy(desc(users.createdAt))
      .limit(input.limit)
      .offset(offset);

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items: rows.map((u) => ({
        id: String(u.id),
        loginId: u.loginId,
        assignedUid: u.assignedUid ?? null,
        email: u.email,
        displayName: u.displayName,
        platformRole: normalizeRole(u.platformRole),
        accountStatus: normalizeStatus(u.accountStatus),
        lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
        createdAt: u.createdAt.toISOString(),
      })),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to list platform users.', { cause: error });
  }
}

export async function assignUserPlatformRole(input: {
  targetUserId: number;
  newRole: PlatformRole;
  assignedByUserId: number;
}): Promise<UserSummaryRecord | null> {
  try {
    return await db.transaction(async (tx) => {
      const updated = await tx
        .update(users)
        .set({
          platformRole: input.newRole,
          updatedAt: new Date(),
        })
        .where(eq(users.id, input.targetUserId))
        .returning();

      if (updated.length === 0) {
        return null;
      }

      const roleRows = await tx
        .select({ id: roleDefinitions.id })
        .from(roleDefinitions)
        .where(eq(roleDefinitions.code, input.newRole))
        .limit(1);

      if (roleRows[0]) {
        await tx.insert(userRoleAssignments).values({
          userId: input.targetUserId,
          roleId: roleRows[0].id,
          organizationId: null,
          assignedByUserId: input.assignedByUserId,
        });
      }

      const u = updated[0];
      return {
        id: String(u.id),
        loginId: u.loginId,
        assignedUid: u.assignedUid ?? null,
        email: u.email,
        displayName: u.displayName,
        platformRole: normalizeRole(u.platformRole),
        accountStatus: normalizeStatus(u.accountStatus),
        lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
        createdAt: u.createdAt.toISOString(),
      };
    });
  } catch (error) {
    throw new Error('Failed to assign user role.', { cause: error });
  }
}

export async function listPersonalAuditEventsPaginated(input: {
  userId: number;
  page: number;
  limit: number;
}): Promise<PaginatedResult<AuditEventRecord>> {
  try {
    const offset = (input.page - 1) * input.limit;
    const whereClause = eq(auditEvents.actorUserId, input.userId);

    const [totalRow] = await db
      .select({ total: count() })
      .from(auditEvents)
      .where(whereClause);
    const total = Number(totalRow?.total ?? 0);

    const rows = await db
      .select()
      .from(auditEvents)
      .where(whereClause)
      .orderBy(desc(auditEvents.createdAt))
      .limit(input.limit)
      .offset(offset);

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items: rows.map((row) => ({
        id: String(row.id),
        organizationId: row.organizationId ? String(row.organizationId) : null,
        actorUserId: row.actorUserId ? String(row.actorUserId) : null,
        actorRole: row.actorRole,
        action: row.action as AuditEventRecord['action'],
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        metadata: row.metadata ?? {},
        requestId: row.requestId ?? undefined,
        createdAt: row.createdAt.toISOString(),
      })),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to load personal activity.', { cause: error });
  }
}
