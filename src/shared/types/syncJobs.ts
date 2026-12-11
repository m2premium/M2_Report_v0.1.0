import type {
  CollectConflictDetails,
  CollectFieldValidationError,
  CollectSubmissionRecord,
  CollectSyncLogRecord,
} from './collect.ts';
import type { PlatformRole } from './tenant.ts';

export type OfflineSyncOperationType =
  | 'COLLECT_RECORD_CREATE'
  | 'COLLECT_RECORD_UPDATE'
  | 'COLLECT_RECORD_RESUBMIT';

export type OfflineSyncStatus =
  | 'PENDING'
  | 'SYNCING'
  | 'SYNCED'
  | 'FAILED'
  | 'REQUIRES_REVIEW'
  | 'CONFLICT';

export interface OfflineSyncOperation {
  readonly operationId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly formId: string;
  readonly formCode: string;
  readonly formTitle: string;
  readonly formVersionId: string;
  readonly formVersionNumber: number;
  readonly submissionRef: string; // matches clientSubmissionId / localId
  readonly idempotencyKey: string;
  readonly operationType: OfflineSyncOperationType;
  readonly payloadRef: string; // local draft store key
  readonly payloadDigest?: string | null;
  readonly status: OfflineSyncStatus;
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly nextRetryAt: string | null;
  readonly lastAttemptAt: string | null;
  readonly syncedAt: string | null;
  readonly lastError: string | null;
  readonly conflictDetails?: CollectConflictDetails | null;
  readonly validationErrors?: readonly CollectFieldValidationError[] | null;
  readonly serverRecordId?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OfflineSyncProgressSnapshot {
  readonly total: number;
  readonly completed: number;
  readonly synced: number;
  readonly failed: number;
  readonly requiresReview: number;
  readonly conflicts: number;
  readonly percent: number;
  readonly activeOperationId: string | null;
}

export interface BatchSyncItemInput {
  readonly operationId: string;
  readonly operationType?: OfflineSyncOperationType;
  readonly payloadRef?: string;
  readonly formId: number;
  readonly formVersionId: number;
  readonly clientSubmissionId: string;
  readonly idempotencyKey: string;
  readonly title: string;
  readonly rootAnswers: Record<string, unknown>;
  readonly repeatEntries: Array<{
    entryKey: string;
    parentEntryKey?: string | null;
    groupPath: string;
    groupLabel: string;
    repeatIndex: number;
    depth: number;
    answers: Record<string, unknown>;
  }>;
  readonly attachments: Array<{
    attachmentKey: string;
    fieldPath: string;
    repeatEntryKey: string | null;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storedFileId: string | null;
    fileKey: string | null;
    checksumSha256: string | null;
    uploadStatus: 'STAGED_LOCAL' | 'UPLOADED' | 'FAILED';
  }>;
  readonly gps: {
    latitude: number | null;
    longitude: number | null;
    accuracyMeters: number | null;
    status: 'captured' | 'denied' | 'unavailable' | 'manual' | 'none';
    capturedAt?: string | null;
  };
  readonly clientCreatedAt?: string;
  readonly clientUpdatedAt?: string;
  readonly attemptNumber?: number;
  readonly strictVersionCheck?: boolean;
  readonly conflictResolution?:
    | 'KEEP_LOCAL_FORCE_VERSION'
    | 'UPGRADE_TO_LATEST_VERSION';
}

export interface BatchSyncItemOutcome {
  readonly operationId: string;
  readonly clientSubmissionId: string;
  readonly status: 'SYNCED' | 'DEDUPLICATED' | 'CONFLICT' | 'REQUIRES_REVIEW' | 'FAILED';
  readonly record?: CollectSubmissionRecord | null;
  readonly conflictDetails?: CollectConflictDetails | null;
  readonly validationErrors?: readonly CollectFieldValidationError[];
  readonly versionNotice?: string | null;
  readonly message?: string | null;
}

export interface BatchSyncResponse {
  readonly processed: number;
  readonly synced: number;
  readonly deduplicated: number;
  readonly requiresReview: number;
  readonly conflicts: number;
  readonly failed: number;
  readonly serverTimestamp: string;
  readonly results: readonly BatchSyncItemOutcome[];
}

export interface ServerSyncStatusOverview {
  readonly serverOnline: true;
  readonly serverTimestamp: string;
  readonly organizationId: string | null;
  readonly actorRole: PlatformRole;
  readonly counts: {
    readonly totalSyncAttempts: number;
    readonly syncedCount: number;
    readonly deduplicatedCount: number;
    readonly failedCount: number;
    readonly validationFailedCount: number;
    readonly conflictCount: number;
    readonly cachedFormsAvailable: number;
  };
  readonly recentLogs: readonly CollectSyncLogRecord[];
}

export type BackgroundJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type BackgroundJobType =
  | 'report.generate'
  | 'export.generate'
  | 'validation.process'
  | 'submission.forward'
  | 'collect.sync_batch'
  | 'storage.cleanup';

export interface BackgroundJobRecord {
  readonly id: string;
  readonly jobCode: string;
  readonly organizationId: string | null;
  readonly organizationName?: string | null;
  readonly moduleId: string;
  readonly jobType: BackgroundJobType | string;
  readonly status: BackgroundJobStatus;
  readonly idempotencyKey: string | null;
  readonly priority: number;
  readonly progressPercent: number;
  readonly progressMessage: string | null;
  readonly processedItems: number;
  readonly totalItems: number;
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly nextAttemptAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancellationRequested: boolean;
  readonly errorMessage: string | null;
  readonly resultRefType: string | null;
  readonly resultRefId: string | null;
  readonly outputFileId: string | null;
  readonly resultSummary: Record<string, unknown> | null;
  readonly payload: Record<string, unknown>;
  readonly createdByUserId: string;
  readonly createdByEmail?: string | null;
  readonly createdByDisplayName?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BackgroundJobQueueSummary {
  readonly queued: number;
  readonly running: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
}
