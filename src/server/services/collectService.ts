import crypto from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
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
import {
  collectForms,
  collectFormVersions,
  collectRecords,
  organizationMemberships,
  organizationStorageUsage,
  organizations,
  storedFiles,
} from '../../db/schema.ts';
import {
  getEffectiveStoragePolicy,
  getStoredFileRawById,
} from '../../db/storageRepository.ts';
import {
  createOrSaveSubmission,
  getSubmissionDetailBundle,
  resubmitRejectedSubmission,
} from '../../db/submissionRepository.ts';
import {
  extractFlatFormColumns,
  findDuplicateQuestionNumbers,
  flattenSchemaQuestions,
  formatCsvReportForCollectRecord,
  inspectSchemaMetrics,
  sortSchemaByQuestionNumbers,
} from '../../shared/collect/formEngine.ts';
import type {
  CollectAttachmentRef,
  CollectFormAssignmentRecord,
  CollectFormRecord,
  CollectFormReleaseResultItem,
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
  SuperAdminCollectTargetOrg,
  SuperAdminPlatformFormDeployment,
  SuperAdminPlatformFormSummary,
} from '../../shared/types/collect.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ExportJobRecord,
  PlatformRole,
  StoredFileRecord,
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
  uploadDirectFile,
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

  const allQuestions = flattenSchemaQuestions(schema);
  const availableNames = new Set(allQuestions.map((q) => q.node.name));
  for (const { node } of allQuestions) {
    if (node.questionNumber !== undefined && node.questionNumber !== null) {
      const qn = Number(node.questionNumber);
      if (!Number.isInteger(qn) || qn < 1 || qn > 9999) {
        throw new ValidationError(
          `Question "${node.label}" has an invalid question number. Use a whole number from 1 to 9999.`,
        );
      }
    }
    if (node.type === 'calculation') {
      if (
        !node.calculation ||
        !Array.isArray(node.calculation.sourceFieldNames) ||
        node.calculation.sourceFieldNames.length === 0
      ) {
        throw new ValidationError(
          `Calculation column "${node.label}" must select at least one source column.`,
        );
      }
      for (const sourceName of node.calculation.sourceFieldNames) {
        if (sourceName === node.name) {
          throw new ValidationError(
            `Calculation column "${node.label}" cannot reference itself.`,
          );
        }
        if (!availableNames.has(sourceName)) {
          throw new ValidationError(
            `Calculation column "${node.label}" references unknown field "${sourceName}".`,
          );
        }
      }
    }
  }

  const duplicateQuestionNumbers = findDuplicateQuestionNumbers(schema.nodes);
  if (duplicateQuestionNumbers.length > 0) {
    throw new ValidationError(
      `Duplicate question number(s): ${duplicateQuestionNumbers
        .map((n) => `Q${n}`)
        .join(', ')}. Each question must have a unique number.`,
    );
  }
}

export async function listActiveOrganizationsForSuperAdminFormRelease(): Promise<
  SuperAdminCollectTargetOrg[]
> {
  const defaultPolicy = await getEffectiveStoragePolicy();
  const orgRows = await db
    .select({
      id: organizations.id,
      orgUid: organizations.orgUid,
      name: organizations.name,
      code: organizations.code,
      status: organizations.status,
      organizationType: organizations.organizationType,
      totalBytesUsed: organizationStorageUsage.totalBytesUsed,
    })
    .from(organizations)
    .leftJoin(
      organizationStorageUsage,
      eq(organizationStorageUsage.organizationId, organizations.id),
    )
    .where(and(eq(organizations.status, 'ACTIVE'), isNull(organizations.deletedAt)))
    .orderBy(asc(organizations.name));

  return orgRows.map((row) => ({
    id: String(row.id),
    orgUid: row.orgUid ?? null,
    name: row.name,
    code: row.code,
    status: row.status,
    organizationType: row.organizationType,
    storageQuotaBytes: Number(defaultPolicy.orgStorageQuotaBytes),
    storageUsedBytes: Number(row.totalBytesUsed ?? 0),
  }));
}

export async function releaseCollectFormToOrganizations(input: {
  title: string;
  description?: string | null;
  formCode?: string;
  versionLabel?: string;
  changelog?: string | null;
  schema: CollectFormSchema;
  targetOrganizationIds: readonly number[];
  assignToAllOrgUsers?: boolean;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  released: CollectFormReleaseResultItem[];
  totalOrganizations: number;
}> {
  if (input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only Super Admin can release forms across multiple organizations.',
    );
  }
  validateSchemaStructure(input.schema);

  const uniqueOrgIds = Array.from(
    new Set(
      input.targetOrganizationIds.filter(
        (id) => Number.isInteger(id) && id > 0,
      ),
    ),
  );
  if (uniqueOrgIds.length === 0) {
    throw new ValidationError(
      'Select at least one active organization to release this form.',
    );
  }

  const targetOrgs = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      code: organizations.code,
      status: organizations.status,
      deletedAt: organizations.deletedAt,
    })
    .from(organizations)
    .where(inArray(organizations.id, uniqueOrgIds));

  const orgMap = new Map(targetOrgs.map((o) => [o.id, o]));
  for (const orgId of uniqueOrgIds) {
    const org = orgMap.get(orgId);
    if (!org || org.deletedAt) {
      throw new NotFoundError(`Target organization #${orgId} was not found.`);
    }
    if (org.status !== 'ACTIVE') {
      throw new ConflictError(
        `Organization "${org.name}" is currently ${org.status} and cannot receive released forms.`,
      );
    }
  }

  // Generate ONE shared formCode across all target organizations so updates & status sync track cleanly
  const sharedFormCode =
    input.formCode?.trim() ||
    `${
      input.title
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 18) || 'FORM'
    }-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const sortedSchema = sortSchemaByQuestionNumbers(input.schema);
  const released: CollectFormReleaseResultItem[] = [];
  for (const orgId of uniqueOrgIds) {
    const org = orgMap.get(orgId)!;
    const created = await createOrImportInternalCollectForm({
      organizationId: org.id,
      formCode: sharedFormCode,
      title: input.title,
      description: input.description,
      schema: sortedSchema,
      versionLabel: input.versionLabel ?? 'v1.0',
      changelog:
        input.changelog?.trim() || 'Released by Super Admin via M2 Form Studio',
      allowAnonymousGps: true,
      assignToAllOrgUsers: input.assignToAllOrgUsers ?? true,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      requestId: input.requestId,
    });

    await recordOrganizationAuditEvent({
      organizationId: org.id,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'collect.form_released',
      result: 'success',
      targetType: 'collect_form',
      targetId: created.form.id,
      details: {
        formCode: created.form.formCode,
        title: created.form.title,
        versionNumber: created.version.versionNumber,
        assignToAllOrgUsers: input.assignToAllOrgUsers ?? true,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    released.push({
      organizationId: String(org.id),
      organizationName: org.name,
      organizationCode: org.code,
      formId: created.form.id,
      formCode: created.form.formCode,
      versionNumber: created.version.versionNumber,
    });
  }

  return {
    released,
    totalOrganizations: released.length,
  };
}

export async function listPlatformFormsForSuperAdmin(): Promise<
  SuperAdminPlatformFormSummary[]
> {
  const formRows = await db
    .select({
      form: collectForms,
      orgName: organizations.name,
      orgCode: organizations.code,
      orgDeletedAt: organizations.deletedAt,
    })
    .from(collectForms)
    .innerJoin(organizations, eq(collectForms.organizationId, organizations.id))
    .where(isNull(organizations.deletedAt))
    .orderBy(desc(collectForms.updatedAt));

  if (formRows.length === 0) {
    return [];
  }

  const formIds = formRows.map((r) => r.form.id);
  const versionIds = formRows
    .map((r) => r.form.latestVersionId)
    .filter((id): id is number => id !== null && id !== undefined);

  const [recordCounts, versionRows] = await Promise.all([
    db
      .select({
        formId: collectRecords.formId,
        total: count(),
      })
      .from(collectRecords)
      .where(
        and(
          inArray(collectRecords.formId, formIds),
          ne(collectRecords.status, 'DELETED'),
        ),
      )
      .groupBy(collectRecords.formId),
    versionIds.length > 0
      ? db
          .select({
            id: collectFormVersions.id,
            schemaJson: collectFormVersions.schemaJson,
            fieldCount: collectFormVersions.fieldCount,
            hasRepeatGroups: collectFormVersions.hasRepeatGroups,
          })
          .from(collectFormVersions)
          .where(inArray(collectFormVersions.id, versionIds))
      : Promise.resolve([]),
  ]);

  const recMap = new Map(recordCounts.map((r) => [r.formId, Number(r.total)]));
  const verMap = new Map(versionRows.map((v) => [v.id, v]));

  const grouped = new Map<
    string,
    {
      representative: typeof collectForms.$inferSelect;
      deployments: SuperAdminPlatformFormDeployment[];
      totalRecords: number;
      maxVersion: number;
      latestUpdatedAt: Date;
      anyActive: boolean;
      anyDisabled: boolean;
    }
  >();

  for (const row of formRows) {
    const f = row.form;
    const recCount = recMap.get(f.id) ?? 0;
    const dep: SuperAdminPlatformFormDeployment = {
      organizationId: String(f.organizationId),
      organizationName: row.orgName,
      organizationCode: row.orgCode,
      formId: String(f.id),
      status:
        f.status === 'DISABLED' || f.status === 'ARCHIVED' ? f.status : 'ACTIVE',
      versionNumber: f.currentVersionNumber,
      recordCount: recCount,
    };

    const existing = grouped.get(f.formCode);
    if (!existing) {
      grouped.set(f.formCode, {
        representative: f,
        deployments: [dep],
        totalRecords: recCount,
        maxVersion: f.currentVersionNumber,
        latestUpdatedAt: f.updatedAt,
        anyActive: f.status === 'ACTIVE',
        anyDisabled: f.status === 'DISABLED',
      });
    } else {
      existing.deployments.push(dep);
      existing.totalRecords += recCount;
      if (f.currentVersionNumber > existing.maxVersion) {
        existing.maxVersion = f.currentVersionNumber;
        existing.representative = f;
      }
      if (f.updatedAt > existing.latestUpdatedAt) {
        existing.latestUpdatedAt = f.updatedAt;
      }
      if (f.status === 'ACTIVE') existing.anyActive = true;
      if (f.status === 'DISABLED') existing.anyDisabled = true;
    }
  }

  const summaries: SuperAdminPlatformFormSummary[] = [];
  for (const [formCode, entry] of grouped.entries()) {
    const rep = entry.representative;
    const ver = rep.latestVersionId ? verMap.get(rep.latestVersionId) : undefined;
    summaries.push({
      formCode,
      title: rep.title,
      description: rep.description,
      sourceType:
        rep.sourceType === 'odk' ||
        rep.sourceType === 'kobo' ||
        rep.sourceType === 'google_forms'
          ? rep.sourceType
          : 'internal',
      status: entry.anyActive
        ? 'ACTIVE'
        : entry.anyDisabled
          ? 'DISABLED'
          : 'ARCHIVED',
      currentVersionNumber: entry.maxVersion,
      fieldCount: ver?.fieldCount ?? 0,
      hasRepeatGroups: ver?.hasRepeatGroups ?? false,
      totalOrganizations: entry.deployments.length,
      totalRecords: entry.totalRecords,
      updatedAt: entry.latestUpdatedAt.toISOString(),
      latestSchema: ver?.schemaJson ?? null,
      deployments: entry.deployments,
    });
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deployPlatformFormToOrganizations(input: {
  formCode: string;
  targetOrganizationIds: readonly number[];
  assignToAllOrgUsers?: boolean;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  released: CollectFormReleaseResultItem[];
  skippedOrganizationIds: string[];
  totalOrganizations: number;
}> {
  if (input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only Super Admin can deploy platform forms to organizations.',
    );
  }
  const cleanCode = input.formCode.trim();
  if (!cleanCode) {
    throw new ValidationError('Valid formCode is required.');
  }

  const existingDeployments = await db
    .select({
      form: collectForms,
    })
    .from(collectForms)
    .where(eq(collectForms.formCode, cleanCode))
    .orderBy(desc(collectForms.currentVersionNumber), desc(collectForms.updatedAt));

  if (existingDeployments.length === 0) {
    throw new NotFoundError(`No platform form found with code "${cleanCode}".`);
  }

  const sourceForm = existingDeployments[0].form;
  if (!sourceForm.latestVersionId) {
    throw new ConflictError('Source form has no published version yet.');
  }

  const [latestVer] = await db
    .select()
    .from(collectFormVersions)
    .where(eq(collectFormVersions.id, sourceForm.latestVersionId))
    .limit(1);

  if (!latestVer) {
    throw new ConflictError('Source form version schema could not be loaded.');
  }

  const alreadyDeployedOrgIds = new Set(
    existingDeployments.map((d) => d.form.organizationId),
  );
  const uniqueTargets = Array.from(
    new Set(
      input.targetOrganizationIds.filter(
        (id) => Number.isInteger(id) && id > 0,
      ),
    ),
  );
  const newOrgIds = uniqueTargets.filter((id) => !alreadyDeployedOrgIds.has(id));
  const skippedOrganizationIds = uniqueTargets
    .filter((id) => alreadyDeployedOrgIds.has(id))
    .map(String);

  if (newOrgIds.length === 0) {
    return {
      released: [],
      skippedOrganizationIds,
      totalOrganizations: 0,
    };
  }

  const releaseRes = await releaseCollectFormToOrganizations({
    formCode: cleanCode,
    title: sourceForm.title,
    description: sourceForm.description,
    versionLabel: latestVer.versionLabel,
    changelog: `Connected existing form ${cleanCode} (${latestVer.versionLabel})`,
    schema: latestVer.schemaJson,
    targetOrganizationIds: newOrgIds,
    assignToAllOrgUsers: input.assignToAllOrgUsers ?? true,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    requestId: input.requestId,
  });

  return {
    released: releaseRes.released,
    skippedOrganizationIds,
    totalOrganizations: releaseRes.totalOrganizations,
  };
}

export async function publishPlatformFormVersionForSuperAdmin(input: {
  formCode: string;
  title?: string;
  description?: string | null;
  schema: CollectFormSchema;
  versionLabel?: string;
  changelog?: string | null;
  additionalOrganizationIds?: readonly number[];
  assignToAllOrgUsers?: boolean;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{
  updated: CollectFormReleaseResultItem[];
  totalOrganizations: number;
}> {
  if (input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only Super Admin can publish platform-wide form updates.',
    );
  }
  validateSchemaStructure(input.schema);
  const cleanCode = input.formCode.trim();
  const existing = await db
    .select({
      form: collectForms,
      orgName: organizations.name,
      orgCode: organizations.code,
      orgStatus: organizations.status,
      orgDeletedAt: organizations.deletedAt,
    })
    .from(collectForms)
    .innerJoin(organizations, eq(collectForms.organizationId, organizations.id))
    .where(and(eq(collectForms.formCode, cleanCode), isNull(organizations.deletedAt)));

  if (existing.length === 0) {
    throw new NotFoundError(`No platform form found with code "${cleanCode}".`);
  }

  const sortedSchema = sortSchemaByQuestionNumbers(input.schema);
  const updated: CollectFormReleaseResultItem[] = [];
  const updatedOrgIds = new Set<number>();

  for (const row of existing) {
    updatedOrgIds.add(row.form.organizationId);
    const published = await publishCollectFormVersion({
      organizationId: row.form.organizationId,
      formId: row.form.id,
      title: input.title,
      description: input.description,
      schema: sortedSchema,
      versionLabel: input.versionLabel,
      changelog:
        input.changelog?.trim() || 'Updated by Super Admin via Form Studio',
      actorUserId: input.actorUserId,
    });

    await recordOrganizationAuditEvent({
      organizationId: row.form.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'collect.form_version_published',
      result: 'success',
      targetType: 'collect_form',
      targetId: published.form.id,
      details: {
        formCode: published.form.formCode,
        versionNumber: published.version.versionNumber,
        versionLabel: published.version.versionLabel,
        platformWide: true,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    updated.push({
      organizationId: String(row.form.organizationId),
      organizationName: row.orgName,
      organizationCode: row.orgCode,
      formId: published.form.id,
      formCode: published.form.formCode,
      versionNumber: published.version.versionNumber,
    });
  }

  const extras = (input.additionalOrganizationIds ?? []).filter(
    (id) => Number.isInteger(id) && id > 0 && !updatedOrgIds.has(id),
  );
  if (extras.length > 0) {
    const deployed = await releaseCollectFormToOrganizations({
      formCode: cleanCode,
      title: input.title?.trim() || existing[0].form.title,
      description:
        input.description !== undefined
          ? input.description
          : existing[0].form.description,
      versionLabel: input.versionLabel,
      changelog: input.changelog,
      schema: input.schema,
      targetOrganizationIds: extras,
      assignToAllOrgUsers: input.assignToAllOrgUsers ?? true,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      requestId: input.requestId,
    });
    updated.push(...deployed.released);
  }

  return {
    updated,
    totalOrganizations: updated.length,
  };
}

export async function setPlatformFormStatusForSuperAdmin(input: {
  formCode: string;
  status: CollectFormStatus;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<{ formCode: string; status: CollectFormStatus; updatedCount: number }> {
  if (input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only Super Admin can change platform-wide form status.',
    );
  }
  const cleanCode = input.formCode.trim();
  const rows = await db
    .select({ id: collectForms.id, organizationId: collectForms.organizationId })
    .from(collectForms)
    .where(eq(collectForms.formCode, cleanCode));

  if (rows.length === 0) {
    throw new NotFoundError(`No platform form found with code "${cleanCode}".`);
  }

  for (const r of rows) {
    await updateCollectFormStatus({
      organizationId: r.organizationId,
      formId: r.id,
      status: input.status,
      actorUserId: input.actorUserId,
    });
    await recordOrganizationAuditEvent({
      organizationId: r.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'collect.form_status_changed',
      result: 'success',
      targetType: 'collect_form',
      targetId: String(r.id),
      details: { formCode: cleanCode, status: input.status, platformWide: true },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return { formCode: cleanCode, status: input.status, updatedCount: rows.length };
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
  const sortedSchema = sortSchemaByQuestionNumbers(input.schema);
  const created = await createOrUpdateImportedFormWithVersion({
    organizationId: input.organizationId,
    formCode: input.formCode,
    title: input.title,
    description: input.description,
    sourceType: 'internal',
    schema: {
      ...sortedSchema,
      title: input.title,
      metadata: {
        ...sortedSchema.metadata,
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
  const sortedSchema = sortSchemaByQuestionNumbers(input.schema);
  try {
    const published = await publishCollectFormVersion({
      ...input,
      schema: sortedSchema,
    });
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

export interface SyncAndRouteOutcome extends SyncRecordOutcome {
  readonly autoSubmittedSubmissionId?: string | null;
  readonly archivedStorageFile?: StoredFileRecord | null;
  readonly storageArchiveError?: string | null;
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
  autoSubmitToAdmin?: boolean;
  requestId?: string;
}): Promise<SyncAndRouteOutcome> {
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

    let autoSubmittedSubmissionId: string | null =
      outcome.record?.linkedSubmissionId ?? null;
    let archivedStorageFile: StoredFileRecord | null = null;
    let storageArchiveError: string | null = null;

    if (
      input.autoSubmitToAdmin &&
      outcome.outcome === 'SYNCED' &&
      outcome.record
    ) {
      const rec = outcome.record;
      const canAutoSubmit =
        !rec.linkedSubmissionId ||
        rec.approvalStatus === 'REJECTED' ||
        rec.approvalStatus === 'WITHDRAWN';

      if (canAutoSubmit) {
        const submittedBundle = await submitCollectRecordsForApproval({
          organizationId: input.organizationId,
          recordIds: [Number(rec.id)],
          title: rec.title,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          requestId: input.requestId,
        });
        autoSubmittedSubmissionId = submittedBundle.submission.submission.id;
      }

      try {
        const pkg = await getFormVersionForDownload({
          organizationId: input.organizationId,
          formId: input.formId,
          versionId: input.formVersionId,
        });
        if (pkg) {
          const flatColumns = extractFlatFormColumns(pkg.version.schemaJson);
          const csvContent = formatCsvReportForCollectRecord({
            formTitle: rec.formTitle ?? pkg.form.title,
            formCode: rec.formCode ?? pkg.form.formCode,
            recordCode: rec.recordCode,
            title: rec.title,
            collectorLabel:
              rec.collectorDisplayName ||
              rec.collectorEmail ||
              `User #${input.actorUserId}`,
            submittedAt: rec.syncedAt,
            columns: flatColumns,
            rootAnswers: rec.rootAnswers,
          });
          const safeFileSlug = (rec.formCode ?? 'form')
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-');
          const fileName = `${safeFileSlug}-${rec.recordCode.toLowerCase()}.csv`;

          archivedStorageFile = await uploadDirectFile({
            organizationId: input.organizationId,
            userId: input.actorUserId,
            actorRole: input.actorRole,
            fileName,
            mimeType: 'text/csv',
            payload: Buffer.from(csvContent, 'utf8'),
            sourceModuleId: 'm2-collect',
            linkedSubmissionId: autoSubmittedSubmissionId
              ? Number(autoSubmittedSubmissionId)
              : null,
            retentionProtected: true,
            requestId: input.requestId,
          });

          await recordOrganizationAuditEvent({
            organizationId: input.organizationId,
            actorUserId: input.actorUserId,
            actorRole: input.actorRole,
            action: 'collect.record_archived_to_storage',
            result: 'success',
            targetType: 'stored_file',
            targetId: archivedStorageFile.id,
            details: {
              recordId: rec.id,
              recordCode: rec.recordCode,
              submissionId: autoSubmittedSubmissionId,
              fileName: archivedStorageFile.safeName,
            },
            requestId: input.requestId,
          }).catch(() => undefined);
        }
      } catch (archiveErr) {
        storageArchiveError =
          archiveErr instanceof Error
            ? archiveErr.message
            : 'Unable to archive CSV copy into organization storage.';
      }
    }

    let finalRecord = outcome.record;
    if (
      finalRecord &&
      autoSubmittedSubmissionId &&
      input.autoSubmitToAdmin &&
      finalRecord.linkedSubmissionId !== autoSubmittedSubmissionId
    ) {
      finalRecord = {
        ...finalRecord,
        linkedSubmissionId: autoSubmittedSubmissionId,
        approvalStatus: 'SUBMITTED',
      };
    }

    return {
      ...outcome,
      record: finalRecord,
      autoSubmittedSubmissionId,
      archivedStorageFile,
      storageArchiveError,
    };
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

  const singleResubmittableSubId =
    records.length === 1 &&
    records[0].linkedSubmissionId &&
    (records[0].approvalStatus === 'REJECTED' ||
      records[0].approvalStatus === 'WITHDRAWN')
      ? Number(records[0].linkedSubmissionId)
      : null;

  const firstWithGps = records.find(
    (r) => r.gps.latitude !== null && r.gps.longitude !== null,
  );
  const clientCapturedAt = records[0].gps.capturedAt
    ? new Date(records[0].gps.capturedAt)
    : records[0].clientCreatedAt
      ? new Date(records[0].clientCreatedAt)
      : null;
  const clientTimezone = records[0].gps.timezone ?? null;
  const gpsMetadata = firstWithGps
    ? {
        latitude: firstWithGps.gps.latitude,
        longitude: firstWithGps.gps.longitude,
        accuracyMeters: firstWithGps.gps.accuracyMeters,
        status: firstWithGps.gps.status,
        capturedAt: firstWithGps.gps.capturedAt ?? null,
        timezone: firstWithGps.gps.timezone ?? null,
        consentGranted: firstWithGps.gps.status === 'captured',
      }
    : records[0].gps.status !== 'none'
      ? {
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          status: records[0].gps.status,
          capturedAt: records[0].gps.capturedAt ?? null,
          timezone: records[0].gps.timezone ?? null,
          consentGranted: false,
        }
      : null;

  const submissionRecord = singleResubmittableSubId
    ? await resubmitRejectedSubmission({
        organizationId: input.organizationId,
        submissionId: singleResubmittableSubId,
        title: submissionTitle,
        summary: submissionSummary,
        payload: payloadSnapshot,
        fileReferences,
        changeNotes: `Resubmitted ${records.length} record(s) from "${primaryFormTitle}".`,
        clientCapturedAt:
          clientCapturedAt && !Number.isNaN(clientCapturedAt.getTime())
            ? clientCapturedAt
            : null,
        clientTimezone,
        gpsMetadata,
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
        idempotencyKey:
          records.length === 1
            ? `collect-rec-${records[0].id}-u${records[0].clientUpdatedAt}`
            : undefined,
        clientCapturedAt:
          clientCapturedAt && !Number.isNaN(clientCapturedAt.getTime())
            ? clientCapturedAt
            : null,
        clientTimezone,
        gpsMetadata,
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
