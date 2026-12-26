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
  correctOrganizationEmailIdentity,
  deleteOrArchiveOrganization,
  getOrganizationDashboardData,
  getOrganizationDeleteImpact,
  getOrganizationProfileById,
  listEligibleAdminCandidates,
  listOrganizationAuditEventsPaginated,
  listOrganizationMembersPaginated,
  listOrganizationsAdvancedPaginated,
  recordOrganizationAuditEvent,
  registerOrganizationWithInitialAdmin,
  resetOrganizationPrimaryAdminCredentials,
  transitionOrganizationStatus,
  updateOrganizationDetails,
  updateOrganizationSettings,
  updateOrganizationWorkLga,
} from '../../../db/organizationRepository.ts';
import {
  getUserMemberships,
  listAuditEventsPaginated,
} from '../../../db/repositories.ts';
import { getActiveSubscriptionForEnforcement } from '../../../db/subscriptionRepository.ts';
import { notifyOrganizationAdminsEvent } from '../../../db/submissionRepository.ts';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import {
  getAuthoritativeModules,
  getModuleById,
  isModuleVisibleForRole,
  validateModuleRegistry,
} from '../../../shared/registry/moduleRegistry.ts';
import {
  ROLE_PERMISSIONS,
  type PlatformRole,
  type RoleDefinitionSummary,
} from '../../../shared/types/tenant.ts';
import {
  changePasswordForAuthenticatedUser,
  claimInitialSuperAdmin,
  confirmPasswordReset,
  dismissOptionalPasswordChangePrompt,
  getBootstrapStatus,
  loginWithPassword,
  logoutCurrentSession,
  requestPasswordReset,
} from '../../auth/authService.ts';
import { LOCKED_SUPER_ADMIN_EMAIL } from '../../auth/password.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import { getServerEnv } from '../../config/env.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  RateLimitError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireActiveSubscriptionForTeamAdmin,
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  auditLogger,
  authorizationService,
} from '../../services/platformServices.ts';
import { listNigeriaLgaDirectory } from '../../services/geofenceService.ts';
import { checkDatabaseHealth } from '../../services/monitoringEngine.ts';
import {
  buildActivationUrl,
  buildM2ActivationEmailBody,
  dispatchRegistrationEmailNotification,
} from '../../services/registrationNotificationService.ts';
import { extractTrustedClientIp } from '../../services/securityUtils.ts';
import { getPublicAppUpdateManifest } from '../../services/updateEngine.ts';
import { createAnalysisRouter } from './analysisRoutes.ts';
import { createAttendanceGpsRouter } from './attendanceGpsRoutes.ts';
import { createBillingRouter } from './billingRoutes.ts';
import { createCollectRouter } from './collectRoutes.ts';
import { createM2SkinRouter } from './m2SkinRoutes.ts';
import { createPayrollRouter } from './payrollRoutes.ts';
import { createPersonnelRouter } from './personnelRoutes.ts';
import { createReportingRouter } from './reportingRoutes.ts';
import { createSecurityRouter } from './securityRoutes.ts';
import { createStorageAndExportRouter } from './storageRoutes.ts';
import { createSubmissionWorkflowRouter } from './submissionRoutes.ts';
import { createSyncJobsRouter } from './syncJobsRoutes.ts';
import { createUserManagementRouter } from './userManagementRoutes.ts';
import { createValidationRouter } from './validationRoutes.ts';
import { createVerificationRouter } from './verificationRoutes.ts';
import { createTermsRouter } from './termsRoutes.ts';
import { createSubscriptionRequestRouter } from './subscriptionRequestRoutes.ts';
import { createAlphaRouter } from './alphaRoutes.ts';

const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
});

const LoginSchema = z
  .object({
    identifier: z.string().trim().min(2).max(120).optional(),
    loginId: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().min(2).max(120).optional(),
    password: z.string().min(1, 'Password is required.').max(128),
    accessScope: z.enum(['super_admin', 'team_admin', 'user']).optional(),
    loginStage: z.enum(['first_login', 'regular']).optional(),
  })
  .refine((val) => Boolean(val.identifier || val.loginId || val.email), {
    message: 'Please provide your Login ID and password.',
  });

const BootstrapAdminSchema = z.object({
  loginId: z
    .string()
    .trim()
    .min(3, 'Login ID must be at least 3 characters.')
    .max(64)
    .regex(
      /^[a-zA-Z0-9._@-]+$/,
      'Login ID may contain letters, numbers, dots, underscores, @, or hyphens.',
    )
    .optional(),
  email: z.string().trim().email('Please enter a valid email address.'),
  displayName: z.string().trim().min(2).max(80).optional(),
  password: z.string().min(10, 'Password must be at least 10 characters.').max(128),
});

const PasswordResetRequestSchema = z
  .object({
    identifier: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().min(2).max(120).optional(),
  })
  .refine((val) => Boolean(val.identifier || val.email), {
    message: 'Please enter your Login ID or email address.',
  });

const PasswordResetConfirmSchema = z.object({
  token: z.string().trim().min(16, 'Reset token is invalid.'),
  newPassword: z
    .string()
    .min(10, 'Password must be at least 10 characters.')
    .max(128),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: z
    .string()
    .min(10, 'New password must be at least 10 characters.')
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
  stateName: z.string().trim().max(80).optional(),
  assignedWorkLgaCode: z.string().trim().max(24).optional(),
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
  orgPrefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z0-9]{2,8}$/,
      'Organization UID prefix must be 2-8 uppercase letters or numbers (e.g. CRC).',
    )
    .optional()
    .nullable(),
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
  stateName: z.string().trim().max(80).optional().nullable(),
  lgaName: z.string().trim().max(80).optional().nullable(),
  assignedWorkLgaCode: z.string().trim().max(64).optional().nullable(),
  requireBoundaryConfigured: z.boolean().optional(),
  organizationType: OrganizationTypeEnum.default('enterprise'),
  initialStatus: z.enum(['PENDING', 'ACTIVE']).default('ACTIVE'),
  subscriptionReference: z.string().trim().max(64).optional().nullable(),
  initialAdminEmail: z
    .string()
    .trim()
    .email('Please enter a valid initial Organization Admin email.')
    .optional(),
  initialAdminUserId: z.coerce.number().int().positive().optional(),
  createInitialAdmin: z.boolean().optional(),
  initialAdminName: z.string().trim().min(2).max(80).optional().nullable(),
  initialAdminLoginId: z
    .string()
    .trim()
    .min(3, 'Initial Admin Login ID must be at least 3 characters.')
    .max(64)
    .regex(/^[a-zA-Z0-9._@-]+$/)
    .optional()
    .nullable(),
  initialAdminPassword: z
    .string()
    .min(10, 'Initial Admin password must be at least 10 characters.')
    .max(128)
    .optional()
    .nullable(),
  issueTemporaryPassword: z.boolean().optional(),
  optionalInitialPasswordChange: z.boolean().optional(),
  sendActivationInvite: z.boolean().optional(),
});

const UpdateOrganizationDetailsSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    contactEmail: z.string().trim().email().optional().nullable(),
    contactPhone: z.string().trim().max(40).optional().nullable(),
    address: z.string().trim().max(240).optional().nullable(),
    country: z.string().trim().max(80).optional().nullable(),
    stateName: z.string().trim().max(80).optional().nullable(),
    lgaName: z.string().trim().max(80).optional().nullable(),
    organizationType: OrganizationTypeEnum.optional(),
    subscriptionReference: z.string().trim().max(64).optional().nullable(),
    orgPrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(
        /^[A-Z0-9]{2,8}$/,
        'Organization UID prefix must be 2-8 uppercase letters or numbers (e.g. CRC).',
      )
      .optional(),
  })
  .strict();

const UpdateOrganizationWorkLgaSchema = z.object({
  assignedWorkLgaCode: z
    .string()
    .trim()
    .min(2, 'Please select a valid Work LGA from the Nigerian LGA registry.')
    .max(64),
  requireBoundaryConfigured: z.boolean().optional(),
});

const EmailCorrectionSchema = z.object({
  newEmail: z.string().trim().email('Please enter a valid email address.'),
  syncPrimaryAdminEmail: z.boolean().default(true),
  reason: z
    .string()
    .trim()
    .min(3, 'Provide a brief reason for auditing this email correction.')
    .max(240),
});

const DeleteOrganizationSchema = z.object({
  mode: z.enum(['delete', 'archive']).default('delete'),
  force: z.boolean().optional().default(false),
  reason: z.string().trim().max(240).optional(),
});

const ResetOrgAdminCredentialsSchema = z
  .object({
    mode: z.enum(['default', 'custom']).default('default'),
    newPassword: z
      .string()
      .min(10, 'Custom password must be at least 10 characters.')
      .max(128)
      .optional()
      .nullable(),
  })
  .refine(
    (val) =>
      val.mode === 'default' ||
      Boolean(val.newPassword && val.newPassword.trim().length >= 10),
    {
      message: 'Please provide a strong custom password (at least 10 characters).',
      path: ['newPassword'],
    },
  );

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
    if (
      err.reason === 'DUPLICATE_CODE' ||
      err.reason === 'DUPLICATE_SLUG' ||
      err.reason === 'DUPLICATE_PREFIX' ||
      err.reason === 'DUPLICATE_CONTACT_EMAIL' ||
      err.reason === 'DUPLICATE_INITIAL_ADMIN_LOGIN' ||
      err.reason === 'DELETE_BLOCKED' ||
      err.reason === 'INVALID_STATUS_TRANSITION'
    ) {
      throw new ConflictError(err.message);
    }
    if (
      err.reason === 'ORG_NOT_FOUND' ||
      err.reason === 'ORG_DELETED' ||
      err.reason === 'TARGET_USER_NOT_FOUND'
    ) {
      throw new NotFoundError(err.message);
    }
    throw new ValidationError(err.message);
  }
  throw err;
}

const extractClientIp = extractTrustedClientIp;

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

  router.get('/health', async (req, res, next) => {
    try {
      const registryValidation = validateModuleRegistry();
      const dbHealth = await checkDatabaseHealth();
      const status =
        !registryValidation.valid || dbHealth.status === 'FAILED'
          ? 'degraded'
          : dbHealth.status === 'WARNING'
            ? 'warning'
            : 'operational';
      return sendSuccess(req, res, {
        status,
        apiVersion: APP_CONFIG.defaultApiVersion,
        registryValid: registryValidation.valid,
        databaseConfigured: env.isDatabaseConfigured,
        databaseStatus: dbHealth.status,
        databaseLatencyMs: dbHealth.latencyMs,
        uptimeSeconds: Math.floor(process.uptime()),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/meta', (req, res) => {
    const modules = getAuthoritativeModules();
    const registryValidation = validateModuleRegistry(modules);
    const coreDef = getModuleById('m2-core');
    return sendSuccess(req, res, {
      appName: APP_CONFIG.appName,
      shortName: APP_CONFIG.appName,
      version: coreDef?.version ?? '0.3.0',
      defaultApiVersion: APP_CONFIG.defaultApiVersion,
      supportedApiVersions: APP_CONFIG.supportedApiVersions,
      supportedPlatforms: APP_CONFIG.platforms,
      registryValid: registryValidation.valid,
      modules,
    });
  });

  router.get('/app/update-manifest', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      const manifest = await getPublicAppUpdateManifest();
      return sendSuccess(req, res, manifest);
    } catch (err) {
      next(err);
    }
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
        loginId: parsed.data.loginId ?? null,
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
      const rawLoginId =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier
          : typeof req.body?.loginId === 'string'
            ? req.body.loginId
            : typeof req.body?.email === 'string'
              ? req.body.email
              : '';
      const loginKey = rawLoginId.trim().toLowerCase() || 'invalid';

      const limitCheck = loginLimiter.consume(`login:${clientIp}:${loginKey}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      if (!parsed.success) {
        throw new ValidationError(
          'Please provide a valid Login ID and password.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const session = await loginWithPassword({
        identifier: parsed.data.identifier,
        loginId: parsed.data.loginId,
        email: parsed.data.email,
        password: parsed.data.password,
        accessScope: parsed.data.accessScope,
        loginStage: parsed.data.loginStage,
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
      const rawIdentifier =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier
          : typeof req.body?.email === 'string'
            ? req.body.email
            : '';
      const identifierKey = rawIdentifier.trim().toLowerCase() || 'invalid';

      const limitCheck = resetLimiter.consume(
        `reset:${clientIp}:${identifierKey}`,
      );
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = PasswordResetRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please enter a valid Login ID or email address.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await requestPasswordReset({
        identifier: parsed.data.identifier,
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

  router.post('/auth/change-password', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      const limitCheck = resetLimiter.consume(
        `change-pwd:${principal.userId}`,
      );
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = ChangePasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please check your current and new passwords.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await changePasswordForAuthenticatedUser({
        principal,
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
        requestId: req.requestId,
      });

      return sendSuccess(req, res, result);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/auth/first-login/continue',
    requireAuth,
    async (req, res, next) => {
      try {
        const result = await dismissOptionalPasswordChangePrompt({
          principal: req.principal!,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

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
        modules: getAuthoritativeModules().filter((mod) =>
          isModuleVisibleForRole(mod.id, principal.platformRole),
        ),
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
                ? 'Team Admin'
                : 'User',
          description:
            code === 'super_admin'
              ? 'Platform governance, organization oversight, role assignments, and global audit visibility.'
              : code === 'org_admin'
                ? 'Organization management, user account creation, permission assignment, and submission review.'
                : 'Assigned organization member accessing permitted modules within organization limits.',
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
        let updated;
        try {
          updated = await assignUserPlatformRole({
            targetUserId: parsed.data.userId,
            newRole: parsed.data.role,
            assignedByUserId: Number(principal.userId),
          });
        } catch (roleErr) {
          if (
            roleErr instanceof Error &&
            roleErr.message === 'LOCKED_SUPER_ADMIN_IMMUTABLE'
          ) {
            throw new AuthorizationError(
              `The default Super Admin account (${LOCKED_SUPER_ADMIN_EMAIL}) is permanent and its role cannot be modified.`,
            );
          }
          if (
            roleErr instanceof Error &&
            roleErr.message === 'LOCKED_SUPER_ADMIN_EXCLUSIVE'
          ) {
            throw new AuthorizationError(
              `Only ${LOCKED_SUPER_ADMIN_EMAIL} is authorized to hold the Super Admin role.`,
            );
          }
          throw roleErr;
        }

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

  router.get(
    '/admin/users/eligible',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
        const orgIdRaw =
          typeof req.query.organizationId === 'string'
            ? Number(req.query.organizationId)
            : undefined;
        const organizationId =
          orgIdRaw && Number.isInteger(orgIdRaw) && orgIdRaw > 0
            ? orgIdRaw
            : undefined;
        const limitRaw =
          typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
        const limit =
          Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : 20;

        const items = await listEligibleAdminCandidates({
          search: q,
          organizationId,
          limit,
        });
        return sendSuccess(req, res, { items });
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
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        let subFeatures: {
          validation: boolean;
          collect: boolean;
          analysis: boolean;
        } | null = null;
        if (tenant) {
          const subCheck = await getActiveSubscriptionForEnforcement(
            Number(tenant.organizationId),
          ).catch(() => null);
          if (subCheck?.active && subCheck.subscription) {
            subFeatures = subCheck.subscription.features;
          }
        }

        const moduleAuthEntries = await Promise.all(
          getAuthoritativeModules()
            .filter((mod) => isModuleVisibleForRole(mod.id, effectiveRole))
            .map(async (mod) => {
            const rolePermitted = mod.requiredPermissions.every((perm) =>
              authorizationService.hasPermission(effectiveRole, perm),
            );
            if (!rolePermitted) {
              return { ...mod, authorized: false };
            }

            if (tenant && effectiveRole === 'org_user') {
              const userIdNum = Number(principal.userId);
              const orgIdNum = Number(tenant.organizationId);
              if (mod.id === 'm2-validation') {
                const ok = await evaluateMemberModulePermission({
                  organizationId: orgIdNum,
                  userId: userIdNum,
                  effectiveRole,
                  domain: 'validation',
                  action: 'view',
                });
                return {
                  ...mod,
                  authorized: ok && (subFeatures ? subFeatures.validation : true),
                };
              }
              if (mod.id === 'm2-collect') {
                const ok = await evaluateMemberModulePermission({
                  organizationId: orgIdNum,
                  userId: userIdNum,
                  effectiveRole,
                  domain: 'collect',
                  action: 'view',
                });
                return {
                  ...mod,
                  authorized: ok && (subFeatures ? subFeatures.collect : true),
                };
              }
              if (mod.id === 'm2-analysis') {
                const ok = await evaluateMemberModulePermission({
                  organizationId: orgIdNum,
                  userId: userIdNum,
                  effectiveRole,
                  domain: 'analysis',
                  action: 'view',
                });
                return {
                  ...mod,
                  authorized: ok && (subFeatures ? subFeatures.analysis : true),
                };
              }
              if (mod.id === 'm2-reporting') {
                const ok = await evaluateMemberModulePermission({
                  organizationId: orgIdNum,
                  userId: userIdNum,
                  effectiveRole,
                  domain: 'reports',
                  action: 'view',
                });
                return {
                  ...mod,
                  authorized: ok,
                };
              }
            }

            return { ...mod, authorized: true };
          }),
        );

        return sendSuccess(req, res, {
          effectiveRole,
          organizationId: tenant?.organizationId ?? null,
          modules: moduleAuthEntries,
        });
      } catch (err) {
        next(err);
      }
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
        stateName: parsedQuery.data.stateName,
        assignedWorkLgaCode: parsedQuery.data.assignedWorkLgaCode,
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
            orgPrefix: parsed.data.orgPrefix ?? null,
            slug: resolvedSlug,
            contactEmail: parsed.data.contactEmail,
            contactPhone: parsed.data.contactPhone ?? null,
            address: parsed.data.address ?? null,
            country: parsed.data.country ?? null,
            stateName: parsed.data.stateName ?? null,
            lgaName: parsed.data.lgaName ?? null,
            assignedWorkLgaCode: parsed.data.assignedWorkLgaCode ?? null,
            requireBoundaryConfigured: parsed.data.requireBoundaryConfigured,
            organizationType: parsed.data.organizationType,
            initialStatus: parsed.data.initialStatus,
            subscriptionReference: parsed.data.subscriptionReference ?? null,
            initialAdminEmail: parsed.data.initialAdminEmail ?? null,
            initialAdminUserId: parsed.data.initialAdminUserId ?? null,
            createInitialAdmin: parsed.data.createInitialAdmin,
            initialAdminName: parsed.data.initialAdminName ?? null,
            initialAdminLoginId: parsed.data.initialAdminLoginId ?? null,
            initialAdminPassword: parsed.data.initialAdminPassword ?? null,
            issueTemporaryPassword: parsed.data.issueTemporaryPassword,
            optionalInitialPasswordChange:
              parsed.data.optionalInitialPasswordChange,
            sendActivationInvite: parsed.data.sendActivationInvite,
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
            orgPrefix: registered.organization.orgPrefix ?? null,
            orgUid: registered.organization.orgUid ?? null,
            slug: registered.organization.slug,
            status: registered.organization.status,
            assignedWorkLgaCode:
              registered.organization.assignedWorkLgaCode ?? null,
            geofenceConfigured: registered.organization.geofenceConfigured ?? false,
            initialAdminUserId: registered.primaryAdmin.userId,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        if (registered.organization.orgUid) {
          await recordOrganizationAuditEvent({
            organizationId: Number(registered.organization.id),
            actorUserId: Number(principal.userId),
            actorRole: principal.platformRole,
            action: 'organization.uid_generated',
            result: 'success',
            targetType: 'organization',
            targetId: registered.organization.id,
            details: {
              orgUid: registered.organization.orgUid,
              orgPrefix: registered.organization.orgPrefix ?? null,
            },
            requestId: req.requestId,
          }).catch(() => undefined);
        }

        if (registered.organization.assignedWorkLgaCode) {
          await recordOrganizationAuditEvent({
            organizationId: Number(registered.organization.id),
            actorUserId: Number(principal.userId),
            actorRole: principal.platformRole,
            action: 'attendance.work_lga_assigned',
            result: 'success',
            targetType: 'organization',
            targetId: registered.organization.id,
            details: {
              assignedWorkLgaCode: registered.organization.assignedWorkLgaCode,
              assignedWorkStateName:
                registered.organization.assignedWorkStateName ?? null,
              assignedWorkLgaName:
                registered.organization.assignedWorkLgaName ?? null,
              geofenceConfigured: registered.workLgaGeofenceConfigured,
            },
            requestId: req.requestId,
          }).catch(() => undefined);
        }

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
            assignedUid: registered.primaryAdmin.assignedUid ?? null,
            isPrimaryAdmin: true,
            activationRequired: registered.activationRequired,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(
          req,
          res,
          {
            ...registered,
            notifications: {
              organization: null,
              companyAdmin: null,
            },
          },
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/organizations/work-lga-directory',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const stateName =
          typeof req.query.stateName === 'string'
            ? req.query.stateName.trim()
            : undefined;
        const search =
          typeof req.query.search === 'string'
            ? req.query.search.trim()
            : undefined;
        const configuredOnly = req.query.configuredOnly === 'true';
        const directory = await listNigeriaLgaDirectory({
          stateName,
          search,
          configuredOnly,
        });
        return sendSuccess(req, res, directory);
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
        const profile = await getOrganizationProfileById(orgId, {
          includeSuperAdminCredentialMeta:
            req.principal!.platformRole === 'super_admin',
        });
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
    requireActiveSubscriptionForTeamAdmin('organization.update'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const bodyObj =
          req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

        if ('orgUid' in bodyObj) {
          throw new ValidationError(
            'Organization UID is permanent and cannot be modified.',
          );
        }

        if (
          principal.platformRole !== 'super_admin' &&
          ('status' in bodyObj ||
            'code' in bodyObj ||
            'slug' in bodyObj ||
            'orgPrefix' in bodyObj ||
            'contactEmail' in bodyObj ||
            'assignedWorkLgaCode' in bodyObj ||
            'assignedWorkStateName' in bodyObj ||
            'assignedWorkLgaName' in bodyObj ||
            'geofenceConfigured' in bodyObj ||
            'subscriptionTier' in bodyObj ||
            'subscriptionStatus' in bodyObj ||
            'seatLimit' in bodyObj ||
            'subscriptionReference' in bodyObj)
        ) {
          throw new AuthorizationError(
            'Only Super Admins can modify organization UID, login email, Work LGA geofence, lifecycle status, or subscription references.',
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
        let updated;
        try {
          updated = await updateOrganizationDetails({
            organizationId: orgId,
            name: parsed.data.name,
            contactEmail:
              principal.platformRole === 'super_admin'
                ? parsed.data.contactEmail
                : undefined,
            contactPhone: parsed.data.contactPhone,
            address: parsed.data.address,
            country: parsed.data.country,
            stateName: parsed.data.stateName,
            lgaName: parsed.data.lgaName,
            organizationType: parsed.data.organizationType,
            subscriptionReference:
              principal.platformRole === 'super_admin'
                ? parsed.data.subscriptionReference
                : undefined,
            orgPrefix:
              principal.platformRole === 'super_admin'
                ? parsed.data.orgPrefix
                : undefined,
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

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
    '/organizations/:organizationId/work-lga',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const parsed = UpdateOrganizationWorkLgaSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid Nigerian Work LGA selection is required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let result;
        try {
          result = await updateOrganizationWorkLga({
            organizationId: orgIdNum,
            assignedWorkLgaCode: parsed.data.assignedWorkLgaCode,
            requireBoundaryConfigured: parsed.data.requireBoundaryConfigured,
            actorUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'organization.work_lga_updated',
          result: 'success',
          targetType: 'organization',
          targetId: String(orgIdNum),
          details: {
            previousWorkLgaCode: result.previousWorkLgaCode,
            assignedWorkLgaCode: result.organization.assignedWorkLgaCode ?? null,
            assignedWorkStateName:
              result.organization.assignedWorkStateName ?? null,
            assignedWorkLgaName:
              result.organization.assignedWorkLgaName ?? null,
            geofenceConfigured: result.geofenceConfigured,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'attendance.work_lga_assigned',
          result: 'success',
          targetType: 'organization',
          targetId: String(orgIdNum),
          details: {
            assignedWorkLgaCode: result.organization.assignedWorkLgaCode ?? null,
            geofenceConfigured: result.geofenceConfigured,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/organizations/:organizationId/email-correction',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const parsed = EmailCorrectionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid correction email and audit reason are required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let correction;
        try {
          correction = await correctOrganizationEmailIdentity({
            organizationId: orgIdNum,
            newEmail: parsed.data.newEmail,
            syncPrimaryAdminEmail: parsed.data.syncPrimaryAdminEmail,
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'organization.email_corrected',
          result: 'success',
          targetType: 'organization',
          targetId: String(orgIdNum),
          details: {
            previousEmail: correction.previousEmail,
            newEmail: correction.newEmail,
            primaryAdminSynced: correction.primaryAdminSynced,
            reason: parsed.data.reason,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, correction);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/organizations/:organizationId/delete-impact',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const impact = await getOrganizationDeleteImpact(orgIdNum);
        if (!impact) {
          throw new NotFoundError('Organization workspace was not found.');
        }

        return sendSuccess(req, res, impact);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/organizations/:organizationId/reset-admin-credentials',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const parsed = ResetOrgAdminCredentialsSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid password reset payload.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let result;
        try {
          result = await resetOrganizationPrimaryAdminCredentials({
            organizationId: orgIdNum,
            mode: parsed.data.mode,
            newPassword: parsed.data.newPassword ?? null,
            actorUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'organization.admin_credentials_reset',
          result: 'success',
          targetType: 'user',
          targetId: result.primaryAdmin.userId,
          details: {
            resetMode: result.mode,
            revokedSessions: result.revokedSessions,
            orgUid: result.orgUid,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/organizations/:organizationId',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgIdNum = Number(req.params.organizationId);
        if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
          throw new ValidationError('Invalid organization identifier.');
        }

        const parsed = DeleteOrganizationSchema.safeParse({
          mode:
            typeof req.body?.mode === 'string'
              ? req.body.mode
              : typeof req.query.mode === 'string'
                ? req.query.mode
                : 'delete',
          force:
            req.body?.force === true || req.query.force === 'true',
          reason:
            typeof req.body?.reason === 'string'
              ? req.body.reason
              : typeof req.query.reason === 'string'
                ? req.query.reason
                : undefined,
        });

        if (!parsed.success) {
          throw new ValidationError(
            'Invalid organization deletion or archival request.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let outcome;
        try {
          outcome = await deleteOrArchiveOrganization({
            organizationId: orgIdNum,
            mode: parsed.data.mode,
            force: parsed.data.force,
            reason: parsed.data.reason ?? null,
            actorUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action:
            outcome.outcome === 'deleted'
              ? 'organization.deleted'
              : 'organization.archived',
          result: 'success',
          targetType: 'organization',
          targetId: String(orgIdNum),
          details: {
            orgUid: outcome.organization.orgUid ?? null,
            outcome: outcome.outcome,
            force: parsed.data.force,
            reason: parsed.data.reason ?? null,
            protectedRecordCount: outcome.impact.protectedRecordCount,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, outcome);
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
    requireActiveSubscriptionForTeamAdmin('org_profile.update'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const bodyObj =
          req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

        if ('orgUid' in bodyObj) {
          throw new ValidationError(
            'Organization UID is permanent and cannot be modified.',
          );
        }

        if (
          principal.platformRole !== 'super_admin' &&
          ('status' in bodyObj ||
            'code' in bodyObj ||
            'slug' in bodyObj ||
            'orgPrefix' in bodyObj ||
            'contactEmail' in bodyObj ||
            'assignedWorkLgaCode' in bodyObj ||
            'assignedWorkStateName' in bodyObj ||
            'assignedWorkLgaName' in bodyObj ||
            'geofenceConfigured' in bodyObj ||
            'subscriptionTier' in bodyObj ||
            'subscriptionStatus' in bodyObj ||
            'seatLimit' in bodyObj ||
            'subscriptionReference' in bodyObj)
        ) {
          throw new AuthorizationError(
            'Only Super Admins can modify organization UID, login email, Work LGA geofence, lifecycle status, or subscription references.',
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
        let updated;
        try {
          updated = await updateOrganizationDetails({
            organizationId: orgId,
            name: parsed.data.name,
            contactEmail:
              principal.platformRole === 'super_admin'
                ? parsed.data.contactEmail
                : undefined,
            contactPhone: parsed.data.contactPhone,
            address: parsed.data.address,
            country: parsed.data.country,
            stateName: parsed.data.stateName,
            lgaName: parsed.data.lgaName,
            organizationType: parsed.data.organizationType,
            subscriptionReference:
              principal.platformRole === 'super_admin'
                ? parsed.data.subscriptionReference
                : undefined,
          });
        } catch (domainErr) {
          mapOrganizationDomainError(domainErr);
        }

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

        await notifyOrganizationAdminsEvent({
          organizationId: orgId,
          category: 'organization',
          referenceType: 'organization',
          referenceId: updated.id,
          targetView: 'org_profile',
          eventType: 'org.updated',
          title: 'Organization profile updated',
          message: `Organization profile details were updated (${Object.keys(parsed.data).join(', ') || 'contact info'}).`,
          dedupePrefix: `org_upd:${orgId}:${Date.now()}`,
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
    requireActiveSubscriptionForTeamAdmin('org_settings.update'),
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

        await notifyOrganizationAdminsEvent({
          organizationId: orgId,
          category: 'organization',
          referenceType: 'organization_settings',
          referenceId: String(orgId),
          targetView: 'org_profile',
          eventType: 'org.updated',
          title: 'Organization workspace settings updated',
          message: `Workspace settings were updated (${Object.keys(parsed.data).join(', ') || 'configuration'}).`,
          dedupePrefix: `org_set:${orgId}:${Date.now()}`,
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

  // --- Module 006: File Storage & Export Engine ---
  router.use(createStorageAndExportRouter());

  // --- Module 007: M2 Validation Engine ---
  router.use(createValidationRouter());

  // --- Module 008: M2 Collect Engine ---
  router.use(createCollectRouter());

  // --- Geo-Biometric Security Verification Enhancement ---
  router.use(createVerificationRouter());

  // --- Module 009: M2 Analysis Engine ---
  router.use(createAnalysisRouter());

  // --- Module 010: Dashboard & Reporting Engine ---
  router.use(createReportingRouter());

  // --- Module 011: Offline Synchronization & Background Jobs Engine ---
  router.use(createSyncJobsRouter());

  // --- Personnel Credentials & Protected Bank Details ---
  router.use(createPersonnelRouter());

  // --- Payroll Module (Team Admin roster & export; Super Admin module updates only) ---
  router.use(createPayrollRouter());

  // --- Independent Attendance & GPS Module ---
  router.use(createAttendanceGpsRouter());

  // --- M2 Skin: Global Application Theme Engine ---
  router.use(createM2SkinRouter());

  // --- Module 012: Security, Audit & Monitoring Engine ---
  router.use(createSecurityRouter());

  // --- Module 013: M2 Alpha Support Background Services ---
  router.use(createAlphaRouter());

  // --- M2R-SUBSCRIPTION-TERMS-018: Terms & Conditions & Consent ---
  router.use(createTermsRouter());

  // --- M2R-MANUAL-SUBSCRIPTION-019: Manual Subscription Renewal & Change Plan Requests ---
  router.use(createSubscriptionRequestRouter());

  return router;
}
