import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from './index.ts';
import { recordOrganizationAuditEvent } from './organizationRepository.ts';
import {
  centralServerAcknowledgements,
  forwardingAttempts,
  organizationMemberships,
  organizations,
  submissionDecisions,
  submissionForwardingQueue,
  submissions,
  submissionVersions,
  userCredentials,
  users,
  workflowNotifications,
} from './schema.ts';
import { verifyPassword } from '../server/auth/password.ts';
import { getServerEnv } from '../server/config/env.ts';
import type { CentralForwardingEnvelope } from '../server/services/centralServerClient.ts';
import {
  computeSubmissionSnapshotHash,
  getSubmissionSourceAdapter,
} from '../server/services/submissionModuleAdapter.ts';
import type { PaginatedResult } from '../shared/types/common.ts';
import type {
  CentralAcknowledgementRecord,
  ForwardingAttemptRecord,
  ForwardingJobRecord,
  ForwardingQueueStatus,
  NotificationEventType,
  PlatformRole,
  SubmissionDecisionRecord,
  SubmissionDetailBundle,
  SubmissionFileRef,
  SubmissionGpsMetadata,
  SubmissionQueueSummary,
  SubmissionRecord,
  SubmissionStatus,
  SubmissionType,
  SubmissionUserSummaryItem,
  SubmissionVersionRecord,
  WorkflowNotificationRecord,
} from '../shared/types/tenant.ts';

export class SubmissionDomainError extends Error {
  public readonly reason:
    | 'ORG_NOT_FOUND'
    | 'SUBMISSION_NOT_FOUND'
    | 'PARENT_NOT_FOUND'
    | 'FORWARDING_JOB_NOT_FOUND'
    | 'NOTIFICATION_NOT_FOUND'
    | 'SELF_APPROVAL_FORBIDDEN'
    | 'NOT_SUBMISSION_OWNER'
    | 'IMMUTABLE_SUBMISSION'
    | 'INVALID_STATE_TRANSITION'
    | 'DUPLICATE_APPROVAL'
    | 'INVALID_SERVER_CREDENTIALS'
    | 'VALIDATION_FAILED';

  constructor(reason: SubmissionDomainError['reason'], message: string) {
    super(message);
    this.name = 'SubmissionDomainError';
    this.reason = reason;
  }
}

function normalizeSubmissionType(value: string): SubmissionType {
  if (
    value === 'validation_report' ||
    value === 'collect_submission' ||
    value === 'analysis_report'
  ) {
    return value;
  }
  return 'validation_report';
}

function normalizeSubmissionStatus(value: string): SubmissionStatus {
  if (
    value === 'DRAFT' ||
    value === 'SUBMITTED' ||
    value === 'UNDER_REVIEW' ||
    value === 'APPROVED' ||
    value === 'REJECTED' ||
    value === 'FORWARDING' ||
    value === 'FORWARDED' ||
    value === 'FORWARD_FAILED' ||
    value === 'WITHDRAWN'
  ) {
    return value;
  }
  return 'DRAFT';
}

function normalizeForwardingStatus(
  value: string | null | undefined,
): ForwardingQueueStatus | null {
  if (
    value === 'QUEUED' ||
    value === 'IN_PROGRESS' ||
    value === 'SUCCEEDED' ||
    value === 'RETRY_SCHEDULED' ||
    value === 'FAILED'
  ) {
    return value;
  }
  return null;
}

function buildStableForwardingKey(
  organizationId: number,
  submissionId: number,
  versionNumber: number,
): string {
  return `m2sub-${organizationId}-${submissionId}-v${versionNumber}`;
}

async function insertNotificationSafely(
  txOrDb: typeof db,
  input: {
    organizationId: number;
    recipientUserId: number;
    submissionId?: number | null;
    category?: string;
    referenceType?: string | null;
    referenceId?: string | null;
    targetView?: string | null;
    eventType: NotificationEventType;
    title: string;
    message: string;
    dedupeKey?: string;
  },
): Promise<void> {
  await txOrDb
    .insert(workflowNotifications)
    .values({
      organizationId: input.organizationId,
      recipientUserId: input.recipientUserId,
      submissionId: input.submissionId ?? null,
      category: input.category ?? 'submission',
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      targetView: input.targetView ?? null,
      eventType: input.eventType,
      title: input.title,
      message: input.message,
      dedupeKey: input.dedupeKey ?? null,
      isRead: false,
    })
    .onConflictDoNothing();
}

async function notifyOrganizationAdmins(
  txOrDb: typeof db,
  input: {
    organizationId: number;
    submissionId?: number | null;
    category?: string;
    referenceType?: string | null;
    referenceId?: string | null;
    targetView?: string | null;
    excludeUserId?: number;
    eventType: NotificationEventType;
    title: string;
    message: string;
    dedupePrefix: string;
  },
): Promise<void> {
  const admins = await txOrDb
    .select({ userId: organizationMemberships.userId })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.role, 'org_admin'),
        eq(organizationMemberships.status, 'active'),
      ),
    );

  for (const admin of admins) {
    if (input.excludeUserId && admin.userId === input.excludeUserId) {
      continue;
    }
    await insertNotificationSafely(txOrDb, {
      organizationId: input.organizationId,
      recipientUserId: admin.userId,
      submissionId: input.submissionId ?? null,
      category: input.category ?? 'submission',
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      targetView: input.targetView ?? null,
      eventType: input.eventType,
      title: input.title,
      message: input.message,
      dedupeKey: `${input.dedupePrefix}:u${admin.userId}`,
    });
  }
}

export async function notifyOrganizationAdminsEvent(input: {
  organizationId: number;
  submissionId?: number | null;
  category?: string;
  referenceType?: string | null;
  referenceId?: string | null;
  targetView?: string | null;
  excludeUserId?: number;
  eventType: NotificationEventType;
  title: string;
  message: string;
  dedupePrefix: string;
}): Promise<void> {
  await notifyOrganizationAdmins(db, {
    ...input,
    category: input.category ?? 'operations',
  });
}

async function hydrateSubmissionRecords(
  rows: readonly (typeof submissions.$inferSelect)[],
): Promise<SubmissionRecord[]> {
  if (rows.length === 0) {
    return [];
  }

  const subIds = rows.map((r) => r.id);
  const orgIds = Array.from(new Set(rows.map((r) => r.organizationId)));
  const userIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [r.submittedByUserId, r.reviewedByUserId])
        .filter((id): id is number => id !== null && id !== undefined),
    ),
  );

  const [orgRows, userRows, queueRows, ackRows] = await Promise.all([
    db
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(inArray(organizations.id, orgIds)),
    userIds.length > 0
      ? db
          .select({
            id: users.id,
            email: users.email,
            displayName: users.displayName,
          })
          .from(users)
          .where(inArray(users.id, userIds))
      : Promise.resolve([]),
    db
      .select()
      .from(submissionForwardingQueue)
      .where(inArray(submissionForwardingQueue.submissionId, subIds)),
    db
      .select()
      .from(centralServerAcknowledgements)
      .where(inArray(centralServerAcknowledgements.submissionId, subIds)),
  ]);

  const orgMap = new Map(orgRows.map((o) => [o.id, o.name]));
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  const queueMap = new Map(queueRows.map((q) => [q.submissionId, q]));
  const ackMap = new Map(ackRows.map((a) => [a.submissionId, a]));

  return rows.map((row) => {
    const submitter = userMap.get(row.submittedByUserId);
    const reviewer = row.reviewedByUserId
      ? userMap.get(row.reviewedByUserId)
      : undefined;
    const queue = queueMap.get(row.id);
    const ack = ackMap.get(row.id);

    return {
      id: String(row.id),
      organizationId: String(row.organizationId),
      organizationName: orgMap.get(row.organizationId),
      submissionType: normalizeSubmissionType(row.submissionType),
      sourceModuleId:
        row.sourceModuleId === 'm2-collect' || row.sourceModuleId === 'm2-analysis'
          ? row.sourceModuleId
          : 'm2-validation',
      sourceRecordRef: row.sourceRecordRef,
      title: row.title,
      summary: row.summary,
      status: normalizeSubmissionStatus(row.status),
      currentVersion: row.currentVersion,
      submittedByUserId: String(row.submittedByUserId),
      submittedByEmail: submitter?.email ?? null,
      submittedByName: submitter?.displayName ?? null,
      reviewedByUserId: row.reviewedByUserId ? String(row.reviewedByUserId) : null,
      reviewedByEmail: reviewer?.email ?? null,
      reviewedByName: reviewer?.displayName ?? null,
      parentSubmissionId: row.parentSubmissionId
        ? String(row.parentSubmissionId)
        : null,
      lockedAfterApproval: row.lockedAfterApproval,
      rejectionReason: row.rejectionReason,
      forwardingStatus: normalizeForwardingStatus(queue?.status),
      forwardingError: queue?.lastError ?? null,
      centralReceiptId: ack?.centralReceiptId ?? null,
      submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
      resubmittedAt: row.resubmittedAt ? row.resubmittedAt.toISOString() : null,
      clientCapturedAt: row.clientCapturedAt
        ? row.clientCapturedAt.toISOString()
        : null,
      clientTimezone: row.clientTimezone ?? null,
      gpsMetadata: row.gpsMetadata ?? null,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      deletedByUserId: row.deletedByUserId ? String(row.deletedByUserId) : null,
      deletionReason: row.deletionReason ?? null,
      reviewStartedAt: row.reviewStartedAt
        ? row.reviewStartedAt.toISOString()
        : null,
      decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
      forwardedAt: row.forwardedAt ? row.forwardedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function createOrSaveSubmission(input: {
  organizationId: number;
  submissionType: SubmissionType;
  title: string;
  summary?: string | null;
  sourceRecordRef?: string | null;
  payload: Record<string, unknown>;
  fileReferences?: readonly SubmissionFileRef[];
  action: 'draft' | 'submit';
  parentSubmissionId?: number | null;
  idempotencyKey?: string;
  clientCapturedAt?: Date | null;
  clientTimezone?: string | null;
  gpsMetadata?: SubmissionGpsMetadata | null;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const adapter = getSubmissionSourceAdapter(input.submissionType);
  const fileRefs = [...(input.fileReferences ?? [])];
  const cleanTitle = input.title.trim();
  const cleanSummary = input.summary?.trim() || null;

  if (input.idempotencyKey) {
    const [existingIdemp] = await db
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.organizationId, input.organizationId),
          eq(submissions.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (existingIdemp) {
      const hydrated = await hydrateSubmissionRecords([existingIdemp]);
      return hydrated[0];
    }
  }

  let validationSummary: Record<string, unknown> = {
    checkedOnSave: true,
    status: 'draft_unsubmitted',
  };
  if (input.action === 'submit') {
    const validation = adapter.validateSubmission({
      title: cleanTitle,
      summary: cleanSummary,
      payload: input.payload,
      fileReferences: fileRefs,
    });
    if (!validation.valid) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        validation.errors.join(' '),
      );
    }
    validationSummary = validation.summary;
  } else if (cleanTitle.length < 3) {
    throw new SubmissionDomainError(
      'VALIDATION_FAILED',
      'Submission title must be at least 3 characters.',
    );
  }

  const now = new Date();
  const snapshotSha256 = computeSubmissionSnapshotHash({
    title: cleanTitle,
    summary: cleanSummary,
    payloadSnapshot: input.payload,
    fileReferences: fileRefs,
  });

  const inserted = await db.transaction(async (tx) => {
    if (input.parentSubmissionId) {
      const [parentRow] = await tx
        .select()
        .from(submissions)
        .where(
          and(
            eq(submissions.id, input.parentSubmissionId),
            eq(submissions.organizationId, input.organizationId),
          ),
        )
        .limit(1);
      if (!parentRow) {
        throw new SubmissionDomainError(
          'PARENT_NOT_FOUND',
          'Referenced parent submission was not found in this organization.',
        );
      }
    }

    const initialStatus: SubmissionStatus =
      input.action === 'submit' ? 'SUBMITTED' : 'DRAFT';

    const [createdSub] = await tx
      .insert(submissions)
      .values({
        organizationId: input.organizationId,
        submissionType: input.submissionType,
        sourceModuleId: adapter.sourceModuleId,
        sourceRecordRef: input.sourceRecordRef?.trim() || null,
        title: cleanTitle,
        summary: cleanSummary,
        status: initialStatus,
        currentVersion: 1,
        submittedByUserId: input.actorUserId,
        parentSubmissionId: input.parentSubmissionId ?? null,
        lockedAfterApproval: false,
        idempotencyKey: input.idempotencyKey ?? null,
        submittedAt: input.action === 'submit' ? now : null,
        clientCapturedAt: input.clientCapturedAt ?? null,
        clientTimezone: input.clientTimezone?.trim() || null,
        gpsMetadata: input.gpsMetadata ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(submissionVersions).values({
      submissionId: createdSub.id,
      organizationId: input.organizationId,
      versionNumber: 1,
      title: cleanTitle,
      summary: cleanSummary,
      payloadSnapshot: input.payload,
      snapshotSha256,
      fileReferences: fileRefs,
      validationSummary,
      createdByUserId: input.actorUserId,
      isImmutable: input.action === 'submit',
      createdAt: now,
    });

    if (input.action === 'submit') {
      await insertNotificationSafely(tx as unknown as typeof db, {
        organizationId: input.organizationId,
        recipientUserId: input.actorUserId,
        submissionId: createdSub.id,
        eventType: 'submission.received',
        title: 'Submission received',
        message: `"${cleanTitle}" was submitted for organization review.`,
        dedupeKey: `received:${createdSub.id}:v1`,
      });
      await notifyOrganizationAdmins(tx as unknown as typeof db, {
        organizationId: input.organizationId,
        submissionId: createdSub.id,
        excludeUserId: input.actorUserId,
        eventType: 'submission.awaiting_review',
        title: 'New submission awaiting review',
        message: `"${cleanTitle}" is awaiting administrator review.`,
        dedupePrefix: `awaiting:${createdSub.id}:v1`,
      });
    }

    return createdSub;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action:
      input.action === 'submit'
        ? 'submission.submitted'
        : 'submission.draft_created',
    result: 'success',
    targetType: 'submission',
    targetId: String(inserted.id),
    details: {
      submissionType: input.submissionType,
      versionNumber: 1,
      snapshotSha256,
      parentSubmissionId: input.parentSubmissionId ?? null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([inserted]);
  return hydrated[0];
}

export async function updateDraftSubmission(input: {
  organizationId: number;
  submissionId: number;
  title?: string;
  summary?: string | null;
  sourceRecordRef?: string | null;
  payload?: Record<string, unknown>;
  fileReferences?: readonly SubmissionFileRef[];
  actorUserId: number;
  actorRole: PlatformRole;
}): Promise<SubmissionRecord> {
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.submittedByUserId !== input.actorUserId &&
      input.actorRole !== 'super_admin'
    ) {
      throw new SubmissionDomainError(
        'NOT_SUBMISSION_OWNER',
        'Only the submission owner can edit a draft.',
      );
    }

    if (existing.lockedAfterApproval || existing.status !== 'DRAFT') {
      throw new SubmissionDomainError(
        'IMMUTABLE_SUBMISSION',
        `Cannot modify submission in status ${existing.status}. Only DRAFT submissions can be edited in place.`,
      );
    }

    const [latestVersion] = await tx
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    const nextTitle = input.title?.trim() ?? existing.title;
    if (nextTitle.length < 3) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        'Submission title must be at least 3 characters.',
      );
    }
    const nextSummary =
      input.summary !== undefined
        ? input.summary?.trim() || null
        : existing.summary;
    const nextPayload = input.payload ?? latestVersion?.payloadSnapshot ?? {};
    const nextFiles = input.fileReferences
      ? [...input.fileReferences]
      : [...(latestVersion?.fileReferences ?? [])];

    const snapshotSha256 = computeSubmissionSnapshotHash({
      title: nextTitle,
      summary: nextSummary,
      payloadSnapshot: nextPayload,
      fileReferences: nextFiles,
    });

    const [savedSub] = await tx
      .update(submissions)
      .set({
        title: nextTitle,
        summary: nextSummary,
        sourceRecordRef:
          input.sourceRecordRef !== undefined
            ? input.sourceRecordRef?.trim() || null
            : existing.sourceRecordRef,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          eq(submissions.status, 'DRAFT'),
        ),
      )
      .returning();

    if (!savedSub) {
      throw new SubmissionDomainError(
        'IMMUTABLE_SUBMISSION',
        'Draft state changed concurrently and cannot be modified.',
      );
    }

    if (latestVersion) {
      await tx
        .update(submissionVersions)
        .set({
          title: nextTitle,
          summary: nextSummary,
          payloadSnapshot: nextPayload,
          fileReferences: nextFiles,
          snapshotSha256,
        })
        .where(eq(submissionVersions.id, latestVersion.id));
    }

    return savedSub;
  });

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

export async function submitDraftSubmission(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();

  const submittedRow = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.submittedByUserId !== input.actorUserId &&
      input.actorRole !== 'super_admin'
    ) {
      throw new SubmissionDomainError(
        'NOT_SUBMISSION_OWNER',
        'Only the submission owner can submit this draft.',
      );
    }

    if (existing.status !== 'DRAFT') {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Cannot submit from status ${existing.status}.`,
      );
    }

    const [versionRow] = await tx
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    if (!versionRow) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        'Submission snapshot version is missing.',
      );
    }

    const adapter = getSubmissionSourceAdapter(
      normalizeSubmissionType(existing.submissionType),
    );
    const validation = adapter.validateSubmission({
      title: versionRow.title,
      summary: versionRow.summary,
      payload: versionRow.payloadSnapshot,
      fileReferences: versionRow.fileReferences,
    });
    if (!validation.valid) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        validation.errors.join(' '),
      );
    }

    const snapshotSha256 = computeSubmissionSnapshotHash({
      title: versionRow.title,
      summary: versionRow.summary,
      payloadSnapshot: versionRow.payloadSnapshot,
      fileReferences: versionRow.fileReferences,
    });

    const [updatedSub] = await tx
      .update(submissions)
      .set({
        status: 'SUBMITTED',
        submittedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          eq(submissions.status, 'DRAFT'),
        ),
      )
      .returning();

    if (!updatedSub) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'Submission state changed concurrently.',
      );
    }

    await tx
      .update(submissionVersions)
      .set({
        isImmutable: true,
        snapshotSha256,
        validationSummary: validation.summary,
      })
      .where(eq(submissionVersions.id, versionRow.id));

    await insertNotificationSafely(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      recipientUserId: existing.submittedByUserId,
      submissionId: existing.id,
      eventType: 'submission.received',
      title: 'Submission received',
      message: `"${existing.title}" was submitted for organization review.`,
      dedupeKey: `received:${existing.id}:v${existing.currentVersion}`,
    });

    await notifyOrganizationAdmins(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      submissionId: existing.id,
      excludeUserId: existing.submittedByUserId,
      eventType: 'submission.awaiting_review',
      title: 'New submission awaiting review',
      message: `"${existing.title}" is awaiting administrator review.`,
      dedupePrefix: `awaiting:${existing.id}:v${existing.currentVersion}`,
    });

    return updatedSub;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.submitted',
    result: 'success',
    targetType: 'submission',
    targetId: String(submittedRow.id),
    details: { versionNumber: submittedRow.currentVersion },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([submittedRow]);
  return hydrated[0];
}

export async function resubmitRejectedSubmission(input: {
  organizationId: number;
  submissionId: number;
  title?: string;
  summary?: string | null;
  payload: Record<string, unknown>;
  fileReferences?: readonly SubmissionFileRef[];
  changeNotes?: string | null;
  clientCapturedAt?: Date | null;
  clientTimezone?: string | null;
  gpsMetadata?: SubmissionGpsMetadata | null;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.submittedByUserId !== input.actorUserId &&
      input.actorRole !== 'super_admin'
    ) {
      throw new SubmissionDomainError(
        'NOT_SUBMISSION_OWNER',
        'Only the original submitter can resubmit rejected work.',
      );
    }

    if (existing.lockedAfterApproval) {
      throw new SubmissionDomainError(
        'IMMUTABLE_SUBMISSION',
        'Approved submissions are immutable. Create a new revision submission referencing the original instead.',
      );
    }

    if (existing.status !== 'REJECTED' && existing.status !== 'WITHDRAWN') {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Only REJECTED or WITHDRAWN submissions can be resubmitted (current status: ${existing.status}).`,
      );
    }

    const adapter = getSubmissionSourceAdapter(
      normalizeSubmissionType(existing.submissionType),
    );
    if (!adapter.allowsPostRejectionEdit) {
      throw new SubmissionDomainError(
        'IMMUTABLE_SUBMISSION',
        'The source module does not allow editing rejected items in place.',
      );
    }

    const [prevVersion] = await tx
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    const nextTitle = input.title?.trim() ?? existing.title;
    const nextSummary =
      input.summary !== undefined
        ? input.summary?.trim() || null
        : existing.summary;
    const nextFiles = input.fileReferences
      ? [...input.fileReferences]
      : [...(prevVersion?.fileReferences ?? [])];

    const validation = adapter.validateSubmission({
      title: nextTitle,
      summary: nextSummary,
      payload: input.payload,
      fileReferences: nextFiles,
    });
    if (!validation.valid) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        validation.errors.join(' '),
      );
    }

    const nextVersionNumber = existing.currentVersion + 1;
    const snapshotSha256 = computeSubmissionSnapshotHash({
      title: nextTitle,
      summary: nextSummary,
      payloadSnapshot: input.payload,
      fileReferences: nextFiles,
    });

    const [savedSub] = await tx
      .update(submissions)
      .set({
        title: nextTitle,
        summary: nextSummary,
        status: 'SUBMITTED',
        currentVersion: nextVersionNumber,
        rejectionReason: null,
        submittedAt: now,
        resubmittedAt: now,
        clientCapturedAt:
          input.clientCapturedAt !== undefined
            ? input.clientCapturedAt
            : existing.clientCapturedAt,
        clientTimezone:
          input.clientTimezone !== undefined
            ? input.clientTimezone?.trim() || null
            : existing.clientTimezone,
        gpsMetadata:
          input.gpsMetadata !== undefined
            ? input.gpsMetadata
            : existing.gpsMetadata,
        reviewStartedAt: null,
        decidedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          inArray(submissions.status, ['REJECTED', 'WITHDRAWN']),
        ),
      )
      .returning();

    if (!savedSub) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'Submission state changed concurrently during resubmission.',
      );
    }

    await tx.insert(submissionVersions).values({
      submissionId: existing.id,
      organizationId: input.organizationId,
      versionNumber: nextVersionNumber,
      title: nextTitle,
      summary: nextSummary,
      payloadSnapshot: input.payload,
      snapshotSha256,
      fileReferences: nextFiles,
      validationSummary: {
        ...validation.summary,
        resubmittedAt: now.toISOString(),
        previousVersion: existing.currentVersion,
        changeNotes: input.changeNotes?.trim() || null,
      },
      createdByUserId: input.actorUserId,
      isImmutable: true,
      createdAt: now,
    });

    await insertNotificationSafely(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      recipientUserId: existing.submittedByUserId,
      submissionId: existing.id,
      eventType: 'submission.received',
      title: 'Resubmission received',
      message: `Version ${nextVersionNumber} of "${nextTitle}" was submitted for review.`,
      dedupeKey: `received:${existing.id}:v${nextVersionNumber}`,
    });

    await notifyOrganizationAdmins(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      submissionId: existing.id,
      excludeUserId: existing.submittedByUserId,
      eventType: 'submission.awaiting_review',
      title: 'Resubmitted item awaiting review',
      message: `"${nextTitle}" (v${nextVersionNumber}) is awaiting administrator review.`,
      dedupePrefix: `awaiting:${existing.id}:v${nextVersionNumber}`,
    });

    return savedSub;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.resubmitted',
    result: 'success',
    targetType: 'submission',
    targetId: String(updated.id),
    details: { versionNumber: updated.currentVersion },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

export async function withdrawSubmission(input: {
  organizationId: number;
  submissionId: number;
  reason?: string;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();
  const cleanReason = input.reason?.trim() || 'Withdrawn by submitter';

  const withdrawn = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.submittedByUserId !== input.actorUserId &&
      input.actorRole !== 'super_admin'
    ) {
      throw new SubmissionDomainError(
        'NOT_SUBMISSION_OWNER',
        'Only the submitter can withdraw this submission.',
      );
    }

    if (
      existing.lockedAfterApproval ||
      (existing.status !== 'DRAFT' &&
        existing.status !== 'SUBMITTED' &&
        existing.status !== 'REJECTED')
    ) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Cannot withdraw submission in status ${existing.status}.`,
      );
    }

    const [versionRow] = await tx
      .select({ id: submissionVersions.id })
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    const [saved] = await tx
      .update(submissions)
      .set({
        status: 'WITHDRAWN',
        decidedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          inArray(submissions.status, ['DRAFT', 'SUBMITTED', 'REJECTED']),
        ),
      )
      .returning();

    if (!saved) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'Submission state changed concurrently.',
      );
    }

    if (versionRow) {
      await tx.insert(submissionDecisions).values({
        submissionId: existing.id,
        submissionVersionId: versionRow.id,
        organizationId: input.organizationId,
        reviewerUserId: input.actorUserId,
        decision: 'WITHDRAWN',
        reason: cleanReason,
        createdAt: now,
      });
    }

    return saved;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.withdrawn',
    result: 'success',
    targetType: 'submission',
    targetId: String(withdrawn.id),
    details: { reason: cleanReason },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([withdrawn]);
  return hydrated[0];
}

export async function startSubmissionReview(input: {
  organizationId: number;
  submissionId: number;
  reviewerUserId: number;
  reviewerRole: PlatformRole;
  notes?: string;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (existing.status === 'UNDER_REVIEW') {
      return existing;
    }

    if (existing.status !== 'SUBMITTED') {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Cannot start review from status ${existing.status}.`,
      );
    }

    const [versionRow] = await tx
      .select({ id: submissionVersions.id })
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    const [saved] = await tx
      .update(submissions)
      .set({
        status: 'UNDER_REVIEW',
        reviewedByUserId: input.reviewerUserId,
        reviewStartedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          eq(submissions.status, 'SUBMITTED'),
        ),
      )
      .returning();

    if (!saved) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'Submission state changed concurrently.',
      );
    }

    if (versionRow) {
      await tx.insert(submissionDecisions).values({
        submissionId: existing.id,
        submissionVersionId: versionRow.id,
        organizationId: input.organizationId,
        reviewerUserId: input.reviewerUserId,
        decision: 'UNDER_REVIEW',
        notes: input.notes?.trim() || null,
        createdAt: now,
      });
    }

    return saved;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'submission.review_started',
    result: 'success',
    targetType: 'submission',
    targetId: String(updated.id),
    details: { versionNumber: updated.currentVersion },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

export async function approveSubmissionTransaction(input: {
  organizationId: number;
  submissionId: number;
  reviewerUserId: number;
  reviewerRole: PlatformRole;
  notes?: string;
  dispatchNow?: boolean;
  requestId?: string;
}): Promise<{ submission: SubmissionRecord; forwardingJobId: number | null }> {
  const now = new Date();
  const env = getServerEnv();
  const dispatchNow = Boolean(input.dispatchNow);

  const txResult = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.status === 'APPROVED' ||
      existing.status === 'FORWARDING' ||
      existing.status === 'FORWARDED' ||
      existing.status === 'FORWARD_FAILED'
    ) {
      throw new SubmissionDomainError(
        'DUPLICATE_APPROVAL',
        `Submission has already been approved (status: ${existing.status}).`,
      );
    }

    if (
      existing.status !== 'SUBMITTED' &&
      existing.status !== 'UNDER_REVIEW'
    ) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Submission cannot be approved from status ${existing.status}.`,
      );
    }

    if (
      existing.submittedByUserId === input.reviewerUserId &&
      !existing.allowSelfApprovalOverride
    ) {
      throw new SubmissionDomainError(
        'SELF_APPROVAL_FORBIDDEN',
        'Administrators cannot approve their own submission under default policy.',
      );
    }

    const [versionRow] = await tx
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    if (!versionRow) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        'Submission snapshot version is missing.',
      );
    }

    const [saved] = await tx
      .update(submissions)
      .set({
        status: dispatchNow ? 'FORWARDING' : 'APPROVED',
        reviewedByUserId: input.reviewerUserId,
        reviewStartedAt: existing.reviewStartedAt ?? now,
        decidedAt: now,
        lockedAfterApproval: true,
        rejectionReason: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          eq(submissions.organizationId, input.organizationId),
          inArray(submissions.status, ['SUBMITTED', 'UNDER_REVIEW']),
        ),
      )
      .returning();

    if (!saved) {
      throw new SubmissionDomainError(
        'DUPLICATE_APPROVAL',
        'Submission approval already recorded concurrently.',
      );
    }

    await tx
      .update(submissionVersions)
      .set({ isImmutable: true })
      .where(eq(submissionVersions.id, versionRow.id));

    await tx.insert(submissionDecisions).values({
      submissionId: existing.id,
      submissionVersionId: versionRow.id,
      organizationId: input.organizationId,
      reviewerUserId: input.reviewerUserId,
      decision: 'APPROVED',
      notes: input.notes?.trim() || null,
      createdAt: now,
    });

    const idempotencyKey = buildStableForwardingKey(
      input.organizationId,
      existing.id,
      existing.currentVersion,
    );

    let queueId: number | null = null;
    if (dispatchNow) {
      const insertedQueue = await tx
        .insert(submissionForwardingQueue)
        .values({
          submissionId: existing.id,
          submissionVersionId: versionRow.id,
          organizationId: input.organizationId,
          idempotencyKey,
          status: 'QUEUED',
          attemptCount: 0,
          maxAttempts: env.centralForwardingMaxAttempts,
          nextAttemptAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: submissionForwardingQueue.id });

      queueId = insertedQueue[0]?.id ?? null;
      if (!queueId) {
        const [existingQueue] = await tx
          .select({ id: submissionForwardingQueue.id })
          .from(submissionForwardingQueue)
          .where(eq(submissionForwardingQueue.submissionId, existing.id))
          .limit(1);
        queueId = existingQueue.id;
      }
    }

    await insertNotificationSafely(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      recipientUserId: existing.submittedByUserId,
      submissionId: existing.id,
      eventType: 'submission.approved',
      title: 'Submission accepted by Team Admin',
      message: dispatchNow
        ? `"${existing.title}" was approved and queued for central forwarding.`
        : `"${existing.title}" was accepted by your Team Admin and is held ready for Team Admin review/upload.`,
      dedupeKey: `approved:${existing.id}:v${existing.currentVersion}`,
    });

    return { saved, queueId, idempotencyKey };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'submission.approved',
    result: 'success',
    targetType: 'submission',
    targetId: String(txResult.saved.id),
    details: {
      versionNumber: txResult.saved.currentVersion,
      idempotencyKey: txResult.idempotencyKey,
      notes: input.notes?.trim() || null,
      heldAtTeamAdmin: !dispatchNow,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (dispatchNow && txResult.queueId !== null) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.reviewerUserId,
      actorRole: input.reviewerRole,
      action: 'submission.forwarding_queued',
      result: 'success',
      targetType: 'forwarding_job',
      targetId: String(txResult.queueId),
      details: {
        submissionId: txResult.saved.id,
        idempotencyKey: txResult.idempotencyKey,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  const hydrated = await hydrateSubmissionRecords([txResult.saved]);
  return {
    submission: hydrated[0],
    forwardingJobId: txResult.queueId,
  };
}

/**
 * Allows a Team Admin to edit a submitted, under-review, approved (not yet uploaded),
 * or failed-upload report by creating a new immutable snapshot version.
 */
export async function adminEditSubmissionTransaction(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  title?: string;
  summary?: string | null;
  payload?: Record<string, unknown>;
  editNotes?: string;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.status === 'FORWARDED' ||
      existing.status === 'FORWARDING'
    ) {
      throw new SubmissionDomainError(
        'IMMUTABLE_SUBMISSION',
        `Submission cannot be edited while status is ${existing.status}.`,
      );
    }

    if (
      existing.status !== 'SUBMITTED' &&
      existing.status !== 'UNDER_REVIEW' &&
      existing.status !== 'APPROVED' &&
      existing.status !== 'FORWARD_FAILED'
    ) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Team Admin cannot edit submission from status ${existing.status}.`,
      );
    }

    const [latestVer] = await tx
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    if (!latestVer) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        'Latest submission snapshot version is missing.',
      );
    }

    const nextVersion = existing.currentVersion + 1;
    const nextTitle = input.title?.trim() || existing.title;
    const nextSummary =
      input.summary !== undefined ? input.summary : existing.summary;
    const nextPayload = input.payload ?? latestVer.payloadSnapshot;
    const snapshotSha256 = computeSubmissionSnapshotHash({
      title: nextTitle,
      summary: nextSummary,
      payloadSnapshot: nextPayload,
      fileReferences: latestVer.fileReferences,
    });

    await tx.insert(submissionVersions).values({
      submissionId: existing.id,
      organizationId: input.organizationId,
      versionNumber: nextVersion,
      title: nextTitle,
      summary: nextSummary,
      payloadSnapshot: nextPayload,
      snapshotSha256,
      fileReferences: latestVer.fileReferences,
      validationSummary: latestVer.validationSummary,
      createdByUserId: input.actorUserId,
      isImmutable: existing.status === 'APPROVED' || existing.status === 'FORWARD_FAILED',
      createdAt: now,
    });

    const nextStatus =
      existing.status === 'FORWARD_FAILED' ? 'APPROVED' : existing.status;

    const [saved] = await tx
      .update(submissions)
      .set({
        title: nextTitle,
        summary: nextSummary,
        status: nextStatus,
        currentVersion: nextVersion,
        updatedAt: now,
      })
      .where(eq(submissions.id, existing.id))
      .returning();

    return saved;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.admin_edited',
    result: 'success',
    targetType: 'submission',
    targetId: String(updated.id),
    details: {
      newVersion: updated.currentVersion,
      title: updated.title,
      editNotes: input.editNotes?.trim() || null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

/**
 * Returns the organization's non-secret central server username identity.
 * The permanent Organization UID generated by Super Admin serves as both
 * Team Admin login ID and central server username.
 */
export async function getOrganizationServerIdentity(
  organizationId: number,
): Promise<{ organizationUid: string | null; serverUsername: string } | null> {
  const [org] = await db
    .select({
      orgUid: organizations.orgUid,
      code: organizations.code,
    })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);

  if (!org) {
    return null;
  }

  return {
    organizationUid: org.orgUid ?? null,
    serverUsername: org.orgUid ?? org.code,
  };
}

/**
 * Verifies that the supplied central server username and password match the
 * organization's Super Admin-generated UID and active Team Admin password.
 * Never logs or persists the plaintext password.
 */
export async function verifyOrganizationServerCredentials(input: {
  organizationId: number;
  serverUsername: string;
  serverPassword: string;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{ serverUsername: string; organizationUid: string | null }> {
  const [org] = await db
    .select({
      id: organizations.id,
      orgUid: organizations.orgUid,
      code: organizations.code,
      primaryAdminUserId: organizations.primaryAdminUserId,
    })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new SubmissionDomainError(
      'ORG_NOT_FOUND',
      'Organization was not found.',
    );
  }

  const expectedUsername = (org.orgUid ?? org.code).trim();
  const providedUsername = input.serverUsername.trim();
  if (
    !providedUsername ||
    providedUsername.toUpperCase() !== expectedUsername.toUpperCase()
  ) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'submission.server_credentials_failed',
      result: 'denied',
      targetType: 'organization',
      targetId: String(input.organizationId),
      details: {
        reason: 'username_mismatch',
        expectedServerUsername: expectedUsername,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw new SubmissionDomainError(
      'INVALID_SERVER_CREDENTIALS',
      `Invalid server credentials. Use this organization's UID (${expectedUsername}) as server username and the corresponding Team Admin password.`,
    );
  }

  // Primary Team Admin credential hash is the single source of truth;
  // fall back to active actor credential only if primaryAdminUserId is unset.
  const credentialUserId = org.primaryAdminUserId ?? input.actorUserId;
  const [credRow] = await db
    .select({ passwordHash: userCredentials.passwordHash })
    .from(userCredentials)
    .where(eq(userCredentials.userId, credentialUserId))
    .limit(1);

  const passwordValid = credRow
    ? await verifyPassword(input.serverPassword, credRow.passwordHash)
    : false;

  if (!passwordValid) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'submission.server_credentials_failed',
      result: 'denied',
      targetType: 'organization',
      targetId: String(input.organizationId),
      details: {
        reason: 'password_mismatch',
        serverUsername: expectedUsername,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw new SubmissionDomainError(
      'INVALID_SERVER_CREDENTIALS',
      'Invalid server credentials. Check your Organization UID (server username) and password.',
    );
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.server_credentials_verified',
    result: 'success',
    targetType: 'organization',
    targetId: String(input.organizationId),
    details: {
      serverUsername: expectedUsername,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    serverUsername: expectedUsername,
    organizationUid: org.orgUid ?? null,
  };
}

/**
 * Explicitly queues a Team Admin-accepted (APPROVED) or previously failed submission
 * for upload to the central server. Only Team Admin / authorized reviewers may call this.
 */
export async function queueApprovedSubmissionForUpload(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{ submission: SubmissionRecord; forwardingJobId: number }> {
  const now = new Date();
  const env = getServerEnv();

  const txResult = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (existing.status === 'FORWARDED') {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'This submission has already been uploaded to the central server.',
      );
    }

    if (existing.status === 'FORWARDING') {
      const [existingJob] = await tx
        .select({ id: submissionForwardingQueue.id })
        .from(submissionForwardingQueue)
        .where(eq(submissionForwardingQueue.submissionId, existing.id))
        .limit(1);
      if (existingJob) {
        return { saved: existing, queueId: existingJob.id };
      }
    }

    if (
      existing.status !== 'APPROVED' &&
      existing.status !== 'FORWARD_FAILED'
    ) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Only accepted submissions (APPROVED or FORWARD_FAILED) can be uploaded to the server. Current status: ${existing.status}.`,
      );
    }

    const [versionRow] = await tx
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    if (!versionRow) {
      throw new SubmissionDomainError(
        'VALIDATION_FAILED',
        'Submission snapshot version is missing.',
      );
    }

    await tx
      .update(submissionVersions)
      .set({ isImmutable: true })
      .where(eq(submissionVersions.id, versionRow.id));

    const [saved] = await tx
      .update(submissions)
      .set({
        status: 'FORWARDING',
        lockedAfterApproval: true,
        updatedAt: now,
      })
      .where(eq(submissions.id, existing.id))
      .returning();

    const idempotencyKey = buildStableForwardingKey(
      input.organizationId,
      existing.id,
      existing.currentVersion,
    );

    const [existingQueue] = await tx
      .select()
      .from(submissionForwardingQueue)
      .where(eq(submissionForwardingQueue.submissionId, existing.id))
      .limit(1);

    let queueId: number;
    if (existingQueue) {
      await tx
        .update(submissionForwardingQueue)
        .set({
          submissionVersionId: versionRow.id,
          idempotencyKey,
          status: 'QUEUED',
          attemptCount: 0,
          maxAttempts: env.centralForwardingMaxAttempts,
          lastError: null,
          lockedAt: null,
          nextAttemptAt: now,
          updatedAt: now,
        })
        .where(eq(submissionForwardingQueue.id, existingQueue.id));
      queueId = existingQueue.id;
    } else {
      const [insertedQueue] = await tx
        .insert(submissionForwardingQueue)
        .values({
          submissionId: existing.id,
          submissionVersionId: versionRow.id,
          organizationId: input.organizationId,
          idempotencyKey,
          status: 'QUEUED',
          attemptCount: 0,
          maxAttempts: env.centralForwardingMaxAttempts,
          nextAttemptAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: submissionForwardingQueue.id });
      queueId = insertedQueue.id;
    }

    return { saved, queueId };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.forwarding_queued',
    result: 'success',
    targetType: 'forwarding_job',
    targetId: String(txResult.queueId),
    details: {
      submissionId: txResult.saved.id,
      versionNumber: txResult.saved.currentVersion,
      triggeredByTeamAdmin: true,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([txResult.saved]);
  return {
    submission: hydrated[0],
    forwardingJobId: txResult.queueId,
  };
}

export async function rejectSubmissionTransaction(input: {
  organizationId: number;
  submissionId: number;
  reviewerUserId: number;
  reviewerRole: PlatformRole;
  reason: string;
  notes?: string;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const cleanReason = input.reason.trim();
  if (cleanReason.length < 3) {
    throw new SubmissionDomainError(
      'VALIDATION_FAILED',
      'A clear rejection reason (at least 3 characters) is required.',
    );
  }

  const now = new Date();
  const rejected = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (
      existing.lockedAfterApproval ||
      (existing.status !== 'SUBMITTED' && existing.status !== 'UNDER_REVIEW')
    ) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Submission cannot be rejected from status ${existing.status}.`,
      );
    }

    const [versionRow] = await tx
      .select({ id: submissionVersions.id })
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, existing.id),
          eq(submissionVersions.versionNumber, existing.currentVersion),
        ),
      )
      .limit(1);

    const [saved] = await tx
      .update(submissions)
      .set({
        status: 'REJECTED',
        reviewedByUserId: input.reviewerUserId,
        reviewStartedAt: existing.reviewStartedAt ?? now,
        decidedAt: now,
        rejectionReason: cleanReason,
        updatedAt: now,
      })
      .where(
        and(
          eq(submissions.id, existing.id),
          eq(submissions.organizationId, input.organizationId),
          inArray(submissions.status, ['SUBMITTED', 'UNDER_REVIEW']),
        ),
      )
      .returning();

    if (!saved) {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'Submission state changed concurrently.',
      );
    }

    if (versionRow) {
      await tx.insert(submissionDecisions).values({
        submissionId: existing.id,
        submissionVersionId: versionRow.id,
        organizationId: input.organizationId,
        reviewerUserId: input.reviewerUserId,
        decision: 'REJECTED',
        reason: cleanReason,
        notes: input.notes?.trim() || null,
        createdAt: now,
      });
    }

    await insertNotificationSafely(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      recipientUserId: existing.submittedByUserId,
      submissionId: existing.id,
      eventType: 'submission.rejected',
      title: 'Submission rejected',
      message: `"${existing.title}" was rejected: ${cleanReason}`,
      dedupeKey: `rejected:${existing.id}:v${existing.currentVersion}`,
    });

    return saved;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'submission.rejected',
    result: 'success',
    targetType: 'submission',
    targetId: String(rejected.id),
    details: {
      versionNumber: rejected.currentVersion,
      reason: cleanReason,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([rejected]);
  return hydrated[0];
}

export async function listSubmissionsFilteredPaginated(input: {
  organizationId: number;
  submittedByUserId?: number;
  submissionType?: SubmissionType;
  sourceModuleId?: 'm2-validation' | 'm2-collect' | 'm2-analysis';
  statusFilter?: SubmissionStatus;
  viewMode?: 'pending' | 'ready' | 'history' | 'resubmissions' | 'archived' | 'all';
  search?: string;
  fromDate?: Date;
  toDate?: Date;
  page: number;
  limit: number;
}): Promise<PaginatedResult<SubmissionRecord> & { summary: SubmissionQueueSummary }> {
  const offset = (input.page - 1) * input.limit;

  const conditions: SQL[] = [
    eq(submissions.organizationId, input.organizationId),
  ];

  if (input.viewMode === 'archived') {
    conditions.push(
      or(isNotNull(submissions.archivedAt), isNotNull(submissions.deletedAt))!,
    );
  } else {
    conditions.push(isNull(submissions.deletedAt));
    conditions.push(isNull(submissions.archivedAt));
  }

  if (input.submittedByUserId !== undefined) {
    conditions.push(eq(submissions.submittedByUserId, input.submittedByUserId));
  }
  if (input.submissionType) {
    conditions.push(eq(submissions.submissionType, input.submissionType));
  }
  if (input.sourceModuleId) {
    conditions.push(eq(submissions.sourceModuleId, input.sourceModuleId));
  }
  if (input.statusFilter) {
    conditions.push(eq(submissions.status, input.statusFilter));
  } else if (input.viewMode === 'pending') {
    conditions.push(
      inArray(submissions.status, ['SUBMITTED', 'UNDER_REVIEW']),
    );
  } else if (input.viewMode === 'ready') {
    conditions.push(
      inArray(submissions.status, ['APPROVED', 'FORWARD_FAILED']),
    );
  } else if (input.viewMode === 'resubmissions') {
    conditions.push(
      or(
        isNotNull(submissions.resubmittedAt),
        isNotNull(submissions.parentSubmissionId),
        sql`${submissions.currentVersion} > 1`,
      )!,
    );
  } else if (input.viewMode === 'history') {
    conditions.push(
      inArray(submissions.status, [
        'APPROVED',
        'REJECTED',
        'FORWARDING',
        'FORWARDED',
        'FORWARD_FAILED',
        'WITHDRAWN',
      ]),
    );
  }
  if (input.fromDate) {
    conditions.push(gte(submissions.createdAt, input.fromDate));
  }
  if (input.toDate) {
    conditions.push(lte(submissions.createdAt, input.toDate));
  }
  if (input.search && input.search.trim().length > 0) {
    const rawQ = input.search.trim();
    const pattern = `%${rawQ}%`;
    const numericId = Number(rawQ);
    const matchingUserRows = await db
      .select({ id: users.id })
      .from(users)
      .innerJoin(
        organizationMemberships,
        and(
          eq(organizationMemberships.userId, users.id),
          eq(organizationMemberships.organizationId, input.organizationId),
        ),
      )
      .where(or(ilike(users.email, pattern), ilike(users.displayName, pattern)));
    const matchingUserIds = matchingUserRows.map((u) => u.id);

    const searchClauses: SQL[] = [
      ilike(submissions.title, pattern),
      ilike(submissions.summary, pattern),
      ilike(submissions.sourceRecordRef, pattern),
    ];
    if (Number.isInteger(numericId) && numericId > 0) {
      searchClauses.push(eq(submissions.id, numericId));
    }
    if (matchingUserIds.length > 0) {
      searchClauses.push(inArray(submissions.submittedByUserId, matchingUserIds));
    }
    conditions.push(or(...searchClauses)!);
  }

  const whereClause = and(...conditions);
  const summaryBaseWhere =
    input.submittedByUserId !== undefined
      ? and(
          eq(submissions.organizationId, input.organizationId),
          eq(submissions.submittedByUserId, input.submittedByUserId),
          isNull(submissions.deletedAt),
          isNull(submissions.archivedAt),
        )
      : and(
          eq(submissions.organizationId, input.organizationId),
          isNull(submissions.deletedAt),
          isNull(submissions.archivedAt),
        );

  const [totalRow, rows, summaryRows, moduleRows, resubCountRow, archCountRow, byUserRows] =
    await Promise.all([
      db.select({ total: count() }).from(submissions).where(whereClause),
      db
        .select()
        .from(submissions)
        .where(whereClause)
        .orderBy(desc(submissions.updatedAt), desc(submissions.id))
        .limit(input.limit)
        .offset(offset),
      db
        .select({
          status: submissions.status,
          total: count(),
        })
        .from(submissions)
        .where(summaryBaseWhere)
        .groupBy(submissions.status),
      db
        .select({
          sourceModuleId: submissions.sourceModuleId,
          total: count(),
        })
        .from(submissions)
        .where(summaryBaseWhere)
        .groupBy(submissions.sourceModuleId),
      db
        .select({ total: count() })
        .from(submissions)
        .where(
          and(
            summaryBaseWhere,
            or(
              isNotNull(submissions.resubmittedAt),
              isNotNull(submissions.parentSubmissionId),
              sql`${submissions.currentVersion} > 1`,
            ),
          ),
        ),
      db
        .select({ total: count() })
        .from(submissions)
        .where(
          and(
            eq(submissions.organizationId, input.organizationId),
            or(isNotNull(submissions.archivedAt), isNotNull(submissions.deletedAt)),
            ...(input.submittedByUserId !== undefined
              ? [eq(submissions.submittedByUserId, input.submittedByUserId)]
              : []),
          ),
        ),
      db
        .select({
          userId: submissions.submittedByUserId,
          displayName: users.displayName,
          email: users.email,
          total: count(),
        })
        .from(submissions)
        .leftJoin(users, eq(users.id, submissions.submittedByUserId))
        .where(summaryBaseWhere)
        .groupBy(submissions.submittedByUserId, users.displayName, users.email)
        .orderBy(desc(count()))
        .limit(12),
    ]);

  const countMap = new Map(summaryRows.map((s) => [s.status, Number(s.total)]));
  const modMap = new Map(moduleRows.map((m) => [m.sourceModuleId, Number(m.total)]));
  const totalActiveCount = Array.from(countMap.values()).reduce((a, b) => a + b, 0);

  const byUser: SubmissionUserSummaryItem[] = byUserRows.map((u) => ({
    userId: String(u.userId),
    displayName: u.displayName || u.email || `User #${u.userId}`,
    email: u.email ?? null,
    count: Number(u.total),
  }));

  const summary: SubmissionQueueSummary = {
    pendingCount: countMap.get('SUBMITTED') ?? 0,
    underReviewCount: countMap.get('UNDER_REVIEW') ?? 0,
    readyToUploadCount: countMap.get('APPROVED') ?? 0,
    approvedForwardingCount:
      (countMap.get('APPROVED') ?? 0) + (countMap.get('FORWARDING') ?? 0),
    forwardedCount: countMap.get('FORWARDED') ?? 0,
    failedForwardCount: countMap.get('FORWARD_FAILED') ?? 0,
    rejectedCount: countMap.get('REJECTED') ?? 0,
    totalCount: totalActiveCount,
    validationCount: modMap.get('m2-validation') ?? 0,
    collectCount: modMap.get('m2-collect') ?? 0,
    analysisCount: modMap.get('m2-analysis') ?? 0,
    resubmittedCount: Number(resubCountRow[0]?.total ?? 0),
    archivedCount: Number(archCountRow[0]?.total ?? 0),
    byUser,
  };

  const total = Number(totalRow[0]?.total ?? 0);
  const items = await hydrateSubmissionRecords(rows);
  const totalPages = Math.max(1, Math.ceil(total / input.limit));

  return {
    items,
    page: input.page,
    limit: input.limit,
    total,
    totalPages,
    hasNextPage: input.page < totalPages,
    hasPreviousPage: input.page > 1,
    summary,
  };
}

export async function archiveSubmissionRecord(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();
  const [updated] = await db
    .update(submissions)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        eq(submissions.id, input.submissionId),
        eq(submissions.organizationId, input.organizationId),
        isNull(submissions.deletedAt),
      ),
    )
    .returning();

  if (!updated) {
    throw new SubmissionDomainError(
      'SUBMISSION_NOT_FOUND',
      'Submission was not found in this organization.',
    );
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.archived',
    result: 'success',
    targetType: 'submission',
    targetId: String(updated.id),
    details: { title: updated.title, version: updated.currentVersion },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

export async function softDeleteSubmissionRecord(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  reason: string;
  canDeleteAny: boolean;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();
  const [existing] = await db
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.id, input.submissionId),
        eq(submissions.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new SubmissionDomainError(
      'SUBMISSION_NOT_FOUND',
      'Submission was not found in this organization.',
    );
  }

  if (!input.canDeleteAny) {
    if (existing.submittedByUserId !== input.actorUserId || existing.status !== 'DRAFT') {
      throw new SubmissionDomainError(
        'NOT_SUBMISSION_OWNER',
        'Only administrators can archive or soft-delete submitted records. Users can only delete their own drafts.',
      );
    }
  }

  const [updated] = await db
    .update(submissions)
    .set({
      deletedAt: now,
      deletedByUserId: input.actorUserId,
      deletionReason: input.reason.trim(),
      archivedAt: existing.archivedAt ?? now,
      updatedAt: now,
    })
    .where(
      and(
        eq(submissions.id, input.submissionId),
        eq(submissions.organizationId, input.organizationId),
      ),
    )
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.soft_deleted',
    result: 'success',
    targetType: 'submission',
    targetId: String(updated.id),
    details: {
      title: updated.title,
      previousStatus: existing.status,
      reason: input.reason.trim(),
      deletedByUserId: input.actorUserId,
      deletedAt: now.toISOString(),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

export async function restoreSubmissionRecord(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<SubmissionRecord> {
  const now = new Date();
  const [updated] = await db
    .update(submissions)
    .set({
      archivedAt: null,
      deletedAt: null,
      deletedByUserId: null,
      deletionReason: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(submissions.id, input.submissionId),
        eq(submissions.organizationId, input.organizationId),
      ),
    )
    .returning();

  if (!updated) {
    throw new SubmissionDomainError(
      'SUBMISSION_NOT_FOUND',
      'Submission was not found in this organization.',
    );
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.restored',
    result: 'success',
    targetType: 'submission',
    targetId: String(updated.id),
    details: { title: updated.title },
    requestId: input.requestId,
  }).catch(() => undefined);

  const hydrated = await hydrateSubmissionRecords([updated]);
  return hydrated[0];
}

export async function listSubmissionContributorsForOrg(
  organizationId: number,
): Promise<SubmissionUserSummaryItem[]> {
  const rows = await db
    .select({
      userId: submissions.submittedByUserId,
      displayName: users.displayName,
      email: users.email,
      total: count(),
    })
    .from(submissions)
    .leftJoin(users, eq(users.id, submissions.submittedByUserId))
    .where(eq(submissions.organizationId, organizationId))
    .groupBy(submissions.submittedByUserId, users.displayName, users.email)
    .orderBy(desc(count()))
    .limit(100);

  return rows.map((r) => ({
    userId: String(r.userId),
    displayName: r.displayName || r.email || `User #${r.userId}`,
    email: r.email ?? null,
    count: Number(r.total),
  }));
}

export async function getSubmissionDetailBundle(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  canReviewAllOrg: boolean;
  centralServerConfigured: boolean;
}): Promise<SubmissionDetailBundle> {
  const [subRow] = await db
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.id, input.submissionId),
        eq(submissions.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!subRow) {
    throw new SubmissionDomainError(
      'SUBMISSION_NOT_FOUND',
      'Submission was not found in this organization.',
    );
  }

  if (!input.canReviewAllOrg && subRow.submittedByUserId !== input.actorUserId) {
    throw new SubmissionDomainError(
      'NOT_SUBMISSION_OWNER',
      'You can only view your own submissions.',
    );
  }

  const [
    hydratedList,
    versionRows,
    decisionRows,
    queueRows,
    attemptRows,
    ackRows,
  ] = await Promise.all([
    hydrateSubmissionRecords([subRow]),
    db
      .select()
      .from(submissionVersions)
      .where(
        and(
          eq(submissionVersions.submissionId, subRow.id),
          eq(submissionVersions.organizationId, input.organizationId),
        ),
      )
      .orderBy(desc(submissionVersions.versionNumber)),
    db
      .select()
      .from(submissionDecisions)
      .where(
        and(
          eq(submissionDecisions.submissionId, subRow.id),
          eq(submissionDecisions.organizationId, input.organizationId),
        ),
      )
      .orderBy(desc(submissionDecisions.createdAt)),
    db
      .select()
      .from(submissionForwardingQueue)
      .where(eq(submissionForwardingQueue.submissionId, subRow.id))
      .limit(1),
    db
      .select()
      .from(forwardingAttempts)
      .where(eq(forwardingAttempts.submissionId, subRow.id))
      .orderBy(desc(forwardingAttempts.attemptNumber)),
    db
      .select()
      .from(centralServerAcknowledgements)
      .where(eq(centralServerAcknowledgements.submissionId, subRow.id))
      .limit(1),
  ]);

  const actorIds = Array.from(
    new Set([
      ...versionRows.map((v) => v.createdByUserId),
      ...decisionRows.map((d) => d.reviewerUserId),
    ]),
  );
  const userRows =
    actorIds.length > 0
      ? await db
          .select({
            id: users.id,
            email: users.email,
            displayName: users.displayName,
          })
          .from(users)
          .where(inArray(users.id, actorIds))
      : [];
  const userMap = new Map(userRows.map((u) => [u.id, u]));

  const versions: SubmissionVersionRecord[] = versionRows.map((v) => ({
    id: String(v.id),
    submissionId: String(v.submissionId),
    versionNumber: v.versionNumber,
    title: v.title,
    summary: v.summary,
    payloadSnapshot: v.payloadSnapshot,
    snapshotSha256: v.snapshotSha256,
    fileReferences: v.fileReferences,
    validationSummary: v.validationSummary,
    createdByUserId: String(v.createdByUserId),
    createdByEmail: userMap.get(v.createdByUserId)?.email ?? null,
    isImmutable: v.isImmutable,
    createdAt: v.createdAt.toISOString(),
  }));

  const decisions: SubmissionDecisionRecord[] = decisionRows.map((d) => ({
    id: String(d.id),
    submissionId: String(d.submissionId),
    submissionVersionId: String(d.submissionVersionId),
    reviewerUserId: String(d.reviewerUserId),
    reviewerEmail: userMap.get(d.reviewerUserId)?.email ?? null,
    reviewerDisplayName: userMap.get(d.reviewerUserId)?.displayName ?? null,
    decision:
      d.decision === 'APPROVED' ||
      d.decision === 'REJECTED' ||
      d.decision === 'WITHDRAWN'
        ? d.decision
        : 'UNDER_REVIEW',
    reason: d.reason,
    notes: d.notes,
    createdAt: d.createdAt.toISOString(),
  }));

  const q = queueRows[0];
  const forwardingJob: ForwardingJobRecord | null = q
    ? {
        id: String(q.id),
        submissionId: String(q.submissionId),
        submissionVersionId: String(q.submissionVersionId),
        idempotencyKey: q.idempotencyKey,
        status: normalizeForwardingStatus(q.status) ?? 'QUEUED',
        attemptCount: q.attemptCount,
        maxAttempts: q.maxAttempts,
        nextAttemptAt: q.nextAttemptAt.toISOString(),
        lastAttemptAt: q.lastAttemptAt ? q.lastAttemptAt.toISOString() : null,
        lastError: q.lastError,
        lastHttpStatus: q.lastHttpStatus,
        targetEndpoint: q.targetEndpoint,
        createdAt: q.createdAt.toISOString(),
        updatedAt: q.updatedAt.toISOString(),
      }
    : null;

  const forwardingAttemptsList: ForwardingAttemptRecord[] = attemptRows.map(
    (a) => ({
      id: String(a.id),
      attemptNumber: a.attemptNumber,
      endpointUrl: a.endpointUrl,
      httpStatus: a.httpStatus,
      outcome:
        a.outcome === 'SUCCEEDED' ||
        a.outcome === 'PERMANENT_FAILURE' ||
        a.outcome === 'CONFIG_MISSING'
          ? a.outcome
          : 'RETRYABLE_FAILURE',
      errorMessage: a.errorMessage,
      durationMs: a.durationMs,
      createdAt: a.createdAt.toISOString(),
    }),
  );

  const ack = ackRows[0];
  const acknowledgement: CentralAcknowledgementRecord | null = ack
    ? {
        id: String(ack.id),
        centralReceiptId: ack.centralReceiptId,
        idempotencyKey: ack.idempotencyKey,
        statusCode: ack.statusCode,
        responseDigest: ack.responseDigest,
        remoteOrganizationVerified: ack.remoteOrganizationVerified,
        acknowledgedAt: ack.acknowledgedAt.toISOString(),
      }
    : null;

  const adapter = getSubmissionSourceAdapter(
    normalizeSubmissionType(subRow.submissionType),
  );

  return {
    submission: hydratedList[0],
    versions,
    decisions,
    forwardingJob,
    forwardingAttempts: forwardingAttemptsList,
    acknowledgement,
    centralServerConfigured: input.centralServerConfigured,
    sourceCapability: adapter.getCapability(),
  };
}

export async function claimDueForwardingJobs(input: {
  limit?: number;
  specificJobId?: number;
  now?: Date;
}): Promise<
  Array<{
    jobId: number;
    submissionId: number;
    organizationId: number;
    attemptNumber: number;
    maxAttempts: number;
    idempotencyKey: string;
    envelope: CentralForwardingEnvelope;
    alreadyAcknowledgedReceiptId: string | null;
  }>
> {
  const effectiveNow = input.now ?? new Date();
  const staleLockThreshold = new Date(effectiveNow.getTime() - 60_000);

  const candidates = await db
    .select({ id: submissionForwardingQueue.id })
    .from(submissionForwardingQueue)
    .where(
      input.specificJobId
        ? and(
            eq(submissionForwardingQueue.id, input.specificJobId),
            inArray(submissionForwardingQueue.status, [
              'QUEUED',
              'RETRY_SCHEDULED',
            ]),
          )
        : and(
            inArray(submissionForwardingQueue.status, [
              'QUEUED',
              'RETRY_SCHEDULED',
            ]),
            lte(submissionForwardingQueue.nextAttemptAt, effectiveNow),
            or(
              sql`${submissionForwardingQueue.lockedAt} IS NULL`,
              lte(submissionForwardingQueue.lockedAt, staleLockThreshold),
            ),
          ),
    )
    .orderBy(submissionForwardingQueue.nextAttemptAt)
    .limit(input.limit ?? 10);

  const claimed: Array<{
    jobId: number;
    submissionId: number;
    organizationId: number;
    attemptNumber: number;
    maxAttempts: number;
    idempotencyKey: string;
    envelope: CentralForwardingEnvelope;
    alreadyAcknowledgedReceiptId: string | null;
  }> = [];

  for (const candidate of candidates) {
    const item = await db.transaction(async (tx) => {
      const [job] = await tx
        .update(submissionForwardingQueue)
        .set({
          status: 'IN_PROGRESS',
          lockedAt: effectiveNow,
          attemptCount: sql`${submissionForwardingQueue.attemptCount} + 1`,
          lastAttemptAt: effectiveNow,
          updatedAt: effectiveNow,
        })
        .where(
          and(
            eq(submissionForwardingQueue.id, candidate.id),
            inArray(submissionForwardingQueue.status, [
              'QUEUED',
              'RETRY_SCHEDULED',
            ]),
          ),
        )
        .returning();

      if (!job) {
        return null;
      }

      const [existingAck] = await tx
        .select()
        .from(centralServerAcknowledgements)
        .where(eq(centralServerAcknowledgements.forwardingJobId, job.id))
        .limit(1);

      const [sub] = await tx
        .select()
        .from(submissions)
        .where(eq(submissions.id, job.submissionId))
        .limit(1);
      const [ver] = await tx
        .select()
        .from(submissionVersions)
        .where(eq(submissionVersions.id, job.submissionVersionId))
        .limit(1);
      const [org] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, job.organizationId))
        .limit(1);

      if (!sub || !ver || !org) {
        return null;
      }

      return {
        jobId: job.id,
        submissionId: sub.id,
        organizationId: org.id,
        attemptNumber: job.attemptCount,
        maxAttempts: job.maxAttempts,
        idempotencyKey: job.idempotencyKey,
        alreadyAcknowledgedReceiptId: existingAck?.centralReceiptId ?? null,
        envelope: {
          idempotencyKey: job.idempotencyKey,
          organizationId: String(org.id),
          organizationUid: org.orgUid ?? null,
          organizationCode: org.code,
          organizationName: org.name,
          submissionId: String(sub.id),
          versionNumber: ver.versionNumber,
          submissionType: normalizeSubmissionType(sub.submissionType),
          sourceModuleId: sub.sourceModuleId,
          sourceRecordRef: sub.sourceRecordRef,
          title: ver.title,
          summary: ver.summary,
          payloadSnapshot: ver.payloadSnapshot,
          snapshotSha256: ver.snapshotSha256,
          fileReferences: ver.fileReferences,
          submittedByUserId: String(sub.submittedByUserId),
          approvedByUserId: sub.reviewedByUserId
            ? String(sub.reviewedByUserId)
            : null,
          approvedAt: sub.decidedAt ? sub.decidedAt.toISOString() : null,
        },
      };
    });

    if (item) {
      claimed.push(item);
    }
  }

  return claimed;
}

export async function finalizeForwardingAttemptOutcome(input: {
  jobId: number;
  submissionId: number;
  organizationId: number;
  attemptNumber: number;
  maxAttempts: number;
  idempotencyKey: string;
  endpointUrl: string;
  httpStatus: number | null;
  outcome:
    | 'SUCCEEDED'
    | 'RETRYABLE_FAILURE'
    | 'PERMANENT_FAILURE'
    | 'CONFIG_MISSING';
  centralReceiptId?: string;
  responseDigest?: string;
  remoteOrganizationVerified?: boolean;
  ackMetadata?: Record<string, unknown>;
  errorMessage?: string;
  durationMs: number;
  retryDelayMs?: number;
  now?: Date;
  requestId?: string;
}): Promise<{ finalStatus: SubmissionStatus }> {
  const effectiveNow = input.now ?? new Date();

  const result = await db.transaction(async (tx) => {
    const [sub] = await tx
      .select()
      .from(submissions)
      .where(eq(submissions.id, input.submissionId))
      .limit(1);

    if (!sub) {
      return { finalStatus: 'FORWARD_FAILED' as SubmissionStatus };
    }

    await tx.insert(forwardingAttempts).values({
      forwardingJobId: input.jobId,
      submissionId: input.submissionId,
      organizationId: input.organizationId,
      attemptNumber: input.attemptNumber,
      idempotencyKey: input.idempotencyKey,
      endpointUrl: input.endpointUrl,
      httpStatus: input.httpStatus,
      outcome: input.outcome,
      errorMessage: input.errorMessage ?? null,
      durationMs: input.durationMs,
      createdAt: effectiveNow,
    });

    if (input.outcome === 'SUCCEEDED' && input.centralReceiptId) {
      await tx
        .insert(centralServerAcknowledgements)
        .values({
          forwardingJobId: input.jobId,
          submissionId: input.submissionId,
          organizationId: input.organizationId,
          idempotencyKey: input.idempotencyKey,
          centralReceiptId: input.centralReceiptId,
          remoteOrganizationVerified: input.remoteOrganizationVerified ?? true,
          statusCode: input.httpStatus ?? 200,
          responseDigest: input.responseDigest ?? input.centralReceiptId,
          rawAckMetadata: input.ackMetadata ?? {},
          acknowledgedAt: effectiveNow,
        })
        .onConflictDoNothing();

      await tx
        .update(submissionForwardingQueue)
        .set({
          status: 'SUCCEEDED',
          targetEndpoint: input.endpointUrl,
          lastHttpStatus: input.httpStatus,
          lastError: null,
          lockedAt: null,
          updatedAt: effectiveNow,
        })
        .where(eq(submissionForwardingQueue.id, input.jobId));

      await tx
        .update(submissions)
        .set({
          status: 'FORWARDED',
          forwardedAt: effectiveNow,
          updatedAt: effectiveNow,
        })
        .where(eq(submissions.id, input.submissionId));

      await insertNotificationSafely(tx as unknown as typeof db, {
        organizationId: input.organizationId,
        recipientUserId: sub.submittedByUserId,
        submissionId: sub.id,
        eventType: 'forwarding.succeeded',
        title: 'Forwarded to central server',
        message: `"${sub.title}" was confirmed by central server (receipt ${input.centralReceiptId}).`,
        dedupeKey: `fwd_ok:${sub.id}:${input.centralReceiptId}`,
      });

      return { finalStatus: 'FORWARDED' as SubmissionStatus };
    }

    const canRetry =
      input.outcome === 'RETRYABLE_FAILURE' &&
      input.attemptNumber < input.maxAttempts;

    if (canRetry) {
      const backoffMs =
        input.retryDelayMs ??
        Math.min(60_000, 1000 * Math.pow(2, input.attemptNumber - 1));
      const nextAttemptAt = new Date(effectiveNow.getTime() + backoffMs);

      await tx
        .update(submissionForwardingQueue)
        .set({
          status: 'RETRY_SCHEDULED',
          targetEndpoint: input.endpointUrl,
          lastHttpStatus: input.httpStatus,
          lastError: input.errorMessage ?? 'Temporary forwarding failure.',
          nextAttemptAt,
          lockedAt: null,
          updatedAt: effectiveNow,
        })
        .where(eq(submissionForwardingQueue.id, input.jobId));

      return { finalStatus: 'FORWARDING' as SubmissionStatus };
    }

    await tx
      .update(submissionForwardingQueue)
      .set({
        status: 'FAILED',
        targetEndpoint: input.endpointUrl,
        lastHttpStatus: input.httpStatus,
        lastError:
          input.errorMessage ?? 'Forwarding failed after exhausting retries.',
        lockedAt: null,
        updatedAt: effectiveNow,
      })
      .where(eq(submissionForwardingQueue.id, input.jobId));

    await tx
      .update(submissions)
      .set({
        status: 'FORWARD_FAILED',
        updatedAt: effectiveNow,
      })
      .where(eq(submissions.id, input.submissionId));

    await notifyOrganizationAdmins(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      submissionId: sub.id,
      eventType: 'forwarding.failed',
      title: 'Central forwarding failed',
      message: `"${sub.title}" could not be forwarded: ${input.errorMessage ?? 'Retry required.'}`,
      dedupePrefix: `fwd_fail:${sub.id}:a${input.attemptNumber}`,
    });

    return { finalStatus: 'FORWARD_FAILED' as SubmissionStatus };
  });

  if (result.finalStatus === 'FORWARDED') {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: null,
      actorRole: 'system_forwarder',
      action: 'submission.forwarded',
      result: 'success',
      targetType: 'submission',
      targetId: String(input.submissionId),
      details: {
        centralReceiptId: input.centralReceiptId,
        idempotencyKey: input.idempotencyKey,
        attemptNumber: input.attemptNumber,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  } else if (result.finalStatus === 'FORWARD_FAILED') {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: null,
      actorRole: 'system_forwarder',
      action: 'submission.forwarding_failed',
      result: 'failure',
      targetType: 'submission',
      targetId: String(input.submissionId),
      details: {
        outcome: input.outcome,
        errorMessage: input.errorMessage,
        attemptNumber: input.attemptNumber,
        idempotencyKey: input.idempotencyKey,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return result;
}

export async function prepareRetryForFailedForwarding(input: {
  organizationId: number;
  submissionId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{ forwardingJobId: number; idempotencyKey: string }> {
  const now = new Date();
  const env = getServerEnv();

  const retried = await db.transaction(async (tx) => {
    const [sub] = await tx
      .select()
      .from(submissions)
      .where(
        and(
          eq(submissions.id, input.submissionId),
          eq(submissions.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!sub) {
      throw new SubmissionDomainError(
        'SUBMISSION_NOT_FOUND',
        'Submission was not found in this organization.',
      );
    }

    if (sub.status === 'FORWARDED') {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        'Submission has already been forwarded and acknowledged.',
      );
    }

    if (sub.status !== 'FORWARD_FAILED' && sub.status !== 'FORWARDING') {
      throw new SubmissionDomainError(
        'INVALID_STATE_TRANSITION',
        `Only approved submissions in FORWARD_FAILED state can be retried (current: ${sub.status}).`,
      );
    }

    const [job] = await tx
      .select()
      .from(submissionForwardingQueue)
      .where(eq(submissionForwardingQueue.submissionId, sub.id))
      .limit(1);

    if (!job) {
      throw new SubmissionDomainError(
        'FORWARDING_JOB_NOT_FOUND',
        'Forwarding queue entry was not found.',
      );
    }

    await tx
      .update(submissionForwardingQueue)
      .set({
        status: 'QUEUED',
        maxAttempts: job.attemptCount + env.centralForwardingMaxAttempts,
        nextAttemptAt: now,
        lockedAt: null,
        updatedAt: now,
      })
      .where(eq(submissionForwardingQueue.id, job.id));

    await tx
      .update(submissions)
      .set({
        status: 'FORWARDING',
        updatedAt: now,
      })
      .where(eq(submissions.id, sub.id));

    return { forwardingJobId: job.id, idempotencyKey: job.idempotencyKey };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'submission.forwarding_retried',
    result: 'success',
    targetType: 'forwarding_job',
    targetId: String(retried.forwardingJobId),
    details: {
      submissionId: input.submissionId,
      idempotencyKey: retried.idempotencyKey,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return retried;
}

export async function listWorkflowNotificationsForUser(input: {
  organizationId: number;
  userId: number;
  unreadOnly?: boolean;
  limit?: number;
}): Promise<{
  items: WorkflowNotificationRecord[];
  unreadCount: number;
}> {
  const conditions: SQL[] = [
    eq(workflowNotifications.organizationId, input.organizationId),
    eq(workflowNotifications.recipientUserId, input.userId),
  ];
  if (input.unreadOnly) {
    conditions.push(eq(workflowNotifications.isRead, false));
  }

  const [rows, unreadRow] = await Promise.all([
    db
      .select()
      .from(workflowNotifications)
      .where(and(...conditions))
      .orderBy(desc(workflowNotifications.createdAt))
      .limit(input.limit ?? 20),
    db
      .select({ total: count() })
      .from(workflowNotifications)
      .where(
        and(
          eq(workflowNotifications.organizationId, input.organizationId),
          eq(workflowNotifications.recipientUserId, input.userId),
          eq(workflowNotifications.isRead, false),
        ),
      ),
  ]);

  return {
    items: rows.map((r) => ({
      id: String(r.id),
      organizationId: String(r.organizationId),
      submissionId:
        r.submissionId !== null && r.submissionId !== undefined
          ? String(r.submissionId)
          : null,
      category: r.category ?? 'submission',
      referenceType: r.referenceType ?? null,
      referenceId: r.referenceId ?? null,
      targetView: r.targetView ?? null,
      eventType: (r.eventType as NotificationEventType) ?? 'submission.received',
      title: r.title,
      message: r.message,
      isRead: r.isRead,
      readAt: r.readAt ? r.readAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    })),
    unreadCount: Number(unreadRow[0]?.total ?? 0),
  };
}

export async function markWorkflowNotificationRead(input: {
  organizationId: number;
  notificationId: number;
  userId: number;
}): Promise<WorkflowNotificationRecord> {
  const now = new Date();
  const [updated] = await db
    .update(workflowNotifications)
    .set({ isRead: true, readAt: now })
    .where(
      and(
        eq(workflowNotifications.id, input.notificationId),
        eq(workflowNotifications.organizationId, input.organizationId),
        eq(workflowNotifications.recipientUserId, input.userId),
      ),
    )
    .returning();

  if (!updated) {
    throw new SubmissionDomainError(
      'NOTIFICATION_NOT_FOUND',
      'Notification was not found for your account.',
    );
  }

  return {
    id: String(updated.id),
    organizationId: String(updated.organizationId),
    submissionId:
      updated.submissionId !== null && updated.submissionId !== undefined
        ? String(updated.submissionId)
        : null,
    category: updated.category ?? 'submission',
    referenceType: updated.referenceType ?? null,
    referenceId: updated.referenceId ?? null,
    targetView: updated.targetView ?? null,
    eventType: (updated.eventType as NotificationEventType) ?? 'submission.received',
    title: updated.title,
    message: updated.message,
    isRead: updated.isRead,
    readAt: updated.readAt ? updated.readAt.toISOString() : null,
    createdAt: updated.createdAt.toISOString(),
  };
}

export async function countActiveInFlightForwardingOperations(): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(submissionForwardingQueue)
    .where(eq(submissionForwardingQueue.status, 'IN_PROGRESS'));
  return Number(row?.total ?? 0);
}
