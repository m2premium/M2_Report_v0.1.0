import { Router } from 'express';
import { z } from 'zod';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type {
  DateRangePreset,
  ReportCategoryId,
  ReportingModuleFilter,
} from '../../../shared/types/reporting.ts';
import {
  AuthorizationError,
  RateLimitError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import {
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  getOrgAdminDashboardData,
  getOrgUserDashboardData,
  getSuperAdminDashboardData,
} from '../../services/dashboardService.ts';
import {
  deleteSavedReport,
  executeUnifiedReport,
  exportUnifiedReportViaModule006,
  getReportRunDetail,
  getReportingMetadataForActor,
  listReportRuns,
  listSavedReports,
  saveUnifiedReportDefinition,
} from '../../services/reportingService.ts';

const DatePresetSchema = z.enum([
  'today',
  'last_7_days',
  'last_30_days',
  'this_month',
  'previous_month',
  'custom',
]);

const ModuleFilterSchema = z.enum([
  'all',
  'm2-validation',
  'm2-collect',
  'm2-analysis',
  'm2-approval',
]);

const ReportCategorySchema = z.enum([
  'validation_activities',
  'collect_submissions',
  'approved_submissions',
  'rejected_submissions',
  'user_activities',
  'organization_activities',
  'analysis_results',
  'synchronization_activities',
  'attendance_activities',
]);

const DashboardQuerySchema = z.object({
  preset: DatePresetSchema.optional(),
  fromDate: z.string().trim().max(40).optional(),
  toDate: z.string().trim().max(40).optional(),
  organizationId: z.string().trim().max(24).optional(),
  module: ModuleFilterSchema.optional(),
});

const ReportFiltersSchema = z.object({
  category: ReportCategorySchema,
  preset: DatePresetSchema.optional(),
  fromDate: z.string().trim().max(40).optional(),
  toDate: z.string().trim().max(40).optional(),
  organizationId: z.string().trim().max(24).optional(),
  userId: z.string().trim().max(24).optional(),
  module: ModuleFilterSchema.optional(),
  validationJobId: z.string().trim().max(24).optional(),
  formId: z.string().trim().max(24).optional(),
  approvalStatus: z.string().trim().max(40).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  asyncBackground: z.boolean().optional(),
  savedReportId: z.coerce.number().int().positive().optional(),
});

const SaveReportSchema = z.object({
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(400).optional().nullable(),
  scope: z.enum(['platform', 'organization', 'private']).optional(),
  filters: ReportFiltersSchema.omit({
    page: true,
    pageSize: true,
    asyncBackground: true,
    savedReportId: true,
  }),
});

const ExportReportSchema = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf']),
  title: z.string().trim().min(3).max(140),
  filters: ReportFiltersSchema,
  formattingOptions: z
    .object({
      orientation: z.enum(['portrait', 'landscape']).optional(),
      subtitle: z.string().trim().max(140).optional(),
      includeSummary: z.boolean().optional(),
      includePageNumbers: z.boolean().optional(),
    })
    .optional(),
  processImmediately: z.boolean().optional(),
});

const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(20),
});

export function createReportingRouter(): Router {
  const router = Router();
  const reportLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 120,
    windowMs: 60_000,
  });

  // --- Role-Specific Live Dashboards ---

  router.get(
    '/reports/dashboards/super-admin',
    requireAuth,
    requirePermission('platform:orgs:read_all'),
    async (req, res, next) => {
      try {
        const parsed = DashboardQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid dashboard filter query.');
        }

        const principal = req.principal!;
        const data = await getSuperAdminDashboardData({
          actorUserId: Number(principal.userId),
          actorRole: principal.platformRole,
          query: {
            preset: parsed.data.preset as DateRangePreset | undefined,
            fromDate: parsed.data.fromDate,
            toDate: parsed.data.toDate,
            organizationId: parsed.data.organizationId,
            module: parsed.data.module as ReportingModuleFilter | undefined,
          },
        });
        return sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/reports/dashboards/org-admin',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:reports:read'),
    async (req, res, next) => {
      try {
        const parsed = DashboardQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid dashboard filter query.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const data = await getOrgAdminDashboardData({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          query: {
            preset: parsed.data.preset as DateRangePreset | undefined,
            fromDate: parsed.data.fromDate,
            toDate: parsed.data.toDate,
            module: parsed.data.module as ReportingModuleFilter | undefined,
          },
        });
        return sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/reports/dashboards/org-user',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const parsed = DashboardQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid dashboard filter query.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const data = await getOrgUserDashboardData({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          query: {
            preset: parsed.data.preset as DateRangePreset | undefined,
            fromDate: parsed.data.fromDate,
            toDate: parsed.data.toDate,
            module: parsed.data.module as ReportingModuleFilter | undefined,
          },
        });
        return sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  // Unified role-aware dashboard endpoint
  router.get(
    '/reports/dashboard',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const parsed = DashboardQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid dashboard filter query.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const query = {
          preset: parsed.data.preset as DateRangePreset | undefined,
          fromDate: parsed.data.fromDate,
          toDate: parsed.data.toDate,
          organizationId: parsed.data.organizationId,
          module: parsed.data.module as ReportingModuleFilter | undefined,
        };

        if (principal.platformRole === 'super_admin' && (!tenant || parsed.data.organizationId)) {
          const data = await getSuperAdminDashboardData({
            actorUserId: Number(principal.userId),
            actorRole: principal.platformRole,
            query,
          });
          return sendSuccess(req, res, data);
        }

        if (!tenant) {
          if (principal.platformRole === 'super_admin') {
            const data = await getSuperAdminDashboardData({
              actorUserId: Number(principal.userId),
              actorRole: principal.platformRole,
              query,
            });
            return sendSuccess(req, res, data);
          }
          throw new AuthorizationError(
            'Select an active organization workspace to view your dashboard.',
          );
        }

        if (
          tenant.effectiveRole === 'org_admin' ||
          tenant.effectiveRole === 'super_admin'
        ) {
          const data = await getOrgAdminDashboardData({
            organizationId: Number(tenant.organizationId),
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            query,
          });
          return sendSuccess(req, res, data);
        }

        const data = await getOrgUserDashboardData({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          query,
        });
        return sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Unified Reporting Engine ---

  router.get(
    '/reports/metadata',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole !== 'super_admin' && !tenant) {
          throw new AuthorizationError(
            'Select an organization workspace to access reporting metadata.',
          );
        }

        const meta = await getReportingMetadataForActor({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
        });
        return sendSuccess(req, res, meta);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/reports/generate',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole !== 'super_admin' && !tenant) {
          throw new AuthorizationError(
            'Active organization workspace is required to generate reports.',
          );
        }

        const rate = reportLimiter.consume(`rpt-gen:${principal.userId}`);
        if (!rate.allowed) {
          throw new RateLimitError(rate.retryAfterSeconds);
        }

        const parsed = ReportFiltersSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid report parameters.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const result = await executeUnifiedReport({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
          filters: {
            ...parsed.data,
            category: parsed.data.category as ReportCategoryId,
            preset: parsed.data.preset as DateRangePreset | undefined,
            module: parsed.data.module as ReportingModuleFilter | undefined,
          },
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
    },
  );

  router.get(
    '/reports/runs',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole !== 'super_admin' && !tenant) {
          throw new AuthorizationError(
            'Active organization workspace is required.',
          );
        }

        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }

        const runs = await listReportRuns({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });
        return sendSuccess(req, res, runs);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/reports/runs/:runId',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const runId = Number(req.params.runId);
        if (!Number.isInteger(runId) || runId <= 0) {
          throw new ValidationError('Invalid report run identifier.');
        }
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        const detail = await getReportRunDetail({
          runId,
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
        });
        return sendSuccess(req, res, detail);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/reports/saved',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole !== 'super_admin' && !tenant) {
          throw new AuthorizationError(
            'Active organization workspace is required.',
          );
        }

        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid pagination parameters.');
        }

        const saved = await listSavedReports({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });
        return sendSuccess(req, res, saved);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/reports/saved',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole !== 'super_admin' && !tenant) {
          throw new AuthorizationError(
            'Active organization workspace is required.',
          );
        }

        const parsed = SaveReportSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid saved report details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const saved = await saveUnifiedReportDefinition({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
          title: parsed.data.title,
          description: parsed.data.description ?? null,
          scope: parsed.data.scope,
          filters: {
            ...parsed.data.filters,
            category: parsed.data.filters.category as ReportCategoryId,
            preset: parsed.data.filters.preset as DateRangePreset | undefined,
            module: parsed.data.filters.module as ReportingModuleFilter | undefined,
          },
          requestId: req.requestId,
        });

        return sendSuccess(req, res, saved, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/reports/saved/:savedReportId',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const savedReportId = Number(req.params.savedReportId);
        if (!Number.isInteger(savedReportId) || savedReportId <= 0) {
          throw new ValidationError('Invalid saved report identifier.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        await deleteSavedReport({
          savedReportId,
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { deleted: true, savedReportId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/reports/export',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('org:exports:create'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (effectiveRole !== 'super_admin' && !tenant) {
          throw new AuthorizationError(
            'Active organization workspace is required to export reports.',
          );
        }

        const rate = reportLimiter.consume(`rpt-exp:${principal.userId}`);
        if (!rate.allowed) {
          throw new RateLimitError(rate.retryAfterSeconds);
        }

        const parsed = ExportReportSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid report export request.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const job = await exportUnifiedReportViaModule006({
          actorRole: effectiveRole,
          actorUserId: Number(principal.userId),
          tenantOrganizationId: tenant ? Number(tenant.organizationId) : null,
          format: parsed.data.format,
          title: parsed.data.title,
          filters: {
            ...parsed.data.filters,
            category: parsed.data.filters.category as ReportCategoryId,
            preset: parsed.data.filters.preset as DateRangePreset | undefined,
            module: parsed.data.filters.module as ReportingModuleFilter | undefined,
          },
          formattingOptions: parsed.data.formattingOptions,
          processImmediately: parsed.data.processImmediately,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, { exportJob: job }, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
