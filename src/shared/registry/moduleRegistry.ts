import type { PermissionKey, PlatformRole } from '../types/tenant.ts';
import { ROLE_PERMISSIONS } from '../types/tenant.ts';

export type ModuleId =
  | 'm2-core'
  | 'm2-users'
  | 'm2-approval'
  | 'm2-storage'
  | 'm2-validation'
  | 'm2-collect'
  | 'm2-analysis'
  | 'm2-reporting'
  | 'm2-sync-jobs'
  | 'm2-attendance-gps'
  | 'm2-skin'
  | 'm2-security';

export type ModuleStatus = 'operational' | 'foundation_ready' | 'disabled';

export type ModuleLifecycleState =
  | 'active'
  | 'registered'
  | 'deprecated'
  | 'maintenance';

export type SupportedPlatform = 'web' | 'android' | 'ios' | 'tablet';

export interface ModuleDefinition {
  readonly id: ModuleId;
  readonly displayName: string;
  readonly version: string;
  readonly schemaVersion: number;
  readonly minCoreVersion: string;
  readonly compatibleApiVersions: readonly string[];
  readonly migrationKeys: readonly string[];
  readonly description: string;
  readonly status: ModuleStatus;
  readonly dependencies: readonly ModuleId[];
  readonly requiredPermissions: readonly PermissionKey[];
  readonly apiNamespace: `/api/v1/${string}`;
  readonly lifecycleState: ModuleLifecycleState;
  readonly supportedPlatforms: readonly SupportedPlatform[];
  readonly routePath: string;
}

/**
 * Single authoritative module registry for M2 Report.
 * Do not duplicate module definitions elsewhere in client or server code.
 */
export const AUTHORITATIVE_MODULES: readonly ModuleDefinition[] = [
  {
    id: 'm2-core',
    displayName: 'Core Platform Services',
    version: '0.3.0',
    schemaVersion: 3,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['000_core', '001_auth', '002_orgs', '003_subscriptions'],
    description:
      'Multi-tenant isolation, role-based access control, structured audit logging, versioned API routing, and subscription billing.',
    status: 'operational',
    dependencies: [],
    requiredPermissions: ['org:read'],
    apiNamespace: '/api/v1/platform',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/platform',
  },
  {
    id: 'm2-users',
    displayName: 'User Management & Permissions',
    version: '0.4.0',
    schemaVersion: 4,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['004_user_invitations_and_permissions'],
    description:
      'Tenant-scoped user lifecycle, secure single-use invitations, granular module permissions, and subscription seat enforcement.',
    status: 'operational',
    dependencies: ['m2-core'],
    requiredPermissions: ['org:members:read'],
    apiNamespace: '/api/v1/org/users',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/org/users',
  },
  {
    id: 'm2-approval',
    displayName: 'Approval & Submission Workflow',
    version: '0.5.0',
    schemaVersion: 5,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['005_approval_submission_workflow'],
    description:
      'Organization-level task submission, immutable snapshots, administrator review/approval, and idempotent central server forwarding.',
    status: 'operational',
    dependencies: ['m2-core', 'm2-users'],
    requiredPermissions: ['org:read'],
    apiNamespace: '/api/v1/org/submissions',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/org/queue',
  },
  {
    id: 'm2-storage',
    displayName: 'File Storage & Export Engine',
    version: '0.6.0',
    schemaVersion: 6,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['006_file_storage_and_export_engine'],
    description:
      'Centralized tenant-isolated file storage, integrity validation, expiring share links, streaming Excel/CSV exports, and branded PDF reports.',
    status: 'operational',
    dependencies: ['m2-core', 'm2-approval'],
    requiredPermissions: ['org:files:read'],
    apiNamespace: '/api/v1/org/files',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/org/files',
  },
  {
    id: 'm2-validation',
    displayName: 'M2 Validation',
    version: '0.7.0',
    schemaVersion: 7,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['007_m2_validation_engine'],
    description:
      'Excel workbook ingestion, column mapping, bank verification, editable correction grid, and reporting exports.',
    status: 'operational',
    dependencies: ['m2-core', 'm2-users', 'm2-approval', 'm2-storage'],
    requiredPermissions: ['module:validation:access'],
    apiNamespace: '/api/v1/validation',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/modules/validation',
  },
  {
    id: 'm2-collect',
    displayName: 'M2 Collect',
    version: '0.8.0',
    schemaVersion: 8,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['008_m2_collect_engine'],
    description:
      'Multi-source offline-capable data collection with versioned forms, nested repeatable sections, sync queue recovery, and approval routing.',
    status: 'operational',
    dependencies: ['m2-core', 'm2-users', 'm2-approval', 'm2-storage', 'm2-validation'],
    requiredPermissions: ['module:collect:access'],
    apiNamespace: '/api/v1/collect',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/modules/collect',
  },
  {
    id: 'm2-analysis',
    displayName: 'M2 Analysis',
    version: '0.9.0',
    schemaVersion: 9,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['009_m2_analysis_engine'],
    description:
      'Dynamic data analysis, interactive pivot tables, multi-field filters, statistical summaries, chart builder, time-series trends, and Module 006 export integration.',
    status: 'operational',
    dependencies: [
      'm2-core',
      'm2-users',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
    ],
    requiredPermissions: ['module:analysis:access'],
    apiNamespace: '/api/v1/analysis',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/modules/analysis',
  },
  {
    id: 'm2-reporting',
    displayName: 'Dashboard & Analysis Engine',
    version: '0.10.0',
    schemaVersion: 10,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['010_dashboard_and_reporting_engine'],
    description:
      'Role-specific live dashboards, unified cross-module analysis engine, date-range and entity filters, background analysis execution, and Module 006 export integration.',
    status: 'operational',
    dependencies: [
      'm2-core',
      'm2-users',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
      'm2-analysis',
    ],
    requiredPermissions: ['module:reporting:access'],
    apiNamespace: '/api/v1/reports',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/reports',
  },
  {
    id: 'm2-sync-jobs',
    displayName: 'Offline Sync & Background Jobs',
    version: '0.11.0',
    schemaVersion: 11,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['011_offline_sync_and_background_jobs'],
    description:
      'Durable offline synchronization queue, conflict/validation recovery, and persistent asynchronous background job engine with retries and startup crash recovery.',
    status: 'operational',
    dependencies: [
      'm2-core',
      'm2-users',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
      'm2-analysis',
      'm2-reporting',
    ],
    requiredPermissions: ['module:sync_jobs:access'],
    apiNamespace: '/api/v1/jobs',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/sync-jobs',
  },
  {
    id: 'm2-attendance-gps',
    displayName: 'Attendance & GPS',
    version: '0.12.0',
    schemaVersion: 12,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['012_attendance_and_gps_module'],
    description:
      'Independent GPS coordinate capture and daily 8-hour attendance tracking with LGA-locked clock-out verification.',
    status: 'operational',
    dependencies: ['m2-core'],
    requiredPermissions: ['module:attendance_gps:access'],
    apiNamespace: '/api/v1/attendance-gps',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/attendance-gps',
  },
  {
    id: 'm2-skin',
    displayName: 'M2 Skin',
    version: '1.0.0',
    schemaVersion: 13,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['013_m2_skin_global_theme_engine'],
    description:
      'Centralized global application theme engine managing authoritative presets, live preview, rollback, and real-time multi-session theme synchronization.',
    status: 'operational',
    dependencies: ['m2-core'],
    requiredPermissions: ['module:skin:access'],
    apiNamespace: '/api/v1/m2-skin',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/modules/skin',
  },
  {
    id: 'm2-security',
    displayName: 'Security & Monitoring',
    version: '0.12.0',
    schemaVersion: 14,
    minCoreVersion: '0.1.0',
    compatibleApiVersions: ['v1'],
    migrationKeys: ['014_security_audit_and_monitoring_engine'],
    description:
      'Central security enforcement, tamper-evident audit logging, real-time system health monitoring, security alerts, backup verification, and data retention controls.',
    status: 'operational',
    dependencies: ['m2-core', 'm2-users'],
    requiredPermissions: ['module:security:access'],
    apiNamespace: '/api/v1/security',
    lifecycleState: 'active',
    supportedPlatforms: ['web', 'android', 'ios', 'tablet'],
    routePath: '/security',
  },
] as const;

const MODULE_MAP = new Map<ModuleId, ModuleDefinition>(
  AUTHORITATIVE_MODULES.map((mod) => [mod.id, mod]),
);

export function getAuthoritativeModules(): readonly ModuleDefinition[] {
  return AUTHORITATIVE_MODULES;
}

export function getModuleById(id: ModuleId): ModuleDefinition | undefined {
  return MODULE_MAP.get(id);
}

export const SUPER_ADMIN_ONLY_MODULE_IDS: ReadonlySet<ModuleId> = new Set<ModuleId>([
  'm2-sync-jobs',
  'm2-skin',
  'm2-security',
]);

export function isModuleVisibleForRole(
  moduleId: ModuleId,
  role: PlatformRole,
): boolean {
  if (role === 'super_admin') {
    return true;
  }
  return !SUPER_ADMIN_ONLY_MODULE_IDS.has(moduleId);
}

export function getModulesForRole(role: PlatformRole): readonly ModuleDefinition[] {
  const granted = new Set<PermissionKey>(ROLE_PERMISSIONS[role]);
  return AUTHORITATIVE_MODULES.filter(
    (mod) =>
      isModuleVisibleForRole(mod.id, role) &&
      mod.requiredPermissions.every((perm) => granted.has(perm)),
  );
}

export interface RegistryValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateModuleRegistry(
  modules: readonly ModuleDefinition[] = AUTHORITATIVE_MODULES,
): RegistryValidationResult {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenNamespaces = new Set<string>();

  for (const mod of modules) {
    if (seenIds.has(mod.id)) {
      errors.push(`Duplicate module ID: ${mod.id}`);
    }
    seenIds.add(mod.id);

    if (seenNamespaces.has(mod.apiNamespace)) {
      errors.push(`Duplicate API namespace: ${mod.apiNamespace}`);
    }
    seenNamespaces.add(mod.apiNamespace);

    if (!mod.apiNamespace.startsWith('/api/v1/')) {
      errors.push(`Invalid API namespace for ${mod.id}: ${mod.apiNamespace}`);
    }
  }

  for (const mod of modules) {
    for (const dep of mod.dependencies) {
      if (!seenIds.has(dep)) {
        errors.push(`Module ${mod.id} depends on unknown module: ${dep}`);
      }
      if (dep === mod.id) {
        errors.push(`Module ${mod.id} cannot depend on itself`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
