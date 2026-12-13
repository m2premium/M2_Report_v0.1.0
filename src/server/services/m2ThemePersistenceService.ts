import { desc, eq } from 'drizzle-orm';
import { db, pool } from '../../db/index.ts';
import { m2GlobalThemes, m2ThemeHistory } from '../../db/schema.ts';
import { M2ThemeRegistry } from '../../shared/skin/M2ThemeRegistry.ts';
import type {
  M2GlobalThemeState,
  M2GlobalThemeStatus,
  M2ThemeHistoryAction,
  M2ThemeHistoryRecord,
  M2ThemeId,
} from '../../shared/types/m2Skin.ts';
import type { AuthenticatedPrincipal } from '../../shared/types/tenant.ts';
import { ConflictError, ValidationError } from '../errors/AppError.ts';

let ensureTablesPromise: Promise<void> | null = null;

export async function ensureM2SkinTables(): Promise<void> {
  if (!ensureTablesPromise) {
    ensureTablesPromise = (async () => {
      const check = await pool.query<{
        themes_tbl: string | null;
        history_tbl: string | null;
        grants_tbl: string | null;
      }>(`
        SELECT
          to_regclass('public.m2_global_themes')::text AS themes_tbl,
          to_regclass('public.m2_theme_history')::text AS history_tbl,
          to_regclass('public.m2_theme_admin_grants')::text AS grants_tbl
      `);
      const row = check.rows[0];
      if (row?.themes_tbl && row?.history_tbl && row?.grants_tbl) {
        return;
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS m2_global_themes (
          id SERIAL PRIMARY KEY,
          singleton_key TEXT NOT NULL UNIQUE DEFAULT 'global',
          active_theme_id TEXT NOT NULL DEFAULT 'arctic_white',
          previous_theme_id TEXT,
          last_valid_theme_id TEXT NOT NULL DEFAULT 'arctic_white',
          revision INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'DEFAULT',
          updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_by_email TEXT,
          updated_by_role TEXT,
          created_at TIMESTAMP NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMP NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS m2_theme_history (
          id SERIAL PRIMARY KEY,
          theme_id TEXT NOT NULL,
          previous_theme_id TEXT,
          action TEXT NOT NULL,
          revision INTEGER NOT NULL,
          actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          actor_email TEXT,
          actor_role TEXT,
          reason TEXT,
          snapshot_json JSONB,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS m2_theme_history_created_idx
        ON m2_theme_history (created_at DESC);
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS m2_theme_admin_grants (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          granted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMP NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMP NOT NULL DEFAULT NOW()
        );
      `);
    })().catch((err) => {
      ensureTablesPromise = null;
      throw err;
    });
  }
  return ensureTablesPromise;
}

function normalizeGlobalThemeStatus(raw: string): M2GlobalThemeStatus {
  if (raw === 'ACTIVE' || raw === 'ROLLED_BACK') {
    return raw;
  }
  return 'DEFAULT';
}

function normalizeHistoryAction(raw: string): M2ThemeHistoryAction {
  if (raw === 'RESET_TO_DEFAULT' || raw === 'ROLLED_BACK') {
    return raw;
  }
  return 'PUBLISHED';
}

function mapRowToGlobalThemeState(
  row: typeof m2GlobalThemes.$inferSelect,
): M2GlobalThemeState {
  const resolvedTheme = M2ThemeRegistry.resolveThemeOrFallback(
    row.activeThemeId,
    row.lastValidThemeId,
  );
  const previousThemeId = M2ThemeRegistry.isValidThemeId(row.previousThemeId)
    ? row.previousThemeId
    : null;
  const lastValidThemeId = M2ThemeRegistry.isValidThemeId(row.lastValidThemeId)
    ? row.lastValidThemeId
    : resolvedTheme.id;

  return {
    activeThemeId: resolvedTheme.id,
    previousThemeId,
    revision: row.revision,
    status: normalizeGlobalThemeStatus(row.status),
    updatedByUserId:
      row.updatedByUserId !== null && row.updatedByUserId !== undefined
        ? String(row.updatedByUserId)
        : null,
    updatedByEmail: row.updatedByEmail ?? null,
    updatedByRole: row.updatedByRole ?? null,
    updatedAt: row.updatedAt.toISOString(),
    lastValidThemeId,
    activeTheme: resolvedTheme,
  };
}

export class M2ThemePersistenceService {
  private async ensureSingletonRow(): Promise<
    typeof m2GlobalThemes.$inferSelect
  > {
    await ensureM2SkinTables();
    const existing = await db
      .select()
      .from(m2GlobalThemes)
      .where(eq(m2GlobalThemes.singletonKey, 'global'))
      .limit(1);

    if (existing.length > 0) {
      return existing[0];
    }

    const defaultId = M2ThemeRegistry.getDefaultThemeId();
    const inserted = await db
      .insert(m2GlobalThemes)
      .values({
        singletonKey: 'global',
        activeThemeId: defaultId,
        previousThemeId: null,
        lastValidThemeId: defaultId,
        revision: 1,
        status: 'DEFAULT',
      })
      .onConflictDoNothing({ target: m2GlobalThemes.singletonKey })
      .returning();

    if (inserted.length > 0) {
      return inserted[0];
    }

    const retry = await db
      .select()
      .from(m2GlobalThemes)
      .where(eq(m2GlobalThemes.singletonKey, 'global'))
      .limit(1);
    return retry[0];
  }

  public async getActiveGlobalTheme(): Promise<M2GlobalThemeState> {
    const row = await this.ensureSingletonRow();
    return mapRowToGlobalThemeState(row);
  }

  public async publishGlobalTheme(input: {
    themeId: unknown;
    actor: AuthenticatedPrincipal;
    reason?: string | null;
  }): Promise<{ state: M2GlobalThemeState; previousThemeId: M2ThemeId }> {
    if (!M2ThemeRegistry.isValidThemeId(input.themeId)) {
      throw new ValidationError(
        `Invalid theme preset "${String(input.themeId)}". Retained last valid global theme.`,
        [{ field: 'themeId', message: 'Select a valid M2 Skin preset.' }],
      );
    }

    const targetTheme = M2ThemeRegistry.getThemeById(input.themeId);
    const validation = M2ThemeRegistry.validateThemeTokens(targetTheme);
    if (!validation.valid) {
      throw new ValidationError(
        `Theme configuration validation failed: ${validation.errors.join('; ')}`,
      );
    }

    const actorIdNum = Number(input.actor.userId);
    const safeActorId =
      Number.isInteger(actorIdNum) && actorIdNum > 0 ? actorIdNum : null;

    return db.transaction(async (tx) => {
      await this.ensureSingletonRow();
      const rows = await tx
        .select()
        .from(m2GlobalThemes)
        .where(eq(m2GlobalThemes.singletonKey, 'global'))
        .limit(1);

      const current = rows[0];
      const previousId = M2ThemeRegistry.resolveThemeOrFallback(
        current.activeThemeId,
        current.lastValidThemeId,
      ).id;

      const nextRevision = current.revision + 1;
      const now = new Date();
      const nextStatus: M2GlobalThemeStatus =
        targetTheme.id === M2ThemeRegistry.getDefaultThemeId() &&
        previousId === targetTheme.id
          ? 'DEFAULT'
          : 'ACTIVE';

      const [updated] = await tx
        .update(m2GlobalThemes)
        .set({
          activeThemeId: targetTheme.id,
          previousThemeId: previousId === targetTheme.id ? current.previousThemeId : previousId,
          lastValidThemeId: targetTheme.id,
          revision: nextRevision,
          status: nextStatus,
          updatedByUserId: safeActorId,
          updatedByEmail: input.actor.email,
          updatedByRole: input.actor.platformRole,
          updatedAt: now,
        })
        .where(eq(m2GlobalThemes.singletonKey, 'global'))
        .returning();

      await tx.insert(m2ThemeHistory).values({
        themeId: targetTheme.id,
        previousThemeId: previousId,
        action: 'PUBLISHED',
        revision: nextRevision,
        actorUserId: safeActorId,
        actorEmail: input.actor.email,
        actorRole: input.actor.platformRole,
        reason: input.reason ?? null,
        snapshotJson: {
          themeName: targetTheme.name,
          mode: targetTheme.mode,
          previousThemeId: previousId,
        },
        createdAt: now,
      });

      return {
        state: mapRowToGlobalThemeState(updated),
        previousThemeId: previousId,
      };
    });
  }

  public async resetToDefaultTheme(input: {
    actor: AuthenticatedPrincipal;
    reason?: string | null;
  }): Promise<{ state: M2GlobalThemeState; previousThemeId: M2ThemeId }> {
    const defaultId = M2ThemeRegistry.getDefaultThemeId();
    const defaultTheme = M2ThemeRegistry.getThemeById(defaultId);
    const actorIdNum = Number(input.actor.userId);
    const safeActorId =
      Number.isInteger(actorIdNum) && actorIdNum > 0 ? actorIdNum : null;

    return db.transaction(async (tx) => {
      await this.ensureSingletonRow();
      const rows = await tx
        .select()
        .from(m2GlobalThemes)
        .where(eq(m2GlobalThemes.singletonKey, 'global'))
        .limit(1);

      const current = rows[0];
      const previousId = M2ThemeRegistry.resolveThemeOrFallback(
        current.activeThemeId,
        current.lastValidThemeId,
      ).id;

      const nextRevision = current.revision + 1;
      const now = new Date();

      const [updated] = await tx
        .update(m2GlobalThemes)
        .set({
          activeThemeId: defaultId,
          previousThemeId: previousId === defaultId ? current.previousThemeId : previousId,
          lastValidThemeId: defaultId,
          revision: nextRevision,
          status: 'DEFAULT',
          updatedByUserId: safeActorId,
          updatedByEmail: input.actor.email,
          updatedByRole: input.actor.platformRole,
          updatedAt: now,
        })
        .where(eq(m2GlobalThemes.singletonKey, 'global'))
        .returning();

      await tx.insert(m2ThemeHistory).values({
        themeId: defaultId,
        previousThemeId: previousId,
        action: 'RESET_TO_DEFAULT',
        revision: nextRevision,
        actorUserId: safeActorId,
        actorEmail: input.actor.email,
        actorRole: input.actor.platformRole,
        reason: input.reason ?? 'Reset global theme to default preset.',
        snapshotJson: {
          themeName: defaultTheme.name,
          mode: defaultTheme.mode,
          previousThemeId: previousId,
        },
        createdAt: now,
      });

      return {
        state: mapRowToGlobalThemeState(updated),
        previousThemeId: previousId,
      };
    });
  }

  public async rollbackToPreviousTheme(input: {
    actor: AuthenticatedPrincipal;
    reason?: string | null;
  }): Promise<{ state: M2GlobalThemeState; previousThemeId: M2ThemeId }> {
    const actorIdNum = Number(input.actor.userId);
    const safeActorId =
      Number.isInteger(actorIdNum) && actorIdNum > 0 ? actorIdNum : null;

    return db.transaction(async (tx) => {
      await this.ensureSingletonRow();
      const rows = await tx
        .select()
        .from(m2GlobalThemes)
        .where(eq(m2GlobalThemes.singletonKey, 'global'))
        .limit(1);

      const current = rows[0];
      if (!M2ThemeRegistry.isValidThemeId(current.previousThemeId)) {
        throw new ConflictError(
          'No previous global theme revision is available for rollback.',
        );
      }

      const currentId = M2ThemeRegistry.resolveThemeOrFallback(
        current.activeThemeId,
        current.lastValidThemeId,
      ).id;
      const targetId = current.previousThemeId;
      const targetTheme = M2ThemeRegistry.getThemeById(targetId);

      const nextRevision = current.revision + 1;
      const now = new Date();

      const [updated] = await tx
        .update(m2GlobalThemes)
        .set({
          activeThemeId: targetId,
          previousThemeId: currentId,
          lastValidThemeId: targetId,
          revision: nextRevision,
          status: 'ROLLED_BACK',
          updatedByUserId: safeActorId,
          updatedByEmail: input.actor.email,
          updatedByRole: input.actor.platformRole,
          updatedAt: now,
        })
        .where(eq(m2GlobalThemes.singletonKey, 'global'))
        .returning();

      await tx.insert(m2ThemeHistory).values({
        themeId: targetId,
        previousThemeId: currentId,
        action: 'ROLLED_BACK',
        revision: nextRevision,
        actorUserId: safeActorId,
        actorEmail: input.actor.email,
        actorRole: input.actor.platformRole,
        reason: input.reason ?? 'Rolled back global theme to previous revision.',
        snapshotJson: {
          themeName: targetTheme.name,
          mode: targetTheme.mode,
          rolledBackFrom: currentId,
        },
        createdAt: now,
      });

      return {
        state: mapRowToGlobalThemeState(updated),
        previousThemeId: currentId,
      };
    });
  }

  public async getThemeHistory(
    limit = 20,
  ): Promise<readonly M2ThemeHistoryRecord[]> {
    await this.ensureSingletonRow();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = await db
      .select()
      .from(m2ThemeHistory)
      .orderBy(desc(m2ThemeHistory.createdAt), desc(m2ThemeHistory.id))
      .limit(safeLimit);

    return rows.map((row) => {
      const theme = M2ThemeRegistry.resolveThemeOrFallback(row.themeId);
      const prev = M2ThemeRegistry.isValidThemeId(row.previousThemeId)
        ? row.previousThemeId
        : null;
      return {
        id: String(row.id),
        themeId: theme.id,
        themeName: theme.name,
        previousThemeId: prev,
        action: normalizeHistoryAction(row.action),
        revision: row.revision,
        actorUserId:
          row.actorUserId !== null && row.actorUserId !== undefined
            ? String(row.actorUserId)
            : null,
        actorEmail: row.actorEmail ?? null,
        actorRole: row.actorRole ?? null,
        reason: row.reason ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }
}

export const m2ThemePersistenceService = new M2ThemePersistenceService();
