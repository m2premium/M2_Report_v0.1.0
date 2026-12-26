import crypto from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from './index.ts';
import {
  collectFormAssignments,
  collectForms,
  collectFormSources,
  collectFormVersions,
  collectRecords,
  collectRepeatEntries,
  collectSyncLogs,
  submissions,
  users,
} from './schema.ts';
import {
  inspectSchemaMetrics,
  recomputeCollectSchemaAnswers,
  validateCollectSubmissionPayload,
} from '../shared/collect/formEngine.ts';
import type {
  CollectAttachmentRef,
  CollectConflictDetails,
  CollectFormAssignmentRecord,
  CollectFormRecord,
  CollectFormSchema,
  CollectFormSourceRecord,
  CollectFormSourceType,
  CollectFormStatus,
  CollectFormUpdateCheckItem,
  CollectFormVersionRecord,
  CollectGpsCoordinate,
  CollectRecordApprovalState,
  CollectRepeatEntryInput,
  CollectRepeatEntryRecord,
  CollectSourceStatus,
  CollectSubmissionRecord,
  CollectSyncLogRecord,
} from '../shared/types/collect.ts';
import type { PaginatedResult } from '../shared/types/common.ts';
import type { PlatformRole, SubmissionStatus } from '../shared/types/tenant.ts';
import { computeSchemaVersionHash, maskCredentialHint } from '../server/services/collectSecurity.ts';

function normalizeSourceType(val: string): CollectFormSourceType {
  if (val === 'odk' || val === 'kobo' || val === 'google_forms') {
    return val;
  }
  return 'internal';
}

function normalizeSourceStatus(val: string): CollectSourceStatus {
  if (val === 'CONNECTED' || val === 'ERROR' || val === 'DISABLED') {
    return val;
  }
  return 'UNVERIFIED';
}

function normalizeFormStatus(val: string): CollectFormStatus {
  if (val === 'DISABLED' || val === 'ARCHIVED') {
    return val;
  }
  return 'ACTIVE';
}

function normalizeApprovalState(val: string | null | undefined): CollectRecordApprovalState {
  if (
    val === 'DRAFT' ||
    val === 'SUBMITTED' ||
    val === 'UNDER_REVIEW' ||
    val === 'APPROVED' ||
    val === 'REJECTED' ||
    val === 'FORWARDING' ||
    val === 'FORWARDED' ||
    val === 'FORWARD_FAILED' ||
    val === 'WITHDRAWN'
  ) {
    return val as SubmissionStatus;
  }
  return 'NOT_SUBMITTED';
}

function mapSourceRow(row: typeof collectFormSources.$inferSelect): CollectFormSourceRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    name: row.name,
    sourceType: normalizeSourceType(row.sourceType),
    baseUrl: row.baseUrl,
    projectIdentifier: row.projectIdentifier,
    authType:
      row.authType === 'bearer_token' ||
      row.authType === 'basic' ||
      row.authType === 'google_oauth'
        ? row.authType
        : 'none',
    credentialHint: row.credentialHint,
    hasCredentials: Boolean(row.encryptedCredentials),
    status: normalizeSourceStatus(row.status),
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    lastError: row.lastError,
    createdByUserId: row.createdByUserId ? String(row.createdByUserId) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapVersionRow(row: typeof collectFormVersions.$inferSelect): CollectFormVersionRecord {
  return {
    id: String(row.id),
    formId: String(row.formId),
    organizationId: String(row.organizationId),
    versionNumber: row.versionNumber,
    versionLabel: row.versionLabel,
    sourceVersionHash: row.sourceVersionHash,
    schema: row.schemaJson,
    fieldCount: row.fieldCount,
    hasRepeatGroups: row.hasRepeatGroups,
    isPublished: row.isPublished,
    changelog: row.changelog,
    publishedByUserId: row.publishedByUserId ? String(row.publishedByUserId) : null,
    publishedAt: row.publishedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createCollectFormSource(input: {
  organizationId: number;
  name: string;
  sourceType: CollectFormSourceType;
  baseUrl?: string | null;
  projectIdentifier?: string | null;
  authType: 'none' | 'bearer_token' | 'basic' | 'google_oauth';
  encryptedCredentials?: string | null;
  credentialHint?: string | null;
  status?: CollectSourceStatus;
  createdByUserId: number;
}): Promise<CollectFormSourceRecord> {
  const now = new Date();
  const [created] = await db
    .insert(collectFormSources)
    .values({
      organizationId: input.organizationId,
      name: input.name.trim(),
      sourceType: input.sourceType,
      baseUrl: input.baseUrl?.trim() || null,
      projectIdentifier: input.projectIdentifier?.trim() || null,
      authType: input.authType,
      encryptedCredentials: input.encryptedCredentials ?? null,
      credentialHint: input.credentialHint ?? null,
      status: input.status ?? 'UNVERIFIED',
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return mapSourceRow(created);
}

export async function listCollectFormSources(
  organizationId: number,
): Promise<CollectFormSourceRecord[]> {
  const rows = await db
    .select()
    .from(collectFormSources)
    .where(eq(collectFormSources.organizationId, organizationId))
    .orderBy(desc(collectFormSources.createdAt));
  return rows.map(mapSourceRow);
}

export async function getCollectFormSourceRaw(
  organizationId: number,
  sourceId: number,
): Promise<typeof collectFormSources.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(collectFormSources)
    .where(
      and(
        eq(collectFormSources.organizationId, organizationId),
        eq(collectFormSources.id, sourceId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function updateCollectFormSourceTestState(input: {
  organizationId: number;
  sourceId: number;
  status: CollectSourceStatus;
  lastError: string | null;
  testedAt: Date;
  syncedAt?: Date;
  encryptedCredentials?: string;
  rawSecretHint?: string | null;
}): Promise<CollectFormSourceRecord | null> {
  const patch: Partial<typeof collectFormSources.$inferInsert> = {
    status: input.status,
    lastError: input.lastError,
    lastTestedAt: input.testedAt,
    updatedAt: new Date(),
  };
  if (input.syncedAt) {
    patch.lastSyncedAt = input.syncedAt;
  }
  if (input.encryptedCredentials !== undefined) {
    patch.encryptedCredentials = input.encryptedCredentials;
    patch.credentialHint = maskCredentialHint(input.rawSecretHint);
  }

  const [updated] = await db
    .update(collectFormSources)
    .set(patch)
    .where(
      and(
        eq(collectFormSources.organizationId, input.organizationId),
        eq(collectFormSources.id, input.sourceId),
      ),
    )
    .returning();

  return updated ? mapSourceRow(updated) : null;
}

export async function deleteCollectFormSource(
  organizationId: number,
  sourceId: number,
): Promise<boolean> {
  const deleted = await db
    .delete(collectFormSources)
    .where(
      and(
        eq(collectFormSources.organizationId, organizationId),
        eq(collectFormSources.id, sourceId),
      ),
    )
    .returning({ id: collectFormSources.id });
  return deleted.length > 0;
}

function generateFormCode(title: string): string {
  const prefix = title
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18) || 'FORM';
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${suffix}`;
}

export async function createOrUpdateImportedFormWithVersion(input: {
  organizationId: number;
  formCode?: string;
  title: string;
  description?: string | null;
  sourceType: CollectFormSourceType;
  sourceId?: number | null;
  externalFormId?: string | null;
  externalUrl?: string | null;
  schema: CollectFormSchema;
  versionLabel?: string;
  changelog?: string | null;
  allowAnonymousGps?: boolean;
  assignToAllOrgUsers?: boolean;
  actorUserId: number;
}): Promise<{
  form: CollectFormRecord;
  version: CollectFormVersionRecord;
  createdNewVersion: boolean;
}> {
  const now = new Date();
  const metrics = inspectSchemaMetrics(input.schema);
  const hash = computeSchemaVersionHash(input.schema);

  const result = await db.transaction(async (tx) => {
    let existingForm: typeof collectForms.$inferSelect | undefined;
    if (input.externalFormId) {
      const [foundByExt] = await tx
        .select()
        .from(collectForms)
        .where(
          and(
            eq(collectForms.organizationId, input.organizationId),
            eq(collectForms.sourceType, input.sourceType),
            eq(collectForms.externalFormId, input.externalFormId),
          ),
        )
        .limit(1);
      existingForm = foundByExt;
    }

    if (!existingForm && input.formCode) {
      const [foundByCode] = await tx
        .select()
        .from(collectForms)
        .where(
          and(
            eq(collectForms.organizationId, input.organizationId),
            eq(collectForms.formCode, input.formCode.trim()),
          ),
        )
        .limit(1);
      existingForm = foundByCode;
    }

    if (existingForm) {
      const [latestVer] = existingForm.latestVersionId
        ? await tx
            .select()
            .from(collectFormVersions)
            .where(eq(collectFormVersions.id, existingForm.latestVersionId))
            .limit(1)
        : [];

      if (latestVer && latestVer.sourceVersionHash === hash) {
        return {
          formRow: existingForm,
          versionRow: latestVer,
          createdNewVersion: false,
        };
      }

      const nextVerNum = existingForm.currentVersionNumber + 1;
      const [createdVer] = await tx
        .insert(collectFormVersions)
        .values({
          organizationId: input.organizationId,
          formId: existingForm.id,
          versionNumber: nextVerNum,
          versionLabel: input.versionLabel?.trim() || `v${nextVerNum}.0`,
          sourceVersionHash: hash,
          schemaJson: input.schema,
          fieldCount: metrics.fieldCount,
          hasRepeatGroups: metrics.hasRepeatGroups,
          isPublished: true,
          changelog: input.changelog?.trim() || 'Updated form schema',
          publishedByUserId: input.actorUserId,
          publishedAt: now,
          createdAt: now,
        })
        .returning();

      const [updatedForm] = await tx
        .update(collectForms)
        .set({
          title: input.title.trim(),
          description: input.description?.trim() ?? existingForm.description,
          currentVersionNumber: nextVerNum,
          latestVersionId: createdVer.id,
          updatedAt: now,
        })
        .where(eq(collectForms.id, existingForm.id))
        .returning();

      return {
        formRow: updatedForm,
        versionRow: createdVer,
        createdNewVersion: true,
      };
    }

    const code = input.formCode?.trim() || generateFormCode(input.title);
    const [createdForm] = await tx
      .insert(collectForms)
      .values({
        organizationId: input.organizationId,
        formCode: code,
        title: input.title.trim(),
        description: input.description?.trim() || null,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? null,
        externalFormId: input.externalFormId?.trim() || null,
        externalUrl: input.externalUrl?.trim() || null,
        status: 'ACTIVE',
        currentVersionNumber: 1,
        allowAnonymousGps: input.allowAnonymousGps ?? true,
        createdByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const [createdVer] = await tx
      .insert(collectFormVersions)
      .values({
        organizationId: input.organizationId,
        formId: createdForm.id,
        versionNumber: 1,
        versionLabel: input.versionLabel?.trim() || 'v1.0',
        sourceVersionHash: hash,
        schemaJson: input.schema,
        fieldCount: metrics.fieldCount,
        hasRepeatGroups: metrics.hasRepeatGroups,
        isPublished: true,
        changelog: input.changelog?.trim() || 'Initial version',
        publishedByUserId: input.actorUserId,
        publishedAt: now,
        createdAt: now,
      })
      .returning();

    const [finalForm] = await tx
      .update(collectForms)
      .set({ latestVersionId: createdVer.id })
      .where(eq(collectForms.id, createdForm.id))
      .returning();

    if (input.assignToAllOrgUsers !== false) {
      await tx.insert(collectFormAssignments).values({
        organizationId: input.organizationId,
        formId: createdForm.id,
        userId: null,
        assignmentScope: 'all_org_users',
        canCollect: true,
        canViewAllRecords: false,
        assignedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      });
    }

    return {
      formRow: finalForm,
      versionRow: createdVer,
      createdNewVersion: true,
    };
  });

  const hydrated = await hydrateCollectForms(
    input.organizationId,
    [result.formRow],
    input.actorUserId,
  );
  return {
    form: hydrated[0],
    version: mapVersionRow(result.versionRow),
    createdNewVersion: result.createdNewVersion,
  };
}

export async function publishCollectFormVersion(input: {
  organizationId: number;
  formId: number;
  title?: string;
  description?: string | null;
  schema: CollectFormSchema;
  versionLabel?: string;
  changelog?: string | null;
  actorUserId: number;
}): Promise<{ form: CollectFormRecord; version: CollectFormVersionRecord }> {
  const now = new Date();
  const metrics = inspectSchemaMetrics(input.schema);
  const hash = computeSchemaVersionHash(input.schema);

  const saved = await db.transaction(async (tx) => {
    const [formRow] = await tx
      .select()
      .from(collectForms)
      .where(
        and(
          eq(collectForms.organizationId, input.organizationId),
          eq(collectForms.id, input.formId),
        ),
      )
      .limit(1);
    if (!formRow) {
      return null;
    }

    const nextVerNum = formRow.currentVersionNumber + 1;
    const [createdVer] = await tx
      .insert(collectFormVersions)
      .values({
        organizationId: input.organizationId,
        formId: formRow.id,
        versionNumber: nextVerNum,
        versionLabel: input.versionLabel?.trim() || `v${nextVerNum}.0`,
        sourceVersionHash: hash,
        schemaJson: input.schema,
        fieldCount: metrics.fieldCount,
        hasRepeatGroups: metrics.hasRepeatGroups,
        isPublished: true,
        changelog: input.changelog?.trim() || `Published version ${nextVerNum}`,
        publishedByUserId: input.actorUserId,
        publishedAt: now,
        createdAt: now,
      })
      .returning();

    const [updatedForm] = await tx
      .update(collectForms)
      .set({
        title: input.title?.trim() || formRow.title,
        description:
          input.description !== undefined
            ? input.description?.trim() || null
            : formRow.description,
        currentVersionNumber: nextVerNum,
        latestVersionId: createdVer.id,
        updatedAt: now,
      })
      .where(eq(collectForms.id, formRow.id))
      .returning();

    return { formRow: updatedForm, versionRow: createdVer };
  });

  if (!saved) {
    throw new Error('COLLECT_FORM_NOT_FOUND');
  }

  const hydrated = await hydrateCollectForms(
    input.organizationId,
    [saved.formRow],
    input.actorUserId,
  );
  return {
    form: hydrated[0],
    version: mapVersionRow(saved.versionRow),
  };
}

async function hydrateCollectForms(
  organizationId: number,
  rows: readonly (typeof collectForms.$inferSelect)[],
  actorUserId: number,
): Promise<CollectFormRecord[]> {
  if (rows.length === 0) {
    return [];
  }
  const formIds = rows.map((r) => r.id);
  const verIds = rows
    .map((r) => r.latestVersionId)
    .filter((id): id is number => id !== null && id !== undefined);

  const [verRows, assignRows, recCounts] = await Promise.all([
    verIds.length > 0
      ? db
          .select()
          .from(collectFormVersions)
          .where(inArray(collectFormVersions.id, verIds))
      : Promise.resolve([]),
    db
      .select()
      .from(collectFormAssignments)
      .where(
        and(
          eq(collectFormAssignments.organizationId, organizationId),
          inArray(collectFormAssignments.formId, formIds),
        ),
      ),
    db
      .select({ formId: collectRecords.formId, total: count() })
      .from(collectRecords)
      .where(
        and(
          eq(collectRecords.organizationId, organizationId),
          inArray(collectRecords.formId, formIds),
        ),
      )
      .groupBy(collectRecords.formId),
  ]);

  const verMap = new Map(verRows.map((v) => [v.id, mapVersionRow(v)]));
  const recCountMap = new Map(recCounts.map((r) => [r.formId, Number(r.total)]));

  return rows.map((row) => {
    const formAssigns = assignRows.filter((a) => a.formId === row.id);
    const assignedToCurrentUser = formAssigns.some(
      (a) =>
        a.canCollect &&
        (a.assignmentScope === 'all_org_users' || a.userId === actorUserId),
    );
    return {
      id: String(row.id),
      organizationId: String(row.organizationId),
      formCode: row.formCode,
      title: row.title,
      description: row.description,
      sourceType: normalizeSourceType(row.sourceType),
      sourceId: row.sourceId ? String(row.sourceId) : null,
      externalFormId: row.externalFormId,
      externalUrl: row.externalUrl,
      status: normalizeFormStatus(row.status),
      currentVersionNumber: row.currentVersionNumber,
      latestVersionId: row.latestVersionId ? String(row.latestVersionId) : null,
      allowAnonymousGps: row.allowAnonymousGps,
      assignedToCurrentUser,
      assignmentCount: formAssigns.length,
      recordCount: recCountMap.get(row.id) ?? 0,
      latestVersion: row.latestVersionId
        ? (verMap.get(row.latestVersionId) ?? null)
        : null,
      createdByUserId: row.createdByUserId ? String(row.createdByUserId) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function listCollectFormsForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  includeDisabled?: boolean;
}): Promise<CollectFormRecord[]> {
  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';

  const conditions: SQL[] = [eq(collectForms.organizationId, input.organizationId)];
  if (!isAdmin || !input.includeDisabled) {
    conditions.push(eq(collectForms.status, 'ACTIVE'));
  }

  const allForms = await db
    .select()
    .from(collectForms)
    .where(and(...conditions))
    .orderBy(desc(collectForms.updatedAt));

  const hydrated = await hydrateCollectForms(
    input.organizationId,
    allForms,
    input.actorUserId,
  );

  if (isAdmin) {
    return hydrated;
  }

  return hydrated.filter((f) => f.assignedToCurrentUser);
}

export async function getCollectFormDetailBundle(input: {
  organizationId: number;
  formId: number;
  actorUserId: number;
}): Promise<{
  form: CollectFormRecord;
  versions: CollectFormVersionRecord[];
  assignments: CollectFormAssignmentRecord[];
} | null> {
  const [formRow] = await db
    .select()
    .from(collectForms)
    .where(
      and(
        eq(collectForms.organizationId, input.organizationId),
        eq(collectForms.id, input.formId),
      ),
    )
    .limit(1);

  if (!formRow) {
    return null;
  }

  const [hydratedForms, versionRows, assignRows] = await Promise.all([
    hydrateCollectForms(input.organizationId, [formRow], input.actorUserId),
    db
      .select()
      .from(collectFormVersions)
      .where(
        and(
          eq(collectFormVersions.organizationId, input.organizationId),
          eq(collectFormVersions.formId, input.formId),
        ),
      )
      .orderBy(desc(collectFormVersions.versionNumber)),
    db
      .select({
        assignment: collectFormAssignments,
        userEmail: users.email,
        userDisplayName: users.displayName,
      })
      .from(collectFormAssignments)
      .leftJoin(users, eq(collectFormAssignments.userId, users.id))
      .where(
        and(
          eq(collectFormAssignments.organizationId, input.organizationId),
          eq(collectFormAssignments.formId, input.formId),
        ),
      )
      .orderBy(asc(collectFormAssignments.id)),
  ]);

  return {
    form: hydratedForms[0],
    versions: versionRows.map(mapVersionRow),
    assignments: assignRows.map((row) => ({
      id: String(row.assignment.id),
      formId: String(row.assignment.formId),
      organizationId: String(row.assignment.organizationId),
      userId: row.assignment.userId ? String(row.assignment.userId) : null,
      userEmail: row.userEmail ?? null,
      userDisplayName: row.userDisplayName ?? null,
      assignmentScope:
        row.assignment.assignmentScope === 'all_org_users'
          ? 'all_org_users'
          : 'user',
      canCollect: row.assignment.canCollect,
      canViewAllRecords: row.assignment.canViewAllRecords,
      createdAt: row.assignment.createdAt.toISOString(),
    })),
  };
}

export async function updateCollectFormStatus(input: {
  organizationId: number;
  formId: number;
  status: CollectFormStatus;
  actorUserId: number;
}): Promise<CollectFormRecord | null> {
  const [updated] = await db
    .update(collectForms)
    .set({
      status: input.status,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(collectForms.organizationId, input.organizationId),
        eq(collectForms.id, input.formId),
      ),
    )
    .returning();

  if (!updated) {
    return null;
  }
  const hydrated = await hydrateCollectForms(
    input.organizationId,
    [updated],
    input.actorUserId,
  );
  return hydrated[0];
}

export async function replaceCollectFormAssignments(input: {
  organizationId: number;
  formId: number;
  assignAllOrgUsers: boolean;
  userIds: readonly number[];
  actorUserId: number;
}): Promise<CollectFormAssignmentRecord[]> {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .delete(collectFormAssignments)
      .where(
        and(
          eq(collectFormAssignments.organizationId, input.organizationId),
          eq(collectFormAssignments.formId, input.formId),
        ),
      );

    if (input.assignAllOrgUsers) {
      await tx.insert(collectFormAssignments).values({
        organizationId: input.organizationId,
        formId: input.formId,
        userId: null,
        assignmentScope: 'all_org_users',
        canCollect: true,
        canViewAllRecords: false,
        assignedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      });
    } else if (input.userIds.length > 0) {
      const uniqueIds = Array.from(new Set(input.userIds));
      await tx.insert(collectFormAssignments).values(
        uniqueIds.map((uid) => ({
          organizationId: input.organizationId,
          formId: input.formId,
          userId: uid,
          assignmentScope: 'user',
          canCollect: true,
          canViewAllRecords: false,
          assignedByUserId: input.actorUserId,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
  });

  const detail = await getCollectFormDetailBundle({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.actorUserId,
  });
  return detail?.assignments ?? [];
}

export async function isActorAuthorizedToCollectForm(input: {
  organizationId: number;
  formId: number;
  actorUserId: number;
  actorRole: PlatformRole;
}): Promise<boolean> {
  if (input.actorRole === 'super_admin' || input.actorRole === 'org_admin') {
    return true;
  }
  const rows = await db
    .select()
    .from(collectFormAssignments)
    .where(
      and(
        eq(collectFormAssignments.organizationId, input.organizationId),
        eq(collectFormAssignments.formId, input.formId),
        eq(collectFormAssignments.canCollect, true),
      ),
    );
  return rows.some(
    (r) =>
      r.assignmentScope === 'all_org_users' || r.userId === input.actorUserId,
  );
}

export async function checkCollectFormUpdatesForClient(input: {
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
  const forms = await listCollectFormsForActor({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    includeDisabled: false,
  });

  const localMap = new Map(input.localVersions.map((lv) => [lv.formId, lv]));

  return forms
    .filter((f) => f.latestVersion !== null && f.latestVersion !== undefined)
    .map((f) => {
      const local = localMap.get(f.id);
      const latest = f.latestVersion!;
      const updateAvailable =
        !local ||
        local.versionNumber < latest.versionNumber ||
        (local.sourceVersionHash !== undefined &&
          local.sourceVersionHash !== latest.sourceVersionHash);

      return {
        formId: f.id,
        formCode: f.formCode,
        title: f.title,
        sourceType: f.sourceType,
        serverVersionId: latest.id,
        serverVersionNumber: latest.versionNumber,
        serverVersionLabel: latest.versionLabel,
        sourceVersionHash: latest.sourceVersionHash,
        localVersionNumber: local?.versionNumber ?? null,
        updateAvailable,
        activeDraftCountOnOlderVersion:
          updateAvailable && local ? (local.activeDraftCount ?? 0) : 0,
      };
    });
}

export async function getFormVersionForDownload(input: {
  organizationId: number;
  formId: number;
  versionId?: number;
}): Promise<{
  form: typeof collectForms.$inferSelect;
  version: typeof collectFormVersions.$inferSelect;
} | null> {
  const [formRow] = await db
    .select()
    .from(collectForms)
    .where(
      and(
        eq(collectForms.organizationId, input.organizationId),
        eq(collectForms.id, input.formId),
      ),
    )
    .limit(1);
  if (!formRow) {
    return null;
  }

  const targetVerId = input.versionId ?? formRow.latestVersionId;
  if (!targetVerId) {
    return null;
  }

  const [verRow] = await db
    .select()
    .from(collectFormVersions)
    .where(
      and(
        eq(collectFormVersions.organizationId, input.organizationId),
        eq(collectFormVersions.formId, formRow.id),
        eq(collectFormVersions.id, targetVerId),
      ),
    )
    .limit(1);
  if (!verRow) {
    return null;
  }
  return { form: formRow, version: verRow };
}

function generateRecordCode(): string {
  return `COL-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;
}

export async function hydrateCollectRecords(
  organizationId: number,
  rows: readonly (typeof collectRecords.$inferSelect)[],
): Promise<CollectSubmissionRecord[]> {
  if (rows.length === 0) {
    return [];
  }
  const recIds = rows.map((r) => r.id);
  const formIds = Array.from(new Set(rows.map((r) => r.formId)));
  const userIds = Array.from(new Set(rows.map((r) => r.collectorUserId)));
  const subIds = rows
    .map((r) => r.linkedSubmissionId)
    .filter((id): id is number => id !== null && id !== undefined);

  const [formRows, userRows, repeatRows, subRows] = await Promise.all([
    db
      .select({
        id: collectForms.id,
        formCode: collectForms.formCode,
        title: collectForms.title,
      })
      .from(collectForms)
      .where(inArray(collectForms.id, formIds)),
    db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
      })
      .from(users)
      .where(inArray(users.id, userIds)),
    db
      .select()
      .from(collectRepeatEntries)
      .where(
        and(
          eq(collectRepeatEntries.organizationId, organizationId),
          inArray(collectRepeatEntries.recordId, recIds),
        ),
      )
      .orderBy(
        asc(collectRepeatEntries.depth),
        asc(collectRepeatEntries.repeatIndex),
        asc(collectRepeatEntries.id),
      ),
    subIds.length > 0
      ? db
          .select({ id: submissions.id, status: submissions.status })
          .from(submissions)
          .where(inArray(submissions.id, subIds))
      : Promise.resolve([]),
  ]);

  const formMap = new Map(formRows.map((f) => [f.id, f]));
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  const subMap = new Map(subRows.map((s) => [s.id, s.status]));

  return rows.map((row) => {
    const form = formMap.get(row.formId);
    const collector = userMap.get(row.collectorUserId);
    const liveSubStatus = row.linkedSubmissionId
      ? subMap.get(row.linkedSubmissionId)
      : undefined;

    const repeats: CollectRepeatEntryRecord[] = repeatRows
      .filter((re) => re.recordId === row.id)
      .map((re) => ({
        id: String(re.id),
        recordId: String(re.recordId),
        entryKey: re.entryKey,
        parentEntryKey: re.parentEntryKey,
        groupPath: re.groupPath,
        groupLabel: re.groupLabel,
        repeatIndex: re.repeatIndex,
        depth: re.depth,
        answers: re.answers,
        createdAt: re.createdAt.toISOString(),
        updatedAt: re.updatedAt.toISOString(),
      }));

    return {
      id: String(row.id),
      recordCode: row.recordCode,
      organizationId: String(row.organizationId),
      formId: String(row.formId),
      formCode: form?.formCode,
      formTitle: form?.title,
      formVersionId: String(row.formVersionId),
      formVersionNumber: row.formVersionNumber,
      collectorUserId: String(row.collectorUserId),
      collectorEmail: collector?.email ?? null,
      collectorDisplayName: collector?.displayName ?? null,
      clientSubmissionId: row.clientSubmissionId,
      idempotencyKey: row.idempotencyKey,
      title: row.title,
      status:
        row.status === 'CONFLICT' || row.status === 'DELETED'
          ? row.status
          : 'SYNCED',
      syncState: row.status === 'CONFLICT' ? 'CONFLICT' : 'SYNCED',
      gps: {
        latitude: row.gpsLatitude ?? null,
        longitude: row.gpsLongitude ?? null,
        accuracyMeters: row.gpsAccuracyMeters ?? null,
        status:
          row.gpsStatus === 'captured' ||
          row.gpsStatus === 'denied' ||
          row.gpsStatus === 'unavailable' ||
          row.gpsStatus === 'manual'
            ? row.gpsStatus
            : 'none',
        capturedAt: row.gpsCapturedAt ? row.gpsCapturedAt.toISOString() : null,
        timezone: row.clientTimezone ?? null,
      },
      rootAnswers: row.rootAnswers,
      attachmentRefs: row.attachmentRefs,
      repeatEntries: repeats,
      repeatEntryCount: row.repeatEntryCount,
      linkedSubmissionId: row.linkedSubmissionId
        ? String(row.linkedSubmissionId)
        : null,
      approvalStatus: normalizeApprovalState(
        liveSubStatus ?? row.approvalStatusSnapshot,
      ),
      conflictDetails: row.conflictDetails ?? null,
      clientCreatedAt: row.clientCreatedAt.toISOString(),
      clientUpdatedAt: row.clientUpdatedAt.toISOString(),
      syncedAt: row.syncedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export interface SyncRecordPayloadInput {
  organizationId: number;
  collectorUserId: number;
  collectorRole: PlatformRole;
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
}

export interface SyncRecordOutcome {
  readonly outcome:
    | 'SYNCED'
    | 'DEDUPLICATED'
    | 'CONFLICT'
    | 'VALIDATION_FAILED';
  readonly record: CollectSubmissionRecord | null;
  readonly conflictDetails?: CollectConflictDetails | null;
  readonly validationErrors?: readonly {
    path: string;
    message: string;
  }[];
  readonly versionNotice?: string | null;
}

export async function persistSyncedCollectRecord(
  input: SyncRecordPayloadInput,
): Promise<SyncRecordOutcome> {
  const startedAt = Date.now();
  const now = new Date();

  const authorized = await isActorAuthorizedToCollectForm({
    organizationId: input.organizationId,
    formId: input.formId,
    actorUserId: input.collectorUserId,
    actorRole: input.collectorRole,
  });

  if (!authorized) {
    throw new Error('COLLECT_FORM_ACCESS_DENIED');
  }

  const [formRow] = await db
    .select()
    .from(collectForms)
    .where(
      and(
        eq(collectForms.organizationId, input.organizationId),
        eq(collectForms.id, input.formId),
      ),
    )
    .limit(1);

  if (!formRow) {
    throw new Error('COLLECT_FORM_NOT_FOUND');
  }
  if (formRow.status !== 'ACTIVE') {
    throw new Error('COLLECT_FORM_DISABLED');
  }

  const [versionRow] = await db
    .select()
    .from(collectFormVersions)
    .where(
      and(
        eq(collectFormVersions.organizationId, input.organizationId),
        eq(collectFormVersions.formId, formRow.id),
        eq(collectFormVersions.id, input.formVersionId),
      ),
    )
    .limit(1);

  if (!versionRow) {
    throw new Error('COLLECT_FORM_VERSION_NOT_FOUND');
  }

  // 1. Strict idempotency deduplication check
  const [existingByIdemp] = await db
    .select()
    .from(collectRecords)
    .where(
      and(
        eq(collectRecords.organizationId, input.organizationId),
        eq(collectRecords.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);

  if (existingByIdemp) {
    await db.insert(collectSyncLogs).values({
      organizationId: input.organizationId,
      collectorUserId: input.collectorUserId,
      formId: formRow.id,
      formVersionId: versionRow.id,
      recordId: existingByIdemp.id,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      operationId: input.operationId ?? null,
      operationType: input.operationType ?? null,
      payloadRef: input.payloadRef ?? null,
      attemptNumber: input.attemptNumber ?? 1,
      outcome: 'DEDUPLICATED',
      clientOfflineCreatedAt: input.clientCreatedAt
        ? new Date(input.clientCreatedAt)
        : null,
      durationMs: Date.now() - startedAt,
    });
    const hydrated = await hydrateCollectRecords(input.organizationId, [
      existingByIdemp,
    ]);
    return {
      outcome: 'DEDUPLICATED',
      record: hydrated[0],
      versionNotice:
        versionRow.versionNumber < formRow.currentVersionNumber
          ? `Pinned to v${versionRow.versionNumber} (v${formRow.currentVersionNumber} available)`
          : null,
    };
  }

  // 2. Conflict detection: existing clientSubmissionId with a different idempotencyKey
  const [existingByClientSub] = await db
    .select()
    .from(collectRecords)
    .where(
      and(
        eq(collectRecords.organizationId, input.organizationId),
        eq(collectRecords.clientSubmissionId, input.clientSubmissionId),
      ),
    )
    .limit(1);

  if (
    existingByClientSub &&
    input.conflictResolution !== 'KEEP_LOCAL_FORCE_VERSION' &&
    input.conflictResolution !== 'UPGRADE_TO_LATEST_VERSION'
  ) {
    const conflict: CollectConflictDetails = {
      reason:
        'A record with this client submission ID was already synced under a different edit revision.',
      serverFormVersionNumber: formRow.currentVersionNumber,
      clientFormVersionNumber: versionRow.versionNumber,
      serverUpdatedAt: existingByClientSub.updatedAt.toISOString(),
      existingRecordId: String(existingByClientSub.id),
      existingServerAnswers: existingByClientSub.rootAnswers,
    };
    await db.insert(collectSyncLogs).values({
      organizationId: input.organizationId,
      collectorUserId: input.collectorUserId,
      formId: formRow.id,
      formVersionId: versionRow.id,
      recordId: existingByClientSub.id,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      operationId: input.operationId ?? null,
      operationType: input.operationType ?? null,
      payloadRef: input.payloadRef ?? null,
      attemptNumber: input.attemptNumber ?? 1,
      outcome: 'CONFLICT',
      conflictReason: conflict.reason,
      clientOfflineCreatedAt: input.clientCreatedAt
        ? new Date(input.clientCreatedAt)
        : null,
      durationMs: Date.now() - startedAt,
    });
    return {
      outcome: 'CONFLICT',
      record: null,
      conflictDetails: conflict,
    };
  }

  // 3. Version compatibility check when strictVersionCheck is requested and form was updated
  if (
    input.strictVersionCheck &&
    versionRow.versionNumber < formRow.currentVersionNumber &&
    input.conflictResolution !== 'KEEP_LOCAL_FORCE_VERSION'
  ) {
    const conflict: CollectConflictDetails = {
      reason: `Form "${formRow.title}" updated from v${versionRow.versionNumber} to v${formRow.currentVersionNumber} while draft was offline.`,
      serverFormVersionNumber: formRow.currentVersionNumber,
      clientFormVersionNumber: versionRow.versionNumber,
      serverUpdatedAt: formRow.updatedAt.toISOString(),
      existingRecordId: null,
      existingServerAnswers: null,
    };
    await db.insert(collectSyncLogs).values({
      organizationId: input.organizationId,
      collectorUserId: input.collectorUserId,
      formId: formRow.id,
      formVersionId: versionRow.id,
      recordId: null,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      operationId: input.operationId ?? null,
      operationType: input.operationType ?? null,
      payloadRef: input.payloadRef ?? null,
      attemptNumber: input.attemptNumber ?? 1,
      outcome: 'CONFLICT',
      conflictReason: conflict.reason,
      clientOfflineCreatedAt: input.clientCreatedAt
        ? new Date(input.clientCreatedAt)
        : null,
      durationMs: Date.now() - startedAt,
    });
    return {
      outcome: 'CONFLICT',
      record: null,
      conflictDetails: conflict,
    };
  }

  // 4. Authoritative server-side timestamp + calculation recomputation + schema validation
  const serverIsoUtc = now.toISOString();
  const rootWithServerTimestamps: Record<string, unknown> = {
    ...input.rootAnswers,
  };
  const stampServerTimestampNodes = (nodes: readonly { kind: string; name?: string; type?: string; children?: readonly unknown[] }[]) => {
    for (const node of nodes) {
      if (node.kind === 'question' && node.type === 'server_timestamp' && node.name) {
        rootWithServerTimestamps[node.name] = serverIsoUtc;
      } else if (
        (node.kind === 'section' || node.kind === 'repeat_group') &&
        Array.isArray(node.children)
      ) {
        stampServerTimestampNodes(node.children as readonly { kind: string; name?: string; type?: string; children?: readonly unknown[] }[]);
      }
    }
  };
  stampServerTimestampNodes(versionRow.schemaJson.nodes);

  const recomputed = recomputeCollectSchemaAnswers({
    schema: versionRow.schemaJson,
    rootAnswers: rootWithServerTimestamps,
    repeatEntries: input.repeatEntries,
  });

  const validation = validateCollectSubmissionPayload({
    schema: versionRow.schemaJson,
    rootAnswers: recomputed.rootAnswers,
    repeatEntries: recomputed.repeatEntries,
    attachments: input.attachments,
    gps: input.gps,
  });

  if (!validation.valid) {
    await db.insert(collectSyncLogs).values({
      organizationId: input.organizationId,
      collectorUserId: input.collectorUserId,
      formId: formRow.id,
      formVersionId: versionRow.id,
      recordId: null,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      operationId: input.operationId ?? null,
      operationType: input.operationType ?? null,
      payloadRef: input.payloadRef ?? null,
      attemptNumber: input.attemptNumber ?? 1,
      outcome: 'VALIDATION_FAILED',
      errorMessage: validation.errors.map((e) => e.message).join('; '),
      clientOfflineCreatedAt: input.clientCreatedAt
        ? new Date(input.clientCreatedAt)
        : null,
      durationMs: Date.now() - startedAt,
    });
    return {
      outcome: 'VALIDATION_FAILED',
      record: null,
      validationErrors: validation.errors.map((e) => ({
        path: e.path,
        fieldName: e.fieldName,
        label: e.label,
        repeatEntryKey: e.repeatEntryKey,
        message: e.message,
      })),
    };
  }

  // 5. Atomic insert / conflict-override update + repeat entries persistence
  const savedRecord = await db.transaction(async (tx) => {
    let recordRow: typeof collectRecords.$inferSelect;
    const clientCreated = input.clientCreatedAt
      ? new Date(input.clientCreatedAt)
      : now;
    const clientUpdated = input.clientUpdatedAt
      ? new Date(input.clientUpdatedAt)
      : now;

    if (existingByClientSub) {
      if (existingByClientSub.linkedSubmissionId) {
        const [linkedSub] = await tx
          .select({ status: submissions.status })
          .from(submissions)
          .where(eq(submissions.id, existingByClientSub.linkedSubmissionId))
          .limit(1);
        if (
          linkedSub &&
          ['APPROVED', 'FORWARDING', 'FORWARDED'].includes(linkedSub.status)
        ) {
          throw new Error('COLLECT_RECORD_LOCKED_BY_APPROVAL');
        }
      }

      const [updated] = await tx
        .update(collectRecords)
        .set({
          formVersionId: versionRow.id,
          formVersionNumber: versionRow.versionNumber,
          idempotencyKey: input.idempotencyKey,
          title: input.title.trim() || `${formRow.title} Entry`,
          status: 'SYNCED',
          syncState: 'SYNCED',
          gpsLatitude: input.gps.latitude,
          gpsLongitude: input.gps.longitude,
          gpsAccuracyMeters: input.gps.accuracyMeters,
          gpsStatus: input.gps.status,
          gpsCapturedAt:
            input.gps.capturedAt && !Number.isNaN(new Date(input.gps.capturedAt).getTime())
              ? new Date(input.gps.capturedAt)
              : null,
          clientTimezone: input.gps.timezone?.trim() || null,
          serverReceivedAt: now,
          rootAnswers: recomputed.rootAnswers,
          attachmentRefs: [...input.attachments],
          repeatEntryCount: recomputed.repeatEntries.length,
          conflictDetails: null,
          clientUpdatedAt: clientUpdated,
          syncedAt: now,
          updatedAt: now,
        })
        .where(eq(collectRecords.id, existingByClientSub.id))
        .returning();
      recordRow = updated;

      await tx
        .delete(collectRepeatEntries)
        .where(eq(collectRepeatEntries.recordId, recordRow.id));
    } else {
      const [inserted] = await tx
        .insert(collectRecords)
        .values({
          recordCode: generateRecordCode(),
          organizationId: input.organizationId,
          formId: formRow.id,
          formVersionId: versionRow.id,
          formVersionNumber: versionRow.versionNumber,
          collectorUserId: input.collectorUserId,
          clientSubmissionId: input.clientSubmissionId,
          idempotencyKey: input.idempotencyKey,
          title: input.title.trim() || `${formRow.title} Entry`,
          status: 'SYNCED',
          syncState: 'SYNCED',
          gpsLatitude: input.gps.latitude,
          gpsLongitude: input.gps.longitude,
          gpsAccuracyMeters: input.gps.accuracyMeters,
          gpsStatus: input.gps.status,
          gpsCapturedAt:
            input.gps.capturedAt && !Number.isNaN(new Date(input.gps.capturedAt).getTime())
              ? new Date(input.gps.capturedAt)
              : null,
          clientTimezone: input.gps.timezone?.trim() || null,
          serverReceivedAt: now,
          rootAnswers: recomputed.rootAnswers,
          attachmentRefs: [...input.attachments],
          repeatEntryCount: recomputed.repeatEntries.length,
          approvalStatusSnapshot: 'NOT_SUBMITTED',
          clientCreatedAt: clientCreated,
          clientUpdatedAt: clientUpdated,
          syncedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      recordRow = inserted;
    }

    if (recomputed.repeatEntries.length > 0) {
      await tx.insert(collectRepeatEntries).values(
        recomputed.repeatEntries.map((entry) => ({
          recordId: recordRow.id,
          organizationId: input.organizationId,
          entryKey: entry.entryKey,
          parentEntryKey: entry.parentEntryKey ?? null,
          groupPath: entry.groupPath,
          groupLabel: entry.groupLabel,
          repeatIndex: entry.repeatIndex,
          depth: entry.depth,
          answers: entry.answers,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }

    await tx.insert(collectSyncLogs).values({
      organizationId: input.organizationId,
      collectorUserId: input.collectorUserId,
      formId: formRow.id,
      formVersionId: versionRow.id,
      recordId: recordRow.id,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      operationId: input.operationId ?? null,
      operationType: input.operationType ?? null,
      payloadRef: input.payloadRef ?? null,
      attemptNumber: input.attemptNumber ?? 1,
      outcome: 'SYNCED',
      clientOfflineCreatedAt: clientCreated,
      durationMs: Date.now() - startedAt,
    });

    return recordRow;
  });

  const hydrated = await hydrateCollectRecords(input.organizationId, [
    savedRecord,
  ]);

  return {
    outcome: 'SYNCED',
    record: hydrated[0],
    versionNotice:
      versionRow.versionNumber < formRow.currentVersionNumber
        ? `Synced using pinned v${versionRow.versionNumber} (v${formRow.currentVersionNumber} available)`
        : null,
  };
}

export async function listCollectRecordsPaginated(input: {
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
  const conditions: SQL[] = [
    eq(collectRecords.organizationId, input.organizationId),
  ];

  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  if (!isAdmin || input.onlyOwn) {
    conditions.push(eq(collectRecords.collectorUserId, input.actorUserId));
  }
  if (input.formId) {
    conditions.push(eq(collectRecords.formId, input.formId));
  }
  if (input.fromDate) {
    conditions.push(gte(collectRecords.createdAt, input.fromDate));
  }
  if (input.toDate) {
    conditions.push(lte(collectRecords.createdAt, input.toDate));
  }

  const offset = (input.page - 1) * input.limit;
  const [{ total }] = await db
    .select({ total: count() })
    .from(collectRecords)
    .where(and(...conditions));

  const rows = await db
    .select()
    .from(collectRecords)
    .where(and(...conditions))
    .orderBy(desc(collectRecords.createdAt), desc(collectRecords.id))
    .limit(input.limit)
    .offset(offset);

  const items = await hydrateCollectRecords(input.organizationId, rows);
  const totalNum = Number(total);
  const totalPages = Math.max(1, Math.ceil(totalNum / input.limit));
  return {
    items,
    total: totalNum,
    page: input.page,
    limit: input.limit,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

export async function getCollectRecordDetail(input: {
  organizationId: number;
  recordId: number;
  actorUserId: number;
  actorRole: PlatformRole;
}): Promise<CollectSubmissionRecord | null> {
  const [row] = await db
    .select()
    .from(collectRecords)
    .where(
      and(
        eq(collectRecords.organizationId, input.organizationId),
        eq(collectRecords.id, input.recordId),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  if (!isAdmin && row.collectorUserId !== input.actorUserId) {
    return null;
  }

  const hydrated = await hydrateCollectRecords(input.organizationId, [row]);
  return hydrated[0];
}

export async function linkCollectRecordsToSubmission(input: {
  organizationId: number;
  recordIds: readonly number[];
  submissionId: number;
  approvalStatus: SubmissionStatus;
}): Promise<void> {
  await db
    .update(collectRecords)
    .set({
      linkedSubmissionId: input.submissionId,
      approvalStatusSnapshot: input.approvalStatus,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(collectRecords.organizationId, input.organizationId),
        inArray(collectRecords.id, [...input.recordIds]),
      ),
    );
}

export async function listCollectSyncLogsPaginated(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  page: number;
  limit: number;
}): Promise<PaginatedResult<CollectSyncLogRecord>> {
  const conditions: SQL[] = [
    eq(collectSyncLogs.organizationId, input.organizationId),
  ];
  const isAdmin =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';
  if (!isAdmin) {
    conditions.push(eq(collectSyncLogs.collectorUserId, input.actorUserId));
  }

  const offset = (input.page - 1) * input.limit;
  const [{ total }] = await db
    .select({ total: count() })
    .from(collectSyncLogs)
    .where(and(...conditions));

  const rows = await db
    .select({
      log: collectSyncLogs,
      collectorEmail: users.email,
    })
    .from(collectSyncLogs)
    .leftJoin(users, eq(collectSyncLogs.collectorUserId, users.id))
    .where(and(...conditions))
    .orderBy(desc(collectSyncLogs.createdAt), desc(collectSyncLogs.id))
    .limit(input.limit)
    .offset(offset);

  const totalNum = Number(total);
  const totalPages = Math.max(1, Math.ceil(totalNum / input.limit));
  return {
    items: rows.map(({ log, collectorEmail }) => ({
      id: String(log.id),
      organizationId: String(log.organizationId),
      collectorUserId: String(log.collectorUserId),
      collectorEmail: collectorEmail ?? null,
      formId: String(log.formId),
      formVersionId: String(log.formVersionId),
      recordId: log.recordId ? String(log.recordId) : null,
      clientSubmissionId: log.clientSubmissionId,
      idempotencyKey: log.idempotencyKey,
      operationId: log.operationId ?? null,
      operationType: log.operationType ?? null,
      payloadRef: log.payloadRef ?? null,
      attemptNumber: log.attemptNumber,
      outcome: log.outcome as CollectSyncLogRecord['outcome'],
      conflictReason: log.conflictReason,
      errorMessage: log.errorMessage,
      clientOfflineCreatedAt: log.clientOfflineCreatedAt
        ? log.clientOfflineCreatedAt.toISOString()
        : null,
      durationMs: log.durationMs,
      createdAt: log.createdAt.toISOString(),
    })),
    total: totalNum,
    page: input.page,
    limit: input.limit,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
  };
}

let activeInFlightCollectSyncBatches = 0;

export function incrementActiveCollectSyncCount(): void {
  activeInFlightCollectSyncBatches += 1;
}

export function decrementActiveCollectSyncCount(): void {
  activeInFlightCollectSyncBatches = Math.max(
    0,
    activeInFlightCollectSyncBatches - 1,
  );
}

export async function countActiveInFlightCollectSyncOperations(): Promise<number> {
  return activeInFlightCollectSyncBatches;
}

export async function countPendingUnapprovedCollectSubmissions(
  organizationId: number,
): Promise<number> {
  const [{ total }] = await db
    .select({ total: count() })
    .from(collectRecords)
    .where(
      and(
        eq(collectRecords.organizationId, organizationId),
        isNull(collectRecords.linkedSubmissionId),
      ),
    );
  return Number(total);
}

export async function logFailedCollectSyncAttempt(input: {
  organizationId: number;
  collectorUserId: number;
  formId: number;
  formVersionId: number;
  clientSubmissionId: string;
  idempotencyKey: string;
  attemptNumber: number;
  outcome: 'ATTACHMENT_PENDING' | 'FAILED';
  errorMessage: string;
}): Promise<void> {
  await db
    .insert(collectSyncLogs)
    .values({
      organizationId: input.organizationId,
      collectorUserId: input.collectorUserId,
      formId: input.formId,
      formVersionId: input.formVersionId,
      recordId: null,
      clientSubmissionId: input.clientSubmissionId,
      idempotencyKey: input.idempotencyKey,
      attemptNumber: input.attemptNumber,
      outcome: input.outcome,
      errorMessage: input.errorMessage,
    })
    .catch(() => undefined);
}

// Keep SQL export helper available for custom queries
export { sql };
