import { Router } from 'express';
import { z } from 'zod';
import { M2ThemeRegistry } from '../../../shared/skin/M2ThemeRegistry.ts';
import type { M2SkinOverviewPayload } from '../../../shared/types/m2Skin.ts';
import type { AuthenticatedPrincipal } from '../../../shared/types/tenant.ts';
import { verifyBearerTokenToPrincipal } from '../../auth/authService.ts';
import {
  AuthorizationError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import { requireAuth, requirePermission } from '../../middleware/auth.ts';
import { m2ThemePermissionService } from '../../services/m2ThemePermissionService.ts';
import { m2ThemePersistenceService } from '../../services/m2ThemePersistenceService.ts';
import { m2ThemeSynchronizationService } from '../../services/m2ThemeSynchronizationService.ts';
import { auditLogger } from '../../services/platformServices.ts';

const PublishGlobalThemeSchema = z.object({
  themeId: z.string().trim().min(1, 'Theme preset ID is required.').max(64),
  reason: z.string().trim().max(240).optional().nullable(),
});

const ThemeReasonSchema = z.object({
  reason: z.string().trim().max(240).optional().nullable(),
});

const ThemeAdminGrantSchema = z.object({
  userId: z.coerce.number().int().positive(),
  enabled: z.boolean().default(true),
});

async function resolveOptionalPrincipal(
  authHeader: string | undefined,
  requestId: string | undefined,
): Promise<AuthenticatedPrincipal | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return null;
  }
  try {
    return await verifyBearerTokenToPrincipal({ token, requestId });
  } catch {
    return null;
  }
}

export function createM2SkinRouter(): Router {
  const router = Router();

  /**
   * Public/All-Roles authoritative active global theme endpoint.
   * Ensures unauthenticated landing/login pages, refreshed sessions,
   * and newly logged-in/registered users always receive the exact same global theme.
   */
  router.get('/m2-skin/active', async (req, res, next) => {
    try {
      const principal = await resolveOptionalPrincipal(
        req.headers.authorization,
        req.requestId,
      );
      const [state, canManageGlobalTheme] = await Promise.all([
        m2ThemePersistenceService.getActiveGlobalTheme(),
        m2ThemePermissionService.canPublishGlobalTheme(principal),
      ]);

      const payload: M2SkinOverviewPayload = {
        state,
        presets: M2ThemeRegistry.listThemes(),
        permissions: {
          canView: principal?.platformRole === 'super_admin',
          canManageGlobalTheme,
        },
      };

      return sendSuccess(req, res, payload);
    } catch (err) {
      next(err);
    }
  });

  router.get('/m2-skin/presets', (req, res) => {
    return sendSuccess(req, res, {
      defaultThemeId: M2ThemeRegistry.getDefaultThemeId(),
      presets: M2ThemeRegistry.listThemes(),
    });
  });

  router.get('/m2-skin/stream', async (req, res, next) => {
    try {
      const state = await m2ThemePersistenceService.getActiveGlobalTheme();
      const unsubscribe = m2ThemeSynchronizationService.subscribeClient(
        res,
        state,
      );
      req.on('close', () => {
        unsubscribe();
      });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/m2-skin/history',
    requireAuth,
    requirePermission('platform:theme:manage'),
    async (req, res, next) => {
      try {
        const rawLimit = Number(req.query.limit ?? 20);
        const limit = Number.isFinite(rawLimit) ? rawLimit : 20;
        const history = await m2ThemePersistenceService.getThemeHistory(limit);
        return sendSuccess(req, res, { items: history });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put('/m2-skin/active', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      try {
        await m2ThemePermissionService.assertCanPublishGlobalTheme(principal);
      } catch (authErr) {
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'skin.theme_update_denied',
            resourceType: 'm2_global_theme',
            resourceId: 'global',
            metadata: {
              attemptedThemeId:
                typeof req.body?.themeId === 'string'
                  ? req.body.themeId
                  : null,
            },
            requestId: req.requestId,
          })
          .catch(() => undefined);
        throw authErr;
      }

      const parsed = PublishGlobalThemeSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please select a valid M2 Skin theme preset.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await m2ThemePersistenceService.publishGlobalTheme({
        themeId: parsed.data.themeId,
        actor: principal,
        reason: parsed.data.reason ?? null,
      });

      m2ThemeSynchronizationService.broadcastThemeChange(result.state);

      await auditLogger
        .record({
          organizationId: null,
          actorUserId: principal.userId,
          actorRole: principal.platformRole,
          action: 'skin.theme_updated',
          resourceType: 'm2_global_theme',
          resourceId: 'global',
          metadata: {
            activeThemeId: result.state.activeThemeId,
            previousThemeId: result.previousThemeId,
            revision: result.state.revision,
          },
          requestId: req.requestId,
        })
        .catch(() => undefined);

      return sendSuccess(req, res, {
        state: result.state,
        synchronizedClients: m2ThemeSynchronizationService.getSubscriberCount(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/m2-skin/reset', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      try {
        await m2ThemePermissionService.assertCanPublishGlobalTheme(principal);
      } catch (authErr) {
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'skin.theme_update_denied',
            resourceType: 'm2_global_theme',
            resourceId: 'global',
            metadata: { attemptedAction: 'reset' },
            requestId: req.requestId,
          })
          .catch(() => undefined);
        throw authErr;
      }

      const parsed = ThemeReasonSchema.safeParse(req.body ?? {});
      const result = await m2ThemePersistenceService.resetToDefaultTheme({
        actor: principal,
        reason: parsed.success ? (parsed.data.reason ?? null) : null,
      });

      m2ThemeSynchronizationService.broadcastThemeChange(result.state);

      await auditLogger
        .record({
          organizationId: null,
          actorUserId: principal.userId,
          actorRole: principal.platformRole,
          action: 'skin.theme_reset',
          resourceType: 'm2_global_theme',
          resourceId: 'global',
          metadata: {
            activeThemeId: result.state.activeThemeId,
            previousThemeId: result.previousThemeId,
            revision: result.state.revision,
          },
          requestId: req.requestId,
        })
        .catch(() => undefined);

      return sendSuccess(req, res, {
        state: result.state,
        synchronizedClients: m2ThemeSynchronizationService.getSubscriberCount(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/m2-skin/rollback', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      try {
        await m2ThemePermissionService.assertCanPublishGlobalTheme(principal);
      } catch (authErr) {
        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'skin.theme_update_denied',
            resourceType: 'm2_global_theme',
            resourceId: 'global',
            metadata: { attemptedAction: 'rollback' },
            requestId: req.requestId,
          })
          .catch(() => undefined);
        throw authErr;
      }

      const parsed = ThemeReasonSchema.safeParse(req.body ?? {});
      const result = await m2ThemePersistenceService.rollbackToPreviousTheme({
        actor: principal,
        reason: parsed.success ? (parsed.data.reason ?? null) : null,
      });

      m2ThemeSynchronizationService.broadcastThemeChange(result.state);

      await auditLogger
        .record({
          organizationId: null,
          actorUserId: principal.userId,
          actorRole: principal.platformRole,
          action: 'skin.theme_rolled_back',
          resourceType: 'm2_global_theme',
          resourceId: 'global',
          metadata: {
            activeThemeId: result.state.activeThemeId,
            previousThemeId: result.previousThemeId,
            revision: result.state.revision,
          },
          requestId: req.requestId,
        })
        .catch(() => undefined);

      return sendSuccess(req, res, {
        state: result.state,
        synchronizedClients: m2ThemeSynchronizationService.getSubscriberCount(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/m2-skin/admins', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      if (principal.platformRole !== 'super_admin') {
        throw new AuthorizationError(
          'Only Super Admins can manage global theme administrator permissions.',
        );
      }
      const parsed = ThemeAdminGrantSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Provide a valid userId and enabled flag.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const grant = await m2ThemePermissionService.setExplicitThemeAdminGrant({
        targetUserId: parsed.data.userId,
        grantedByPrincipal: principal,
        enabled: parsed.data.enabled,
      });

      await auditLogger
        .record({
          organizationId: null,
          actorUserId: principal.userId,
          actorRole: principal.platformRole,
          action: 'skin.theme_admin_updated',
          resourceType: 'm2_theme_admin_grant',
          resourceId: grant.userId,
          metadata: { enabled: grant.isActive },
          requestId: req.requestId,
        })
        .catch(() => undefined);

      return sendSuccess(req, res, grant);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
