import { Router } from 'express';
import { z } from 'zod';
import type {
  SecurityAlertCategory,
  SecurityAlertSeverity,
  SecurityAlertStatus,
} from '../../../shared/types/security.ts';
import {
  AuthorizationError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  createPlatformBackupSnapshot,
  listDataRetentionRuns,
  listPlatformBackups,
  runBackupRestoreVerificationTest,
  runDataRetentionCycle,
} from '../../services/backupRetentionService.ts';
import { getSystemHealthOverview } from '../../services/monitoringEngine.ts';
import {
  listSecurityAlertsScoped,
  retrySecurityAlertEmailDispatch,
  transitionSecurityAlertStatus,
} from '../../services/securityAlertService.ts';
import {
  getRoleScopedSecurityOverview,
  listScopedActiveSessions,
  revokeSessionByAdminOrSelf,
  verifyAuditChainIntegrity,
} from '../../services/securityEngine.ts';

const AlertFilterSchema = z.object({
  status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']).optional(),
  severity: z.enum(['INFO', 'WARNING', 'HIGH', 'CRITICAL']).optional(),
  category: z
    .enum([
      'auth',
      'rbac',
      'tenant',
      'job',
      'sync',
      'export',
      'email',
      'storage',
      'database',
      'update',
      'retention',
      'config',
    ])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

const CreateBackupSchema = z.object({
  backupType: z.enum(['MANUAL', 'PRE_UPDATE', 'SCHEDULED']).default('MANUAL'),
  triggerModuleId: z.string().trim().max(64).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});

const RetentionRunSchema = z.object({
  scope: z.enum(['platform', 'organization']).default('organization'),
  dryRun: z.boolean().default(true),
});

const RevokeSessionSchema = z.object({
  reason: z.string().trim().max(200).optional(),
});

function parsePositiveId(raw: string | undefined, label: string): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${label}.`);
  }
  return num;
}

export function createSecurityRouter(): Router {
  const router = Router();

  router.get(
    '/security/overview',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        const overview = await getRoleScopedSecurityOverview({
          principal,
          effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          organizationName: tenant?.organizationName ?? null,
        });

        return sendSuccess(req, res, overview);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/security/health',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'super_admin') {
          const health = await getSystemHealthOverview();
          return sendSuccess(req, res, health);
        }

        if (effectiveRole === 'org_admin') {
          if (!tenant) {
            throw new AuthorizationError(
              'Select an organization to view organization operational health.',
            );
          }
          const integrity = await verifyAuditChainIntegrity({
            organizationId: Number(tenant.organizationId),
            limit: 200,
          });
          return sendSuccess(req, res, {
            scope: 'org_admin',
            organizationId: tenant.organizationId,
            auditIntegrity: integrity,
            checkedAt: new Date().toISOString(),
          });
        }

        throw new AuthorizationError(
          'Only authorized administrators can inspect system health telemetry.',
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/security/audit/integrity',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'org_user') {
          throw new AuthorizationError(
            'Only administrators can run audit integrity verification.',
          );
        }

        if (effectiveRole === 'org_admin' && !tenant) {
          throw new AuthorizationError(
            'Select an organization to verify organization audit integrity.',
          );
        }

        const report = await verifyAuditChainIntegrity({
          organizationId: tenant ? Number(tenant.organizationId) : null,
          limit: 500,
        });

        return sendSuccess(req, res, report);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/security/sessions',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        const sessions = await listScopedActiveSessions({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          organizationId: tenant ? Number(tenant.organizationId) : null,
          currentSessionId: principal.sessionId,
          limit: 50,
        });

        return sendSuccess(req, res, { sessions });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/sessions/:sessionId/revoke',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const sessionId = String(req.params.sessionId ?? '').trim();
        if (!sessionId) {
          throw new ValidationError('Session identifier is required.');
        }

        const parsed = RevokeSessionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid session revocation request.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        const result = await revokeSessionByAdminOrSelf({
          targetSessionId: sessionId,
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          reason: parsed.data.reason,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/security/alerts',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const parsed = AlertFilterSchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid alert filter parameters.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        const alerts = await listSecurityAlertsScoped({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          organizationId: tenant ? Number(tenant.organizationId) : null,
          status: parsed.data.status as SecurityAlertStatus | undefined,
          severity: parsed.data.severity as SecurityAlertSeverity | undefined,
          category: parsed.data.category as SecurityAlertCategory | undefined,
          limit: parsed.data.limit,
        });

        return sendSuccess(req, res, { alerts });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/alerts/:alertId/acknowledge',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const alertId = parsePositiveId(req.params.alertId, 'alert identifier');
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'org_user') {
          throw new AuthorizationError(
            'Only administrators can acknowledge security alerts.',
          );
        }

        const updated = await transitionSecurityAlertStatus({
          alertId,
          targetStatus: 'ACKNOWLEDGED',
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/alerts/:alertId/resolve',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const alertId = parsePositiveId(req.params.alertId, 'alert identifier');
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'org_user') {
          throw new AuthorizationError(
            'Only administrators can resolve security alerts.',
          );
        }

        const updated = await transitionSecurityAlertStatus({
          alertId,
          targetStatus: 'RESOLVED',
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/alerts/:alertId/retry-email',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const alertId = parsePositiveId(req.params.alertId, 'alert identifier');
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'org_user') {
          throw new AuthorizationError(
            'Only administrators can dispatch alert notifications.',
          );
        }

        const outcome = await retrySecurityAlertEmailDispatch({
          alertId,
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, outcome);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/security/backups',
    requireAuth,
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const backups = await listPlatformBackups(25);
        return sendSuccess(req, res, { backups });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/backups',
    requireAuth,
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const parsed = CreateBackupSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid backup snapshot parameters.');
        }

        const principal = req.principal!;
        const backup = await createPlatformBackupSnapshot({
          backupType: parsed.data.backupType,
          triggerModuleId: parsed.data.triggerModuleId ?? null,
          triggeredByUserId: Number(principal.userId),
          notes: parsed.data.notes ?? 'Manual verification snapshot',
          requestId: req.requestId,
        });

        return sendSuccess(req, res, backup, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/backups/:backupId/verify-restore',
    requireAuth,
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const backupId = parsePositiveId(
          req.params.backupId,
          'backup identifier',
        );
        const principal = req.principal!;
        const verified = await runBackupRestoreVerificationTest({
          backupId,
          actorUserId: Number(principal.userId),
          requestId: req.requestId,
        });
        return sendSuccess(req, res, verified);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/security/retention',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'org_user') {
          throw new AuthorizationError(
            'Only administrators can view data retention history.',
          );
        }

        const runs = await listDataRetentionRuns({
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          limit: 25,
        });

        return sendSuccess(req, res, { runs });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/security/retention/run',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('platform:security:manage'),
    async (req, res, next) => {
      try {
        const parsed = RetentionRunSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid data retention parameters.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole === 'org_user') {
          throw new AuthorizationError(
            'Only administrators can run data retention policies.',
          );
        }

        const scope =
          effectiveRole === 'super_admin' && !tenant
            ? parsed.data.scope
            : 'organization';
        const orgId = tenant ? Number(tenant.organizationId) : null;

        if (scope === 'organization' && !orgId) {
          throw new ValidationError(
            'Select an organization workspace to run an organization retention cycle.',
          );
        }

        const run = await runDataRetentionCycle({
          scope,
          organizationId: scope === 'platform' ? null : orgId,
          dryRun: parsed.data.dryRun,
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, run, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
