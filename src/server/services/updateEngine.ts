import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditEvents,
  moduleRegistryStates,
  moduleUpdateHistory,
} from '../../db/schema.ts';
import {
  getAuthoritativeModules,
  getModuleById,
  type ModuleDefinition,
  type ModuleId,
} from '../../shared/registry/moduleRegistry.ts';
import type {
  ModuleUpdateManifest,
  ModuleUpdateStatusRecord,
} from '../../shared/types/tenant.ts';
import { countActiveInFlightAnalysisRuns } from '../../db/analysisRepository.ts';
import { countActiveInFlightBackgroundJobs } from '../../db/backgroundJobRepository.ts';
import { countActiveInFlightCollectSyncOperations } from '../../db/collectRepository.ts';
import { countActiveInFlightReportRuns } from '../../db/reportingRepository.ts';
import { countActiveInFlightForwardingOperations } from '../../db/submissionRepository.ts';
import { countActiveInFlightStorageAndExportOperations } from '../../db/storageRepository.ts';
import { countActiveInFlightValidationJobs } from '../../db/validationRepository.ts';
import { getServerEnv } from '../config/env.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { createPlatformBackupSnapshot } from './backupRetentionService.ts';
import { raiseSecurityAlert } from './securityAlertService.ts';

const EPHEMERAL_UPDATE_SIGNING_SECRET = crypto
  .randomBytes(32)
  .toString('hex');

function getUpdateSigningSecret(secretOverride?: string): string {
  if (secretOverride && secretOverride.trim().length > 0) {
    return secretOverride.trim();
  }
  const env = getServerEnv();
  if (env.updateManifestSigningSecret.trim().length > 0) {
    return env.updateManifestSigningSecret.trim();
  }
  if (env.paymentWebhookSecret.trim().length > 0) {
    return env.paymentWebhookSecret.trim();
  }
  return EPHEMERAL_UPDATE_SIGNING_SECRET;
}

function canonicalManifestPayload(
  manifest: Omit<ModuleUpdateManifest, 'signature'>,
): string {
  return JSON.stringify({
    moduleId: manifest.moduleId,
    version: manifest.version,
    minCoreVersion: manifest.minCoreVersion,
    targetSchemaVersion: manifest.targetSchemaVersion,
    compatibleApiVersions: [...manifest.compatibleApiVersions],
    migrationKeys: [...manifest.migrationKeys],
    releaseNotes: manifest.releaseNotes,
    issuedAt: manifest.issuedAt,
  });
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number(n) || 0);
  const pb = b.split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

export function signModuleUpdateManifest(
  manifest: Omit<ModuleUpdateManifest, 'signature'>,
  secretOverride?: string,
): ModuleUpdateManifest {
  const secret = getUpdateSigningSecret(secretOverride);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(canonicalManifestPayload(manifest))
    .digest('hex');

  return {
    ...manifest,
    signature,
  };
}

export function verifyModuleUpdateManifest(
  manifest: ModuleUpdateManifest,
  secretOverride?: string,
): {
  valid: boolean;
  reason: string | null;
  digest: string;
} {
  const payload = canonicalManifestPayload({
    moduleId: manifest.moduleId,
    version: manifest.version,
    minCoreVersion: manifest.minCoreVersion,
    targetSchemaVersion: manifest.targetSchemaVersion,
    compatibleApiVersions: manifest.compatibleApiVersions,
    migrationKeys: manifest.migrationKeys,
    releaseNotes: manifest.releaseNotes,
    issuedAt: manifest.issuedAt,
  });

  const digest = crypto.createHash('sha256').update(payload).digest('hex');
  const secret = getUpdateSigningSecret(secretOverride);
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  const sigBuf = Buffer.from(manifest.signature.trim(), 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return {
      valid: false,
      reason: 'Update manifest signature verification failed.',
      digest,
    };
  }

  const modDef = getModuleById(manifest.moduleId as ModuleId);
  if (!modDef) {
    return {
      valid: false,
      reason: `Unknown module "${manifest.moduleId}" is not registered in authoritative module registry.`,
      digest,
    };
  }

  const coreDef = getModuleById('m2-core');
  if (coreDef && compareSemver(coreDef.version, manifest.minCoreVersion) < 0) {
    return {
      valid: false,
      reason: `Module "${manifest.moduleId}" requires Core Platform >= ${manifest.minCoreVersion} (installed: ${coreDef.version}).`,
      digest,
    };
  }

  if (!manifest.compatibleApiVersions.includes('v1')) {
    return {
      valid: false,
      reason: 'Update manifest does not declare compatibility with active API v1.',
      digest,
    };
  }

  if (manifest.targetSchemaVersion < modDef.schemaVersion) {
    return {
      valid: false,
      reason: `Target schema version (${manifest.targetSchemaVersion}) cannot be lower than module baseline schema (${modDef.schemaVersion}).`,
      digest,
    };
  }

  return { valid: true, reason: null, digest };
}

export async function syncAuthoritativeModulesToState(): Promise<void> {
  const modules = getAuthoritativeModules();
  for (const mod of modules) {
    await db
      .insert(moduleRegistryStates)
      .values({
        moduleId: mod.id,
        installedVersion: mod.version,
        previousVersion: null,
        schemaVersion: mod.schemaVersion,
        previousSchemaVersion: null,
        status: 'installed',
      })
      .onConflictDoNothing();
  }
}

export async function getCentralUpdateCompatibilityStatus(): Promise<{
  coreVersion: string;
  modules: ModuleUpdateStatusRecord[];
  recentHistory: {
    id: string;
    moduleId: string;
    fromVersion: string | null;
    toVersion: string;
    action: string;
    status: string;
    errorMessage: string | null;
    createdAt: string;
  }[];
}> {
  await syncAuthoritativeModulesToState();
  const registryDefs = getAuthoritativeModules();
  const stateRows = await db.select().from(moduleRegistryStates);
  const stateMap = new Map(stateRows.map((row) => [row.moduleId, row]));

  const coreDef = getModuleById('m2-core');
  const coreVersion = stateMap.get('m2-core')?.installedVersion ?? coreDef?.version ?? '0.3.0';

  const modules: ModuleUpdateStatusRecord[] = registryDefs.map(
    (def: ModuleDefinition) => {
      const state = stateMap.get(def.id);
      const installedVersion = state?.installedVersion ?? def.version;
      const schemaVersion = state?.schemaVersion ?? def.schemaVersion;
      const compatible =
        compareSemver(coreVersion, def.minCoreVersion) >= 0 &&
        def.compatibleApiVersions.includes('v1');

      return {
        moduleId: def.id,
        displayName: def.displayName,
        installedVersion,
        previousVersion: state?.previousVersion ?? null,
        schemaVersion,
        previousSchemaVersion: state?.previousSchemaVersion ?? null,
        status:
          state?.status === 'updating' ||
          state?.status === 'rolled_back' ||
          state?.status === 'failed'
            ? state.status
            : 'installed',
        lastError: state?.lastError ?? null,
        compatible,
        updatedAt: (state?.updatedAt ?? new Date()).toISOString(),
      };
    },
  );

  const historyRows = await db
    .select()
    .from(moduleUpdateHistory)
    .orderBy(desc(moduleUpdateHistory.createdAt))
    .limit(20);

  return {
    coreVersion,
    modules,
    recentHistory: historyRows.map((h) => ({
      id: String(h.id),
      moduleId: h.moduleId,
      fromVersion: h.fromVersion,
      toVersion: h.toVersion,
      action: h.action,
      status: h.status,
      errorMessage: h.errorMessage,
      createdAt: h.createdAt.toISOString(),
    })),
  };
}

export async function installVerifiedModuleUpdate(input: {
  manifest: ModuleUpdateManifest;
  actorUserId: number;
  secretOverride?: string;
  requestId?: string;
}): Promise<ModuleUpdateStatusRecord> {
  const activeForwarding = await countActiveInFlightForwardingOperations();
  if (activeForwarding > 0) {
    throw new ConflictError(
      'Cannot interrupt active central server forwarding operations during a module update.',
    );
  }
  const activeStorageOrExports =
    await countActiveInFlightStorageAndExportOperations();
  if (activeStorageOrExports > 0) {
    throw new ConflictError(
      'Cannot interrupt active file upload or export jobs during a module update.',
    );
  }
  const activeValidationJobs = await countActiveInFlightValidationJobs();
  if (activeValidationJobs > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Validation jobs during a module update.',
    );
  }
  const activeCollectSyncs = await countActiveInFlightCollectSyncOperations();
  if (activeCollectSyncs > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Collect sync operations during a module update.',
    );
  }
  const activeAnalysisRuns = await countActiveInFlightAnalysisRuns();
  if (activeAnalysisRuns > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Analysis operations during a module update.',
    );
  }
  const activeReportRuns = await countActiveInFlightReportRuns();
  if (activeReportRuns > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Reporting background runs during a module update.',
    );
  }
  const activeBackgroundJobs = await countActiveInFlightBackgroundJobs();
  if (activeBackgroundJobs > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 persistent background jobs during a module update.',
    );
  }

  await syncAuthoritativeModulesToState();

  const verification = verifyModuleUpdateManifest(
    input.manifest,
    input.secretOverride,
  );

  if (!verification.valid) {
    await db.insert(moduleUpdateHistory).values({
      moduleId: input.manifest.moduleId,
      fromVersion: null,
      toVersion: input.manifest.version,
      fromSchemaVersion: null,
      toSchemaVersion: input.manifest.targetSchemaVersion,
      action: 'verify',
      status: 'failed',
      details: { reason: verification.reason },
      errorMessage: verification.reason,
      actorUserId: input.actorUserId,
    });

    await db.insert(auditEvents).values({
      organizationId: null,
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'update.failed',
      resourceType: 'module_update',
      resourceId: input.manifest.moduleId,
      metadata: {
        version: input.manifest.version,
        reason: verification.reason,
      },
      requestId: input.requestId ?? null,
    });

    await raiseSecurityAlert({
      alertCode: 'UPDATE_SIGNATURE_FAILED',
      severity: 'CRITICAL',
      category: 'update',
      targetUserId: input.actorUserId,
      title: 'Module update verification failed',
      message: `Signed update verification failed for module "${input.manifest.moduleId}" v${input.manifest.version}: ${verification.reason ?? 'invalid signature'}.`,
      metadata: {
        moduleId: input.manifest.moduleId,
        version: input.manifest.version,
        reason: verification.reason,
      },
      dispatchEmail: true,
    }).catch(() => undefined);

    throw new AuthorizationError(
      verification.reason ?? 'Module update verification failed.',
    );
  }

  const now = new Date();
  const def = getModuleById(input.manifest.moduleId as ModuleId);
  if (!def) {
    throw new NotFoundError('Target module was not found.');
  }

  await createPlatformBackupSnapshot({
    backupType: 'PRE_UPDATE',
    triggerModuleId: input.manifest.moduleId,
    triggeredByUserId: input.actorUserId,
    notes: `Automatic pre-update snapshot before installing ${input.manifest.moduleId} v${input.manifest.version}`,
    requestId: input.requestId,
  });

  const updatedState = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(moduleRegistryStates)
      .where(eq(moduleRegistryStates.moduleId, input.manifest.moduleId))
      .limit(1);

    const fromVersion = current?.installedVersion ?? def.version;
    const fromSchemaVersion = current?.schemaVersion ?? def.schemaVersion;

    const [saved] = await tx
      .update(moduleRegistryStates)
      .set({
        previousVersion: fromVersion,
        installedVersion: input.manifest.version,
        previousSchemaVersion: fromSchemaVersion,
        schemaVersion: input.manifest.targetSchemaVersion,
        status: 'installed',
        lastError: null,
        manifestDigest: verification.digest,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(moduleRegistryStates.moduleId, input.manifest.moduleId))
      .returning();

    await tx.insert(moduleUpdateHistory).values({
      moduleId: input.manifest.moduleId,
      fromVersion,
      toVersion: input.manifest.version,
      fromSchemaVersion,
      toSchemaVersion: input.manifest.targetSchemaVersion,
      action: 'install',
      status: 'succeeded',
      details: {
        migrationKeys: input.manifest.migrationKeys,
        releaseNotes: input.manifest.releaseNotes,
        nonDestructive: true,
      },
      actorUserId: input.actorUserId,
    });

    await tx.insert(auditEvents).values({
      organizationId: null,
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'update.installed',
      resourceType: 'module_update',
      resourceId: input.manifest.moduleId,
      metadata: {
        fromVersion,
        toVersion: input.manifest.version,
        toSchemaVersion: input.manifest.targetSchemaVersion,
        digest: verification.digest,
      },
      requestId: input.requestId ?? null,
    });

    return saved;
  });

  return {
    moduleId: updatedState.moduleId,
    displayName: def.displayName,
    installedVersion: updatedState.installedVersion,
    previousVersion: updatedState.previousVersion,
    schemaVersion: updatedState.schemaVersion,
    previousSchemaVersion: updatedState.previousSchemaVersion,
    status: 'installed',
    lastError: null,
    compatible: true,
    updatedAt: updatedState.updatedAt.toISOString(),
  };
}

export async function rollbackModuleUpdate(input: {
  moduleId: string;
  actorUserId: number;
  reason?: string;
  requestId?: string;
}): Promise<ModuleUpdateStatusRecord> {
  const activeForwarding = await countActiveInFlightForwardingOperations();
  if (activeForwarding > 0) {
    throw new ConflictError(
      'Cannot interrupt active central server forwarding operations during a module rollback.',
    );
  }
  const activeStorageOrExports =
    await countActiveInFlightStorageAndExportOperations();
  if (activeStorageOrExports > 0) {
    throw new ConflictError(
      'Cannot interrupt active file upload or export jobs during a module rollback.',
    );
  }
  const activeValidationJobs = await countActiveInFlightValidationJobs();
  if (activeValidationJobs > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Validation jobs during a module rollback.',
    );
  }
  const activeCollectSyncs = await countActiveInFlightCollectSyncOperations();
  if (activeCollectSyncs > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Collect sync operations during a module rollback.',
    );
  }
  const activeAnalysisRuns = await countActiveInFlightAnalysisRuns();
  if (activeAnalysisRuns > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Analysis operations during a module rollback.',
    );
  }
  const activeReportRuns = await countActiveInFlightReportRuns();
  if (activeReportRuns > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 Reporting background runs during a module rollback.',
    );
  }
  const activeBackgroundJobs = await countActiveInFlightBackgroundJobs();
  if (activeBackgroundJobs > 0) {
    throw new ConflictError(
      'Cannot interrupt active M2 persistent background jobs during a module rollback.',
    );
  }

  await syncAuthoritativeModulesToState();
  const def = getModuleById(input.moduleId as ModuleId);
  if (!def) {
    throw new NotFoundError(`Module "${input.moduleId}" was not found.`);
  }

  const now = new Date();
  const rolledBack = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(moduleRegistryStates)
      .where(eq(moduleRegistryStates.moduleId, input.moduleId))
      .limit(1);

    if (!current || !current.previousVersion) {
      throw new ValidationError(
        `No previous version is available to roll back for "${input.moduleId}".`,
      );
    }

    const restoreVersion = current.previousVersion;
    const restoreSchema = current.previousSchemaVersion ?? def.schemaVersion;

    const [saved] = await tx
      .update(moduleRegistryStates)
      .set({
        installedVersion: restoreVersion,
        previousVersion: current.installedVersion,
        schemaVersion: restoreSchema,
        previousSchemaVersion: current.schemaVersion,
        status: 'rolled_back',
        lastError: null,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(moduleRegistryStates.moduleId, input.moduleId))
      .returning();

    await tx.insert(moduleUpdateHistory).values({
      moduleId: input.moduleId,
      fromVersion: current.installedVersion,
      toVersion: restoreVersion,
      fromSchemaVersion: current.schemaVersion,
      toSchemaVersion: restoreSchema,
      action: 'rollback',
      status: 'succeeded',
      details: {
        reason: input.reason ?? 'Operator requested safe module rollback.',
        dataPreserved: true,
      },
      actorUserId: input.actorUserId,
    });

    await tx.insert(auditEvents).values({
      organizationId: null,
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'update.rolled_back',
      resourceType: 'module_update',
      resourceId: input.moduleId,
      metadata: {
        fromVersion: current.installedVersion,
        restoredVersion: restoreVersion,
        reason: input.reason ?? null,
      },
      requestId: input.requestId ?? null,
    });

    return saved;
  });

  return {
    moduleId: rolledBack.moduleId,
    displayName: def.displayName,
    installedVersion: rolledBack.installedVersion,
    previousVersion: rolledBack.previousVersion,
    schemaVersion: rolledBack.schemaVersion,
    previousSchemaVersion: rolledBack.previousSchemaVersion,
    status: 'rolled_back',
    lastError: null,
    compatible: true,
    updatedAt: rolledBack.updatedAt.toISOString(),
  };
}
