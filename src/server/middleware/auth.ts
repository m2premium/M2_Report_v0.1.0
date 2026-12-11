import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { getOrganizationByIdForUser } from '../../db/repositories.ts';
import {
  evaluateMemberModulePermission,
  touchMemberActivity,
} from '../../db/userManagementRepository.ts';
import type {
  AuthenticatedPrincipal,
  ModulePermissionAction,
  ModulePermissionDomain,
  PermissionKey,
  PlatformRole,
  TenantContext,
} from '../../shared/types/tenant.ts';
import { verifyBearerTokenToPrincipal } from '../auth/authService.ts';
import {
  AppError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  PasswordChangeRequiredError,
  ValidationError,
} from '../errors/AppError.ts';
import { createLogger } from '../logging/logger.ts';
import { auditLogger, authorizationService } from '../services/platformServices.ts';
import { assertActiveSubscriptionForOrganization } from '../services/subscriptionService.ts';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      authToken?: string;
      principal?: AuthenticatedPrincipal;
      tenantContext?: TenantContext;
      rawBody?: Buffer;
    }
  }
}

const logger = createLogger('http-middleware');

export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incomingId = req.header('x-request-id');
  const safeId =
    incomingId && /^[a-zA-Z0-9_-]{8,64}$/.test(incomingId)
      ? incomingId
      : crypto.randomUUID();

  req.requestId = safeId;
  res.setHeader('X-Request-Id', safeId);

  const startedAt = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/')) {
      logger.info('API request completed', {
        requestId: safeId,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
        organizationId: req.tenantContext?.organizationId ?? null,
        actorRole: req.principal?.platformRole ?? null,
      });
    }
  });

  next();
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AuthenticationError('Missing Bearer authentication token.');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new AuthenticationError('Empty authentication token.');
    }

    const principal = await verifyBearerTokenToPrincipal({
      token,
      requestId: req.requestId,
    });

    req.authToken = token;
    req.principal = principal;

    const fullPath = `${req.baseUrl ?? ''}${req.path ?? ''}`;
    const isAuthLifecycleRoute =
      fullPath.includes('/auth/') ||
      fullPath.endsWith('/health') ||
      fullPath.endsWith('/meta');

    if (principal.mustChangePassword && !isAuthLifecycleRoute) {
      throw new PasswordChangeRequiredError();
    }

    next();
  } catch (err) {
    if (err instanceof AppError) {
      next(err);
      return;
    }
    next(
      new AppError(
        'Authentication verification unavailable.',
        503,
        'DATABASE_UNAVAILABLE',
        undefined,
        { cause: err },
      ),
    );
  }
}

export function resolveTenantContext(options: {
  required: boolean;
  requireActive?: boolean;
}) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const principal = req.principal;
      if (!principal) {
        throw new AuthenticationError();
      }

      const rawOrgId =
        req.params.organizationId ?? req.header('x-organization-id') ?? '';
      const trimmed = rawOrgId.trim();

      if (!trimmed) {
        if (options.required) {
          throw new ValidationError(
            'An active organization identifier (X-Organization-Id) is required.',
          );
        }
        next();
        return;
      }

      const orgIdNum = Number(trimmed);
      if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
        throw new ValidationError('Invalid organization identifier.');
      }

      const access = await getOrganizationByIdForUser({
        organizationId: orgIdNum,
        userId: Number(principal.userId),
        platformRole: principal.platformRole,
      });

      if (!access) {
        throw new NotFoundError('Organization workspace was not found.');
      }

      if (!access.authorized) {
        await recordOrganizationAuditEvent({
          organizationId: orgIdNum,
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          action: 'authorization.denied',
          result: 'denied',
          targetType: 'organization',
          targetId: String(orgIdNum),
          details: { path: req.path, method: req.method, reason: 'cross_tenant_access_blocked' },
          requestId: req.requestId,
        }).catch(() => undefined);

        throw new AuthorizationError(
          'You do not have access to the requested organization.',
        );
      }

      if (principal.platformRole !== 'super_admin') {
        const status = access.organization.status;
        if (status === 'SUSPENDED' || status === 'CLOSED') {
          await recordOrganizationAuditEvent({
            organizationId: orgIdNum,
            actorUserId: Number(principal.userId),
            actorRole: principal.platformRole,
            action: 'authorization.denied',
            result: 'denied',
            targetType: 'organization',
            targetId: String(orgIdNum),
            details: { path: req.path, method: req.method, orgStatus: status },
            requestId: req.requestId,
          }).catch(() => undefined);

          throw new AuthorizationError(
            `This organization workspace is currently ${status.toLowerCase()} and cannot be accessed.`,
          );
        }

        if (options.requireActive && status !== 'ACTIVE') {
          throw new AuthorizationError(
            `This operation requires an ACTIVE organization workspace (current status: ${status}).`,
          );
        }
      }

      const effectiveRole: PlatformRole =
        principal.platformRole === 'super_admin'
          ? 'super_admin'
          : access.membership === 'org_admin'
            ? 'org_admin'
            : 'org_user';

      req.tenantContext = {
        organizationId: access.organization.id,
        organizationCode: access.organization.code,
        organizationSlug: access.organization.slug,
        organizationName: access.organization.name,
        organizationStatus: access.organization.status,
        effectiveRole,
        membershipRole: access.membership,
        verifiedByServer: true,
      };

      if (access.membership) {
        void touchMemberActivity(
          Number(access.organization.id),
          Number(principal.userId),
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePermission(permission: PermissionKey) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const principal = req.principal;
      if (!principal) {
        throw new AuthenticationError();
      }

      const effectiveRole =
        req.tenantContext?.effectiveRole ?? principal.platformRole;
      try {
        authorizationService.assertPermission(effectiveRole, permission);
      } catch (err) {
        void auditLogger
          .record({
            organizationId: req.tenantContext?.organizationId ?? null,
            actorUserId: principal.userId,
            actorRole: effectiveRole,
            action: 'authorization.denied',
            resourceType: 'permission',
            resourceId: permission,
            metadata: { path: req.path, method: req.method },
            requestId: req.requestId,
          })
          .catch(() => undefined);
        throw err;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireModuleAction(
  domain: ModulePermissionDomain,
  action: ModulePermissionAction,
) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const principal = req.principal;
      const tenant = req.tenantContext;
      if (!principal || !tenant) {
        throw new AuthenticationError();
      }

      const allowed = await evaluateMemberModulePermission({
        organizationId: Number(tenant.organizationId),
        userId: Number(principal.userId),
        effectiveRole: tenant.effectiveRole,
        domain,
        action,
      });

      if (!allowed) {
        void auditLogger
          .record({
            organizationId: tenant.organizationId,
            actorUserId: principal.userId,
            actorRole: tenant.effectiveRole,
            action: 'authorization.denied',
            resourceType: 'granular_permission',
            resourceId: `${domain}:${action}`,
            metadata: { path: req.path, method: req.method },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        throw new AuthorizationError(
          `Your organization permissions do not include "${domain}:${action}".`,
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireActiveSubscription(
  requiredFeature?: 'validation' | 'collect' | 'analysis',
) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenant = req.tenantContext;
      if (!tenant) {
        throw new ValidationError(
          'An active organization context is required to verify subscription access.',
        );
      }

      await assertActiveSubscriptionForOrganization(
        Number(tenant.organizationId),
        requiredFeature,
      );
      next();
    } catch (err) {
      next(err);
    }
  };
}
