import crypto from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from './index.ts';
import { recordOrganizationAuditEvent } from './organizationRepository.ts';
import {
  auditEvents,
  authSessions,
  organizationMemberPermissions,
  organizationMemberships,
  organizations,
  roleDefinitions,
  staffRegistrationLinks,
  userCredentials,
  userInvitations,
  userRegistrationRequests,
  userRoleAssignments,
  users,
} from './schema.ts';
import { getActiveSubscriptionForEnforcement } from './subscriptionRepository.ts';
import {
  LOCKED_SUPER_ADMIN_EMAIL,
  generateOpaqueToken,
  generateTemporaryPassword,
  hashPassword,
  hashToken,
  isLockedSuperAdminEmail,
  validatePasswordStrength,
  verifyPassword,
} from '../server/auth/password.ts';
import { getServerEnv } from '../server/config/env.ts';
import {
  buildActivationUrl,
  buildM2ActivationEmailBody,
  dispatchRegistrationEmailNotification,
  recordRegistrationLifecycleNotification,
} from '../server/services/registrationNotificationService.ts';
import {
  allocateNextMemberUidTx,
  isUidTakenTx,
} from '../server/services/uidService.ts';
import type { PaginatedResult } from '../shared/types/common.ts';
import {
  ALL_GRANULAR_PERMISSIONS,
  MODULE_PERMISSION_DOMAINS,
  type AccountStatus,
  type GranularPermissionCode,
  type InvitationStatus,
  type ModulePermissionAction,
  type ModulePermissionDomain,
  type OrgUsersDashboardSummary,
  type OrganizationMemberRecord,
  type OrganizationMemberRole,
  type OrganizationSeatPolicy,
  type PlatformRole,
  type PlatformUserStatistics,
  type RegistrationNotificationRecord,
  type SubscriptionPlanFeatures,
  type UserInvitationRecord,
  type UserSummaryRecord,
} from '../shared/types/tenant.ts';

export class UserDomainError extends Error {
  public readonly reason:
    | 'ORG_NOT_FOUND'
    | 'USER_NOT_FOUND'
    | 'MEMBER_NOT_FOUND'
    | 'EMAIL_ALREADY_EXISTS'
    | 'LOGIN_ID_ALREADY_EXISTS'
    | 'MEMBER_ALREADY_EXISTS'
    | 'INVITE_ALREADY_PENDING'
    | 'INVITE_NOT_FOUND'
    | 'INVITE_ALREADY_USED'
    | 'INVITE_EXPIRED_OR_REVOKED'
    | 'SUBSCRIPTION_INACTIVE'
    | 'SUBSCRIPTION_LIMIT_REACHED'
    | 'SUBSCRIPTION_FEATURE_DISABLED'
    | 'CANNOT_MODIFY_SUPER_ADMIN'
    | 'SELF_ESCALATION_BLOCKED'
    | 'PERMISSION_CEILING_EXCEEDED'
    | 'CANNOT_DISABLE_SELF'
    | 'CANNOT_SUSPEND_PRIMARY_ADMIN'
    | 'ORG_SUSPENDED'
    | 'INVALID_PASSWORD'
    | 'INVALID_OPERATION';

  constructor(reason: UserDomainError['reason'], message: string) {
    super(message);
    this.name = 'UserDomainError';
    this.reason = reason;
  }
}

const VALID_GRANULAR_SET = new Set<string>(ALL_GRANULAR_PERMISSIONS);

export const DEFAULT_ORG_USER_PERMISSIONS: readonly GranularPermissionCode[] = [
  'validation:view',
  'validation:create',
  'validation:edit',
  'validation:export',
  'collect:view',
  'collect:create',
  'collect:edit',
  'collect:export',
  'analysis:view',
  'analysis:create',
  'analysis:export',
  'reports:view',
  'reports:export',
];

const DEFAULT_ORG_USER_SET = new Set<GranularPermissionCode>(
  DEFAULT_ORG_USER_PERMISSIONS,
);

const ORG_USER_CEILING_SET = new Set<GranularPermissionCode>(
  MODULE_PERMISSION_DOMAINS.flatMap((entry) =>
    entry.orgUserAllowedActions.map(
      (action) => `${entry.domain}:${action}` as GranularPermissionCode,
    ),
  ),
);

export function getAllowedPermissionsForMemberRole(
  role: OrganizationMemberRole,
): readonly GranularPermissionCode[] {
  if (role === 'org_admin') {
    return ALL_GRANULAR_PERMISSIONS;
  }
  return Array.from(ORG_USER_CEILING_SET);
}

export function getDefaultPermissionsForMemberRole(
  role: OrganizationMemberRole,
): readonly GranularPermissionCode[] {
  if (role === 'org_admin') {
    return ALL_GRANULAR_PERMISSIONS;
  }
  return DEFAULT_ORG_USER_PERMISSIONS;
}

function normalizeMemberRole(value: string): OrganizationMemberRole {
  return value === 'org_admin' ? 'org_admin' : 'org_user';
}

function normalizePlatformRole(value: string): PlatformRole {
  if (value === 'super_admin' || value === 'org_admin' || value === 'org_user') {
    return value;
  }
  return 'org_user';
}

function normalizeAccountStatus(value: string): AccountStatus {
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

function normalizeMembershipStatus(
  value: string,
): OrganizationMemberRecord['membershipStatus'] {
  if (
    value === 'active' ||
    value === 'invited' ||
    value === 'suspended' ||
    value === 'deactivated' ||
    value === 'revoked'
  ) {
    return value;
  }
  return 'active';
}

function normalizeInvitationStatus(value: string): InvitationStatus {
  if (
    value === 'PENDING' ||
    value === 'ACCEPTED' ||
    value === 'EXPIRED' ||
    value === 'REVOKED'
  ) {
    return value;
  }
  return 'PENDING';
}

function computeEffectivePermissions(
  role: OrganizationMemberRole,
  overrideRows: readonly { permissionCode: string; granted: boolean }[],
): GranularPermissionCode[] {
  const ceiling =
    role === 'org_admin' ? VALID_GRANULAR_SET : ORG_USER_CEILING_SET;
  const effective = new Set<GranularPermissionCode>(
    role === 'org_admin' ? ALL_GRANULAR_PERMISSIONS : DEFAULT_ORG_USER_SET,
  );

  for (const row of overrideRows) {
    const code = row.permissionCode as GranularPermissionCode;
    if (!ceiling.has(code)) {
      continue;
    }
    if (row.granted) {
      effective.add(code);
    } else {
      effective.delete(code);
    }
  }

  return ALL_GRANULAR_PERMISSIONS.filter((code) => effective.has(code));
}

function normalizeLoginId(value?: string | null): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export function isPermissionAllowedBySubscription(
  code: GranularPermissionCode,
  features?: SubscriptionPlanFeatures | null,
): boolean {
  if (!features) {
    return true;
  }
  if (code.startsWith('validation:') && !features.validation) {
    return false;
  }
  if (code.startsWith('collect:') && !features.collect) {
    return false;
  }
  if (code.startsWith('analysis:') && !features.analysis) {
    return false;
  }
  return true;
}

function assertSubscriptionAllowsPermissions(
  requested: readonly GranularPermissionCode[],
  features?: SubscriptionPlanFeatures | null,
): void {
  if (!features) {
    return;
  }
  for (const code of requested) {
    if (!isPermissionAllowedBySubscription(code, features)) {
      throw new UserDomainError(
        'SUBSCRIPTION_FEATURE_DISABLED',
        `Permission "${code}" is not included in the organization's active subscription plan.`,
      );
    }
  }
}

function validateRequestedPermissionsForRole(
  role: OrganizationMemberRole,
  requested: readonly string[],
  features?: SubscriptionPlanFeatures | null,
): GranularPermissionCode[] {
  const ceiling =
    role === 'org_admin' ? VALID_GRANULAR_SET : ORG_USER_CEILING_SET;
  const validated: GranularPermissionCode[] = [];
  const seen = new Set<string>();

  for (const rawCode of requested) {
    const code = rawCode.trim();
    if (!VALID_GRANULAR_SET.has(code)) {
      throw new UserDomainError(
        'PERMISSION_CEILING_EXCEEDED',
        `Unknown granular permission code: ${code}`,
      );
    }
    if (!ceiling.has(code as GranularPermissionCode)) {
      throw new UserDomainError(
        'PERMISSION_CEILING_EXCEEDED',
        `Role "${role}" is not permitted to hold permission "${code}".`,
      );
    }
    if (!seen.has(code)) {
      seen.add(code);
      validated.push(code as GranularPermissionCode);
    }
  }

  assertSubscriptionAllowsPermissions(validated, features);
  return validated;
}

export async function expireDueInvitations(
  now: Date = new Date(),
  requestId?: string,
): Promise<number> {
  const dueRows = await db
    .select()
    .from(userInvitations)
    .where(
      and(
        eq(userInvitations.status, 'PENDING'),
        lte(userInvitations.expiresAt, now),
      ),
    );

  if (dueRows.length === 0) {
    return 0;
  }

  let expiredCount = 0;
  for (const invite of dueRows) {
    const updated = await db
      .update(userInvitations)
      .set({ status: 'EXPIRED', updatedAt: now })
      .where(
        and(
          eq(userInvitations.id, invite.id),
          eq(userInvitations.status, 'PENDING'),
        ),
      )
      .returning({ id: userInvitations.id });

    if (updated.length > 0) {
      expiredCount += 1;
      await recordOrganizationAuditEvent({
        organizationId: invite.organizationId,
        actorUserId: null,
        actorRole: 'system_scheduler',
        action: 'invite.expired',
        result: 'success',
        targetType: 'user_invitation',
        targetId: String(invite.id),
        details: {
          email: invite.email,
          assignedUid: invite.assignedUid ?? null,
          expiredAt: invite.expiresAt.toISOString(),
        },
        requestId,
      }).catch(() => undefined);

      await recordRegistrationLifecycleNotification({
        organizationId: invite.organizationId,
        invitationId: invite.id,
        eventType: 'activation.failed_or_expired',
        recipientEmail: invite.email,
        subject: 'Invitation Expired',
        assignedUid: invite.assignedUid ?? null,
        status: 'EXPIRED',
        errorMessage: `Activation invitation expired at ${invite.expiresAt.toISOString()}.`,
      }).catch(() => undefined);
    }
  }

  return expiredCount;
}

export async function getOrganizationSeatPolicy(
  organizationId: number,
  now: Date = new Date(),
): Promise<OrganizationSeatPolicy> {
  await expireDueInvitations(now).catch(() => undefined);

  const subCheck = await getActiveSubscriptionForEnforcement(organizationId, now);

  // M2R-SUBSCRIPTION-TERMS-018: Subscription user limits count Organization Users ONLY.
  // The Team Admin (org_admin) account MUST NOT count toward the subscription limit.
  const [activeMembersRow] = await db
    .select({ total: count() })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, organizationId),
        eq(organizationMemberships.status, 'active'),
        eq(organizationMemberships.role, 'org_user'),
      ),
    );

  const [pendingInvitesRow] = await db
    .select({ total: count() })
    .from(userInvitations)
    .where(
      and(
        eq(userInvitations.organizationId, organizationId),
        eq(userInvitations.status, 'PENDING'),
        gt(userInvitations.expiresAt, now),
      ),
    );

  const activeUsers = Number(activeMembersRow?.total ?? 0);
  const pendingInvites = Number(pendingInvitesRow?.total ?? 0);
  const usedSeats = activeUsers + pendingInvites;

  if (!subCheck.active || !subCheck.subscription) {
    const blockReason =
      subCheck.status === 'EXPIRED'
        ? 'Your subscription has expired. Renew your plan before adding or inviting users.'
        : subCheck.status === 'SUSPENDED'
          ? 'Your subscription is suspended. Restore billing before adding or inviting users.'
          : subCheck.status === 'PENDING_APPROVAL'
            ? 'Your subscription payment is awaiting approval before adding users.'
            : 'An active subscription is required to add or invite organization users.';

    return {
      hasActiveSubscription: false,
      subscriptionStatus: subCheck.status,
      planName: subCheck.subscription?.planName ?? null,
      maxUsers: subCheck.subscription?.maxUsers ?? 0,
      activeUsers,
      pendingInvites,
      usedSeats,
      availableSeats: 0,
      canAddUsers: false,
      blockReason,
    };
  }

  const maxUsers = subCheck.subscription.maxUsers;
  const availableSeats = Math.max(0, maxUsers - usedSeats);
  const canAddUsers = usedSeats < maxUsers;

  return {
    hasActiveSubscription: true,
    subscriptionStatus: subCheck.subscription.status,
    planName: subCheck.subscription.planName,
    maxUsers,
    activeUsers,
    pendingInvites,
    usedSeats,
    availableSeats,
    canAddUsers,
    blockReason: canAddUsers
      ? null
      : `Subscription seat limit reached (${usedSeats}/${maxUsers} seats used by active members and pending invites).`,
  };
}

export function assertSeatPolicyAllowsAddition(policy: OrganizationSeatPolicy): void {
  if (!policy.hasActiveSubscription) {
    throw new UserDomainError(
      'SUBSCRIPTION_INACTIVE',
      policy.blockReason ?? 'An active subscription is required.',
    );
  }
  if (!policy.canAddUsers) {
    throw new UserDomainError(
      'SUBSCRIPTION_LIMIT_REACHED',
      policy.blockReason ?? 'Organization subscription user limit reached.',
    );
  }
}

export async function getOrgUsersDashboardSummary(
  organizationId: number,
  now: Date = new Date(),
): Promise<OrgUsersDashboardSummary> {
  const [seatPolicy, subCheck, membershipRows, pendingRegRow, activeLinksRow] =
    await Promise.all([
      getOrganizationSeatPolicy(organizationId, now),
      getActiveSubscriptionForEnforcement(organizationId, now),
      db
        .select({ status: organizationMemberships.status })
        .from(organizationMemberships)
        .where(eq(organizationMemberships.organizationId, organizationId)),
      db
        .select({ total: count() })
        .from(userRegistrationRequests)
        .where(
          and(
            eq(userRegistrationRequests.organizationId, organizationId),
            eq(userRegistrationRequests.status, 'PENDING'),
          ),
        ),
      db
        .select({ total: count() })
        .from(staffRegistrationLinks)
        .where(
          and(
            eq(staffRegistrationLinks.organizationId, organizationId),
            eq(staffRegistrationLinks.status, 'ACTIVE'),
            or(
              isNull(staffRegistrationLinks.expiresAt),
              gt(staffRegistrationLinks.expiresAt, now),
            ),
            or(
              isNull(staffRegistrationLinks.maxRegistrations),
              lt(
                staffRegistrationLinks.registrationsCount,
                staffRegistrationLinks.maxRegistrations,
              ),
            ),
          ),
        ),
    ]);

  let suspendedUsers = 0;
  let deactivatedUsers = 0;
  for (const row of membershipRows) {
    if (row.status === 'suspended') {
      suspendedUsers += 1;
    } else if (row.status === 'deactivated') {
      deactivatedUsers += 1;
    }
  }

  return {
    totalUsers: membershipRows.length,
    activeUsers: seatPolicy.activeUsers,
    suspendedUsers,
    deactivatedUsers,
    pendingInvites: seatPolicy.pendingInvites,
    pendingRegistrations: Number(pendingRegRow[0]?.total ?? 0),
    activeRegistrationLinks: Number(activeLinksRow[0]?.total ?? 0),
    availableSeats: seatPolicy.availableSeats,
    seatPolicy,
    subscriptionFeatures: subCheck.active
      ? (subCheck.subscription?.features ?? null)
      : null,
  };
}

export async function listOrganizationMembersAdvanced(input: {
  organizationId: number;
  search?: string;
  roleFilter?: OrganizationMemberRole;
  statusFilter?: 'active' | 'invited' | 'suspended' | 'deactivated' | 'revoked';
  page: number;
  limit: number;
}): Promise<PaginatedResult<OrganizationMemberRecord>> {
  const offset = (input.page - 1) * input.limit;

  const [org] = await db
    .select({ id: organizations.id, primaryAdminUserId: organizations.primaryAdminUserId })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new UserDomainError('ORG_NOT_FOUND', 'Organization was not found.');
  }

  const conditions: SQL[] = [
    eq(organizationMemberships.organizationId, input.organizationId),
  ];

  if (input.roleFilter) {
    conditions.push(eq(organizationMemberships.role, input.roleFilter));
  }
  if (input.statusFilter) {
    conditions.push(eq(organizationMemberships.status, input.statusFilter));
  }
  if (input.search && input.search.trim().length > 0) {
    const pattern = `%${input.search.trim()}%`;
    conditions.push(
      or(
        ilike(users.email, pattern),
        ilike(users.loginId, pattern),
        ilike(users.assignedUid, pattern),
        ilike(users.displayName, pattern),
      )!,
    );
  }

  const whereClause = and(...conditions);

  const [totalRow] = await db
    .select({ total: count() })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .where(whereClause);

  const total = Number(totalRow?.total ?? 0);

  const rows = await db
    .select({
      membership: organizationMemberships,
      user: users,
      credentialMustChange: userCredentials.mustChangePassword,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
    .where(whereClause)
    .orderBy(desc(organizationMemberships.createdAt))
    .limit(input.limit)
    .offset(offset);

  const userIds = rows.map((r) => r.user.id);
  const permRows =
    userIds.length > 0
      ? await db
          .select()
          .from(organizationMemberPermissions)
          .where(
            and(
              eq(organizationMemberPermissions.organizationId, input.organizationId),
              inArray(organizationMemberPermissions.userId, userIds),
            ),
          )
      : [];

  const permByUser = new Map<
    number,
    { permissionCode: string; granted: boolean }[]
  >();
  for (const p of permRows) {
    const arr = permByUser.get(p.userId) ?? [];
    arr.push({ permissionCode: p.permissionCode, granted: p.granted });
    permByUser.set(p.userId, arr);
  }

  const items: OrganizationMemberRecord[] = rows.map(
    ({ membership, user, credentialMustChange }) => {
      const role = normalizeMemberRole(membership.role);
      return {
        membershipId: String(membership.id),
        organizationId: String(membership.organizationId),
        userId: String(user.id),
        loginId: user.loginId ?? null,
        assignedUid: user.assignedUid ?? null,
        email: user.email,
        displayName: user.displayName,
        memberRole: role,
        membershipStatus: normalizeMembershipStatus(membership.status),
        accountStatus: normalizeAccountStatus(user.accountStatus),
        isPrimaryAdmin: org.primaryAdminUserId === user.id,
        mustChangePassword: Boolean(credentialMustChange),
        lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
        lastActivityAt: membership.lastActivityAt
          ? membership.lastActivityAt.toISOString()
          : null,
        grantedPermissions: computeEffectivePermissions(
          role,
          permByUser.get(user.id) ?? [],
        ),
        joinedAt: membership.createdAt.toISOString(),
      };
    },
  );

  const totalPages = Math.max(1, Math.ceil(total / input.limit));
  return {
    items,
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function addUserDirectlyToOrganization(input: {
  organizationId: number;
  email?: string | null;
  loginId?: string | null;
  displayName?: string | null;
  password?: string | null;
  issueTemporaryPassword?: boolean;
  sendActivationInvite?: boolean;
  emergencyCredentials?: boolean;
  memberRole: OrganizationMemberRole;
  initialPermissions?: readonly string[];
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<
  OrganizationMemberRecord & {
    temporaryPassword?: string;
    rawInviteToken?: string;
    activationRequired?: boolean;
    invitation?: UserInvitationRecord;
    notification?: RegistrationNotificationRecord;
  }
> {
  if (input.actorRole !== 'super_admin' && input.memberRole !== 'org_user') {
    throw new UserDomainError(
      'SELF_ESCALATION_BLOCKED',
      'Team Admins can only create User accounts within their organization.',
    );
  }

  const env = getServerEnv();
  const normalizedLoginId = normalizeLoginId(input.loginId);
  const isTeamAdminRole = input.memberRole === 'org_admin';
  const useEmergencyCredentials = Boolean(
    !isTeamAdminRole && input.emergencyCredentials,
  );

  if (useEmergencyCredentials) {
    if (!normalizedLoginId || normalizedLoginId.length < 3) {
      throw new UserDomainError(
        'INVALID_OPERATION',
        'A generated or custom Emergency Unique ID is required.',
      );
    }
    if (!input.password || !input.password.trim()) {
      throw new UserDomainError(
        'INVALID_PASSWORD',
        'A strong emergency password is required for direct registration.',
      );
    }
    if (input.sendActivationInvite) {
      throw new UserDomainError(
        'INVALID_OPERATION',
        'Emergency direct registration cannot use an activation link.',
      );
    }
  }

  const useActivationInviteFlow = Boolean(
    !isTeamAdminRole &&
      !useEmergencyCredentials &&
      input.sendActivationInvite &&
      !input.issueTemporaryPassword &&
      (!input.password || !input.password.trim()),
  );

  if (useActivationInviteFlow && (!input.email || !input.email.trim())) {
    throw new UserDomainError(
      'INVALID_OPERATION',
      'A valid email address is required to send an account activation link.',
    );
  }

  const rawEmail =
    input.email?.trim() ||
    (normalizedLoginId ? `${normalizedLoginId}@team.m2report.local` : '');
  if (!rawEmail) {
    throw new UserDomainError(
      'INVALID_OPERATION',
      'Provide a Login ID or email address.',
    );
  }
  const normalizedEmail = rawEmail.toLowerCase();
  const seatPolicy = await getOrganizationSeatPolicy(input.organizationId);
  assertSeatPolicyAllowsAddition(seatPolicy);

  const subCheck = await getActiveSubscriptionForEnforcement(input.organizationId);
  const subFeatures = subCheck.active
    ? (subCheck.subscription?.features ?? null)
    : null;

  const requestedPermissions = input.initialPermissions
    ? validateRequestedPermissionsForRole(
        input.memberRole,
        input.initialPermissions,
        subFeatures,
      )
    : getDefaultPermissionsForMemberRole(input.memberRole).filter((code) =>
        isPermissionAllowedBySubscription(code, subFeatures),
      );

  const isTempCredential = Boolean(
    !isTeamAdminRole &&
      !useEmergencyCredentials &&
      !useActivationInviteFlow &&
      (input.issueTemporaryPassword || !input.password || !input.password.trim()),
  );
  let passwordHash: string | null = null;
  let generatedTempPassword: string | undefined;
  const now = new Date();
  let tempPasswordExpiresAt: Date | null = null;

  if (!useActivationInviteFlow) {
    const hasCustomPassword = Boolean(
      input.password && input.password.trim().length > 0,
    );
    const rawPasswordToHash = hasCustomPassword
      ? input.password!
      : generateTemporaryPassword();
    generatedTempPassword =
      isTempCredential || (!hasCustomPassword && isTeamAdminRole)
        ? rawPasswordToHash
        : undefined;

    if (hasCustomPassword) {
      const strength = validatePasswordStrength(rawPasswordToHash);
      if (!strength.valid) {
        throw new UserDomainError(
          'INVALID_PASSWORD',
          strength.errors.join(' '),
        );
      }
    }
    passwordHash = await hashPassword(rawPasswordToHash);
    tempPasswordExpiresAt = isTempCredential
      ? new Date(now.getTime() + env.tempCredentialTtlHours * 3600 * 1000)
      : null;
  }

  const created = await db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    if (!org) {
      throw new UserDomainError('ORG_NOT_FOUND', 'Organization was not found.');
    }

    if (normalizedLoginId) {
      const [dupLogin] = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.loginId, normalizedLoginId))
        .limit(1);

      if (dupLogin && dupLogin.email !== normalizedEmail) {
        throw new UserDomainError(
          'LOGIN_ID_ALREADY_EXISTS',
          'This Login ID is already assigned to another account.',
        );
      }
    }

    const [existingUser] = await tx
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    let targetUser = existingUser;

    let rawInviteToken: string | undefined;
    let inviteRow: typeof userInvitations.$inferSelect | undefined;

    if (targetUser) {
      if (targetUser.platformRole === 'super_admin' && input.actorRole !== 'super_admin') {
        throw new UserDomainError(
          'CANNOT_MODIFY_SUPER_ADMIN',
          'Cannot add or modify a Super Admin account from organization administration.',
        );
      }

      let allocatedUid = targetUser.assignedUid ?? null;
      if (!allocatedUid && targetUser.platformRole !== 'super_admin') {
        const uidAlloc = await allocateNextMemberUidTx(tx, input.organizationId);
        allocatedUid = uidAlloc.assignedUid;
      }

      if (
        (normalizedLoginId && targetUser.loginId !== normalizedLoginId) ||
        allocatedUid !== targetUser.assignedUid
      ) {
        const [u] = await tx
          .update(users)
          .set({
            loginId: normalizedLoginId ?? targetUser.loginId,
            assignedUid: allocatedUid,
            updatedAt: now,
          })
          .where(eq(users.id, targetUser.id))
          .returning();
        targetUser = u;
      }

      const [existingMembership] = await tx
        .select()
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, input.organizationId),
            eq(organizationMemberships.userId, targetUser.id),
          ),
        )
        .limit(1);

      if (existingMembership) {
        throw new UserDomainError(
          'MEMBER_ALREADY_EXISTS',
          'A user with this email is already a member of this organization.',
        );
      }
    } else {
      let assignedUid: string;
      let effectiveLoginId: string;
      if (useEmergencyCredentials && normalizedLoginId) {
        const candidateUpper = normalizedLoginId.toUpperCase();
        const taken = await isUidTakenTx(tx, candidateUpper);
        if (taken) {
          throw new UserDomainError(
            'LOGIN_ID_ALREADY_EXISTS',
            'This Emergency Unique ID is already assigned. Please generate a new one.',
          );
        }
        assignedUid = candidateUpper;
        effectiveLoginId = normalizedLoginId;
      } else {
        const uidAlloc = await allocateNextMemberUidTx(tx, input.organizationId);
        assignedUid = uidAlloc.assignedUid;
        effectiveLoginId =
          normalizedLoginId ?? uidAlloc.assignedUid.toLowerCase();
      }

      const [insertedUser] = await tx
        .insert(users)
        .values({
          uid: `local_${crypto.randomUUID()}`,
          loginId: effectiveLoginId,
          assignedUid,
          email: normalizedEmail,
          displayName: input.displayName?.trim() || null,
          platformRole: input.memberRole,
          accountStatus: useActivationInviteFlow ? 'pending_activation' : 'active',
        })
        .returning();

      targetUser = insertedUser;

      if (!useActivationInviteFlow && passwordHash) {
        await tx.insert(userCredentials).values({
          userId: targetUser.id,
          passwordHash,
          algorithm: 'scrypt',
          failedAttempts: 0,
          mustChangePassword: isTempCredential,
          optionalPasswordChange: false,
          tempPasswordExpiresAt,
        });
      }
    }

    // Never elevate platformRole to super_admin; only Super Admin can elevate org_user -> org_admin
    if (
      input.actorRole === 'super_admin' &&
      targetUser.platformRole === 'org_user' &&
      input.memberRole === 'org_admin'
    ) {
      const [u] = await tx
        .update(users)
        .set({ platformRole: 'org_admin', updatedAt: now })
        .where(eq(users.id, targetUser.id))
        .returning();
      targetUser = u;
    }

    const membershipStatus =
      useActivationInviteFlow && targetUser.accountStatus === 'pending_activation'
        ? 'invited'
        : 'active';

    const [membership] = await tx
      .insert(organizationMemberships)
      .values({
        organizationId: input.organizationId,
        userId: targetUser.id,
        role: input.memberRole,
        status: membershipStatus,
        invitedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .returning();

    const [roleDef] = await tx
      .select({ id: roleDefinitions.id })
      .from(roleDefinitions)
      .where(eq(roleDefinitions.code, input.memberRole))
      .limit(1);

    if (roleDef) {
      await tx.insert(userRoleAssignments).values({
        userId: targetUser.id,
        roleId: roleDef.id,
        organizationId: input.organizationId,
        assignedByUserId: input.actorUserId,
      });
    }

    const requestedSet = new Set<GranularPermissionCode>(requestedPermissions);
    for (const permCode of ALL_GRANULAR_PERMISSIONS) {
      await tx
        .insert(organizationMemberPermissions)
        .values({
          organizationId: input.organizationId,
          userId: targetUser.id,
          permissionCode: permCode,
          granted: requestedSet.has(permCode),
          updatedByUserId: input.actorUserId,
        })
        .onConflictDoUpdate({
          target: [
            organizationMemberPermissions.organizationId,
            organizationMemberPermissions.userId,
            organizationMemberPermissions.permissionCode,
          ],
          set: {
            granted: requestedSet.has(permCode),
            updatedByUserId: input.actorUserId,
            updatedAt: now,
          },
        });
    }

    if (useActivationInviteFlow) {
      await tx
        .update(userInvitations)
        .set({ status: 'REVOKED', revokedAt: now, updatedAt: now })
        .where(
          and(
            eq(userInvitations.organizationId, input.organizationId),
            eq(userInvitations.email, normalizedEmail),
            eq(userInvitations.status, 'PENDING'),
          ),
        );

      rawInviteToken = generateOpaqueToken(32);
      const tokenHash = hashToken(rawInviteToken);
      const inviteExpiresAt = new Date(now.getTime() + 72 * 3600 * 1000);
      const [insertedInvite] = await tx
        .insert(userInvitations)
        .values({
          organizationId: input.organizationId,
          email: normalizedEmail,
          displayName: targetUser.displayName,
          invitedRole: input.memberRole,
          initialPermissions: [...requestedPermissions],
          tokenHash,
          assignedUid: targetUser.assignedUid,
          status: 'PENDING',
          invitedByUserId: input.actorUserId,
          expiresAt: inviteExpiresAt,
          lastSentAt: now,
          resendCount: 0,
        })
        .returning();
      inviteRow = insertedInvite;
    } else {
      // Cancel any open invitation for this email in this org
      await tx
        .update(userInvitations)
        .set({
          status: 'ACCEPTED',
          acceptedByUserId: targetUser.id,
          acceptedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(userInvitations.organizationId, input.organizationId),
            eq(userInvitations.email, normalizedEmail),
            eq(userInvitations.status, 'PENDING'),
          ),
        );
    }

    return {
      org,
      user: targetUser,
      membership,
      grantedPermissions: requestedPermissions,
      rawInviteToken,
      inviteRow,
    };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'user.created',
    result: 'success',
    targetType: 'organization_membership',
    targetId: String(created.user.id),
    details: {
      email: created.user.email,
      loginId: created.user.loginId ?? null,
      assignedUid: created.user.assignedUid ?? null,
      memberRole: input.memberRole,
      activationRequired: Boolean(created.rawInviteToken),
      emergencyCredentials: useEmergencyCredentials,
      mustChangePassword: isTempCredential,
      permissionCount: created.grantedPermissions.length,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const notification =
    isTeamAdminRole || useEmergencyCredentials
      ? undefined
      : await dispatchRegistrationEmailNotification({
        organizationId: input.organizationId,
        userId: created.user.id,
        invitationId: created.inviteRow?.id ?? undefined,
        eventType: 'user.created',
        recipientEmail: created.user.email,
        subject: created.rawInviteToken
          ? `${created.org.name} — Activate Your M2 Report Account (${created.user.assignedUid ?? created.user.loginId})`
          : `${created.org.name} — M2 Report Account Provisioned (${created.user.assignedUid ?? created.user.loginId ?? 'Active'})`,
        bodyText: created.rawInviteToken
          ? buildM2ActivationEmailBody({
              recipientName: created.user.displayName,
              organizationName: created.org.name,
              roleLabel: 'User',
              assignedUid: created.user.assignedUid ?? null,
              activationUrl: buildActivationUrl(created.rawInviteToken),
              expiresAt: created.inviteRow?.expiresAt ?? now,
            })
          : `Your M2 Report User account for ${created.org.name} has been provisioned. Assigned UID: ${created.user.assignedUid ?? 'N/A'}. Sign in with your Login ID and change your password on first login.`,
        assignedUid: created.user.assignedUid ?? null,
        metadata: {
          memberRole: input.memberRole,
          activationRequired: Boolean(created.rawInviteToken),
          mustChangePassword: isTempCredential,
          expiresAt: created.inviteRow
            ? created.inviteRow.expiresAt.toISOString()
            : tempPasswordExpiresAt
              ? tempPasswordExpiresAt.toISOString()
              : null,
        },
      }).catch(() => undefined);

  const invitationRecord: UserInvitationRecord | undefined = created.inviteRow
    ? {
        id: String(created.inviteRow.id),
        organizationId: String(created.inviteRow.organizationId),
        assignedUid: created.inviteRow.assignedUid ?? null,
        email: created.inviteRow.email,
        displayName: created.inviteRow.displayName,
        invitedRole: normalizeMemberRole(created.inviteRow.invitedRole),
        initialPermissions: created.grantedPermissions,
        status: 'PENDING',
        invitedByUserId: created.inviteRow.invitedByUserId
          ? String(created.inviteRow.invitedByUserId)
          : null,
        expiresAt: created.inviteRow.expiresAt.toISOString(),
        acceptedAt: null,
        revokedAt: null,
        lastSentAt: created.inviteRow.lastSentAt
          ? created.inviteRow.lastSentAt.toISOString()
          : null,
        resendCount: created.inviteRow.resendCount,
        createdAt: created.inviteRow.createdAt.toISOString(),
      }
    : undefined;

  return {
    membershipId: String(created.membership.id),
    organizationId: String(created.membership.organizationId),
    userId: String(created.user.id),
    loginId: created.user.loginId ?? null,
    assignedUid: created.user.assignedUid ?? null,
    email: created.user.email,
    displayName: created.user.displayName,
    memberRole: input.memberRole,
    membershipStatus: normalizeMembershipStatus(created.membership.status),
    accountStatus: normalizeAccountStatus(created.user.accountStatus),
    isPrimaryAdmin: created.org.primaryAdminUserId === created.user.id,
    mustChangePassword: isTempCredential,
    lastLoginAt: created.user.lastLoginAt
      ? created.user.lastLoginAt.toISOString()
      : null,
    lastActivityAt: created.membership.lastActivityAt
      ? created.membership.lastActivityAt.toISOString()
      : null,
    grantedPermissions: created.grantedPermissions,
    joinedAt: created.membership.createdAt.toISOString(),
    temporaryPassword: generatedTempPassword,
    rawInviteToken: created.rawInviteToken,
    activationRequired: Boolean(created.rawInviteToken),
    invitation: invitationRecord,
    notification,
  };
}

export async function createUserInvitation(input: {
  organizationId: number;
  email: string;
  displayName?: string | null;
  invitedRole: OrganizationMemberRole;
  initialPermissions?: readonly string[];
  expiresInHours?: number;
  actorUserId: number;
  actorRole: PlatformRole;
  now?: Date;
  requestId?: string;
}): Promise<{
  invitation: UserInvitationRecord;
  rawInviteToken: string;
  notification?: RegistrationNotificationRecord;
}> {
  if (input.actorRole !== 'super_admin' && input.invitedRole !== 'org_user') {
    throw new UserDomainError(
      'SELF_ESCALATION_BLOCKED',
      'Team Admins can only invite User accounts.',
    );
  }

  const effectiveNow = input.now ?? new Date();
  const normalizedEmail = input.email.trim().toLowerCase();

  const seatPolicy = await getOrganizationSeatPolicy(
    input.organizationId,
    effectiveNow,
  );
  assertSeatPolicyAllowsAddition(seatPolicy);

  const subCheck = await getActiveSubscriptionForEnforcement(
    input.organizationId,
    effectiveNow,
  );
  const subFeatures = subCheck.active
    ? (subCheck.subscription?.features ?? null)
    : null;

  const initialPermissions = input.initialPermissions
    ? validateRequestedPermissionsForRole(
        input.invitedRole,
        input.initialPermissions,
        subFeatures,
      )
    : getDefaultPermissionsForMemberRole(input.invitedRole).filter((code) =>
        isPermissionAllowedBySubscription(code, subFeatures),
      );

  const rawInviteToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawInviteToken);
  const ttlHours = Math.min(168, Math.max(1, input.expiresInHours ?? 72));
  const expiresAt = new Date(effectiveNow.getTime() + ttlHours * 3600 * 1000);

  const created = await db.transaction(async (tx) => {
    const [existingUser] = await tx
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existingUser) {
      if (
        existingUser.platformRole === 'super_admin' &&
        input.actorRole !== 'super_admin'
      ) {
        throw new UserDomainError(
          'CANNOT_MODIFY_SUPER_ADMIN',
          'Cannot invite a platform Super Admin as an organization member.',
        );
      }

      const [existingMembership] = await tx
        .select()
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, input.organizationId),
            eq(organizationMemberships.userId, existingUser.id),
          ),
        )
        .limit(1);

      if (existingMembership && existingMembership.status === 'active') {
        throw new UserDomainError(
          'MEMBER_ALREADY_EXISTS',
          'This user is already an active member of the organization.',
        );
      }
    }

    const [existingPendingInvite] = await tx
      .select()
      .from(userInvitations)
      .where(
        and(
          eq(userInvitations.organizationId, input.organizationId),
          eq(userInvitations.email, normalizedEmail),
          eq(userInvitations.status, 'PENDING'),
          gt(userInvitations.expiresAt, effectiveNow),
        ),
      )
      .limit(1);

    if (existingPendingInvite) {
      throw new UserDomainError(
        'INVITE_ALREADY_PENDING',
        'A pending invitation already exists for this email address.',
      );
    }

    const [org] = await tx
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    const uidAlloc = await allocateNextMemberUidTx(tx, input.organizationId);
    const assignedUid = existingUser?.assignedUid ?? uidAlloc.assignedUid;

    const [inserted] = await tx
      .insert(userInvitations)
      .values({
        organizationId: input.organizationId,
        email: normalizedEmail,
        displayName: input.displayName?.trim() || null,
        invitedRole: input.invitedRole,
        initialPermissions: [...initialPermissions],
        tokenHash,
        assignedUid,
        status: 'PENDING',
        invitedByUserId: input.actorUserId,
        expiresAt,
        lastSentAt: effectiveNow,
        resendCount: 0,
      })
      .returning();

    return { inserted, orgName: org?.name ?? 'M2 Report Organization' };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'invite.created',
    result: 'success',
    targetType: 'user_invitation',
    targetId: String(created.inserted.id),
    details: {
      email: created.inserted.email,
      assignedUid: created.inserted.assignedUid ?? null,
      invitedRole: input.invitedRole,
      expiresAt: expiresAt.toISOString(),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const activationUrl = buildActivationUrl(rawInviteToken);
  const roleLabel = input.invitedRole === 'org_admin' ? 'Team Admin' : 'User';
  const notification =
    input.invitedRole === 'org_admin'
      ? undefined
      : await dispatchRegistrationEmailNotification({
          organizationId: input.organizationId,
          invitationId: created.inserted.id,
          eventType: 'user.created',
          recipientEmail: created.inserted.email,
          subject: `${created.orgName} — M2 Report Activation Invitation (${created.inserted.assignedUid ?? 'Member'})`,
          bodyText: buildM2ActivationEmailBody({
            recipientName: created.inserted.displayName,
            organizationName: created.orgName,
            roleLabel,
            assignedUid: created.inserted.assignedUid ?? null,
            activationUrl,
            expiresAt,
          }),
          assignedUid: created.inserted.assignedUid ?? null,
          metadata: {
            invitationId: String(created.inserted.id),
            invitedRole: input.invitedRole,
            activationRequired: true,
            expiresAt: expiresAt.toISOString(),
          },
        }).catch(() => undefined);

  return {
    invitation: {
      id: String(created.inserted.id),
      organizationId: String(created.inserted.organizationId),
      assignedUid: created.inserted.assignedUid ?? null,
      email: created.inserted.email,
      displayName: created.inserted.displayName,
      invitedRole: normalizeMemberRole(created.inserted.invitedRole),
      initialPermissions,
      status: 'PENDING',
      invitedByUserId: created.inserted.invitedByUserId
        ? String(created.inserted.invitedByUserId)
        : null,
      expiresAt: created.inserted.expiresAt.toISOString(),
      acceptedAt: null,
      revokedAt: null,
      lastSentAt: created.inserted.lastSentAt
        ? created.inserted.lastSentAt.toISOString()
        : null,
      resendCount: created.inserted.resendCount,
      createdAt: created.inserted.createdAt.toISOString(),
    },
    rawInviteToken,
    notification,
  };
}

export async function resendUserInvitation(input: {
  organizationId: number;
  invitationId: number;
  expiresInHours?: number;
  actorUserId: number;
  actorRole: PlatformRole;
  now?: Date;
  requestId?: string;
}): Promise<{
  invitation: UserInvitationRecord;
  rawInviteToken: string;
  notification?: RegistrationNotificationRecord;
}> {
  const effectiveNow = input.now ?? new Date();
  const [existing] = await db
    .select()
    .from(userInvitations)
    .where(
      and(
        eq(userInvitations.id, input.invitationId),
        eq(userInvitations.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new UserDomainError(
      'INVITE_NOT_FOUND',
      'Invitation was not found for this organization.',
    );
  }

  if (existing.status === 'ACCEPTED') {
    throw new UserDomainError(
      'INVITE_ALREADY_USED',
      'Cannot resend an invitation that has already been accepted.',
    );
  }

  if (existing.status === 'REVOKED') {
    throw new UserDomainError(
      'INVITE_EXPIRED_OR_REVOKED',
      'Cannot resend a revoked invitation. Issue a new invitation instead.',
    );
  }

  if (
    input.actorRole !== 'super_admin' &&
    normalizeMemberRole(existing.invitedRole) !== 'org_user'
  ) {
    throw new UserDomainError(
      'SELF_ESCALATION_BLOCKED',
      'Team Admins can only manage invitations for User accounts.',
    );
  }

  const rawInviteToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawInviteToken);
  const ttlHours = Math.min(168, Math.max(1, input.expiresInHours ?? 72));
  const newExpiresAt = new Date(effectiveNow.getTime() + ttlHours * 3600 * 1000);

  const [updated] = await db
    .update(userInvitations)
    .set({
      tokenHash,
      status: 'PENDING',
      expiresAt: newExpiresAt,
      lastSentAt: effectiveNow,
      resendCount: existing.resendCount + 1,
      updatedAt: effectiveNow,
    })
    .where(eq(userInvitations.id, existing.id))
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'invite.resent',
    result: 'success',
    targetType: 'user_invitation',
    targetId: String(updated.id),
    details: {
      email: updated.email,
      assignedUid: updated.assignedUid ?? null,
      resendCount: updated.resendCount,
      newExpiresAt: newExpiresAt.toISOString(),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const [orgRow] = await db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  const activationUrl = buildActivationUrl(rawInviteToken);
  const roleLabel = updated.invitedRole === 'org_admin' ? 'Team Admin' : 'User';
  const notification =
    updated.invitedRole === 'org_admin'
      ? undefined
      : await dispatchRegistrationEmailNotification({
          organizationId: input.organizationId,
          invitationId: updated.id,
          eventType: 'user.created',
          recipientEmail: updated.email,
          subject: `${orgRow?.name ?? 'M2 Report'} — Activation Invitation Resent (${updated.assignedUid ?? 'Member'})`,
          bodyText: buildM2ActivationEmailBody({
            recipientName: updated.displayName,
            organizationName: orgRow?.name ?? 'M2 Report Organization',
            roleLabel,
            assignedUid: updated.assignedUid ?? null,
            activationUrl,
            expiresAt: newExpiresAt,
          }),
          assignedUid: updated.assignedUid ?? null,
          metadata: {
            invitationId: String(updated.id),
            resendCount: updated.resendCount,
            activationRequired: true,
            expiresAt: newExpiresAt.toISOString(),
          },
        }).catch(() => undefined);

  return {
    invitation: {
      id: String(updated.id),
      organizationId: String(updated.organizationId),
      assignedUid: updated.assignedUid ?? null,
      email: updated.email,
      displayName: updated.displayName,
      invitedRole: normalizeMemberRole(updated.invitedRole),
      initialPermissions: (updated.initialPermissions ??
        []) as GranularPermissionCode[],
      status: 'PENDING',
      invitedByUserId: updated.invitedByUserId
        ? String(updated.invitedByUserId)
        : null,
      expiresAt: updated.expiresAt.toISOString(),
      acceptedAt: null,
      revokedAt: null,
      lastSentAt: updated.lastSentAt ? updated.lastSentAt.toISOString() : null,
      resendCount: updated.resendCount,
      createdAt: updated.createdAt.toISOString(),
    },
    rawInviteToken,
    notification,
  };
}

export async function listOrganizationInvitations(input: {
  organizationId: number;
  statusFilter?: InvitationStatus;
  now?: Date;
}): Promise<UserInvitationRecord[]> {
  await expireDueInvitations(input.now ?? new Date()).catch(() => undefined);

  const conditions: SQL[] = [
    eq(userInvitations.organizationId, input.organizationId),
  ];
  if (input.statusFilter) {
    conditions.push(eq(userInvitations.status, input.statusFilter));
  }

  const rows = await db
    .select({
      invite: userInvitations,
      inviterEmail: users.email,
    })
    .from(userInvitations)
    .leftJoin(users, eq(userInvitations.invitedByUserId, users.id))
    .where(and(...conditions))
    .orderBy(desc(userInvitations.createdAt))
    .limit(100);

  return rows.map(({ invite, inviterEmail }) => ({
    id: String(invite.id),
    organizationId: String(invite.organizationId),
    assignedUid: invite.assignedUid ?? null,
    email: invite.email,
    displayName: invite.displayName,
    invitedRole: normalizeMemberRole(invite.invitedRole),
    initialPermissions: (invite.initialPermissions ??
      []) as GranularPermissionCode[],
    status: normalizeInvitationStatus(invite.status),
    invitedByUserId: invite.invitedByUserId
      ? String(invite.invitedByUserId)
      : null,
    invitedByEmail: inviterEmail ?? null,
    expiresAt: invite.expiresAt.toISOString(),
    acceptedAt: invite.acceptedAt ? invite.acceptedAt.toISOString() : null,
    revokedAt: invite.revokedAt ? invite.revokedAt.toISOString() : null,
    lastSentAt: invite.lastSentAt ? invite.lastSentAt.toISOString() : null,
    resendCount: invite.resendCount,
    createdAt: invite.createdAt.toISOString(),
  }));
}

export async function revokeUserInvitation(input: {
  organizationId: number;
  invitationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<UserInvitationRecord> {
  const now = new Date();
  const [existing] = await db
    .select()
    .from(userInvitations)
    .where(
      and(
        eq(userInvitations.id, input.invitationId),
        eq(userInvitations.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new UserDomainError(
      'INVITE_NOT_FOUND',
      'Invitation was not found for this organization.',
    );
  }

  if (existing.status !== 'PENDING') {
    throw new UserDomainError(
      'INVITE_ALREADY_USED',
      `Only PENDING invitations can be revoked (current status: ${existing.status}).`,
    );
  }

  const [updated] = await db
    .update(userInvitations)
    .set({
      status: 'REVOKED',
      revokedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(userInvitations.id, input.invitationId),
        eq(userInvitations.status, 'PENDING'),
      ),
    )
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'invite.revoked',
    result: 'success',
    targetType: 'user_invitation',
    targetId: String(updated.id),
    details: { email: updated.email },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    id: String(updated.id),
    organizationId: String(updated.organizationId),
    email: updated.email,
    displayName: updated.displayName,
    invitedRole: normalizeMemberRole(updated.invitedRole),
    initialPermissions: (updated.initialPermissions ??
      []) as GranularPermissionCode[],
    status: 'REVOKED',
    invitedByUserId: updated.invitedByUserId
      ? String(updated.invitedByUserId)
      : null,
    expiresAt: updated.expiresAt.toISOString(),
    acceptedAt: null,
    revokedAt: updated.revokedAt ? updated.revokedAt.toISOString() : null,
    createdAt: updated.createdAt.toISOString(),
  };
}

export async function validateInvitationTokenPreview(input: {
  rawToken: string;
  now?: Date;
}): Promise<{
  email: string;
  displayName: string | null;
  assignedUid: string | null;
  organizationId: string;
  organizationName: string;
  invitedRole: OrganizationMemberRole;
  expiresAt: string;
  requiresNewPassword: boolean;
}> {
  const effectiveNow = input.now ?? new Date();
  const tokenHash = hashToken(input.rawToken.trim());

  const rows = await db
    .select({
      invite: userInvitations,
      org: organizations,
    })
    .from(userInvitations)
    .innerJoin(
      organizations,
      eq(userInvitations.organizationId, organizations.id),
    )
    .where(eq(userInvitations.tokenHash, tokenHash))
    .limit(1);

  if (rows.length === 0) {
    throw new UserDomainError(
      'INVITE_NOT_FOUND',
      'Invitation token was not found.',
    );
  }

  const { invite, org } = rows[0];
  if (invite.status === 'ACCEPTED') {
    throw new UserDomainError(
      'INVITE_ALREADY_USED',
      'This invitation has already been accepted.',
    );
  }
  if (invite.status === 'REVOKED') {
    throw new UserDomainError(
      'INVITE_EXPIRED_OR_REVOKED',
      'This invitation has been revoked by an administrator.',
    );
  }
  if (invite.status === 'EXPIRED' || invite.expiresAt <= effectiveNow) {
    await db
      .update(userInvitations)
      .set({ status: 'EXPIRED', updatedAt: effectiveNow })
      .where(eq(userInvitations.id, invite.id))
      .catch(() => undefined);

    throw new UserDomainError(
      'INVITE_EXPIRED_OR_REVOKED',
      'This invitation has expired.',
    );
  }

  const [existingCred] = await db
    .select({ id: userCredentials.id })
    .from(users)
    .innerJoin(userCredentials, eq(userCredentials.userId, users.id))
    .where(eq(users.email, invite.email))
    .limit(1);

  return {
    email: invite.email,
    displayName: invite.displayName,
    assignedUid: invite.assignedUid ?? null,
    organizationId: String(org.id),
    organizationName: org.name,
    invitedRole: normalizeMemberRole(invite.invitedRole),
    expiresAt: invite.expiresAt.toISOString(),
    requiresNewPassword: !existingCred,
  };
}

export async function acceptUserInvitation(input: {
  rawToken: string;
  displayName?: string | null;
  password: string;
  now?: Date;
  requestId?: string;
}): Promise<{
  organizationId: string;
  organizationName: string;
  member: OrganizationMemberRecord;
}> {
  const effectiveNow = input.now ?? new Date();
  const tokenHash = hashToken(input.rawToken.trim());

  const [lookup] = await db
    .select({
      invite: userInvitations,
      org: organizations,
    })
    .from(userInvitations)
    .innerJoin(
      organizations,
      eq(userInvitations.organizationId, organizations.id),
    )
    .where(eq(userInvitations.tokenHash, tokenHash))
    .limit(1);

  if (!lookup) {
    throw new UserDomainError(
      'INVITE_NOT_FOUND',
      'Invitation token is invalid.',
    );
  }

  const { invite, org } = lookup;

  if (invite.status === 'ACCEPTED') {
    throw new UserDomainError(
      'INVITE_ALREADY_USED',
      'This invitation token has already been used.',
    );
  }
  if (invite.status === 'REVOKED') {
    await recordRegistrationLifecycleNotification({
      organizationId: org.id,
      invitationId: invite.id,
      eventType: 'activation.failed_or_expired',
      recipientEmail: invite.email,
      subject: 'Revoked Activation Attempt',
      assignedUid: invite.assignedUid ?? null,
      status: 'FAILED',
      errorMessage: 'Attempted activation with a revoked invitation token.',
    }).catch(() => undefined);
    throw new UserDomainError(
      'INVITE_EXPIRED_OR_REVOKED',
      'This invitation has been revoked.',
    );
  }
  if (invite.status === 'EXPIRED' || invite.expiresAt <= effectiveNow) {
    await db
      .update(userInvitations)
      .set({ status: 'EXPIRED', updatedAt: effectiveNow })
      .where(eq(userInvitations.id, invite.id))
      .catch(() => undefined);
    await recordRegistrationLifecycleNotification({
      organizationId: org.id,
      invitationId: invite.id,
      eventType: 'activation.failed_or_expired',
      recipientEmail: invite.email,
      subject: 'Expired Activation Attempt',
      assignedUid: invite.assignedUid ?? null,
      status: 'EXPIRED',
      errorMessage: 'Attempted activation with an expired invitation token.',
    }).catch(() => undefined);
    throw new UserDomainError(
      'INVITE_EXPIRED_OR_REVOKED',
      'This invitation token has expired.',
    );
  }

  const invitedRole = normalizeMemberRole(invite.invitedRole);

  // Re-verify active subscription and seat capacity before admitting new active member.
  // Initial/Team Admins (org_admin) may activate their own account prior to paid subscription
  // initialization (so they can sign in and complete billing/subscription setup), unless the
  // organization itself is suspended or inactive.
  const subCheck = await getActiveSubscriptionForEnforcement(
    org.id,
    effectiveNow,
  );
  if (invitedRole !== 'org_admin') {
    if (!subCheck.active || !subCheck.subscription) {
      throw new UserDomainError(
        'SUBSCRIPTION_INACTIVE',
        'Organization subscription is not active. Contact your administrator.',
      );
    }

    const [activeMembersRow] = await db
      .select({ total: count() })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, org.id),
          eq(organizationMemberships.status, 'active'),
          eq(organizationMemberships.role, 'org_user'),
        ),
      );
    const activeCount = Number(activeMembersRow?.total ?? 0);
    if (activeCount >= subCheck.subscription.maxUsers) {
      throw new UserDomainError(
        'SUBSCRIPTION_LIMIT_REACHED',
        `Organization user limit (${subCheck.subscription.maxUsers}) has been reached.`,
      );
    }
  } else if (org.status === 'SUSPENDED' || org.status === 'INACTIVE') {
    throw new UserDomainError(
      'ORG_SUSPENDED',
      'Organization is currently suspended or inactive. Contact a Super Admin.',
    );
  }

  const subFeatures = subCheck.active ? subCheck.subscription?.features ?? null : null;
  let permissionsToApply: GranularPermissionCode[];
  if (subFeatures) {
    const subAllowedSet = new Set(
      getAllowedPermissionsForMemberRole(invitedRole).filter((code) =>
        isPermissionAllowedBySubscription(code, subFeatures),
      ),
    );
    const rawInvitePerms =
      invite.initialPermissions ?? [...getDefaultPermissionsForMemberRole(invitedRole)];
    permissionsToApply = validateRequestedPermissionsForRole(
      invitedRole,
      rawInvitePerms.filter((p) => subAllowedSet.has(p as GranularPermissionCode)),
      subFeatures,
    );
  } else {
    const rawInvitePerms =
      invite.initialPermissions ?? [...getDefaultPermissionsForMemberRole(invitedRole)];
    permissionsToApply = validateRequestedPermissionsForRole(
      invitedRole,
      rawInvitePerms,
      null,
    );
  }

  const [existingUserWithCred] = await db
    .select({
      user: users,
      credential: userCredentials,
    })
    .from(users)
    .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
    .where(eq(users.email, invite.email))
    .limit(1);

  let passwordHashToCreate: string | null = null;
  if (existingUserWithCred?.credential) {
    const validExistingPassword = await verifyPassword(
      input.password,
      existingUserWithCred.credential.passwordHash,
    );
    if (!validExistingPassword) {
      throw new UserDomainError(
        'INVALID_PASSWORD',
        'Please enter your existing account password to accept this invitation.',
      );
    }
  } else {
    const strength = validatePasswordStrength(input.password);
    if (!strength.valid) {
      throw new UserDomainError('INVALID_PASSWORD', strength.errors.join(' '));
    }
    passwordHashToCreate = await hashPassword(input.password);
  }

  const result = await db.transaction(async (tx) => {
    // Atomic single-use claim of invitation
    const claimedRows = await tx
      .update(userInvitations)
      .set({
        status: 'ACCEPTED',
        acceptedAt: effectiveNow,
        updatedAt: effectiveNow,
      })
      .where(
        and(
          eq(userInvitations.id, invite.id),
          eq(userInvitations.status, 'PENDING'),
        ),
      )
      .returning();

    if (claimedRows.length === 0) {
      throw new UserDomainError(
        'INVITE_ALREADY_USED',
        'This invitation token has already been used.',
      );
    }

    let userRow = existingUserWithCred?.user;
    if (!userRow) {
      let resolvedAssignedUid = invite.assignedUid ?? null;
      if (!resolvedAssignedUid) {
        const uidAlloc = await allocateNextMemberUidTx(tx, org.id);
        resolvedAssignedUid = uidAlloc.assignedUid;
      }
      const [insertedUser] = await tx
        .insert(users)
        .values({
          uid: `local_${crypto.randomUUID()}`,
          loginId: resolvedAssignedUid.toLowerCase(),
          assignedUid: resolvedAssignedUid,
          email: invite.email,
          displayName: input.displayName?.trim() || invite.displayName || null,
          platformRole: invitedRole,
          accountStatus: 'active',
        })
        .returning();
      userRow = insertedUser;
    } else {
      let resolvedAssignedUid = userRow.assignedUid ?? invite.assignedUid ?? null;
      if (!resolvedAssignedUid && userRow.platformRole !== 'super_admin') {
        const uidAlloc = await allocateNextMemberUidTx(tx, org.id);
        resolvedAssignedUid = uidAlloc.assignedUid;
      }
      const nextPlatformRole =
        userRow.platformRole === 'org_user' && invitedRole === 'org_admin'
          ? 'org_admin'
          : userRow.platformRole;
      const shouldActivate =
        userRow.accountStatus === 'pending_activation' ||
        userRow.accountStatus === 'invited';

      if (
        shouldActivate ||
        nextPlatformRole !== userRow.platformRole ||
        resolvedAssignedUid !== userRow.assignedUid ||
        (input.displayName && input.displayName.trim() !== userRow.displayName)
      ) {
        const [updatedExisting] = await tx
          .update(users)
          .set({
            platformRole: nextPlatformRole,
            accountStatus: shouldActivate ? 'active' : userRow.accountStatus,
            assignedUid: resolvedAssignedUid,
            loginId:
              userRow.loginId ??
              (resolvedAssignedUid ? resolvedAssignedUid.toLowerCase() : null),
            displayName: input.displayName?.trim() || userRow.displayName,
            updatedAt: effectiveNow,
          })
          .where(eq(users.id, userRow.id))
          .returning();
        userRow = updatedExisting;
      }
    }

    if (passwordHashToCreate) {
      await tx
        .insert(userCredentials)
        .values({
          userId: userRow.id,
          passwordHash: passwordHashToCreate,
          algorithm: 'scrypt',
          failedAttempts: 0,
        })
        .onConflictDoUpdate({
          target: userCredentials.userId,
          set: {
            passwordHash: passwordHashToCreate,
            failedAttempts: 0,
            lockedUntil: null,
            updatedAt: effectiveNow,
          },
        });
    }

    await tx
      .update(userInvitations)
      .set({ acceptedByUserId: userRow.id })
      .where(eq(userInvitations.id, invite.id));

    const [membership] = await tx
      .insert(organizationMemberships)
      .values({
        organizationId: org.id,
        userId: userRow.id,
        role: invitedRole,
        status: 'active',
        invitedByUserId: invite.invitedByUserId,
        updatedAt: effectiveNow,
      })
      .onConflictDoUpdate({
        target: [
          organizationMemberships.organizationId,
          organizationMemberships.userId,
        ],
        set: {
          role: invitedRole,
          status: 'active',
          invitedByUserId: invite.invitedByUserId,
          updatedAt: effectiveNow,
        },
      })
      .returning();

    const requestedSet = new Set<GranularPermissionCode>(permissionsToApply);
    for (const permCode of ALL_GRANULAR_PERMISSIONS) {
      await tx
        .insert(organizationMemberPermissions)
        .values({
          organizationId: org.id,
          userId: userRow.id,
          permissionCode: permCode,
          granted: requestedSet.has(permCode),
          updatedByUserId: invite.invitedByUserId,
        })
        .onConflictDoUpdate({
          target: [
            organizationMemberPermissions.organizationId,
            organizationMemberPermissions.userId,
            organizationMemberPermissions.permissionCode,
          ],
          set: {
            granted: requestedSet.has(permCode),
            updatedByUserId: invite.invitedByUserId,
            updatedAt: effectiveNow,
          },
        });
    }

    return { userRow, membership };
  });

  await recordOrganizationAuditEvent({
    organizationId: org.id,
    actorUserId: result.userRow.id,
    actorRole: invitedRole,
    action: 'invite.accepted',
    result: 'success',
    targetType: 'user_invitation',
    targetId: String(invite.id),
    details: {
      email: result.userRow.email,
      assignedUid: result.userRow.assignedUid ?? null,
      invitedRole,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  await recordRegistrationLifecycleNotification({
    organizationId: org.id,
    userId: result.userRow.id,
    invitationId: invite.id,
    eventType: 'account.activated',
    recipientEmail: result.userRow.email,
    subject: `Account Activated (${result.userRow.assignedUid ?? result.userRow.email})`,
    assignedUid: result.userRow.assignedUid ?? null,
    status: 'COMPLETED',
    metadata: { invitedRole },
  }).catch(() => undefined);

  return {
    organizationId: String(org.id),
    organizationName: org.name,
    member: {
      membershipId: String(result.membership.id),
      organizationId: String(org.id),
      userId: String(result.userRow.id),
      loginId: result.userRow.loginId ?? null,
      assignedUid: result.userRow.assignedUid ?? null,
      email: result.userRow.email,
      displayName: result.userRow.displayName,
      memberRole: invitedRole,
      membershipStatus: 'active',
      accountStatus: normalizeAccountStatus(result.userRow.accountStatus),
      isPrimaryAdmin: org.primaryAdminUserId === result.userRow.id,
      lastLoginAt: result.userRow.lastLoginAt
        ? result.userRow.lastLoginAt.toISOString()
        : null,
      lastActivityAt: result.membership.lastActivityAt
        ? result.membership.lastActivityAt.toISOString()
        : null,
      grantedPermissions: permissionsToApply,
      joinedAt: result.membership.createdAt.toISOString(),
    },
  };
}

async function revokeSessionsForMemberScope(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: {
    userId: number;
    organizationId: number;
    reason: string;
    now: Date;
  },
): Promise<number> {
  const remainingActive = await tx
    .select({ id: organizationMemberships.id })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.userId, input.userId),
        eq(organizationMemberships.status, 'active'),
        ne(organizationMemberships.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  const condition =
    remainingActive.length === 0
      ? and(
          eq(authSessions.userId, input.userId),
          isNull(authSessions.revokedAt),
        )
      : and(
          eq(authSessions.userId, input.userId),
          isNull(authSessions.revokedAt),
          or(
            eq(authSessions.activeOrganizationId, input.organizationId),
            isNull(authSessions.activeOrganizationId),
          ),
        );

  const revoked = await tx
    .update(authSessions)
    .set({
      revokedAt: input.now,
      revokedReason: input.reason,
    })
    .where(condition)
    .returning({ sessionId: authSessions.sessionId });

  return revoked.length;
}

export async function updateOrgMemberDetailsAndStatus(input: {
  organizationId: number;
  targetUserId: number;
  loginId?: string | null;
  email?: string;
  assignedUid?: string | null;
  displayName?: string | null;
  memberRole?: OrganizationMemberRole;
  membershipStatus?: 'active' | 'suspended' | 'deactivated';
  reason?: string;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<OrganizationMemberRecord> {
  const now = new Date();
  const normalizedLoginId =
    input.loginId !== undefined ? normalizeLoginId(input.loginId) : undefined;
  const normalizedEmail =
    input.email !== undefined ? input.email.trim().toLowerCase() : undefined;
  const normalizedAssignedUid =
    input.assignedUid !== undefined
      ? input.assignedUid
        ? input.assignedUid.trim().toUpperCase()
        : null
      : undefined;

  const updatedResult = await db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    if (!org) {
      throw new UserDomainError('ORG_NOT_FOUND', 'Organization was not found.');
    }

    const [row] = await tx
      .select({
        membership: organizationMemberships,
        user: users,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          eq(organizationMemberships.userId, input.targetUserId),
        ),
      )
      .limit(1);

    if (!row) {
      throw new UserDomainError(
        'MEMBER_NOT_FOUND',
        'User is not a member of this organization.',
      );
    }

    if (
      row.user.platformRole === 'super_admin' &&
      input.actorRole !== 'super_admin'
    ) {
      throw new UserDomainError(
        'CANNOT_MODIFY_SUPER_ADMIN',
        'Team Admins cannot modify Super Admin accounts.',
      );
    }

    // Strictly enforce account hierarchy: Team Admins can only manage org_user accounts, never other Team Admins
    if (input.actorRole !== 'super_admin') {
      if (row.membership.role === 'org_admin') {
        throw new UserDomainError(
          'CANNOT_MODIFY_SUPER_ADMIN',
          'Team Admins can only manage User accounts within their organization.',
        );
      }
      if (input.memberRole && input.memberRole !== 'org_user') {
        throw new UserDomainError(
          'SELF_ESCALATION_BLOCKED',
          'Team Admins cannot promote accounts to Team Admin.',
        );
      }
    }

    if (
      input.actorRole !== 'super_admin' &&
      input.actorUserId === input.targetUserId &&
      input.memberRole &&
      input.memberRole !== normalizeMemberRole(row.membership.role)
    ) {
      throw new UserDomainError(
        'SELF_ESCALATION_BLOCKED',
        'You cannot modify your own role assignment.',
      );
    }

    if (
      row.user.platformRole === 'super_admin' ||
      isLockedSuperAdminEmail(row.user.email)
    ) {
      throw new UserDomainError(
        'CANNOT_MODIFY_SUPER_ADMIN',
        `The permanent Super Admin account (${LOCKED_SUPER_ADMIN_EMAIL}) cannot be modified or deactivated.`,
      );
    }

    if (
      org.primaryAdminUserId === input.targetUserId &&
      (input.membershipStatus === 'suspended' ||
        input.membershipStatus === 'deactivated' ||
        input.memberRole === 'org_user')
    ) {
      throw new UserDomainError(
        'CANNOT_SUSPEND_PRIMARY_ADMIN',
        'Cannot suspend, deactivate, or demote the primary Team Admin.',
      );
    }

    if (
      input.membershipStatus === 'active' &&
      row.membership.status !== 'active'
    ) {
      const seatPolicy = await getOrganizationSeatPolicy(
        input.organizationId,
        now,
      );
      assertSeatPolicyAllowsAddition(seatPolicy);
    }

    if (normalizedEmail && isLockedSuperAdminEmail(normalizedEmail)) {
      throw new UserDomainError(
        'CANNOT_MODIFY_SUPER_ADMIN',
        `The reserved Super Admin email (${LOCKED_SUPER_ADMIN_EMAIL}) cannot be assigned.`,
      );
    }

    if (normalizedEmail && normalizedEmail !== row.user.email.toLowerCase()) {
      const [dupEmail] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);
      if (dupEmail && dupEmail.id !== row.user.id) {
        throw new UserDomainError(
          'EMAIL_ALREADY_EXISTS',
          'This email address is already assigned to another account.',
        );
      }
    }

    if (normalizedLoginId) {
      const [dup] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.loginId, normalizedLoginId))
        .limit(1);
      if (dup && dup.id !== row.user.id) {
        throw new UserDomainError(
          'LOGIN_ID_ALREADY_EXISTS',
          'This Login ID is already assigned to another account.',
        );
      }
    }

    if (normalizedAssignedUid) {
      const [dupUid] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.assignedUid, normalizedAssignedUid))
        .limit(1);
      if (dupUid && dupUid.id !== row.user.id) {
        throw new UserDomainError(
          'LOGIN_ID_ALREADY_EXISTS',
          'This Assigned UID is already assigned to another account.',
        );
      }
    }

    const nextRole = input.memberRole ?? normalizeMemberRole(row.membership.role);
    const nextStatus =
      input.membershipStatus ?? normalizeMembershipStatus(row.membership.status);
    const previousStatus = row.membership.status;
    const previousRole = row.membership.role;

    const [updatedMembership] = await tx
      .update(organizationMemberships)
      .set({
        role: nextRole,
        status: nextStatus,
        updatedAt: now,
      })
      .where(eq(organizationMemberships.id, row.membership.id))
      .returning();

    let nextUser = row.user;
    if (
      input.displayName !== undefined ||
      normalizedLoginId !== undefined ||
      normalizedEmail !== undefined ||
      normalizedAssignedUid !== undefined
    ) {
      const [u] = await tx
        .update(users)
        .set({
          ...(input.displayName !== undefined
            ? { displayName: input.displayName ? input.displayName.trim() : null }
            : {}),
          ...(normalizedLoginId !== undefined
            ? { loginId: normalizedLoginId }
            : {}),
          ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
          ...(normalizedAssignedUid !== undefined
            ? { assignedUid: normalizedAssignedUid }
            : {}),
          updatedAt: now,
        })
        .where(eq(users.id, row.user.id))
        .returning();
      nextUser = u;
    }

    // Keep user's platformRole synchronized within non-super_admin bounds
    if (
      input.actorRole === 'super_admin' &&
      input.memberRole &&
      nextUser.platformRole !== 'super_admin' &&
      input.memberRole !== nextUser.platformRole
    ) {
      if (input.memberRole === 'org_admin') {
        const [u] = await tx
          .update(users)
          .set({ platformRole: 'org_admin', updatedAt: now })
          .where(eq(users.id, row.user.id))
          .returning();
        nextUser = u;
      } else {
        const [otherAdminMembership] = await tx
          .select({ id: organizationMemberships.id })
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.userId, row.user.id),
              eq(organizationMemberships.role, 'org_admin'),
              eq(organizationMemberships.status, 'active'),
              ne(organizationMemberships.organizationId, input.organizationId),
            ),
          )
          .limit(1);
        if (!otherAdminMembership) {
          const [u] = await tx
            .update(users)
            .set({ platformRole: 'org_user', updatedAt: now })
            .where(eq(users.id, row.user.id))
            .returning();
          nextUser = u;
        }
      }
    }

    let revokedSessions = 0;
    if (
      nextStatus === 'suspended' ||
      nextStatus === 'deactivated' ||
      (previousRole === 'org_admin' && nextRole === 'org_user')
    ) {
      revokedSessions = await revokeSessionsForMemberScope(tx, {
        userId: row.user.id,
        organizationId: input.organizationId,
        reason:
          nextStatus === 'suspended'
            ? 'membership_suspended'
            : nextStatus === 'deactivated'
              ? 'membership_deactivated'
              : 'role_downgraded',
        now,
      });
    }

    const permRows = await tx
      .select()
      .from(organizationMemberPermissions)
      .where(
        and(
          eq(organizationMemberPermissions.organizationId, input.organizationId),
          eq(organizationMemberPermissions.userId, row.user.id),
        ),
      );

    return {
      org,
      membership: updatedMembership,
      user: nextUser,
      previousStatus,
      previousRole,
      revokedSessions,
      grantedPermissions: computeEffectivePermissions(nextRole, permRows),
    };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: input.membershipStatus ? 'user.status_changed' : 'user.updated',
    result: 'success',
    targetType: 'organization_membership',
    targetId: String(updatedResult.user.id),
    details: {
      previousStatus: updatedResult.previousStatus,
      newStatus: updatedResult.membership.status,
      previousRole: updatedResult.previousRole,
      newRole: updatedResult.membership.role,
      revokedSessions: updatedResult.revokedSessions,
      reason: input.reason ?? null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    membershipId: String(updatedResult.membership.id),
    organizationId: String(updatedResult.membership.organizationId),
    userId: String(updatedResult.user.id),
    loginId: updatedResult.user.loginId ?? null,
    email: updatedResult.user.email,
    displayName: updatedResult.user.displayName,
    memberRole: normalizeMemberRole(updatedResult.membership.role),
    membershipStatus: normalizeMembershipStatus(updatedResult.membership.status),
    accountStatus: normalizeAccountStatus(updatedResult.user.accountStatus),
    isPrimaryAdmin:
      updatedResult.org.primaryAdminUserId === updatedResult.user.id,
    lastLoginAt: updatedResult.user.lastLoginAt
      ? updatedResult.user.lastLoginAt.toISOString()
      : null,
    lastActivityAt: updatedResult.membership.lastActivityAt
      ? updatedResult.membership.lastActivityAt.toISOString()
      : null,
    grantedPermissions: updatedResult.grantedPermissions,
    joinedAt: updatedResult.membership.createdAt.toISOString(),
  };
}

export async function getMemberEffectivePermissions(input: {
  organizationId: number;
  userId: number;
}): Promise<{
  userId: string;
  email: string;
  displayName: string | null;
  memberRole: OrganizationMemberRole;
  membershipStatus: OrganizationMemberRecord['membershipStatus'];
  allowedCeiling: readonly GranularPermissionCode[];
  grantedPermissions: readonly GranularPermissionCode[];
}> {
  const [row] = await db
    .select({
      membership: organizationMemberships,
      user: users,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.userId, input.userId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new UserDomainError(
      'MEMBER_NOT_FOUND',
      'User is not a member of this organization.',
    );
  }

  const role = normalizeMemberRole(row.membership.role);
  const overrideRows = await db
    .select()
    .from(organizationMemberPermissions)
    .where(
      and(
        eq(organizationMemberPermissions.organizationId, input.organizationId),
        eq(organizationMemberPermissions.userId, input.userId),
      ),
    );

  return {
    userId: String(row.user.id),
    email: row.user.email,
    displayName: row.user.displayName,
    memberRole: role,
    membershipStatus: normalizeMembershipStatus(row.membership.status),
    allowedCeiling: getAllowedPermissionsForMemberRole(role),
    grantedPermissions: computeEffectivePermissions(role, overrideRows),
  };
}

export async function setMemberPermissions(input: {
  organizationId: number;
  targetUserId: number;
  permissions: readonly string[];
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{
  userId: string;
  memberRole: OrganizationMemberRole;
  grantedPermissions: readonly GranularPermissionCode[];
}> {
  if (
    input.actorRole !== 'super_admin' &&
    input.actorUserId === input.targetUserId
  ) {
    throw new UserDomainError(
      'SELF_ESCALATION_BLOCKED',
      'Users cannot modify or elevate their own permissions.',
    );
  }

  const [row] = await db
    .select({
      membership: organizationMemberships,
      user: users,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.userId, input.targetUserId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new UserDomainError(
      'MEMBER_NOT_FOUND',
      'User is not a member of this organization.',
    );
  }

  if (
    row.user.platformRole === 'super_admin' &&
    input.actorRole !== 'super_admin'
  ) {
    throw new UserDomainError(
      'CANNOT_MODIFY_SUPER_ADMIN',
      'Team Admins cannot modify permissions for Super Admins.',
    );
  }

  const memberRole = normalizeMemberRole(row.membership.role);
  if (input.actorRole !== 'super_admin' && memberRole === 'org_admin') {
    throw new UserDomainError(
      'CANNOT_MODIFY_SUPER_ADMIN',
      'Team Admins can only assign permissions to User accounts.',
    );
  }

  const subCheck = await getActiveSubscriptionForEnforcement(input.organizationId);
  const subFeatures = subCheck.active
    ? (subCheck.subscription?.features ?? null)
    : null;

  const validated = validateRequestedPermissionsForRole(
    memberRole,
    input.permissions,
    subFeatures,
  );
  const requestedSet = new Set<GranularPermissionCode>(validated);
  const now = new Date();

  await db.transaction(async (tx) => {
    for (const code of ALL_GRANULAR_PERMISSIONS) {
      await tx
        .insert(organizationMemberPermissions)
        .values({
          organizationId: input.organizationId,
          userId: input.targetUserId,
          permissionCode: code,
          granted: requestedSet.has(code),
          updatedByUserId: input.actorUserId,
        })
        .onConflictDoUpdate({
          target: [
            organizationMemberPermissions.organizationId,
            organizationMemberPermissions.userId,
            organizationMemberPermissions.permissionCode,
          ],
          set: {
            granted: requestedSet.has(code),
            updatedByUserId: input.actorUserId,
            updatedAt: now,
          },
        });
    }
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'permission.updated',
    result: 'success',
    targetType: 'organization_member_permissions',
    targetId: String(input.targetUserId),
    details: {
      memberRole,
      grantedPermissions: validated,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    userId: String(input.targetUserId),
    memberRole,
    grantedPermissions: validated,
  };
}

export async function evaluateMemberModulePermission(input: {
  organizationId: number;
  userId: number;
  effectiveRole: PlatformRole;
  domain: ModulePermissionDomain;
  action: ModulePermissionAction;
}): Promise<boolean> {
  if (input.effectiveRole === 'super_admin') {
    return true;
  }

  const permissionCode =
    `${input.domain}:${input.action}` as GranularPermissionCode;

  if (!VALID_GRANULAR_SET.has(permissionCode)) {
    return false;
  }

  const memberRole: OrganizationMemberRole =
    input.effectiveRole === 'org_admin' ? 'org_admin' : 'org_user';

  if (memberRole === 'org_user' && !ORG_USER_CEILING_SET.has(permissionCode)) {
    return false;
  }

  const [overrideRow] = await db
    .select({ granted: organizationMemberPermissions.granted })
    .from(organizationMemberPermissions)
    .where(
      and(
        eq(organizationMemberPermissions.organizationId, input.organizationId),
        eq(organizationMemberPermissions.userId, input.userId),
        eq(organizationMemberPermissions.permissionCode, permissionCode),
      ),
    )
    .limit(1);

  if (overrideRow) {
    return Boolean(overrideRow.granted);
  }

  return memberRole === 'org_admin'
    ? true
    : DEFAULT_ORG_USER_SET.has(permissionCode);
}

export async function getMemberEmailInOrganization(input: {
  organizationId: number;
  userId: number;
}): Promise<{ userId: number; email: string; platformRole: PlatformRole } | null> {
  const [row] = await db
    .select({
      user: users,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.userId, input.userId),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    userId: row.user.id,
    email: row.user.email,
    platformRole: normalizePlatformRole(row.user.platformRole),
  };
}

export async function touchMemberActivity(
  organizationId: number,
  userId: number,
): Promise<void> {
  try {
    await db
      .update(organizationMemberships)
      .set({ lastActivityAt: new Date() })
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'active'),
        ),
      );
  } catch {
    // Non-fatal activity timestamp update
  }
}

export async function getPlatformUserStatistics(
  now: Date = new Date(),
): Promise<PlatformUserStatistics> {
  await expireDueInvitations(now).catch(() => undefined);

  const [totalRow] = await db.select({ total: count() }).from(users);
  const [activeRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.accountStatus, 'active'));
  const [suspendedRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.accountStatus, 'suspended'));
  const [disabledRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.accountStatus, 'disabled'));
  const [lockedRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.accountStatus, 'locked'));
  const [pendingInvitesRow] = await db
    .select({ total: count() })
    .from(userInvitations)
    .where(
      and(
        eq(userInvitations.status, 'PENDING'),
        gt(userInvitations.expiresAt, now),
      ),
    );
  const [superRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.platformRole, 'super_admin'));
  const [orgAdminRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.platformRole, 'org_admin'));
  const [orgUserRow] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.platformRole, 'org_user'));

  return {
    totalUsers: Number(totalRow?.total ?? 0),
    activeUsers: Number(activeRow?.total ?? 0),
    suspendedUsers: Number(suspendedRow?.total ?? 0),
    disabledUsers: Number(disabledRow?.total ?? 0),
    lockedUsers: Number(lockedRow?.total ?? 0),
    pendingInvites: Number(pendingInvitesRow?.total ?? 0),
    superAdmins: Number(superRow?.total ?? 0),
    orgAdmins: Number(orgAdminRow?.total ?? 0),
    orgUsers: Number(orgUserRow?.total ?? 0),
  };
}

export async function setPlatformUserAccountStatus(input: {
  targetUserId: number;
  accountStatus: AccountStatus;
  actorUserId: number;
  reason?: string;
  requestId?: string;
}): Promise<UserSummaryRecord> {
  if (
    input.actorUserId === input.targetUserId &&
    input.accountStatus !== 'active'
  ) {
    throw new UserDomainError(
      'CANNOT_DISABLE_SELF',
      'Super Admins cannot suspend or disable their own active account.',
    );
  }

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(users)
      .where(eq(users.id, input.targetUserId))
      .limit(1);

    if (!existing) {
      throw new UserDomainError('USER_NOT_FOUND', 'User account was not found.');
    }

    if (
      isLockedSuperAdminEmail(existing.email) ||
      existing.platformRole === 'super_admin'
    ) {
      throw new UserDomainError(
        'CANNOT_DISABLE_SELF',
        `The permanent Super Admin account (${LOCKED_SUPER_ADMIN_EMAIL}) cannot be suspended, disabled, or modified.`,
      );
    }

    const [saved] = await tx
      .update(users)
      .set({
        accountStatus: input.accountStatus,
        updatedAt: now,
      })
      .where(eq(users.id, input.targetUserId))
      .returning();

    let revokedSessions = 0;
    if (input.accountStatus !== 'active') {
      const revoked = await tx
        .update(authSessions)
        .set({
          revokedAt: now,
          revokedReason: `platform_account_${input.accountStatus}`,
        })
        .where(
          and(
            eq(authSessions.userId, input.targetUserId),
            isNull(authSessions.revokedAt),
          ),
        )
        .returning({ sessionId: authSessions.sessionId });
      revokedSessions = revoked.length;
    }

    await tx.insert(auditEvents).values({
      organizationId: null,
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'user.status_changed',
      resourceType: 'user',
      resourceId: String(saved.id),
      metadata: {
        previousStatus: existing.accountStatus,
        newStatus: saved.accountStatus,
        revokedSessions,
        reason: input.reason ?? null,
      },
      requestId: input.requestId ?? null,
    });

    return saved;
  });

  return {
    id: String(updated.id),
    loginId: updated.loginId ?? null,
    email: updated.email,
    displayName: updated.displayName,
    platformRole: normalizePlatformRole(updated.platformRole),
    accountStatus: normalizeAccountStatus(updated.accountStatus),
    lastLoginAt: updated.lastLoginAt ? updated.lastLoginAt.toISOString() : null,
    createdAt: updated.createdAt.toISOString(),
  };
}

export async function provisionTeamAdminAccount(input: {
  organizationId: number;
  loginId?: string | null;
  email?: string | null;
  displayName?: string | null;
  password?: string | null;
  issueTemporaryPassword?: boolean;
  sendActivationInvite?: boolean;
  makePrimaryAdmin?: boolean;
  actorUserId: number;
  requestId?: string;
}): Promise<{
  user: UserSummaryRecord;
  member: OrganizationMemberRecord;
  temporaryPassword?: string;
  rawInviteToken?: string;
  activationRequired?: boolean;
  invitation?: UserInvitationRecord;
  notification?: RegistrationNotificationRecord;
}> {
  const env = getServerEnv();
  const explicitLoginId = normalizeLoginId(input.loginId);
  if (explicitLoginId !== null && explicitLoginId.length < 3) {
    throw new UserDomainError(
      'INVALID_OPERATION',
      'Login ID must be at least 3 characters long.',
    );
  }

  // Team Admins activate immediately for UID + password login (no email activation or forced password change).
  const useActivationInviteFlow = false;
  const isTempCredential = false;
  let passwordHash: string | null = null;
  let generatedTempPassword: string | undefined;
  const now = new Date();
  let tempPasswordExpiresAt: Date | null = null;

  if (!useActivationInviteFlow) {
    const hasCustomPassword = Boolean(
      input.password && input.password.trim().length > 0,
    );
    const rawPasswordToHash = hasCustomPassword
      ? input.password!
      : generateTemporaryPassword();
    generatedTempPassword = hasCustomPassword ? undefined : rawPasswordToHash;

    if (hasCustomPassword) {
      const strength = validatePasswordStrength(rawPasswordToHash);
      if (!strength.valid) {
        throw new UserDomainError('INVALID_PASSWORD', strength.errors.join(' '));
      }
    }
    passwordHash = await hashPassword(rawPasswordToHash);
    tempPasswordExpiresAt = isTempCredential
      ? new Date(now.getTime() + env.tempCredentialTtlHours * 3600 * 1000)
      : null;
  }

  const created = await db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    if (!org) {
      throw new UserDomainError('ORG_NOT_FOUND', 'Organization was not found.');
    }

    const uidAlloc = await allocateNextMemberUidTx(tx, input.organizationId);
    const effectiveLoginId =
      explicitLoginId ?? uidAlloc.assignedUid.toLowerCase();
    const normalizedEmail = (
      input.email?.trim() || `${effectiveLoginId}@team.m2report.local`
    ).toLowerCase();

    const [dupLogin] = await tx
      .select()
      .from(users)
      .where(eq(users.loginId, effectiveLoginId))
      .limit(1);

    if (dupLogin) {
      throw new UserDomainError(
        'LOGIN_ID_ALREADY_EXISTS',
        'A user with this Login ID already exists.',
      );
    }

    const [dupEmail] = await tx
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (dupEmail) {
      throw new UserDomainError(
        'EMAIL_ALREADY_EXISTS',
        'A user with this email address already exists.',
      );
    }

    const [insertedUser] = await tx
      .insert(users)
      .values({
        uid: `local_${crypto.randomUUID()}`,
        loginId: effectiveLoginId,
        assignedUid: uidAlloc.assignedUid,
        email: normalizedEmail,
        displayName: input.displayName?.trim() || null,
        platformRole: 'org_admin',
        accountStatus: useActivationInviteFlow ? 'pending_activation' : 'active',
      })
      .returning();

    if (!useActivationInviteFlow && passwordHash) {
      await tx.insert(userCredentials).values({
        userId: insertedUser.id,
        passwordHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
        mustChangePassword: isTempCredential,
        tempPasswordExpiresAt,
      });
    }

    const [membership] = await tx
      .insert(organizationMemberships)
      .values({
        organizationId: input.organizationId,
        userId: insertedUser.id,
        role: 'org_admin',
        status: useActivationInviteFlow ? 'invited' : 'active',
        invitedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .returning();

    const [roleDef] = await tx
      .select({ id: roleDefinitions.id })
      .from(roleDefinitions)
      .where(eq(roleDefinitions.code, 'org_admin'))
      .limit(1);

    if (roleDef) {
      await tx.insert(userRoleAssignments).values({
        userId: insertedUser.id,
        roleId: roleDef.id,
        organizationId: input.organizationId,
        assignedByUserId: input.actorUserId,
      });
    }

    for (const permCode of ALL_GRANULAR_PERMISSIONS) {
      await tx
        .insert(organizationMemberPermissions)
        .values({
          organizationId: input.organizationId,
          userId: insertedUser.id,
          permissionCode: permCode,
          granted: true,
          updatedByUserId: input.actorUserId,
        })
        .onConflictDoUpdate({
          target: [
            organizationMemberPermissions.organizationId,
            organizationMemberPermissions.userId,
            organizationMemberPermissions.permissionCode,
          ],
          set: {
            granted: true,
            updatedByUserId: input.actorUserId,
            updatedAt: now,
          },
        });
    }

    let finalOrg = org;
    if (input.makePrimaryAdmin !== false || !org.primaryAdminUserId) {
      const [updatedOrg] = await tx
        .update(organizations)
        .set({
          primaryAdminUserId: insertedUser.id,
          updatedAt: now,
        })
        .where(eq(organizations.id, input.organizationId))
        .returning();
      finalOrg = updatedOrg;
    }

    let rawInviteToken: string | undefined;
    let inviteRow: typeof userInvitations.$inferSelect | undefined;
    if (useActivationInviteFlow) {
      rawInviteToken = generateOpaqueToken(32);
      const tokenHash = hashToken(rawInviteToken);
      const inviteExpiresAt = new Date(now.getTime() + 72 * 3600 * 1000);
      const [insertedInvite] = await tx
        .insert(userInvitations)
        .values({
          organizationId: input.organizationId,
          email: normalizedEmail,
          displayName: insertedUser.displayName,
          invitedRole: 'org_admin',
          initialPermissions: [...ALL_GRANULAR_PERMISSIONS],
          tokenHash,
          assignedUid: uidAlloc.assignedUid,
          status: 'PENDING',
          invitedByUserId: input.actorUserId,
          expiresAt: inviteExpiresAt,
          lastSentAt: now,
          resendCount: 0,
        })
        .returning();
      inviteRow = insertedInvite;
    }

    await tx.insert(auditEvents).values({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'user.created',
      resourceType: 'user',
      resourceId: String(insertedUser.id),
      metadata: {
        loginId: effectiveLoginId,
        assignedUid: uidAlloc.assignedUid,
        email: normalizedEmail,
        assignedRole: 'org_admin',
        activationRequired: Boolean(rawInviteToken),
        mustChangePassword: isTempCredential,
      },
      requestId: input.requestId ?? null,
    });

    return {
      org: finalOrg,
      user: insertedUser,
      membership,
      rawInviteToken,
      inviteRow,
    };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: 'super_admin',
    action: 'user.created',
    result: 'success',
    targetType: 'organization_membership',
    targetId: String(created.user.id),
    details: {
      loginId: created.user.loginId,
      assignedUid: created.user.assignedUid ?? null,
      email: created.user.email,
      memberRole: 'org_admin',
      isPrimaryAdmin: created.org.primaryAdminUserId === created.user.id,
      activationRequired: Boolean(created.rawInviteToken),
      mustChangePassword: isTempCredential,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const notification = undefined;

  const invitationRecord: UserInvitationRecord | undefined = created.inviteRow
    ? {
        id: String(created.inviteRow.id),
        organizationId: String(created.inviteRow.organizationId),
        assignedUid: created.inviteRow.assignedUid ?? null,
        email: created.inviteRow.email,
        displayName: created.inviteRow.displayName,
        invitedRole: 'org_admin',
        initialPermissions: ALL_GRANULAR_PERMISSIONS,
        status: 'PENDING',
        invitedByUserId: created.inviteRow.invitedByUserId
          ? String(created.inviteRow.invitedByUserId)
          : null,
        expiresAt: created.inviteRow.expiresAt.toISOString(),
        acceptedAt: null,
        revokedAt: null,
        lastSentAt: created.inviteRow.lastSentAt
          ? created.inviteRow.lastSentAt.toISOString()
          : null,
        resendCount: created.inviteRow.resendCount,
        createdAt: created.inviteRow.createdAt.toISOString(),
      }
    : undefined;

  return {
    user: {
      id: String(created.user.id),
      loginId: created.user.loginId ?? null,
      assignedUid: created.user.assignedUid ?? null,
      email: created.user.email,
      displayName: created.user.displayName,
      platformRole: 'org_admin',
      accountStatus: normalizeAccountStatus(created.user.accountStatus),
      lastLoginAt: null,
      createdAt: created.user.createdAt.toISOString(),
    },
    member: {
      membershipId: String(created.membership.id),
      organizationId: String(created.org.id),
      userId: String(created.user.id),
      loginId: created.user.loginId ?? null,
      assignedUid: created.user.assignedUid ?? null,
      email: created.user.email,
      displayName: created.user.displayName,
      memberRole: 'org_admin',
      membershipStatus: normalizeMembershipStatus(created.membership.status),
      accountStatus: normalizeAccountStatus(created.user.accountStatus),
      isPrimaryAdmin: created.org.primaryAdminUserId === created.user.id,
      mustChangePassword: isTempCredential,
      lastLoginAt: null,
      lastActivityAt: null,
      grantedPermissions: ALL_GRANULAR_PERMISSIONS,
      joinedAt: created.membership.createdAt.toISOString(),
    },
    temporaryPassword: generatedTempPassword,
    rawInviteToken: created.rawInviteToken,
    activationRequired: Boolean(created.rawInviteToken),
    invitation: invitationRecord,
    notification,
  };
}

export async function adminResetUserPasswordDirect(input: {
  targetUserId: number;
  newPassword?: string | null;
  issueTemporaryPassword?: boolean;
  actorUserId: number;
  actorRole: PlatformRole;
  organizationId?: number | null;
  requestId?: string;
}): Promise<{ reset: true; revokedSessions: number; temporaryPassword?: string }> {
  const env = getServerEnv();
  const isTempCredential = Boolean(
    input.issueTemporaryPassword || !input.newPassword || !input.newPassword.trim(),
  );
  const hasCustomPassword = Boolean(
    input.newPassword && input.newPassword.trim().length > 0,
  );
  const rawPasswordToHash = hasCustomPassword
    ? input.newPassword!
    : generateTemporaryPassword();
  const generatedTempPassword = isTempCredential ? rawPasswordToHash : undefined;

  if (hasCustomPassword) {
    const strength = validatePasswordStrength(rawPasswordToHash);
    if (!strength.valid) {
      throw new UserDomainError('INVALID_PASSWORD', strength.errors.join(' '));
    }
  }
  const newPasswordHash = await hashPassword(rawPasswordToHash);
  const now = new Date();
  const tempPasswordExpiresAt = isTempCredential
    ? new Date(now.getTime() + env.tempCredentialTtlHours * 3600 * 1000)
    : null;

  const result = await db.transaction(async (tx) => {
    const [targetUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, input.targetUserId))
      .limit(1);

    if (!targetUser) {
      throw new UserDomainError('USER_NOT_FOUND', 'User account was not found.');
    }

    if (isLockedSuperAdminEmail(targetUser.email)) {
      throw new UserDomainError(
        'CANNOT_MODIFY_SUPER_ADMIN',
        `The protected owner Super Admin account (${LOCKED_SUPER_ADMIN_EMAIL}) cannot be reset through standard user management.`,
      );
    }

    if (input.actorRole !== 'super_admin') {
      if (!input.organizationId) {
        throw new UserDomainError(
          'MEMBER_NOT_FOUND',
          'Organization context is required.',
        );
      }
      if (targetUser.platformRole === 'super_admin') {
        throw new UserDomainError(
          'CANNOT_MODIFY_SUPER_ADMIN',
          'Team Admins cannot reset Super Admin credentials.',
        );
      }

      const [membership] = await tx
        .select()
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, input.organizationId),
            eq(organizationMemberships.userId, input.targetUserId),
          ),
        )
        .limit(1);

      if (!membership) {
        throw new UserDomainError(
          'MEMBER_NOT_FOUND',
          'User is not a member of this organization.',
        );
      }

      if (membership.role === 'org_admin') {
        throw new UserDomainError(
          'CANNOT_MODIFY_SUPER_ADMIN',
          'Team Admins cannot reset credentials for another Team Admin.',
        );
      }
    }

    await tx
      .insert(userCredentials)
      .values({
        userId: targetUser.id,
        passwordHash: newPasswordHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
        lockedUntil: null,
        mustChangePassword: isTempCredential,
        tempPasswordExpiresAt,
        passwordChangedAt: now,
      })
      .onConflictDoUpdate({
        target: userCredentials.userId,
        set: {
          passwordHash: newPasswordHash,
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: isTempCredential,
          tempPasswordExpiresAt,
          passwordChangedAt: now,
          updatedAt: now,
        },
      });

    const revoked = await tx
      .update(authSessions)
      .set({
        revokedAt: now,
        revokedReason: 'admin_credential_reset',
      })
      .where(
        and(
          eq(authSessions.userId, targetUser.id),
          isNull(authSessions.revokedAt),
        ),
      )
      .returning({ sessionId: authSessions.sessionId });

    await tx.insert(auditEvents).values({
      organizationId: input.organizationId ?? null,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'auth.password_reset.completed',
      resourceType: 'user',
      resourceId: String(targetUser.id),
      metadata: {
        mode: isTempCredential ? 'admin_temporary_reset' : 'admin_direct_reset',
        revokedSessions: revoked.length,
      },
      requestId: input.requestId ?? null,
    });

    return {
      userId: targetUser.id,
      email: targetUser.email,
      revokedSessions: revoked.length,
    };
  });

  if (input.organizationId) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'user.password_reset_triggered',
      result: 'success',
      targetType: 'user',
      targetId: String(result.userId),
      details: {
        email: result.email,
        mode: isTempCredential ? 'temporary_reset' : 'direct_reset',
        revokedSessions: result.revokedSessions,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return {
    reset: true,
    revokedSessions: result.revokedSessions,
    temporaryPassword: generatedTempPassword,
  };
}
