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
  | 'organizations'
  | 'roles'
  | 'team'
  | 'verification'
  | 'personnel'
  | 'audit';

export interface NavItem {
  readonly id: NavViewId;
  readonly path: string;
  readonly label: string;
  readonly description: string;
}

const ALL_NAV_ITEMS: Record<NavViewId, NavItem> = {
  overview: {
    id: 'overview',
    path: '/overview',
    label: 'Overview',
    description: 'Workspace summary and active modules',
  },
  users: {
    id: 'users',
    path: '/org/users',
    label: 'Users',
    description: 'Organization users, status, and seat usage',
  },
  invites: {
    id: 'invites',
    path: '/org/invites',
    label: 'Invites',
    description: 'User invitations and expiration tracking',
  },
  permissions: {
    id: 'permissions',
    path: '/org/permissions',
    label: 'Permissions',
    description: 'Granular module and action permissions',
  },
  org_profile: {
    id: 'org_profile',
    path: '/org/profile',
    label: 'Organization Profile',
    description: 'Organization profile, settings, and members',
  },
  subscription: {
    id: 'subscription',
    path: '/org/subscription',
    label: 'Subscription',
    description: 'Current plan, expiry date, approval status, and renewal',
  },
  plans: {
    id: 'plans',
    path: '/plans',
    label: 'Plans',
    description: 'Subscription plans, pricing, and limits',
  },
  billing: {
    id: 'billing',
    path: '/billing',
    label: 'Billing',
    description: 'Subscription approvals, renewals, and lifecycle status',
  },
  payments: {
    id: 'payments',
    path: '/payments',
    label: 'Payments',
    description: 'Payment transactions, verification status, and receipts',
  },
  modules: {
    id: 'modules',
    path: '/modules',
    label: 'Modules',
    description: 'Validation, Collect, and Analysis foundations',
  },
  activity: {
    id: 'activity',
    path: '/activity',
    label: 'My Activity & Sessions',
    description: 'Personal account sessions and recent activity',
  },
  queue: {
    id: 'queue',
    path: '/org/queue',
    label: 'Review',
    description: 'Review and approve organization submissions',
  },
  my_submissions: {
    id: 'my_submissions',
    path: '/org/submissions',
    label: 'My Submissions',
    description: 'Create, submit, and track your task submissions',
  },
  submission_history: {
    id: 'submission_history',
    path: '/org/submissions/history',
    label: 'History',
    description: 'Completed approval decisions and forwarding status',
  },
  files: {
    id: 'files',
    path: '/org/files',
    label: 'Files',
    description: 'Upload, download, share, and manage organization files',
  },
  exports: {
    id: 'exports',
    path: '/org/exports',
    label: 'Exports',
    description: 'Generate Excel, CSV, and formatted PDF exports',
  },
  validation: {
    id: 'validation',
    path: '/modules/validation',
    label: 'Validation',
    description: 'Validate bank accounts in Excel workbooks and resolve errors',
  },
  collect: {
    id: 'collect',
    path: '/modules/collect',
    label: 'Collect',
    description: 'Offline-capable field data collection, form sync, and approval routing',
  },
  analysis: {
    id: 'analysis',
    path: '/modules/analysis',
    label: 'Analysis',
    description: 'Dynamic pivot tables, multi-field filters, statistical summaries, and chart reports',
  },
  reports: {
    id: 'reports',
    path: '/reports',
    label: 'Reports',
    description: 'Role-scoped unified reporting, dashboards, saved reports, and scheduled exports',
  },
  sync_jobs: {
    id: 'sync_jobs',
    path: '/sync-jobs',
    label: 'Sync & Jobs',
    description: 'Offline synchronization queue recovery and persistent background jobs monitor',
  },
  organizations: {
    id: 'organizations',
    path: '/organizations',
    label: 'Organizations',
    description: 'Manage tenant workspaces and seat limits',
  },
  roles: {
    id: 'roles',
    path: '/admin/roles',
    label: 'Roles & Access',
    description: 'Manage platform roles and permission assignments',
  },
  team: {
    id: 'team',
    path: '/org/team',
    label: 'Team & Limits',
    description: 'Organization seats and subscription status',
  },
  verification: {
    id: 'verification',
    path: '/org/verification',
    label: 'Geo-Biometric',
    description: 'Consent-backed face capture and GPS authorization',
  },
  personnel: {
    id: 'personnel',
    path: '/personnel',
    label: 'Personnel Credentials',
    description: 'Profile registry, modification, financial details, and security reset',
  },
  audit: {
    id: 'audit',
    path: '/audit',
    label: 'Audit Trail',
    description: 'Verified security and access audit events',
  },
};

const ROLE_VIEW_ALLOWLIST: Record<PlatformRole, readonly NavViewId[]> = {
  super_admin: [
    'overview',
    'organizations',
    'users',
    'plans',
    'billing',
    'payments',
    'validation',
    'collect',
    'analysis',
    'reports',
    'sync_jobs',
    'files',
    'exports',
    'roles',
    'modules',
    'verification',
    'personnel',
    'audit',
    'activity',
  ],
  org_admin: [
    'overview',
    'users',
    'invites',
    'permissions',
    'org_profile',
    'subscription',
    'plans',
    'payments',
    'team',
    'validation',
    'collect',
    'analysis',
    'reports',
    'sync_jobs',
    'queue',
    'submission_history',
    'files',
    'exports',
    'modules',
    'verification',
    'personnel',
    'audit',
    'activity',
  ],
  org_user: [
    'overview',
    'validation',
    'collect',
    'analysis',
    'reports',
    'sync_jobs',
    'my_submissions',
    'submission_history',
    'files',
    'exports',
    'modules',
    'verification',
    'personnel',
    'activity',
  ],
};

const ROLE_CUSTOM_LABELS: Partial<
  Record<PlatformRole, Partial<Record<NavViewId, string>>>
> = {
  super_admin: {
    overview: 'Platform Overview',
    users: 'Users',
    reports: 'Unified Reports',
    modules: 'Modules',
    audit: 'Audit Trail',
  },
  org_admin: {
    overview: 'Overview',
    reports: 'Unified Reports',
    audit: 'Activity Log',
  },
  org_user: {
    overview: 'Overview',
    reports: 'My Reports',
    modules: 'Modules',
    activity: 'My Activity',
  },
};

export function getNavigationForRole(role: PlatformRole): readonly NavItem[] {
  const allowed = ROLE_VIEW_ALLOWLIST[role];
  const labels = ROLE_CUSTOM_LABELS[role] ?? {};
  return allowed.map((id) => ({
    ...ALL_NAV_ITEMS[id],
    label: labels[id] ?? ALL_NAV_ITEMS[id].label,
  }));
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
    normalized === '/reset-password'
  ) {
    return null;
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
