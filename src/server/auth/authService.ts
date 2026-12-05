import crypto from 'node:crypto';
import {
  bootstrapSuperAdminAccount,
  consumePasswordResetTokenRecord,
  createAuthSession,
  createPasswordResetTokenRecord,
  findSessionWithUserByTokenHash,
  findUserWithCredentialsByEmail,
  hasSuperAdminCredential,
  recordFailedLoginAttempt,
  resetFailedLoginAttempts,
  revokeAuthSessionByTokenHash,
  touchAuthSessionActivity,
} from '../../db/authRepository.ts';
import {
  getUserMemberships,
  upsertAuthenticatedUser,
} from '../../db/repositories.ts';
import type { AuthenticatedPrincipal } from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import {
  AccountLockedError,
  AuthenticationError,
  AuthorizationError,
  ConflictError,
  SessionExpiredError,
  ValidationError,
} from '../errors/AppError.ts';
import { auditLogger, authorizationService } from '../services/platformServices.ts';
import { adminAuth } from './firebaseAdmin.ts';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  validatePasswordStrength,
  verifyDummyPassword,
  verifyPassword,
} from './password.ts';

export async function getBootstrapStatus() {
  const claimed = await hasSuperAdminCredential();
  return { bootstrapRequired: !claimed };
}

export async function claimInitialSuperAdmin(input: {
  email: string;
  displayName?: string | null;
  password: string;
  ipAddress: string | null;
  userAgent: string | null;
  requestId?: string;
}) {
  const strength = validatePasswordStrength(input.password);
  if (!strength.valid) {
    throw new ValidationError(
      'Password does not meet security requirements.',
      strength.errors.map((message) => ({ field: 'password', message })),
    );
  }

  const passwordHash = await hashPassword(input.password);

  let user;
  try {
    user = await bootstrapSuperAdminAccount({
      email: input.email,
      displayName: input.displayName ?? null,
      passwordHash,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'BOOTSTRAP_ALREADY_CLAIMED') {
      throw new ConflictError(
        'Initial Super Admin account has already been claimed.',
      );
    }
    throw err;
  }

  const env = getServerEnv();
  const rawToken = generateOpaqueToken(32);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(
    Date.now() + env.authSessionTtlMinutes * 60 * 1000,
  );

  await createAuthSession({
    sessionId,
    tokenHash: hashToken(rawToken),
    userId: user.id,
    activeOrganizationId: null,
    authMethod: 'password',
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    expiresAt,
  });

  await auditLogger
    .record({
      organizationId: null,
      actorUserId: String(user.id),
      actorRole: user.platformRole,
      action: 'auth.bootstrap.claimed',
      resourceType: 'user',
      resourceId: String(user.id),
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const memberships = await getUserMemberships(user.id);
  const principal: AuthenticatedPrincipal = {
    userId: String(user.id),
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    platformRole: user.platformRole,
    accountStatus: user.accountStatus,
    sessionId,
  };

  return {
    token: rawToken,
    sessionId,
    expiresAt: expiresAt.toISOString(),
    principal,
    memberships,
    permissions: authorizationService.getPermissionsForRole(user.platformRole),
  };
}

export async function loginWithPassword(input: {
  email: string;
  password: string;
  ipAddress: string | null;
  userAgent: string | null;
  requestId?: string;
}) {
  const env = getServerEnv();
  const normalizedEmail = input.email.trim().toLowerCase();
  const found = await findUserWithCredentialsByEmail(normalizedEmail);

  if (!found || !found.credential) {
    await verifyDummyPassword(input.password);
    await auditLogger
      .record({
        organizationId: null,
        actorUserId: found ? String(found.user.id) : null,
        actorRole: found ? found.user.platformRole : null,
        action: 'auth.login.failed',
        resourceType: 'session',
        metadata: { reason: 'invalid_credentials' },
        requestId: input.requestId,
      })
      .catch(() => undefined);
    throw new AuthenticationError('Invalid email or password.');
  }

  const { user, credential } = found;

  if (user.accountStatus !== 'active') {
    await auditLogger
      .record({
        organizationId: null,
        actorUserId: String(user.id),
        actorRole: user.platformRole,
        action: 'auth.login.failed',
        resourceType: 'user',
        resourceId: String(user.id),
        metadata: { reason: `account_${user.accountStatus}` },
        requestId: input.requestId,
      })
      .catch(() => undefined);
    throw new AuthorizationError(
      'This account is currently inactive or suspended. Contact your administrator.',
    );
  }

  const now = new Date();
  if (credential.lockedUntil && credential.lockedUntil > now) {
    await auditLogger
      .record({
        organizationId: null,
        actorUserId: String(user.id),
        actorRole: user.platformRole,
        action: 'auth.login.failed',
        resourceType: 'user',
        resourceId: String(user.id),
        metadata: { reason: 'account_locked' },
        requestId: input.requestId,
      })
      .catch(() => undefined);
    throw new AccountLockedError();
  }

  const passwordValid = await verifyPassword(
    input.password,
    credential.passwordHash,
  );

  if (!passwordValid) {
    const attemptResult = await recordFailedLoginAttempt({
      userId: user.id,
      maxAttempts: env.authMaxFailedAttempts,
      lockoutMinutes: env.authLockoutMinutes,
    });

    await auditLogger
      .record({
        organizationId: String(user.id),
        actorUserId: String(user.id),
        actorRole: user.platformRole,
        action: 'auth.login.failed',
        resourceType: 'user',
        resourceId: String(user.id),
        metadata: {
          reason: 'invalid_password',
          failedAttempts: attemptResult.failedAttempts,
        },
        requestId: input.requestId,
      })
      .catch(() => undefined);

    if (attemptResult.lockedJustNow) {
      await auditLogger
        .record({
          organizationId: null,
          actorUserId: String(user.id),
          actorRole: user.platformRole,
          action: 'auth.account.locked',
          resourceType: 'user',
          resourceId: String(user.id),
          metadata: { lockoutMinutes: env.authLockoutMinutes },
          requestId: input.requestId,
        })
        .catch(() => undefined);
      throw new AccountLockedError();
    }

    throw new AuthenticationError('Invalid email or password.');
  }

  await resetFailedLoginAttempts(user.id);
  const memberships = await getUserMemberships(user.id);
  const defaultOrgId = memberships[0]
    ? Number(memberships[0].organizationId)
    : null;

  const rawToken = generateOpaqueToken(32);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(
    Date.now() + env.authSessionTtlMinutes * 60 * 1000,
  );

  await createAuthSession({
    sessionId,
    tokenHash: hashToken(rawToken),
    userId: user.id,
    activeOrganizationId: defaultOrgId,
    authMethod: 'password',
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    expiresAt,
  });

  await auditLogger
    .record({
      organizationId: defaultOrgId ? String(defaultOrgId) : null,
      actorUserId: String(user.id),
      actorRole: user.platformRole,
      action: 'auth.login.succeeded',
      resourceType: 'session',
      resourceId: sessionId,
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const principal: AuthenticatedPrincipal = {
    userId: String(user.id),
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    platformRole: user.platformRole,
    accountStatus: user.accountStatus,
    sessionId,
  };

  return {
    token: rawToken,
    sessionId,
    expiresAt: expiresAt.toISOString(),
    principal,
    memberships,
    permissions: authorizationService.getPermissionsForRole(user.platformRole),
  };
}

export async function verifyBearerTokenToPrincipal(input: {
  token: string;
  requestId?: string;
}): Promise<AuthenticatedPrincipal> {
  const tokenHash = hashToken(input.token);
  const sessionMatch = await findSessionWithUserByTokenHash(tokenHash);

  if (sessionMatch) {
    const { session, user } = sessionMatch;
    if (session.revokedAt) {
      throw new SessionExpiredError(
        'Your session has been terminated. Please sign in again.',
      );
    }

    const now = new Date();
    if (session.expiresAt <= now) {
      await revokeAuthSessionByTokenHash(tokenHash, 'expired').catch(
        () => undefined,
      );
      await auditLogger
        .record({
          organizationId: session.activeOrganizationId
            ? String(session.activeOrganizationId)
            : null,
          actorUserId: String(user.id),
          actorRole: user.platformRole,
          action: 'auth.session.expired',
          resourceType: 'session',
          resourceId: session.sessionId,
          requestId: input.requestId,
        })
        .catch(() => undefined);
      throw new SessionExpiredError();
    }

    if (user.accountStatus !== 'active') {
      throw new AuthorizationError(
        'This account is currently inactive or suspended.',
      );
    }

    void touchAuthSessionActivity(session.sessionId);

    return {
      userId: String(user.id),
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      platformRole: user.platformRole,
      accountStatus: user.accountStatus,
      sessionId: session.sessionId,
    };
  }

  // Fallback for Firebase OAuth ID tokens (preserving Module 000 Google Sign-In)
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(input.token);
  } catch {
    throw new AuthenticationError('Invalid or expired authentication token.');
  }

  if (!decoded.email) {
    throw new AuthenticationError(
      'Authenticated account must include an email address.',
    );
  }

  const env = getServerEnv();
  const userRecord = await upsertAuthenticatedUser({
    uid: decoded.uid,
    email: decoded.email,
    displayName: typeof decoded.name === 'string' ? decoded.name : null,
    bootstrapSuperAdminEmail: env.bootstrapSuperAdminEmail,
  });

  if (userRecord.accountStatus !== 'active') {
    throw new AuthorizationError(
      'This account is currently inactive or suspended.',
    );
  }

  return {
    userId: String(userRecord.id),
    uid: userRecord.uid,
    email: userRecord.email,
    displayName: userRecord.displayName,
    platformRole: userRecord.platformRole,
    accountStatus: userRecord.accountStatus,
  };
}

export async function logoutCurrentSession(input: {
  token: string | null;
  principal: AuthenticatedPrincipal;
  requestId?: string;
}): Promise<void> {
  if (input.token && input.principal.sessionId) {
    await revokeAuthSessionByTokenHash(
      hashToken(input.token),
      'user_logout',
    );
  }

  await auditLogger
    .record({
      organizationId: null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'auth.logout',
      resourceType: 'session',
      resourceId: input.principal.sessionId ?? null,
      requestId: input.requestId,
    })
    .catch(() => undefined);
}

export async function requestPasswordReset(input: {
  email: string;
  ipAddress: string | null;
  requestId?: string;
}): Promise<{ accepted: true; message: string }> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const found = await findUserWithCredentialsByEmail(normalizedEmail);

  if (found && found.user.accountStatus === 'active') {
    const rawResetToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

    await createPasswordResetTokenRecord({
      userId: found.user.id,
      tokenHash: hashToken(rawResetToken),
      expiresAt,
      requestedIp: input.ipAddress,
    });

    await auditLogger
      .record({
        organizationId: null,
        actorUserId: String(found.user.id),
        actorRole: found.user.platformRole,
        action: 'auth.password_reset.requested',
        resourceType: 'user',
        resourceId: String(found.user.id),
        requestId: input.requestId,
      })
      .catch(() => undefined);
  }

  // Non-enumerating response: never confirm whether email exists or expose tokens
  return {
    accepted: true,
    message:
      'If an active account matches that email address, a password reset request has been recorded.',
  };
}

export async function confirmPasswordReset(input: {
  token: string;
  newPassword: string;
  requestId?: string;
}): Promise<{ reset: true }> {
  const strength = validatePasswordStrength(input.newPassword);
  if (!strength.valid) {
    throw new ValidationError(
      'New password does not meet security requirements.',
      strength.errors.map((message) => ({ field: 'newPassword', message })),
    );
  }

  const newPasswordHash = await hashPassword(input.newPassword);
  const completed = await consumePasswordResetTokenRecord({
    tokenHash: hashToken(input.token.trim()),
    newPasswordHash,
  });

  if (!completed) {
    throw new AuthenticationError(
      'Password reset token is invalid or has expired.',
    );
  }

  await auditLogger
    .record({
      organizationId: null,
      actorUserId: String(completed.userId),
      actorRole: null,
      action: 'auth.password_reset.completed',
      resourceType: 'user',
      resourceId: String(completed.userId),
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return { reset: true };
}
