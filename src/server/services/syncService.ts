import { and, count, eq, sql, type SQL } from 'drizzle-orm';
import {
  decrementActiveCollectSyncCount,
  incrementActiveCollectSyncCount,
  listCollectSyncLogsPaginated,
} from '../../db/collectRepository.ts';
import { db } from '../../db/index.ts';
import { collectForms, collectSyncLogs } from '../../db/schema.ts';
import type { CollectFieldValidationError } from '../../shared/types/collect.ts';
import type {
  BatchSyncItemInput,
  BatchSyncItemOutcome,
  BatchSyncResponse,
  ServerSyncStatusOverview,
} from '../../shared/types/syncJobs.ts';
import type { PlatformRole } from '../../shared/types/tenant.ts';
import { ConflictError } from '../errors/AppError.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { syncCollectedRecordFromClient } from './collectService.ts';

export async function getServerSyncStatusForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
}): Promise<ServerSyncStatusOverview> {
  const conditions: SQL[] = [
    eq(collectSyncLogs.organizationId, input.organizationId),
  ];
  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  if (!isAdmin) {
    conditions.push(eq(collectSyncLogs.collectorUserId, input.actorUserId));
  }

  const grouped = await db
    .select({
      outcome: collectSyncLogs.outcome,
      cnt: count(),
    })
    .from(collectSyncLogs)
    .where(and(...conditions))
    .groupBy(collectSyncLogs.outcome);

  let totalSyncAttempts = 0;
  let syncedCount = 0;
  let deduplicatedCount = 0;
  let failedCount = 0;
  let validationFailedCount = 0;
  let conflictCount = 0;

  for (const row of grouped) {
    const n = Number(row.cnt);
    totalSyncAttempts += n;
    if (row.outcome === 'SYNCED') syncedCount += n;
    else if (row.outcome === 'DEDUPLICATED') deduplicatedCount += n;
    else if (row.outcome === 'CONFLICT') conflictCount += n;
    else if (row.outcome === 'VALIDATION_FAILED') validationFailedCount += n;
    else failedCount += n;
  }

  const [formsRow] = await db
    .select({ total: count() })
    .from(collectForms)
    .where(
      and(
        eq(collectForms.organizationId, input.organizationId),
        eq(collectForms.status, 'ACTIVE'),
      ),
    );

  const logsPage = await listCollectSyncLogsPaginated({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    page: 1,
    limit: 20,
  });

  return {
    serverOnline: true,
    serverTimestamp: new Date().toISOString(),
    organizationId: String(input.organizationId),
    actorRole: input.actorRole,
    counts: {
      totalSyncAttempts,
      syncedCount,
      deduplicatedCount,
      failedCount,
      validationFailedCount,
      conflictCount,
      cachedFormsAvailable: Number(formsRow?.total ?? 0),
    },
    recentLogs: logsPage.items,
  };
}

export async function processBatchSyncQueueForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  items: readonly BatchSyncItemInput[];
  requestId?: string;
}): Promise<BatchSyncResponse> {
  const results: BatchSyncItemOutcome[] = [];
  let synced = 0;
  let deduplicated = 0;
  let requiresReview = 0;
  let conflicts = 0;
  let failed = 0;

  incrementActiveCollectSyncCount();
  try {
    for (const item of input.items) {
      try {
        const outcome = await syncCollectedRecordFromClient({
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          formId: item.formId,
          formVersionId: item.formVersionId,
          clientSubmissionId: item.clientSubmissionId,
          idempotencyKey: item.idempotencyKey,
          operationId: item.operationId,
          operationType: item.operationType ?? 'COLLECT_RECORD_CREATE',
          payloadRef: item.payloadRef ?? item.clientSubmissionId,
          title: item.title,
          rootAnswers: item.rootAnswers,
          repeatEntries: item.repeatEntries.map((entry) => ({
            ...entry,
            parentEntryKey: entry.parentEntryKey ?? null,
          })),
          attachments: item.attachments,
          gps: item.gps,
          clientCreatedAt: item.clientCreatedAt,
          clientUpdatedAt: item.clientUpdatedAt,
          attemptNumber: item.attemptNumber,
          strictVersionCheck: item.strictVersionCheck,
          conflictResolution: item.conflictResolution,
          requestId: input.requestId,
        });

        if (outcome.outcome === 'SYNCED') {
          synced += 1;
          results.push({
            operationId: item.operationId,
            clientSubmissionId: item.clientSubmissionId,
            status: 'SYNCED',
            record: outcome.record,
            versionNotice: outcome.versionNotice ?? null,
          });
        } else if (outcome.outcome === 'DEDUPLICATED') {
          deduplicated += 1;
          results.push({
            operationId: item.operationId,
            clientSubmissionId: item.clientSubmissionId,
            status: 'DEDUPLICATED',
            record: outcome.record,
            versionNotice: outcome.versionNotice ?? null,
          });
        } else if (outcome.outcome === 'CONFLICT') {
          conflicts += 1;
          results.push({
            operationId: item.operationId,
            clientSubmissionId: item.clientSubmissionId,
            status: 'CONFLICT',
            conflictDetails: outcome.conflictDetails ?? null,
            message:
              outcome.conflictDetails?.reason ??
              'Version or submission revision conflict detected.',
          });
        } else {
          requiresReview += 1;
          results.push({
            operationId: item.operationId,
            clientSubmissionId: item.clientSubmissionId,
            status: 'REQUIRES_REVIEW',
            validationErrors: (outcome.validationErrors ??
              []) as unknown as readonly CollectFieldValidationError[],
            message:
              outcome.validationErrors
                ?.map((e) => e.message)
                .join('; ') ||
              'Validation failed and requires user review.',
          });
        }
      } catch (err) {
        if (err instanceof ConflictError) {
          conflicts += 1;
          results.push({
            operationId: item.operationId,
            clientSubmissionId: item.clientSubmissionId,
            status: 'CONFLICT',
            message: err.message,
          });
        } else {
          failed += 1;
          results.push({
            operationId: item.operationId,
            clientSubmissionId: item.clientSubmissionId,
            status: 'FAILED',
            message:
              err instanceof Error
                ? err.message
                : 'Failed to synchronize queued operation.',
          });
        }
      }
    }

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'sync.batch_processed',
      result: failed > 0 ? 'failure' : 'success',
      targetType: 'collect_sync_batch',
      targetId: `${input.organizationId}:${Date.now()}`,
      details: {
        processed: input.items.length,
        synced,
        deduplicated,
        requiresReview,
        conflicts,
        failed,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    return {
      processed: input.items.length,
      synced,
      deduplicated,
      requiresReview,
      conflicts,
      failed,
      serverTimestamp: new Date().toISOString(),
      results,
    };
  } finally {
    decrementActiveCollectSyncCount();
  }
}

export async function listSyncLogsForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  page: number;
  limit: number;
}) {
  return listCollectSyncLogsPaginated(input);
}

// Preserve unused import avoidance
void sql;
