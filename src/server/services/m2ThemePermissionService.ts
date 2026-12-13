import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { m2ThemeAdminGrants, users } from '../../db/schema.ts';
import type { AuthenticatedPrincipal } from '../../shared/types/tenant.ts';
import { AuthorizationError, NotFoundError } from '../errors/AppError.ts';
import { ensureM2SkinTables } from './m2ThemePersistenceService.ts';
import { authorizationService } from './platformServices.ts';

export class M2ThemePermissionService {
  public async canViewActiveTheme(): Promise<boolean> {
    return true;
  }

  public async canPublishGlobalTheme(
    principal: AuthenticatedPrincipal | null | undefined,
  ): Promise<boolean> {
    if (!principal) {
      return false;
    }
    if (
      principal.platformRole === 'super_admin' ||
      authorizationService.hasPermission(
        principal.platformRole,
        'platform:theme:manage',
      )
    ) {
      return true;
    }

    const numericUserId = Number(principal.userId);
    if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
      return false;
    }

    await ensureM2SkinTables();
    const rows = await db
      .select({ id: m2ThemeAdminGrants.id })
      .from(m2ThemeAdminGrants)
      .where(
        and(
          eq(m2ThemeAdminGrants.userId, numericUserId),
          eq(m2ThemeAdminGrants.isActive, true),
        ),
      )
      .limit(1);

    return rows.length > 0;
  }

  public async assertCanPublishGlobalTheme(
    principal: AuthenticatedPrincipal | null | undefined,
  ): Promise<void> {
    const allowed = await this.canPublishGlobalTheme(principal);
    if (!allowed) {
      throw new AuthorizationError(
        'Only Super Admin or explicitly authorized global theme administrators can publish global theme changes.',
      );
    }
  }

  public async setExplicitThemeAdminGrant(input: {
    targetUserId: number;
    grantedByPrincipal: AuthenticatedPrincipal;
    enabled: boolean;
  }): Promise<{ userId: string; isActive: boolean }> {
    if (input.grantedByPrincipal.platformRole !== 'super_admin') {
      throw new AuthorizationError(
        'Only Super Admins can assign or revoke global theme administrator access.',
      );
    }

    await ensureM2SkinTables();
    const targetUser = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, input.targetUserId))
      .limit(1);

    if (targetUser.length === 0) {
      throw new NotFoundError('Target user account was not found.');
    }

    const existing = await db
      .select()
      .from(m2ThemeAdminGrants)
      .where(eq(m2ThemeAdminGrants.userId, input.targetUserId))
      .limit(1);

    const granterId = Number(input.grantedByPrincipal.userId);
    const now = new Date();

    if (existing.length > 0) {
      await db
        .update(m2ThemeAdminGrants)
        .set({
          isActive: input.enabled,
          grantedByUserId:
            Number.isInteger(granterId) && granterId > 0 ? granterId : null,
          updatedAt: now,
        })
        .where(eq(m2ThemeAdminGrants.userId, input.targetUserId));
    } else {
      await db.insert(m2ThemeAdminGrants).values({
        userId: input.targetUserId,
        grantedByUserId:
          Number.isInteger(granterId) && granterId > 0 ? granterId : null,
        isActive: input.enabled,
        createdAt: now,
        updatedAt: now,
      });
    }

    return {
      userId: String(input.targetUserId),
      isActive: input.enabled,
    };
  }
}

export const m2ThemePermissionService = new M2ThemePermissionService();
