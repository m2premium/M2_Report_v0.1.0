import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  collectFormAssignments,
  collectForms,
  collectFormVersions,
  collectRecords,
  organizations,
  savedAnalyses,
  storedFiles,
  submissions,
  submissionVersions,
  users,
  validationJobs,
  validationRecords,
} from '../../db/schema.ts';
import type {
  AnalysisDataSourceSchema,
  AnalysisDataSourceSummary,
  AnalysisFieldDefinition,
  AnalysisFieldType,
  AnalysisSourceType,
} from '../../shared/types/analysis.ts';
import type { CollectFormNode } from '../../shared/types/collect.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import {
  executeAnalysisEngine,
  isNullishValue,
  toDateValue,
  toNumericValue,
} from './analysisPivotEngine.ts';
import { resolveStorageProvider } from './storageProvider.ts';

const MAX_ANALYSIS_ROWS = 25_000;
const APPROVED_STATUSES = [
  'APPROVED',
  'FORWARDING',
  'FORWARDED',
  'FORWARD_FAILED',
];

function sanitizeColumnKeys(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((h, idx) => {
    const base = h.trim() || `Column_${idx + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });
}

function normalizeLabel(key: string): string {
  return key
    .replace(/^ans_/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function parseCsvTextRows(csvText: string): {
  headers: string[];
  rows: Record<string, unknown>[];
} {
  const clean = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField);
      if (currentRow.some((cell) => cell.trim() !== '')) {
        rawRows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      if (rawRows.length > MAX_ANALYSIS_ROWS + 1) break;
    } else if (ch === '\n') {
      currentRow.push(currentField);
      if (currentRow.some((cell) => cell.trim() !== '')) {
        rawRows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      if (rawRows.length > MAX_ANALYSIS_ROWS + 1) break;
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim() !== '')) {
      rawRows.push(currentRow);
    }
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = sanitizeColumnKeys(rawRows[0]);
  const rows: Record<string, unknown>[] = [];
  for (let r = 1; r < rawRows.length && rows.length < MAX_ANALYSIS_ROWS; r += 1) {
    const cells = rawRows[r];
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const rawVal = (cells[c] ?? '').trim();
      obj[headers[c]] = rawVal;
    }
    rows.push(obj);
  }

  return { headers, rows };
}

async function readStreamToUtf8(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 40 * 1024 * 1024) {
      throw new ValidationError(
        'CSV dataset exceeds the 40 MB analytical streaming limit.',
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function excelCellToPrimitive(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    if ('text' in val && typeof val.text === 'string') return val.text.trim();
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return typeof val.result === 'number' || typeof val.result === 'boolean'
        ? val.result
        : String(val.result).trim();
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();
    }
  }
  return String(val).trim();
}

async function parseExcelRowsFromStream(
  stream: Readable,
  sheetIndex = 0,
): Promise<{ headers: string[]; rows: Record<string, unknown>[] }> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(stream, {
    entries: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
    worksheets: 'emit',
  });

  let currentIdx = 0;
  let headers: string[] = [];
  const rows: Record<string, unknown>[] = [];

  try {
    for await (const ws of reader) {
      if (currentIdx !== sheetIndex) {
        for await (const _row of ws) {
          // drain unselected sheet
        }
        currentIdx += 1;
        continue;
      }

      for await (const row of ws) {
        const vals = Array.isArray(row.values) ? row.values : [];
        const cells: unknown[] = [];
        for (let i = 1; i < vals.length; i += 1) {
          cells.push(excelCellToPrimitive(vals[i] as ExcelJS.CellValue));
        }
        const nonEmpty = cells.some(
          (c) => c !== null && c !== undefined && String(c).trim() !== '',
        );
        if (!nonEmpty) continue;

        if (headers.length === 0) {
          headers = sanitizeColumnKeys(cells.map((c) => String(c ?? '')));
          continue;
        }

        const obj: Record<string, unknown> = {};
        for (let i = 0; i < headers.length; i += 1) {
          obj[headers[i]] = cells[i] ?? '';
        }
        rows.push(obj);
        if (rows.length >= MAX_ANALYSIS_ROWS) break;
      }
      break;
    }
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }

  return { headers, rows };
}

export function inferFieldDefinitions(
  rows: readonly Record<string, unknown>[],
  labelOverrides?: Record<string, string>,
): {
  fields: AnalysisFieldDefinition[];
  primaryDateFieldKey: string | null;
  minDate: string | null;
  maxDate: string | null;
} {
  const keyOrder: string[] = [];
  const seenKeys = new Set<string>();
  const sampleLimit = Math.min(rows.length, 2000);

  for (let i = 0; i < sampleLimit; i += 1) {
    for (const k of Object.keys(rows[i])) {
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        keyOrder.push(k);
      }
    }
  }

  const fields: AnalysisFieldDefinition[] = [];
  let primaryDateFieldKey: string | null = null;
  let globalMinDate: string | null = null;
  let globalMaxDate: string | null = null;

  for (const key of keyOrder) {
    let nullable = false;
    let nonNullCount = 0;
    let numericCount = 0;
    let booleanCount = 0;
    let dateCount = 0;
    let minNumber: number | null = null;
    let maxNumber: number | null = null;
    let minDate: string | null = null;
    let maxDate: string | null = null;
    let maxTextLength = 0;
    const distinctValues = new Set<string>();

    for (let i = 0; i < sampleLimit; i += 1) {
      const val = rows[i][key];
      if (isNullishValue(val)) {
        nullable = true;
        continue;
      }
      nonNullCount += 1;
      const strVal =
        val instanceof Date
          ? val.toISOString()
          : Array.isArray(val)
            ? val.join(', ')
            : typeof val === 'object'
              ? JSON.stringify(val)
              : String(val).trim();

      if (strVal.length > maxTextLength) maxTextLength = strVal.length;
      if (distinctValues.size < 100) {
        distinctValues.add(strVal);
      }

      if (
        typeof val === 'boolean' ||
        strVal.toLowerCase() === 'true' ||
        strVal.toLowerCase() === 'false'
      ) {
        booleanCount += 1;
        continue;
      }

      const d = toDateValue(val);
      if (d) {
        dateCount += 1;
        const iso = d.toISOString();
        if (!minDate || iso < minDate) minDate = iso;
        if (!maxDate || iso > maxDate) maxDate = iso;
        continue;
      }

      const num = toNumericValue(val);
      if (num !== null) {
        numericCount += 1;
        if (minNumber === null || num < minNumber) minNumber = num;
        if (maxNumber === null || num > maxNumber) maxNumber = num;
      }
    }

    let type: AnalysisFieldType = 'text';
    if (nonNullCount > 0) {
      if (booleanCount === nonNullCount) {
        type = 'boolean';
      } else if (dateCount === nonNullCount) {
        type = 'date';
      } else if (numericCount === nonNullCount) {
        type = 'number';
      } else if (
        maxTextLength <= 64 &&
        (distinctValues.size <= 30 || distinctValues.size / nonNullCount <= 0.45)
      ) {
        type = 'categorical';
      } else {
        type = 'text';
      }
    }

    if (type === 'date' && !primaryDateFieldKey && minDate) {
      primaryDateFieldKey = key;
      globalMinDate = minDate;
      globalMaxDate = maxDate;
    }

    fields.push({
      key,
      label: labelOverrides?.[key] ?? normalizeLabel(key),
      type,
      nullable,
      distinctCountEstimate: distinctValues.size,
      sampleValues: Array.from(distinctValues).slice(0, 12),
      minNumber: type === 'number' ? minNumber : null,
      maxNumber: type === 'number' ? maxNumber : null,
      minDate: type === 'date' ? minDate : null,
      maxDate: type === 'date' ? maxDate : null,
    });
  }

  return {
    fields,
    primaryDateFieldKey,
    minDate: globalMinDate,
    maxDate: globalMaxDate,
  };
}

function isSensitiveRawColumnKey(key: string): boolean {
  return /account.*num|account_no|acct.*no|password|secret|token/i.test(key);
}

export interface LoadedAnalysisDataset {
  readonly source: AnalysisDataSourceSummary;
  readonly fields: readonly AnalysisFieldDefinition[];
  readonly rows: readonly Record<string, unknown>[];
}

export async function listAvailableDataSources(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<AnalysisDataSourceSummary[]> {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new NotFoundError('Organization was not found.');
  }

  const orgIdStr = String(org.id);
  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  const sources: AnalysisDataSourceSummary[] = [];

  // 1. M2 Collect Forms
  const forms = await db
    .select()
    .from(collectForms)
    .where(
      and(
        eq(collectForms.organizationId, input.organizationId),
        ne(collectForms.status, 'ARCHIVED'),
      ),
    )
    .orderBy(desc(collectForms.updatedAt));

  let assignedFormIds: Set<number> | null = null;
  if (!isAdmin && forms.length > 0) {
    const assignments = await db
      .select()
      .from(collectFormAssignments)
      .where(
        and(
          eq(collectFormAssignments.organizationId, input.organizationId),
          or(
            eq(collectFormAssignments.assignmentScope, 'all_org_users'),
            eq(collectFormAssignments.userId, input.actorUserId),
          ),
        ),
      );
    assignedFormIds = new Set(assignments.map((a) => a.formId));
  }

  const formLatestVersions =
    forms.length > 0
      ? await db
          .select()
          .from(collectFormVersions)
          .where(
            and(
              eq(collectFormVersions.organizationId, input.organizationId),
              inArray(
                collectFormVersions.id,
                forms
                  .map((f) => f.latestVersionId)
                  .filter((id): id is number => id !== null),
              ),
            ),
          )
      : [];
  const versionMap = new Map(formLatestVersions.map((v) => [v.id, v]));

  const collectRecRows = await db
    .select({
      formId: collectRecords.formId,
      createdAt: collectRecords.createdAt,
      updatedAt: collectRecords.updatedAt,
      approvalSnapshot: collectRecords.approvalStatusSnapshot,
    })
    .from(collectRecords)
    .where(
      and(
        eq(collectRecords.organizationId, input.organizationId),
        ne(collectRecords.status, 'DELETED'),
      ),
    );

  for (const form of forms) {
    if (assignedFormIds && !assignedFormIds.has(form.id)) {
      continue;
    }
    const matching = collectRecRows.filter((r) => r.formId === form.id);
    const ver = form.latestVersionId
      ? versionMap.get(form.latestVersionId)
      : undefined;
    const minCreated =
      matching.length > 0
        ? new Date(
            Math.min(...matching.map((m) => m.createdAt.getTime())),
          ).toISOString()
        : null;
    const maxUpdated =
      matching.length > 0
        ? new Date(
            Math.max(...matching.map((m) => m.updatedAt.getTime())),
          ).toISOString()
        : form.updatedAt.toISOString();
    const approvedCount = matching.filter((m) =>
      APPROVED_STATUSES.includes(m.approvalSnapshot),
    ).length;

    sources.push({
      sourceType: 'collect_form',
      sourceId: String(form.id),
      datasetName: `${form.title} (${form.formCode})`,
      organizationId: orgIdStr,
      organizationName: org.name,
      formOrSourceName: `M2 Collect · ${form.sourceType.toUpperCase()}`,
      recordCount: matching.length,
      fieldCount: (ver?.fieldCount ?? 0) + 7,
      dateRange: {
        min: minCreated,
        max: matching.length > 0 ? maxUpdated : null,
        dateFieldKey: 'syncedAt',
      },
      dataVersion: `v${form.currentVersionNumber}-${matching.length}-${maxUpdated}`,
      approvalStatus:
        approvedCount === matching.length && matching.length > 0
          ? 'APPROVED'
          : approvedCount > 0
            ? 'PARTIAL_APPROVED'
            : 'SYNCED',
      centralReportingEligible: approvedCount > 0,
      supportsApprovedOnlyToggle: true,
      updatedAt: maxUpdated,
    });
  }

  // 2. Approved Organization Submissions (Module 005)
  const approvedSubs = await db
    .select({
      id: submissions.id,
      status: submissions.status,
      createdAt: submissions.createdAt,
      updatedAt: submissions.updatedAt,
    })
    .from(submissions)
    .where(
      and(
        eq(submissions.organizationId, input.organizationId),
        inArray(submissions.status, APPROVED_STATUSES),
        isNull(submissions.deletedAt),
        isNull(submissions.archivedAt),
      ),
    );

  const subMin =
    approvedSubs.length > 0
      ? new Date(
          Math.min(...approvedSubs.map((s) => s.createdAt.getTime())),
        ).toISOString()
      : null;
  const subMax =
    approvedSubs.length > 0
      ? new Date(
          Math.max(...approvedSubs.map((s) => s.updatedAt.getTime())),
        ).toISOString()
      : new Date().toISOString();

  sources.push({
    sourceType: 'approved_submissions',
    sourceId: 'org-approved',
    datasetName: 'Approved Organization Submissions',
    organizationId: orgIdStr,
    organizationName: org.name,
    formOrSourceName: 'M2 Approval & Submissions',
    recordCount: approvedSubs.length,
    fieldCount: 10,
    dateRange: {
      min: subMin,
      max: approvedSubs.length > 0 ? subMax : null,
      dateFieldKey: 'decidedAt',
    },
    dataVersion: `subs-${approvedSubs.length}-${subMax}`,
    approvalStatus: 'APPROVED',
    centralReportingEligible: true,
    supportsApprovedOnlyToggle: false,
    updatedAt: subMax,
  });

  // 3. M2 Validation Completed Records
  const valJobs = await db
    .select()
    .from(validationJobs)
    .where(
      and(
        eq(validationJobs.organizationId, input.organizationId),
        inArray(validationJobs.status, ['COMPLETED', 'PARTIAL_FAILURE']),
      ),
    )
    .orderBy(desc(validationJobs.completedAt), desc(validationJobs.id))
    .limit(50);

  for (const job of valJobs) {
    const updatedIso = (job.completedAt ?? job.updatedAt).toISOString();
    sources.push({
      sourceType: 'validation_job',
      sourceId: String(job.id),
      datasetName: `${job.fileName} (${job.jobCode})`,
      organizationId: orgIdStr,
      organizationName: org.name,
      formOrSourceName: `M2 Validation · ${job.providerMode}`,
      recordCount: job.totalRecords,
      fieldCount: 12,
      dateRange: {
        min: job.createdAt.toISOString(),
        max: updatedIso,
        dateFieldKey: 'lastValidatedAt',
      },
      dataVersion: `val-${job.id}-${job.processedRecords}-${updatedIso}`,
      approvalStatus: job.status,
      centralReportingEligible: job.validCount > 0,
      supportsApprovedOnlyToggle: true,
      updatedAt: updatedIso,
    });
  }

  // 4 & 5. Stored Excel (.xlsx) & CSV (.csv) Files from Module 006
  const orgFiles = await db
    .select()
    .from(storedFiles)
    .where(
      and(
        eq(storedFiles.organizationId, input.organizationId),
        eq(storedFiles.status, 'ACTIVE'),
        ne(storedFiles.scanStatus, 'INFECTED'),
        inArray(storedFiles.extension, ['xlsx', 'csv']),
      ),
    )
    .orderBy(desc(storedFiles.createdAt))
    .limit(50);

  for (const f of orgFiles) {
    sources.push({
      sourceType: f.extension === 'xlsx' ? 'stored_excel' : 'stored_csv',
      sourceId: String(f.id),
      datasetName: f.safeName,
      organizationId: orgIdStr,
      organizationName: org.name,
      formOrSourceName:
        f.extension === 'xlsx'
          ? 'Uploaded Excel Workbook (.xlsx)'
          : 'Uploaded CSV Dataset (.csv)',
      recordCount: 0, // populated accurately on schema inspection/load
      fieldCount: 0,
      dateRange: { min: null, max: null, dateFieldKey: null },
      dataVersion: `${f.checksumSha256.slice(0, 12)}-${f.updatedAt.toISOString()}`,
      approvalStatus: f.scanStatus === 'CLEAN' ? 'VERIFIED' : 'ACTIVE',
      centralReportingEligible: true,
      supportsApprovedOnlyToggle: false,
      updatedAt: f.updatedAt.toISOString(),
    });
  }

  // 6. Previously Saved Analysis Datasets (Authorized scope)
  const savedRows = await db
    .select()
    .from(savedAnalyses)
    .where(
      isAdmin
        ? eq(savedAnalyses.organizationId, input.organizationId)
        : and(
            eq(savedAnalyses.organizationId, input.organizationId),
            or(
              eq(savedAnalyses.scope, 'organization'),
              eq(savedAnalyses.createdByUserId, input.actorUserId),
            ),
          ),
    )
    .orderBy(desc(savedAnalyses.updatedAt))
    .limit(40);

  for (const sa of savedRows) {
    sources.push({
      sourceType: 'saved_analysis',
      sourceId: String(sa.id),
      datasetName: `Saved Analysis: ${sa.title}`,
      organizationId: orgIdStr,
      organizationName: org.name,
      formOrSourceName: `Saved Pivot (${sa.scope})`,
      recordCount: sa.lastSummary?.filteredRows ?? 0,
      fieldCount:
        sa.pivotConfig.rows.length + sa.pivotConfig.values.length || 2,
      dateRange: { min: null, max: null, dateFieldKey: null },
      dataVersion: `sa-${sa.id}-${sa.updatedAt.toISOString()}`,
      approvalStatus: sa.approvalStatus,
      centralReportingEligible: sa.approvalStatus === 'APPROVED',
      supportsApprovedOnlyToggle: false,
      updatedAt: sa.updatedAt.toISOString(),
    });
  }

  return sources;
}

export async function loadAnalysisDataset(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  sourceType: AnalysisSourceType;
  sourceId: string;
  approvedOnly?: boolean;
  visitedSavedIds?: Set<string>;
}): Promise<LoadedAnalysisDataset> {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new NotFoundError('Organization was not found.');
  }

  const orgIdStr = String(org.id);
  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';

  if (input.sourceType === 'collect_form') {
    const formId = Number(input.sourceId);
    if (!Number.isInteger(formId) || formId <= 0) {
      throw new ValidationError('Invalid M2 Collect form source ID.');
    }

    const [form] = await db
      .select()
      .from(collectForms)
      .where(
        and(
          eq(collectForms.id, formId),
          eq(collectForms.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!form) {
      throw new NotFoundError('M2 Collect dataset was not found in this organization.');
    }

    let canViewAll = isAdmin;
    if (!isAdmin) {
      const assignments = await db
        .select()
        .from(collectFormAssignments)
        .where(
          and(
            eq(collectFormAssignments.organizationId, input.organizationId),
            eq(collectFormAssignments.formId, form.id),
            or(
              eq(collectFormAssignments.assignmentScope, 'all_org_users'),
              eq(collectFormAssignments.userId, input.actorUserId),
            ),
          ),
        );
      if (assignments.length === 0) {
        throw new AuthorizationError(
          'You are not assigned access to this M2 Collect dataset.',
        );
      }
      canViewAll = assignments.some((a) => a.canViewAllRecords);
    }

    const [latestVer] = form.latestVersionId
      ? await db
          .select()
          .from(collectFormVersions)
          .where(eq(collectFormVersions.id, form.latestVersionId))
          .limit(1)
      : [];

    const recConditions = [
      eq(collectRecords.organizationId, input.organizationId),
      eq(collectRecords.formId, form.id),
      ne(collectRecords.status, 'DELETED'),
    ];
    if (!canViewAll) {
      recConditions.push(eq(collectRecords.collectorUserId, input.actorUserId));
    }

    const records = await db
      .select({
        rec: collectRecords,
        collectorEmail: users.email,
        collectorName: users.displayName,
        liveSubStatus: submissions.status,
      })
      .from(collectRecords)
      .leftJoin(users, eq(collectRecords.collectorUserId, users.id))
      .leftJoin(
        submissions,
        eq(collectRecords.linkedSubmissionId, submissions.id),
      )
      .where(and(...recConditions))
      .orderBy(asc(collectRecords.id))
      .limit(MAX_ANALYSIS_ROWS);

    const labelOverrides: Record<string, string> = {
      recordCode: 'Record Code',
      title: 'Record Title',
      collector: 'Collector',
      approvalStatus: 'Approval Status',
      gpsStatus: 'GPS Status',
      repeatEntryCount: 'Repeat Entries',
      syncedAt: 'Synced At',
    };
    const extractCollectNodeLabels = (nodes: readonly CollectFormNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'question') {
          labelOverrides[node.name] = node.label || normalizeLabel(node.name);
        } else if (node.kind === 'section' || node.kind === 'repeat_group') {
          extractCollectNodeLabels(node.children);
        }
      }
    };
    if (latestVer?.schemaJson?.nodes) {
      extractCollectNodeLabels(latestVer.schemaJson.nodes);
    }

    const allAnswerKeys = new Set<string>();
    for (const r of records) {
      for (const k of Object.keys(r.rec.rootAnswers ?? {})) {
        if (!['recordCode', 'title', 'collector', 'approvalStatus', 'gpsStatus', 'repeatEntryCount', 'syncedAt'].includes(k)) {
          allAnswerKeys.add(k);
        }
      }
    }

    const rows: Record<string, unknown>[] = [];
    let maxUpdatedMs = form.updatedAt.getTime();
    let approvedCount = 0;

    for (const r of records) {
      const effectiveApproval = r.liveSubStatus ?? r.rec.approvalStatusSnapshot;
      if (APPROVED_STATUSES.includes(effectiveApproval)) {
        approvedCount += 1;
      }
      if (input.approvedOnly && !APPROVED_STATUSES.includes(effectiveApproval)) {
        continue;
      }
      if (r.rec.updatedAt.getTime() > maxUpdatedMs) {
        maxUpdatedMs = r.rec.updatedAt.getTime();
      }
      const rowObj: Record<string, unknown> = {
        recordCode: r.rec.recordCode,
        title: r.rec.title,
        collector: r.collectorName || r.collectorEmail || 'Unknown',
        approvalStatus: effectiveApproval,
        gpsStatus: r.rec.gpsStatus,
        repeatEntryCount: r.rec.repeatEntryCount,
        syncedAt: r.rec.syncedAt.toISOString(),
      };
      for (const k of allAnswerKeys) {
        const rawVal = (r.rec.rootAnswers ?? {})[k];
        rowObj[k] = Array.isArray(rawVal)
          ? rawVal.join(', ')
          : rawVal !== null && typeof rawVal === 'object'
            ? JSON.stringify(rawVal)
            : (rawVal ?? '');
      }
      rows.push(rowObj);
    }

    const inferred = inferFieldDefinitions(rows, labelOverrides);
    const updatedIso = new Date(maxUpdatedMs).toISOString();

    return {
      source: {
        sourceType: 'collect_form',
        sourceId: String(form.id),
        datasetName: `${form.title} (${form.formCode})`,
        organizationId: orgIdStr,
        organizationName: org.name,
        formOrSourceName: `M2 Collect · ${form.sourceType.toUpperCase()}`,
        recordCount: rows.length,
        fieldCount: inferred.fields.length,
        dateRange: {
          min: inferred.minDate,
          max: inferred.maxDate,
          dateFieldKey: inferred.primaryDateFieldKey ?? 'syncedAt',
        },
        dataVersion: `v${form.currentVersionNumber}-${records.length}-${updatedIso}${input.approvedOnly ? '-approved' : ''}`,
        approvalStatus:
          approvedCount === records.length && records.length > 0
            ? 'APPROVED'
            : approvedCount > 0
              ? 'PARTIAL_APPROVED'
              : 'SYNCED',
        centralReportingEligible: approvedCount > 0,
        supportsApprovedOnlyToggle: true,
        updatedAt: updatedIso,
      },
      fields: inferred.fields,
      rows,
    };
  }

  if (input.sourceType === 'approved_submissions') {
    const subs = await db
      .select({
        sub: submissions,
        payloadSnapshot: submissionVersions.payloadSnapshot,
        submitterEmail: users.email,
        submitterName: users.displayName,
      })
      .from(submissions)
      .leftJoin(
        submissionVersions,
        and(
          eq(submissionVersions.submissionId, submissions.id),
          eq(submissionVersions.versionNumber, submissions.currentVersion),
        ),
      )
      .leftJoin(users, eq(submissions.submittedByUserId, users.id))
      .where(
        and(
          eq(submissions.organizationId, input.organizationId),
          inArray(submissions.status, APPROVED_STATUSES),
          isNull(submissions.deletedAt),
          isNull(submissions.archivedAt),
        ),
      )
      .orderBy(asc(submissions.id))
      .limit(MAX_ANALYSIS_ROWS);

    const payloadKeys = new Set<string>();
    for (const s of subs) {
      for (const k of Object.keys(s.payloadSnapshot ?? {})) {
        const val = (s.payloadSnapshot ?? {})[k];
        if (val === null || typeof val !== 'object' || Array.isArray(val)) {
          if (
            ![
              'submissionId',
              'title',
              'sourceModuleId',
              'submissionType',
              'status',
              'currentVersion',
              'submittedBy',
              'decidedAt',
              'createdAt',
            ].includes(k)
          ) {
            payloadKeys.add(k);
          }
        }
      }
    }

    let maxUpdatedMs = Date.now();
    if (subs.length > 0) {
      maxUpdatedMs = Math.max(...subs.map((s) => s.sub.updatedAt.getTime()));
    }

    const rows: Record<string, unknown>[] = subs.map((s) => {
      const obj: Record<string, unknown> = {
        submissionId: s.sub.id,
        title: s.sub.title,
        sourceModuleId: s.sub.sourceModuleId,
        submissionType: s.sub.submissionType,
        status: s.sub.status,
        currentVersion: s.sub.currentVersion,
        submittedBy: s.submitterName || s.submitterEmail || 'Unknown',
        decidedAt: s.sub.decidedAt
          ? s.sub.decidedAt.toISOString()
          : s.sub.createdAt.toISOString(),
        createdAt: s.sub.createdAt.toISOString(),
      };
      for (const k of payloadKeys) {
        const v = (s.payloadSnapshot ?? {})[k];
        obj[k] = Array.isArray(v) ? v.join(', ') : (v ?? '');
      }
      return obj;
    });

    const inferred = inferFieldDefinitions(rows);
    const updatedIso = new Date(maxUpdatedMs).toISOString();

    return {
      source: {
        sourceType: 'approved_submissions',
        sourceId: 'org-approved',
        datasetName: 'Approved Organization Submissions',
        organizationId: orgIdStr,
        organizationName: org.name,
        formOrSourceName: 'M2 Approval & Submissions',
        recordCount: rows.length,
        fieldCount: inferred.fields.length,
        dateRange: {
          min: inferred.minDate,
          max: inferred.maxDate,
          dateFieldKey: inferred.primaryDateFieldKey ?? 'decidedAt',
        },
        dataVersion: `subs-${subs.length}-${updatedIso}`,
        approvalStatus: 'APPROVED',
        centralReportingEligible: true,
        supportsApprovedOnlyToggle: false,
        updatedAt: updatedIso,
      },
      fields: inferred.fields,
      rows,
    };
  }

  if (input.sourceType === 'validation_job') {
    const jobId = Number(input.sourceId);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      throw new ValidationError('Invalid M2 Validation job ID.');
    }

    const [job] = await db
      .select()
      .from(validationJobs)
      .where(
        and(
          eq(validationJobs.id, jobId),
          eq(validationJobs.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!job) {
      throw new NotFoundError('M2 Validation dataset was not found in this organization.');
    }

    const valConditions = [
      eq(validationRecords.organizationId, input.organizationId),
      eq(validationRecords.validationJobId, job.id),
    ];
    if (input.approvedOnly) {
      valConditions.push(eq(validationRecords.overallStatus, 'VALID'));
    }

    const records = await db
      .select()
      .from(validationRecords)
      .where(and(...valConditions))
      .orderBy(asc(validationRecords.rowNumber))
      .limit(MAX_ANALYSIS_ROWS);

    const extraSafeKeys = new Set<string>();
    for (const rec of records) {
      for (const k of Object.keys(rec.originalRowData ?? {})) {
        if (
          !isSensitiveRawColumnKey(k) &&
          ![
            'rowNumber',
            'accountNumberMasked',
            'accountName',
            'bankName',
            'bankCode',
            'overallStatus',
            'formatStatus',
            'verificationStatus',
            'bankVerified',
            'verifiedAccountName',
            'nameMatchScore',
            'isDuplicate',
            'correctionStatus',
            'lastValidatedAt',
          ].includes(k)
        ) {
          extraSafeKeys.add(k);
        }
      }
    }

    const rows: Record<string, unknown>[] = records.map((rec) => {
      const obj: Record<string, unknown> = {
        rowNumber: rec.rowNumber,
        accountNumberMasked: rec.currentAccountNumberMasked,
        accountName: rec.currentAccountName,
        bankName: rec.currentBankName,
        bankCode: rec.currentBankCode ?? '',
        overallStatus: rec.overallStatus,
        formatStatus: rec.formatStatus,
        verificationStatus: rec.verificationStatus,
        bankVerified: rec.bankVerified,
        verifiedAccountName: rec.verifiedAccountName ?? '',
        nameMatchScore: rec.nameMatchScore,
        isDuplicate: rec.isDuplicate,
        correctionStatus: rec.correctionStatus,
        lastValidatedAt: (rec.lastValidatedAt ?? rec.createdAt).toISOString(),
      };
      for (const k of extraSafeKeys) {
        obj[k] = (rec.originalRowData ?? {})[k] ?? '';
      }
      return obj;
    });

    const inferred = inferFieldDefinitions(rows);
    const updatedIso = (job.completedAt ?? job.updatedAt).toISOString();

    return {
      source: {
        sourceType: 'validation_job',
        sourceId: String(job.id),
        datasetName: `${job.fileName} (${job.jobCode})`,
        organizationId: orgIdStr,
        organizationName: org.name,
        formOrSourceName: `M2 Validation · ${job.providerMode}`,
        recordCount: rows.length,
        fieldCount: inferred.fields.length,
        dateRange: {
          min: inferred.minDate,
          max: inferred.maxDate,
          dateFieldKey: inferred.primaryDateFieldKey ?? 'lastValidatedAt',
        },
        dataVersion: `val-${job.id}-${job.processedRecords}-${updatedIso}${input.approvedOnly ? '-valid' : ''}`,
        approvalStatus: job.status,
        centralReportingEligible: job.validCount > 0,
        supportsApprovedOnlyToggle: true,
        updatedAt: updatedIso,
      },
      fields: inferred.fields,
      rows,
    };
  }

  if (
    input.sourceType === 'stored_excel' ||
    input.sourceType === 'stored_csv'
  ) {
    const fileId = Number(input.sourceId);
    if (!Number.isInteger(fileId) || fileId <= 0) {
      throw new ValidationError('Invalid stored file dataset ID.');
    }

    const expectedExt = input.sourceType === 'stored_excel' ? 'xlsx' : 'csv';
    const [fileRow] = await db
      .select()
      .from(storedFiles)
      .where(
        and(
          eq(storedFiles.id, fileId),
          eq(storedFiles.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!fileRow || fileRow.status === 'DELETED') {
      throw new NotFoundError('Dataset file was not found in this organization.');
    }
    if (fileRow.status === 'QUARANTINED' || fileRow.scanStatus === 'INFECTED') {
      throw new ConflictError(
        'Quarantined or infected files cannot be analyzed.',
      );
    }
    if (fileRow.status !== 'ACTIVE') {
      throw new ConflictError(
        `File must be ACTIVE to analyze (current status: ${fileRow.status}).`,
      );
    }
    if (fileRow.extension !== expectedExt) {
      throw new ValidationError(
        `File extension ".${fileRow.extension}" does not match source type "${input.sourceType}".`,
      );
    }

    const provider = resolveStorageProvider(
      fileRow.storageProvider as 'local' | 'cloud_object',
    );
    const stream = await provider.openReadStream(fileRow.objectKey);

    const parsed =
      expectedExt === 'csv'
        ? parseCsvTextRows(await readStreamToUtf8(stream))
        : await parseExcelRowsFromStream(stream, 0);

    if (parsed.headers.length === 0) {
      throw new ValidationError(
        `Dataset "${fileRow.safeName}" does not contain a readable header row.`,
      );
    }

    const inferred = inferFieldDefinitions(parsed.rows);
    const updatedIso = fileRow.updatedAt.toISOString();

    return {
      source: {
        sourceType: input.sourceType,
        sourceId: String(fileRow.id),
        datasetName: fileRow.safeName,
        organizationId: orgIdStr,
        organizationName: org.name,
        formOrSourceName:
          expectedExt === 'xlsx'
            ? 'Uploaded Excel Workbook (.xlsx)'
            : 'Uploaded CSV Dataset (.csv)',
        recordCount: parsed.rows.length,
        fieldCount: inferred.fields.length,
        dateRange: {
          min: inferred.minDate,
          max: inferred.maxDate,
          dateFieldKey: inferred.primaryDateFieldKey,
        },
        dataVersion: `${fileRow.checksumSha256.slice(0, 12)}-${updatedIso}`,
        approvalStatus: fileRow.scanStatus === 'CLEAN' ? 'VERIFIED' : 'ACTIVE',
        centralReportingEligible: true,
        supportsApprovedOnlyToggle: false,
        updatedAt: updatedIso,
      },
      fields: inferred.fields,
      rows: parsed.rows,
    };
  }

  if (input.sourceType === 'saved_analysis') {
    const savedId = Number(input.sourceId);
    if (!Number.isInteger(savedId) || savedId <= 0) {
      throw new ValidationError('Invalid saved analysis dataset ID.');
    }

    const visited = input.visitedSavedIds ?? new Set<string>();
    const visitKey = String(savedId);
    if (visited.has(visitKey)) {
      throw new ValidationError(
        'Circular saved analysis dataset reference detected.',
      );
    }
    visited.add(visitKey);

    const [saved] = await db
      .select()
      .from(savedAnalyses)
      .where(
        and(
          eq(savedAnalyses.id, savedId),
          eq(savedAnalyses.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!saved) {
      throw new NotFoundError('Saved analysis dataset was not found in this organization.');
    }
    if (
      !isAdmin &&
      saved.scope === 'private' &&
      saved.createdByUserId !== input.actorUserId
    ) {
      throw new AuthorizationError(
        'You do not have permission to use another user’s private saved analysis as a dataset.',
      );
    }

    const baseDataset = await loadAnalysisDataset({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      sourceType: saved.datasetSourceType as AnalysisSourceType,
      sourceId: saved.datasetRefId,
      approvedOnly: saved.filterConfig.approvedOnly,
      visitedSavedIds: visited,
    });

    const executed = executeAnalysisEngine({
      source: baseDataset.source,
      fields: baseDataset.fields,
      rows: baseDataset.rows,
      pivotConfig: saved.pivotConfig,
      filterConfig: saved.filterConfig,
      chartConfig: saved.chartConfig,
      page: 1,
      pageSize: 200,
    });

    // Materialize pivot rows into flat tabular rows for downstream secondary analysis
    const materializedRows: Record<string, unknown>[] = executed.pivot.rows.map(
      (pr) => {
        const flat: Record<string, unknown> = { ...pr.rowValues };
        for (const vh of executed.pivot.valueHeaders) {
          flat[vh.label] = pr.rowTotals[vh.id];
        }
        flat['Source Record Count'] = pr.recordCount;
        return flat;
      },
    );

    const inferred = inferFieldDefinitions(materializedRows);
    const updatedIso = saved.updatedAt.toISOString();
    const versionHash = crypto
      .createHash('sha256')
      .update(`${updatedIso}:${baseDataset.source.dataVersion}`)
      .digest('hex')
      .slice(0, 12);

    return {
      source: {
        sourceType: 'saved_analysis',
        sourceId: String(saved.id),
        datasetName: `Saved Analysis: ${saved.title}`,
        organizationId: orgIdStr,
        organizationName: org.name,
        formOrSourceName: `Saved Pivot (${saved.scope})`,
        recordCount: materializedRows.length,
        fieldCount: inferred.fields.length,
        dateRange: {
          min: inferred.minDate,
          max: inferred.maxDate,
          dateFieldKey: inferred.primaryDateFieldKey,
        },
        dataVersion: `sa-${saved.id}-${versionHash}`,
        approvalStatus: saved.approvalStatus,
        centralReportingEligible: saved.approvalStatus === 'APPROVED',
        supportsApprovedOnlyToggle: false,
        updatedAt: updatedIso,
      },
      fields: inferred.fields,
      rows: materializedRows,
    };
  }

  throw new ValidationError(
    `Unsupported analysis source type "${String(input.sourceType)}".`,
  );
}

export async function inspectAnalysisDataSourceSchema(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  sourceType: AnalysisSourceType;
  sourceId: string;
  approvedOnly?: boolean;
}): Promise<AnalysisDataSourceSchema> {
  const dataset = await loadAnalysisDataset(input);
  return {
    ...dataset.source,
    fields: dataset.fields,
    previewRows: dataset.rows.slice(0, 10),
  };
}
