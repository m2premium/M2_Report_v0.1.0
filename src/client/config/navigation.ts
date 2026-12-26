import type { ModuleId } from '../../shared/registry/moduleRegistry.ts';
import type { PlatformRole } from '../../shared/types/tenant.ts';

export type NavViewId =
  | 'overview'
  | 'users'
  | 'invites'
  | 'permissions'
  | 'org_profile'
  | 'subscription'
  | 'plans'
  | 'billing'
  | 'payments'
  | 'modules'
  | 'activity'
  | 'notifications'
  | 'queue'
  | 'my_submissions'
  | 'submission_history'
  | 'files'
  | 'exports'
  | 'validation'
  | 'collect'
  | 'analysis'
  | 'reports'
  | 'sync_jobs'
  | 'attendance_gps'
  | 'payroll'
  | 'skin'
  | 'security'
  | 'organizations'
  | 'roles'
  | 'team'
  | 'personnel'
  | 'settings'
  | 'help'
  | 'audit'
  | 'terms'
  | 'chat'
  | 'ask_alpha';

export type NavSectionId =
  | 'core'
  | 'workspace'
  | 'administration'
  | 'account';

export interface NavItem {
  readonly id: NavViewId;
  readonly path: string;
  readonly label: string;
  readonly description: string;
  readonly section: NavSectionId;
  readonly moduleId?: ModuleId;
}

export interface NavSectionGroup {
  readonly id: NavSectionId;
  readonly title: string;
  readonly items: readonly NavItem[];
}

const ALL_NAV_ITEMS: Record<NavViewId, NavItem> = {
  overview: {
    id: 'overview',
    path: '/overview',
    label: 'Dashboard',
    description: 'Workspace summary, live analytics, and module launcher',
    section: 'core',
  },
  validation: {
    id: 'validation',
    path: '/modules/validation',
    label: 'M2 Validation',
    description: 'Validate bank accounts in Excel workbooks and resolve errors',
    section: 'core',
    moduleId: 'm2-validation',
  },
  collect: {
    id: 'collect',
    path: '/modules/collect',
    label: 'M2 Collect',
    description: 'Offline-capable field data collection, form sync, and approval routing',
    section: 'core',
    moduleId: 'm2-collect',
  },
  analysis: {
    id: 'analysis',
    path: '/modules/analysis',
    label: 'M2 Analysis',
    description: 'Dynamic pivot tables, multi-field filters, statistical summaries, and chart reports',
    section: 'core',
    moduleId: 'm2-analysis',
  },
  reports: {
    id: 'reports',
    path: '/reports',
    label: 'Executive Dashboards',
    description: 'Role-scoped executive dashboards, unified analysis, and scheduled exports',
    section: 'core',
    moduleId: 'm2-reporting',
  },
  sync_jobs: {
    id: 'sync_jobs',
    path: '/sync-jobs',
    label: 'Synchronization',
    description: 'Offline synchronization queue recovery and persistent background jobs monitor',
    section: 'core',
    moduleId: 'm2-sync-jobs',
  },
  attendance_gps: {
    id: 'attendance_gps',
    path: '/attendance-gps',
    label: 'Attendance & GPS',
    description: 'GPS-only attendance: morning clock-in and evening clock-out with 8 hours in between',
    section: 'core',
    moduleId: 'm2-attendance-gps',
  },
  payroll: {
    id: 'payroll',
    path: '/payroll',
    label: 'Payroll',
    description: 'Organization payroll list, bank details & selective export for Finance or Bank',
    section: 'core',
  },
  skin: {
    id: 'skin',
    path: '/modules/skin',
    label: 'M2 Skin',
    description: 'Centralized global theme presets, live preview, and real-time synchronization',
    section: 'core',
    moduleId: 'm2-skin',
  },
  security: {
    id: 'security',
    path: '/security',
    label: 'Security & Monitoring',
    description: 'Security monitoring, active sessions, alerts, audit integrity, and data retention',
    section: 'core',
    moduleId: 'm2-security',
  },
  modules: {
    id: 'modules',
    path: '/modules',
    label: 'All Modules',
    description: 'Browse authorized platform modules and capabilities',
    section: 'workspace',
  },
  queue: {
    id: 'queue',
    path: '/org/queue',
    label: 'Review Queue',
    description: 'Review and approve organization submissions',
    section: 'workspace',
  },
  my_submissions: {
    id: 'my_submissions',
    path: '/org/submissions',
    label: 'My Submissions',
    description: 'Create, submit, and track your task submissions',
    section: 'workspace',
  },
  submission_history: {
    id: 'submission_history',
    path: '/org/submissions/history',
    label: 'Submission History',
    description: 'Completed approval decisions and forwarding status',
    section: 'workspace',
  },
  files: {
    id: 'files',
    path: '/org/files',
    label: 'Files',
    description: 'Upload, download, share, and manage organization files',
    section: 'workspace',
  },
  exports: {
    id: 'exports',
    path: '/org/exports',
    label: 'Exports',
    description: 'Generate Excel, CSV, and formatted PDF exports',
    section: 'workspace',
  },
  organizations: {
    id: 'organizations',
    path: '/organizations',
    label: 'Organizations',
    description: 'Manage tenant workspaces and seat limits',
    section: 'administration',
  },
  users: {
    id: 'users',
    path: '/org/users',
    label: 'Users',
    description: 'Organization users, status, and seat usage',
    section: 'administration',
  },
  invites: {
    id: 'invites',
    path: '/org/invites',
    label: 'Invites',
    description: 'User invitations and expiration tracking',
    section: 'administration',
  },
  permissions: {
    id: 'permissions',
    path: '/org/permissions',
    label: 'Permissions',
    description: 'Granular module and action permissions',
    section: 'administration',
  },
  org_profile: {
    id: 'org_profile',
    path: '/org/profile',
    label: 'Organization Profile',
    description: 'Organization profile, settings, and members',
    section: 'administration',
  },
  team: {
    id: 'team',
    path: '/org/team',
    label: 'Team & Limits',
    description: 'Organization seats and subscription status',
    section: 'administration',
  },
  roles: {
    id: 'roles',
    path: '/admin/roles',
    label: 'Roles & Access',
    description: 'Manage platform roles and permission assignments',
    section: 'administration',
  },
  plans: {
    id: 'plans',
    path: '/plans',
    label: 'Plans',
    description: 'Subscription plans, pricing, and limits',
    section: 'administration',
  },
  billing: {
    id: 'billing',
    path: '/billing',
    label: 'Billing',
    description: 'Subscription approvals, renewals, and lifecycle status',
    section: 'administration',
  },
  subscription: {
    id: 'subscription',
    path: '/org/subscription',
    label: 'Subscription',
    description: 'Current plan, expiry date, approval status, and renewal',
    section: 'administration',
  },
  payments: {
    id: 'payments',
    path: '/payments',
    label: 'Payments',
    description: 'Payment transactions, verification status, and receipts',
    section: 'administration',
  },
  audit: {
    id: 'audit',
    path: '/audit',
    label: 'Audit Trail',
    description: 'Verified security and access audit events',
    section: 'administration',
  },
  terms: {
    id: 'terms',
    path: '/admin/terms',
    label: 'Terms & Consent',
    description: 'Manage M2 Terms & Conditions versions and Team Admin acceptances',
    section: 'administration',
  },
  activity: {
    id: 'activity',
    path: '/activity',
    label: 'My Activities',
    description: 'Personal account sessions, permissions, and recent activity',
    section: 'account',
  },
  notifications: {
    id: 'notifications',
    path: '/notifications',
    label: 'Notifications',
    description: 'Workflow updates, registration alerts, and sync notices',
    section: 'account',
  },
  personnel: {
    id: 'personnel',
    path: '/personnel',
    label: 'User Profile',
    description: 'Personnel credentials, profile modification, financial details, and security',
    section: 'account',
  },
  settings: {
    id: 'settings',
    path: '/settings',
    label: 'Settings',
    description: 'Account security, active sessions, and workspace preferences',
    section: 'account',
  },
  help: {
    id: 'help',
    path: '/help',
    label: 'Help & Support',
    description: 'Module workflows, documentation, and role access guidance',
    section: 'account',
  },
  chat: {
    id: 'chat',
    path: '/chat',
    label: 'CHAT',
    description: 'Direct, organization, and support messaging with voice and files',
    section: 'account',
  },
  ask_alpha: {
    id: 'ask_alpha',
    path: '/ask-alpha',
    label: 'ASK ALPHA',
    description: 'Bilingual AI assistant & live module health & maintenance monitor',
    section: 'account',
  },
};

const ROLE_VIEW_ALLOWLIST: Record<PlatformRole, readonly NavViewId[]> = {
  super_admin: [
    'overview',
    'validation',
    'collect',
    'analysis',
    'reports',
    'sync_jobs',
    'attendance_gps',
    'payroll',
    'skin',
    'security',
    'modules',
    'files',
    'exports',
    'organizations',
    'users',
    'roles',
    'plans',
    'billing',
    'payments',
    'audit',
    'terms',
    'activity',
    'notifications',
    'personnel',
    'chat',
    'ask_alpha',
    'settings',
    'help',
  ],
  org_admin: [
    'overview',
    'validation',
    'collect',
    'analysis',
    'reports',
    'attendance_gps',
    'payroll',
    'queue',
    'submission_history',
    'files',
    'exports',
    'modules',
    'users',
    'invites',
    'permissions',
    'org_profile',
    'team',
    'subscription',
    'plans',
    'payments',
    'audit',
    'activity',
    'notifications',
    'personnel',
    'chat',
    'ask_alpha',
    'settings',
    'help',
  ],
  org_user: [
    'overview',
    'validation',
    'collect',
    'analysis',
    'attendance_gps',
    'my_submissions',
    'submission_history',
    'files',
    'exports',
    'activity',
    'notifications',
    'personnel',
    'chat',
    'ask_alpha',
    'settings',
    'help',
  ],
};

const ROLE_CUSTOM_LABELS: Partial<
  Record<PlatformRole, Partial<Record<NavViewId, string>>>
> = {
  super_admin: {
    audit: 'Audit Trail',
    security: 'Security & Monitoring',
    payroll: 'Payroll Module',
  },
  org_admin: {
    audit: 'Activity Log',
  },
};

const SECTION_META: readonly { id: NavSectionId; title: string }[] = [
  { id: 'core', title: 'Modules' },
  { id: 'workspace', title: 'Operations' },
  { id: 'administration', title: 'Administration' },
  { id: 'account', title: 'Account & Support' },
];

export function getNavItemById(id: NavViewId, role?: PlatformRole): NavItem {
  const base = ALL_NAV_ITEMS[id];
  if (!role) return base;
  const custom = ROLE_CUSTOM_LABELS[role]?.[id];
  return custom ? { ...base, label: custom } : base;
}

export function getNavigationForRole(
  role: PlatformRole,
  authorizedModuleIds?: ReadonlySet<ModuleId>,
): readonly NavItem[] {
  const allowed = ROLE_VIEW_ALLOWLIST[role];
  const labels = ROLE_CUSTOM_LABELS[role] ?? {};
  return allowed
    .filter((id) => {
      if (!authorizedModuleIds || role !== 'org_user') {
        return true;
      }
      const modId = ALL_NAV_ITEMS[id].moduleId;
      return !modId || authorizedModuleIds.has(modId);
    })
    .map((id) => ({
      ...ALL_NAV_ITEMS[id],
      label: labels[id] ?? ALL_NAV_ITEMS[id].label,
    }));
}

export function getGroupedNavigationForRole(
  role: PlatformRole,
  authorizedModuleIds?: ReadonlySet<ModuleId>,
): readonly NavSectionGroup[] {
  const flat = getNavigationForRole(role, authorizedModuleIds);
  return SECTION_META.map((sec) => ({
    id: sec.id,
    title: sec.title,
    items: flat.filter((item) => item.section === sec.id),
  })).filter((group) => group.items.length > 0);
}

export function canRoleAccessView(role: PlatformRole, view: NavViewId): boolean {
  return ROLE_VIEW_ALLOWLIST[role].includes(view);
}

export function pathnameForView(view: NavViewId): string {
  return ALL_NAV_ITEMS[view].path;
}

export function viewFromPathname(pathname: string): NavViewId | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (
    normalized === '/' ||
    normalized === '/login' ||
    normalized === '/super-admin-login' ||
    normalized === '/activate' ||
    normalized === '/reset-password' ||
    normalized === '/register'
  ) {
    return null;
  }
  if (normalized === '/org/verification') {
    return 'attendance_gps';
  }
  const match = Object.values(ALL_NAV_ITEMS).find(
    (item) => item.path === normalized,
  );
  return match ? match.id : 'overview';
}

export function getRoleDisplayLabel(role: PlatformRole): string {
  if (role === 'super_admin') {
    return 'Super Admin';
  }
  if (role === 'org_admin') {
    return 'Team Admin';
  }
  return 'User';
}
