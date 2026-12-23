import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  alphaConversationParticipants,
  alphaConversations,
  organizationMemberships,
  organizations,
  users,
} from '../../../db/schema.ts';
import { getUserMemberships } from '../../../db/repositories.ts';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import type { AlphaActionType, AlphaConversationType } from '../../../shared/types/alpha.ts';
import type { AuthenticatedPrincipal, PlatformRole, TenantContext } from '../../../shared/types/tenant.ts';
import { AuthorizationError, NotFoundError, ValidationError } from '../../errors/AppError.ts';
import { auditLogger, authorizationService } from '../platformServices.ts';

function canonicalSort(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalSort(item));
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalSort(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function computeAlphaActionHash(input: {
  userId: string | number;
  organizationId: string | number | null;
  actionType: AlphaActionType;
  targetDescription: string;
  payloadJson: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify(
    canonicalSort({
      userId: String(input.userId),
      organizationId:
        input.organizationId === null || input.organizationId === undefined
          ? null
          : String(input.organizationId),
      actionType: input.actionType,
      targetDescription: input.targetDescription.trim(),
      payloadJson: input.payloadJson,
    }),
  );
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface AuthorizedAiScope {
  readonly userId: number;
  readonly platformRole: PlatformRole;
  readonly organizationId: number | null;
  readonly effectiveRole: PlatformRole;
  readonly canReadMembers: boolean;
  readonly canReadFiles: boolean;
  readonly canExport: boolean;
  readonly canAccessValidation: boolean;
  readonly canAccessCollect: boolean;
  readonly canAccessAnalysis: boolean;
  readonly canAccessReports: boolean;
  readonly canAccessAttendance: boolean;
  readonly canAccessSubmissions: boolean;
  readonly canReviewSubmissions: boolean;
}

export async function resolveAuthorizedScopeForAi(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
}): Promise<AuthorizedAiScope> {
  const userId = Number(input.principal.userId);
  const organizationId = input.tenantContext
    ? Number(input.tenantContext.organizationId)
    : null;
  const effectiveRole: PlatformRole =
    input.tenantContext?.effectiveRole ?? input.principal.platformRole;

  if (!organizationId) {
    // Private / unassigned user or Super Admin platform scope without org selected
    return {
      userId,
      platformRole: input.principal.platformRole,
      organizationId: null,
      effectiveRole: input.principal.platformRole,
      canReadMembers: input.principal.platformRole === 'super_admin',
      canReadFiles: false,
      canExport: false,
      canAccessValidation: false,
      canAccessCollect: false,
      canAccessAnalysis: false,
      canAccessReports: input.principal.platformRole === 'super_admin',
      canAccessAttendance: true,
      canAccessSubmissions: false,
      canReviewSubmissions: false,
    };
  }

  const has = (perm: Parameters<typeof authorizationService.hasPermission>[1]) =>
    authorizationService.hasPermission(effectiveRole, perm);

  const [valOk, colOk, anaOk, repOk] = await Promise.all([
    has('module:validation:access')
      ? evaluateMemberModulePermission({
          organizationId,
          userId,
          effectiveRole,
          domain: 'validation',
          action: 'view',
        })
      : Promise.resolve(false),
    has('module:collect:access')
      ? evaluateMemberModulePermission({
          organizationId,
          userId,
          effectiveRole,
          domain: 'collect',
          action: 'view',
        })
      : Promise.resolve(false),
    has('module:analysis:access')
      ? evaluateMemberModulePermission({
          organizationId,
          userId,
          effectiveRole,
          domain: 'analysis',
          action: 'view',
        })
      : Promise.resolve(false),
    has('module:reporting:access')
      ? evaluateMemberModulePermission({
          organizationId,
          userId,
          effectiveRole,
          domain: 'reports',
          action: 'view',
        })
      : Promise.resolve(false),
  ]);

  return {
    userId,
    platformRole: input.principal.platformRole,
    organizationId,
    effectiveRole,
    canReadMembers: has('org:members:read'),
    canReadFiles: has('org:files:read'),
    canExport: has('org:exports:create'),
    canAccessValidation: valOk,
    canAccessCollect: colOk,
    canAccessAnalysis: anaOk,
    canAccessReports: repOk,
    canAccessAttendance: has('module:attendance_gps:access'),
    canAccessSubmissions:
      has('org:submissions:submit') || has('org:submissions:review'),
    canReviewSubmissions: has('org:submissions:review'),
  };
}

export async function isUserConversationParticipant(
  conversationId: number,
  userId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: alphaConversationParticipants.id })
    .from(alphaConversationParticipants)
    .where(
      and(
        eq(alphaConversationParticipants.conversationId, conversationId),
        eq(alphaConversationParticipants.userId, userId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function assertCanAccessConversation(input: {
  conversationId: number;
  principal: AuthenticatedPrincipal;
  requestId?: string;
}): Promise<{
  conversation: typeof alphaConversations.$inferSelect;
  participant: typeof alphaConversationParticipants.$inferSelect;
}> {
  const userId = Number(input.principal.userId);
  const [conversation] = await db
    .select()
    .from(alphaConversations)
    .where(eq(alphaConversations.id, input.conversationId))
    .limit(1);

  if (!conversation) {
    throw new NotFoundError('Conversation was not found.');
  }

  const [participant] = await db
    .select()
    .from(alphaConversationParticipants)
    .where(
      and(
        eq(alphaConversationParticipants.conversationId, input.conversationId),
        eq(alphaConversationParticipants.userId, userId),
      ),
    )
    .limit(1);

  if (!participant) {
    await auditLogger
      .record({
        organizationId: conversation.organizationId
          ? String(conversation.organizationId)
          : null,
        actorUserId: input.principal.userId,
        actorRole: input.principal.platformRole,
        action: 'chat.authorization_denied',
        resourceType: 'alpha_conversation',
        resourceId: String(input.conversationId),
        metadata: { reason: 'not_a_participant' },
        requestId: input.requestId,
      })
      .catch(() => undefined);

    throw new AuthorizationError(
      'You do not have permission to access this conversation.',
    );
  }

  if (
    conversation.organizationId &&
    input.principal.platformRole !== 'super_admin'
  ) {
    const memberships = await getUserMemberships(userId);
    const hasOrg = memberships.some(
      (m) => Number(m.organizationId) === conversation.organizationId,
    );
    if (!hasOrg) {
      await recordOrganizationAuditEvent({
        organizationId: conversation.organizationId,
        actorUserId: userId,
        actorRole: input.principal.platformRole,
        action: 'chat.authorization_denied',
        result: 'denied',
        targetType: 'alpha_conversation',
        targetId: String(input.conversationId),
        details: { reason: 'membership_revoked_or_cross_tenant' },
        requestId: input.requestId,
      }).catch(() => undefined);

      throw new AuthorizationError(
        'Conversation belongs to an organization you cannot access.',
      );
    }
  }

  return { conversation, participant };
}

export async function resolveAuthorizedConversationParticipants(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  conversationType: AlphaConversationType;
  targetUserId?: number | null;
  requestId?: string;
}): Promise<{
  organizationId: number | null;
  participantIds: number[];
  directPairKey: string | null;
  defaultTitle: string;
}> {
  const actorUserId = Number(input.principal.userId);
  const actorRole = input.principal.platformRole;
  const activeOrgId = input.tenantContext
    ? Number(input.tenantContext.organizationId)
    : null;

  if (input.conversationType === 'private_direct') {
    const targetUserId = Number(input.targetUserId);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      throw new ValidationError('Select an authorized recipient to start a private chat.');
    }
    if (targetUserId === actorUserId) {
      throw new ValidationError('Select another user to start a conversation.');
    }

    const [targetUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, targetUserId))
      .limit(1);

    if (!targetUser || targetUser.accountStatus === 'disabled' || targetUser.accountStatus === 'suspended') {
      throw new NotFoundError('Target recipient account is unavailable.');
    }

    // Super Admin can message any active user (optionally scoped to selected org)
    if (actorRole === 'super_admin') {
      let scopedOrgId = activeOrgId;
      if (scopedOrgId) {
        const [targetMem] = await db
          .select({ id: organizationMemberships.id })
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, scopedOrgId),
              eq(organizationMemberships.userId, targetUserId),
            ),
          )
          .limit(1);
        if (!targetMem) {
          scopedOrgId = null;
        }
      }
      const pair = [actorUserId, targetUserId].sort((a, b) => a - b);
      const pairKey = `direct:${pair[0]}:${pair[1]}:${scopedOrgId ?? 'platform'}`;
      return {
        organizationId: scopedOrgId,
        participantIds: [actorUserId, targetUserId],
        directPairKey: pairKey,
        defaultTitle:
          targetUser.displayName?.trim() || targetUser.loginId || targetUser.email,
      };
    }

    // Organization Admin or Organization User messaging a Super Admin (escalation / support)
    if (targetUser.platformRole === 'super_admin') {
      const effectiveRole = input.tenantContext?.effectiveRole ?? actorRole;
      if (effectiveRole !== 'org_admin' && activeOrgId !== null) {
        await auditLogger
          .record({
            organizationId: activeOrgId ? String(activeOrgId) : null,
            actorUserId: input.principal.userId,
            actorRole,
            action: 'chat.authorization_denied',
            resourceType: 'user',
            resourceId: String(targetUserId),
            metadata: { reason: 'org_user_direct_super_admin_requires_support_channel' },
            requestId: input.requestId,
          })
          .catch(() => undefined);
        throw new AuthorizationError(
          'Organization users must use Platform Support or Organization Admin channels instead of direct platform administrator messaging.',
        );
      }

      const pair = [actorUserId, targetUserId].sort((a, b) => a - b);
      return {
        organizationId: null,
        participantIds: [actorUserId, targetUserId],
        directPairKey: `direct:${pair[0]}:${pair[1]}:platform`,
        defaultTitle: `${targetUser.displayName?.trim() || 'Super Admin'} · Platform Support`,
      };
    }

    // Standard user-to-user or user-to-org-admin MUST share active organization
    if (!activeOrgId) {
      throw new AuthorizationError(
        'An active organization context is required for direct member messaging.',
      );
    }

    const [targetMem] = await db
      .select()
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, activeOrgId),
          eq(organizationMemberships.userId, targetUserId),
        ),
      )
      .limit(1);

    if (!targetMem) {
      await recordOrganizationAuditEvent({
        organizationId: activeOrgId,
        actorUserId,
        actorRole,
        action: 'chat.authorization_denied',
        result: 'denied',
        targetType: 'user',
        targetId: String(targetUserId),
        details: { reason: 'cross_organization_message_blocked' },
        requestId: input.requestId,
      }).catch(() => undefined);

      throw new AuthorizationError(
        'You can only message authorized members within your own organization.',
      );
    }

    const pair = [actorUserId, targetUserId].sort((a, b) => a - b);
    return {
      organizationId: activeOrgId,
      participantIds: [actorUserId, targetUserId],
      directPairKey: `direct:${pair[0]}:${pair[1]}:org:${activeOrgId}`,
      defaultTitle:
        targetUser.displayName?.trim() || targetUser.loginId || targetUser.email,
    };
  }

  if (input.conversationType === 'org_broadcast') {
    if (!activeOrgId) {
      throw new ValidationError('Select an organization for an organization channel.');
    }
    const effectiveRole = input.tenantContext?.effectiveRole ?? actorRole;
    if (effectiveRole !== 'org_admin' && effectiveRole !== 'super_admin') {
      throw new AuthorizationError(
        'Only Organization Admins or Super Admins can create an organization channel.',
      );
    }
    const members = await db
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(
        and(
          eq(organizationMemberships.organizationId, activeOrgId),
          inArray(users.accountStatus, ['active', 'pending_activation', 'invited']),
        ),
      );
    const ids = Array.from(new Set([actorUserId, ...members.map((m) => m.userId)]));
    const [orgRow] = await db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, activeOrgId))
      .limit(1);
    return {
      organizationId: activeOrgId,
      participantIds: ids,
      directPairKey: `org_broadcast:${activeOrgId}`,
      defaultTitle: `${orgRow?.name ?? 'Organization'} Channel`,
    };
  }

  if (input.conversationType === 'org_support') {
    if (!activeOrgId) {
      throw new ValidationError(
        'Select your organization to open an Organization Admin support conversation.',
      );
    }
    const orgAdmins = await db
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(
        and(
          eq(organizationMemberships.organizationId, activeOrgId),
          eq(organizationMemberships.role, 'org_admin'),
          inArray(users.accountStatus, ['active', 'pending_activation']),
        ),
      );
    if (orgAdmins.length === 0) {
      throw new NotFoundError(
        'No active Organization Admin was found for this workspace.',
      );
    }
    const ids = Array.from(new Set([actorUserId, ...orgAdmins.map((a) => a.userId)]));
    const sortedKey = ids.slice().sort((a, b) => a - b).join('-');
    return {
      organizationId: activeOrgId,
      participantIds: ids,
      directPairKey: `org_support:${activeOrgId}:user:${actorUserId}:${sortedKey}`,
      defaultTitle: `${input.principal.displayName || 'Staff'} ↔ Organization Admin`,
    };
  }

  // platform_support: Organization Admin <-> Super Admin OR private/unassigned user support
  const superAdmins = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.platformRole, 'super_admin'),
        inArray(users.accountStatus, ['active']),
      ),
    );
  if (superAdmins.length === 0) {
    throw new NotFoundError('No platform administrator is currently available.');
  }
  const ids = Array.from(new Set([actorUserId, ...superAdmins.map((s) => s.id)]));
  return {
    organizationId: null,
    participantIds: ids,
    directPairKey: `platform_support:user:${actorUserId}`,
    defaultTitle: `${input.principal.displayName || input.principal.email} · Platform Support`,
  };
}
