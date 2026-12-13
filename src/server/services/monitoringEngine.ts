import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, count, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  backgroundJobs,
  collectSyncLogs,
  exportJobs,
  moduleRegistryStates,
  registrationNotifications,
  securityAlerts,
} from '../../db/schema.ts';
import { validateModuleRegistry } from '../../shared/registry/moduleRegistry.ts';
import type {
  HealthState,
  ServiceHealthCheckItem,
  SystemHealthOverview,
} from '../../shared/types/security.ts';
import { getServerEnv } from '../config/env.ts';

const SERVER_STARTED_AT = Date.now();

const EXPECTED_CORE_TABLES = [
  'users',
  'organizations',
  'organization_memberships',
  'auth_sessions',
  'password_reset_tokens',
  'audit_events',
  'organization_audit_events',
  'subscription_plans',
  'organization_subscriptions',
  'user_invitations',
  'submissions',
  'stored_files',
  'export_jobs',
  'validation_jobs',
  'collect_forms',
  'collect_records',
  'saved_analyses',
  'saved_reports',
  'background_jobs',
  'attendance_sessions',
  'gps_capture_logs',
  'm2_global_themes',
  'security_alerts',
  'platform_backups',
  'data_retention_runs',
] as const;

export async function checkDatabaseHealth(): Promise<{
  status: HealthState;
  latencyMs: number | null;
  message: string;
}> {
  const startedAt = Date.now();
  try {
    await db.execute(sql`SELECT 1`);
    const latencyMs = Date.now() - startedAt;
    return {
      status: latencyMs > 1500 ? 'WARNING' : 'OPERATIONAL',
      latencyMs,
      message:
        latencyMs > 1500
          ? `PostgreSQL responded slowly (${latencyMs} ms).`
          : `PostgreSQL connection healthy (${latencyMs} ms).`,
    };
  } catch (err) {
    return {
      status: 'FAILED',
      latencyMs: Date.now() - startedAt,
      message:
        err instanceof Error
          ? `PostgreSQL check failed: ${err.message}`
          : 'PostgreSQL connection check failed.',
    };
  }
}

export async function checkStorageHealth(): Promise<ServiceHealthCheckItem> {
  const env = getServerEnv();
  const startedAt = Date.now();

  if (env.storageProvider === 'cloud_object') {
    const configured = env.isCloudObjectStorageConfigured;
    return {
      key: 'storage',
      label: 'Object Storage Provider',
      status: configured ? 'OPERATIONAL' : 'WARNING',
      latencyMs: Date.now() - startedAt,
      requiresConfiguration: !configured,
      message: configured
        ? `Cloud object storage configured (${env.storageBucket}).`
        : 'Cloud object storage mode selected but credentials/bucket are incomplete.',
      metrics: {
        provider: env.storageProvider,
        malwareScannerConfigured: env.isMalwareScannerConfigured,
      },
    };
  }

  try {
    const dir = path.resolve(env.storageLocalDir);
    await fs.mkdir(dir, { recursive: true });
    const probePath = path.join(dir, `.m2-health-${crypto.randomUUID()}.tmp`);
    const probeValue = `ok:${Date.now()}`;
    await fs.writeFile(probePath, probeValue, 'utf8');
    const readBack = await fs.readFile(probePath, 'utf8');
    await fs.unlink(probePath);

    if (readBack !== probeValue) {
      return {
        key: 'storage',
        label: 'Local Storage Directory',
        status: 'FAILED',
        latencyMs: Date.now() - startedAt,
        requiresConfiguration: false,
        message: 'Storage read-back verification mismatch.',
      };
    }

    return {
      key: 'storage',
      label: 'Local Storage Directory',
      status: 'OPERATIONAL',
      latencyMs: Date.now() - startedAt,
      requiresConfiguration: false,
      message: 'Local private storage read/write verification passed.',
      metrics: {
        provider: 'local',
        malwareScannerConfigured: env.isMalwareScannerConfigured,
      },
    };
  } catch (err) {
    return {
      key: 'storage',
      label: 'Local Storage Directory',
      status: 'FAILED',
      latencyMs: Date.now() - startedAt,
      requiresConfiguration: false,
      message:
        err instanceof Error
          ? `Local storage write test failed: ${err.message}`
          : 'Local storage write test failed.',
    };
  }
}

export async function getSystemHealthOverview(): Promise<SystemHealthOverview> {
  const env = getServerEnv();
  const checkedAt = new Date().toISOString();
  const checks: ServiceHealthCheckItem[] = [];

  // 1. Database Connectivity
  const dbCheck = await checkDatabaseHealth();
  checks.push({
    key: 'database',
    label: 'PostgreSQL Database',
    status: dbCheck.status,
    latencyMs: dbCheck.latencyMs,
    requiresConfiguration: !env.isDatabaseConfigured,
    message: dbCheck.message,
  });

  // 2. Module Registry Integrity
  const registryCheck = validateModuleRegistry();
  checks.push({
    key: 'module_registry',
    label: 'Module Registry Integrity',
    status: registryCheck.valid ? 'OPERATIONAL' : 'FAILED',
    latencyMs: 0,
    requiresConfiguration: false,
    message: registryCheck.valid
      ? 'All registered modules and dependency graphs validated.'
      : `Module registry errors: ${registryCheck.errors.join('; ')}`,
  });

  // 3. Storage Probe
  checks.push(await checkStorageHealth());

  // 4. Schema / Migration Table Parity
  let missingTables: string[] = [];
  if (dbCheck.status !== 'FAILED') {
    try {
      const tableRes = await db.execute(sql`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
      `);
      const present = new Set(
        tableRes.rows.map((r) => String((r as { table_name?: unknown }).table_name ?? '')),
      );
      missingTables = EXPECTED_CORE_TABLES.filter((t) => !present.has(t));
    } catch {
      missingTables = [...EXPECTED_CORE_TABLES];
    }
  } else {
    missingTables = [...EXPECTED_CORE_TABLES];
  }

  checks.push({
    key: 'migrations',
    label: 'Database Schema Parity',
    status:
      dbCheck.status === 'FAILED'
        ? 'FAILED'
        : missingTables.length > 0
          ? 'DEGRADED'
          : 'OPERATIONAL',
    latencyMs: null,
    requiresConfiguration: false,
    message:
      missingTables.length === 0
        ? `All ${EXPECTED_CORE_TABLES.length} core and module tables verified.`
        : `Missing expected schema tables: ${missingTables.join(', ')}`,
    metrics: {
      expectedTables: EXPECTED_CORE_TABLES.length,
      missingCount: missingTables.length,
    },
  });

  // 5. Background Jobs, Exports, Sync & Email Telemetry
  let failedJobsCount = 0;
  let stuckJobsCount = 0;
  let queuedJobsCount = 0;
  let failedExportsCount = 0;
  let syncFailuresCount = 0;
  let failedEmailsCount = 0;
  let failedModuleUpdates = 0;

  if (dbCheck.status !== 'FAILED') {
    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    const [
      failedJobsRow,
      stuckJobsRow,
      queuedJobsRow,
      failedExportsRow,
      syncFailRow,
      failedEmailRow,
      failedUpdatesRow,
    ] = await Promise.all([
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.status, 'FAILED')),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(
          and(
            eq(backgroundJobs.status, 'RUNNING'),
            lt(backgroundJobs.lockedAt, fifteenMinutesAgo),
          ),
        ),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(inArray(backgroundJobs.status, ['QUEUED', 'RETRY_SCHEDULED'])),
      db
        .select({ total: count() })
        .from(exportJobs)
        .where(eq(exportJobs.status, 'FAILED')),
      db
        .select({ total: count() })
        .from(collectSyncLogs)
        .where(inArray(collectSyncLogs.outcome, ['CONFLICT', 'FAILED'])),
      db
        .select({ total: count() })
        .from(registrationNotifications)
        .where(eq(registrationNotifications.status, 'FAILED')),
      db
        .select({ total: count() })
        .from(moduleRegistryStates)
        .where(eq(moduleRegistryStates.status, 'failed')),
    ]);

    failedJobsCount = Number(failedJobsRow[0]?.total ?? 0);
    stuckJobsCount = Number(stuckJobsRow[0]?.total ?? 0);
    queuedJobsCount = Number(queuedJobsRow[0]?.total ?? 0);
    failedExportsCount = Number(failedExportsRow[0]?.total ?? 0);
    syncFailuresCount = Number(syncFailRow[0]?.total ?? 0);
    failedEmailsCount = Number(failedEmailRow[0]?.total ?? 0);
    failedModuleUpdates = Number(failedUpdatesRow[0]?.total ?? 0);
  }

  checks.push({
    key: 'background_jobs',
    label: 'Background Job Engine',
    status:
      stuckJobsCount > 0
        ? 'DEGRADED'
        : failedJobsCount > 0
          ? 'WARNING'
          : 'OPERATIONAL',
    latencyMs: null,
    requiresConfiguration: false,
    message:
      stuckJobsCount > 0
        ? `${stuckJobsCount} stuck job(s) and ${failedJobsCount} failed job(s) require attention.`
        : failedJobsCount > 0
          ? `${failedJobsCount} failed background job(s) detected; ${queuedJobsCount} queued.`
          : `Job queue healthy (${queuedJobsCount} queued/scheduled).`,
    metrics: {
      queued: queuedJobsCount,
      failed: failedJobsCount,
      stuck: stuckJobsCount,
    },
  });

  checks.push({
    key: 'exports_and_sync',
    label: 'Exports & Offline Synchronization',
    status:
      failedExportsCount > 0 || syncFailuresCount > 0 ? 'WARNING' : 'OPERATIONAL',
    latencyMs: null,
    requiresConfiguration: false,
    message:
      failedExportsCount > 0 || syncFailuresCount > 0
        ? `${failedExportsCount} failed export(s) and ${syncFailuresCount} sync conflict/failure record(s).`
        : 'Export pipeline and offline synchronization logs healthy.',
    metrics: {
      failedExports: failedExportsCount,
      syncConflictsOrFailures: syncFailuresCount,
    },
  });

  checks.push({
    key: 'email_notifications',
    label: 'Registration & Alert Email Delivery',
    status: !env.isEmailProviderConfigured
      ? 'WARNING'
      : failedEmailsCount > 0
        ? 'WARNING'
        : 'OPERATIONAL',
    latencyMs: null,
    requiresConfiguration: !env.isEmailProviderConfigured,
    message: !env.isEmailProviderConfigured
      ? 'External transactional email webhook is not configured (EMAIL_PROVIDER_MODE=disabled).'
      : failedEmailsCount > 0
        ? `${failedEmailsCount} email notification delivery failure(s) recorded.`
        : 'Transactional email webhook configured and operational.',
    metrics: {
      configured: env.isEmailProviderConfigured,
      failedDeliveries: failedEmailsCount,
    },
  });

  const updateKeyConfigured = Boolean(
    env.updateManifestSigningSecret || env.paymentWebhookSecret,
  );
  checks.push({
    key: 'update_engine',
    label: 'Central Update & Signing Engine',
    status:
      failedModuleUpdates > 0
        ? 'DEGRADED'
        : !updateKeyConfigured
          ? 'WARNING'
          : 'OPERATIONAL',
    latencyMs: null,
    requiresConfiguration: !updateKeyConfigured,
    message:
      failedModuleUpdates > 0
        ? `${failedModuleUpdates} module(s) recorded a failed update state.`
        : !updateKeyConfigured
          ? 'Dedicated UPDATE_MANIFEST_SIGNING_SECRET not set; using ephemeral development key.'
          : 'Central update verification and signing engine ready.',
    metrics: {
      failedUpdates: failedModuleUpdates,
      signingSecretConfigured: updateKeyConfigured,
    },
  });

  // 6. Security Configuration Matrix (no secrets exposed)
  const configItems = [
    {
      key: 'VALIDATION_ENCRYPTION_KEY',
      label: 'Bank Details Encryption Key',
      configured: env.validationEncryptionKey.length >= 16,
      state: (env.validationEncryptionKey.length >= 16
        ? 'CONFIGURED'
        : 'REQUIRES_CONFIGURATION') as 'CONFIGURED' | 'REQUIRES_CONFIGURATION',
      note:
        env.validationEncryptionKey.length >= 16
          ? 'Persistent encryption key configured.'
          : 'Set VALIDATION_ENCRYPTION_KEY so encrypted bank numbers persist across server restarts.',
    },
    {
      key: 'BIOMETRIC_DATA_ENCRYPTION_KEY',
      label: 'GPS & Verification Encryption Key',
      configured: env.biometricDataEncryptionKey.length >= 16,
      state: (env.biometricDataEncryptionKey.length >= 16
        ? 'CONFIGURED'
        : 'REQUIRES_CONFIGURATION') as 'CONFIGURED' | 'REQUIRES_CONFIGURATION',
      note:
        env.biometricDataEncryptionKey.length >= 16
          ? 'Persistent encryption key configured.'
          : 'Set BIOMETRIC_DATA_ENCRYPTION_KEY so GPS/verification records persist across server restarts.',
    },
    {
      key: 'STORAGE_SIGNING_SECRET',
      label: 'Signed File Link Secret',
      configured: env.storageSigningSecret.length >= 16,
      state: (env.storageSigningSecret.length >= 16
        ? 'CONFIGURED'
        : 'REQUIRES_CONFIGURATION') as 'CONFIGURED' | 'REQUIRES_CONFIGURATION',
      note:
        env.storageSigningSecret.length >= 16
          ? 'Persistent file-share HMAC secret configured.'
          : 'Set STORAGE_SIGNING_SECRET so share tokens survive server restarts.',
    },
    {
      key: 'UPDATE_MANIFEST_SIGNING_SECRET',
      label: 'Update Manifest Signing Secret',
      configured: updateKeyConfigured,
      state: (updateKeyConfigured
        ? 'CONFIGURED'
        : 'REQUIRES_CONFIGURATION') as 'CONFIGURED' | 'REQUIRES_CONFIGURATION',
      note: updateKeyConfigured
        ? 'Manifest signature secret configured.'
        : 'Set UPDATE_MANIFEST_SIGNING_SECRET for persistent signed module updates.',
    },
    {
      key: 'EMAIL_PROVIDER_MODE',
      label: 'Transactional Email Provider',
      configured: env.isEmailProviderConfigured,
      state: (env.isEmailProviderConfigured
        ? 'CONFIGURED'
        : 'REQUIRES_CONFIGURATION') as 'CONFIGURED' | 'REQUIRES_CONFIGURATION',
      note: env.isEmailProviderConfigured
        ? 'Webhook email delivery configured.'
        : 'Set EMAIL_PROVIDER_MODE=webhook, EMAIL_WEBHOOK_URL, and EMAIL_FROM to send live emails.',
    },
    {
      key: 'MALWARE_SCANNER_URL',
      label: 'External Malware Scanner',
      configured: env.isMalwareScannerConfigured,
      state: (env.isMalwareScannerConfigured
        ? 'CONFIGURED'
        : 'REQUIRES_CONFIGURATION') as 'CONFIGURED' | 'REQUIRES_CONFIGURATION',
      note: env.isMalwareScannerConfigured
        ? 'External file scanning endpoint configured.'
        : 'Optional external malware scanner URL not configured; extension/MIME/checksum checks remain active.',
    },
  ];

  const missingCriticalKeys = configItems.filter((i) => !i.configured).length;
  const configStatus: HealthState =
    missingCriticalKeys > 0 ? 'WARNING' : 'OPERATIONAL';

  let overallStatus: HealthState = 'OPERATIONAL';
  if (checks.some((c) => c.status === 'FAILED')) {
    overallStatus = 'FAILED';
  } else if (checks.some((c) => c.status === 'DEGRADED')) {
    overallStatus = 'DEGRADED';
  } else if (
    checks.some((c) => c.status === 'WARNING') ||
    configStatus === 'WARNING'
  ) {
    overallStatus = 'WARNING';
  }

  return {
    overallStatus,
    checkedAt,
    uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
    checks,
    migrationParity: {
      allExpectedTablesPresent: missingTables.length === 0,
      expectedTableCount: EXPECTED_CORE_TABLES.length,
      missingTables,
    },
    securityConfiguration: {
      status: configStatus,
      items: configItems,
    },
  };
}

export async function countOpenCriticalAlerts(): Promise<number> {
  try {
    const [row] = await db
      .select({ total: count() })
      .from(securityAlerts)
      .where(
        and(
          eq(securityAlerts.status, 'OPEN'),
          inArray(securityAlerts.severity, ['HIGH', 'CRITICAL']),
        ),
      );
    return Number(row?.total ?? 0);
  } catch {
    return 0;
  }
}
