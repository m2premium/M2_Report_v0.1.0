import express, { Router } from 'express';
import { z } from 'zod';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import {
  listExportJobsPaginated,
  listStoredFilesPaginated,
} from '../../../db/storageRepository.ts';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type {
  ExportJobStatus,
  ExportResourceType,
  ExportSourceModuleId,
  StoredFileStatus,
} from '../../../shared/types/tenant.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import {
  AuthorizationError,
  NotFoundError,
  RateLimitError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import { extractTrustedClientIp } from '../../services/securityUtils.ts';
import {
  createExpiringShareLink,
  finalizeChunkedUpload,
  getEffectiveStoragePolicy,
  getExportJobById,
  getStoredFileById,
  initChunkedUpload,
  listFileAccessLogsPaginated,
  listFileShareLinksForFile,
  openAuthorizedFileDownload,
  openSharedFileDownload,
  performFileLifecycleTransition,
  processExportQueueBatch,
  recalculateOrganizationStorageUsage,
  requestBackgroundExport,
  retryExportJob,
  revokeExpiringShareLink,
  runStorageAndExportMaintenanceCycle,
  updatePlatformOrOrgStoragePolicy,
  uploadChunkPart,
  uploadDirectFile,
} from '../../services/storageService.ts';

const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
});

const ListFilesQuerySchema = PaginationQuerySchema.extend({
  status: z
    .enum(['ALL', 'ACTIVE', 'ARCHIVED', 'DELETED', 'QUARANTINED'])
    .default('ACTIVE'),
  search: z.string().trim().max(120).optional(),
  extension: z.string().trim().max(16).optional(),
  sourceModuleId: z.string().trim().max(48).optional(),
});

const InitChunkedUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(180),
  mimeType: z.string().trim().min(3).max(120).default('application/octet-stream'),
  totalBytes: z.coerce.number().int().positive(),
  chunkSizeBytes: z.coerce.number().int().min(65536).max(2097152).optional(),
  sourceModuleId: z.string().trim().max(48).optional().nullable(),
});

const FinalizeChunkedUploadSchema = z.object({
  linkedSubmissionId: z.coerce.number().int().positive().optional().nullable(),
});

const CreateShareLinkSchema = z.object({
  permissionScope: z.enum(['download', 'preview']).default('download'),
  expiresInHours: z.coerce.number().int().min(1).max(720).optional(),
  maxDownloads: z.coerce.number().int().min(1).max(1000).optional().nullable(),
});

const CreateExportSchema = z.object({
  sourceModuleId: z.enum([
    'm2-approval',
    'm2-storage',
    'm2-validation',
    'm2-collect',
    'm2-analysis',
    'm2-reporting',
    'm2-attendance-gps',
  ]),
  resourceType: z.enum([
    'approved_submissions',
    'organization_reports',
    'validation_datasets',
    'validation_job_records',
    'collect_records',
    'collect_form_records',
    'analysis_summaries',
    'analysis_pivot_report',
    'unified_report',
    'attendance_report',
  ]),
  format: z.enum(['xlsx', 'csv', 'pdf']),
  title: z.string().trim().min(3).max(140),
  filters: z.record(z.string(), z.unknown()).optional(),
  formattingOptions: z
    .object({
      orientation: z.enum(['portrait', 'landscape']).optional(),
      subtitle: z.string().trim().max(140).optional(),
      includeSummary: z.boolean().optional(),
      includePageNumbers: z.boolean().optional(),
    })
    .optional(),
});

const ListExportsQuerySchema = PaginationQuerySchema.extend({
  status: z
    .enum(['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'EXPIRED', 'CANCELLED'])
    .optional(),
});

const UpdateStoragePolicySchema = z.object({
  organizationId: z.coerce.number().int().positive().optional().nullable(),
  maxFileSizeBytes: z.coerce
    .number()
    .int()
    .min(1024)
    .max(524288000)
    .optional(),
  orgStorageQuotaBytes: z.coerce
    .number()
    .int()
    .min(10240)
    .max(107374182400)
    .optional(),
  allowedExtensions: z
    .array(z.string().trim().toLowerCase().min(1).max(12))
    .min(1)
    .max(20)
    .optional(),
  defaultShareTtlHours: z.coerce.number().int().min(1).max(720).optional(),
  exportRetentionHours: z.coerce.number().int().min(1).max(8760).optional(),
});

const extractClientIp = extractTrustedClientIp;

export interface StorageRouterOptions {
  uploadLimiter?: SlidingWindowRateLimiter;
  shareLimiter?: SlidingWindowRateLimiter;
}

export function createStorageAndExportRouter(
  options: StorageRouterOptions = {},
): Router {
  const router = Router();

  const uploadLimiter =
    options.uploadLimiter ??
    new SlidingWindowRateLimiter({ maxAttempts: 60, windowMs: 60_000 });

  const shareLimiter =
    options.shareLimiter ??
    new SlidingWindowRateLimiter({ maxAttempts: 90, windowMs: 60_000 });

  // --- Super Admin Storage Policy Management ---

  router.get(
    '/admin/storage/policies',
    requireAuth,
    requirePermission('platform:storage:manage'),
    async (req, res, next) => {
      try {
        const orgIdParam = req.query.organizationId
          ? Number(req.query.organizationId)
          : undefined;
        const policy = await getEffectiveStoragePolicy(
          orgIdParam && Number.isInteger(orgIdParam) && orgIdParam > 0
            ? orgIdParam
            : undefined,
        );
        return sendSuccess(req, res, policy);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/storage/policies',
    requireAuth,
    requirePermission('platform:storage:manage'),
    async (req, res, next) => {
      try {
        const parsed = UpdateStoragePolicySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid storage policy settings.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const updated = await updatePlatformOrOrgStoragePolicy({
          organizationId: parsed.data.organizationId ?? null,
          maxFileSizeBytes: parsed.data.maxFileSizeBytes,
          orgStorageQuotaBytes: parsed.data.orgStorageQuotaBytes,
          allowedExtensions: parsed.data.allowedExtensions,
          defaultShareTtlHours: parsed.data.defaultShareTtlHours,
          exportRetentionHours: parsed.data.exportRetentionHours,
          actorUserId: Number(req.principal!.userId),
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Organization File Storage & Lifecycle ---

  router.get(
    '/org/files/policy',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:read'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const [policy, usage] = await Promise.all([
          getEffectiveStoragePolicy(orgId),
          recalculateOrganizationStorageUsage(orgId),
        ]);
        return sendSuccess(req, res, { policy, usage });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/files',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = ListFilesQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid file listing filters.');
        }

        const orgId = Number(req.tenantContext!.organizationId);
        const [files, usage, policy] = await Promise.all([
          listStoredFilesPaginated({
            organizationId: orgId,
            page: parsedQuery.data.page,
            limit: parsedQuery.data.limit,
            status: parsedQuery.data.status as StoredFileStatus | 'ALL',
            search: parsedQuery.data.search,
            extension: parsedQuery.data.extension,
            sourceModuleId: parsedQuery.data.sourceModuleId,
          }),
          recalculateOrganizationStorageUsage(orgId),
          getEffectiveStoragePolicy(orgId),
        ]);

        return sendSuccess(req, res, {
          files,
          usage,
          policy,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/files/upload',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:files:upload'),
    express.raw({ type: '*/*', limit: '55mb' }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const orgId = Number(tenant.organizationId);
        const rateCheck = uploadLimiter.consume(
          `upload:${orgId}:${principal.userId}`,
        );
        if (!rateCheck.allowed) {
          throw new RateLimitError(rateCheck.retryAfterSeconds);
        }

        const rawNameHeader = req.header('x-file-name');
        const mimeHeader =
          req.header('x-mime-type') ??
          req.header('content-type') ??
          'application/octet-stream';
        const sourceModuleId = req.header('x-source-module-id') ?? null;
        const linkedSubHeader = req.header('x-linked-submission-id');
        const linkedSubmissionId = linkedSubHeader
          ? Number(linkedSubHeader)
          : null;

        if (!rawNameHeader || rawNameHeader.trim().length === 0) {
          throw new ValidationError(
            'X-File-Name header is required for file uploads.',
          );
        }

        const payload = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(
              typeof req.body === 'string' ? req.body : '',
              'utf8',
            );

        let decodedName = rawNameHeader;
        try {
          decodedName = decodeURIComponent(rawNameHeader);
        } catch {
          decodedName = rawNameHeader;
        }

        const record = await uploadDirectFile({
          organizationId: orgId,
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          fileName: decodedName,
          mimeType: mimeHeader,
          payload,
          sourceModuleId,
          linkedSubmissionId:
            linkedSubmissionId &&
            Number.isInteger(linkedSubmissionId) &&
            linkedSubmissionId > 0
              ? linkedSubmissionId
              : null,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, record, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  // Chunked upload endpoints (for low-end mobile devices & larger files)
  router.post(
    '/org/files/uploads/init',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:files:upload'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const orgId = Number(req.tenantContext!.organizationId);
        const rateCheck = uploadLimiter.consume(
          `upload-init:${orgId}:${principal.userId}`,
        );
        if (!rateCheck.allowed) {
          throw new RateLimitError(rateCheck.retryAfterSeconds);
        }

        const parsed = InitChunkedUploadSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid chunked upload initialization details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const session = await initChunkedUpload({
          organizationId: orgId,
          userId: Number(principal.userId),
          fileName: parsed.data.fileName,
          mimeType: parsed.data.mimeType,
          totalBytes: parsed.data.totalBytes,
          chunkSizeBytes: parsed.data.chunkSizeBytes,
          sourceModuleId: parsed.data.sourceModuleId ?? null,
        });

        return sendSuccess(req, res, session, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/org/files/uploads/:sessionId/chunks/:chunkIndex',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:files:upload'),
    express.raw({ type: '*/*', limit: '3mb' }),
    async (req, res, next) => {
      try {
        const sessionId = Number(req.params.sessionId);
        const chunkIndex = Number(req.params.chunkIndex);
        if (
          !Number.isInteger(sessionId) ||
          sessionId <= 0 ||
          !Number.isInteger(chunkIndex) ||
          chunkIndex < 0
        ) {
          throw new ValidationError('Invalid upload session or chunk index.');
        }

        const payload = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.alloc(0);

        const progress = await uploadChunkPart({
          organizationId: Number(req.tenantContext!.organizationId),
          userId: Number(req.principal!.userId),
          sessionId,
          chunkIndex,
          payload,
        });

        return sendSuccess(req, res, progress);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/files/uploads/:sessionId/finalize',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:files:upload'),
    async (req, res, next) => {
      try {
        const sessionId = Number(req.params.sessionId);
        if (!Number.isInteger(sessionId) || sessionId <= 0) {
          throw new ValidationError('Invalid upload session identifier.');
        }

        const parsed = FinalizeChunkedUploadSchema.safeParse(req.body ?? {});
        const record = await finalizeChunkedUpload({
          organizationId: Number(req.tenantContext!.organizationId),
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          sessionId,
          linkedSubmissionId: parsed.success
            ? parsed.data.linkedSubmissionId ?? null
            : null,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, record, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/files/:fileId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:read'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const file = await getStoredFileById(
          Number(req.tenantContext!.organizationId),
          fileId,
        );
        if (!file) {
          throw new NotFoundError('File was not found in this organization.');
        }

        return sendSuccess(req, res, file);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/files/:fileId/download',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:read'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const disposition =
          req.query.disposition === 'inline' ? 'inline' : 'attachment';

        const { stream, file } = await openAuthorizedFileDownload({
          organizationId: Number(req.tenantContext!.organizationId),
          fileId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          disposition,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        res.setHeader('Content-Type', file.mimeType);
        res.setHeader(
          'Content-Disposition',
          `${disposition}; filename="${file.safeName}"`,
        );
        res.setHeader('Content-Length', String(file.sizeBytes));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');

        stream.on('error', (streamErr) => next(streamErr));
        stream.pipe(res);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/files/:fileId/archive',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:delete'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const updated = await performFileLifecycleTransition({
          organizationId: Number(req.tenantContext!.organizationId),
          fileId,
          action: 'archive',
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/org/files/:fileId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:delete'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const updated = await performFileLifecycleTransition({
          organizationId: Number(req.tenantContext!.organizationId),
          fileId,
          action: 'delete',
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/files/:fileId/restore',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:delete'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const updated = await performFileLifecycleTransition({
          organizationId: Number(req.tenantContext!.organizationId),
          fileId,
          action: 'restore',
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/files/:fileId/history',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:read'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const parsedQuery = PaginationQuerySchema.safeParse(req.query);
        const page = parsedQuery.success ? parsedQuery.data.page : 1;
        const limit = parsedQuery.success ? parsedQuery.data.limit : 20;

        const orgId = Number(req.tenantContext!.organizationId);
        const existing = await getStoredFileById(orgId, fileId);
        if (!existing) {
          throw new NotFoundError('File was not found in this organization.');
        }

        const history = await listFileAccessLogsPaginated({
          organizationId: orgId,
          fileId,
          page,
          limit,
        });

        return sendSuccess(req, res, history);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Controlled Expiring File Sharing ---

  router.get(
    '/org/files/:fileId/shares',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:share'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const shares = await listFileShareLinksForFile(
          Number(req.tenantContext!.organizationId),
          fileId,
        );
        return sendSuccess(req, res, { shares });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/files/:fileId/share',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:files:share'),
    async (req, res, next) => {
      try {
        const fileId = Number(req.params.fileId);
        if (!Number.isInteger(fileId) || fileId <= 0) {
          throw new ValidationError('Invalid file identifier.');
        }

        const parsed = CreateShareLinkSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid share link options.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const share = await createExpiringShareLink({
          organizationId: Number(req.tenantContext!.organizationId),
          fileId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          permissionScope: parsed.data.permissionScope,
          expiresInHours: parsed.data.expiresInHours,
          maxDownloads: parsed.data.maxDownloads ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, share, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/files/shares/:shareId/revoke',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:files:share'),
    async (req, res, next) => {
      try {
        const shareId = Number(req.params.shareId);
        if (!Number.isInteger(shareId) || shareId <= 0) {
          throw new ValidationError('Invalid share link identifier.');
        }

        const revoked = await revokeExpiringShareLink({
          organizationId: Number(req.tenantContext!.organizationId),
          shareId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, revoked);
      } catch (err) {
        next(err);
      }
    },
  );

  // Token-authenticated expiring share download endpoint (never exposes permanent public object URL)
  router.get('/shared/files/:shareToken', async (req, res, next) => {
    try {
      const clientIp = extractClientIp(req) ?? 'unknown';
      const limitCheck = shareLimiter.consume(`share:${clientIp}`);
      if (!limitCheck.allowed) {
        throw new RateLimitError(limitCheck.retryAfterSeconds);
      }

      const shareToken = String(req.params.shareToken ?? '').trim();
      if (!shareToken) {
        throw new NotFoundError('Shared file link is invalid.');
      }

      const result = await openSharedFileDownload({
        shareToken,
        ipAddress: clientIp,
        userAgent: req.header('user-agent') ?? null,
        requestId: req.requestId,
      });

      const disposition =
        result.permissionScope === 'preview' ? 'inline' : 'attachment';

      res.setHeader('Content-Type', result.mimeType);
      res.setHeader(
        'Content-Disposition',
        `${disposition}; filename="${result.safeName}"`,
      );
      res.setHeader('Content-Length', String(result.sizeBytes));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');

      result.stream.on('error', (err) => next(err));
      result.stream.pipe(res);
    } catch (err) {
      next(err);
    }
  });

  // --- Background Export Engine Routes ---

  router.get(
    '/org/exports',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:exports:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = ListExportsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid export query parameters.');
        }

        const exportsPage = await listExportJobsPaginated({
          organizationId: Number(req.tenantContext!.organizationId),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
          status: parsedQuery.data.status as ExportJobStatus | undefined,
        });

        return sendSuccess(req, res, exportsPage);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/exports',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:exports:create'),
    async (req, res, next) => {
      try {
        const parsed = CreateExportSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid export request parameters.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const orgId = Number(tenant.organizationId);

        if (tenant.effectiveRole === 'org_user') {
          const allowed = await evaluateMemberModulePermission({
            organizationId: orgId,
            userId: Number(principal.userId),
            effectiveRole: tenant.effectiveRole,
            domain: 'reports',
            action: 'export',
          });
          if (!allowed) {
            throw new AuthorizationError(
              'You do not hold export permission for this organization.',
            );
          }
        }

        const rateCheck = uploadLimiter.consume(
          `export:${orgId}:${principal.userId}`,
        );
        if (!rateCheck.allowed) {
          throw new RateLimitError(rateCheck.retryAfterSeconds);
        }

        const normalizedFilters =
          parsed.data.sourceModuleId === 'm2-attendance-gps'
            ? {
                ...(parsed.data.filters ?? {}),
                actorUserId: Number(principal.userId),
                actorRole: tenant.effectiveRole,
              }
            : parsed.data.filters;

        const job = await requestBackgroundExport({
          organizationId: orgId,
          requestedByUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          sourceModuleId: parsed.data.sourceModuleId as ExportSourceModuleId,
          resourceType: parsed.data.resourceType as ExportResourceType,
          format: parsed.data.format,
          title: parsed.data.title,
          filters: normalizedFilters,
          formattingOptions: parsed.data.formattingOptions,
          requestId: req.requestId,
        });

        // Dispatch async background processing without blocking API response
        setImmediate(() => {
          processExportQueueBatch().catch(() => undefined);
        });

        if (parsed.data.sourceModuleId === 'm2-attendance-gps') {
          await recordOrganizationAuditEvent({
            organizationId: orgId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            action: 'attendance.exported',
            result: 'success',
            targetType: 'export_job',
            targetId: String(job.id),
            details: {
              exportCode: job.exportCode,
              format: job.format,
              title: job.title,
            },
            requestId: req.requestId,
          }).catch(() => undefined);
        }

        return sendSuccess(req, res, job, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/exports/process',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:exports:read'),
    async (req, res, next) => {
      try {
        const summary = await runStorageAndExportMaintenanceCycle();
        return sendSuccess(req, res, summary);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/exports/:exportId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:exports:read'),
    async (req, res, next) => {
      try {
        const exportId = Number(req.params.exportId);
        if (!Number.isInteger(exportId) || exportId <= 0) {
          throw new ValidationError('Invalid export identifier.');
        }

        const job = await getExportJobById(
          Number(req.tenantContext!.organizationId),
          exportId,
        );
        if (!job) {
          throw new NotFoundError('Export job was not found.');
        }

        return sendSuccess(req, res, job);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/exports/:exportId/retry',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:exports:create'),
    async (req, res, next) => {
      try {
        const exportId = Number(req.params.exportId);
        if (!Number.isInteger(exportId) || exportId <= 0) {
          throw new ValidationError('Invalid export identifier.');
        }

        const retried = await retryExportJob({
          organizationId: Number(req.tenantContext!.organizationId),
          exportId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });

        setImmediate(() => {
          processExportQueueBatch().catch(() => undefined);
        });

        return sendSuccess(req, res, retried);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/exports/:exportId/download',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:exports:read'),
    async (req, res, next) => {
      try {
        const exportId = Number(req.params.exportId);
        if (!Number.isInteger(exportId) || exportId <= 0) {
          throw new ValidationError('Invalid export identifier.');
        }

        const orgId = Number(req.tenantContext!.organizationId);
        const job = await getExportJobById(orgId, exportId);
        if (!job) {
          throw new NotFoundError('Export job was not found.');
        }
        if (job.status !== 'COMPLETED' || !job.outputFileId) {
          throw new ValidationError(
            `Export is not ready for download (status: ${job.status}).`,
          );
        }

        const { stream, file } = await openAuthorizedFileDownload({
          organizationId: orgId,
          fileId: Number(job.outputFileId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          disposition: 'attachment',
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        res.setHeader('Content-Type', file.mimeType);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${file.safeName}"`,
        );
        res.setHeader('Content-Length', String(file.sizeBytes));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');

        stream.on('error', (err) => next(err));
        stream.pipe(res);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
