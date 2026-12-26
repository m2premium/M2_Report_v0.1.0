import crypto from 'node:crypto';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  approveSavedAnalysisRecord,
  createAnalysisRunRecord,
  createSavedAnalysisRecord,
  deleteSavedAnalysisRecord,
  findCachedAnalysisRun,
  getAnalysisRunByIdForActor,
  getSavedAnalysisForActor,
  listAnalysisRunHistoryForActor,
  listSavedAnalysesForActor,
  markAnalysisRunCompleted,
  markAnalysisRunFailed,
  setSavedAnalysisLinkedSubmission,
  updateSavedAnalysisRecord,
} from '../../db/analysisRepository.ts';
import {
  createOrSaveSubmission,
  getSubmissionDetailBundle,
  resubmitRejectedSubmission,
} from '../../db/submissionRepository.ts';
import { getActiveCentralServerTransport } from './centralServerClient.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  AnalysisChartConfig,
  AnalysisDashboardSummary,
  AnalysisDataSourceSchema,
  AnalysisDataSourceSummary,
  AnalysisExecutionResult,
  AnalysisFilterConfig,
  AnalysisPivotConfig,
  AnalysisRunHistoryRecord,
  AnalysisSourceType,
  SavedAnalysisRecord,
  SavedAnalysisScope,
} from '../../shared/types/analysis.ts';
import type {
  ExportJobRecord,
  GranularPermissionCode,
  PdfFormattingOptions,
  PlatformRole,
  SubmissionDetailBundle,
} from '../../shared/types/tenant.ts';
import { AuthorizationError } from '../errors/AppError.ts';
import {
  inspectAnalysisDataSourceSchema,
  listAvailableDataSources,
  loadAnalysisDataset,
} from './analysisDataSourceService.ts';
import {
  executeAnalysisEngine,
  validatePivotConfiguration,
} from './analysisPivotEngine.ts';
import {
  processExportQueueBatch,
  requestBackgroundExport,
} from './storageService.ts';

function canonicalJson(val: unknown): string {
  if (Array.isArray(val)) {
    return `[${val.map(canonicalJson).join(',')}]`;
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(val);
}

function buildAnalysisCacheKey(input: {
  organizationId: number;
  actorRole: string;
  actorScopeKey: string;
  sourceType: AnalysisSourceType;
  sourceId: string;
  dataVersion: string;
  pivotConfig: AnalysisPivotConfig;
  filterConfig: AnalysisFilterConfig;
  chartConfig: AnalysisChartConfig;
  page: number;
  pageSize: number;
}): string {
  const payload = canonicalJson({
    organizationId: input.organizationId,
    actorRole: input.actorRole,
    actorScopeKey: input.actorScopeKey,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    dataVersion: input.dataVersion,
    pivotConfig: input.pivotConfig,
    filterConfig: input.filterConfig,
    chartConfig: input.chartConfig,
    page: input.page,
    pageSize: input.pageSize,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export async function getAnalysisDashboardSummary(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<AnalysisDashboardSummary> {
  const [sources, savedPage, runsPage] = await Promise.all([
    listAvailableDataSources(input),
    listSavedAnalysesForActor({
      ...input,
      page: 1,
      limit: 6,
    }),
    listAnalysisRunHistoryForActor({
      ...input,
      page: 1,
      limit: 6,
    }),
  ]);

  return {
    totalDataSources: sources.length,
    collectSourcesCount: sources.filter((s) => s.sourceType === 'collect_form')
      .length,
    approvedSubmissionsCount: sources
      .filter((s) => s.sourceType === 'approved_submissions')
      .reduce((acc, s) => acc + s.recordCount, 0),
    validationSourcesCount: sources.filter(
      (s) => s.sourceType === 'validation_job',
    ).length,
    fileSourcesCount: sources.filter(
      (s) => s.sourceType === 'stored_excel' || s.sourceType === 'stored_csv',
    ).length,
    savedAnalysesCount: savedPage.total,
    recentRunsCount: runsPage.total,
    recentAnalyses: savedPage.items,
    recentRuns: runsPage.items,
  };
}

export async function listSourcesForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<AnalysisDataSourceSummary[]> {
  return listAvailableDataSources(input);
}

export async function inspectSourceSchemaForActor(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  sourceType: AnalysisSourceType;
  sourceId: string;
  approvedOnly?: boolean;
  requestId?: string;
}): Promise<AnalysisDataSourceSchema> {
  const schema = await inspectAnalysisDataSourceSchema(input);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.dataset_accessed',
    result: 'success',
    targetType: 'analysis_dataset',
    targetId: `${input.sourceType}:${input.sourceId}`,
    details: {
      datasetName: schema.datasetName,
      recordCount: schema.recordCount,
      dataVersion: schema.dataVersion,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return schema;
}

export async function runDynamicAnalysis(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  sourceType: AnalysisSourceType;
  sourceId: string;
  pivotConfig: AnalysisPivotConfig;
  filterConfig: AnalysisFilterConfig;
  chartConfig: AnalysisChartConfig;
  savedAnalysisId?: number | null;
  page?: number;
  pageSize?: number;
  bypassCache?: boolean;
  asyncBackground?: boolean;
  requestId?: string;
}): Promise<AnalysisExecutionResult> {
  const start = Date.now();
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? 50;

  const dataset = await loadAnalysisDataset({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    approvedOnly: input.filterConfig.approvedOnly,
  });

  // Fail early on incompatible field types before creating run or checking cache
  validatePivotConfiguration(dataset.fields, input.pivotConfig);

  const actorScopeKey =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin'
      ? 'org_all'
      : `user_${input.actorUserId}`;

  const cacheKey = buildAnalysisCacheKey({
    organizationId: input.organizationId,
    actorRole: input.actorRole,
    actorScopeKey,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    dataVersion: dataset.source.dataVersion,
    pivotConfig: input.pivotConfig,
    filterConfig: input.filterConfig,
    chartConfig: input.chartConfig,
    page,
    pageSize,
  });

  if (!input.bypassCache && !input.asyncBackground) {
    const cachedRun = await findCachedAnalysisRun({
      organizationId: input.organizationId,
      cacheKey,
    });
    if (cachedRun?.resultSnapshot) {
      return {
        ...cachedRun.resultSnapshot,
        runId: String(cachedRun.id),
        runCode: cachedRun.runCode,
        cached: true,
        executionMs: Date.now() - start,
      };
    }
  }

  const runRow = await createAnalysisRunRecord({
    organizationId: input.organizationId,
    savedAnalysisId: input.savedAnalysisId ?? null,
    requestedByUserId: input.actorUserId,
    datasetSourceType: input.sourceType,
    datasetRefId: input.sourceId,
    datasetVersion: dataset.source.dataVersion,
    cacheKey,
    status: input.asyncBackground ? 'QUEUED' : 'RUNNING',
    configSnapshot: {
      pivotConfig: input.pivotConfig,
      filterConfig: input.filterConfig,
      chartConfig: input.chartConfig,
    },
  });

  const finalizeExecution = async (): Promise<AnalysisExecutionResult> => {
    try {
      const computed = executeAnalysisEngine({
        runId: String(runRow.id),
        runCode: runRow.runCode,
        source: dataset.source,
        fields: dataset.fields,
        rows: dataset.rows,
        pivotConfig: input.pivotConfig,
        filterConfig: input.filterConfig,
        chartConfig: input.chartConfig,
        page,
        pageSize,
      });

      const executionMs = Math.max(1, Date.now() - start);
      const result: AnalysisExecutionResult = {
        ...computed,
        cached: false,
        executionMs,
      };

      await markAnalysisRunCompleted({
        runId: runRow.id,
        totalSourceRows: computed.summary.totalSourceRows,
        filteredRows: computed.summary.filteredRows,
        resultRowsCount: computed.pivot.totalPivotRows,
        executionMs,
        resultSnapshot: result,
      });

      await recordOrganizationAuditEvent({
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        action: 'analysis.executed',
        result: 'success',
        targetType: 'analysis_run',
        targetId: String(runRow.id),
        details: {
          runCode: runRow.runCode,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          totalSourceRows: computed.summary.totalSourceRows,
          filteredRows: computed.summary.filteredRows,
          resultRowsCount: computed.pivot.totalPivotRows,
          executionMs,
        },
        requestId: input.requestId,
      }).catch(() => undefined);

      return result;
    } catch (err) {
      await markAnalysisRunFailed({
        runId: runRow.id,
        executionMs: Math.max(1, Date.now() - start),
        errorMessage: err instanceof Error ? err.message : 'Analysis failed.',
      }).catch(() => undefined);
      throw err;
    }
  };

  if (input.asyncBackground) {
    setImmediate(() => {
      void finalizeExecution().catch(() => undefined);
    });
    return {
      runId: String(runRow.id),
      runCode: runRow.runCode,
      status: 'QUEUED',
      cached: false,
      executionMs: Date.now() - start,
      source: dataset.source,
      appliedFiltersSummary: [],
      pivot: {
        rowFields: [],
        columnKeys: [],
        valueHeaders: [],
        rows: [],
        grandTotals: {},
        columnTotals: {},
        page,
        pageSize,
        totalPivotRows: 0,
        totalPages: 1,
      },
      summary: {
        totalSourceRows: dataset.rows.length,
        filteredRows: 0,
        uniqueRecords: 0,
        missingCounts: [],
        numericStats: [],
        categoryDistributions: [],
        dateTrends: null,
      },
      chart: {
        chartType: input.chartConfig.chartType,
        title: input.chartConfig.title,
        categories: [],
        series: [],
        timeSeriesComparison: null,
      },
    };
  }

  return finalizeExecution();
}

export async function listSavedAnalyses(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  page: number;
  limit: number;
  scopeFilter?: SavedAnalysisScope;
}): Promise<PaginatedResult<SavedAnalysisRecord>> {
  return listSavedAnalysesForActor(input);
}

export async function getSavedAnalysisDetail(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<SavedAnalysisRecord> {
  return getSavedAnalysisForActor(input);
}

export async function saveNewAnalysis(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  title: string;
  description?: string | null;
  scope?: SavedAnalysisScope;
  sourceType: AnalysisSourceType;
  sourceId: string;
  pivotConfig: AnalysisPivotConfig;
  filterConfig: AnalysisFilterConfig;
  chartConfig: AnalysisChartConfig;
  requestId?: string;
}): Promise<SavedAnalysisRecord> {
  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  const requestedScope: SavedAnalysisScope =
    input.scope === 'organization' && isAdmin ? 'organization' : 'private';

  const dataset = await loadAnalysisDataset({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    approvedOnly: input.filterConfig.approvedOnly,
  });

  const executed = executeAnalysisEngine({
    source: dataset.source,
    fields: dataset.fields,
    rows: dataset.rows,
    pivotConfig: input.pivotConfig,
    filterConfig: input.filterConfig,
    chartConfig: input.chartConfig,
    page: 1,
    pageSize: 50,
  });

  const created = await createSavedAnalysisRecord({
    organizationId: input.organizationId,
    createdByUserId: input.actorUserId,
    title: input.title,
    description: input.description ?? null,
    scope: requestedScope,
    datasetSourceType: input.sourceType,
    datasetRefId: input.sourceId,
    datasetName: dataset.source.datasetName,
    datasetVersion: dataset.source.dataVersion,
    pivotConfig: input.pivotConfig,
    filterConfig: input.filterConfig,
    chartConfig: input.chartConfig,
    lastSummary: executed.summary,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.created',
    result: 'success',
    targetType: 'saved_analysis',
    targetId: created.id,
    details: {
      title: created.title,
      scope: created.scope,
      datasetSourceType: created.datasetSourceType,
      datasetRefId: created.datasetRefId,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return created;
}

export async function updateExistingSavedAnalysis(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: string;
  grantedPermissions: readonly GranularPermissionCode[];
  title?: string;
  description?: string | null;
  scope?: SavedAnalysisScope;
  sourceType?: AnalysisSourceType;
  sourceId?: string;
  pivotConfig?: AnalysisPivotConfig;
  filterConfig?: AnalysisFilterConfig;
  chartConfig?: AnalysisChartConfig;
  requestId?: string;
}): Promise<SavedAnalysisRecord> {
  const existing = await getSavedAnalysisForActor({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });

  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  const hasExplicitEdit =
    isAdmin || input.grantedPermissions.includes('analysis:edit');
  const isOwner = Number(existing.createdByUserId) === input.actorUserId;

  // Preserve granular RBAC ceiling: org_user with analysis:create can edit their OWN private analysis;
  // editing org-shared or another user's analysis requires analysis:edit / admin role.
  if (!hasExplicitEdit) {
    if (!isOwner || existing.scope !== 'private') {
      throw new AuthorizationError(
        'Editing shared or another user’s saved analysis requires analysis:edit permission.',
      );
    }
  }

  const nextSourceType = input.sourceType ?? existing.datasetSourceType;
  const nextSourceId = input.sourceId ?? existing.datasetRefId;
  const nextPivot = input.pivotConfig ?? existing.pivotConfig;
  const nextFilter = input.filterConfig ?? existing.filterConfig;
  const nextChart = input.chartConfig ?? existing.chartConfig;
  const nextScope: SavedAnalysisScope =
    input.scope === 'organization' && isAdmin
      ? 'organization'
      : input.scope === 'private'
        ? 'private'
        : existing.scope;

  const dataset = await loadAnalysisDataset({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceType: nextSourceType,
    sourceId: nextSourceId,
    approvedOnly: nextFilter.approvedOnly,
  });

  const executed = executeAnalysisEngine({
    source: dataset.source,
    fields: dataset.fields,
    rows: dataset.rows,
    pivotConfig: nextPivot,
    filterConfig: nextFilter,
    chartConfig: nextChart,
    page: 1,
    pageSize: 50,
  });

  const updated = await updateSavedAnalysisRecord({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    title: input.title,
    description: input.description,
    scope: nextScope,
    datasetSourceType: nextSourceType,
    datasetRefId: nextSourceId,
    datasetName: dataset.source.datasetName,
    datasetVersion: dataset.source.dataVersion,
    pivotConfig: nextPivot,
    filterConfig: nextFilter,
    chartConfig: nextChart,
    lastSummary: executed.summary,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.updated',
    result: 'success',
    targetType: 'saved_analysis',
    targetId: updated.id,
    details: { title: updated.title, scope: updated.scope },
    requestId: input.requestId,
  }).catch(() => undefined);

  return updated;
}

export async function duplicateSavedAnalysis(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: string;
  title?: string;
  requestId?: string;
}): Promise<SavedAnalysisRecord> {
  const existing = await getSavedAnalysisForActor({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });

  const copyTitle = input.title?.trim() || `${existing.title} (Copy)`;
  const duplicated = await createSavedAnalysisRecord({
    organizationId: input.organizationId,
    createdByUserId: input.actorUserId,
    title: copyTitle,
    description: existing.description,
    scope: 'private',
    datasetSourceType: existing.datasetSourceType,
    datasetRefId: existing.datasetRefId,
    datasetName: existing.datasetName,
    datasetVersion: existing.datasetVersion,
    pivotConfig: existing.pivotConfig,
    filterConfig: existing.filterConfig,
    chartConfig: existing.chartConfig,
    lastSummary: existing.lastSummary,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.duplicated',
    result: 'success',
    targetType: 'saved_analysis',
    targetId: duplicated.id,
    details: { sourceAnalysisId: existing.id, title: duplicated.title },
    requestId: input.requestId,
  }).catch(() => undefined);

  return duplicated;
}

export async function removeSavedAnalysis(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: string;
  grantedPermissions: readonly GranularPermissionCode[];
  requestId?: string;
}): Promise<void> {
  const existing = await getSavedAnalysisForActor({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });

  const isAdmin =
    input.actorRole === 'org_admin' || input.actorRole === 'super_admin';
  const hasExplicitDelete =
    isAdmin || input.grantedPermissions.includes('analysis:delete');
  const isOwner = Number(existing.createdByUserId) === input.actorUserId;

  if (!hasExplicitDelete) {
    if (!isOwner || existing.scope !== 'private') {
      throw new AuthorizationError(
        'Deleting shared or another user’s saved analysis requires analysis:delete permission.',
      );
    }
  }

  await deleteSavedAnalysisRecord({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.deleted',
    result: 'success',
    targetType: 'saved_analysis',
    targetId: existing.id,
    details: { title: existing.title },
    requestId: input.requestId,
  }).catch(() => undefined);
}

export async function approveSavedAnalysisForOrg(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<SavedAnalysisRecord> {
  const existing = await getSavedAnalysisForActor({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });

  const approved = await approveSavedAnalysisRecord({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    approvedByUserId: input.actorUserId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.approved',
    result: 'success',
    targetType: 'saved_analysis',
    targetId: existing.id,
    details: { title: approved.title },
    requestId: input.requestId,
  }).catch(() => undefined);

  return approved;
}

export async function submitSavedAnalysisForApproval(input: {
  organizationId: number;
  analysisId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  title?: string;
  summary?: string;
  changeNotes?: string;
  requestId?: string;
}): Promise<{
  analysis: SavedAnalysisRecord;
  submission: SubmissionDetailBundle;
}> {
  const existing = await getSavedAnalysisForActor({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });

  const payloadSnapshot: Record<string, unknown> = {
    analysisId: existing.id,
    datasetSourceType: existing.datasetSourceType,
    datasetRefId: existing.datasetRefId,
    datasetName: existing.datasetName,
    datasetVersion: existing.datasetVersion,
    scope: existing.scope,
    pivotConfig: existing.pivotConfig,
    filterConfig: existing.filterConfig,
    chartConfig: existing.chartConfig,
    summary: existing.lastSummary,
    totalSourceRows: existing.lastSummary?.totalSourceRows ?? 0,
    filteredRows: existing.lastSummary?.filteredRows ?? 0,
    uniqueRecords: existing.lastSummary?.uniqueRecords ?? 0,
  };

  const title = (input.title?.trim() || existing.title).slice(0, 140);
  const summary =
    input.summary?.trim() ||
    existing.description ||
    `Analysis report on "${existing.datasetName}" (${existing.lastSummary?.filteredRows ?? 0} filtered rows).`;

  const canReviewAllOrg =
    input.actorRole === 'super_admin' || input.actorRole === 'org_admin';

  let existingLinkedStatus: string | null = null;
  let existingLinkedId: number | null = null;
  if (existing.linkedSubmissionId) {
    try {
      const priorBundle = await getSubmissionDetailBundle({
        organizationId: input.organizationId,
        submissionId: Number(existing.linkedSubmissionId),
        actorUserId: input.actorUserId,
        canReviewAllOrg,
        centralServerConfigured:
          getActiveCentralServerTransport().isConfigured(),
      });
      existingLinkedId = Number(priorBundle.submission.id);
      existingLinkedStatus = priorBundle.submission.status;
    } catch {
      existingLinkedId = null;
      existingLinkedStatus = null;
    }
  }

  const submissionRecord =
    existingLinkedId &&
    (existingLinkedStatus === 'REJECTED' ||
      existingLinkedStatus === 'WITHDRAWN')
      ? await resubmitRejectedSubmission({
          organizationId: input.organizationId,
          submissionId: existingLinkedId,
          title,
          summary,
          payload: payloadSnapshot,
          changeNotes:
            input.changeNotes?.trim() ||
            `Revised and resubmitted analysis report "${title}".`,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          requestId: input.requestId,
        })
      : await createOrSaveSubmission({
          organizationId: input.organizationId,
          submissionType: 'analysis_report',
          title,
          summary,
          sourceRecordRef: `ANL-${existing.id}`,
          payload: payloadSnapshot,
          action: 'submit',
          parentSubmissionId:
            existingLinkedId && existingLinkedStatus === 'APPROVED'
              ? existingLinkedId
              : null,
          idempotencyKey:
            existingLinkedId && existingLinkedStatus === 'APPROVED'
              ? undefined
              : `analysis-${existing.id}-u${existing.updatedAt}`,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          requestId: input.requestId,
        });

  const updatedAnalysis = await setSavedAnalysisLinkedSubmission({
    organizationId: input.organizationId,
    analysisId: input.analysisId,
    submissionId: Number(submissionRecord.id),
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.submitted_for_approval',
    result: 'success',
    targetType: 'saved_analysis',
    targetId: existing.id,
    details: {
      title,
      submissionId: submissionRecord.id,
      version: submissionRecord.currentVersion,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const bundle = await getSubmissionDetailBundle({
    organizationId: input.organizationId,
    submissionId: Number(submissionRecord.id),
    actorUserId: input.actorUserId,
    canReviewAllOrg,
    centralServerConfigured:
      getActiveCentralServerTransport().isConfigured(),
  });

  return { analysis: updatedAnalysis, submission: bundle };
}

export async function listAnalysisRuns(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  page: number;
  limit: number;
}): Promise<PaginatedResult<AnalysisRunHistoryRecord>> {
  return listAnalysisRunHistoryForActor(input);
}

export async function getAnalysisRunDetail(input: {
  organizationId: number;
  runId: number;
  actorUserId: number;
  actorRole: string;
}): Promise<{
  record: AnalysisRunHistoryRecord;
  resultSnapshot: AnalysisExecutionResult | null;
}> {
  return getAnalysisRunByIdForActor(input);
}

export async function exportAnalysisReportViaModule006(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  format: 'xlsx' | 'csv' | 'pdf';
  title: string;
  sourceType: AnalysisSourceType;
  sourceId: string;
  pivotConfig: AnalysisPivotConfig;
  filterConfig: AnalysisFilterConfig;
  chartConfig: AnalysisChartConfig;
  formattingOptions?: PdfFormattingOptions;
  processImmediately?: boolean;
  requestId?: string;
}): Promise<ExportJobRecord> {
  // Pre-validate dataset access and pivot compatibility before queueing export job
  const dataset = await loadAnalysisDataset({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    approvedOnly: input.filterConfig.approvedOnly,
  });
  validatePivotConfiguration(dataset.fields, input.pivotConfig);

  const job = await requestBackgroundExport({
    organizationId: input.organizationId,
    requestedByUserId: input.actorUserId,
    actorRole: input.actorRole,
    sourceModuleId: 'm2-analysis',
    resourceType: 'analysis_pivot_report',
    format: input.format,
    title: input.title,
    filters: {
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      pivotConfig: input.pivotConfig,
      filterConfig: input.filterConfig,
      chartConfig: input.chartConfig,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      failOnEmpty: false,
    },
    formattingOptions: input.formattingOptions ?? {
      orientation: 'landscape',
      includeSummary: true,
      includePageNumbers: true,
      subtitle: `${dataset.source.datasetName} (${dataset.source.formOrSourceName})`,
    },
    requestId: input.requestId,
  });

  if (input.processImmediately !== false) {
    await processExportQueueBatch({ minQueueAgeMs: 0 });
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'analysis.exported',
    result: 'success',
    targetType: 'export_job',
    targetId: job.id,
    details: {
      exportCode: job.exportCode,
      format: input.format,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  // Fetch refreshed status after immediate processing
  const { getExportJobById } = await import('../../db/storageRepository.ts');
  const refreshed = await getExportJobById(input.organizationId, Number(job.id));
  return refreshed ?? job;
}
