import crypto from 'node:crypto';
import {
  bootstrapSuperAdminAccount,
  consumePasswordResetTokenRecord,
  createAuthSession,
  createPasswordResetTokenRecord,
  findSessionWithUserByTokenHash,
  findUserWithCredentialsById,
  findUserWithCredentialsByIdentifier,
  hasSuperAdminCredential,
  recordFailedLoginAttempt,
  resetFailedLoginAttempts,
  revokeAuthSessionByTokenHash,
  touchAuthSessionActivity,
  updateUserPasswordClearTempFlag,
} from '../../db/authRepository.ts';
import {
  getUserMemberships,
  upsertAuthenticatedUser,
} from '../../db/repositories.ts';
import type {
  AuthenticatedPrincipal,
  LoginAccessScope,
} from '../../shared/types/tenant.ts';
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
import {
  buildM2PasswordResetEmailBody,
  buildPasswordResetUrl,
  dispatchRegistrationEmailNotification,
  recordRegistrationLifecycleNotification,
} from '../services/registrationNotificationService.ts';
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
  loginId?: string | null;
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
      loginId: input.loginId ?? null,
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
    loginId: user.loginId ?? null,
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
  identifier?: string;
  loginId?: string;
  email?: string;
  password: string;
  accessScope?: LoginAccessScope;
  ipAddress: string | null;
  userAgent: string | null;
  requestId?: string;
}) {
  const env = getServerEnv();
  const rawIdentifier = input.identifier ?? input.loginId ?? input.email ?? '';
  const normalizedIdentifier = rawIdentifier.trim().toLowerCase();
  const found = await findUserWithCredentialsByIdentifier(normalizedIdentifier);

  if (
    found &&
    (found.user.accountStatus === 'pending_activation' ||
      found.user.accountStatus === 'invited')
  ) {
    await verifyDummyPassword(input.password);
    await auditLogger
      .record({
        organizationId: null,
        actorUserId: String(found.user.id),
        actorRole: found.user.platformRole,
        action: 'auth.login.failed',
        resourceType: 'user',
        resourceId: String(found.user.id),
        metadata: { reason: `account_${found.user.accountStatus}` },
        requestId: input.requestId,
      })
      .catch(() => undefined);
    throw new AuthorizationError(
      'This account is not yet activated. Please open the activation link sent to your email to set your password.',
    );
  }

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
    throw new AuthenticationError('Invalid Login ID or password.');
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
  if (
    credential.mustChangePassword &&
    credential.tempPasswordExpiresAt &&
    credential.tempPasswordExpiresAt <= now
  ) {
    await auditLogger
      .record({
        organizationId: null,
        actorUserId: String(user.id),
        actorRole: user.platformRole,
        action: 'auth.login.failed',
        resourceType: 'user',
        resourceId: String(user.id),
        metadata: { reason: 'temporary_credential_expired' },
        requestId: input.requestId,
      })
      .catch(() => undefined);

    const expiredMemberships = await getUserMemberships(user.id).catch(() => []);
    await recordRegistrationLifecycleNotification({
      organizationId: expiredMemberships[0]
        ? Number(expiredMemberships[0].organizationId)
        : null,
      userId: user.id,
      eventType: 'activation.failed_or_expired',
      recipientEmail: user.email,
      subject: 'Temporary Credential Expired Before Activation',
      assignedUid: user.assignedUid ?? null,
      status: 'EXPIRED',
      errorMessage:
        'Temporary onboarding password expired prior to login completion.',
    }).catch(() => undefined);

    throw new SessionExpiredError(
      'Your temporary password has expired. Please ask your administrator to issue a new password or activation invite.',
    );
  }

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

    throw new AuthenticationError('Invalid Login ID or password.');
  }

  const memberships = await getUserMemberships(user.id);
  const activeMemberships = memberships.filter((m) => m.status === 'active');

  if (input.accessScope) {
    if (input.accessScope === 'super_admin') {
      if (user.platformRole !== 'super_admin') {
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: String(user.id),
            actorRole: user.platformRole,
            action: 'authorization.denied',
            resourceType: 'auth_portal',
            resourceId: 'super_admin',
            metadata: { reason: 'role_portal_mismatch' },
            requestId: input.requestId,
          })
          .catch(() => undefined);
        throw new AuthorizationError(
          'Super Admin credentials are required for this portal.',
        );
      }
    } else if (input.accessScope === 'team_admin') {
      if (user.platformRole === 'super_admin') {
        throw new AuthorizationError(
          'Super Admin accounts must sign in using the M2 Report Super Admin portal.',
        );
      }
      const hasAdminMembership = activeMemberships.some(
        (m) => m.role === 'org_admin',
      );
      if (!hasAdminMembership) {
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: String(user.id),
            actorRole: user.platformRole,
            action: 'authorization.denied',
            resourceType: 'auth_portal',
            resourceId: 'team_admin',
            metadata: { reason: 'team_admin_required' },
            requestId: input.requestId,
          })
          .catch(() => undefined);
        throw new AuthorizationError(
          'Active Team Admin access is required. Select User sign-in for standard accounts.',
        );
      }
    } else if (input.accessScope === 'user') {
      if (user.platformRole === 'super_admin') {
        throw new AuthorizationError(
          'Super Admin accounts must sign in using the M2 Report Super Admin portal.',
        );
      }
      const hasUserMembership = activeMemberships.some(
        (m) => m.role === 'org_user',
      );
      if (!hasUserMembership) {
        const isTeamAdminAccount =
          user.platformRole === 'org_admin' ||
          activeMemberships.some((m) => m.role === 'org_admin');
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: String(user.id),
            actorRole: user.platformRole,
            action: 'authorization.denied',
            resourceType: 'auth_portal',
            resourceId: 'user',
            metadata: {
              reason: isTeamAdminAccount
                ? 'user_scope_mismatch'
                : 'membership_inactive',
            },
            requestId: input.requestId,
          })
          .catch(() => undefined);
        throw new AuthorizationError(
          isTeamAdminAccount
            ? 'This is a Team Admin account. Select Team Admin to sign in.'
            : 'Your organization account is currently inactive or suspended. Contact your Team Admin.',
        );
      }
    }
  }

  const isFirstLogin = user.lastLoginAt === null;
  await resetFailedLoginAttempts(user.id);

  let scopedMemberships = memberships;
  if (input.accessScope === 'team_admin') {
    const adminOrgs = memberships.filter((m) => m.role === 'org_admin');
    if (adminOrgs.length > 0) {
      scopedMemberships = [
        ...adminOrgs,
        ...memberships.filter((m) => m.role !== 'org_admin'),
      ];
    }
  } else if (input.accessScope === 'user') {
    const userOrgs = memberships.filter((m) => m.role === 'org_user');
    if (userOrgs.length > 0) {
      scopedMemberships = userOrgs;
    }
  }

  const defaultOrgId = scopedMemberships[0]
    ? Number(scopedMemberships[0].organizationId)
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
      metadata: {
        ...(input.accessScope ? { accessScope: input.accessScope } : {}),
        isFirstLogin,
        mustChangePassword: Boolean(credential.mustChangePassword),
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  if (isFirstLogin) {
    await recordRegistrationLifecycleNotification({
      organizationId: defaultOrgId,
      userId: user.id,
      eventType: 'login.first_succeeded',
      recipientEmail: user.email,
      subject: 'First Successful Login Recorded',
      assignedUid: user.assignedUid ?? null,
      status: 'COMPLETED',
      metadata: {
        loginId: user.loginId ?? null,
        mustChangePassword: Boolean(credential.mustChangePassword),
      },
    }).catch(() => undefined);
  }

  const effectivePortalRole =
    input.accessScope === 'user' && user.platformRole === 'org_admin'
      ? 'org_user'
      : user.platformRole;

  const principal: AuthenticatedPrincipal = {
    userId: String(user.id),
    uid: user.uid,
    loginId: user.loginId ?? null,
    assignedUid: user.assignedUid ?? null,
    email: user.email,
    displayName: user.displayName,
    platformRole: effectivePortalRole,
    accountStatus: user.accountStatus,
    mustChangePassword: Boolean(credential.mustChangePassword),
    sessionId,
  };

  return {
    token: rawToken,
    sessionId,
    expiresAt: expiresAt.toISOString(),
    principal,
    memberships: scopedMemberships,
    permissions: authorizationService.getPermissionsForRole(effectivePortalRole),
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
      loginId: user.loginId ?? null,
      assignedUid: user.assignedUid ?? null,
      email: user.email,
      displayName: user.displayName,
      platformRole: user.platformRole,
      accountStatus: user.accountStatus,
      mustChangePassword: Boolean(user.mustChangePassword),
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
  identifier?: string;
  email?: string;
  ipAddress: string | null;
  requestId?: string;
}): Promise<{ accepted: true; message: string }> {
  const normalizedIdentifier = (input.identifier ?? input.email ?? '')
    .trim()
    .toLowerCase();
  const found = await findUserWithCredentialsByIdentifier(normalizedIdentifier);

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

    const memberships = await getUserMemberships(found.user.id).catch(() => []);
    const primaryMembershipOrgId = memberships[0]
      ? Number(memberships[0].organizationId)
      : null;

    await dispatchRegistrationEmailNotification({
      organizationId: primaryMembershipOrgId,
      userId: found.user.id,
      eventType: 'password.reset_requested',
      recipientEmail: found.user.email,
      subject: `M2 Report Password Reset Request${found.user.assignedUid ? ` (${found.user.assignedUid})` : ''}`,
      bodyText: buildM2PasswordResetEmailBody({
        recipientName: found.user.displayName,
        assignedUid: found.user.assignedUid ?? null,
        resetUrl: buildPasswordResetUrl(rawResetToken),
        expiresAt,
      }),
      assignedUid: found.user.assignedUid ?? null,
      metadata: {
        loginId: found.user.loginId ?? null,
        expiresAt: expiresAt.toISOString(),
      },
    }).catch(() => undefined);
  }

  // Non-enumerating response: never confirm whether account exists or expose tokens
  return {
    accepted: true,
    message:
      'If an active account matches that Login ID, a password reset request has been recorded.',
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

export async function changePasswordForAuthenticatedUser(input: {
  principal: AuthenticatedPrincipal;
  currentPassword: string;
  newPassword: string;
  requestId?: string;
}): Promise<{ changed: true; revokedOtherSessions: number }> {
  const userIdNum = Number(input.principal.userId);
  const found = await findUserWithCredentialsById(userIdNum);

  if (!found || !found.credential) {
    throw new AuthenticationError('Password credentials not found for account.');
  }

  const validCurrent = await verifyPassword(
    input.currentPassword,
    found.credential.passwordHash,
  );
  if (!validCurrent) {
    throw new AuthenticationError('Current password is incorrect.');
  }

  if (input.currentPassword === input.newPassword) {
    throw new ValidationError(
      'New password must be different from your current or temporary password.',
    );
  }

  const strength = validatePasswordStrength(input.newPassword);
  if (!strength.valid) {
    throw new ValidationError(
      'New password does not meet security requirements.',
      strength.errors.map((message) => ({ field: 'newPassword', message })),
    );
  }

  const wasInitialTempChange = Boolean(found.credential.mustChangePassword);
  const newPasswordHash = await hashPassword(input.newPassword);
  const { revokedOtherSessions } = await updateUserPasswordClearTempFlag({
    userId: userIdNum,
    newPasswordHash,
    preserveSessionId: input.principal.sessionId,
  });

  const memberships = await getUserMemberships(userIdNum).catch(() => []);
  const primaryOrgId = memberships[0]
    ? Number(memberships[0].organizationId)
    : null;

  await auditLogger
    .record({
      organizationId: primaryOrgId ? String(primaryOrgId) : null,
      actorUserId: String(userIdNum),
      actorRole: input.principal.platformRole,
      action: 'auth.password_reset.completed',
      resourceType: 'user',
      resourceId: String(userIdNum),
      metadata: {
        mode: wasInitialTempChange ? 'initial_login_change' : 'self_service_change',
        revokedOtherSessions,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  if (wasInitialTempChange) {
    await recordRegistrationLifecycleNotification({
      organizationId: primaryOrgId,
      userId: userIdNum,
      eventType: 'password.changed_after_initial',
      recipientEmail: found.user.email,
      subject: 'Password Changed After Initial Login',
      assignedUid: found.user.assignedUid ?? null,
      status: 'COMPLETED',
      metadata: { revokedOtherSessions },
    }).catch(() => undefined);
  }

  return { changed: true, revokedOtherSessions };
}

