import { eq } from 'drizzle-orm';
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
    return (
      principal.platformRole === 'super_admin' ||
      authorizationService.hasPermission(
        principal.platformRole,
        'platform:theme:manage',
      )
    );
  }

  public async assertCanPublishGlobalTheme(
    principal: AuthenticatedPrincipal | null | undefined,
  ): Promise<void> {
    const allowed = await this.canPublishGlobalTheme(principal);
    if (!allowed) {
      throw new AuthorizationError(
        'Only Super Admin can modify or publish M2 Skin global theme settings.',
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
      .select({ id: users.id, platformRole: users.platformRole })
      .from(users)
      .where(eq(users.id, input.targetUserId))
      .limit(1);

    if (targetUser.length === 0) {
      throw new NotFoundError('Target user account was not found.');
    }

    if (input.enabled && targetUser[0].platformRole !== 'super_admin') {
      throw new AuthorizationError(
        'M2 Skin management is restricted exclusively to Super Admin accounts.',
      );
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
