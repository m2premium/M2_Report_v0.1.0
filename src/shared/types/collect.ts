import type { SubmissionStatus } from './tenant.ts';

export type CollectFormSourceType = 'internal' | 'odk' | 'kobo' | 'google_forms';

export type CollectSourceStatus = 'CONNECTED' | 'UNVERIFIED' | 'ERROR' | 'DISABLED';

export type CollectFormStatus = 'ACTIVE' | 'DISABLED' | 'ARCHIVED';

export type CollectFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'decimal'
  | 'calculation'
  | 'date'
  | 'datetime'
  | 'select_one'
  | 'select_multiple'
  | 'select_list'
  | 'image'
  | 'file'
  | 'gps'
  | 'latitude'
  | 'longitude'
  | 'location_accuracy'
  | 'submission_date'
  | 'submission_time'
  | 'server_timestamp';

export type CollectCalculationOperation =
  | 'sum'
  | 'subtract'
  | 'multiply'
  | 'average';

export interface CollectCalculationRule {
  readonly operation: CollectCalculationOperation;
  readonly sourceFieldNames: readonly string[];
  readonly decimalPlaces?: number;
}

export type CollectConditionOperator =
  | 'eq'
  | 'neq'
  | 'in'
  | 'contains'
  | 'gt'
  | 'lt'
  | 'is_empty'
  | 'not_empty';

export interface CollectConditionRule {
  readonly fieldPath: string;
  readonly operator: CollectConditionOperator;
  readonly value?: string | number | boolean | readonly string[];
  readonly combinator?: 'and' | 'or';
  readonly rules?: readonly CollectConditionRule[];
}

export interface CollectValidationRule {
  readonly required?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: string;
  readonly patternMessage?: string;
  readonly maxFileSizeBytes?: number;
  readonly allowedExtensions?: readonly string[];
}

export interface CollectChoiceOption {
  readonly value: string;
  readonly label: string;
}

export interface CollectQuestionNode {
  readonly kind: 'question';
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly type: CollectFieldType;
  readonly defaultValue?: unknown;
  readonly options?: readonly CollectChoiceOption[];
  readonly validation?: CollectValidationRule;
  readonly condition?: CollectConditionRule | null;
  readonly calculation?: CollectCalculationRule | null;
  readonly questionNumber?: number | null;
  readonly captureMode?: 'auto' | 'manual';
  readonly hidden?: boolean;
  readonly consentReason?: string;
}

export interface CollectRepeatGroupNode {
  readonly kind: 'repeat_group';
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly minRepeat?: number;
  readonly maxRepeat?: number;
  readonly condition?: CollectConditionRule | null;
  readonly children: readonly CollectFormNode[];
}

export interface CollectSectionNode {
  readonly kind: 'section';
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly condition?: CollectConditionRule | null;
  readonly children: readonly CollectFormNode[];
}

export type CollectFormNode =
  | CollectQuestionNode
  | CollectRepeatGroupNode
  | CollectSectionNode;

export interface CollectFormSchema {
  readonly schemaFormatVersion: number;
  readonly title: string;
  readonly description?: string;
  readonly nodes: readonly CollectFormNode[];
  readonly metadata?: {
    readonly sourceType?: CollectFormSourceType;
    readonly externalFormId?: string;
    readonly externalVersion?: string;
  };
}

export interface CollectFormSourceRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly sourceType: CollectFormSourceType;
  readonly baseUrl: string | null;
  readonly projectIdentifier: string | null;
  readonly authType: 'none' | 'bearer_token' | 'basic' | 'google_oauth';
  readonly credentialHint: string | null;
  readonly hasCredentials: boolean;
  readonly status: CollectSourceStatus;
  readonly lastTestedAt: string | null;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly createdByUserId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CollectFormVersionRecord {
  readonly id: string;
  readonly formId: string;
  readonly organizationId: string;
  readonly versionNumber: number;
  readonly versionLabel: string;
  readonly sourceVersionHash: string;
  readonly schema: CollectFormSchema;
  readonly fieldCount: number;
  readonly hasRepeatGroups: boolean;
  readonly isPublished: boolean;
  readonly changelog: string | null;
  readonly publishedByUserId: string | null;
  readonly publishedAt: string;
  readonly createdAt: string;
}

export interface CollectFormAssignmentRecord {
  readonly id: string;
  readonly formId: string;
  readonly organizationId: string;
  readonly userId: string | null;
  readonly userEmail?: string | null;
  readonly userDisplayName?: string | null;
  readonly assignmentScope: 'user' | 'all_org_users';
  readonly canCollect: boolean;
  readonly canViewAllRecords: boolean;
  readonly createdAt: string;
}

export interface CollectFormRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly formCode: string;
  readonly title: string;
  readonly description: string | null;
  readonly sourceType: CollectFormSourceType;
  readonly sourceId: string | null;
  readonly externalFormId: string | null;
  readonly externalUrl: string | null;
  readonly status: CollectFormStatus;
  readonly currentVersionNumber: number;
  readonly latestVersionId: string | null;
  readonly allowAnonymousGps: boolean;
  readonly assignedToCurrentUser: boolean;
  readonly assignmentCount: number;
  readonly recordCount: number;
  readonly latestVersion?: CollectFormVersionRecord | null;
  readonly createdByUserId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type CollectGpsStatus =
  | 'captured'
  | 'denied'
  | 'unavailable'
  | 'manual'
  | 'none';

export interface CollectGpsCoordinate {
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly accuracyMeters: number | null;
  readonly status: CollectGpsStatus;
  readonly capturedAt?: string | null;
  readonly timezone?: string | null;
}

export interface CollectAttachmentRef {
  readonly attachmentKey: string;
  readonly fieldPath: string;
  readonly repeatEntryKey: string | null;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly storedFileId: string | null;
  readonly fileKey: string | null;
  readonly checksumSha256: string | null;
  readonly uploadStatus: 'STAGED_LOCAL' | 'UPLOADED' | 'FAILED';
}

export interface CollectRepeatEntryInput {
  readonly entryKey: string;
  readonly parentEntryKey: string | null;
  readonly groupPath: string;
  readonly groupLabel: string;
  readonly repeatIndex: number;
  readonly depth: number;
  readonly answers: Record<string, unknown>;
}

export interface CollectRepeatEntryRecord extends CollectRepeatEntryInput {
  readonly id: string;
  readonly recordId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type CollectSyncState =
  | 'PENDING'
  | 'SYNCING'
  | 'SYNCED'
  | 'FAILED'
  | 'REQUIRES_REVIEW'
  | 'CONFLICT';

export type CollectRecordApprovalState =
  | 'NOT_SUBMITTED'
  | SubmissionStatus;

export interface CollectConflictDetails {
  readonly reason: string;
  readonly serverFormVersionNumber: number;
  readonly clientFormVersionNumber: number;
  readonly serverUpdatedAt?: string | null;
  readonly existingRecordId?: string | null;
  readonly existingServerAnswers?: Record<string, unknown> | null;
}

export interface CollectSubmissionRecord {
  readonly id: string;
  readonly recordCode: string;
  readonly organizationId: string;
  readonly formId: string;
  readonly formCode?: string;
  readonly formTitle?: string;
  readonly formVersionId: string;
  readonly formVersionNumber: number;
  readonly collectorUserId: string;
  readonly collectorEmail?: string | null;
  readonly collectorDisplayName?: string | null;
  readonly clientSubmissionId: string;
  readonly idempotencyKey: string;
  readonly title: string;
  readonly status: 'SYNCED' | 'CONFLICT' | 'DELETED';
  readonly syncState: CollectSyncState;
  readonly gps: CollectGpsCoordinate;
  readonly rootAnswers: Record<string, unknown>;
  readonly attachmentRefs: readonly CollectAttachmentRef[];
  readonly repeatEntries: readonly CollectRepeatEntryRecord[];
  readonly repeatEntryCount: number;
  readonly linkedSubmissionId: string | null;
  readonly approvalStatus: CollectRecordApprovalState;
  readonly conflictDetails: CollectConflictDetails | null;
  readonly clientCreatedAt: string;
  readonly clientUpdatedAt: string;
  readonly syncedAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CollectSyncLogRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly collectorUserId: string;
  readonly collectorEmail?: string | null;
  readonly formId: string;
  readonly formVersionId: string;
  readonly recordId: string | null;
  readonly clientSubmissionId: string;
  readonly idempotencyKey: string;
  readonly operationId?: string | null;
  readonly operationType?: string | null;
  readonly payloadRef?: string | null;
  readonly attemptNumber: number;
  readonly outcome:
    | 'SYNCED'
    | 'DEDUPLICATED'
    | 'CONFLICT'
    | 'VALIDATION_FAILED'
    | 'ATTACHMENT_PENDING'
    | 'FAILED';
  readonly conflictReason: string | null;
  readonly errorMessage: string | null;
  readonly clientOfflineCreatedAt: string | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
}

export interface CollectFieldValidationError {
  readonly path: string;
  readonly fieldName: string;
  readonly label: string;
  readonly repeatEntryKey: string | null;
  readonly message: string;
}

export interface CollectLocalDraft {
  readonly localId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly formId: string;
  readonly formCode: string;
  readonly formTitle: string;
  readonly formVersionId: string;
  readonly formVersionNumber: number;
  readonly latestKnownVersionNumber: number;
  readonly title: string;
  readonly rootAnswers: Record<string, unknown>;
  readonly repeatEntries: readonly CollectRepeatEntryInput[];
  readonly attachments: readonly CollectAttachmentRef[];
  readonly gps: CollectGpsCoordinate;
  readonly clientSubmissionId: string;
  readonly idempotencyKey: string;
  readonly syncState: 'DRAFT' | CollectSyncState;
  readonly retryCount: number;
  readonly nextRetryAt: string | null;
  readonly lastError: string | null;
  readonly conflictDetails: CollectConflictDetails | null;
  readonly serverRecordId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CollectCachedFormVersion {
  readonly cacheKey: string; // `${orgId}:${formId}:${versionId}`
  readonly organizationId: string;
  readonly formId: string;
  readonly formCode: string;
  readonly title: string;
  readonly description: string | null;
  readonly sourceType: CollectFormSourceType;
  readonly formVersionId: string;
  readonly versionNumber: number;
  readonly versionLabel: string;
  readonly sourceVersionHash: string;
  readonly schema: CollectFormSchema;
  readonly fieldCount: number;
  readonly hasRepeatGroups: boolean;
  readonly downloadedAt: string;
  readonly isLatestForForm: boolean;
}

export interface CollectFormUpdateCheckItem {
  readonly formId: string;
  readonly formCode: string;
  readonly title: string;
  readonly sourceType: CollectFormSourceType;
  readonly serverVersionId: string;
  readonly serverVersionNumber: number;
  readonly serverVersionLabel: string;
  readonly sourceVersionHash: string;
  readonly localVersionNumber: number | null;
  readonly updateAvailable: boolean;
  readonly activeDraftCountOnOlderVersion: number;
}

export interface SuperAdminCollectTargetOrg {
  readonly id: string;
  readonly orgUid: string | null;
  readonly name: string;
  readonly code: string;
  readonly status: string;
  readonly organizationType: string;
  readonly storageQuotaBytes: number;
  readonly storageUsedBytes: number;
}

export interface CollectFormReleaseResultItem {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationCode: string;
  readonly formId: string;
  readonly formCode: string;
  readonly versionNumber: number;
}

export interface SuperAdminPlatformFormDeployment {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationCode: string;
  readonly formId: string;
  readonly status: CollectFormStatus;
  readonly versionNumber: number;
  readonly recordCount: number;
}

export interface SuperAdminPlatformFormSummary {
  readonly formCode: string;
  readonly title: string;
  readonly description: string | null;
  readonly sourceType: CollectFormSourceType;
  readonly status: CollectFormStatus;
  readonly currentVersionNumber: number;
  readonly fieldCount: number;
  readonly hasRepeatGroups: boolean;
  readonly totalOrganizations: number;
  readonly totalRecords: number;
  readonly updatedAt: string;
  readonly latestSchema: CollectFormSchema | null;
  readonly deployments: readonly SuperAdminPlatformFormDeployment[];
}

