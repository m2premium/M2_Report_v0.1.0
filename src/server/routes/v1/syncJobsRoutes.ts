import { Router } from 'express';
import { z } from 'zod';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type {
  BackgroundJobStatus,
  BackgroundJobType,
  BatchSyncItemInput,
} from '../../../shared/types/syncJobs.ts';
import {
  AuthorizationError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireAuth,
  requireActiveSubscription,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  cancelJobForActor,
  enqueueJobForActor,
  getJobDetailForActor,
  listJobsForActor,
  retryJobForActor,
} from '../../services/backgroundJobService.ts';
import {
  getServerSyncStatusForActor,
  listSyncLogsForActor,
  processBatchSyncQueueForActor,
} from '../../services/syncService.ts';

const BatchSyncItemSchema = z.object({
  operationId: z.string().trim().min(4).max(128),
  operationType: z
    .enum([
      'COLLECT_RECORD_CREATE',
      'COLLECT_RECORD_UPDATE',
      'COLLECT_RECORD_RESUBMIT',
    ])
    .optional(),
  payloadRef: z.string().trim().max(128).optional(),
  formId: z.coerce.number().int().positive(),
  formVersionId: z.coerce.number().int().positive(),
  clientSubmissionId: z.string().trim().min(4).max(120),
  idempotencyKey: z.string().trim().min(4).max(128),
  title: z.string().trim().min(1).max(180),
  rootAnswers: z.record(z.string(), z.unknown()).default({}),
  repeatEntries: z
    .array(
      z.object({
        entryKey: z.string().trim().min(1).max(120),
        parentEntryKey: z.string().trim().max(120).nullable().optional(),
        groupPath: z.string().trim().min(1).max(200),
        groupLabel: z.string().trim().min(1).max(120),
        repeatIndex: z.coerce.number().int().min(0),
        depth: z.coerce.number().int().min(1).max(6),
        answers: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .max(500)
    .default([]),
  attachments: z
    .array(
      z.object({
        attachmentKey: z.string().trim().min(1).max(120),
        fieldPath: z.string().trim().min(1).max(200),
        repeatEntryKey: z.string().trim().max(120).nullable().default(null),
        fileName: z.string().trim().min(1).max(180),
        mimeType: z.string().trim().min(1).max(120),
        sizeBytes: z.coerce.number().int().min(0),
        storedFileId: z.string().trim().nullable().default(null),
        fileKey: z.string().trim().nullable().default(null),
        checksumSha256: z.string().trim().nullable().default(null),
        uploadStatus: z.enum(['STAGED_LOCAL', 'UPLOADED', 'FAILED']),
      }),
    )
    .max(50)
    .default([]),
  gps: z
    .object({
      latitude: z.number().min(-90).max(90).nullable().default(null),
      longitude: z.number().min(-180).max(180).nullable().default(null),
      accuracyMeters: z.number().min(0).nullable().default(null),
      status: z
        .enum(['captured', 'denied', 'unavailable', 'manual', 'none'])
        .default('none'),
      capturedAt: z.string().nullable().optional(),
    })
    .default({
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      status: 'none',
    }),
  clientCreatedAt: z.string().optional(),
  clientUpdatedAt: z.string().optional(),
  attemptNumber: z.coerce.number().int().min(1).max(100).optional(),
  strictVersionCheck: z.boolean().optional(),
  conflictResolution: z
    .enum(['KEEP_LOCAL_FORCE_VERSION', 'UPGRADE_TO_LATEST_VERSION'])
    .optional(),
});

const BatchSyncRequestSchema = z.object({
  items: z.array(BatchSyncItemSchema).min(1).max(25),
});

const ListSyncLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(20),
});

const ListJobsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(20),
  status: z
    .enum(['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'])
    .optional(),
  jobType: z.string().trim().max(64).optional(),
  organizationId: z.coerce.number().int().positive().optional(),
});

const EnqueueJobSchema = z.object({
  jobType: z.enum([
    'report.generate',
    'export.generate',
    'validation.process',
    'submission.forward',
    'collect.sync_batch',
    'storage.cleanup',
  ]),
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.coerce.number().int().min(1).max(10).optional(),
  maxRetries: z.coerce.number().int().min(0).max(10).optional(),
  idempotencyKey: z.string().trim().min(2).max(128).optional().nullable(),
  organizationId: z.coerce.number().int().positive().optional().nullable(),
  processImmediately: z.boolean().optional(),
});

function parsePositiveInt(raw: unknown, label: string): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${label}.`);
  }
  return num;
}

export function createSyncJobsRouter(): Router {
  const router = Router();

  // --- Offline Synchronization APIs ---

  router.get(
    '/sync/status',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:collect:access'),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        const principal = req.principal!;
        if (tenant.effectiveRole === 'org_user') {
          const allowed = await evaluateMemberModulePermission({
            organizationId: Number(tenant.organizationId),
            userId: Number(principal.userId),
            effectiveRole: tenant.effectiveRole,
            domain: 'collect',
            action: 'view',
          });
          if (!allowed) {
            throw new AuthorizationError(
              'You do not have permission to view Collect sync status.',
            );
          }
        }
        const status = await getServerSyncStatusForActor({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
        });
        return sendSuccess(req, res, status);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/sync/logs',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:collect:access'),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const parsed = ListSyncLogsQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid sync logs pagination parameters.');
        }
        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const result = await listSyncLogsForActor({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          page: parsed.data.page,
          limit: parsed.data.limit,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sync/queue/batch',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:collect:access'),
    requirePermission('module:sync_jobs:access'),
    requireActiveSubscription('collect'),
    async (req, res, next) => {
      try {
        const parsed = BatchSyncRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid batch synchronization payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        if (tenant.effectiveRole === 'org_user') {
          const allowed = await evaluateMemberModulePermission({
            organizationId: Number(tenant.organizationId),
            userId: Number(principal.userId),
            effectiveRole: tenant.effectiveRole,
            domain: 'collect',
            action: 'create',
          });
          if (!allowed) {
            throw new AuthorizationError(
              'You do not have permission to sync collected submissions.',
            );
          }
        }

        const result = await processBatchSyncQueueForActor({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          items: parsed.data.items as unknown as BatchSyncItemInput[],
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Persistent Background Jobs APIs ---

  router.get(
    '/jobs',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const parsed = ListJobsQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid background jobs filter query.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (!tenant && effectiveRole !== 'super_admin') {
          throw new AuthorizationError(
            'Select an active organization workspace to view background jobs.',
          );
        }

        const result = await listJobsForActor({
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          filterOrganizationId:
            effectiveRole === 'super_admin' && parsed.data.organizationId
              ? parsed.data.organizationId
              : undefined,
          status: parsed.data.status as BackgroundJobStatus | undefined,
          jobType: parsed.data.jobType,
          page: parsed.data.page,
          limit: parsed.data.limit,
        });

        return sendSuccess(req, res, {
          ...result.pageData,
          summary: result.summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/jobs',
    requireAuth,
    resolveTenantContext({ required: false, requireActive: true }),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const parsed = EnqueueJobSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid background job request.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (!tenant && effectiveRole !== 'super_admin') {
          throw new AuthorizationError(
            'Select an active organization workspace to enqueue background jobs.',
          );
        }

        const targetOrgId =
          effectiveRole === 'super_admin' && parsed.data.organizationId !== undefined
            ? parsed.data.organizationId
            : tenant
              ? Number(tenant.organizationId)
              : null;

        const { job, deduplicated } = await enqueueJobForActor({
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: targetOrgId,
          jobType: parsed.data.jobType as BackgroundJobType,
          payload: parsed.data.payload,
          priority: parsed.data.priority,
          maxRetries: parsed.data.maxRetries,
          idempotencyKey: parsed.data.idempotencyKey,
          processImmediately: parsed.data.processImmediately,
          requestId: req.requestId,
        });

        return sendSuccess(
          req,
          res,
          { job, deduplicated },
          deduplicated ? 200 : 202,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/jobs/:jobId',
    requireAuth,
    resolveTenantContext({ required: false }),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const jobId = parsePositiveInt(req.params.jobId, 'jobId');
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (!tenant && effectiveRole !== 'super_admin') {
          throw new AuthorizationError(
            'Select an active organization workspace to inspect background jobs.',
          );
        }

        const job = await getJobDetailForActor({
          jobId,
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
        });
        return sendSuccess(req, res, { job });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/jobs/:jobId/cancel',
    requireAuth,
    resolveTenantContext({ required: false, requireActive: true }),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const jobId = parsePositiveInt(req.params.jobId, 'jobId');
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (!tenant && effectiveRole !== 'super_admin') {
          throw new AuthorizationError(
            'Select an active organization workspace to cancel background jobs.',
          );
        }

        const job = await cancelJobForActor({
          jobId,
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { job });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/jobs/:jobId/retry',
    requireAuth,
    resolveTenantContext({ required: false, requireActive: true }),
    requirePermission('module:sync_jobs:access'),
    async (req, res, next) => {
      try {
        const jobId = parsePositiveInt(req.params.jobId, 'jobId');
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const effectiveRole = tenant?.effectiveRole ?? principal.platformRole;

        if (!tenant && effectiveRole !== 'super_admin') {
          throw new AuthorizationError(
            'Select an active organization workspace to retry background jobs.',
          );
        }

        const processImmediately = Boolean(req.body?.processImmediately);
        const job = await retryJobForActor({
          jobId,
          actorUserId: Number(principal.userId),
          actorRole: effectiveRole,
          organizationId: tenant ? Number(tenant.organizationId) : null,
          processImmediately,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { job });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
