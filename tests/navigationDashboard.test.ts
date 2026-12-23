import { describe, expect, it } from 'vitest';
import {
  canRoleAccessView,
  getGroupedNavigationForRole,
  getNavItemById,
  getNavigationForRole,
  getRoleDisplayLabel,
  pathnameForView,
  viewFromPathname,
  type NavViewId,
} from '../src/client/config/navigation.ts';
import type { ModuleId } from '../src/shared/registry/moduleRegistry.ts';

describe('M2 Report Global Navigation & Role Access Configuration', () => {
  const REQUIRED_CORE_LABELS = [
    'Dashboard',
    'M2 Validation',
    'M2 Collect',
    'M2 Analysis',
    'Reports',
    'Attendance & GPS',
    'My Activities',
    'Notifications',
    'User Profile',
    'Settings',
    'Help & Support',
  ];

  it('1) exposes the complete LAMISPlus-inspired navigation hierarchy for all roles while hiding Super Admin-only modules', () => {
    const roles = ['super_admin', 'org_admin', 'org_user'] as const;
    for (const role of roles) {
      const items = getNavigationForRole(role);
      const ids = items.map((item) => item.id);
      const labels = items.map((item) => item.label);
      for (const required of REQUIRED_CORE_LABELS) {
        expect(labels).toContain(required);
      }

      if (role === 'super_admin') {
        expect(ids).toContain('sync_jobs');
        expect(ids).toContain('skin');
        expect(ids).toContain('security');
      } else {
        expect(ids).not.toContain('sync_jobs');
        expect(ids).not.toContain('skin');
        expect(ids).not.toContain('security');
      }

      const grouped = getGroupedNavigationForRole(role);
      expect(grouped.map((g) => g.id)).toEqual([
        'core',
        'workspace',
        'administration',
        'account',
      ].filter((secId) => !(role === 'org_user' && secId === 'administration')));
    }
  });

  it('2) enforces strict RBAC view allowlists across super_admin, org_admin, and org_user', () => {
    const orgUserForbidden: NavViewId[] = [
      'organizations',
      'roles',
      'billing',
      'users',
      'invites',
      'permissions',
      'org_profile',
      'team',
      'subscription',
      'plans',
      'payments',
      'queue',
      'audit',
      'sync_jobs',
      'skin',
      'security',
    ];
    for (const viewId of orgUserForbidden) {
      expect(canRoleAccessView('org_user', viewId)).toBe(false);
    }

    expect(canRoleAccessView('org_admin', 'organizations')).toBe(false);
    expect(canRoleAccessView('org_admin', 'roles')).toBe(false);
    expect(canRoleAccessView('org_admin', 'billing')).toBe(false);
    expect(canRoleAccessView('org_admin', 'sync_jobs')).toBe(false);
    expect(canRoleAccessView('org_admin', 'skin')).toBe(false);
    expect(canRoleAccessView('org_admin', 'security')).toBe(false);
    expect(canRoleAccessView('org_admin', 'users')).toBe(true);
    expect(canRoleAccessView('org_admin', 'queue')).toBe(true);

    expect(canRoleAccessView('super_admin', 'organizations')).toBe(true);
    expect(canRoleAccessView('super_admin', 'roles')).toBe(true);
    expect(canRoleAccessView('super_admin', 'billing')).toBe(true);
    expect(canRoleAccessView('super_admin', 'sync_jobs')).toBe(true);
    expect(canRoleAccessView('super_admin', 'skin')).toBe(true);
    expect(canRoleAccessView('super_admin', 'security')).toBe(true);
    expect(canRoleAccessView('super_admin', 'notifications')).toBe(true);
    expect(canRoleAccessView('super_admin', 'settings')).toBe(true);
    expect(canRoleAccessView('super_admin', 'help')).toBe(true);
  });

  it('3) filters org_user module navigation items using granular authorizedModuleIds while keeping core non-module views', () => {
    const restrictedModules = new Set<ModuleId>(['m2-collect']);
    const navItems = getNavigationForRole('org_user', restrictedModules);
    const ids = navItems.map((i) => i.id);

    expect(ids).toContain('overview');
    expect(ids).toContain('collect');
    expect(ids).toContain('activity');
    expect(ids).toContain('notifications');
    expect(ids).toContain('personnel');
    expect(ids).toContain('settings');
    expect(ids).toContain('help');

    // Restricted modules are hidden from org_user navigation
    expect(ids).not.toContain('validation');
    expect(ids).not.toContain('analysis');
    expect(ids).not.toContain('reports');
    expect(ids).not.toContain('sync_jobs');

    // Team Admin retains allowed operational navigation, never Super Admin-only modules
    const adminIds = getNavigationForRole('org_admin', restrictedModules).map(
      (i) => i.id,
    );
    expect(adminIds).toContain('validation');
    expect(adminIds).toContain('analysis');
    expect(adminIds).toContain('reports');
    expect(adminIds).not.toContain('sync_jobs');
    expect(adminIds).not.toContain('skin');
    expect(adminIds).not.toContain('security');
  });

  it('4) resolves paths and views cleanly including new notifications, settings, help, and public auth routes', () => {
    const roundtrips: readonly NavViewId[] = [
      'overview',
      'validation',
      'collect',
      'analysis',
      'reports',
      'sync_jobs',
      'attendance_gps',
      'activity',
      'notifications',
      'personnel',
      'settings',
      'help',
      'organizations',
      'users',
      'audit',
    ];

    for (const viewId of roundtrips) {
      const path = pathnameForView(viewId);
      expect(path.startsWith('/')).toBe(true);
      expect(viewFromPathname(path)).toBe(viewId);
      expect(viewFromPathname(`${path}/`)).toBe(viewId);
    }

    // Auth / activation / password reset routes remain unauthenticated entrypoints
    expect(viewFromPathname('/')).toBeNull();
    expect(viewFromPathname('/login')).toBeNull();
    expect(viewFromPathname('/super-admin-login')).toBeNull();
    expect(viewFromPathname('/activate')).toBeNull();
    expect(viewFromPathname('/reset-password')).toBeNull();

    // Unknown authenticated path falls back to overview
    expect(viewFromPathname('/unknown-route')).toBe('overview');

    expect(getRoleDisplayLabel('super_admin')).toBe('Super Admin');
    expect(getRoleDisplayLabel('org_admin')).toBe('Team Admin');
    expect(getRoleDisplayLabel('org_user')).toBe('User');
    expect(getNavItemById('audit', 'org_admin').label).toBe('Activity Log');
    expect(getNavItemById('audit', 'super_admin').label).toBe('Audit Trail');
  });
});
