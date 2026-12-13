import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
} from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { recordAuditEvent } from '../../db/repositories.ts';
import {
  attendanceSessions,
  auditEvents,
  authSessions,
  backgroundJobs,
  collectSyncLogs,
  exportJobs,
  organizationAuditEvents,
  organizationMemberships,
  organizations,
  registrationNotifications,
  securityAlerts,
  userCredentials,
  users,
} from '../../db/schema.ts';
import type {
  AdminSessionRecord,
  AuditIntegrityReport,
  RoleScopedSecurityOverview,
  SecurityAlertSeverity,
  SecurityAlertStatus,
  SecurityOverviewOrgAdmin,
  SecurityOverviewSuperAdmin,
  SecurityOverviewUser,
} from '../../shared/types/security.ts';
import type {
  AuthenticatedPrincipal,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotFoundError,
} from '../errors/AppError.ts';
import {
  listDataRetentionRuns,
  listPlatformBackups,
} from './backupRetentionService.ts';
import { getSystemHealthOverview } from './monitoringEngine.ts';
import { listSecurityAlertsScoped } from './securityAlertService.ts';
import {
  computeAuditEventHash,
  summarizeClientIp,
  summarizeDeviceFromUserAgent,
} from './securityUtils.ts';

const USER_FRIENDLY_ACTIVITY_LABELS: Record<string, string> = {
  'auth.login.succeeded': 'Signed in to account',
  'auth.login.failed': 'Unsuccessful sign-in attempt',
  'auth.logout': 'Signed out of account',
  'auth.session.expired': 'Sign-in session expired',
  'auth.session.revoked': 'Sign-in session ended',
  'auth.password_reset.requested': 'Password reset requested',
  'auth.password_reset.completed': 'Account password updated',
  'auth.account.locked': 'Account temporarily locked after failed sign-ins',
  'security.session_revoked_by_admin': 'Session ended by administrator',
  'personnel.profile_updated': 'Account profile updated',
  'personnel.financial_updated': 'Payment details updated',
};

export async function verifyAuditChainIntegrity(input?: {
  organizationId?: number | null;
  limit?: number;
}): Promise<AuditIntegrityReport> {
  const checkedAt = new Date().toISOString();
  const maxRows = Math.min(Math.max(input?.limit ?? 500, 10), 2000);

  if (input?.organizationId) {
    const rows = await db
      .select()
      .from(organizationAuditEvents)
      .where(eq(organizationAuditEvents.organizationId, input.organizationId))
      .orderBy(asc(organizationAuditEvents.id))
      .limit(maxRows);

    let chainedCount = 0;
    let legacyUnchainedCount = 0;
    const brokenEntryIds: string[] = [];
    let lastValidHash: string | null = null;

    for (const row of rows) {
      if (!row.eventHash) {
        legacyUnchainedCount += 1;
        continue;
      }
      chainedCount += 1;
      const expected = computeAuditEventHash({
        previousHash: row.previousHash ?? null,
        organizationId: row.organizationId,
        actorUserId: row.actorUserId ?? null,
        actorRole: row.actorRole ?? null,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId ?? null,
        details: row.details ?? {},
        createdAtIso: row.createdAt.toISOString(),
      });
      const linkMatches =
        lastValidHash === null || row.previousHash === lastValidHash;
      if (expected !== row.eventHash || !linkMatches) {
        brokenEntryIds.push(String(row.id));
      }
      lastValidHash = row.eventHash;
    }

    return {
      verified: brokenEntryIds.length === 0,
      totalChecked: rows.length,
      chainedCount,
      legacyUnchainedCount,
      brokenEntryIds,
      latestEventHash: lastValidHash,
      checkedAt,
    };
  }

  const rows = await db
    .select()
    .from(auditEvents)
    .orderBy(asc(auditEvents.id))
    .limit(maxRows);

  let chainedCount = 0;
  let legacyUnchainedCount = 0;
  const brokenEntryIds: string[] = [];
  let lastValidHash: string | null = null;

  for (const row of rows) {
    if (!row.eventHash) {
      legacyUnchainedCount += 1;
      continue;
    }
    chainedCount += 1;
    const expected = computeAuditEventHash({
      previousHash: row.previousHash ?? null,
      organizationId: row.organizationId ?? null,
      actorUserId: row.actorUserId ?? null,
      actorRole: row.actorRole ?? null,
      action: row.action,
      targetType: row.resourceType,
      targetId: row.resourceId ?? null,
      details: row.metadata ?? {},
      createdAtIso: row.createdAt.toISOString(),
    });
    const linkMatches =
      lastValidHash === null || row.previousHash === lastValidHash;
    if (expected !== row.eventHash || !linkMatches) {
      brokenEntryIds.push(String(row.id));
    }
    lastValidHash = row.eventHash;
  }

  return {
    verified: brokenEntryIds.length === 0,
    totalChecked: rows.length,
    chainedCount,
    legacyUnchainedCount,
    brokenEntryIds,
    latestEventHash: lastValidHash,
    checkedAt,
  };
}

export async function listScopedActiveSessions(input: {
  actorRole: PlatformRole;
  actorUserId: number;
  organizationId: number | null;
  currentSessionId?: string;
  limit?: number;
}): Promise<AdminSessionRecord[]> {
  const now = new Date();
  const maxRows = Math.min(Math.max(input.limit ?? 50, 1), 100);

  if (input.actorRole === 'super_admin') {
    const rows = await db
      .select({
        session: authSessions,
        user: users,
        orgName: organizations.name,
      })
      .from(authSessions)
      .innerJoin(users, eq(authSessions.userId, users.id))
      .leftJoin(
        organizations,
        eq(authSessions.activeOrganizationId, organizations.id),
      )
      .where(
        and(
          isNull(authSessions.revokedAt),
          gt(authSessions.expiresAt, now),
          ...(input.organizationId !== null
            ? [eq(authSessions.activeOrganizationId, input.organizationId)]
            : []),
        ),
      )
      .orderBy(desc(authSessions.lastActivityAt))
      .limit(maxRows);

    return rows.map(({ session, user, orgName }) => ({
      sessionId: session.sessionId,
      userId: String(user.id),
      userEmail: user.email,
      userDisplayName: user.displayName,
      userRole: user.platformRole,
      organizationId: session.activeOrganizationId
        ? String(session.activeOrganizationId)
        : null,
      organizationName: orgName ?? null,
      authMethod: session.authMethod === 'firebase' ? 'firebase' : 'password',
      accessScope: session.accessScope ?? null,
      ipSummary: summarizeClientIp(session.ipAddress),
      deviceSummary: summarizeDeviceFromUserAgent(session.userAgent),
      createdAt: session.createdAt.toISOString(),
      lastActivityAt: session.lastActivityAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      isCurrent: Boolean(
        input.currentSessionId && session.sessionId === input.currentSessionId,
      ),
    }));
  }

  if (input.actorRole === 'org_admin') {
    if (!input.organizationId) {
      throw new AuthorizationError('Organization context is required.');
    }

    const rows = await db
      .select({
        session: authSessions,
        user: users,
        membership: organizationMemberships,
        orgName: organizations.name,
      })
      .from(authSessions)
      .innerJoin(users, eq(authSessions.userId, users.id))
      .innerJoin(
        organizationMemberships,
        and(
          eq(organizationMemberships.userId, users.id),
          eq(organizationMemberships.organizationId, input.organizationId),
          eq(organizationMemberships.status, 'active'),
        ),
      )
      .innerJoin(
        organizations,
        eq(organizations.id, input.organizationId),
      )
      .where(
        and(
          isNull(authSessions.revokedAt),
          gt(authSessions.expiresAt, now),
          ne(users.platformRole, 'super_admin'),
        ),
      )
      .orderBy(desc(authSessions.lastActivityAt))
      .limit(maxRows);

    return rows.map(({ session, user, membership, orgName }) => ({
      sessionId: session.sessionId,
      userId: String(user.id),
      userEmail: user.email,
      userDisplayName: user.displayName,
      userRole: membership.role,
      organizationId: String(input.organizationId),
      organizationName: orgName,
      authMethod: session.authMethod === 'firebase' ? 'firebase' : 'password',
      accessScope: session.accessScope ?? null,
      ipSummary: summarizeClientIp(session.ipAddress),
      deviceSummary: summarizeDeviceFromUserAgent(session.userAgent),
      createdAt: session.createdAt.toISOString(),
      lastActivityAt: session.lastActivityAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      isCurrent: Boolean(
        input.currentSessionId && session.sessionId === input.currentSessionId,
      ),
    }));
  }

  const rows = await db
    .select({
      session: authSessions,
      user: users,
    })
    .from(authSessions)
    .innerJoin(users, eq(authSessions.userId, users.id))
    .where(
      and(
        eq(authSessions.userId, input.actorUserId),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now),
      ),
    )
    .orderBy(desc(authSessions.lastActivityAt))
    .limit(20);

  return rows.map(({ session, user }) => ({
    sessionId: session.sessionId,
    userId: String(user.id),
    userEmail: user.email,
    userDisplayName: user.displayName,
    userRole: 'org_user',
    organizationId: null,
    organizationName: null,
    authMethod: session.authMethod === 'firebase' ? 'firebase' : 'password',
    accessScope: session.accessScope ?? null,
    ipSummary: null,
    deviceSummary: summarizeDeviceFromUserAgent(session.userAgent),
    createdAt: session.createdAt.toISOString(),
    lastActivityAt: session.lastActivityAt.toISOString(),
    expiresAt: session.expiresAt.toISOString(),
    isCurrent: Boolean(
      input.currentSessionId && session.sessionId === input.currentSessionId,
    ),
  }));
}

export async function revokeSessionByAdminOrSelf(input: {
  targetSessionId: string;
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId: number | null;
  reason?: string;
  requestId?: string;
}): Promise<{ revoked: true; sessionId: string }> {
  const [match] = await db
    .select({
      session: authSessions,
      user: users,
    })
    .from(authSessions)
    .innerJoin(users, eq(authSessions.userId, users.id))
    .where(eq(authSessions.sessionId, input.targetSessionId))
    .limit(1);

  if (!match) {
    throw new NotFoundError('Active session was not found.');
  }

  const { session, user } = match;
  if (session.revokedAt) {
    return { revoked: true, sessionId: session.sessionId };
  }

  if (input.actorRole === 'org_user') {
    if (session.userId !== input.actorUserId) {
      throw new AuthorizationError('You can only revoke your own sessions.');
    }
  } else if (input.actorRole === 'org_admin') {
    if (!input.organizationId) {
      throw new AuthorizationError('Organization context is required.');
    }
    if (user.platformRole === 'super_admin') {
      throw new AuthorizationError(
        'Team Admins cannot revoke Super Admin sessions.',
      );
    }
    const [membership] = await db
      .select({ id: organizationMemberships.id })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          eq(organizationMemberships.userId, user.id),
          eq(organizationMemberships.status, 'active'),
        ),
      )
      .limit(1);
    if (!membership) {
      throw new AuthorizationError(
        'You cannot revoke sessions for users outside your organization.',
      );
    }
  }

  const now = new Date();
  await db
    .update(authSessions)
    .set({
      revokedAt: now,
      revokedReason:
        input.reason?.trim() ||
        (input.actorUserId === session.userId
          ? 'user_revoked'
          : 'admin_revoked'),
    })
    .where(
      and(
        eq(authSessions.sessionId, session.sessionId),
        isNull(authSessions.revokedAt),
      ),
    );

  const action =
    input.actorUserId === session.userId
      ? 'auth.session.revoked'
      : 'security.session_revoked_by_admin';

  await recordAuditEvent({
    organizationId: input.organizationId
      ? String(input.organizationId)
      : session.activeOrganizationId
        ? String(session.activeOrganizationId)
        : null,
    actorUserId: String(input.actorUserId),
    actorRole: input.actorRole,
    action,
    resourceType: 'session',
    resourceId: session.sessionId,
    metadata: {
      targetUserId: String(user.id),
      reason: input.reason ?? 'security_revocation',
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.organizationId && input.actorUserId !== session.userId) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'security.session_revoked_by_admin',
      result: 'success',
      targetType: 'session',
      targetId: session.sessionId,
      details: { targetUserId: String(user.id) },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return { revoked: true, sessionId: session.sessionId };
}

export async function getRoleScopedSecurityOverview(input: {
  principal: AuthenticatedPrincipal;
  effectiveRole: PlatformRole;
  organizationId: number | null;
  organizationName: string | null;
}): Promise<RoleScopedSecurityOverview> {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const generatedAt = now.toISOString();
  const actorUserId = Number(input.principal.userId);

  if (input.effectiveRole === 'super_admin') {
    const [
      openAlertsRow,
      criticalAlertsRow,
      failedLoginsRow,
      lockedAccountsRow,
      activeSessionsRow,
      suspendedOrgsRow,
      failedJobsRow,
      failedExportsRow,
      syncConflictsRow,
      failedEmailsRow,
      systemHealth,
      auditIntegrity,
      recentAuditRows,
      lockedCredRows,
      orgRows,
      openOrgAlertRows,
      alerts,
      activeSessions,
      backups,
      retentionRuns,
    ] = await Promise.all([
      db
        .select({ total: count() })
        .from(securityAlerts)
        .where(eq(securityAlerts.status, 'OPEN')),
      db
        .select({ total: count() })
        .from(securityAlerts)
        .where(
          and(
            eq(securityAlerts.status, 'OPEN'),
            inArray(securityAlerts.severity, ['HIGH', 'CRITICAL']),
          ),
        ),
      db
        .select({ total: count() })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, 'auth.login.failed'),
            gte(auditEvents.createdAt, dayAgo),
          ),
        ),
      db
        .select({ total: count() })
        .from(userCredentials)
        .where(gt(userCredentials.lockedUntil, now)),
      db
        .select({ total: count() })
        .from(authSessions)
        .where(
          and(
            isNull(authSessions.revokedAt),
            gt(authSessions.expiresAt, now),
          ),
        ),
      db
        .select({ total: count() })
        .from(organizations)
        .where(inArray(organizations.status, ['SUSPENDED', 'INACTIVE', 'CLOSED'])),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.status, 'FAILED')),
      db
        .select({ total: count() })
        .from(exportJobs)
        .where(eq(exportJobs.status, 'FAILED')),
      db
        .select({ total: count() })
        .from(collectSyncLogs)
        .where(inArray(collectSyncLogs.outcome, ['CONFLICT', 'FAILED'])),
      db
        .select({ total: count() })
        .from(registrationNotifications)
        .where(eq(registrationNotifications.status, 'FAILED')),
      getSystemHealthOverview(),
      verifyAuditChainIntegrity({ limit: 300 }),
      db
        .select()
        .from(auditEvents)
        .orderBy(desc(auditEvents.createdAt))
        .limit(25),
      db
        .select({
          user: users,
          cred: userCredentials,
        })
        .from(userCredentials)
        .innerJoin(users, eq(userCredentials.userId, users.id))
        .where(gt(userCredentials.lockedUntil, now))
        .orderBy(desc(userCredentials.lockedUntil))
        .limit(20),
      db
        .select()
        .from(organizations)
        .orderBy(desc(organizations.updatedAt))
        .limit(25),
      db
        .select({
          organizationId: securityAlerts.organizationId,
          total: count(),
        })
        .from(securityAlerts)
        .where(
          and(
            eq(securityAlerts.status, 'OPEN'),
            isNotNull(securityAlerts.organizationId),
          ),
        )
        .groupBy(securityAlerts.organizationId),
      listSecurityAlertsScoped({
        actorRole: 'super_admin',
        actorUserId,
        organizationId: null,
        limit: 40,
      }),
      listScopedActiveSessions({
        actorRole: 'super_admin',
        actorUserId,
        organizationId: null,
        currentSessionId: input.principal.sessionId,
        limit: 40,
      }),
      listPlatformBackups(15),
      listDataRetentionRuns({
        actorRole: 'super_admin',
        organizationId: null,
        limit: 15,
      }),
    ]);

    const openAlertsByOrg = new Map<number, number>(
      openOrgAlertRows
        .filter((r) => r.organizationId !== null)
        .map((r) => [r.organizationId as number, Number(r.total)]),
    );

    const payload: SecurityOverviewSuperAdmin = {
      scope: 'super_admin',
      generatedAt,
      kpis: {
        openAlerts: Number(openAlertsRow[0]?.total ?? 0),
        criticalAlerts: Number(criticalAlertsRow[0]?.total ?? 0),
        failedLogins24h: Number(failedLoginsRow[0]?.total ?? 0),
        lockedAccounts: Number(lockedAccountsRow[0]?.total ?? 0),
        activeSessions: Number(activeSessionsRow[0]?.total ?? 0),
        suspendedOrganizations: Number(suspendedOrgsRow[0]?.total ?? 0),
        failedJobs: Number(failedJobsRow[0]?.total ?? 0),
        failedExports: Number(failedExportsRow[0]?.total ?? 0),
        syncConflicts: Number(syncConflictsRow[0]?.total ?? 0),
        failedEmails: Number(failedEmailsRow[0]?.total ?? 0),
      },
      systemHealth,
      auditIntegrity,
      recentEvents: recentAuditRows.map((ev) => ({
        id: String(ev.id),
        action: ev.action,
        organizationId: ev.organizationId ? String(ev.organizationId) : null,
        actorRole: ev.actorRole ?? null,
        resourceType: ev.resourceType,
        resourceId: ev.resourceId ?? null,
        ipSummary: ev.ipSummary ?? null,
        deviceSummary: ev.deviceSummary ?? null,
        eventHash: ev.eventHash ?? null,
        createdAt: ev.createdAt.toISOString(),
      })),
      lockedUsers: lockedCredRows.map(({ user, cred }) => ({
        userId: String(user.id),
        email: user.email,
        displayName: user.displayName,
        failedAttempts: cred.failedAttempts,
        lockedUntil: cred.lockedUntil ? cred.lockedUntil.toISOString() : null,
      })),
      organizationStatuses: orgRows.map((o) => ({
        organizationId: String(o.id),
        name: o.name,
        code: o.code,
        status: o.status,
        subscriptionStatus: o.subscriptionStatus,
        openAlerts: openAlertsByOrg.get(o.id) ?? 0,
      })),
      alerts,
      activeSessions,
      backups,
      retentionRuns,
    };

    return payload;
  }

  if (input.effectiveRole === 'org_admin') {
    if (!input.organizationId) {
      throw new AuthorizationError(
        'Select an organization to view organization security monitoring.',
      );
    }

    const orgId = input.organizationId;
    const [
      openAlertsRow,
      failedLoginsRow,
      memberRows,
      attendanceExceptionsRow,
      auditIntegrity,
      alerts,
      orgAuditRows,
      activeSessions,
      retentionRuns,
    ] = await Promise.all([
      db
        .select({ total: count() })
        .from(securityAlerts)
        .where(
          and(
            eq(securityAlerts.organizationId, orgId),
            eq(securityAlerts.status, 'OPEN'),
          ),
        ),
      db
        .select({ total: count() })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.organizationId, orgId),
            eq(auditEvents.action, 'auth.login.failed'),
            gte(auditEvents.createdAt, dayAgo),
          ),
        ),
      db
        .select({
          membership: organizationMemberships,
          user: users,
          cred: userCredentials,
        })
        .from(organizationMemberships)
        .innerJoin(users, eq(organizationMemberships.userId, users.id))
        .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
        .where(
          and(
            eq(organizationMemberships.organizationId, orgId),
            ne(users.platformRole, 'super_admin'),
          ),
        ),
      db
        .select({ total: count() })
        .from(attendanceSessions)
        .where(
          and(
            eq(attendanceSessions.organizationId, orgId),
            inArray(attendanceSessions.status, ['EXPIRED_NO_CLOCK_OUT', 'FLAGGED']),
          ),
        ),
      verifyAuditChainIntegrity({ organizationId: orgId, limit: 300 }),
      listSecurityAlertsScoped({
        actorRole: 'org_admin',
        actorUserId,
        organizationId: orgId,
        limit: 40,
      }),
      db
        .select()
        .from(organizationAuditEvents)
        .where(eq(organizationAuditEvents.organizationId, orgId))
        .orderBy(desc(organizationAuditEvents.createdAt))
        .limit(25),
      listScopedActiveSessions({
        actorRole: 'org_admin',
        actorUserId,
        organizationId: orgId,
        currentSessionId: input.principal.sessionId,
        limit: 40,
      }),
      listDataRetentionRuns({
        actorRole: 'org_admin',
        organizationId: orgId,
        limit: 10,
      }),
    ]);

    const lockedMembersList = memberRows.filter(
      (r) =>
        (r.cred?.lockedUntil && r.cred.lockedUntil > now) ||
        r.user.accountStatus === 'suspended' ||
        r.user.accountStatus === 'disabled' ||
        r.membership.status === 'suspended' ||
        r.membership.status === 'deactivated',
    );
    const lockedCount = memberRows.filter(
      (r) => r.cred?.lockedUntil && r.cred.lockedUntil > now,
    ).length;
    const suspendedCount = memberRows.filter(
      (r) =>
        r.user.accountStatus === 'suspended' ||
        r.user.accountStatus === 'disabled' ||
        r.membership.status === 'suspended' ||
        r.membership.status === 'deactivated',
    ).length;
    const pendingActivations = memberRows.filter(
      (r) =>
        r.user.accountStatus === 'pending_activation' ||
        r.user.accountStatus === 'invited',
    ).length;

    const payload: SecurityOverviewOrgAdmin = {
      scope: 'org_admin',
      organizationId: String(orgId),
      organizationName: input.organizationName ?? 'Organization',
      generatedAt,
      kpis: {
        openAlerts: Number(openAlertsRow[0]?.total ?? 0),
        failedLogins24h: Number(failedLoginsRow[0]?.total ?? 0),
        lockedMembers: lockedCount,
        suspendedMembers: suspendedCount,
        pendingActivations,
        activeSessions: activeSessions.length,
        attendanceExceptions: Number(attendanceExceptionsRow[0]?.total ?? 0),
      },
      auditIntegrity,
      alerts,
      recentEvents: orgAuditRows.map((ev) => ({
        id: String(ev.id),
        action: ev.action,
        actorRole: ev.actorRole ?? null,
        resourceType: ev.targetType,
        resourceId: ev.targetId ?? null,
        result: ev.result,
        createdAt: ev.createdAt.toISOString(),
      })),
      lockedOrSuspendedMembers: lockedMembersList.map((r) => ({
        userId: String(r.user.id),
        email: r.user.email,
        displayName: r.user.displayName,
        accountStatus: r.user.accountStatus,
        membershipStatus: r.membership.status,
        failedAttempts: r.cred?.failedAttempts ?? 0,
        lockedUntil: r.cred?.lockedUntil
          ? r.cred.lockedUntil.toISOString()
          : null,
      })),
      activeSessions,
      retentionRuns,
    };

    return payload;
  }

  // Strictly sanitized personal security view for org_user — zero technical/system internals
  const [sessions, personalEvents, credRows, personalAlerts] = await Promise.all([
    listScopedActiveSessions({
      actorRole: 'org_user',
      actorUserId,
      organizationId: input.organizationId,
      currentSessionId: input.principal.sessionId,
      limit: 15,
    }),
    db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, actorUserId),
          inArray(auditEvents.action, Object.keys(USER_FRIENDLY_ACTIVITY_LABELS)),
        ),
      )
      .orderBy(desc(auditEvents.createdAt))
      .limit(15),
    db
      .select({
        mustChangePassword: userCredentials.mustChangePassword,
        passwordChangedAt: userCredentials.passwordChangedAt,
      })
      .from(userCredentials)
      .where(eq(userCredentials.userId, actorUserId))
      .limit(1),
    db
      .select()
      .from(securityAlerts)
      .where(eq(securityAlerts.targetUserId, actorUserId))
      .orderBy(desc(securityAlerts.lastOccurredAt))
      .limit(10),
  ]);

  const cred = credRows[0];
  const userPayload: SecurityOverviewUser = {
    scope: 'org_user',
    generatedAt,
    accountStatusLabel:
      input.principal.accountStatus === 'active'
        ? 'Account active and protected'
        : 'Account attention required',
    passwordStatus: {
      mustChangePassword: Boolean(cred?.mustChangePassword),
      lastChangedLabel: cred?.passwordChangedAt
        ? `Updated on ${cred.passwordChangedAt.toLocaleDateString()}`
        : 'Standard password configured',
    },
    activeSessions: sessions.map((s) => ({
      sessionId: s.sessionId,
      signInMethod:
        s.authMethod === 'firebase' ? 'Google Sign-In' : 'Password Sign-In',
      deviceLabel: s.deviceSummary ?? 'Web Browser',
      signedInAt: s.createdAt,
      lastActiveAt: s.lastActivityAt,
      expiresAt: s.expiresAt,
      isCurrent: s.isCurrent,
    })),
    recentSignInActivity: personalEvents.map((ev) => ({
      id: String(ev.id),
      eventLabel:
        USER_FRIENDLY_ACTIVITY_LABELS[ev.action] ?? 'Account activity recorded',
      deviceLabel: ev.deviceSummary ?? 'Web Browser',
      timestamp: ev.createdAt.toISOString(),
    })),
    notifications: personalAlerts.map((a) => ({
      id: String(a.id),
      title: a.title,
      message: a.message,
      severity: (a.severity as SecurityAlertSeverity) || 'INFO',
      status: (a.status as SecurityAlertStatus) || 'OPEN',
      timestamp: a.lastOccurredAt.toISOString(),
    })),
  };

  return userPayload;
}
