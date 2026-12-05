import { Router } from 'express';
import { z } from 'zod';
import {
  assignUserPlatformRole,
  listPersonalAuditEventsPaginated,
  listUserSessions,
  listUsersPaginatedForAdmin,
  revokeAuthSessionByIdForUser,
  syncRbacDefinitionsToDatabase,
} from '../../../db/authRepository.ts';
import {
  ALLOWED_STATUS_TRANSITIONS,
  OrganizationDomainError,
  assignOrganizationMemberRole,
  getOrganizationDashboardData,
  getOrganizationProfileById,
  listOrganizationAuditEventsPaginated,
  listOrganizationMembersPaginated,
  listOrganizationsAdvancedPaginated,
  recordOrganizationAuditEvent,
  registerOrganizationWithInitialAdmin,
  transitionOrganizationStatus,
  updateOrganizationDetails,
  updateOrganizationSettings,
} from '../../../db/organizationRepository.ts';
import {
  getUserMemberships,
  listAuditEventsPaginated,
} from '../../../db/repositories.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import {
  getAuthoritativeModules,
  validateModuleRegistry,
} from '../../../shared/registry/moduleRegistry.ts';
import {
  ROLE_PERMISSIONS,
  type PlatformRole,
  type RoleDefinitionSummary,
} from '../../../shared/types/tenant.ts';
import {
  claimInitialSuperAdmin,
  confirmPasswordReset,
  getBootstrapStatus,
  loginWithPassword,
  logoutCurrentSession,
  requestPasswordReset,
} from '../../auth/authService.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import { getServerEnv } from '../../config/env.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  NotImplementedIntegrationError,
  RateLimitError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireActiveSubscription,
  requireAuth,
  requireModuleAction,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  auditLogger,
  authorizationService,
} from '../../services/platformServices.ts';
import { createBillingRouter } from './billingRoutes.ts';
import { createSubmissionWorkflowRouter } from './submissionRoutes.ts';
import { createUserManagementRouter } from './userManagementRoutes.ts';

const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
});

const LoginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Password is required.').max(128),
});

const BootstrapAdminSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  displayName: z.string().trim().min(2).max(80).optional(),
  password: z.string().min(10, 'Password must be at least 10 characters.').max(128),
});

const PasswordResetRequestSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
});

const PasswordResetConfirmSchema = z.object({
  token: z.string().trim().min(16, 'Reset token is invalid.'),
  newPassword: z
    .string()
    .min(10, 'Password must be at least 10 characters.')
    .max(128),
});

const AssignRoleSchema = z.object({
  userId: z.coerce.number().int().positive(),
  role: z.enum(['super_admin', 'org_admin', 'org_user']),
});

const OrganizationStatusEnum = z.enum([
  'PENDING',
  'ACTIVE',
  'SUSPENDED',
  'INACTIVE',
  'CLOSED',
]);

const OrganizationTypeEnum = z.enum([
  'enterprise',
  'government',
  'ngo',
  'healthcare',
  'education',
  'research',
  'other',
]);

const OrganizationsFilterQuerySchema = PaginationQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  status: OrganizationStatusEnum.optional(),
  organizationType: OrganizationTypeEnum.optional(),
  country: z.string().trim().max(80).optional(),
});

const CreateOrganizationSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Organization name must be at least 2 characters.')
    .max(80, 'Organization name must be 80 characters or fewer.'),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z0-9][A-Z0-9_-]{1,31}$/,
      'Organization code must be 2-32 uppercase alphanumeric characters, hyphens, or underscores.',
    ),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      'Slug may only contain lowercase letters, numbers, and single hyphens.',
    )
    .min(2, 'Slug must be at least 2 characters.')
    .max(48, 'Slug must be 48 characters or fewer.')
    .optional(),
  contactEmail: z
    .string()
    .trim()
    .email('Please enter a valid contact email address.'),
  contactPhone: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(240).optional().nullable(),
  country: z.string().trim().max(80).optional().nullable(),
  organizationType: OrganizationTypeEnum.default('enterprise'),
  initialStatus: z.enum(['PENDING', 'ACTIVE']).default('ACTIVE'),
  subscriptionReference: z.string().trim().max(64).optional().nullable(),
  initialAdminEmail: z
    .string()
    .trim()
    .email('Please enter a valid initial Organization Admin email.')
    .optional(),
  initialAdminUserId: z.coerce.number().int().positive().optional(),
});

const UpdateOrganizationDetailsSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    contactEmail: z.string().trim().email().optional().nullable(),
    contactPhone: z.string().trim().max(40).optional().nullable(),
    address: z.string().trim().max(240).optional().nullable(),
    country: z.string().trim().max(80).optional().nullable(),
    organizationType: OrganizationTypeEnum.optional(),
    subscriptionReference: z.string().trim().max(64).optional().nullable(),
  })
  .strict();

const TransitionOrganizationStatusSchema = z.object({
  status: OrganizationStatusEnum,
  reason: z.string().trim().max(240).optional(),
});

const AssignOrganizationAdminSchema = z
  .object({
    email: z.string().trim().email().optional(),
    userId: z.coerce.number().int().positive().optional(),
    role: z.enum(['org_admin', 'org_user']).default('org_admin'),
    makePrimaryAdmin: z.boolean().default(true),
  })
  .refine((val) => Boolean(val.email || val.userId), {
    message: 'Provide either a user email or userId.',
  });

const UpdateOrganizationSettingsSchema = z.object({
  timezone: z.string().trim().min(2).max(64).optional(),
  locale: z.string().trim().min(2).max(16).optional(),
  defaultExportFormat: z.enum(['csv', 'xlsx', 'json', 'pdf']).optional(),
  requireAdminApproval: z.boolean().optional(),
  dataRetentionDays: z.coerce.number().int().min(30).max(3650).optional(),
});

function deriveSlugFromInput(slugOrCodeOrName: string): string {
  return slugOrCodeOrName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function mapOrganizationDomainError(err: unknown): never {
  if (err instanceof OrganizationDomainError) {
    if (err.reason === 'DUPLICATE_CODE' || err.reason === 'DUPLICATE_SLUG') {
      throw new ConflictError(err.message);
    }
    if (err.reason === 'INVALID_STATUS_TRANSITION') {
      throw new ConflictError(err.message);
    }
    if (err.reason === 'ORG_NOT_FOUND' || err.reason === 'TARGET_USER_NOT_FOUND') {
      throw new NotFoundError(err.message);
    }
    throw new ValidationError(err.message);
  }
  throw err;
}

function extractClientIp(req: { ip?: string; headers: Record<string, unknown> }): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip ?? null;
}

export interface V1RouterOptions {
  loginLimiter?: SlidingWindowRateLimiter;
  resetLimiter?: SlidingWindowRateLimiter;
  webhookSecret?: string;
}

export function createV1Router(options: V1RouterOptions = {}): Router {
  const router = Router();
  const env = getServerEnv();

  const loginLimiter =
    options.loginLimiter ??
    new SlidingWindowRateLimiter({
      maxAttempts: env.authRateLimitMax,
      windowMs: env.authRateLimitWindowMs,
    });

  const resetLimiter =
    options.resetLimiter ??
    new SlidingWindowRateLimiter({
      maxAttempts: Math.max(3, Math.floor(env.authRateLimitMax / 2)),
      windowMs: env.authRateLimitWindowMs,
    });

  router.get('/health', (req, res) => {
    const registryValidation = validateModuleRegistry();
    return sendSuccess(req, res, {
      status: registryValidation.valid ? 'operational' : 'degraded',
      apiVersion: APP_CONFIG.defaultApiVersion,
      registryValid: registryValidation.valid,
      databaseConfigured: env.isDatabaseConfigured,
    });
  });

  router.get('/meta', (req, res) => {
    const modules = getAuthoritativeModules();
    const registryValidation = validateModuleRegistry(modules);
    return sendSuccess(req, res, {
      appName: APP_CONFIG.appName,
      defaultApiVersion: APP_CONFIG.defaultApiVersion,
      supportedApiVersions: APP_CONFIG.supportedApiVersions,
      supportedPlatforms: APP_CONFIG.platforms,
      registryValid: registryValidation.valid,
      modules,
    });
  });

  // --- Module 001: Authentication & Session Routes ---

  router.get('/auth/bootstrap-status', async (req, res, next) => {
    try {
      const status = await getBootstrapStatus();
      return sendSuccess(req, res, status);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/bootstrap-admin', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = loginLimiter.consume(`bootstrap:${clientIp}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = BootstrapAdminSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please check the initial administrator setup details.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await claimInitialSuperAdmin({
        email: parsed.data.email,
        displayName: parsed.data.displayName ?? null,
        password: parsed.data.password,
        ipAddress: clientIp,
        userAgent: req.header('user-agent') ?? null,
        requestId: req.requestId,
      });

      return sendSuccess(req, res, result, 201);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      const clientIp = extractClientIp(req) ?? 'unknown';
      const emailKey =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : 'invalid';

      const limitCheck = loginLimiter.consume(`login:${clientIp}:${emailKey}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      if (!parsed.success) {
        throw new ValidationError(
          'Please provide a valid email address and password.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const session = await loginWithPassword({
        email: parsed.data.email,
        password: parsed.data.password,
        ipAddress: clientIp,
        userAgent: req.header('user-agent') ?? null,
        requestId: req.requestId,
      });

      return sendSuccess(req, res, session);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', requireAuth, async (req, res, next) => {
    try {
      await logoutCurrentSession({
        token: req.authToken ?? null,
        principal: req.principal!,
        requestId: req.requestId,
      });
      return sendSuccess(req, res, { loggedOut: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/password-reset/request', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const emailKey =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : 'invalid';

      const limitCheck = resetLimiter.consume(`reset:${clientIp}:${emailKey}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = PasswordResetRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please enter a valid email address.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await requestPasswordReset({
        email: parsed.data.email,
        ipAddress: clientIp,
        requestId: req.requestId,
      });

      return sendSuccess(req, res, result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/password-reset/confirm', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = resetLimiter.consume(`reset-confirm:${clientIp}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = PasswordResetConfirmSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please provide a valid reset token and strong password.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await confirmPasswordReset({
        token: parsed.data.token,
        newPassword: parsed.data.newPassword,
        requestId: req.requestId,
      });

      return sendSuccess(req, res, result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/session', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      const memberships = await getUserMemberships(Number(principal.userId));
      const permissions = authorizationService.getPermissionsForRole(
        principal.platformRole,
      );

      await auditLogger
        .record({
          organizationId: memberships[0]?.organizationId ?? null,
          actorUserId: principal.userId,
          actorRole: principal.platformRole,
          action: 'auth.session.verified',
          resourceType: 'session',
          resourceId: principal.sessionId ?? principal.uid,
          requestId: req.requestId,
        })
        .catch(() => undefined);

      return sendSuccess(req, res, {
        principal,
        memberships,
        permissions,
        modules: getAuthoritativeModules(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/sessions', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      const sessions = await listUserSessions(
        Number(principal.userId),
        principal.sessionId,
      );
      return sendSuccess(req, res, { sessions });
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    '/auth/sessions/:sessionId',
    requireAuth,
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const sessionId = String(req.params.sessionId ?? '').trim();
        if (!sessionId) {
          throw new ValidationError('Session identifier is required.');
        }

        const revoked = await revokeAuthSessionByIdForUser(
          sessionId,
          Number(principal.userId),
          'revoked_by_user',
        );
        if (!revoked) {
          throw new NotFoundError('Active session was not found.');
        }

        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'auth.session.revoked',
            resourceType: 'session',
            resourceId: sessionId,
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, { revoked: true, sessionId });
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Module 001: Super Admin Role & Access Governance ---

  router.get(
    '/admin/roles',
    requireAuth,
    requirePermission('platform:roles:manage'),
    async (req, res, next) => {
      try {
        await syncRbacDefinitionsToDatabase().catch(() => undefined);

        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        const page = parsedQuery.success ? parsedQuery.data.page : 1;
        const limit = parsedQuery.success ? parsedQuery.data.limit : 20;

        const usersPage = await listUsersPaginatedForAdmin({ page, limit });
        const roleDefinitions: RoleDefinitionSummary[] = (
          ['super_admin', 'org_admin', 'org_user'] as PlatformRole[]
        ).map((code) => ({
          code,
          displayName:
            code === 'super_admin'
              ? 'Super Admin'
              : code === 'org_admin'
                ? 'Organization Admin'
                : 'Organization User',
          description:
            code === 'super_admin'
              ? 'Platform governance, organization oversight, role assignments, and global audit visibility.'
              : code === 'org_admin'
                ? 'Authorized organization management, submission reviews, and organization audit visibility.'
                : 'Assigned organization member accessing M2 Validation, Collect, Analysis, and personal activity.',
          permissions: ROLE_PERMISSIONS[code],
        }));

        return sendSuccess(req, res, {
          roles: roleDefinitions,
          users: usersPage,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/users/role',
    requireAuth,
    requirePermission('platform:roles:manage'),
    async (req, res, next) => {
      try {
        const parsed = AssignRoleSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid userId and role are required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        if (
          String(parsed.data.userId) === principal.userId &&
          parsed.data.role !== 'super_admin'
        ) {
          throw new ValidationError(
            'Super Admins cannot demote their own active account.',
          );
        }

        await syncRbacDefinitionsToDatabase().catch(() => undefined);
        const updated = await assignUserPlatformRole({
          targetUserId: parsed.data.userId,
          newRole: parsed.data.role,
          assignedByUserId: Number(principal.userId),
        });

        if (!updated) {
          throw new NotFoundError('Target user account was not found.');
        }

        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'rbac.role.assigned',
            resourceType: 'user',
            resourceId: updated.id,
            metadata: { assignedRole: parsed.data.role },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Module 001: Protected Organization & User Scoped Routes ---

  router.get(
    '/user/activity',
    requireAuth,
    requirePermission('org:activity:read_own'),
    async (req, res, next) => {
      try {
        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }

        const principal = req.principal!;
        const activity = await listPersonalAuditEventsPaginated({
          userId: Number(principal.userId),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });

        return sendSuccess(req, res, activity);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/modules',
    requireAuth,
    resolveTenantContext({ required: false }),
    (req, res) => {
      const principal = req.principal!;
      const effectiveRole =
        req.tenantContext?.effectiveRole ?? principal.platformRole;
      const modules = getAuthoritativeModules().map((mod) => ({
        ...mod,
        authorized: mod.requiredPermissions.every((perm) =>
          authorizationService.hasPermission(effectiveRole, perm),
        ),
      }));

      return sendSuccess(req, res, {
        effectiveRole,
        organizationId: req.tenantContext?.organizationId ?? null,
        modules,
      });
    },
  );

  // --- Module 002: Organization & Tenant Management Routes ---

  router.get('/organizations', requireAuth, async (req, res, next) => {
    try {
      const parsedQuery = OrganizationsFilterQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        throw new ValidationError(
          'Invalid organization search or pagination parameters.',
          parsedQuery.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const principal = req.principal!;
      const result = await listOrganizationsAdvancedPaginated({
        page: parsedQuery.data.page,
        limit: parsedQuery.data.limit,
        userId: Number(principal.userId),
        platformRole: principal.platformRole,
        search: parsedQuery.data.q,
        status: parsedQuery.data.status,
        organizationType: parsedQuery.data.organizationType,
        country: parsedQuery.data.country,
      });

      return sendSuccess(req, res, result);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/organizations',
    requireAuth,
    requirePermission('platform:orgs:create'),
    async (req, res, next) => {
      try {
        const parsed = CreateOrganizationSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the organization registration fields.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const resolvedSlug =
          parsed.data.slug ?? deriveSlugFromInput(parsed.data.code);
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(resolvedSlug) || resolvedSlug.length < 2) {
          throw new ValidationError(
            'Unable to derive a valid slug. Provide a valid lowercase slug.',
          );
        }

        let registered;
        try {
          registered = await registerOrganizationWithInitialAdmin({
            name: parsed.data.name,
            code: parsed.data.code,
            slug: resolvedSlug,
            contactEmail: parsed.data.contactEmail,
            contactPhone: parsed.data.contactPhone ?? null,
            address: parsed.data.address ?? null,
            country: parsed.data.country ?? null,
            organizationType: parsed.data.organizationType,
            initialStatus: parsed.data.initialStatus,
            subscriptionReference: parsed.data.subscriptionReference ?? null,
            initialAdminEmail: parsed.data.initialAdminEmail ?? null,
            initialAdminUserId: parsed.data.initialAdminUserId ?? null,
            actorUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: Number(registered.organization.id),
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'organization.created',
          result: 'success',
          targetType: 'organization',
          targetId: registered.organization.id,
          details: {
            code: registered.organization.code,
            slug: registered.organization.slug,
            status: registered.organization.status,
            initialAdminUserId: registered.primaryAdmin.userId,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        await recordOrganizationAuditEvent({
          organizationId: Number(registered.organization.id),
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'organization.admin_assigned',
          result: 'success',
          targetType: 'organization_membership',
          targetId: registered.primaryAdmin.userId,
          details: {
            assignedRole: 'org_admin',
            isPrimaryAdmin: true,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, registered, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/organizations/:organizationId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const profile = await getOrganizationProfileById(orgId);
        if (!profile) {
          throw new NotFoundError('Organization workspace was not found.');
        }
        return sendSuccess(req, res, profile);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/organizations/:organizationId',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const bodyObj =
          req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

        if (
          principal.platformRole !== 'super_admin' &&
          ('status' in bodyObj ||
            'code' in bodyObj ||
            'slug' in bodyObj ||
            'subscriptionTier' in bodyObj ||
            'subscriptionStatus' in bodyObj ||
            'seatLimit' in bodyObj ||
            'subscriptionReference' in bodyObj)
        ) {
          throw new AuthorizationError(
            'Only Super Admins can modify organization codes, lifecycle status, or subscription references.',
          );
        }

        const parsed = UpdateOrganizationDetailsSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid organization update details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const orgId = Number(req.tenantContext!.organizationId);
        const updated = await updateOrganizationDetails({
          organizationId: orgId,
          name: parsed.data.name,
          contactEmail: parsed.data.contactEmail,
          contactPhone: parsed.data.contactPhone,
          address: parsed.data.address,
          country: parsed.data.country,
          organizationType: parsed.data.organizationType,
          subscriptionReference:
            principal.platformRole === 'super_admin'
              ? parsed.data.subscriptionReference
              : undefined,
        });

        if (!updated) {
          throw new NotFoundError('Organization workspace was not found.');
        }

        await recordOrganizationAuditEvent({
          organizationId: orgId,
          actorUserId: Number(principal.userId),
          actorRole: req.tenantContext!.effectiveRole,
          action: 'organization.updated',
          result: 'success',
          targetType: 'organization',
          targetId: updated.id,
          details: {
            updatedFields: Object.keys(parsed.data),
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/organizations/:organizationId/status',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const parsed = TransitionOrganizationStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid target organization status is required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let transition;
        try {
          transition = await transitionOrganizationStatus({
            organizationId: orgIdNum,
            targetStatus: parsed.data.status,
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'organization.status_changed',
          result: 'success',
          targetType: 'organization',
          targetId: String(orgIdNum),
          details: {
            previousStatus: transition.previousStatus,
            newStatus: transition.organization.status,
            allowedNextTransitions:
              ALLOWED_STATUS_TRANSITIONS[transition.organization.status],
            reason: parsed.data.reason ?? null,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, transition);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/organizations/:organizationId/admin',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const parsed = AssignOrganizationAdminSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid user identifier or email is required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let assignment;
        try {
          assignment = await assignOrganizationMemberRole({
            organizationId: orgIdNum,
            targetUserId: parsed.data.userId,
            targetEmail: parsed.data.email,
            role: parsed.data.role,
            makePrimaryAdmin: parsed.data.makePrimaryAdmin,
            assignedByUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action:
            parsed.data.role === 'org_admin'
              ? 'organization.admin_assigned'
              : 'membership.assigned',
          result: 'success',
          targetType: 'organization_membership',
          targetId: assignment.member.userId,
          details: {
            assignedRole: assignment.member.role,
            makePrimaryAdmin: parsed.data.makePrimaryAdmin,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, assignment);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/organizations/:organizationId/users',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }
        const members = await listOrganizationMembersPaginated({
          organizationId: Number(req.tenantContext!.organizationId),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });
        return sendSuccess(req, res, members);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/organizations/:organizationId/audit-events',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:audit:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }
        const events = await listOrganizationAuditEventsPaginated({
          organizationId: Number(req.tenantContext!.organizationId),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });
        return sendSuccess(req, res, events);
      } catch (err) {
        next(err);
      }
    },
  );

  // Organization Dashboard & Self-Service Routes (Tenant resolved strictly from verified membership)

  router.get(
    '/org/dashboard',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const dashboard = await getOrganizationDashboardData(
          Number(tenant.organizationId),
          tenant.effectiveRole === 'org_user'
            ? { actorUserIdFilter: Number(principal.userId) }
            : undefined,
        );
        if (!dashboard) {
          throw new NotFoundError('Organization workspace was not found.');
        }
        return sendSuccess(req, res, dashboard);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/org/profile',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const bodyObj =
          req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

        if (
          principal.platformRole !== 'super_admin' &&
          ('status' in bodyObj ||
            'code' in bodyObj ||
            'slug' in bodyObj ||
            'subscriptionTier' in bodyObj ||
            'subscriptionStatus' in bodyObj ||
            'seatLimit' in bodyObj ||
            'subscriptionReference' in bodyObj)
        ) {
          throw new AuthorizationError(
            'Only Super Admins can modify organization codes, lifecycle status, or subscription references.',
          );
        }

        const parsed = UpdateOrganizationDetailsSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid organization profile fields.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const orgId = Number(tenant.organizationId);
        const updated = await updateOrganizationDetails({
          organizationId: orgId,
          name: parsed.data.name,
          contactEmail: parsed.data.contactEmail,
          contactPhone: parsed.data.contactPhone,
          address: parsed.data.address,
          country: parsed.data.country,
          organizationType: parsed.data.organizationType,
          subscriptionReference:
            principal.platformRole === 'super_admin'
              ? parsed.data.subscriptionReference
              : undefined,
        });

        if (!updated) {
          throw new NotFoundError('Organization workspace was not found.');
        }

        await recordOrganizationAuditEvent({
          organizationId: orgId,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          action: 'organization.updated',
          result: 'success',
          targetType: 'organization',
          targetId: updated.id,
          details: { updatedFields: Object.keys(parsed.data), via: 'org_profile' },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/org/settings',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:settings:manage'),
    async (req, res, next) => {
      try {
        const parsed = UpdateOrganizationSettingsSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid organization settings.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const orgId = Number(tenant.organizationId);

        const settings = await updateOrganizationSettings({
          organizationId: orgId,
          updatedByUserId: Number(principal.userId),
          timezone: parsed.data.timezone,
          locale: parsed.data.locale,
          defaultExportFormat: parsed.data.defaultExportFormat,
          requireAdminApproval: parsed.data.requireAdminApproval,
          dataRetentionDays: parsed.data.dataRetentionDays,
        });

        await recordOrganizationAuditEvent({
          organizationId: orgId,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          action: 'organization.settings_updated',
          result: 'success',
          targetType: 'organization_settings',
          targetId: String(orgId),
          details: { updatedFields: Object.keys(parsed.data) },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, settings);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/audit-events',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:audit:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }

        const events = await listOrganizationAuditEventsPaginated({
          organizationId: Number(req.tenantContext!.organizationId),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });

        return sendSuccess(req, res, events);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/audit-events',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;

        if (!tenant) {
          if (principal.platformRole !== 'super_admin') {
            throw new AuthorizationError(
              'Select an organization where you hold admin permissions to view audit events.',
            );
          }
        } else {
          authorizationService.assertPermission(
            tenant.effectiveRole,
            'org:audit:read',
          );
        }

        const events = await listAuditEventsPaginated({
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
          organizationId: tenant ? Number(tenant.organizationId) : null,
        });

        return sendSuccess(req, res, events);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Module 003: Subscription Plans, Billing, Payments & Approvals ---
  router.use(createBillingRouter({ webhookSecret: options.webhookSecret }));

  // --- Module 004: User Management, Invitations, Granular Permissions & Central Updates ---
  router.use(createUserManagementRouter({ inviteLimiter: resetLimiter }));

  // --- Module 005: Approval & Submission Workflow ---
  router.use(createSubmissionWorkflowRouter());

  // Reserved versioned namespaces for future modules (strictly gated by active verified subscription + granular permissions)
  router.use(
    '/validation',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:validation:access'),
    requireModuleAction('validation', 'view'),
    requireActiveSubscription('validation'),
    (_req, _res, next) => {
      next(
        new NotImplementedIntegrationError(
          'M2 Validation workflows are scheduled for later roadmap modules.',
        ),
      );
    },
  );

  router.use(
    '/collect',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:collect:access'),
    requireModuleAction('collect', 'view'),
    requireActiveSubscription('collect'),
    (_req, _res, next) => {
      next(
        new NotImplementedIntegrationError(
          'M2 Collect workflows are scheduled for later roadmap modules.',
        ),
      );
    },
  );

  router.use(
    '/analysis',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:analysis:access'),
    requireModuleAction('analysis', 'view'),
    requireActiveSubscription('analysis'),
    (_req, _res, next) => {
      next(
        new NotImplementedIntegrationError(
          'M2 Analysis workflows are scheduled for later roadmap modules.',
        ),
      );
    },
  );

  return router;
}
