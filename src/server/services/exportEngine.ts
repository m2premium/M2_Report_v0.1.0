import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  centralServerAcknowledgements,
  collectForms,
  collectFormVersions,
  collectRecords,
  collectRepeatEntries,
  organizationAuditEvents,
  organizations,
  storedFiles,
  submissions,
  submissionVersions,
  users,
  validationJobs,
  validationRecords,
} from '../../db/schema.ts';
import type {
  AnalysisChartConfig,
  AnalysisExecutionResult,
  AnalysisFilterConfig,
  AnalysisPivotConfig,
  AnalysisSourceType,
} from '../../shared/types/analysis.ts';
import type { ReportFilterInput } from '../../shared/types/reporting.ts';
import type {
  ExportResourceType,
  ExportSourceModuleId,
  PdfFormattingOptions,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import { NotFoundError, ValidationError } from '../errors/AppError.ts';
import {
  formatHmsDuration,
  queryAttendanceHistory,
} from './attendanceGpsService.ts';
import { loadAnalysisDataset } from './analysisDataSourceService.ts';
import { executeAnalysisEngine } from './analysisPivotEngine.ts';
import {
  generateConfigurablePdfBuffer,
  type PdfColumnDefinition,
  type PdfSummaryItem,
} from './pdfGenerator.ts';
import { extractFlatFormColumns } from '../../shared/collect/formEngine.ts';
import { generateFullDatasetForExport } from './reportingService.ts';
import type { StorageProvider, StoredObjectResult } from './storageProvider.ts';

export interface ExportColumnSpec {
  readonly key: string;
  readonly header: string;
  readonly type: 'string' | 'number' | 'boolean' | 'date';
  readonly widthWeight: number;
  readonly excelWidth: number;
  readonly align?: 'left' | 'right' | 'center';
}

export interface ExportDatasetAdapter {
  readonly sourceModuleId: ExportSourceModuleId;
  readonly resourceType: ExportResourceType;
  readonly columns: readonly ExportColumnSpec[];
  getSummary(
    organizationId: number,
    filters: Record<string, unknown>,
  ): Promise<readonly PdfSummaryItem[]>;
  streamRows(
    organizationId: number,
    filters: Record<string, unknown>,
  ): AsyncGenerator<Record<string, unknown>, void, void>;
}

const APPROVED_SUBMISSIONS_COLUMNS: readonly ExportColumnSpec[] = [
  { key: 'submissionId', header: 'Submission ID', type: 'number', widthWeight: 1, excelWidth: 14, align: 'right' },
  { key: 'title', header: 'Title', type: 'string', widthWeight: 2.5, excelWidth: 34 },
  { key: 'sourceModuleId', header: 'Module', type: 'string', widthWeight: 1.3, excelWidth: 16 },
  { key: 'submissionType', header: 'Type', type: 'string', widthWeight: 1.5, excelWidth: 20 },
  { key: 'status', header: 'Status', type: 'string', widthWeight: 1.2, excelWidth: 16 },
  { key: 'currentVersion', header: 'Version', type: 'number', widthWeight: 0.8, excelWidth: 10, align: 'right' },
  { key: 'submittedByEmail', header: 'Submitted By', type: 'string', widthWeight: 2, excelWidth: 26 },
  { key: 'approvedAt', header: 'Decided At', type: 'date', widthWeight: 1.6, excelWidth: 22 },
  { key: 'forwardedAt', header: 'Forwarded At', type: 'date', widthWeight: 1.6, excelWidth: 22 },
  { key: 'centralReceiptId', header: 'Central Receipt ID', type: 'string', widthWeight: 1.8, excelWidth: 24 },
];

const ORGANIZATION_REPORTS_COLUMNS: readonly ExportColumnSpec[] = [
  { key: 'eventId', header: 'Event ID', type: 'number', widthWeight: 1, excelWidth: 12, align: 'right' },
  { key: 'createdAt', header: 'Timestamp', type: 'date', widthWeight: 1.8, excelWidth: 22 },
  { key: 'action', header: 'Action', type: 'string', widthWeight: 2.2, excelWidth: 28 },
  { key: 'result', header: 'Result', type: 'string', widthWeight: 1, excelWidth: 12 },
  { key: 'targetType', header: 'Target Type', type: 'string', widthWeight: 1.5, excelWidth: 20 },
  { key: 'targetId', header: 'Target ID', type: 'string', widthWeight: 1.3, excelWidth: 16 },
  { key: 'actorEmail', header: 'Actor', type: 'string', widthWeight: 2, excelWidth: 28 },
];

const FUTURE_MODULE_DATASET_COLUMNS: readonly ExportColumnSpec[] = [
  { key: 'submissionId', header: 'Record ID', type: 'number', widthWeight: 1, excelWidth: 14, align: 'right' },
  { key: 'title', header: 'Title', type: 'string', widthWeight: 2.5, excelWidth: 34 },
  { key: 'sourceRecordRef', header: 'Source Ref', type: 'string', widthWeight: 1.6, excelWidth: 22 },
  { key: 'status', header: 'Workflow Status', type: 'string', widthWeight: 1.3, excelWidth: 18 },
  { key: 'currentVersion', header: 'Version', type: 'number', widthWeight: 0.9, excelWidth: 10, align: 'right' },
  { key: 'snapshotSha256', header: 'Snapshot SHA-256', type: 'string', widthWeight: 2.2, excelWidth: 32 },
  { key: 'createdAt', header: 'Created At', type: 'date', widthWeight: 1.7, excelWidth: 22 },
];

const VALIDATION_JOB_RECORDS_COLUMNS: readonly ExportColumnSpec[] = [
  { key: 'rowNumber', header: 'Row #', type: 'number', widthWeight: 0.7, excelWidth: 10, align: 'right' },
  { key: 'accountNumberMasked', header: 'Account Number (Masked)', type: 'string', widthWeight: 1.5, excelWidth: 20 },
  { key: 'accountName', header: 'Account Name', type: 'string', widthWeight: 2.1, excelWidth: 28 },
  { key: 'bankName', header: 'Bank Name', type: 'string', widthWeight: 1.9, excelWidth: 26 },
  { key: 'bankCode', header: 'Bank Code', type: 'string', widthWeight: 0.9, excelWidth: 12 },
  { key: 'overallStatus', header: 'Validation Status', type: 'string', widthWeight: 1.4, excelWidth: 20 },
  { key: 'verificationStatus', header: 'Bank Verification', type: 'string', widthWeight: 1.5, excelWidth: 22 },
  { key: 'verifiedAccountName', header: 'Verified Name', type: 'string', widthWeight: 2.0, excelWidth: 28 },
  { key: 'failureReason', header: 'Failure Reason', type: 'string', widthWeight: 2.4, excelWidth: 34 },
  { key: 'correctionStatus', header: 'Correction Status', type: 'string', widthWeight: 1.4, excelWidth: 22 },
  { key: 'lastValidatedAt', header: 'Validated At', type: 'date', widthWeight: 1.6, excelWidth: 22 },
];

const COLLECT_FORM_RECORDS_COLUMNS: readonly ExportColumnSpec[] = [
  { key: 'recordCode', header: 'Record Code', type: 'string', widthWeight: 1.4, excelWidth: 20 },
  { key: 'rowType', header: 'Row Type', type: 'string', widthWeight: 1.0, excelWidth: 15 },
  { key: 'entryKey', header: 'Entry Key', type: 'string', widthWeight: 1.3, excelWidth: 20 },
  { key: 'parentEntryKey', header: 'Parent Entry Key', type: 'string', widthWeight: 1.3, excelWidth: 20 },
  { key: 'groupPath', header: 'Repeat Path', type: 'string', widthWeight: 1.3, excelWidth: 22 },
  { key: 'repeatIndex', header: 'Repeat #', type: 'number', widthWeight: 0.7, excelWidth: 10, align: 'right' },
  { key: 'formCode', header: 'Form Code', type: 'string', widthWeight: 1.2, excelWidth: 18 },
  { key: 'formTitle', header: 'Form Title', type: 'string', widthWeight: 1.8, excelWidth: 24 },
  { key: 'title', header: 'Record Title', type: 'string', widthWeight: 1.8, excelWidth: 26 },
  { key: 'collectorEmail', header: 'Collector', type: 'string', widthWeight: 1.6, excelWidth: 24 },
  { key: 'approvalStatus', header: 'Approval', type: 'string', widthWeight: 1.2, excelWidth: 18 },
  { key: 'gpsSummary', header: 'GPS', type: 'string', widthWeight: 1.3, excelWidth: 22 },
  { key: 'answersText', header: 'Answers', type: 'string', widthWeight: 3.0, excelWidth: 48 },
  { key: 'syncedAt', header: 'Synced At', type: 'date', widthWeight: 1.4, excelWidth: 22 },
];

const ATTENDANCE_REPORT_COLUMNS: readonly ExportColumnSpec[] = [
  { key: 'attendanceRef', header: 'Reference', type: 'string', widthWeight: 1.4, excelWidth: 22 },
  { key: 'userDisplayName', header: 'User Name', type: 'string', widthWeight: 1.5, excelWidth: 24 },
  { key: 'userAssignedUid', header: 'UID', type: 'string', widthWeight: 1.2, excelWidth: 18 },
  { key: 'organizationName', header: 'Organization', type: 'string', widthWeight: 1.5, excelWidth: 24 },
  { key: 'clockInLga', header: 'Assigned LGA', type: 'string', widthWeight: 1.4, excelWidth: 22 },
  { key: 'clockInState', header: 'State', type: 'string', widthWeight: 1.1, excelWidth: 16 },
  { key: 'clockInAt', header: 'Clock In', type: 'date', widthWeight: 1.5, excelWidth: 22 },
  { key: 'clockOutAt', header: 'Clock Out', type: 'date', widthWeight: 1.5, excelWidth: 22 },
  { key: 'workedDuration', header: 'Total Duration', type: 'string', widthWeight: 1.1, excelWidth: 16 },
  { key: 'clockInGpsStatus', header: 'Clock-In GPS', type: 'string', widthWeight: 1.3, excelWidth: 20 },
  { key: 'clockOutGpsStatus', header: 'Clock-Out GPS', type: 'string', widthWeight: 1.3, excelWidth: 20 },
  { key: 'status', header: 'Session Status', type: 'string', widthWeight: 1.2, excelWidth: 18 },
  { key: 'overrideStatus', header: 'Override Status', type: 'string', widthWeight: 1.6, excelWidth: 26 },
];

function parseDateFilter(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const APPROVED_STATUS_LIST = [
  'APPROVED',
  'FORWARDING',
  'FORWARDED',
  'FORWARD_FAILED',
];

async function* streamApprovedSubmissionRows(
  organizationId: number,
  filters: Record<string, unknown>,
): AsyncGenerator<Record<string, unknown>, void, void> {
  const statusFilter =
    typeof filters.status === 'string' && filters.status.trim()
      ? [filters.status.trim()]
      : APPROVED_STATUS_LIST;
  const fromDate = parseDateFilter(filters.fromDate);
  const toDate = parseDateFilter(filters.toDate);
  const batchSize = 250;
  let lastId = 0;

  while (true) {
    const conditions = [
      eq(submissions.organizationId, organizationId),
      inArray(submissions.status, statusFilter),
      sqlGTId(lastId),
    ];
    if (fromDate) {
      conditions.push(gte(submissions.createdAt, fromDate));
    }
    if (toDate) {
      conditions.push(lte(submissions.createdAt, toDate));
    }

    const batch = await db
      .select({
        id: submissions.id,
        title: submissions.title,
        sourceModuleId: submissions.sourceModuleId,
        submissionType: submissions.submissionType,
        status: submissions.status,
        currentVersion: submissions.currentVersion,
        submittedByEmail: users.email,
        decidedAt: submissions.decidedAt,
        forwardedAt: submissions.forwardedAt,
        centralReceiptId: centralServerAcknowledgements.centralReceiptId,
      })
      .from(submissions)
      .leftJoin(users, eq(submissions.submittedByUserId, users.id))
      .leftJoin(
        centralServerAcknowledgements,
        eq(centralServerAcknowledgements.submissionId, submissions.id),
      )
      .where(and(...conditions))
      .orderBy(asc(submissions.id))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      lastId = row.id;
      yield {
        submissionId: row.id,
        title: row.title,
        sourceModuleId: row.sourceModuleId,
        submissionType: row.submissionType,
        status: row.status,
        currentVersion: row.currentVersion,
        submittedByEmail: row.submittedByEmail ?? 'unknown',
        approvedAt: row.decidedAt ?? null,
        forwardedAt: row.forwardedAt ?? null,
        centralReceiptId: row.centralReceiptId ?? null,
      };
    }

    if (batch.length < batchSize) {
      break;
    }
  }
}

async function queryCollectExportDataset(
  organizationId: number,
  filters: Record<string, unknown>,
) {
  const formId = Number(filters.formId);
  const collectorUserId = Number(filters.collectorUserId);
  const fromDate = parseDateFilter(filters.fromDate);
  const toDate = parseDateFilter(filters.toDate);
  const recordIds = Array.isArray(filters.recordIds)
    ? filters.recordIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];

  const conditions = [eq(collectRecords.organizationId, organizationId)];
  if (Number.isInteger(formId) && formId > 0) {
    conditions.push(eq(collectRecords.formId, formId));
  }
  if (Number.isInteger(collectorUserId) && collectorUserId > 0) {
    conditions.push(eq(collectRecords.collectorUserId, collectorUserId));
  }
  if (recordIds.length > 0) {
    conditions.push(inArray(collectRecords.id, recordIds));
  }
  if (fromDate) {
    conditions.push(gte(collectRecords.createdAt, fromDate));
  }
  if (toDate) {
    conditions.push(lte(collectRecords.createdAt, toDate));
  }

  const rows = await db
    .select({
      rec: collectRecords,
      formCode: collectForms.formCode,
      formTitle: collectForms.title,
      collectorEmail: users.email,
      liveSubStatus: submissions.status,
    })
    .from(collectRecords)
    .leftJoin(collectForms, eq(collectRecords.formId, collectForms.id))
    .leftJoin(users, eq(collectRecords.collectorUserId, users.id))
    .leftJoin(submissions, eq(collectRecords.linkedSubmissionId, submissions.id))
    .where(and(...conditions))
    .orderBy(desc(collectRecords.createdAt), desc(collectRecords.id))
    .limit(5000);

  if (rows.length === 0) {
    return { records: [], repeatEntries: [] };
  }

  const recIds = rows.map((r) => r.rec.id);
  const repeats = await db
    .select()
    .from(collectRepeatEntries)
    .where(
      and(
        eq(collectRepeatEntries.organizationId, organizationId),
        inArray(collectRepeatEntries.recordId, recIds),
      ),
    )
    .orderBy(
      asc(collectRepeatEntries.recordId),
      asc(collectRepeatEntries.depth),
      asc(collectRepeatEntries.repeatIndex),
      asc(collectRepeatEntries.id),
    );

  return { records: rows, repeatEntries: repeats };
}

function summarizeAnswersMap(ans: Record<string, unknown>): string {
  const entries = Object.entries(ans);
  if (entries.length === 0) return '—';
  return entries
    .map(([k, v]) =>
      `${k}: ${Array.isArray(v) ? v.join('|') : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '')}`,
    )
    .join('; ');
}

async function loadFormDynamicRootColumns(
  organizationId: number,
  filters: Record<string, unknown>,
  records: ReadonlyArray<{ rec: typeof collectRecords.$inferSelect }>,
): Promise<Array<{ name: string; header: string; isNumeric: boolean }>> {
  const result: Array<{ name: string; header: string; isNumeric: boolean }> = [];
  const seen = new Set<string>();
  const formId = Number(filters.formId);

  if (Number.isInteger(formId) && formId > 0) {
    const [formRow] = await db
      .select({ latestVersionId: collectForms.latestVersionId })
      .from(collectForms)
      .where(
        and(
          eq(collectForms.organizationId, organizationId),
          eq(collectForms.id, formId),
        ),
      )
      .limit(1);

    if (formRow?.latestVersionId) {
      const [verRow] = await db
        .select({ schemaJson: collectFormVersions.schemaJson })
        .from(collectFormVersions)
        .where(eq(collectFormVersions.id, formRow.latestVersionId))
        .limit(1);

      if (verRow?.schemaJson) {
        const flatCols = extractFlatFormColumns(verRow.schemaJson).filter(
          (c) => c.groupPath === null,
        );
        for (const col of flatCols) {
          if (!seen.has(col.name)) {
            seen.add(col.name);
            result.push({
              name: col.name,
              header: col.sectionLabel
                ? `${col.sectionLabel} - ${col.label}`
                : col.label,
              isNumeric:
                col.type === 'number' ||
                col.type === 'decimal' ||
                col.type === 'calculation',
            });
          }
        }
      }
    }
  }

  for (const r of records) {
    for (const k of Object.keys(r.rec.rootAnswers ?? {})) {
      if (!seen.has(k) && result.length < 80) {
        seen.add(k);
        result.push({ name: k, header: k, isNumeric: false });
      }
    }
  }

  return result;
}

async function* streamCollectFormRecordRows(
  organizationId: number,
  filters: Record<string, unknown>,
): AsyncGenerator<Record<string, unknown>, void, void> {
  const { records, repeatEntries } = await queryCollectExportDataset(
    organizationId,
    filters,
  );
  if (records.length === 0 && filters.failOnEmpty === true) {
    throw new NotFoundError('No M2 Collect records matched the export filters.');
  }

  for (const row of records) {
    const gpsSummary =
      row.rec.gpsLatitude !== null && row.rec.gpsLongitude !== null
        ? `${row.rec.gpsLatitude.toFixed(5)}, ${row.rec.gpsLongitude.toFixed(5)}`
        : row.rec.gpsStatus;

    const baseObj: Record<string, unknown> = {
      recordCode: row.rec.recordCode,
      rowType: 'RECORD',
      entryKey: 'ROOT',
      parentEntryKey: '',
      groupPath: '',
      repeatIndex: 0,
      formCode: row.formCode ?? '—',
      formTitle: row.formTitle ?? '—',
      title: row.rec.title,
      collectorEmail: row.collectorEmail ?? 'unknown',
      approvalStatus: row.liveSubStatus ?? row.rec.approvalStatusSnapshot,
      gpsSummary,
      answersText: summarizeAnswersMap(row.rec.rootAnswers),
      syncedAt: row.rec.syncedAt,
    };
    for (const [k, v] of Object.entries(row.rec.rootAnswers ?? {})) {
      baseObj[`ans_${k}`] = Array.isArray(v)
        ? v.join('; ')
        : v !== null && typeof v === 'object'
          ? JSON.stringify(v)
          : (v ?? '');
    }
    yield baseObj;

    const children = repeatEntries.filter((re) => re.recordId === row.rec.id);
    for (const child of children) {
      yield {
        recordCode: row.rec.recordCode,
        rowType: 'REPEAT_ENTRY',
        entryKey: child.entryKey,
        parentEntryKey: child.parentEntryKey ?? 'ROOT',
        groupPath: child.groupPath,
        repeatIndex: child.repeatIndex + 1,
        formCode: row.formCode ?? '—',
        formTitle: row.formTitle ?? '—',
        title: `${row.rec.title} › ${child.groupLabel} #${child.repeatIndex + 1}`,
        collectorEmail: row.collectorEmail ?? 'unknown',
        approvalStatus: row.liveSubStatus ?? row.rec.approvalStatusSnapshot,
        gpsSummary: '—',
        answersText: summarizeAnswersMap(child.answers),
        syncedAt: row.rec.syncedAt,
      };
    }
  }
}

import { gt } from 'drizzle-orm';
function sqlGTId(lastId: number) {
  return gt(submissions.id, lastId);
}

async function* streamOrganizationReportRows(
  organizationId: number,
  filters: Record<string, unknown>,
): AsyncGenerator<Record<string, unknown>, void, void> {
  const fromDate = parseDateFilter(filters.fromDate);
  const toDate = parseDateFilter(filters.toDate);
  const batchSize = 250;
  let lastId = 0;

  while (true) {
    const conditions = [
      eq(organizationAuditEvents.organizationId, organizationId),
      gt(organizationAuditEvents.id, lastId),
    ];
    if (fromDate) {
      conditions.push(gte(organizationAuditEvents.createdAt, fromDate));
    }
    if (toDate) {
      conditions.push(lte(organizationAuditEvents.createdAt, toDate));
    }

    const batch = await db
      .select({
        id: organizationAuditEvents.id,
        createdAt: organizationAuditEvents.createdAt,
        action: organizationAuditEvents.action,
        result: organizationAuditEvents.result,
        targetType: organizationAuditEvents.targetType,
        targetId: organizationAuditEvents.targetId,
        actorEmail: users.email,
      })
      .from(organizationAuditEvents)
      .leftJoin(users, eq(organizationAuditEvents.actorUserId, users.id))
      .where(and(...conditions))
      .orderBy(asc(organizationAuditEvents.id))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      lastId = row.id;
      yield {
        eventId: row.id,
        createdAt: row.createdAt,
        action: row.action,
        result: row.result,
        targetType: row.targetType,
        targetId: row.targetId ?? '—',
        actorEmail: row.actorEmail ?? 'system',
      };
    }

    if (batch.length < batchSize) {
      break;
    }
  }
}

async function* streamModuleSubmissionRows(
  organizationId: number,
  moduleId: 'm2-validation' | 'm2-collect' | 'm2-analysis',
  filters: Record<string, unknown>,
): AsyncGenerator<Record<string, unknown>, void, void> {
  const fromDate = parseDateFilter(filters.fromDate);
  const toDate = parseDateFilter(filters.toDate);
  const batchSize = 250;
  let lastId = 0;
  let yieldedAny = false;

  while (true) {
    const conditions = [
      eq(submissions.organizationId, organizationId),
      eq(submissions.sourceModuleId, moduleId),
      gt(submissions.id, lastId),
    ];
    if (fromDate) {
      conditions.push(gte(submissions.createdAt, fromDate));
    }
    if (toDate) {
      conditions.push(lte(submissions.createdAt, toDate));
    }

    const batch = await db
      .select({
        id: submissions.id,
        title: submissions.title,
        sourceRecordRef: submissions.sourceRecordRef,
        status: submissions.status,
        currentVersion: submissions.currentVersion,
        createdAt: submissions.createdAt,
        snapshotSha256: submissionVersions.snapshotSha256,
      })
      .from(submissions)
      .leftJoin(
        submissionVersions,
        and(
          eq(submissionVersions.submissionId, submissions.id),
          eq(submissionVersions.versionNumber, submissions.currentVersion),
        ),
      )
      .where(and(...conditions))
      .orderBy(asc(submissions.id))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      lastId = row.id;
      yieldedAny = true;
      yield {
        submissionId: row.id,
        title: row.title,
        sourceRecordRef: row.sourceRecordRef ?? `SUB-${row.id}`,
        status: row.status,
        currentVersion: row.currentVersion,
        snapshotSha256: row.snapshotSha256 ?? '—',
        createdAt: row.createdAt,
      };
    }

    if (batch.length < batchSize) {
      break;
    }
  }

  if (!yieldedAny) {
    throw new NotFoundError(
      `No records exist in ${moduleId} for this organization yet.`,
    );
  }
}

async function* streamValidationJobRecordRows(
  organizationId: number,
  filters: Record<string, unknown>,
): AsyncGenerator<Record<string, unknown>, void, void> {
  const jobId = Number(filters.validationJobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    throw new ValidationError(
      'filters.validationJobId must be a valid positive integer.',
    );
  }

  const [job] = await db
    .select({ id: validationJobs.id })
    .from(validationJobs)
    .where(
      and(
        eq(validationJobs.id, jobId),
        eq(validationJobs.organizationId, organizationId),
      ),
    )
    .limit(1);

  if (!job) {
    throw new NotFoundError(
      'Validation job was not found in this organization.',
    );
  }

  const statusFilter =
    typeof filters.status === 'string' && filters.status.trim()
      ? filters.status.trim()
      : 'ALL';

  const batchSize = 500;
  let lastId = 0;

  while (true) {
    const conditions = [
      eq(validationRecords.organizationId, organizationId),
      eq(validationRecords.validationJobId, jobId),
      gt(validationRecords.id, lastId),
    ];

    if (statusFilter === 'FAILED_OR_UNAVAILABLE') {
      conditions.push(
        inArray(validationRecords.overallStatus, [
          'FAILED',
          'VERIFICATION_UNAVAILABLE',
        ]),
      );
    } else if (statusFilter !== 'ALL') {
      conditions.push(eq(validationRecords.overallStatus, statusFilter));
    }

    const batch = await db
      .select()
      .from(validationRecords)
      .where(and(...conditions))
      .orderBy(asc(validationRecords.id))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      lastId = row.id;
      yield {
        rowNumber: row.rowNumber,
        accountNumberMasked: row.currentAccountNumberMasked,
        accountName: row.currentAccountName,
        bankName: row.currentBankName,
        bankCode: row.currentBankCode ?? '—',
        overallStatus: row.overallStatus,
        verificationStatus: row.verificationStatus,
        verifiedAccountName: row.verifiedAccountName ?? '—',
        failureReason: row.failureReason ?? '—',
        correctionStatus: row.correctionStatus,
        lastValidatedAt: row.lastValidatedAt ?? null,
      };
    }

    if (batch.length < batchSize) {
      break;
    }
  }
}

export const EXPORT_DATASET_ADAPTERS: readonly ExportDatasetAdapter[] = [
  {
    sourceModuleId: 'm2-approval',
    resourceType: 'approved_submissions',
    columns: APPROVED_SUBMISSIONS_COLUMNS,
    async getSummary(organizationId) {
      const rows = await db
        .select({ status: submissions.status })
        .from(submissions)
        .where(
          and(
            eq(submissions.organizationId, organizationId),
            inArray(submissions.status, APPROVED_STATUS_LIST),
          ),
        );
      const forwardedCount = rows.filter((r) => r.status === 'FORWARDED').length;
      const failedCount = rows.filter((r) => r.status === 'FORWARD_FAILED').length;
      return [
        { label: 'Approved Records', value: String(rows.length) },
        { label: 'Forwarded', value: String(forwardedCount) },
        { label: 'Forward Failed', value: String(failedCount) },
      ];
    },
    streamRows: streamApprovedSubmissionRows,
  },
  {
    sourceModuleId: 'm2-storage',
    resourceType: 'organization_reports',
    columns: ORGANIZATION_REPORTS_COLUMNS,
    async getSummary(organizationId) {
      const files = await db
        .select({ status: storedFiles.status, sizeBytes: storedFiles.sizeBytes })
        .from(storedFiles)
        .where(eq(storedFiles.organizationId, organizationId));
      const activeCount = files.filter((f) => f.status === 'ACTIVE').length;
      const totalMb =
        Math.round(
          (files.reduce((acc, f) => acc + Number(f.sizeBytes), 0) / (1024 * 1024)) *
            100,
        ) / 100;
      return [
        { label: 'Active Files', value: String(activeCount) },
        { label: 'Total Tracked MB', value: `${totalMb} MB` },
      ];
    },
    streamRows: streamOrganizationReportRows,
  },
  {
    sourceModuleId: 'm2-validation',
    resourceType: 'validation_datasets',
    columns: FUTURE_MODULE_DATASET_COLUMNS,
    async getSummary() {
      return [{ label: 'Source Module', value: 'M2 Validation' }];
    },
    streamRows: (organizationId, filters) =>
      streamModuleSubmissionRows(organizationId, 'm2-validation', filters),
  },
  {
    sourceModuleId: 'm2-validation',
    resourceType: 'validation_job_records',
    columns: VALIDATION_JOB_RECORDS_COLUMNS,
    async getSummary(organizationId, filters) {
      const jobId = Number(filters.validationJobId);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        return [{ label: 'Source Module', value: 'M2 Validation' }];
      }
      const [job] = await db
        .select()
        .from(validationJobs)
        .where(
          and(
            eq(validationJobs.id, jobId),
            eq(validationJobs.organizationId, organizationId),
          ),
        )
        .limit(1);
      if (!job) {
        return [{ label: 'Source Module', value: 'M2 Validation' }];
      }
      return [
        { label: 'Job Code', value: job.jobCode },
        { label: 'Provider Mode', value: job.providerMode },
        { label: 'Total', value: String(job.totalRecords) },
        { label: 'Valid', value: String(job.validCount) },
        { label: 'Failed', value: String(job.failedCount) },
        { label: 'Unavailable', value: String(job.unavailableCount) },
      ];
    },
    streamRows: streamValidationJobRecordRows,
  },
  {
    sourceModuleId: 'm2-collect',
    resourceType: 'collect_records',
    columns: FUTURE_MODULE_DATASET_COLUMNS,
    async getSummary() {
      return [{ label: 'Source Module', value: 'M2 Collect' }];
    },
    streamRows: (organizationId, filters) =>
      streamModuleSubmissionRows(organizationId, 'm2-collect', filters),
  },
  {
    sourceModuleId: 'm2-collect',
    resourceType: 'collect_form_records',
    columns: COLLECT_FORM_RECORDS_COLUMNS,
    async getSummary(organizationId, filters) {
      const { records, repeatEntries } = await queryCollectExportDataset(
        organizationId,
        filters,
      );
      const approvedCount = records.filter((r) =>
        ['APPROVED', 'FORWARDING', 'FORWARDED'].includes(
          r.liveSubStatus ?? r.rec.approvalStatusSnapshot,
        ),
      ).length;
      return [
        { label: 'Records', value: String(records.length) },
        { label: 'Repeat Entries', value: String(repeatEntries.length) },
        { label: 'Approved', value: String(approvedCount) },
      ];
    },
    streamRows: streamCollectFormRecordRows,
  },
  {
    sourceModuleId: 'm2-analysis',
    resourceType: 'analysis_summaries',
    columns: FUTURE_MODULE_DATASET_COLUMNS,
    async getSummary() {
      return [{ label: 'Source Module', value: 'M2 Analysis' }];
    },
    streamRows: (organizationId, filters) =>
      streamModuleSubmissionRows(organizationId, 'm2-analysis', filters),
  },
  {
    sourceModuleId: 'm2-analysis',
    resourceType: 'analysis_pivot_report',
    columns: FUTURE_MODULE_DATASET_COLUMNS,
    async getSummary() {
      return [{ label: 'Source Module', value: 'M2 Analysis Engine' }];
    },
    async *streamRows() {
      // Handled dynamically by analysis_pivot_report execution builder
    },
  },
  {
    sourceModuleId: 'm2-reporting',
    resourceType: 'unified_report',
    columns: FUTURE_MODULE_DATASET_COLUMNS,
    async getSummary() {
      return [{ label: 'Source Module', value: 'M2 Analysis Engine' }];
    },
    async *streamRows() {
      // Handled dynamically by unified_report execution builder
    },
  },
  {
    sourceModuleId: 'm2-attendance-gps',
    resourceType: 'attendance_report',
    columns: ATTENDANCE_REPORT_COLUMNS,
    async getSummary(organizationId, filters) {
      const history = await queryAttendanceHistory({
        organizationId,
        requesterUserId: Number(filters.actorUserId ?? 0),
        requesterEffectiveRole:
          (filters.actorRole as PlatformRole | undefined) ?? 'org_admin',
        fromDate:
          typeof filters.fromDate === 'string' && filters.fromDate
            ? filters.fromDate
            : undefined,
        toDate:
          typeof filters.toDate === 'string' && filters.toDate
            ? filters.toDate
            : undefined,
        filterOrganizationId: filters.filterOrganizationId
          ? Number(filters.filterOrganizationId)
          : undefined,
        filterUserId: filters.filterUserId
          ? Number(filters.filterUserId)
          : undefined,
        lgaCode:
          typeof filters.lgaCode === 'string' && filters.lgaCode
            ? filters.lgaCode
            : undefined,
        status:
          typeof filters.status === 'string' && filters.status
            ? filters.status
            : undefined,
        page: 1,
        limit: 200,
      });

      const completedCount = history.items.filter(
        (i) => i.status === 'CLOCKED_OUT',
      ).length;
      const overrideCount = history.items.filter(
        (i) => i.overrideApplied,
      ).length;
      return [
        { label: 'Total Records', value: String(history.total) },
        { label: 'Clocked Out', value: String(completedCount) },
        { label: 'Overrides', value: String(overrideCount) },
      ];
    },
    async *streamRows(organizationId, filters) {
      const history = await queryAttendanceHistory({
        organizationId,
        requesterUserId: Number(filters.actorUserId ?? 0),
        requesterEffectiveRole:
          (filters.actorRole as PlatformRole | undefined) ?? 'org_admin',
        fromDate:
          typeof filters.fromDate === 'string' && filters.fromDate
            ? filters.fromDate
            : undefined,
        toDate:
          typeof filters.toDate === 'string' && filters.toDate
            ? filters.toDate
            : undefined,
        filterOrganizationId: filters.filterOrganizationId
          ? Number(filters.filterOrganizationId)
          : undefined,
        filterUserId: filters.filterUserId
          ? Number(filters.filterUserId)
          : undefined,
        lgaCode:
          typeof filters.lgaCode === 'string' && filters.lgaCode
            ? filters.lgaCode
            : undefined,
        status:
          typeof filters.status === 'string' && filters.status
            ? filters.status
            : undefined,
        page: 1,
        limit: 5000,
      });

      for (const row of history.items) {
        yield {
          attendanceRef: row.attendanceRef,
          userDisplayName: row.userDisplayName || row.userEmail || 'Personnel',
          userAssignedUid: row.userAssignedUid ?? '—',
          organizationName: row.organizationName ?? `Org #${row.organizationId}`,
          clockInLga: row.clockInLga,
          clockInState: row.clockInState ?? '—',
          clockInAt: row.clockInAt,
          clockOutAt: row.clockOutAt ?? null,
          workedDuration:
            row.status === 'CLOCKED_IN'
              ? 'In Progress'
              : formatHmsDuration(row.workedSeconds),
          clockInGpsStatus: row.clockInGpsStatus,
          clockOutGpsStatus: row.clockOutGpsStatus,
          status: row.operationalStatus,
          overrideStatus: row.overrideApplied
            ? `OVERRIDE (${row.overrideReason ?? 'Admin'})`
            : 'Standard',
        };
      }
    },
  },
];

export function resolveExportAdapter(
  sourceModuleId: ExportSourceModuleId,
  resourceType: ExportResourceType,
): ExportDatasetAdapter {
  const match = EXPORT_DATASET_ADAPTERS.find(
    (a) => a.sourceModuleId === sourceModuleId && a.resourceType === resourceType,
  );
  if (!match) {
    throw new ValidationError(
      `Unsupported export source "${sourceModuleId}:${resourceType}".`,
    );
  }
  return match;
}

function escapeCsvField(val: unknown): string {
  if (val === null || val === undefined) {
    return '';
  }
  let text: string;
  if (val instanceof Date) {
    text = val.toISOString();
  } else if (typeof val === 'object') {
    text = JSON.stringify(val);
  } else {
    text = String(val);
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export async function generateStreamingExportObject(input: {
  organizationId: number;
  exportCode: string;
  sourceModuleId: ExportSourceModuleId;
  resourceType: ExportResourceType;
  format: 'xlsx' | 'csv' | 'pdf';
  title: string;
  filters: Record<string, unknown>;
  formattingOptions: PdfFormattingOptions;
  requestedByEmail?: string | null;
  targetObjectKey: string;
  storageProvider: StorageProvider;
}): Promise<{
  stored: StoredObjectResult;
  rowCount: number;
  mimeType: string;
  extension: string;
  safeFileName: string;
}> {
  const adapter = resolveExportAdapter(input.sourceModuleId, input.resourceType);

  const [org] = await db
    .select({ name: organizations.name, code: organizations.code })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new NotFoundError('Organization was not found for export.');
  }

  const safeBase = input.exportCode.toLowerCase();

  if (input.resourceType === 'analysis_pivot_report') {
    const f = input.filters ?? {};
    const sourceType = f.sourceType as AnalysisSourceType;
    const sourceId = String(f.sourceId ?? '');
    const pivotConfig = f.pivotConfig as AnalysisPivotConfig;
    const filterConfig = (f.filterConfig ?? { rules: [] }) as AnalysisFilterConfig;
    const chartConfig = (f.chartConfig ?? {
      chartType: 'bar',
      title: input.title,
      showLegend: true,
      showDataLabels: false,
    }) as AnalysisChartConfig;
    const actorUserId = Number(f.actorUserId ?? 0);
    const actorRole = String(f.actorRole ?? 'org_admin');

    const dataset = await loadAnalysisDataset({
      organizationId: input.organizationId,
      actorUserId,
      actorRole,
      sourceType,
      sourceId,
      approvedOnly: filterConfig.approvedOnly,
    });

    const executed: Omit<AnalysisExecutionResult, 'cached' | 'executionMs'> =
      executeAnalysisEngine({
        source: dataset.source,
        fields: dataset.fields,
        rows: dataset.rows,
        pivotConfig,
        filterConfig,
        chartConfig,
        page: 1,
        pageSize: 5000,
      });

    const dynamicCols: ExportColumnSpec[] = [];
    for (const rf of executed.pivot.rowFields) {
      dynamicCols.push({
        key: `row__${rf.key}`,
        header: rf.label,
        type: 'string',
        widthWeight: 1.8,
        excelWidth: 24,
        align: 'left',
      });
    }

    const showColSplit =
      executed.pivot.columnKeys.length > 1 ||
      (executed.pivot.columnKeys.length === 1 &&
        executed.pivot.columnKeys[0] !== 'All');

    if (showColSplit) {
      for (const colKey of executed.pivot.columnKeys.slice(0, 18)) {
        for (const vh of executed.pivot.valueHeaders) {
          dynamicCols.push({
            key: `cell__${colKey}__${vh.id}`,
            header: `${colKey} · ${vh.label}`,
            type: 'number',
            widthWeight: 1.2,
            excelWidth: 18,
            align: 'right',
          });
        }
      }
    }

    for (const vh of executed.pivot.valueHeaders) {
      dynamicCols.push({
        key: `total__${vh.id}`,
        header: showColSplit ? `Total · ${vh.label}` : vh.label,
        type: 'number',
        widthWeight: 1.3,
        excelWidth: 18,
        align: 'right',
      });
    }

    const exportRows: Record<string, unknown>[] = executed.pivot.rows.map(
      (pr) => {
        const obj: Record<string, unknown> = {};
        for (const rf of executed.pivot.rowFields) {
          obj[`row__${rf.key}`] = pr.rowValues[rf.key] ?? '—';
        }
        if (showColSplit) {
          for (const colKey of executed.pivot.columnKeys.slice(0, 18)) {
            for (const vh of executed.pivot.valueHeaders) {
              obj[`cell__${colKey}__${vh.id}`] =
                pr.cells[colKey]?.[vh.id] ?? '';
            }
          }
        }
        for (const vh of executed.pivot.valueHeaders) {
          obj[`total__${vh.id}`] = pr.rowTotals[vh.id] ?? '';
        }
        return obj;
      },
    );

    const grandRow: Record<string, unknown> = {};
    executed.pivot.rowFields.forEach((rf, idx) => {
      grandRow[`row__${rf.key}`] = idx === 0 ? 'GRAND TOTAL' : '';
    });
    if (showColSplit) {
      for (const colKey of executed.pivot.columnKeys.slice(0, 18)) {
        for (const vh of executed.pivot.valueHeaders) {
          grandRow[`cell__${colKey}__${vh.id}`] =
            executed.pivot.columnTotals[colKey]?.[vh.id] ?? '';
        }
      }
    }
    for (const vh of executed.pivot.valueHeaders) {
      grandRow[`total__${vh.id}`] = executed.pivot.grandTotals[vh.id] ?? '';
    }
    exportRows.push(grandRow);

    if (input.format === 'csv') {
      const pass = new PassThrough();
      const uploadPromise = input.storageProvider.putObjectFromStream(
        input.targetObjectKey,
        pass,
        'text/csv',
      );
      pass.write(
        dynamicCols.map((c) => escapeCsvField(c.header)).join(',') + '\n',
      );
      for (const r of exportRows) {
        pass.write(
          dynamicCols.map((c) => escapeCsvField(r[c.key])).join(',') + '\n',
        );
      }
      pass.end();
      const stored = await uploadPromise;
      return {
        stored,
        rowCount: executed.pivot.rows.length,
        mimeType: 'text/csv',
        extension: 'csv',
        safeFileName: `${safeBase}.csv`,
      };
    }

    if (input.format === 'xlsx') {
      const pass = new PassThrough();
      const mimeType =
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const uploadPromise = input.storageProvider.putObjectFromStream(
        input.targetObjectKey,
        pass,
        mimeType,
      );
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: pass,
        useStyles: true,
        useSharedStrings: false,
      });
      workbook.creator = 'M2 Report';
      workbook.created = new Date();

      try {
        const infoSheet = workbook.addWorksheet('Report_Info');
        infoSheet.columns = [
          { header: 'Property', key: 'prop', width: 28 },
          { header: 'Value', key: 'val', width: 64 },
        ];
        infoSheet.getRow(1).font = { bold: true };
        infoSheet.getRow(1).commit();
        const infoRows = [
          ['Report Title', input.title],
          ['Organization', `${org.name} (${org.code})`],
          ['Dataset Name', executed.source.datasetName],
          ['Data Source', executed.source.formOrSourceName],
          ['Dataset Version', executed.source.dataVersion],
          ['Generated At (UTC)', new Date().toISOString()],
          [
            'Applied Filters',
            executed.appliedFiltersSummary.length > 0
              ? executed.appliedFiltersSummary.join(' | ')
              : 'None (All Records)',
          ],
          ['Total Source Records', executed.summary.totalSourceRows],
          ['Filtered Records', executed.summary.filteredRows],
          ['Unique Records', executed.summary.uniqueRecords],
        ];
        for (const [prop, val] of infoRows) {
          infoSheet.addRow({ prop, val }).commit();
        }
        for (const ns of executed.summary.numericStats) {
          infoSheet
            .addRow({
              prop: `Numeric Summary · ${ns.label}`,
              val: `Sum: ${ns.sum} | Avg: ${ns.average} | Min: ${ns.min} | Max: ${ns.max} (n=${ns.count})`,
            })
            .commit();
        }
        await infoSheet.commit();

        const pivotSheet = workbook.addWorksheet('Pivot_Table');
        pivotSheet.columns = dynamicCols.map((c) => ({
          header: c.header,
          key: c.key,
          width: c.excelWidth,
        }));
        pivotSheet.getRow(1).font = { bold: true };
        pivotSheet.getRow(1).commit();
        for (const r of exportRows) {
          pivotSheet.addRow(r).commit();
        }
        await pivotSheet.commit();

        if (executed.chart.categories.length > 0) {
          const chartSheet = workbook.addWorksheet('Chart_Summary');
          chartSheet.columns = [
            { header: 'Category', key: 'category', width: 32 },
            ...executed.chart.series.map((s) => ({
              header: s.name,
              key: s.id,
              width: 20,
            })),
          ];
          chartSheet.getRow(1).font = { bold: true };
          chartSheet.getRow(1).commit();
          executed.chart.categories.forEach((cat, idx) => {
            const cRow: Record<string, unknown> = { category: cat };
            for (const s of executed.chart.series) {
              cRow[s.id] = s.data[idx] ?? 0;
            }
            chartSheet.addRow(cRow).commit();
          });
          await chartSheet.commit();
        }

        await workbook.commit();
        const stored = await uploadPromise;
        return {
          stored,
          rowCount: executed.pivot.rows.length,
          mimeType,
          extension: 'xlsx',
          safeFileName: `${safeBase}.xlsx`,
        };
      } catch (err) {
        pass.destroy(err instanceof Error ? err : new Error(String(err)));
        await uploadPromise.catch(() => undefined);
        throw err;
      }
    }

    // PDF for analysis_pivot_report
    const summaryItems: PdfSummaryItem[] = [
      { label: 'Source Rows', value: String(executed.summary.totalSourceRows) },
      { label: 'Filtered Rows', value: String(executed.summary.filteredRows) },
      { label: 'Unique Records', value: String(executed.summary.uniqueRecords) },
      {
        label: 'Pivot Groups',
        value: String(executed.pivot.totalPivotRows),
      },
    ];
    const filtersLabel =
      executed.appliedFiltersSummary.length > 0
        ? `Filters: ${executed.appliedFiltersSummary.join(' • ')}`
        : 'Filters: None';
    const pdfCols: PdfColumnDefinition[] = dynamicCols
      .slice(0, 10)
      .map((c) => ({
        key: c.key,
        header: c.header,
        widthWeight: c.widthWeight,
        align: c.align,
      }));
    const pdfResult = await generateConfigurablePdfBuffer({
      organizationName: org.name,
      organizationCode: org.code,
      title: input.title,
      subtitle: `${executed.source.datasetName} (${executed.source.formOrSourceName}) | ${filtersLabel}`,
      generatedAt: new Date(),
      generatedByEmail: input.requestedByEmail,
      columns: pdfCols,
      rows: exportRows,
      summaryItems,
      formatting: {
        ...input.formattingOptions,
        orientation: input.formattingOptions.orientation ?? 'landscape',
      },
    });
    const buffer = await pdfResult.done;
    const stored = await input.storageProvider.putObjectFromBuffer(
      input.targetObjectKey,
      buffer,
      'application/pdf',
    );
    return {
      stored,
      rowCount: executed.pivot.rows.length,
      mimeType: 'application/pdf',
      extension: 'pdf',
      safeFileName: `${safeBase}.pdf`,
    };
  }

  if (input.resourceType === 'unified_report') {
    const f = input.filters ?? {};
    const reportFilters = (f.reportFilters ?? {
      category: 'validation_activities',
      preset: 'last_30_days',
    }) as ReportFilterInput;
    const actorUserId = Number(f.actorUserId ?? 0);
    const actorRole = String(f.actorRole ?? 'org_admin') as PlatformRole;
    const reportOrgId =
      f.reportOrganizationId === null || f.reportOrganizationId === undefined
        ? null
        : Number(f.reportOrganizationId);

    const dataset = await generateFullDatasetForExport({
      actorRole,
      actorUserId,
      organizationId: reportOrgId,
      filters: reportFilters,
    });

    if (f.failOnEmpty === true && dataset.rows.length === 0) {
      throw new NotFoundError('No matching report records found for export.');
    }

    if (input.format === 'csv') {
      const pass = new PassThrough();
      const uploadPromise = input.storageProvider.putObjectFromStream(
        input.targetObjectKey,
        pass,
        'text/csv',
      );
      pass.write(
        dataset.columns.map((c) => escapeCsvField(c.header)).join(',') + '\n',
      );
      for (const row of dataset.rows) {
        const line =
          dataset.columns.map((c) => escapeCsvField(row[c.key])).join(',') + '\n';
        if (!pass.write(line)) {
          await new Promise<void>((resolve) => pass.once('drain', resolve));
        }
      }
      pass.end();
      const stored = await uploadPromise;
      return {
        stored,
        rowCount: dataset.rows.length,
        mimeType: 'text/csv',
        extension: 'csv',
        safeFileName: `${safeBase}.csv`,
      };
    }

    if (input.format === 'xlsx') {
      const pass = new PassThrough();
      const mimeType =
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const uploadPromise = input.storageProvider.putObjectFromStream(
        input.targetObjectKey,
        pass,
        mimeType,
      );
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: pass,
        useStyles: true,
        useSharedStrings: false,
      });
      workbook.creator = 'M2 Report';
      workbook.created = new Date();

      try {
        const summarySheet = workbook.addWorksheet('Report_Summary');
        summarySheet.columns = [
          { header: 'Field', key: 'field', width: 28 },
          { header: 'Value', key: 'value', width: 64 },
        ];
        summarySheet.getRow(1).font = { bold: true };
        summarySheet.getRow(1).commit();
        const metaEntries: Array<[string, string]> = [
          ['Report Title', input.title],
          ['Report Category', dataset.categoryLabel],
          ['Organization / Scope', `${org.name} (${org.code}) · ${dataset.scopeLabel}`],
          ['Date Range', `${dataset.dateRangeLabel} (${dataset.timezone})`],
          ['Generated At (UTC)', new Date().toISOString()],
          [
            'Applied Filters',
            dataset.appliedFiltersSummary.length > 0
              ? dataset.appliedFiltersSummary.join(' | ')
              : 'None',
          ],
          ['Total Rows', String(dataset.rows.length)],
          ...dataset.summary.map((s): [string, string] => [
            `KPI · ${s.label}`,
            s.value,
          ]),
        ];
        for (const [field, value] of metaEntries) {
          summarySheet.addRow({ field, value }).commit();
        }
        await summarySheet.commit();

        const dataSheet = workbook.addWorksheet('Report_Data');
        dataSheet.columns =
          dataset.columns.length > 0
            ? dataset.columns.map((c) => ({
                header: c.header,
                key: c.key,
                width: c.excelWidth,
              }))
            : [{ header: 'Status', key: 'status', width: 32 }];
        dataSheet.getRow(1).font = { bold: true };
        dataSheet.getRow(1).commit();
        for (const r of dataset.rows) {
          const formatted: Record<string, unknown> = {};
          for (const col of dataset.columns) {
            const raw = r[col.key];
            if (col.type === 'number' && raw !== null && raw !== undefined) {
              formatted[col.key] = Number(raw);
            } else if (col.type === 'date' && raw) {
              formatted[col.key] = raw instanceof Date ? raw : new Date(String(raw));
            } else {
              formatted[col.key] = raw ?? '';
            }
          }
          dataSheet.addRow(formatted).commit();
        }
        await dataSheet.commit();

        if (dataset.chart.categories.length > 0 && dataset.chart.series.length > 0) {
          const chartSheet = workbook.addWorksheet('Chart_Summary');
          chartSheet.columns = [
            { header: 'Category', key: 'category', width: 32 },
            ...dataset.chart.series.map((s) => ({
              header: s.name,
              key: s.id,
              width: 20,
            })),
          ];
          chartSheet.getRow(1).font = { bold: true };
          chartSheet.getRow(1).commit();
          dataset.chart.categories.forEach((cat, idx) => {
            const cRow: Record<string, unknown> = { category: cat };
            for (const s of dataset.chart.series) {
              cRow[s.id] = s.data[idx] ?? 0;
            }
            chartSheet.addRow(cRow).commit();
          });
          await chartSheet.commit();
        }

        await workbook.commit();
        const stored = await uploadPromise;
        return {
          stored,
          rowCount: dataset.rows.length,
          mimeType,
          extension: 'xlsx',
          safeFileName: `${safeBase}.xlsx`,
        };
      } catch (err) {
        pass.destroy(err instanceof Error ? err : new Error(String(err)));
        await uploadPromise.catch(() => undefined);
        throw err;
      }
    }

    // PDF for unified_report
    const pdfCols: PdfColumnDefinition[] = dataset.columns
      .slice(0, 10)
      .map((c) => ({
        key: c.key,
        header: c.header,
        widthWeight: c.widthWeight,
        align: c.align,
      }));
    const pdfSummary: PdfSummaryItem[] = [
      ...dataset.summary.map((s) => ({ label: s.label, value: s.value })),
      { label: 'Exported Rows', value: String(dataset.rows.length) },
    ];
    const pdfResult = await generateConfigurablePdfBuffer({
      organizationName: org.name,
      organizationCode: org.code,
      title: input.title,
      subtitle: `${dataset.categoryLabel} | ${dataset.dateRangeLabel} (${dataset.timezone})`,
      generatedAt: new Date(),
      generatedByEmail: input.requestedByEmail,
      columns:
        pdfCols.length > 0
          ? pdfCols
          : [{ key: 'notice', header: 'Notice', widthWeight: 1 }],
      rows:
        pdfCols.length > 0
          ? dataset.rows
          : [{ notice: 'No columns matched the selected filter.' }],
      summaryItems: pdfSummary,
      formatting: {
        ...input.formattingOptions,
        orientation: input.formattingOptions.orientation ?? 'landscape',
      },
    });
    const buffer = await pdfResult.done;
    const stored = await input.storageProvider.putObjectFromBuffer(
      input.targetObjectKey,
      buffer,
      'application/pdf',
    );
    return {
      stored,
      rowCount: dataset.rows.length,
      mimeType: 'application/pdf',
      extension: 'pdf',
      safeFileName: `${safeBase}.pdf`,
    };
  }

  if (input.format === 'csv') {
    const pass = new PassThrough();
    const uploadPromise = input.storageProvider.putObjectFromStream(
      input.targetObjectKey,
      pass,
      'text/csv',
    );

    let rowCount = 0;
    try {
      let csvColumns: readonly ExportColumnSpec[] = adapter.columns;
      if (input.resourceType === 'collect_form_records') {
        const { records } = await queryCollectExportDataset(
          input.organizationId,
          input.filters,
        );
        if (input.filters.failOnEmpty === true && records.length === 0) {
          throw new NotFoundError('No M2 Collect records matched the export filters.');
        }
        const dynamicCols = await loadFormDynamicRootColumns(
          input.organizationId,
          input.filters,
          records,
        );
        csvColumns = [
          ...adapter.columns,
          ...dynamicCols.map((c) => ({
            key: `ans_${c.name}`,
            header: c.header,
            type: (c.isNumeric ? 'number' : 'string') as ExportColumnSpec['type'],
            widthWeight: 1.5,
            excelWidth: 22,
          })),
        ];
      }

      const headerLine =
        csvColumns.map((c) => escapeCsvField(c.header)).join(',') + '\n';
      pass.write(headerLine);

      for await (const row of adapter.streamRows(
        input.organizationId,
        input.filters,
      )) {
        const line =
          csvColumns.map((c) => escapeCsvField(row[c.key])).join(',') +
          '\n';
        if (!pass.write(line)) {
          await new Promise<void>((resolve) => pass.once('drain', resolve));
        }
        rowCount += 1;
      }

      if (input.filters.failOnEmpty === true && rowCount === 0) {
        throw new NotFoundError('No matching records found for this export.');
      }

      pass.end();
      const stored = await uploadPromise;
      return {
        stored,
        rowCount,
        mimeType: 'text/csv',
        extension: 'csv',
        safeFileName: `${safeBase}.csv`,
      };
    } catch (err) {
      pass.destroy(err instanceof Error ? err : new Error(String(err)));
      await uploadPromise.catch(() => undefined);
      throw err;
    }
  }

  if (input.format === 'xlsx') {
    const pass = new PassThrough();
    const mimeType =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const uploadPromise = input.storageProvider.putObjectFromStream(
      input.targetObjectKey,
      pass,
      mimeType,
    );

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: pass,
      useStyles: true,
      useSharedStrings: false,
    });
    workbook.creator = 'M2 Report';
    workbook.created = new Date();

    if (input.resourceType === 'collect_form_records') {
      try {
        const { records, repeatEntries } = await queryCollectExportDataset(
          input.organizationId,
          input.filters,
        );
        if (input.filters.failOnEmpty === true && records.length === 0) {
          throw new NotFoundError('No M2 Collect records matched the export filters.');
        }

        const parentSheet = workbook.addWorksheet('Records');
        const dynamicCols = await loadFormDynamicRootColumns(
          input.organizationId,
          input.filters,
          records,
        );

        parentSheet.columns = [
          { header: 'Record Code', key: 'recordCode', width: 20 },
          { header: 'Form Code', key: 'formCode', width: 18 },
          { header: 'Form Title', key: 'formTitle', width: 26 },
          { header: 'Version', key: 'formVersionNumber', width: 10 },
          { header: 'Title', key: 'title', width: 28 },
          { header: 'Collector', key: 'collectorEmail', width: 26 },
          { header: 'Approval Status', key: 'approvalStatus', width: 18 },
          { header: 'GPS Latitude', key: 'gpsLat', width: 14 },
          { header: 'GPS Longitude', key: 'gpsLon', width: 14 },
          { header: 'Repeat Entries', key: 'repeatEntryCount', width: 14 },
          { header: 'Attachments', key: 'attachmentCount', width: 14 },
          { header: 'Synced At', key: 'syncedAt', width: 22 },
          ...dynamicCols.map((c) => ({
            header: c.header,
            key: `ans_${c.name}`,
            width: 24,
          })),
        ];
        parentSheet.getRow(1).font = { bold: true };
        parentSheet.getRow(1).commit();

        let totalWrittenRows = 0;
        const recordCodeById = new Map<number, string>();
        for (const r of records) {
          recordCodeById.set(r.rec.id, r.rec.recordCode);
          const rowObj: Record<string, unknown> = {
            recordCode: r.rec.recordCode,
            formCode: r.formCode ?? '—',
            formTitle: r.formTitle ?? '—',
            formVersionNumber: r.rec.formVersionNumber,
            title: r.rec.title,
            collectorEmail: r.collectorEmail ?? 'unknown',
            approvalStatus: r.liveSubStatus ?? r.rec.approvalStatusSnapshot,
            gpsLat: r.rec.gpsLatitude ?? '',
            gpsLon: r.rec.gpsLongitude ?? '',
            repeatEntryCount: r.rec.repeatEntryCount,
            attachmentCount: r.rec.attachmentRefs.length,
            syncedAt: r.rec.syncedAt,
          };
          for (const col of dynamicCols) {
            const val = (r.rec.rootAnswers ?? {})[col.name];
            if (col.isNumeric && val !== null && val !== undefined && val !== '') {
              const num = Number(val);
              rowObj[`ans_${col.name}`] = Number.isFinite(num) ? num : val;
            } else {
              rowObj[`ans_${col.name}`] = Array.isArray(val)
                ? val.join('; ')
                : val !== null && typeof val === 'object'
                  ? JSON.stringify(val)
                  : (val ?? '');
            }
          }
          parentSheet.addRow(rowObj).commit();
          totalWrittenRows += 1;
        }
        await parentSheet.commit();

        if (repeatEntries.length > 0) {
          const repeatSheet = workbook.addWorksheet('Repeat_Entries');
          const dynamicRepeatKeys = Array.from(
            new Set(repeatEntries.flatMap((e) => Object.keys(e.answers ?? {}))),
          ).slice(0, 60);

          repeatSheet.columns = [
            { header: 'Record Code', key: 'recordCode', width: 20 },
            { header: 'Entry Key', key: 'entryKey', width: 22 },
            { header: 'Parent Entry Key', key: 'parentEntryKey', width: 22 },
            { header: 'Group Path', key: 'groupPath', width: 26 },
            { header: 'Group Label', key: 'groupLabel', width: 24 },
            { header: 'Repeat Index', key: 'repeatIndex', width: 12 },
            { header: 'Depth', key: 'depth', width: 10 },
            ...dynamicRepeatKeys.map((k) => ({
              header: k,
              key: `rep_${k}`,
              width: 22,
            })),
          ];
          repeatSheet.getRow(1).font = { bold: true };
          repeatSheet.getRow(1).commit();

          for (const entry of repeatEntries) {
            const rowObj: Record<string, unknown> = {
              recordCode: recordCodeById.get(entry.recordId) ?? String(entry.recordId),
              entryKey: entry.entryKey,
              parentEntryKey: entry.parentEntryKey ?? 'ROOT',
              groupPath: entry.groupPath,
              groupLabel: entry.groupLabel,
              repeatIndex: entry.repeatIndex + 1,
              depth: entry.depth,
            };
            for (const k of dynamicRepeatKeys) {
              const val = (entry.answers ?? {})[k];
              rowObj[`rep_${k}`] = Array.isArray(val)
                ? val.join('; ')
                : val !== null && typeof val === 'object'
                  ? JSON.stringify(val)
                  : (val ?? '');
            }
            repeatSheet.addRow(rowObj).commit();
            totalWrittenRows += 1;
          }
          await repeatSheet.commit();
        }

        await workbook.commit();
        const stored = await uploadPromise;
        return {
          stored,
          rowCount: totalWrittenRows,
          mimeType,
          extension: 'xlsx',
          safeFileName: `${safeBase}.xlsx`,
        };
      } catch (err) {
        pass.destroy(err instanceof Error ? err : new Error(String(err)));
        await uploadPromise.catch(() => undefined);
        throw err;
      }
    }

    const sheet = workbook.addWorksheet(
      input.title.slice(0, 31).replace(/[\\/*?:[\]]/g, '_') || 'M2 Export',
    );
    sheet.columns = adapter.columns.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.excelWidth,
    }));

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.commit();

    let rowCount = 0;
    try {
      for await (const row of adapter.streamRows(
        input.organizationId,
        input.filters,
      )) {
        const rowValues: Record<string, unknown> = {};
        for (const col of adapter.columns) {
          const raw = row[col.key];
          if (col.type === 'number' && raw !== null && raw !== undefined) {
            rowValues[col.key] = Number(raw);
          } else if (col.type === 'date' && raw) {
            rowValues[col.key] = raw instanceof Date ? raw : new Date(String(raw));
          } else {
            rowValues[col.key] = raw ?? '';
          }
        }
        sheet.addRow(rowValues).commit();
        rowCount += 1;
      }

      if (input.filters.failOnEmpty === true && rowCount === 0) {
        throw new NotFoundError('No matching records found for this export.');
      }

      await sheet.commit();
      await workbook.commit();
      const stored = await uploadPromise;
      return {
        stored,
        rowCount,
        mimeType,
        extension: 'xlsx',
        safeFileName: `${safeBase}.xlsx`,
      };
    } catch (err) {
      pass.destroy(err instanceof Error ? err : new Error(String(err)));
      await uploadPromise.catch(() => undefined);
      throw err;
    }
  }

  // Branded PDF Export
  const summaryItems = await adapter.getSummary(
    input.organizationId,
    input.filters,
  );
  const pdfCols: PdfColumnDefinition[] = adapter.columns.map((c) => ({
    key: c.key,
    header: c.header,
    widthWeight: c.widthWeight,
    align: c.align,
  }));

  const collectedRows: Record<string, unknown>[] = [];
  for await (const row of adapter.streamRows(
    input.organizationId,
    input.filters,
  )) {
    collectedRows.push(row);
  }
  if (input.filters.failOnEmpty === true && collectedRows.length === 0) {
    throw new NotFoundError('No matching records found for this export.');
  }

  const pdfResult = await generateConfigurablePdfBuffer({
    organizationName: org.name,
    organizationCode: org.code,
    title: input.title,
    subtitle: `${input.sourceModuleId} • ${input.resourceType.replace(/_/g, ' ')}`,
    generatedAt: new Date(),
    generatedByEmail: input.requestedByEmail,
    columns: pdfCols,
    rows: collectedRows,
    summaryItems,
    formatting: input.formattingOptions,
  });

  const buffer = await pdfResult.done;
  const stored = await input.storageProvider.putObjectFromBuffer(
    input.targetObjectKey,
    buffer,
    'application/pdf',
  );

  return {
    stored,
    rowCount: pdfResult.rowCount,
    mimeType: 'application/pdf',
    extension: 'pdf',
    safeFileName: `${safeBase}.pdf`,
  };
}
