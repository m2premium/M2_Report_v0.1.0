import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  checkCollectFormUpdatesForClient,
  createCollectFormSource,
  createOrUpdateImportedFormWithVersion,
  decrementActiveCollectSyncCount,
  deleteCollectFormSource,
  getCollectFormDetailBundle,
  getCollectFormSourceRaw,
  getCollectRecordDetail,
  getFormVersionForDownload,
  incrementActiveCollectSyncCount,
  isActorAuthorizedToCollectForm,
  linkCollectRecordsToSubmission,
  listCollectFormSources,
  listCollectFormsForActor,
  listCollectRecordsPaginated,
  listCollectSyncLogsPaginated,
  logFailedCollectSyncAttempt,
  persistSyncedCollectRecord,
  publishCollectFormVersion,
  replaceCollectFormAssignments,
  type SyncRecordOutcome,
  updateCollectFormSourceTestState,
  updateCollectFormStatus,
} from '../../db/collectRepository.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { organizationMemberships, storedFiles } from '../../db/schema.ts';
import { getStoredFileRawById } from '../../db/storageRepository.ts';
import {
  createOrSaveSubmission,
  getSubmissionDetailBundle,
  resubmitRejectedSubmission,
} from '../../db/submissionRepository.ts';
import { inspectSchemaMetrics } from '../../shared/collect/formEngine.ts';
import type {
  CollectAttachmentRef,
  CollectFormAssignmentRecord,
  CollectFormRecord,
  CollectFormSchema,
  CollectFormSourceRecord,
  CollectFormSourceType,
  CollectFormStatus,
  CollectFormUpdateCheckItem,
  CollectFormVersionRecord,
  CollectGpsCoordinate,
  CollectRepeatEntryInput,
  CollectSubmissionRecord,
  CollectSyncLogRecord,
} from '../../shared/types/collect.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ExportJobRecord,
  PlatformRole,
  SubmissionDetailBundle,
  SubmissionFileRef,
} from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { getActiveCentralServerTransport } from './centralServerClient.ts';
import {
  fetchExternalFormSchema,
  parseGoogleFormJson,
  parseOdkXformXml,
  parseXlsFormWorkbook,
  type RemoteFormSummary,
  testExternalSourceConnection,
} from './collectFormAdapters.ts';
import {
  encryptCollectCredentials,
  maskCredentialHint,
  validateExternalFormSourceUrl,
} from './collectSecurity.ts';
import {
  getExportJobById,
  processExportQueueBatch,
  requestBackgroundExport,
} from './storageService.ts';

function validateSchemaStructure(schema: CollectFormSchema): void {
  if (!schema || typeof schema !== 'object' || !Array.isArray(schema.nodes)) {
    throw new ValidationError('Form schema must include a valid nodes array.');
  }
  const metrics = inspectSchemaMetrics(schema);
  if (metrics.fieldCount === 0) {
    throw new ValidationError(
      'Form schema must contain at least one question field.',
    );
  }
}

export async function listOrganizationFormSources(
  organizationId: number,
): Promise<CollectFormSourceRecord[]> {
  return listCollectFormSources(organizationId);
}

export async function connectFormSource(input: {
  organizationId: number;
  name: string;
  sourceType: CollectFormSourceType;
  baseUrl?: string | null;
  projectIdentifier?: string | null;
  authType: 'none' | 'bearer_token' | 'basic' | 'google_oauth';
  credentials?: Record<string, string> | null;
  testImmediately?: boolean;
  googleAccessToken?: string;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  source: CollectFormSourceRecord;
  testResult?: {
    ok: boolean;
    message: string;
    remoteForms?: RemoteFormSummary[];
  };
}> {
  let normalizedUrl: string | null = input.baseUrl?.trim() || null;
  if (input.sourceType === 'odk' || input.sourceType === 'kobo') {
    if (!normalizedUrl) {
      throw new ValidationError(
        `Server URL is required for ${input.sourceType.toUpperCase()} connections.`,
      );
    }
    const urlCheck = validateExternalFormSourceUrl(normalizedUrl);
    if (!urlCheck.valid || !urlCheck.url) {
      throw new ValidationError(urlCheck.reason ?? 'Invalid external server URL.');
    }
    normalizedUrl = urlCheck.url.toString().replace(/\/+$/, '');
  }

  let encryptedCredentials: string | null = null;
  let credentialHint: string | null = null;
  if (input.credentials && Object.keys(input.credentials).length > 0) {
    encryptedCredentials = encryptCollectCredentials(input.credentials);
    const primarySecret =
      input.credentials.token ??
      input.credentials.apiToken ??
      input.credentials.password ??
      input.credentials.username ??
      null;
    credentialHint = maskCredentialHint(primarySecret);
  }

  const created = await createCollectFormSource({
    organizationId: input.organizationId,
    name: input.name,
    sourceType: input.sourceType,
    baseUrl: normalizedUrl,
    projectIdentifier: input.projectIdentifier ?? null,
    authType: input.authType,
    encryptedCredentials,
    credentialHint,
    status: input.sourceType === 'internal' ? 'CONNECTED' : 'UNVERIFIED',
    createdByUserId: input.actorUserId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.source_created',
    result: 'success',
    targetType: 'collect_form_source',
    targetId: created.id,
    details: { sourceType: created.sourceType, name: created.name },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.testImmediately) {
    const testOutcome = await testFormSourceConnection({
      organizationId: input.organizationId,
      sourceId: Number(created.id),
      googleAccessToken: input.googleAccessToken,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      requestId: input.requestId,
    });
    return testOutcome;
  }

  return { source: created };
}

export async function testFormSourceConnection(input: {
  organizationId: number;
  sourceId: number;
  googleAccessToken?: string;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  source: CollectFormSourceRecord;
  testResult: {
    ok: boolean;
    message: string;
    remoteForms?: RemoteFormSummary[];
  };
}> {
  const rawSource = await getCollectFormSourceRaw(
    input.organizationId,
    input.sourceId,
  );
  if (!rawSource) {
    throw new NotFoundError('Form source configuration was not found.');
  }

  const sourceType = rawSource.sourceType as CollectFormSourceType;
  const testResult = await testExternalSourceConnection({
    sourceType,
    baseUrl: rawSource.baseUrl,
    projectIdentifier: rawSource.projectIdentifier,
    authType: rawSource.authType,
    encryptedCredentials: rawSource.encryptedCredentials,
    googleAccessToken: input.googleAccessToken,
  });

  const updated = await updateCollectFormSourceTestState({
    organizationId: input.organizationId,
    sourceId: input.sourceId,
    status: testResult.ok ? 'CONNECTED' : 'ERROR',
    lastError: testResult.ok ? null : testResult.message,
    testedAt: new Date(),
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.source_tested',
    result: testResult.ok ? 'success' : 'failure',
    targetType: 'collect_form_source',
    targetId: String(input.sourceId),
    details: { sourceType, ok: testResult.ok, message: testResult.message },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    source: updated!,
    testResult,
  };
}

export async function removeFormSource(input: {
  organizationId: number;
  sourceId: number;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<void> {
  const deleted = await deleteCollectFormSource(
    input.organizationId,
    input.sourceId,
  );
  if (!deleted) {
    throw new NotFoundError('Form source configuration was not found.');
  }
  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.source_deleted',
    result: 'success',
    targetType: 'collect_form_source',
    targetId: String(input.sourceId),
    requestId: input.requestId,
  }).catch(() => undefined);
}

export async function createOrImportInternalCollectForm(input: {
  organizationId: number;
  formCode?: string;
  title: string;
  description?: string | null;
  schema: CollectFormSchema;
  versionLabel?: string;
  changelog?: string | null;
  allowAnonymousGps?: boolean;
  assignToAllOrgUsers?: boolean;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  form: CollectFormRecord;
  version: CollectFormVersionRecord;
  createdNewVersion: boolean;
}> {
  validateSchemaStructure(input.schema);
  const created = await createOrUpdateImportedFormWithVersion({
    organizationId: input.organizationId,
    formCode: input.formCode,
    title: input.title,
    description: input.description,
    sourceType: 'internal',
    schema: {
      ...input.schema,
      title: input.title,
      metadata: {
        ...input.schema.metadata,
        sourceType: 'internal',
      },
    },
    versionLabel: input.versionLabel,
    changelog: input.changelog,
    allowAnonymousGps: input.allowAnonymousGps,
    assignToAllOrgUsers: input.assignToAllOrgUsers,
    actorUserId: input.actorUserId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.form_created',
    result: 'success',
    targetType: 'collect_form',
    targetId: created.form.id,
    details: {
      formCode: created.form.formCode,
      sourceType: created.form.sourceType,
      versionNumber: created.version.versionNumber,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return created;
}

export async function importCollectFormFromUploadOrPayload(input: {
  organizationId: number;
  format: 'xlsform_xlsx' | 'odk_xml' | 'google_forms_json' | 'kobo_json';
  title?: string;
  formCode?: string;
  description?: string | null;
  rawText?: string;
  jsonPayload?: Record<string, unknown>;
  fileBuffer?: Buffer;
  assignToAllOrgUsers?: boolean;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  form: CollectFormRecord;
  version: CollectFormVersionRecord;
  createdNewVersion: boolean;
}> {
  let schema: CollectFormSchema;
  let sourceType: CollectFormSourceType = 'internal';
  let externalFormId: string | null = null;

  if (input.format === 'xlsform_xlsx') {
    if (!input.fileBuffer || input.fileBuffer.length === 0) {
      throw new ValidationError('XLSForm (.xlsx) binary file payload is required.');
    }
    schema = await parseXlsFormWorkbook(
      input.fileBuffer,
      input.title?.trim() || 'Imported XLSForm',
    );
    sourceType = 'internal';
  } else if (input.format === 'odk_xml') {
    if (!input.rawText) {
      throw new ValidationError('ODK XForm XML text is required.');
    }
    schema = parseOdkXformXml(
      input.rawText,
      input.title?.trim() || 'Imported ODK Form',
    );
    sourceType = 'odk';
  } else if (input.format === 'google_forms_json') {
    const jsonObj =
      input.jsonPayload ??
      (input.rawText ? (JSON.parse(input.rawText) as Record<string, unknown>) : null);
    if (!jsonObj) {
      throw new ValidationError('Google Forms JSON export payload is required.');
    }
    schema = parseGoogleFormJson(jsonObj);
    sourceType = 'google_forms';
    externalFormId = schema.metadata?.externalFormId ?? null;
  } else {
    const jsonObj =
      input.jsonPayload ??
      (input.rawText ? (JSON.parse(input.rawText) as Record<string, unknown>) : null);
    if (!jsonObj) {
      throw new ValidationError('Kobo asset JSON payload is required.');
    }
    const { parseKoboAssetJson } = await import('./collectFormAdapters.ts');
    schema = parseKoboAssetJson(jsonObj);
    sourceType = 'kobo';
    externalFormId = schema.metadata?.externalFormId ?? null;
  }

  validateSchemaStructure(schema);

  const saved = await createOrUpdateImportedFormWithVersion({
    organizationId: input.organizationId,
    formCode: input.formCode,
    title: input.title?.trim() || schema.title,
    description: input.description ?? schema.description ?? null,
    sourceType,
    externalFormId,
    schema,
    assignToAllOrgUsers: input.assignToAllOrgUsers,
    actorUserId: input.actorUserId,
    changelog: `Imported via ${input.format}`,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.form_imported',
    result: 'success',
    targetType: 'collect_form',
    targetId: saved.form.id,
    details: {
      format: input.format,
      sourceType,
      formCode: saved.form.formCode,
      versionNumber: saved.version.versionNumber,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return saved;
}

export async function importExternalFormFromConnectedSource(input: {
  organizationId: number;
  sourceId: number;
  externalFormId: string;
  assignToAllOrgUsers?: boolean;
  googleAccessToken?: string;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  form: CollectFormRecord;
  version: CollectFormVersionRecord;
  createdNewVersion: boolean;
}> {
  const rawSource = await getCollectFormSourceRaw(
    input.organizationId,
    input.sourceId,
  );
  if (!rawSource) {
    throw new NotFoundError('Form source configuration was not found.');
  }
  if (rawSource.sourceType === 'internal') {
    throw new ValidationError(
      'Internal sources do not fetch from remote endpoints.',
    );
  }

  const fetched = await fetchExternalFormSchema({
    sourceType: rawSource.sourceType as 'odk' | 'kobo' | 'google_forms',
    baseUrl: rawSource.baseUrl,
    projectIdentifier: rawSource.projectIdentifier,
    authType: rawSource.authType,
    encryptedCredentials: rawSource.encryptedCredentials,
    externalFormId: input.externalFormId,
    googleAccessToken: input.googleAccessToken,
  });

  validateSchemaStructure(fetched.schema);

  const saved = await createOrUpdateImportedFormWithVersion({
    organizationId: input.organizationId,
    title: fetched.schema.title,
    description: fetched.schema.description ?? null,
    sourceType: rawSource.sourceType as CollectFormSourceType,
    sourceId: rawSource.id,
    externalFormId: input.externalFormId.trim(),
    externalUrl: fetched.externalUrl,
    schema: fetched.schema,
    versionLabel: fetched.externalVersion,
    changelog: `Synced from ${rawSource.name} (${fetched.externalVersion})`,
    assignToAllOrgUsers: input.assignToAllOrgUsers,
    actorUserId: input.actorUserId,
  });

  await updateCollectFormSourceTestState({
    organizationId: input.organizationId,
    sourceId: rawSource.id,
    status: 'CONNECTED',
    lastError: null,
    testedAt: new Date(),
    syncedAt: new Date(),
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.form_synced_from_source',
    result: 'success',
    targetType: 'collect_form',
    targetId: saved.form.id,
    details: {
      sourceId: rawSource.id,
      externalFormId: input.externalFormId,
      createdNewVersion: saved.createdNewVersion,
      versionNumber: saved.version.versionNumber,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return saved;
}

export async function publishCollectFormUpdateVersion(input: {
  organizationId: number;
  formId: number;
  title?: string;
  description?: string | null;
  schema: CollectFormSchema;
  versionLabel?: string;
  changelog?: string | null;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{ form: CollectFormRecord; version: CollectFormVersionRecord }> {
  validateSchemaStructure(input.schema);
  try {
    const published = await publishCollectFormVersion(input);
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'collect.form_version_published',
      result: 'success',
      targetType: 'collect_form',
      targetId: published.form.id,
      details: {
        versionNumber: published.version.versionNumber,
        versionLabel: published.version.versionLabel,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
    return published;
  } catch (err) {
    if (err instanceof Error && err.message === 'COLLECT_FORM_NOT_FOUND') {
      throw new NotFoundError('Collect form was not found in this organization.');
    }
    throw err;
  }
}

export async function setCollectFormStatus(input: {
  organizationId: number;
  formId: number;
  status: CollectFormStatus;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<CollectFormRecord> {
  const updated = await updateCollectFormStatus(input);
  if (!updated) {
    throw new NotFoundError('Collect form was not found in this organization.');
  }
  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.form_status_updated',
    result: 'success',
    targetType: 'collect_form',
    targetId: updated.id,
    details: { status: updated.status },
    requestId: input.requestId,
  }).catch(() => undefined);
  return updated;
}

export async function updateCollectFormAssignments(input: {
  organizationId: number;
  formId: number;
  assignAllOrgUsers: boolean;
  userIds: readonly number[];
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<CollectFormAssignmentRecord[]> {
  const bundle = await getCollectFormDetailBundle({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.actorUserId,
  });
  if (!bundle) {
    throw new NotFoundError('Collect form was not found in this organization.');
  }

  if (!input.assignAllOrgUsers && input.userIds.length > 0) {
    const memberships = await db
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          inArray(organizationMemberships.userId, [...input.userIds]),
          eq(organizationMemberships.status, 'active'),
        ),
      );
    const validIds = new Set(memberships.map((m) => m.userId));
    const invalid = input.userIds.filter((uid) => !validIds.has(uid));
    if (invalid.length > 0) {
      throw new ValidationError(
        `User(s) [${invalid.join(', ')}] do not belong to active members of this organization.`,
      );
    }
  }

  const assignments = await replaceCollectFormAssignments(input);
  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.form_assignments_updated',
    result: 'success',
    targetType: 'collect_form',
    targetId: String(input.formId),
    details: {
      assignAllOrgUsers: input.assignAllOrgUsers,
      userCount: input.userIds.length,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return assignments;
}

export async function listFormsVisibleToActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  includeDisabled?: boolean;
}): Promise<CollectFormRecord[]> {
  return listCollectFormsForActor(input);
}

export async function getCollectFormDetailForActor(input: {
  organizationId: number;
  formId: number;
  actorUserId: number;
  actorRole: PlatformRole;
}) {
  const authorized = await isActorAuthorizedToCollectForm({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });
  if (!authorized) {
    throw new AuthorizationError('You are not assigned to access this form.');
  }

  const bundle = await getCollectFormDetailBundle({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.actorUserId,
  });
  if (!bundle) {
    throw new NotFoundError('Collect form was not found in this organization.');
  }
  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  if (!isAdmin && bundle.form.status !== 'ACTIVE') {
    throw new ConflictError('This form is currently disabled.');
  }
  return bundle;
}

export async function checkFormUpdatesForClient(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  localVersions: readonly {
    formId: string;
    versionNumber: number;
    sourceVersionHash?: string;
    activeDraftCount?: number;
  }[];
}): Promise<CollectFormUpdateCheckItem[]> {
  return checkCollectFormUpdatesForClient(input);
}

export async function downloadFormPackageForOffline(input: {
  organizationId: number;
  formId: number;
  versionId?: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{
  form: CollectFormRecord;
  version: CollectFormVersionRecord;
}> {
  const authorized = await isActorAuthorizedToCollectForm({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });
  if (!authorized) {
    throw new AuthorizationError('You are not assigned to download this form.');
  }

  const pkg = await getFormVersionForDownload({
    organizationId: input.organizationId,
    formId: input.formId,
    versionId: input.versionId,
  });
  if (!pkg) {
    throw new NotFoundError('Form or requested version was not found.');
  }
  if (pkg.form.status !== 'ACTIVE') {
    throw new ConflictError('Disabled or archived forms cannot be downloaded for collection.');
  }

  const bundle = await getCollectFormDetailBundle({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.actorUserId,
  });

  const matchingVer =
    bundle?.versions.find((v) => v.id === String(pkg.version.id)) ??
    bundle?.form.latestVersion;

  if (!bundle || !matchingVer) {
    throw new NotFoundError('Form version metadata could not be loaded.');
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.form_downloaded_offline',
    result: 'success',
    targetType: 'collect_form',
    targetId: bundle.form.id,
    details: {
      formVersionId: matchingVer.id,
      versionNumber: matchingVer.versionNumber,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    form: bundle.form,
    version: matchingVer,
  };
}

export async function syncCollectedRecordFromClient(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  formId: number;
  formVersionId: number;
  clientSubmissionId: string;
  idempotencyKey: string;
  operationId?: string | null;
  operationType?: string | null;
  payloadRef?: string | null;
  title: string;
  rootAnswers: Record<string, unknown>;
  repeatEntries: readonly CollectRepeatEntryInput[];
  attachments: readonly CollectAttachmentRef[];
  gps: CollectGpsCoordinate;
  clientCreatedAt?: string;
  clientUpdatedAt?: string;
  attemptNumber?: number;
  strictVersionCheck?: boolean;
  conflictResolution?:
    | 'KEEP_LOCAL_FORCE_VERSION'
    | 'UPGRADE_TO_LATEST_VERSION';
  requestId?: string;
}): Promise<SyncRecordOutcome> {
  // Verify every attachment storedFileId belongs to this organization and is ACTIVE
  const verifiedAttachments: CollectAttachmentRef[] = [];
  for (const att of input.attachments) {
    if (!att.storedFileId) {
      await logFailedCollectSyncAttempt({
        organizationId: input.organizationId,
        collectorUserId: input.actorUserId,
        formId: input.formId,
        formVersionId: input.formVersionId,
        clientSubmissionId: input.clientSubmissionId,
        idempotencyKey: input.idempotencyKey,
        attemptNumber: input.attemptNumber ?? 1,
        outcome: 'ATTACHMENT_PENDING',
        errorMessage: `Attachment "${att.fileName}" has not been uploaded to Module 006 storage yet.`,
      });
      throw new ValidationError(
        `Attachment "${att.fileName}" must finish uploading to organization storage before record sync.`,
      );
    }

    const stored = await getStoredFileRawById(
      input.organizationId,
      Number(att.storedFileId),
    );
    if (!stored || stored.status !== 'ACTIVE') {
      throw new ValidationError(
        `Attachment "${att.fileName}" (fileId ${att.storedFileId}) was not found or is not active in organization storage.`,
      );
    }

    verifiedAttachments.push({
      ...att,
      storedFileId: String(stored.id),
      fileKey: stored.objectKey,
      checksumSha256: stored.checksumSha256,
      sizeBytes: Number(stored.sizeBytes),
      mimeType: stored.mimeType,
      uploadStatus: 'UPLOADED',
    });
  }

  incrementActiveCollectSyncCount();
  try {
    const outcome = await persistSyncedCollectRecord({
      organizationId: input.organizationId,
      collectorUserId: input.actorUserId,
      collectorRole: input.actorRole,
      formId: input.formId,
      formVersionId: input.formVersionId,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      operationId: input.operationId ?? null,
      operationType: input.operationType ?? null,
      payloadRef: input.payloadRef ?? null,
      title: input.title,
      rootAnswers: input.rootAnswers,
      repeatEntries: input.repeatEntries,
      attachments: verifiedAttachments,
      gps: input.gps,
      clientCreatedAt: input.clientCreatedAt,
      clientUpdatedAt: input.clientUpdatedAt,
      attemptNumber: input.attemptNumber,
      strictVersionCheck: input.strictVersionCheck,
      conflictResolution: input.conflictResolution,
    });

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action:
        outcome.outcome === 'CONFLICT'
          ? 'collect.sync_conflict'
          : outcome.outcome === 'VALIDATION_FAILED'
            ? 'collect.sync_validation_failed'
            : 'collect.record_synced',
      result:
        outcome.outcome === 'SYNCED' || outcome.outcome === 'DEDUPLICATED'
          ? 'success'
          : 'failure',
      targetType: 'collect_record',
      targetId: outcome.record?.id ?? input.clientSubmissionId,
      details: {
        outcome: outcome.outcome,
        formId: input.formId,
        formVersionId: input.formVersionId,
        repeatCount: input.repeatEntries.length,
        attachmentCount: verifiedAttachments.length,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    return outcome;
  } catch (err) {
    if (err instanceof Error) {
      if (err.message === 'COLLECT_FORM_ACCESS_DENIED') {
        throw new AuthorizationError('You are not assigned to collect submissions for this form.');
      }
      if (err.message === 'COLLECT_FORM_NOT_FOUND') {
        throw new NotFoundError('Target form was not found in this organization.');
      }
      if (err.message === 'COLLECT_FORM_VERSION_NOT_FOUND') {
        throw new NotFoundError('Target form version was not found.');
      }
      if (err.message === 'COLLECT_FORM_DISABLED') {
        throw new ConflictError('This form is disabled and can no longer accept new submissions.');
      }
      if (err.message === 'COLLECT_RECORD_LOCKED_BY_APPROVAL') {
        throw new ConflictError(
          'This record has already been approved or forwarded and cannot be overwritten.',
        );
      }
    }
    throw err;
  } finally {
    decrementActiveCollectSyncCount();
  }
}

export async function listCollectedRecordsForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  formId?: number;
  fromDate?: Date;
  toDate?: Date;
  onlyOwn?: boolean;
  page: number;
  limit: number;
}): Promise<PaginatedResult<CollectSubmissionRecord>> {
  return listCollectRecordsPaginated(input);
}

export async function getCollectedRecordForActor(input: {
  organizationId: number;
  recordId: number;
  actorUserId: number;
  actorRole: PlatformRole;
}): Promise<CollectSubmissionRecord> {
  const rec = await getCollectRecordDetail(input);
  if (!rec) {
    throw new NotFoundError('Collected record was not found.');
  }
  return rec;
}

export async function submitCollectRecordsForApproval(input: {
  organizationId: number;
  recordIds: readonly number[];
  title?: string;
  summary?: string;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{
  submission: SubmissionDetailBundle;
  linkedRecordIds: string[];
}> {
  if (input.recordIds.length === 0) {
    throw new ValidationError('Select at least one synced record to submit for approval.');
  }

  const records: CollectSubmissionRecord[] = [];
  for (const recId of input.recordIds) {
    const rec = await getCollectRecordDetail({
      organizationId: input.organizationId,
      recordId: recId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
    });
    if (!rec) {
      throw new NotFoundError(`Collected record ${recId} was not found or is inaccessible.`);
    }
    if (
      rec.linkedSubmissionId &&
      !['REJECTED', 'WITHDRAWN'].includes(rec.approvalStatus)
    ) {
      throw new ConflictError(
        `Record ${rec.recordCode} is already linked to submission #${rec.linkedSubmissionId} (${rec.approvalStatus}).`,
      );
    }
    records.push(rec);
  }

  const primaryFormCode = records[0].formCode ?? 'COLLECT';
  const primaryFormTitle = records[0].formTitle ?? 'Field Collection';
  const submissionTitle =
    input.title?.trim() ||
    (records.length === 1
      ? `${primaryFormCode}: ${records[0].title}`
      : `${primaryFormCode} Batch (${records.length} records)`
    ).slice(0, 140);

  const timestamps = records.map((r) => new Date(r.clientCreatedAt).getTime());
  const minPeriod = new Date(Math.min(...timestamps)).toISOString().slice(0, 10);
  const maxPeriod = new Date(Math.max(...timestamps)).toISOString().slice(0, 10);
  const collectionPeriod = minPeriod === maxPeriod ? minPeriod : `${minPeriod} to ${maxPeriod}`;

  const submissionSummary =
    input.summary?.trim() ||
    `Collected ${records.length} record(s) from "${primaryFormTitle}" (${records.reduce((s, r) => s + r.repeatEntryCount, 0)} repeat entries).`;

  // Collect verified stored attachment references
  const storedIds = Array.from(
    new Set(
      records.flatMap((r) =>
        r.attachmentRefs
          .map((a) => (a.storedFileId ? Number(a.storedFileId) : 0))
          .filter((id) => id > 0),
      ),
    ),
  );

  const fileReferences: SubmissionFileRef[] = [];
  if (storedIds.length > 0) {
    const fileRows = await db
      .select()
      .from(storedFiles)
      .where(
        and(
          eq(storedFiles.organizationId, input.organizationId),
          inArray(storedFiles.id, storedIds),
        ),
      );
    for (const f of fileRows) {
      fileReferences.push({
        fileId: String(f.id),
        fileName: f.safeName,
        mimeType: f.mimeType,
        sizeBytes: Number(f.sizeBytes),
        checksumSha256: f.checksumSha256,
        storageRef: f.objectKey,
      });
    }
  }

  const payloadSnapshot: Record<string, unknown> = {
    formCode: primaryFormCode,
    formTitle: primaryFormTitle,
    formIds: Array.from(new Set(records.map((r) => r.formId))),
    recordCount: records.length,
    collectionPeriod,
    totalRepeatEntries: records.reduce((s, r) => s + r.repeatEntryCount, 0),
    gpsCapturedCount: records.filter((r) => r.gps.latitude !== null).length,
    records: records.map((r) => ({
      recordId: r.id,
      recordCode: r.recordCode,
      title: r.title,
      formVersionNumber: r.formVersionNumber,
      gps: r.gps,
      rootAnswers: r.rootAnswers,
      repeatEntries: r.repeatEntries.map((re) => ({
        entryKey: re.entryKey,
        parentEntryKey: re.parentEntryKey,
        groupPath: re.groupPath,
        repeatIndex: re.repeatIndex,
        answers: re.answers,
      })),
    })),
  };

  const singleRejectedSubId =
    records.length === 1 &&
    records[0].linkedSubmissionId &&
    records[0].approvalStatus === 'REJECTED'
      ? Number(records[0].linkedSubmissionId)
      : null;

  const submissionRecord = singleRejectedSubId
    ? await resubmitRejectedSubmission({
        organizationId: input.organizationId,
        submissionId: singleRejectedSubId,
        title: submissionTitle,
        summary: submissionSummary,
        payload: payloadSnapshot,
        fileReferences,
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        requestId: input.requestId,
      })
    : await createOrSaveSubmission({
        organizationId: input.organizationId,
        submissionType: 'collect_submission',
        title: submissionTitle,
        summary: submissionSummary,
        sourceRecordRef:
          records.length === 1 ? records[0].recordCode : primaryFormCode,
        payload: payloadSnapshot,
        fileReferences,
        action: 'submit',
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        requestId: input.requestId,
      });

  await linkCollectRecordsToSubmission({
    organizationId: input.organizationId,
    recordIds: input.recordIds,
    submissionId: Number(submissionRecord.id),
    approvalStatus: submissionRecord.status,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.submitted_for_approval',
    result: 'success',
    targetType: 'submission',
    targetId: submissionRecord.id,
    details: {
      recordCount: records.length,
      recordIds: records.map((r) => r.id),
      formCode: primaryFormCode,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const canReviewAllOrg =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  const bundle = await getSubmissionDetailBundle({
    organizationId: input.organizationId,
    submissionId: Number(submissionRecord.id),
    actorUserId: input.actorUserId,
    canReviewAllOrg,
    centralServerConfigured: getActiveCentralServerTransport().isConfigured(),
  });

  return {
    submission: bundle!,
    linkedRecordIds: records.map((r) => r.id),
  };
}

export async function requestCollectDataExport(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  format: 'xlsx' | 'csv' | 'pdf';
  title?: string;
  formId?: number;
  recordIds?: readonly number[];
  fromDate?: string;
  toDate?: string;
  onlyOwn?: boolean;
  processImmediately?: boolean;
  requestId?: string;
}): Promise<ExportJobRecord> {
  const title =
    input.title?.trim() ||
    (input.formId
      ? `M2 Collect Form #${input.formId} Export`
      : 'M2 Collect Organization Field Report');

  const job = await requestBackgroundExport({
    organizationId: input.organizationId,
    requestedByUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceModuleId: 'm2-collect',
    resourceType: 'collect_form_records',
    format: input.format,
    title,
    filters: {
      formId: input.formId ?? undefined,
      recordIds:
        input.recordIds && input.recordIds.length > 0
          ? [...input.recordIds]
          : undefined,
      fromDate: input.fromDate ?? undefined,
      toDate: input.toDate ?? undefined,
      collectorUserId:
        input.actorRole === 'org_user' || input.onlyOwn
          ? input.actorUserId
          : undefined,
      failOnEmpty: true,
    },
    formattingOptions: {
      orientation: 'landscape',
      includeSummary: true,
      includePageNumbers: true,
    },
    requestId: input.requestId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'collect.export_requested',
    result: 'success',
    targetType: 'export_job',
    targetId: job.id,
    details: {
      exportCode: job.exportCode,
      format: input.format,
      formId: input.formId ?? null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.processImmediately) {
    await processExportQueueBatch();
    const refreshed = await getExportJobById(
      input.organizationId,
      Number(job.id),
    ).catch(() => null);
    return refreshed ?? job;
  } else {
    setImmediate(() => {
      processExportQueueBatch().catch(() => undefined);
    });
  }

  return job;
}

export async function listCollectSyncHistoryForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  page: number;
  limit: number;
}): Promise<PaginatedResult<CollectSyncLogRecord>> {
  return listCollectSyncLogsPaginated(input);
}
