import { Router } from 'express';
import { z } from 'zod';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import {
  UserDomainError,
  acceptUserInvitation,
  addUserDirectlyToOrganization,
  createUserInvitation,
  getAllowedPermissionsForMemberRole,
  getDefaultPermissionsForMemberRole,
  getMemberEffectivePermissions,
  getMemberEmailInOrganization,
  getOrgUsersDashboardSummary,
  getPlatformUserStatistics,
  listOrganizationInvitations,
  listOrganizationMembersAdvanced,
  revokeUserInvitation,
  setMemberPermissions,
  setPlatformUserAccountStatus,
  updateOrgMemberDetailsAndStatus,
  validateInvitationTokenPreview,
} from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import {
  ALL_GRANULAR_PERMISSIONS,
  MODULE_PERMISSION_DOMAINS,
} from '../../../shared/types/tenant.ts';
import { requestPasswordReset } from '../../auth/authService.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  RateLimitError,
  SubscriptionRequiredError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  getCentralUpdateCompatibilityStatus,
  installVerifiedModuleUpdate,
  rollbackModuleUpdate,
} from '../../services/updateEngine.ts';

const MemberRoleEnum = z.enum(['org_admin', 'org_user']);
const MemberStatusFilterEnum = z.enum([
  'active',
  'invited',
  'suspended',
  'deactivated',
  'revoked',
]);
const MutableMemberStatusEnum = z.enum(['active', 'suspended', 'deactivated']);
const InviteStatusEnum = z.enum(['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED']);
const PlatformAccountStatusEnum = z.enum(['active', 'suspended', 'disabled']);

const ListUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
  q: z.string().trim().max(100).optional(),
  role: MemberRoleEnum.optional(),
  status: MemberStatusFilterEnum.optional(),
});

const DirectCreateUserSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  displayName: z.string().trim().min(2).max(80).optional().nullable(),
  password: z
    .string()
    .min(10, 'Password must be at least 10 characters.')
    .max(128),
  memberRole: MemberRoleEnum.default('org_user'),
  initialPermissions: z.array(z.string().trim().min(3)).optional(),
});

const UpdateOrgMemberSchema = z
  .object({
    displayName: z.string().trim().min(2).max(80).optional().nullable(),
    memberRole: MemberRoleEnum.optional(),
    membershipStatus: MutableMemberStatusEnum.optional(),
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

const SetMemberPermissionsSchema = z.object({
  permissions: z.array(z.string().trim().min(3)),
});

const CreateInvitationSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  displayName: z.string().trim().min(2).max(80).optional().nullable(),
  invitedRole: MemberRoleEnum.default('org_user'),
  initialPermissions: z.array(z.string().trim().min(3)).optional(),
  expiresInHours: z.coerce.number().int().min(1).max(168).default(72),
});

const ListInvitationsQuerySchema = z.object({
  status: InviteStatusEnum.optional(),
});

const AcceptInvitationSchema = z.object({
  token: z.string().trim().min(16, 'Invitation token is invalid.'),
  displayName: z.string().trim().min(2).max(80).optional().nullable(),
  password: z.string().min(1, 'Password is required.').max(128),
});

const PlatformUserStatusSchema = z.object({
  accountStatus: PlatformAccountStatusEnum,
  reason: z.string().trim().max(240).optional(),
});

const InstallModuleUpdateSchema = z.object({
  moduleId: z.string().trim().min(2).max(64),
  version: z.string().trim().min(3).max(32),
  minCoreVersion: z.string().trim().min(3).max(32),
  targetSchemaVersion: z.coerce.number().int().min(1),
  compatibleApiVersions: z.array(z.string().trim().min(2)).min(1),
  migrationKeys: z.array(z.string().trim()).default([]),
  releaseNotes: z.string().trim().max(500).default(''),
  issuedAt: z.string().trim().min(10),
  signature: z.string().trim().min(16),
});

const RollbackModuleUpdateSchema = z.object({
  moduleId: z.string().trim().min(2).max(64),
  reason: z.string().trim().max(240).optional(),
});

export function mapUserDomainError(err: unknown): never {
  if (err instanceof UserDomainError) {
    if (
      err.reason === 'SUBSCRIPTION_INACTIVE' ||
      err.reason === 'SUBSCRIPTION_LIMIT_REACHED'
    ) {
      throw new SubscriptionRequiredError(err.message);
    }
    if (
      err.reason === 'EMAIL_ALREADY_EXISTS' ||
      err.reason === 'MEMBER_ALREADY_EXISTS' ||
      err.reason === 'INVITE_ALREADY_PENDING' ||
      err.reason === 'INVITE_ALREADY_USED'
    ) {
      throw new ConflictError(err.message);
    }
    if (
      err.reason === 'USER_NOT_FOUND' ||
      err.reason === 'MEMBER_NOT_FOUND' ||
      err.reason === 'ORG_NOT_FOUND' ||
      err.reason === 'INVITE_NOT_FOUND'
    ) {
      throw new NotFoundError(err.message);
    }
    if (
      err.reason === 'CANNOT_MODIFY_SUPER_ADMIN' ||
      err.reason === 'SELF_ESCALATION_BLOCKED' ||
      err.reason === 'PERMISSION_CEILING_EXCEEDED' ||
      err.reason === 'CANNOT_DISABLE_SELF' ||
      err.reason === 'CANNOT_SUSPEND_PRIMARY_ADMIN'
    ) {
      throw new AuthorizationError(err.message);
    }
    throw new ValidationError(err.message);
  }
  throw err;
}

function extractClientIp(req: {
  ip?: string;
  headers: Record<string, unknown>;
}): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip ?? null;
}

export function createUserManagementRouter(options: {
  inviteLimiter: SlidingWindowRateLimiter;
}): Router {
  const router = Router();

  // --- Public Invitation Validation & Acceptance (Single-Use CSPRNG Tokens) ---

  router.get('/auth/invitations/validate', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = options.inviteLimiter.consume(`invite-check:${clientIp}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const rawToken =
        typeof req.query.token === 'string' ? req.query.token.trim() : '';
      if (rawToken.length < 16) {
        throw new ValidationError('A valid invitation token is required.');
      }

      let preview;
      try {
        preview = await validateInvitationTokenPreview({ rawToken });
      } catch (domainErr) {
        mapUserDomainError(domainErr);
      }

      return sendSuccess(req, res, preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/invitations/accept', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = options.inviteLimiter.consume(
        `invite-accept:${clientIp}`,
      );
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = AcceptInvitationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please provide a valid invitation token and password.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      let accepted;
      try {
        accepted = await acceptUserInvitation({
          rawToken: parsed.data.token,
          displayName: parsed.data.displayName ?? null,
          password: parsed.data.password,
          requestId: req.requestId,
        });
      } catch (domainErr) {
        mapUserDomainError(domainErr);
      }

      return sendSuccess(req, res, accepted, 201);
    } catch (err) {
      next(err);
    }
  });

  // --- Organization Scoped User Management & Permissions ---

  router.get(
    '/org/users/summary',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const summary = await getOrgUsersDashboardSummary(orgId);
        return sendSuccess(req, res, {
          ...summary,
          permissionCatalog: MODULE_PERMISSION_DOMAINS,
          allGranularPermissions: ALL_GRANULAR_PERMISSIONS,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/users/me/permissions',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;

        if (principal.platformRole === 'super_admin' && !tenant.membershipRole) {
          return sendSuccess(req, res, {
            userId: principal.userId,
            email: principal.email,
            displayName: principal.displayName,
            memberRole: 'org_admin',
            membershipStatus: 'active',
            allowedCeiling: ALL_GRANULAR_PERMISSIONS,
            grantedPermissions: ALL_GRANULAR_PERMISSIONS,
          });
        }

        let details;
        try {
          details = await getMemberEffectivePermissions({
            organizationId: Number(tenant.organizationId),
            userId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, details);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/users',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = ListUsersQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid user filter or pagination parameters.');
        }

        const result = await listOrganizationMembersAdvanced({
          organizationId: Number(req.tenantContext!.organizationId),
          search: parsedQuery.data.q,
          roleFilter: parsedQuery.data.role,
          statusFilter: parsedQuery.data.status,
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/users',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const rawBody =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};
        if (
          rawBody.memberRole === 'super_admin' ||
          rawBody.platformRole === 'super_admin'
        ) {
          throw new AuthorizationError(
            'Super Admin roles cannot be assigned from organization user management.',
          );
        }

        const parsed = DirectCreateUserSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the user account details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let created;
        try {
          created = await addUserDirectlyToOrganization({
            organizationId: Number(tenant.organizationId),
            email: parsed.data.email,
            displayName: parsed.data.displayName ?? null,
            password: parsed.data.password,
            memberRole: parsed.data.memberRole,
            initialPermissions: parsed.data.initialPermissions,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, created, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/org/users/:userId',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const rawBody =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};
        if (
          rawBody.memberRole === 'super_admin' ||
          rawBody.platformRole === 'super_admin'
        ) {
          throw new AuthorizationError(
            'Organization administration cannot elevate accounts to Super Admin.',
          );
        }

        const parsed = UpdateOrgMemberSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid user update details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let updated;
        try {
          updated = await updateOrgMemberDetailsAndStatus({
            organizationId: Number(tenant.organizationId),
            targetUserId,
            displayName: parsed.data.displayName,
            memberRole: parsed.data.memberRole,
            membershipStatus: parsed.data.membershipStatus,
            reason: parsed.data.reason,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/users/:userId/password-reset',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const orgId = Number(tenant.organizationId);

        const target = await getMemberEmailInOrganization({
          organizationId: orgId,
          userId: targetUserId,
        });

        if (!target) {
          throw new NotFoundError('User is not a member of this organization.');
        }

        if (
          target.platformRole === 'super_admin' &&
          principal.platformRole !== 'super_admin'
        ) {
          throw new AuthorizationError(
            'Organization Admins cannot trigger password resets for Super Admins.',
          );
        }

        const result = await requestPasswordReset({
          email: target.email,
          ipAddress: extractClientIp(req),
          requestId: req.requestId,
        });

        await recordOrganizationAuditEvent({
          organizationId: orgId,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          action: 'user.password_reset_triggered',
          result: 'success',
          targetType: 'user',
          targetId: String(target.userId),
          details: { email: target.email },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/users/:userId/permissions',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        let details;
        try {
          details = await getMemberEffectivePermissions({
            organizationId: Number(req.tenantContext!.organizationId),
            userId: targetUserId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, {
          ...details,
          permissionCatalog: MODULE_PERMISSION_DOMAINS,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/org/users/:userId/permissions',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:permissions:manage'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const parsed = SetMemberPermissionsSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Valid permissions array is required.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let updated;
        try {
          updated = await setMemberPermissions({
            organizationId: Number(tenant.organizationId),
            targetUserId,
            permissions: parsed.data.permissions,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/invites',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:invites:manage'),
    async (req, res, next) => {
      try {
        const parsedQuery = ListInvitationsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid invitation filter.');
        }

        const items = await listOrganizationInvitations({
          organizationId: Number(req.tenantContext!.organizationId),
          statusFilter: parsedQuery.data.status,
        });

        return sendSuccess(req, res, {
          items,
          defaultUserPermissions: getDefaultPermissionsForMemberRole('org_user'),
          orgUserCeiling: getAllowedPermissionsForMemberRole('org_user'),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/invites',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:invites:manage'),
    async (req, res, next) => {
      try {
        const rawBody =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};
        if (
          rawBody.invitedRole === 'super_admin' ||
          rawBody.platformRole === 'super_admin'
        ) {
          throw new AuthorizationError(
            'Cannot invite users with a Super Admin platform role.',
          );
        }

        const parsed = CreateInvitationSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the invitation details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let created;
        try {
          created = await createUserInvitation({
            organizationId: Number(tenant.organizationId),
            email: parsed.data.email,
            displayName: parsed.data.displayName ?? null,
            invitedRole: parsed.data.invitedRole,
            initialPermissions: parsed.data.initialPermissions,
            expiresInHours: parsed.data.expiresInHours,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, created, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/invites/:invitationId/revoke',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:invites:manage'),
    async (req, res, next) => {
      try {
        const invitationId = Number(req.params.invitationId);
        if (!Number.isInteger(invitationId) || invitationId <= 0) {
          throw new ValidationError('Invalid invitation identifier.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let revoked;
        try {
          revoked = await revokeUserInvitation({
            organizationId: Number(tenant.organizationId),
            invitationId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, revoked);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Super Admin Global User Governance & Central Update Engine ---

  router.get(
    '/admin/users/stats',
    requireAuth,
    requirePermission('platform:manage'),
    async (_req, res, next) => {
      try {
        const stats = await getPlatformUserStatistics();
        return sendSuccess(_req, res, stats);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/users/:userId/status',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const parsed = PlatformUserStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Valid platform account status is required.');
        }

        const principal = req.principal!;
        let updated;
        try {
          updated = await setPlatformUserAccountStatus({
            targetUserId,
            accountStatus: parsed.data.accountStatus,
            actorUserId: Number(principal.userId),
            reason: parsed.data.reason,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admin/updates/status',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const status = await getCentralUpdateCompatibilityStatus();
        return sendSuccess(req, res, status);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/updates/install',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const parsed = InstallModuleUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid module update manifest.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const installed = await installVerifiedModuleUpdate({
          manifest: parsed.data,
          actorUserId: Number(req.principal!.userId),
          requestId: req.requestId,
        });

        return sendSuccess(req, res, installed);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/updates/rollback',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const parsed = RollbackModuleUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Valid moduleId is required for rollback.');
        }

        const rolledBack = await rollbackModuleUpdate({
          moduleId: parsed.data.moduleId,
          actorUserId: Number(req.principal!.userId),
          reason: parsed.data.reason,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, rolledBack);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
