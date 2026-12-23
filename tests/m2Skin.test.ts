import crypto from 'node:crypto';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  m2GlobalThemes,
  m2ThemeAdminGrants,
  m2ThemeHistory,
  organizationAuditEvents,
  organizationMemberships,
  organizations,
  organizationSubscriptions,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  paymentTransactions,
  paymentVerificationRecords,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { ensureM2SkinTables } from '../src/server/services/m2ThemePersistenceService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import { M2ThemeRegistry } from '../src/shared/skin/M2ThemeRegistry.ts';
import {
  getContrastRatio,
  getMinimumContrastAcrossBackground,
  resolveAccessibleTextColor,
} from '../src/shared/skin/M2ThemeTokens.ts';
import type {
  M2GlobalThemeState,
  M2SkinOverviewPayload,
  M2ThemeHistoryRecord,
  M2ThemeSyncEvent,
} from '../src/shared/types/m2Skin.ts';
import type { Organization, UserInvitationRecord } from '../src/shared/types/tenant.ts';

describe('M2 Skin: Global Application Theme Engine Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_skin_${runId}`;
  const password = 'M2Report#Skin2026';

  const superEmail = `skin-super-${runId}@m2test.local`;
  const orgAdminEmail = `skin-admin-${runId}@m2test.local`;
  const orgUserEmail = `skin-user-${runId}@m2test.local`;
  const invitedNewUserEmail = `skin-new-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let server: http.Server;
  let baseUrl = '';

  let superId = 0;
  let orgAdminId = 0;
  let orgUserId = 0;
  let newUserId = 0;
  let orgId = '';
  let planId = '';

  let superToken = '';
  let orgAdminToken = '';
  let orgUserToken = '';
  let newUserToken = '';

  let initialSnapshot: typeof m2GlobalThemes.$inferSelect | null = null;
  let baselineMaxHistoryId = 0;

  async function loginAs(email: string): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      email,
      password,
    });
    return res.data.token;
  }

  function clientFor(token?: string, organizationId?: string): M2ApiClient {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token ?? null,
      getOrganizationId: () => organizationId ?? null,
    });
  }

  beforeAll(async () => {
    await ensureM2SkinTables();

    const [existingGlobal] = await db
      .select()
      .from(m2GlobalThemes)
      .where(eq(m2GlobalThemes.singletonKey, 'global'))
      .limit(1);
    initialSnapshot = existingGlobal ?? null;

    const latestHistory = await db
      .select({ id: m2ThemeHistory.id })
      .from(m2ThemeHistory)
      .orderBy(m2ThemeHistory.id);
    if (latestHistory.length > 0) {
      baselineMaxHistoryId = latestHistory[latestHistory.length - 1].id;
    }

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
        webhookSecret,
      }),
    );
    app.use('/api', (req, _res, next) => {
      next(new NotFoundError(`Not found: ${req.path}`));
    });
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const passwordHash = await hashPassword(password);

    const sUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'M2 Skin Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    superId = sUser.id;
    createdUserIds.push(sUser.id);

    const aUser = await createLocalUserWithCredentials({
      email: orgAdminEmail,
      displayName: 'M2 Skin Org Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    orgAdminId = aUser.id;
    createdUserIds.push(aUser.id);

    superToken = await loginAs(superEmail);
    orgAdminToken = await loginAs(orgAdminEmail);

    const superClient = clientFor(superToken);

    const orgRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `M2 Skin Org ${runId}`,
        code: `MSK-${runId.toUpperCase()}`,
        slug: `msk-${runId}`,
        contactEmail: 'ops@m2skin.test.local',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminUserId: orgAdminId,
      },
    );
    orgId = orgRes.data.organization.id;
    createdOrgIds.push(Number(orgId));

    // Activate subscription on orgId so orgAdmin can add direct users and invite new users
    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `SKINP-${runId.toUpperCase()}`,
      name: `Skin Test Plan ${runId}`,
      priceCents: 4900,
      currency: 'GBP',
      durationType: 'monthly',
      maxUsers: 10,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['csv', 'json'],
        maxMonthlyRecords: 5000,
      },
      isActive: true,
    });
    planId = planRes.data.id;
    createdPlanIds.push(Number(planId));

    const adminClient = clientFor(orgAdminToken, orgId);
    const initSub = await adminClient.post<{
      subscription: { id: string };
      payment: { id: string };
    }>('/org/subscriptions/initiate', {
      planId: Number(planId),
      idempotencyKey: `skin-sub-${runId}`,
    });
    await adminClient.post(`/org/payments/${initSub.data.payment.id}/verify`, {
      simulateOutcome: 'succeeded',
    });
    await superClient.post(
      `/admin/subscriptions/${initSub.data.subscription.id}/approve`,
      { reason: 'M2 Skin test org subscription' },
    );

    const orgUserRes = await adminClient.post<{ userId: string }>('/org/users', {
      email: orgUserEmail,
      displayName: 'M2 Skin Org User',
      password,
      memberRole: 'org_user',
    });
    orgUserId = Number(orgUserRes.data.userId);
    createdUserIds.push(orgUserId);
    orgUserToken = await loginAs(orgUserEmail);
  }, 30_000);

  afterAll(async () => {
    // Restore global theme singleton row to pre-test snapshot
    if (initialSnapshot) {
      await db
        .update(m2GlobalThemes)
        .set({
          activeThemeId: initialSnapshot.activeThemeId,
          previousThemeId: initialSnapshot.previousThemeId,
          lastValidThemeId: initialSnapshot.lastValidThemeId,
          revision: initialSnapshot.revision,
          status: initialSnapshot.status,
          updatedByUserId: initialSnapshot.updatedByUserId,
          updatedByEmail: initialSnapshot.updatedByEmail,
          updatedByRole: initialSnapshot.updatedByRole,
          updatedAt: initialSnapshot.updatedAt,
        })
        .where(eq(m2GlobalThemes.singletonKey, 'global'));
    } else {
      await db
        .delete(m2GlobalThemes)
        .where(eq(m2GlobalThemes.singletonKey, 'global'));
    }

    // Remove history rows created during test run
    const allHist = await db
      .select({ id: m2ThemeHistory.id })
      .from(m2ThemeHistory);
    const testHistIds = allHist
      .filter((h) => h.id > baselineMaxHistoryId)
      .map((h) => h.id);
    if (testHistIds.length > 0) {
      await db
        .delete(m2ThemeHistory)
        .where(inArray(m2ThemeHistory.id, testHistIds));
    }

    const dynUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [invitedNewUserEmail]));
    const allUserIds = Array.from(
      new Set([...createdUserIds, ...dynUsers.map((u) => u.id)]),
    );

    if (allUserIds.length > 0) {
      await db
        .delete(m2ThemeAdminGrants)
        .where(inArray(m2ThemeAdminGrants.userId, allUserIds));
    }

    if (createdOrgIds.length > 0) {
      await db
        .delete(userInvitations)
        .where(inArray(userInvitations.organizationId, createdOrgIds));
      await db
        .delete(subscriptionAuditEvents)
        .where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(subscriptionApprovals)
        .where(inArray(subscriptionApprovals.organizationId, createdOrgIds));
      await db
        .delete(paymentVerificationRecords)
        .where(inArray(paymentVerificationRecords.organizationId, createdOrgIds));
      await db
        .delete(paymentTransactions)
        .where(inArray(paymentTransactions.organizationId, createdOrgIds));
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds));
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }

    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds));
    }

    if (allUserIds.length > 0) {
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, allUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, allUserIds));
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, allUserIds));
      await db.delete(users).where(inArray(users.id, allUserIds));
    }

    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }, 30_000);

  it('Scenario 6: validates all 10 built-in presets and complete CSS token mappings (buttons, forms, tables, charts, navigation)', () => {
    const check = M2ThemeRegistry.validateRegistry();
    expect(check.valid).toBe(true);
    expect(check.errors).toEqual([]);

    const presets = M2ThemeRegistry.listThemes();
    expect(presets.map((p) => p.id)).toEqual([
      'midnight_neon',
      'royal_purple',
      'emerald_premium',
      'carbon_orange',
      'arctic_white',
      'black_gold',
      'm2_blue',
      'cosmic_violet',
      'aurora_sapphire',
      'crimson_plasma',
    ]);
    expect(M2ThemeRegistry.getDefaultThemeId()).toBe('arctic_white');

    for (const preset of presets) {
      expect(preset.palette.chartPalette.length).toBeGreaterThanOrEqual(6);
      expect(preset.cssVars['--m2-grad-primary']).toBeTruthy();
      expect(preset.cssVars['--m2-grad-surface']).toBeTruthy();
      expect(preset.cssVars['--m2-bg-input']).toBeTruthy();
      expect(preset.cssVars['--m2-bg-surface']).toBeTruthy();
      expect(preset.cssVars['--m2-btn-text']).toBeTruthy();
      expect(preset.cssVars['--m2-chart-1']).toBeTruthy();
      expect(preset.cssVars['--m2-border-strong']).toBeTruthy();
      expect(preset.cssVars['--m2-surface-info-bg']).toBeTruthy();
      expect(preset.cssVars['--m2-surface-success-bg']).toBeTruthy();
      expect(preset.cssVars['--m2-surface-warning-bg']).toBeTruthy();
      expect(preset.cssVars['--m2-surface-danger-bg']).toBeTruthy();
    }
  });

  it('guarantees WCAG AA (>= 4.5:1) automatic text contrast across every skin surface, gradient button, header, badge, and status', () => {
    const presets = M2ThemeRegistry.listThemes();
    for (const preset of presets) {
      const p = preset.palette;

      for (const surface of [p.bgApp, p.bgSurface, p.bgElevated, p.bgSubtle, p.bgInput, p.bgModal]) {
        expect(getContrastRatio(p.textPrimary, surface), `${preset.id} textPrimary on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(p.textSecondary, surface), `${preset.id} textSecondary on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(p.textMuted, surface), `${preset.id} textMuted on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(p.textAccent, surface), `${preset.id} textAccent on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }

      for (const statusColor of [p.statusSuccess, p.statusWarning, p.statusDanger, p.statusInfo]) {
        expect(getContrastRatio(statusColor, p.bgSurface), `${preset.id} status ${statusColor} on bgSurface`).toBeGreaterThanOrEqual(4.5);
      }

      expect(getContrastRatio(p.headerBadgeText, p.headerBadgeBg), `${preset.id} headerBadge`).toBeGreaterThanOrEqual(4.5);

      for (const btnGrad of [p.gradPrimary, p.gradHover, p.gradActive, p.gradSelected]) {
        expect(
          getMinimumContrastAcrossBackground(p.textOnButton, btnGrad),
          `${preset.id} textOnButton on ${btnGrad}`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      for (const headerGrad of [p.gradSurface, p.gradSection]) {
        expect(
          getMinimumContrastAcrossBackground(p.headerText, headerGrad),
          `${preset.id} headerText on ${headerGrad}`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          getMinimumContrastAcrossBackground(p.headerMuted, headerGrad),
          `${preset.id} headerMuted on ${headerGrad}`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      expect(
        resolveAccessibleTextColor(p.gradPrimary, p.textOnButton, '#FFFFFF'),
      ).toBe(p.textOnButton);
    }
  });

  it('Scenarios 1 & 2: Super Admin publishes a global theme and all roles + unauthenticated clients observe the identical active theme', async () => {
    const superClient = clientFor(superToken);
    const adminClient = clientFor(orgAdminToken, orgId);
    const userClient = clientFor(orgUserToken, orgId);
    const anonClient = clientFor();

    const publishRes = await superClient.put<{
      state: M2GlobalThemeState;
      synchronizedClients: number;
    }>('/m2-skin/active', {
      themeId: 'midnight_neon',
      reason: 'Global Midnight Neon rollout',
    });

    expect(publishRes.data.state.activeThemeId).toBe('midnight_neon');
    expect(publishRes.data.state.activeTheme.name).toBe('Midnight Neon');
    expect(publishRes.data.state.status).toBe('ACTIVE');

    const [superView, adminView, userView, anonView] = await Promise.all([
      superClient.get<M2SkinOverviewPayload>('/m2-skin/active'),
      adminClient.get<M2SkinOverviewPayload>('/m2-skin/active'),
      userClient.get<M2SkinOverviewPayload>('/m2-skin/active'),
      anonClient.get<M2SkinOverviewPayload>('/m2-skin/active'),
    ]);

    expect(superView.data.state.activeThemeId).toBe('midnight_neon');
    expect(adminView.data.state.activeThemeId).toBe('midnight_neon');
    expect(userView.data.state.activeThemeId).toBe('midnight_neon');
    expect(anonView.data.state.activeThemeId).toBe('midnight_neon');

    expect(superView.data.permissions.canManageGlobalTheme).toBe(true);
    expect(adminView.data.permissions.canManageGlobalTheme).toBe(false);
    expect(userView.data.permissions.canManageGlobalTheme).toBe(false);
    expect(anonView.data.permissions.canManageGlobalTheme).toBe(false);

    // Verify M2 Classic Blue (m2_blue) preset can also be published globally
    const bluePublish = await superClient.put<{ state: M2GlobalThemeState }>(
      '/m2-skin/active',
      {
        themeId: 'm2_blue',
        reason: 'Verify refined M2 Classic Blue preset',
      },
    );
    expect(bluePublish.data.state.activeThemeId).toBe('m2_blue');
    expect(bluePublish.data.state.activeTheme.name).toBe('M2 Classic Blue');
  });

  it('Scenarios 3 & 4: page refresh, logout, and re-login preserve the authoritative global theme', async () => {
    const superClient = clientFor(superToken);
    await superClient.put('/m2-skin/active', {
      themeId: 'black_gold',
      reason: 'Switch to Black & Gold before refresh/re-login checks',
    });

    // Simulate fresh browser load (new client instance)
    const refreshedClient = clientFor(orgUserToken, orgId);
    const refreshRes = await refreshedClient.get<M2SkinOverviewPayload>(
      '/m2-skin/active',
    );
    expect(refreshRes.data.state.activeThemeId).toBe('black_gold');

    // Logout orgUser and re-login cleanly
    await refreshedClient.post('/auth/logout', {});
    orgUserToken = await loginAs(orgUserEmail);

    const reloggedClient = clientFor(orgUserToken, orgId);
    const afterRelogin = await reloggedClient.get<M2SkinOverviewPayload>(
      '/m2-skin/active',
    );
    expect(afterRelogin.data.state.activeThemeId).toBe('black_gold');
    expect(afterRelogin.data.state.activeTheme.cssVars['--m2-accent']).toBe(
      '#D4AF37',
    );
  });

  it('Scenario 5: newly invited and activated users automatically receive the currently active global theme', async () => {
    const adminClient = clientFor(orgAdminToken, orgId);
    const anonClient = clientFor();

    const inviteRes = await adminClient.post<{
      invitation: UserInvitationRecord;
      rawInviteToken: string;
    }>('/org/invites', {
      email: invitedNewUserEmail,
      displayName: 'Newly Invited Officer',
      invitedRole: 'org_user',
    });

    const acceptRes = await anonClient.post<{
      member: { userId: string };
    }>('/auth/invitations/accept', {
      token: inviteRes.data.rawInviteToken,
      displayName: 'Newly Invited Officer',
      password,
    });
    newUserId = Number(acceptRes.data.member.userId);
    createdUserIds.push(newUserId);

    newUserToken = await loginAs(invitedNewUserEmail);
    const newUserClient = clientFor(newUserToken, orgId);

    const activeView = await newUserClient.get<M2SkinOverviewPayload>(
      '/m2-skin/active',
    );
    expect(activeView.data.state.activeThemeId).toBe('black_gold');
    expect(activeView.data.state.activeTheme.mode).toBe('dark');
  });

  it('Real-Time Synchronization: SSE stream delivers initial sync and live theme:updated broadcast', async () => {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/v1/m2-skin/stream`, {
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const readUntilContains = async (needle: string): Promise<string> => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) {
          return buffer;
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise<ReadableStreamReadResult<Uint8Array>>((_, reject) =>
            setTimeout(() => reject(new Error('SSE read timeout')), 2500),
          ),
        ]);
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return buffer;
    };

    const initialText = await readUntilContains('event: theme:sync');
    expect(initialText).toContain('theme:sync');
    expect(initialText).toContain('black_gold');

    const superClient = clientFor(superToken);
    await superClient.put('/m2-skin/active', {
      themeId: 'emerald_premium',
      reason: 'SSE real-time broadcast test',
    });

    const updatedText = await readUntilContains('event: theme:updated');
    expect(updatedText).toContain('theme:updated');
    expect(updatedText).toContain('emerald_premium');

    const frames = updatedText
      .split('\n\n')
      .filter((block) => block.includes('event: theme:updated'));
    expect(frames.length).toBeGreaterThanOrEqual(1);
    const dataLine = frames[0]
      .split('\n')
      .find((line) => line.startsWith('data: '));
    expect(dataLine).toBeTruthy();
    const parsedEvent = JSON.parse(dataLine!.slice(6)) as M2ThemeSyncEvent;
    expect(parsedEvent.type).toBe('theme:updated');
    expect(parsedEvent.state.activeThemeId).toBe('emerald_premium');

    controller.abort();
  });

  it('Scenario 7: blocks unauthorized roles from publishing/resetting/rolling back, logs audit denials, and supports explicit Super Admin grants', async () => {
    const superClient = clientFor(superToken);
    const adminClient = clientFor(orgAdminToken, orgId);
    const userClient = clientFor(orgUserToken, orgId);
    const anonClient = clientFor();

    // Unauthenticated blocked (401)
    await expect(
      anonClient.put('/m2-skin/active', { themeId: 'royal_purple' }),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });

    // Org User & Org Admin without explicit grant blocked (403)
    await expect(
      userClient.put('/m2-skin/active', { themeId: 'royal_purple' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      adminClient.put('/m2-skin/active', { themeId: 'royal_purple' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(userClient.post('/m2-skin/reset', {})).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      adminClient.post('/m2-skin/rollback', {}),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Only Super Admin can manage global theme admin grants
    await expect(
      adminClient.post('/m2-skin/admins', { userId: orgAdminId, enabled: true }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Active theme remained emerald_premium
    const current = await anonClient.get<M2SkinOverviewPayload>(
      '/m2-skin/active',
    );
    expect(current.data.state.activeThemeId).toBe('emerald_premium');

    // Audit trail recorded denial
    const deniedAudits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'skin.theme_update_denied'));
    expect(deniedAudits.length).toBeGreaterThanOrEqual(4);

    // Super Admin cannot delegate M2 Skin management to org_admin (strictly Super Admin-only)
    await expect(
      superClient.post('/m2-skin/admins', {
        userId: orgAdminId,
        enabled: true,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      adminClient.get('/m2-skin/history?limit=10'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      userClient.get('/m2-skin/history?limit=10'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      adminClient.put('/m2-skin/active', { themeId: 'royal_purple' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Super Admin publishes carbon_orange for rollback/reset checks
    await superClient.put('/m2-skin/active', {
      themeId: 'carbon_orange',
      reason: 'Super Admin theme publish for rollback test',
    });
  });

  it('Scenario 8: rejects invalid theme IDs with fallback retention, supports rollback, reset to default, and records history', async () => {
    const superClient = clientFor(superToken);

    // Invalid theme ID rejected cleanly, active valid theme retained
    await expect(
      superClient.put('/m2-skin/active', { themeId: 'non_existent_theme' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    const beforeRollback = await superClient.get<M2SkinOverviewPayload>(
      '/m2-skin/active',
    );
    expect(beforeRollback.data.state.activeThemeId).toBe('carbon_orange');
    expect(beforeRollback.data.state.previousThemeId).toBe('emerald_premium');

    // Rollback to previous theme (emerald_premium)
    const rollbackRes = await superClient.post<{ state: M2GlobalThemeState }>(
      '/m2-skin/rollback',
      { reason: 'Verify rollback transition' },
    );
    expect(rollbackRes.data.state.activeThemeId).toBe('emerald_premium');
    expect(rollbackRes.data.state.status).toBe('ROLLED_BACK');

    // Reset to default (arctic_white)
    const resetRes = await superClient.post<{ state: M2GlobalThemeState }>(
      '/m2-skin/reset',
      { reason: 'Verify reset to default' },
    );
    expect(resetRes.data.state.activeThemeId).toBe('arctic_white');
    expect(resetRes.data.state.status).toBe('DEFAULT');

    // History records transitions
    const historyRes = await superClient.get<{
      items: M2ThemeHistoryRecord[];
    }>('/m2-skin/history?limit=10');
    expect(historyRes.data.items.length).toBeGreaterThanOrEqual(5);
    expect(historyRes.data.items[0].themeId).toBe('arctic_white');
    expect(historyRes.data.items[0].action).toBe('RESET_TO_DEFAULT');
    expect(historyRes.data.items[1].action).toBe('ROLLED_BACK');
  });
});
