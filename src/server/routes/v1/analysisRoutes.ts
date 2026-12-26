import { Router } from 'express';
import { z } from 'zod';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type {
  AnalysisSourceType,
} from '../../../shared/types/analysis.ts';
import type { GranularPermissionCode } from '../../../shared/types/tenant.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import {
  RateLimitError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireActiveSubscription,
  requireAuth,
  requireModuleAction,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  approveSavedAnalysisForOrg,
  exportAnalysisReportViaModule006,
  getAnalysisDashboardSummary,
  getAnalysisRunDetail,
  getSavedAnalysisDetail,
  inspectSourceSchemaForActor,
  listAnalysisRuns,
  listSavedAnalyses,
  listSourcesForActor,
  removeSavedAnalysis,
  runDynamicAnalysis,
  saveNewAnalysis,
  submitSavedAnalysisForApproval,
  updateExistingSavedAnalysis,
  duplicateSavedAnalysis,
} from '../../services/analysisService.ts';
import { listExportJobsPaginated } from '../../../db/storageRepository.ts';

const SourceTypeSchema = z.enum([
  'collect_form',
  'approved_submissions',
  'validation_job',
  'stored_excel',
  'stored_csv',
  'saved_analysis',
]);

const PaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
});

const ValueIndicatorSchema = z.object({
  id: z.string().trim().min(1).max(64),
  fieldKey: z.string().trim().min(1).max(120),
  label: z.string().trim().max(120).optional(),
  aggregation: z.enum([
    'COUNT',
    'SUM',
    'AVERAGE',
    'MINIMUM',
    'MAXIMUM',
    'DISTINCT_COUNT',
    'PERCENTAGE',
  ]),
  percentageBasis: z.enum(['grand_total', 'row_total']).optional(),
});

const TimeSeriesSchema = z.object({
  enabled: z.boolean(),
  dateFieldKey: z.string().trim().min(1).max(120),
  granularity: z.enum(['day', 'week', 'month', 'quarter', 'year']),
  comparePreviousPeriod: z.boolean().optional(),
});

const PivotConfigSchema = z.object({
  rows: z.array(z.string().trim().min(1).max(120)).max(6).default([]),
  columns: z.array(z.string().trim().min(1).max(120)).max(4).default([]),
  values: z.array(ValueIndicatorSchema).max(12).default([]),
  timeSeries: TimeSeriesSchema.nullable().optional(),
  includeTotals: z.boolean().optional().default(true),
  sortBy: z
    .object({
      key: z.string().trim().min(1).max(120),
      direction: z.enum(['asc', 'desc']),
    })
    .nullable()
    .optional(),
});

const FilterRuleSchema = z.object({
  id: z.string().trim().min(1).max(64),
  fieldKey: z.string().trim().min(1).max(120),
  operator: z.enum([
    'eq',
    'neq',
    'in',
    'contains',
    'gte',
    'lte',
    'between',
    'is_null',
    'not_null',
  ]),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  valueTo: z.union([z.string(), z.number(), z.null()]).optional(),
  values: z.array(z.string()).max(200).optional(),
});

const FilterConfigSchema = z.object({
  approvedOnly: z.boolean().optional(),
  dateRange: z
    .object({
      fieldKey: z.string().trim().max(120).nullable().optional(),
      from: z.string().trim().max(48).nullable().optional(),
      to: z.string().trim().max(48).nullable().optional(),
    })
    .nullable()
    .optional(),
  rules: z.array(FilterRuleSchema).max(40).default([]),
});

const ChartConfigSchema = z.object({
  chartType: z.enum([
    'bar',
    'horizontal_bar',
    'line',
    'pie',
    'doughnut',
    'area',
    'stacked_bar',
    'grouped_bar',
  ]),
  title: z.string().trim().max(160).default('Analysis Visualization'),
  categoryFieldKey: z.string().trim().max(120).nullable().optional(),
  indicatorIds: z.array(z.string().trim().max(64)).max(12).optional(),
  showLegend: z.boolean().default(true),
  showDataLabels: z.boolean().default(false),
  orientation: z.enum(['vertical', 'horizontal']).optional(),
});

const ExecuteAnalysisSchema = z.object({
  sourceType: SourceTypeSchema,
  sourceId: z.string().trim().min(1).max(120),
  pivotConfig: PivotConfigSchema,
  filterConfig: FilterConfigSchema.default({ rules: [] }),
  chartConfig: ChartConfigSchema.default({
    chartType: 'bar',
    title: 'Analysis Visualization',
    showLegend: true,
    showDataLabels: false,
  }),
  savedAnalysisId: z.coerce.number().int().positive().nullable().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(200).default(50),
  bypassCache: z.boolean().optional().default(false),
  asyncBackground: z.boolean().optional().default(false),
});

const SaveAnalysisSchema = z.object({
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(1000).nullable().optional(),
  scope: z.enum(['private', 'organization']).default('private'),
  sourceType: SourceTypeSchema,
  sourceId: z.string().trim().min(1).max(120),
  pivotConfig: PivotConfigSchema,
  filterConfig: FilterConfigSchema.default({ rules: [] }),
  chartConfig: ChartConfigSchema,
});

const UpdateSavedAnalysisSchema = z.object({
  title: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  scope: z.enum(['private', 'organization']).optional(),
  sourceType: SourceTypeSchema.optional(),
  sourceId: z.string().trim().min(1).max(120).optional(),
  pivotConfig: PivotConfigSchema.optional(),
  filterConfig: FilterConfigSchema.optional(),
  chartConfig: ChartConfigSchema.optional(),
});

const ExportAnalysisSchema = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf']),
  title: z.string().trim().min(3).max(140),
  sourceType: SourceTypeSchema,
  sourceId: z.string().trim().min(1).max(120),
  pivotConfig: PivotConfigSchema,
  filterConfig: FilterConfigSchema.default({ rules: [] }),
  chartConfig: ChartConfigSchema,
  formattingOptions: z
    .object({
      orientation: z.enum(['portrait', 'landscape']).optional(),
      subtitle: z.string().trim().max(140).optional(),
      includeSummary: z.boolean().optional(),
      includePageNumbers: z.boolean().optional(),
    })
    .optional(),
  processImmediately: z.boolean().optional().default(true),
});

function parsePositiveInt(raw: string, label: string): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${label}.`);
  }
  return num;
}

export function createAnalysisRouter(): Router {
  const router = Router();
  const analysisRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 180,
    windowMs: 60_000,
  });

  // Base security, tenant isolation, module access, and subscription gate
  router.use(
    '/analysis',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:analysis:access'),
    requireModuleAction('analysis', 'view'),
    requireActiveSubscription('analysis'),
  );

  router.get('/analysis/ping', (req, res) => {
    return sendSuccess(req, res, {
      moduleId: 'm2-analysis',
      status: 'operational',
      organizationId: req.tenantContext!.organizationId,
    });
  });

  router.get('/analysis/check', (req, res) => {
    return sendSuccess(req, res, {
      moduleId: 'm2-analysis',
      status: 'operational',
      organizationId: req.tenantContext!.organizationId,
    });
  });

  router.get('/analysis/dashboard', async (req, res, next) => {
    try {
      const data = await getAnalysisDashboardSummary({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
      });
      return sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/analysis/sources', async (req, res, next) => {
    try {
      const sources = await listSourcesForActor({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
      });
      return sendSuccess(req, res, { items: sources });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/analysis/sources/:sourceType/:sourceId/schema',
    async (req, res, next) => {
      try {
        const parsedType = SourceTypeSchema.safeParse(req.params.sourceType);
        if (!parsedType.success) {
          throw new ValidationError('Invalid dataset source type.');
        }
        const sourceId = decodeURIComponent(req.params.sourceId ?? '').trim();
        if (!sourceId) {
          throw new ValidationError('Dataset source ID is required.');
        }
        const approvedOnly = req.query.approvedOnly === 'true';
        const schema = await inspectSourceSchemaForActor({
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          sourceType: parsedType.data as AnalysisSourceType,
          sourceId,
          approvedOnly,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, schema);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/analysis/execute', async (req, res, next) => {
    try {
      const rl = analysisRateLimiter.consume(
        `analysis-exec:${req.tenantContext!.organizationId}:${req.principal!.userId}`,
      );
      if (!rl.allowed) {
        throw new RateLimitError(
          rl.retryAfterSeconds,
          'Analysis query rate limit exceeded. Please wait briefly before running again.',
        );
      }

      const parsed = ExecuteAnalysisSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Invalid analysis query configuration.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const result = await runDynamicAnalysis({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        sourceType: parsed.data.sourceType,
        sourceId: parsed.data.sourceId,
        pivotConfig: parsed.data.pivotConfig,
        filterConfig: parsed.data.filterConfig,
        chartConfig: parsed.data.chartConfig,
        savedAnalysisId: parsed.data.savedAnalysisId ?? null,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        bypassCache: parsed.data.bypassCache,
        asyncBackground: parsed.data.asyncBackground,
        requestId: req.requestId,
      });

      return sendSuccess(
        req,
        res,
        result,
        result.status === 'QUEUED' ? 202 : 200,
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/analysis/runs', async (req, res, next) => {
    try {
      const parsed = PaginationSchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid pagination parameters.');
      }
      const runs = await listAnalysisRuns({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        page: parsed.data.page,
        limit: parsed.data.limit,
      });
      return sendSuccess(req, res, runs);
    } catch (err) {
      next(err);
    }
  });

  router.get('/analysis/runs/:runId', async (req, res, next) => {
    try {
      const runId = parsePositiveInt(req.params.runId, 'runId');
      const detail = await getAnalysisRunDetail({
        organizationId: Number(req.tenantContext!.organizationId),
        runId,
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
      });
      return sendSuccess(req, res, detail);
    } catch (err) {
      next(err);
    }
  });

  router.get('/analysis/saved', async (req, res, next) => {
    try {
      const parsed = PaginationSchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid pagination parameters.');
      }
      const scopeFilter =
        req.query.scope === 'private' || req.query.scope === 'organization'
          ? req.query.scope
          : undefined;

      const saved = await listSavedAnalyses({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        page: parsed.data.page,
        limit: parsed.data.limit,
        scopeFilter,
      });
      return sendSuccess(req, res, saved);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/analysis/saved',
    requireModuleAction('analysis', 'create'),
    async (req, res, next) => {
      try {
        const parsed = SaveAnalysisSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the saved analysis fields.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const created = await saveNewAnalysis({
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          title: parsed.data.title,
          description: parsed.data.description,
          scope: parsed.data.scope,
          sourceType: parsed.data.sourceType,
          sourceId: parsed.data.sourceId,
          pivotConfig: parsed.data.pivotConfig,
          filterConfig: parsed.data.filterConfig,
          chartConfig: parsed.data.chartConfig,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, created, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/analysis/saved/:analysisId', async (req, res, next) => {
    try {
      const analysisId = parsePositiveInt(req.params.analysisId, 'analysisId');
      const detail = await getSavedAnalysisDetail({
        organizationId: Number(req.tenantContext!.organizationId),
        analysisId,
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
      });
      return sendSuccess(req, res, detail);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/analysis/saved/:analysisId',
    requireModuleAction('analysis', 'create'),
    async (req, res, next) => {
      try {
        const analysisId = parsePositiveInt(
          req.params.analysisId,
          'analysisId',
        );
        const parsed = UpdateSavedAnalysisSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid saved analysis update payload.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const canEditAll = await evaluateMemberModulePermission({
          organizationId: Number(req.tenantContext!.organizationId),
          userId: Number(req.principal!.userId),
          effectiveRole: req.tenantContext!.effectiveRole,
          domain: 'analysis',
          action: 'edit',
        });
        const grantedPermissions: GranularPermissionCode[] = canEditAll
          ? ['analysis:view', 'analysis:create', 'analysis:edit']
          : ['analysis:view', 'analysis:create'];

        const updated = await updateExistingSavedAnalysis({
          organizationId: Number(req.tenantContext!.organizationId),
          analysisId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          grantedPermissions,
          title: parsed.data.title,
          description: parsed.data.description,
          scope: parsed.data.scope,
          sourceType: parsed.data.sourceType,
          sourceId: parsed.data.sourceId,
          pivotConfig: parsed.data.pivotConfig,
          filterConfig: parsed.data.filterConfig,
          chartConfig: parsed.data.chartConfig,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/analysis/saved/:analysisId/duplicate',
    requireModuleAction('analysis', 'create'),
    async (req, res, next) => {
      try {
        const analysisId = parsePositiveInt(
          req.params.analysisId,
          'analysisId',
        );
        const title =
          typeof req.body?.title === 'string' ? req.body.title : undefined;
        const duplicated = await duplicateSavedAnalysis({
          organizationId: Number(req.tenantContext!.organizationId),
          analysisId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          title,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, duplicated, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/analysis/saved/:analysisId',
    requireModuleAction('analysis', 'create'),
    async (req, res, next) => {
      try {
        const analysisId = parsePositiveInt(
          req.params.analysisId,
          'analysisId',
        );
        const canDeleteAll = await evaluateMemberModulePermission({
          organizationId: Number(req.tenantContext!.organizationId),
          userId: Number(req.principal!.userId),
          effectiveRole: req.tenantContext!.effectiveRole,
          domain: 'analysis',
          action: 'delete',
        });
        const grantedPermissions: GranularPermissionCode[] = canDeleteAll
          ? ['analysis:view', 'analysis:create', 'analysis:delete']
          : ['analysis:view', 'analysis:create'];

        await removeSavedAnalysis({
          organizationId: Number(req.tenantContext!.organizationId),
          analysisId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          grantedPermissions,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { deleted: true, id: String(analysisId) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/analysis/saved/:analysisId/approve',
    requireModuleAction('analysis', 'approve'),
    async (req, res, next) => {
      try {
        const analysisId = parsePositiveInt(
          req.params.analysisId,
          'analysisId',
        );
        const approved = await approveSavedAnalysisForOrg({
          organizationId: Number(req.tenantContext!.organizationId),
          analysisId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, approved);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/analysis/saved/:analysisId/submit',
    requireModuleAction('analysis', 'create'),
    async (req, res, next) => {
      try {
        const analysisId = parsePositiveInt(
          req.params.analysisId,
          'analysisId',
        );
        const bodySchema = z.object({
          title: z.string().trim().min(2).max(140).optional(),
          summary: z.string().trim().max(1000).optional(),
          changeNotes: z.string().trim().max(500).optional(),
        });
        const parsed = bodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid analysis submission details.');
        }

        const result = await submitSavedAnalysisForApproval({
          organizationId: Number(req.tenantContext!.organizationId),
          analysisId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          title: parsed.data.title,
          summary: parsed.data.summary,
          changeNotes: parsed.data.changeNotes,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/analysis/export',
    requireModuleAction('analysis', 'export'),
    requireModuleAction('reports', 'export'),
    requirePermission('org:exports:create'),
    async (req, res, next) => {
      try {
        const parsed = ExportAnalysisSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid M2 Analysis export request.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const job = await exportAnalysisReportViaModule006({
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          format: parsed.data.format,
          title: parsed.data.title,
          sourceType: parsed.data.sourceType,
          sourceId: parsed.data.sourceId,
          pivotConfig: parsed.data.pivotConfig,
          filterConfig: parsed.data.filterConfig,
          chartConfig: parsed.data.chartConfig,
          formattingOptions: parsed.data.formattingOptions,
          processImmediately: parsed.data.processImmediately,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, job, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/analysis/exports', async (req, res, next) => {
    try {
      const parsed = PaginationSchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid pagination parameters.');
      }
      const all = await listExportJobsPaginated({
        organizationId: Number(req.tenantContext!.organizationId),
        page: parsed.data.page,
        limit: parsed.data.limit,
      });
      return sendSuccess(req, res, {
        ...all,
        items: all.items.filter((j) => j.sourceModuleId === 'm2-analysis'),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
