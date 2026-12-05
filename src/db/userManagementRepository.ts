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
  lte,
  ne,
  or,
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
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
} from './schema.ts';
import { getActiveSubscriptionForEnforcement } from './subscriptionRepository.ts';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  validatePasswordStrength,
  verifyPassword,
} from '../server/auth/password.ts';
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
  type UserInvitationRecord,
  type UserSummaryRecord,
} from '../shared/types/tenant.ts';

export class UserDomainError extends Error {
  public readonly reason:
    | 'ORG_NOT_FOUND'
    | 'USER_NOT_FOUND'
    | 'MEMBER_NOT_FOUND'
    | 'EMAIL_ALREADY_EXISTS'
    | 'MEMBER_ALREADY_EXISTS'
    | 'INVITE_ALREADY_PENDING'
    | 'INVITE_NOT_FOUND'
    | 'INVITE_ALREADY_USED'
    | 'INVITE_EXPIRED_OR_REVOKED'
    | 'SUBSCRIPTION_INACTIVE'
    | 'SUBSCRIPTION_LIMIT_REACHED'
    | 'CANNOT_MODIFY_SUPER_ADMIN'
    | 'SELF_ESCALATION_BLOCKED'
    | 'PERMISSION_CEILING_EXCEEDED'
    | 'CANNOT_DISABLE_SELF'
    | 'CANNOT_SUSPEND_PRIMARY_ADMIN'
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

function validateRequestedPermissionsForRole(
  role: OrganizationMemberRole,
  requested: readonly string[],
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
          expiredAt: invite.expiresAt.toISOString(),
        },
        requestId,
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

  const [activeMembersRow] = await db
    .select({ total: count() })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, organizationId),
        eq(organizationMemberships.status, 'active'),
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

function assertSeatPolicyAllowsAddition(policy: OrganizationSeatPolicy): void {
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
  const seatPolicy = await getOrganizationSeatPolicy(organizationId, now);

  const [totalRow] = await db
    .select({ total: count() })
    .from(organizationMemberships)
    .where(eq(organizationMemberships.organizationId, organizationId));

  return {
    totalUsers: Number(totalRow?.total ?? 0),
    activeUsers: seatPolicy.activeUsers,
    pendingInvites: seatPolicy.pendingInvites,
    availableSeats: seatPolicy.availableSeats,
    seatPolicy,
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
      or(ilike(users.email, pattern), ilike(users.displayName, pattern))!,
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
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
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

  const items: OrganizationMemberRecord[] = rows.map(({ membership, user }) => {
    const role = normalizeMemberRole(membership.role);
    return {
      membershipId: String(membership.id),
      organizationId: String(membership.organizationId),
      userId: String(user.id),
      email: user.email,
      displayName: user.displayName,
      memberRole: role,
      membershipStatus: normalizeMembershipStatus(membership.status),
      accountStatus: normalizeAccountStatus(user.accountStatus),
      isPrimaryAdmin: org.primaryAdminUserId === user.id,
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
  });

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
  email: string;
  displayName?: string | null;
  password: string;
  memberRole: OrganizationMemberRole;
  initialPermissions?: readonly string[];
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<OrganizationMemberRecord> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const seatPolicy = await getOrganizationSeatPolicy(input.organizationId);
  assertSeatPolicyAllowsAddition(seatPolicy);

  const requestedPermissions = input.initialPermissions
    ? validateRequestedPermissionsForRole(
        input.memberRole,
        input.initialPermissions,
      )
    : [...getDefaultPermissionsForMemberRole(input.memberRole)];

  const strength = validatePasswordStrength(input.password);
  if (!strength.valid) {
    throw new UserDomainError(
      'INVALID_PASSWORD',
      strength.errors.join(' '),
    );
  }
  const passwordHash = await hashPassword(input.password);
  const now = new Date();

  const created = await db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    if (!org) {
      throw new UserDomainError('ORG_NOT_FOUND', 'Organization was not found.');
    }

    const [existingUser] = await tx
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    let targetUser = existingUser;

    if (targetUser) {
      if (targetUser.platformRole === 'super_admin' && input.actorRole !== 'super_admin') {
        throw new UserDomainError(
          'CANNOT_MODIFY_SUPER_ADMIN',
          'Cannot add or modify a Super Admin account from organization administration.',
        );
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
      const [insertedUser] = await tx
        .insert(users)
        .values({
          uid: `local_${crypto.randomUUID()}`,
          email: normalizedEmail,
          displayName: input.displayName?.trim() || null,
          platformRole: input.memberRole,
          accountStatus: 'active',
        })
        .returning();

      targetUser = insertedUser;

      await tx.insert(userCredentials).values({
        userId: targetUser.id,
        passwordHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
      });
    }

    // Never elevate platformRole to super_admin; only promote org_user -> org_admin if requested
    if (
      targetUser.platformRole === 'org_user' &&
      input.memberRole === 'org_admin'
    ) {
      await tx
        .update(users)
        .set({ platformRole: 'org_admin', updatedAt: now })
        .where(eq(users.id, targetUser.id));
    }

    const [membership] = await tx
      .insert(organizationMemberships)
      .values({
        organizationId: input.organizationId,
        userId: targetUser.id,
        role: input.memberRole,
        status: 'active',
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

    return {
      org,
      user: targetUser,
      membership,
      grantedPermissions: requestedPermissions,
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
      memberRole: input.memberRole,
      permissionCount: created.grantedPermissions.length,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    membershipId: String(created.membership.id),
    organizationId: String(created.membership.organizationId),
    userId: String(created.user.id),
    email: created.user.email,
    displayName: created.user.displayName,
    memberRole: input.memberRole,
    membershipStatus: 'active',
    accountStatus: normalizeAccountStatus(created.user.accountStatus),
    isPrimaryAdmin: created.org.primaryAdminUserId === created.user.id,
    lastLoginAt: created.user.lastLoginAt
      ? created.user.lastLoginAt.toISOString()
      : null,
    lastActivityAt: created.membership.lastActivityAt
      ? created.membership.lastActivityAt.toISOString()
      : null,
    grantedPermissions: created.grantedPermissions,
    joinedAt: created.membership.createdAt.toISOString(),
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
}> {
  const effectiveNow = input.now ?? new Date();
  const normalizedEmail = input.email.trim().toLowerCase();

  const seatPolicy = await getOrganizationSeatPolicy(
    input.organizationId,
    effectiveNow,
  );
  assertSeatPolicyAllowsAddition(seatPolicy);

  const initialPermissions = input.initialPermissions
    ? validateRequestedPermissionsForRole(
        input.invitedRole,
        input.initialPermissions,
      )
    : [...getDefaultPermissionsForMemberRole(input.invitedRole)];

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

    const [inserted] = await tx
      .insert(userInvitations)
      .values({
        organizationId: input.organizationId,
        email: normalizedEmail,
        displayName: input.displayName?.trim() || null,
        invitedRole: input.invitedRole,
        initialPermissions: [...initialPermissions],
        tokenHash,
        status: 'PENDING',
        invitedByUserId: input.actorUserId,
        expiresAt,
      })
      .returning();

    return inserted;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'invite.created',
    result: 'success',
    targetType: 'user_invitation',
    targetId: String(created.id),
    details: {
      email: created.email,
      invitedRole: input.invitedRole,
      expiresAt: expiresAt.toISOString(),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    invitation: {
      id: String(created.id),
      organizationId: String(created.organizationId),
      email: created.email,
      displayName: created.displayName,
      invitedRole: normalizeMemberRole(created.invitedRole),
      initialPermissions,
      status: 'PENDING',
      invitedByUserId: created.invitedByUserId
        ? String(created.invitedByUserId)
        : null,
      expiresAt: created.expiresAt.toISOString(),
      acceptedAt: null,
      revokedAt: null,
      createdAt: created.createdAt.toISOString(),
    },
    rawInviteToken,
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
    throw new UserDomainError(
      'INVITE_EXPIRED_OR_REVOKED',
      'This invitation token has expired.',
    );
  }

  // Re-verify active subscription and seat capacity before admitting new active member
  const subCheck = await getActiveSubscriptionForEnforcement(
    org.id,
    effectiveNow,
  );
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
      ),
    );
  const activeCount = Number(activeMembersRow?.total ?? 0);
  if (activeCount >= subCheck.subscription.maxUsers) {
    throw new UserDomainError(
      'SUBSCRIPTION_LIMIT_REACHED',
      `Organization user limit (${subCheck.subscription.maxUsers}) has been reached.`,
    );
  }

  const invitedRole = normalizeMemberRole(invite.invitedRole);
  const permissionsToApply = validateRequestedPermissionsForRole(
    invitedRole,
    invite.initialPermissions ?? [...getDefaultPermissionsForMemberRole(invitedRole)],
  );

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
      const [insertedUser] = await tx
        .insert(users)
        .values({
          uid: `local_${crypto.randomUUID()}`,
          email: invite.email,
          displayName: input.displayName?.trim() || invite.displayName || null,
          platformRole: invitedRole,
          accountStatus: 'active',
        })
        .returning();
      userRow = insertedUser;
    } else if (
      userRow.platformRole === 'org_user' &&
      invitedRole === 'org_admin'
    ) {
      const [promoted] = await tx
        .update(users)
        .set({
          platformRole: 'org_admin',
          displayName: input.displayName?.trim() || userRow.displayName,
          updatedAt: effectiveNow,
        })
        .where(eq(users.id, userRow.id))
        .returning();
      userRow = promoted;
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
      invitedRole,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    organizationId: String(org.id),
    organizationName: org.name,
    member: {
      membershipId: String(result.membership.id),
      organizationId: String(org.id),
      userId: String(result.userRow.id),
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
  displayName?: string | null;
  memberRole?: OrganizationMemberRole;
  membershipStatus?: 'active' | 'suspended' | 'deactivated';
  reason?: string;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<OrganizationMemberRecord> {
  const now = new Date();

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
        'Organization Admins cannot modify Super Admin accounts.',
      );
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
      org.primaryAdminUserId === input.targetUserId &&
      (input.membershipStatus === 'suspended' ||
        input.membershipStatus === 'deactivated' ||
        input.memberRole === 'org_user')
    ) {
      throw new UserDomainError(
        'CANNOT_SUSPEND_PRIMARY_ADMIN',
        'Cannot suspend, deactivate, or demote the primary Organization Admin.',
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
    if (input.displayName !== undefined) {
      const [u] = await tx
        .update(users)
        .set({
          displayName: input.displayName ? input.displayName.trim() : null,
          updatedAt: now,
        })
        .where(eq(users.id, row.user.id))
        .returning();
      nextUser = u;
    }

    // Keep user's platformRole synchronized within non-super_admin bounds
    if (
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
      'Organization Admins cannot modify permissions for Super Admins.',
    );
  }

  const memberRole = normalizeMemberRole(row.membership.role);
  const validated = validateRequestedPermissionsForRole(
    memberRole,
    input.permissions,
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
    email: updated.email,
    displayName: updated.displayName,
    platformRole: normalizePlatformRole(updated.platformRole),
    accountStatus: normalizeAccountStatus(updated.accountStatus),
    lastLoginAt: updated.lastLoginAt ? updated.lastLoginAt.toISOString() : null,
    createdAt: updated.createdAt.toISOString(),
  };
}
