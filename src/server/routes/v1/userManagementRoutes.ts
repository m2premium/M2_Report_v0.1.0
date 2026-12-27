import { Router } from 'express';
import { z } from 'zod';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import {
  UserDomainError,
  acceptUserInvitation,
  addUserDirectlyToOrganization,
  adminResetUserPasswordDirect,
  createUserInvitation,
  getAllowedPermissionsForMemberRole,
  getDefaultPermissionsForMemberRole,
  getMemberEffectivePermissions,
  getMemberEmailInOrganization,
  getOrgUsersDashboardSummary,
  getPlatformUserStatistics,
  listOrganizationInvitations,
  listOrganizationMembersAdvanced,
  provisionTeamAdminAccount,
  resendUserInvitation,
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
  type RegistrationNotificationStatus,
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
  requireActiveSubscriptionForTeamAdmin,
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import { extractTrustedClientIp } from '../../services/securityUtils.ts';
import {
  listRegistrationNotifications,
  retryRegistrationNotificationDelivery,
} from '../../services/registrationNotificationService.ts';
import {
  getCentralUpdateCompatibilityStatus,
  installVerifiedModuleUpdate,
  rollbackModuleUpdate,
} from '../../services/updateEngine.ts';
import { generateAvailableMemberUid } from '../../services/uidService.ts';
import {
  UserRegistrationDomainError,
  approveUserRegistrationRequest,
  createStaffRegistrationLink,
  getRegistrationRequestDetail,
  getStaffRegistrationLinkDetail,
  listRegistrationRequests,
  listStaffRegistrationLinks,
  regenerateStaffRegistrationLink,
  rejectUserRegistrationRequest,
  resolvePublicRegistrationTarget,
  retryUserRegistrationEmail,
  revokeStaffRegistrationLink,
  submitUserRegistrationRequest,
} from '../../services/userRegistrationService.ts';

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

const DirectCreateUserSchema = z
  .object({
    loginId: z
      .string()
      .trim()
      .min(3, 'Login ID must be at least 3 characters.')
      .max(64)
      .regex(
        /^[a-zA-Z0-9._@-]+$/,
        'Login ID may contain letters, numbers, dots, underscores, @, or hyphens.',
      )
      .optional()
      .nullable(),
    email: z
      .string()
      .trim()
      .email('Please enter a valid email address.')
      .optional()
      .nullable(),
    displayName: z.string().trim().min(2).max(80).optional().nullable(),
    password: z.string().max(128).optional().nullable(),
    issueTemporaryPassword: z.boolean().default(false),
    sendActivationInvite: z.boolean().default(false),
    emergencyCredentials: z.boolean().default(false),
    memberRole: MemberRoleEnum.default('org_user'),
    initialPermissions: z.array(z.string().trim().min(3)).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.emergencyCredentials) {
      if (!val.loginId || val.loginId.trim().length < 3) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Generate or enter an Emergency Unique ID for direct registration.',
          path: ['loginId'],
        });
      }
      if (val.sendActivationInvite) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Emergency direct registration does not use an activation link.',
          path: ['sendActivationInvite'],
        });
      }
      const pwd = val.password ?? '';
      if (pwd.length < 10) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Emergency password must be at least 10 characters.',
          path: ['password'],
        });
      }
      return;
    }
    if (val.sendActivationInvite && !val.email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A valid email address is required for activation link onboarding.',
        path: ['email'],
      });
    } else if (!val.email && !val.loginId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide a Login ID or email address.',
        path: ['email'],
      });
    }
    const pwd = val.password ?? '';
    if (pwd.length > 0 && pwd.length < 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must be at least 10 characters.',
        path: ['password'],
      });
    } else if (!pwd && !val.issueTemporaryPassword && !val.sendActivationInvite) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must be at least 10 characters.',
        path: ['password'],
      });
    }
  });

const UpdateOrgMemberSchema = z
  .object({
    loginId: z
      .string()
      .trim()
      .min(3, 'Login ID must be at least 3 characters.')
      .max(64)
      .regex(
        /^[a-zA-Z0-9._@-]+$/,
        'Login ID may contain letters, numbers, dots, underscores, @, or hyphens.',
      )
      .optional()
      .nullable(),
    email: z.string().trim().email('Please enter a valid email address.').optional(),
    assignedUid: z
      .string()
      .trim()
      .min(3, 'Assigned UID must be at least 3 characters.')
      .max(64)
      .regex(
        /^[a-zA-Z0-9._-]+$/,
        'Assigned UID may contain letters, numbers, dots, underscores, or hyphens.',
      )
      .optional()
      .nullable(),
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

const ProvisionTeamAdminSchema = z
  .object({
    organizationId: z.coerce.number().int().positive(),
    loginId: z
      .string()
      .trim()
      .min(3, 'Login ID must be at least 3 characters.')
      .max(64)
      .regex(
        /^[a-zA-Z0-9._@-]+$/,
        'Login ID may contain letters, numbers, dots, underscores, @, or hyphens.',
      )
      .optional()
      .nullable(),
    email: z
      .string()
      .trim()
      .email('Please enter a valid email address.')
      .optional()
      .nullable(),
    displayName: z.string().trim().min(2).max(80).optional().nullable(),
    password: z.string().max(128).optional().nullable(),
    issueTemporaryPassword: z.boolean().default(false),
    sendActivationInvite: z.boolean().default(false),
    makePrimaryAdmin: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.sendActivationInvite && !val.email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A valid email address is required for activation link onboarding.',
        path: ['email'],
      });
    } else if (!val.loginId && !val.email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide a Login ID or email address.',
        path: ['loginId'],
      });
    }
    const pwd = val.password ?? '';
    if (pwd.length > 0 && pwd.length < 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must be at least 10 characters.',
        path: ['password'],
      });
    } else if (!pwd && !val.issueTemporaryPassword && !val.sendActivationInvite) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must be at least 10 characters.',
        path: ['password'],
      });
    }
  });

const AdminDirectPasswordResetSchema = z
  .object({
    newPassword: z.string().max(128).optional().nullable(),
    issueTemporaryPassword: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    const pwd = val.newPassword ?? '';
    if (pwd.length > 0 && pwd.length < 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must be at least 10 characters.',
        path: ['newPassword'],
      });
    } else if (!pwd && !val.issueTemporaryPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must be at least 10 characters.',
        path: ['newPassword'],
      });
    }
  });

const ResendInvitationSchema = z.object({
  expiresInHours: z.coerce.number().int().min(1).max(168).default(72),
});

const NotificationStatusEnum = z.enum([
  'PENDING',
  'PROCESSING',
  'SENT',
  'FAILED',
  'EXPIRED',
  'COMPLETED',
]);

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
      err.reason === 'LOGIN_ID_ALREADY_EXISTS' ||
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
      err.reason === 'SUBSCRIPTION_FEATURE_DISABLED' ||
      err.reason === 'CANNOT_DISABLE_SELF' ||
      err.reason === 'CANNOT_SUSPEND_PRIMARY_ADMIN' ||
      err.reason === 'ORG_SUSPENDED'
    ) {
      throw new AuthorizationError(err.message);
    }
    throw new ValidationError(err.message);
  }
  throw err;
}

const RegistrationRequestStatusEnum = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
]);

const PublicSubmitUserRegistrationSchema = z
  .object({
    token: z.string().trim().min(16).max(256).optional().nullable(),
    org: z
      .string()
      .trim()
      .min(2, 'Valid organization registration link or code is required.')
      .max(80)
      .optional()
      .nullable(),
    fullName: z
      .string()
      .trim()
      .min(2, 'Full Name must be at least 2 characters.')
      .max(80),
    email: z
      .string()
      .trim()
      .email('Please enter a valid Email Address.')
      .max(254),
    phoneNumber: z
      .string()
      .trim()
      .min(7, 'Please enter a valid Phone Number.')
      .max(32),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.token && !val.org) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A valid registration link token or organization code is required.',
        path: ['org'],
      });
    }
  });

const CreateStaffRegistrationLinkSchema = z
  .object({
    description: z.string().trim().max(200).optional().nullable(),
    expiresAt: z.string().trim().max(64).optional().nullable(),
    maxRegistrations: z.coerce
      .number()
      .int()
      .min(1, 'Maximum registrations must be at least 1.')
      .max(10000, 'Maximum registrations cannot exceed 10,000.')
      .optional()
      .nullable(),
  })
  .strict();

const RegenerateStaffRegistrationLinkSchema = z
  .object({
    description: z.string().trim().max(200).optional().nullable(),
    expiresAt: z.string().trim().max(64).optional().nullable(),
    maxRegistrations: z.coerce
      .number()
      .int()
      .min(1)
      .max(10000)
      .optional()
      .nullable(),
  })
  .strict();

const ListRegistrationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
  status: RegistrationRequestStatusEnum.optional(),
  q: z.string().trim().max(100).optional(),
});

const AdminListRegistrationsQuerySchema = ListRegistrationsQuerySchema.extend({
  organizationId: z.coerce.number().int().positive().optional(),
});

const RejectUserRegistrationSchema = z.object({
  reason: z.string().trim().max(300).optional().nullable(),
});

function mapUserRegistrationDomainError(err: unknown): never {
  if (err instanceof UserRegistrationDomainError) {
    if (
      err.reason === 'ORG_NOT_FOUND' ||
      err.reason === 'REQUEST_NOT_FOUND' ||
      err.reason === 'LINK_NOT_FOUND'
    ) {
      throw new NotFoundError(err.message);
    }
    if (
      err.reason === 'ORG_NOT_ACTIVE' ||
      err.reason === 'LINK_EXPIRED' ||
      err.reason === 'LINK_REVOKED' ||
      err.reason === 'LINK_INACTIVE'
    ) {
      throw new AuthorizationError(err.message);
    }
    if (
      err.reason === 'DUPLICATE_PENDING_REQUEST' ||
      err.reason === 'CONFLICTING_ACCOUNT' ||
      err.reason === 'ALREADY_PROCESSED' ||
      err.reason === 'CANNOT_RETRY_UNAPPROVED' ||
      err.reason === 'LINK_LIMIT_REACHED'
    ) {
      throw new ConflictError(err.message);
    }
    throw new ValidationError(err.message);
  }
  return mapUserDomainError(err);
}

const extractClientIp = extractTrustedClientIp;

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

  // --- Public Self-Registration Request Endpoints (Module 006) ---

  router.get('/auth/user-registration/organization', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = options.inviteLimiter.consume(`user-reg-org:${clientIp}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const tokenParam =
        typeof req.query.token === 'string' ? req.query.token.trim() : '';
      const orgParam =
        typeof req.query.org === 'string' ? req.query.org.trim() : '';

      if (!tokenParam && (orgParam.length < 2 || orgParam.length > 80)) {
        throw new ValidationError(
          'A valid staff registration link token or organization code is required.',
        );
      }

      let organization;
      try {
        organization = await resolvePublicRegistrationTarget({
          token: tokenParam || null,
          org: orgParam || null,
        });
      } catch (domainErr) {
        mapUserRegistrationDomainError(domainErr);
      }

      return sendSuccess(req, res, { organization });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/user-registration', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = options.inviteLimiter.consume(
        `user-reg-submit:${clientIp}`,
      );
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const parsed = PublicSubmitUserRegistrationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please verify your full name, email address, phone number, and staff registration link.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      let registration;
      try {
        registration = await submitUserRegistrationRequest({
          token: parsed.data.token ?? null,
          orgIdentifier: parsed.data.org ?? null,
          fullName: parsed.data.fullName,
          email: parsed.data.email,
          phoneNumber: parsed.data.phoneNumber,
          ipAddress: clientIp,
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });
      } catch (domainErr) {
        mapUserRegistrationDomainError(domainErr);
      }

      return sendSuccess(req, res, { registration }, 201);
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
    '/org/notifications/registration/:notificationId/resend',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const notificationId = Number(req.params.notificationId);
        if (!Number.isInteger(notificationId) || notificationId <= 0) {
          throw new ValidationError('Invalid notification identifier.');
        }

        const retried = await retryRegistrationNotificationDelivery({
          notificationId,
          organizationId: Number(req.tenantContext!.organizationId),
        });

        if (!retried) {
          throw new NotFoundError(
            'Registration notification record was not found for this organization.',
          );
        }

        return sendSuccess(req, res, { notification: retried });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/users/generate-uid',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        const modeRaw = String(req.query.mode ?? 'emergency').toLowerCase();
        const mode = modeRaw === 'sequential' ? 'sequential' : 'emergency';
        const generated = await generateAvailableMemberUid({
          organizationId: Number(tenant.organizationId),
          mode,
        });
        return sendSuccess(req, res, generated);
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
    requireActiveSubscriptionForTeamAdmin('user_create'),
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

        if (
          tenant.effectiveRole !== 'super_admin' &&
          parsed.data.memberRole !== 'org_user'
        ) {
          throw new AuthorizationError(
            'Team Admins can only create User accounts within their organization.',
          );
        }

        let created;
        try {
          created = await addUserDirectlyToOrganization({
            organizationId: Number(tenant.organizationId),
            loginId: parsed.data.loginId ?? null,
            email: parsed.data.email ?? null,
            displayName: parsed.data.displayName ?? null,
            password: parsed.data.password ?? null,
            issueTemporaryPassword: parsed.data.issueTemporaryPassword,
            sendActivationInvite: parsed.data.sendActivationInvite,
            emergencyCredentials: parsed.data.emergencyCredentials,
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
    requireActiveSubscriptionForTeamAdmin('user_manage'),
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

        if (
          tenant.effectiveRole !== 'super_admin' &&
          parsed.data.memberRole &&
          parsed.data.memberRole !== 'org_user'
        ) {
          throw new AuthorizationError(
            'Team Admins cannot promote accounts to Team Admin.',
          );
        }

        let updated;
        try {
          updated = await updateOrgMemberDetailsAndStatus({
            organizationId: Number(tenant.organizationId),
            targetUserId,
            loginId: parsed.data.loginId,
            email: parsed.data.email,
            assignedUid: parsed.data.assignedUid,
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
    requireActiveSubscriptionForTeamAdmin('user_password_reset'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const orgId = Number(tenant.organizationId);

        const bodyObj =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};

        if (
          ('newPassword' in bodyObj &&
            bodyObj.newPassword !== undefined &&
            bodyObj.newPassword !== '') ||
          bodyObj.issueTemporaryPassword === true
        ) {
          const parsedDirect = AdminDirectPasswordResetSchema.safeParse(req.body);
          if (!parsedDirect.success) {
            throw new ValidationError(
              'Please provide a strong password (at least 10 characters) or issue a temporary password.',
              parsedDirect.error.issues.map((issue) => ({
                field: issue.path.join('.'),
                message: issue.message,
              })),
            );
          }

          let directResult;
          try {
            directResult = await adminResetUserPasswordDirect({
              targetUserId,
              newPassword: parsedDirect.data.newPassword ?? null,
              issueTemporaryPassword: parsedDirect.data.issueTemporaryPassword,
              actorUserId: Number(principal.userId),
              actorRole: tenant.effectiveRole,
              organizationId: orgId,
              requestId: req.requestId,
            });
          } catch (domainErr) {
            mapUserDomainError(domainErr);
          }

          return sendSuccess(req, res, directResult);
        }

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
            'Team Admins cannot reset passwords for Super Admins.',
          );
        }

        if (tenant.effectiveRole !== 'super_admin') {
          const memberDetails = await getMemberEffectivePermissions({
            organizationId: orgId,
            userId: targetUserId,
          }).catch(() => null);
          if (memberDetails?.memberRole === 'org_admin') {
            throw new AuthorizationError(
              'Team Admins can only reset passwords for User accounts.',
            );
          }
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
    requireActiveSubscriptionForTeamAdmin('user_permissions_manage'),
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
    requireActiveSubscriptionForTeamAdmin('invite_create'),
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

        if (
          tenant.effectiveRole !== 'super_admin' &&
          parsed.data.invitedRole !== 'org_user'
        ) {
          throw new AuthorizationError(
            'Team Admins can only invite User accounts.',
          );
        }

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
    requireActiveSubscriptionForTeamAdmin('invite_revoke'),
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

  router.post(
    '/org/invites/:invitationId/resend',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:invites:manage'),
    requireActiveSubscriptionForTeamAdmin('invite_resend'),
    async (req, res, next) => {
      try {
        const clientIp = extractClientIp(req) ?? 'unknown';
        const limitCheck = options.inviteLimiter.consume(
          `invite-resend:${clientIp}:${req.tenantContext!.organizationId}`,
        );
        if (!limitCheck.allowed) {
          throw new RateLimitError(limitCheck.retryAfterSeconds);
        }

        const invitationId = Number(req.params.invitationId);
        if (!Number.isInteger(invitationId) || invitationId <= 0) {
          throw new ValidationError('Invalid invitation identifier.');
        }

        const parsed = ResendInvitationSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid expiration window for invitation resend.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let resent;
        try {
          resent = await resendUserInvitation({
            organizationId: Number(tenant.organizationId),
            invitationId,
            expiresInHours: parsed.data.expiresInHours,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, resent);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/notifications/registration',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const statusParam =
          typeof req.query.status === 'string' && req.query.status.trim()
            ? NotificationStatusEnum.safeParse(req.query.status.trim())
            : null;
        if (statusParam && !statusParam.success) {
          throw new ValidationError('Invalid notification status filter.');
        }

        const result = await listRegistrationNotifications({
          organizationId: Number(req.tenantContext!.organizationId),
          status: statusParam?.success
            ? (statusParam.data as RegistrationNotificationStatus)
            : undefined,
        });

        return sendSuccess(req, res, result);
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

  router.post(
    '/admin/team-admins',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const parsed = ProvisionTeamAdminSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please provide a valid organization, Login ID, and strong password.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        let provisioned;
        try {
          provisioned = await provisionTeamAdminAccount({
            organizationId: parsed.data.organizationId,
            loginId: parsed.data.loginId ?? null,
            email: parsed.data.email ?? null,
            displayName: parsed.data.displayName ?? null,
            password: parsed.data.password ?? null,
            issueTemporaryPassword: parsed.data.issueTemporaryPassword,
            sendActivationInvite: parsed.data.sendActivationInvite,
            makePrimaryAdmin: parsed.data.makePrimaryAdmin,
            actorUserId: Number(req.principal!.userId),
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, provisioned, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/users/:userId/reset-password',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const parsed = AdminDirectPasswordResetSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please provide a strong password (at least 10 characters) or issue a temporary password.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        let result;
        try {
          result = await adminResetUserPasswordDirect({
            targetUserId,
            newPassword: parsed.data.newPassword ?? null,
            issueTemporaryPassword: parsed.data.issueTemporaryPassword,
            actorUserId: Number(req.principal!.userId),
            actorRole: 'super_admin',
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserDomainError(domainErr);
        }

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admin/notifications/registration',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const orgParam =
          typeof req.query.organizationId === 'string' &&
          req.query.organizationId.trim()
            ? Number(req.query.organizationId.trim())
            : undefined;
        if (orgParam !== undefined && (!Number.isInteger(orgParam) || orgParam <= 0)) {
          throw new ValidationError('Invalid organizationId filter.');
        }

        const statusParam =
          typeof req.query.status === 'string' && req.query.status.trim()
            ? NotificationStatusEnum.safeParse(req.query.status.trim())
            : null;
        if (statusParam && !statusParam.success) {
          throw new ValidationError('Invalid notification status filter.');
        }

        const result = await listRegistrationNotifications({
          organizationId: orgParam ?? null,
          status: statusParam?.success
            ? (statusParam.data as RegistrationNotificationStatus)
            : undefined,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/notifications/registration/:notificationId/resend',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const notificationId = Number(req.params.notificationId);
        if (!Number.isInteger(notificationId) || notificationId <= 0) {
          throw new ValidationError('Invalid notification identifier.');
        }

        const retried = await retryRegistrationNotificationDelivery({
          notificationId,
        });

        if (!retried) {
          throw new NotFoundError('Registration notification record was not found.');
        }

        return sendSuccess(req, res, { notification: retried });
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

  // --- Organization User Registration Approval Workflow (Module 006) ---

  router.get(
    '/org/registrations',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const parsed = ListRegistrationsQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid registration filter parameters.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const result = await listRegistrationRequests({
          organizationId: Number(req.tenantContext!.organizationId),
          status: parsed.data.status,
          search: parsed.data.q,
          page: parsed.data.page,
          limit: parsed.data.limit,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/registrations/:requestId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const requestId = Number(req.params.requestId);
        if (!Number.isInteger(requestId) || requestId <= 0) {
          throw new ValidationError('Invalid registration request identifier.');
        }

        let registration;
        try {
          registration = await getRegistrationRequestDetail({
            organizationId: Number(req.tenantContext!.organizationId),
            requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, { request: registration });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/registrations/:requestId/approve',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    requireActiveSubscriptionForTeamAdmin('registration_approve'),
    async (req, res, next) => {
      try {
        const requestId = Number(req.params.requestId);
        if (!Number.isInteger(requestId) || requestId <= 0) {
          throw new ValidationError('Invalid registration request identifier.');
        }

        let approved;
        try {
          approved = await approveUserRegistrationRequest({
            organizationId: Number(req.tenantContext!.organizationId),
            requestId,
            actorUserId: Number(req.principal!.userId),
            actorRole: req.principal!.platformRole,
            requestIdHeader: req.requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, approved, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/registrations/:requestId/reject',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    requireActiveSubscriptionForTeamAdmin('registration_reject'),
    async (req, res, next) => {
      try {
        const requestId = Number(req.params.requestId);
        if (!Number.isInteger(requestId) || requestId <= 0) {
          throw new ValidationError('Invalid registration request identifier.');
        }

        const parsed = RejectUserRegistrationSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid rejection details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        let rejected;
        try {
          rejected = await rejectUserRegistrationRequest({
            organizationId: Number(req.tenantContext!.organizationId),
            requestId,
            reason: parsed.data.reason ?? null,
            actorUserId: Number(req.principal!.userId),
            actorRole: req.principal!.platformRole,
            requestIdHeader: req.requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, { request: rejected });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/registrations/:requestId/retry-email',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const requestId = Number(req.params.requestId);
        if (!Number.isInteger(requestId) || requestId <= 0) {
          throw new ValidationError('Invalid registration request identifier.');
        }

        let retried;
        try {
          retried = await retryUserRegistrationEmail({
            organizationId: Number(req.tenantContext!.organizationId),
            requestId,
            actorUserId: Number(req.principal!.userId),
            actorRole: req.principal!.platformRole,
            requestIdHeader: req.requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, retried);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admin/registrations',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const parsed = AdminListRegistrationsQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid registration filter parameters.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const result = await listRegistrationRequests({
          organizationId: parsed.data.organizationId,
          status: parsed.data.status,
          search: parsed.data.q,
          page: parsed.data.page,
          limit: parsed.data.limit,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Staff Registration Link Management (Module 007) ---

  router.get(
    '/org/registration-links',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const items = await listStaffRegistrationLinks({
          organizationId: Number(req.tenantContext!.organizationId),
        });
        return sendSuccess(req, res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/registration-links',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:invites:manage'),
    requireActiveSubscriptionForTeamAdmin('registration_link_create'),
    async (req, res, next) => {
      try {
        const parsed = CreateStaffRegistrationLinkSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid registration link options.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        let link;
        try {
          link = await createStaffRegistrationLink({
            organizationId: Number(req.tenantContext!.organizationId),
            actorUserId: Number(req.principal!.userId),
            actorRole: req.principal!.platformRole,
            description: parsed.data.description ?? null,
            expiresAt: parsed.data.expiresAt ?? null,
            maxRegistrations: parsed.data.maxRegistrations ?? null,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, { link }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/registration-links/:linkId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const linkId = Number(req.params.linkId);
        if (!Number.isInteger(linkId) || linkId <= 0) {
          throw new ValidationError('Invalid registration link identifier.');
        }

        let detail;
        try {
          detail = await getStaffRegistrationLinkDetail({
            organizationId: Number(req.tenantContext!.organizationId),
            linkId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, detail);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/registration-links/:linkId/revoke',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:invites:manage'),
    requireActiveSubscriptionForTeamAdmin('registration_link_revoke'),
    async (req, res, next) => {
      try {
        const linkId = Number(req.params.linkId);
        if (!Number.isInteger(linkId) || linkId <= 0) {
          throw new ValidationError('Invalid registration link identifier.');
        }

        let link;
        try {
          link = await revokeStaffRegistrationLink({
            organizationId: Number(req.tenantContext!.organizationId),
            linkId,
            actorUserId: Number(req.principal!.userId),
            actorRole: req.principal!.platformRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, { link });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/registration-links/:linkId/regenerate',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:invites:manage'),
    requireActiveSubscriptionForTeamAdmin('registration_link_regenerate'),
    async (req, res, next) => {
      try {
        const linkId = Number(req.params.linkId);
        if (!Number.isInteger(linkId) || linkId <= 0) {
          throw new ValidationError('Invalid registration link identifier.');
        }

        const parsed = RegenerateStaffRegistrationLinkSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid registration link regeneration options.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        let result;
        try {
          result = await regenerateStaffRegistrationLink({
            organizationId: Number(req.tenantContext!.organizationId),
            linkId,
            actorUserId: Number(req.principal!.userId),
            actorRole: req.principal!.platformRole,
            description: parsed.data.description,
            expiresAt: parsed.data.expiresAt,
            maxRegistrations: parsed.data.maxRegistrations,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapUserRegistrationDomainError(domainErr);
        }

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
