import ExcelJS from 'exceljs';
import express, { Router } from 'express';
import { z } from 'zod';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import {
  autoDetectSheetMapping,
  parseTextFileToEditableSheet,
} from '../../../shared/validation/nubanAndSheet.ts';
import type {
  ValidationJobStatus,
  ValidationRecordOverallStatus,
} from '../../../shared/types/tenant.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import {
  NotFoundError,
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
import { extractTrustedClientIp } from '../../services/securityUtils.ts';
import {
  BANK_DIRECTORY,
  cancelValidationJob,
  confirmValidationJobMapping,
  createValidationJobFromStoredFile,
  deleteValidationJobAndFile,
  editValidationRecordEntry,
  exportValidationJobResults,
  getValidationJobById,
  getValidationRecordDetailBundle,
  inspectValidationJobSheet,
  listValidationJobExports,
  listValidationJobsPaginated,
  listValidationRecordsPaginated,
  processValidationQueueBatch,
  resumeInterruptedValidationJob,
  revalidateSingleValidationRecord,
  startValidationJob,
  submitValidationJobForApproval,
  triggerBulkRevalidation,
  uploadAndInspectValidationWorkbook,
} from '../../services/validationService.ts';

const PaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
});

const ListJobsQuerySchema = PaginationSchema.extend({
  status: z
    .enum([
      'UPLOADED',
      'MAPPED',
      'QUEUED',
      'PARSING',
      'VALIDATING',
      'REVALIDATING',
      'COMPLETED',
      'PARTIAL_FAILURE',
      'FAILED',
      'CANCELLED',
    ])
    .optional(),
});

const FromStoredFileSchema = z.object({
  storedFileId: z.coerce.number().int().positive(),
  sheetIndex: z.coerce.number().int().min(0).max(100).optional(),
});

const SaveMappingSchema = z.object({
  accountNumberColumn: z.string().trim().min(1).max(160),
  accountNameColumn: z.string().trim().min(1).max(160),
  bankNameColumn: z.string().trim().min(1).max(160),
  bankCodeColumn: z.string().trim().max(160).optional().nullable(),
  nameMatchConfig: z
    .object({
      mode: z.enum(['normalized', 'fuzzy', 'exact']).default('normalized'),
      minSimilarity: z.coerce.number().min(0.5).max(1).default(0.85),
    })
    .optional(),
});

const ListRecordsQuerySchema = PaginationSchema.extend({
  status: z
    .enum([
      'ALL',
      'VALID',
      'FAILED',
      'PENDING',
      'VERIFICATION_UNAVAILABLE',
      'FAILED_OR_UNAVAILABLE',
    ])
    .default('ALL'),
  search: z.string().trim().max(120).optional(),
  requiresRevalidation: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) =>
      v === 'true' ? true : v === 'false' ? false : undefined,
    ),
});

const EditRecordSchema = z
  .object({
    accountNumber: z.string().trim().max(32).optional(),
    accountName: z.string().trim().min(1).max(160).optional(),
    bankName: z.string().trim().min(1).max(120).optional(),
    bankCode: z.string().trim().max(32).optional().nullable(),
    reason: z.string().trim().max(300).optional(),
    forceOverride: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.accountNumber !== undefined ||
      d.accountName !== undefined ||
      d.bankName !== undefined ||
      d.bankCode !== undefined,
    { message: 'Provide at least one field to update.' },
  );

const BulkRevalidateSchema = z.object({
  recordIds: z.array(z.coerce.number().int().positive()).max(500).optional(),
  filter: z
    .enum(['corrected', 'failed', 'unavailable', 'all_unvalid'])
    .optional(),
});

const ExportJobSchema = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf']),
  statusFilter: z
    .enum([
      'ALL',
      'VALID',
      'FAILED',
      'PENDING',
      'VERIFICATION_UNAVAILABLE',
      'FAILED_OR_UNAVAILABLE',
    ])
    .default('ALL'),
  title: z.string().trim().min(3).max(140).optional(),
  processImmediately: z.boolean().optional().default(true),
});

const SubmitJobSchema = z.object({
  title: z.string().trim().min(3).max(140).optional(),
  summary: z.string().trim().max(1000).optional(),
});

const ProcessBatchSchema = z.object({
  jobId: z.coerce.number().int().positive().optional(),
  maxJobs: z.coerce.number().int().min(1).max(10).optional(),
});

function parsePositiveIntParam(value: string, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${label}.`);
  }
  return num;
}

const extractClientIp = extractTrustedClientIp;

export function createValidationRouter(): Router {
  const router = Router();
  const uploadLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 40,
    windowMs: 60_000,
  });

  // Base module guard applied to every /validation/* endpoint
  router.use(
    '/validation',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:validation:access'),
    requireModuleAction('validation', 'view'),
    requireActiveSubscription('validation'),
  );

  // Operational module ping / health checks
  router.get('/validation/ping', (req, res) => {
    return sendSuccess(req, res, {
      moduleId: 'm2-validation',
      status: 'operational',
      organizationId: req.tenantContext!.organizationId,
    });
  });

  router.get('/validation/check', (req, res) => {
    return sendSuccess(req, res, {
      moduleId: 'm2-validation',
      status: 'operational',
      organizationId: req.tenantContext!.organizationId,
    });
  });

  router.get('/validation/banks', (req, res) => {
    return sendSuccess(req, res, { banks: BANK_DIRECTORY });
  });

  router.post(
    '/validation/parse-preview',
    express.raw({ type: '*/*', limit: '12mb' }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const rateCheck = uploadLimiter.consume(
          `val-preview:${tenant.organizationId}:${principal.userId}`,
        );
        if (!rateCheck.allowed) {
          throw new RateLimitError(rateCheck.retryAfterSeconds);
        }

        const rawNameHeader = req.header('x-file-name') ?? 'uploaded.csv';
        let fileName = rawNameHeader;
        try {
          fileName = decodeURIComponent(rawNameHeader);
        } catch {
          fileName = rawNameHeader;
        }
        const lower = fileName.trim().toLowerCase();
        const payload = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');

        if (payload.length === 0) {
          throw new ValidationError('Uploaded file is empty.');
        }

        const MAX_PREVIEW_ROWS = 5000;
        let headers: string[] = [];
        let rows: Record<string, string>[] = [];
        let sheetNames: string[] = [];
        const requestedSheetIndex = Math.max(
          0,
          Number.parseInt(req.header('x-sheet-index') ?? '0', 10) || 0,
        );
        let selectedSheetName = 'Sheet1';

        if (lower.endsWith('.xlsx')) {
          const wb = new ExcelJS.Workbook();
          // Cast avoids Node 22 generic Buffer<ArrayBufferLike> mismatch with exceljs types
          await wb.xlsx.load(payload as unknown as ArrayBuffer);
          sheetNames = wb.worksheets.map((ws) => ws.name);
          const ws =
            wb.worksheets[requestedSheetIndex] ?? wb.worksheets[0];
          if (!ws) {
            throw new ValidationError('Workbook contains no worksheets.');
          }
          selectedSheetName = ws.name;
          const cellText = (val: ExcelJS.CellValue): string => {
            if (val === null || val === undefined) return '';
            if (typeof val === 'object') {
              if ('text' in val && typeof val.text === 'string') return val.text.trim();
              if ('result' in val && val.result !== undefined && val.result !== null) {
                return String(val.result).trim();
              }
              if ('richText' in val && Array.isArray(val.richText)) {
                return val.richText.map((rt) => rt.text).join('').trim();
              }
              if (val instanceof Date) return val.toISOString().slice(0, 10);
              return '';
            }
            return String(val).trim();
          };
          ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
            if (rowNumber === 1) {
              const vals: string[] = [];
              const maxCol = Math.max(row.cellCount, row.actualCellCount, 1);
              for (let c = 1; c <= maxCol; c += 1) {
                vals.push(cellText(row.getCell(c).value) || `Column_${c}`);
              }
              headers = vals;
            } else if (rows.length < MAX_PREVIEW_ROWS) {
              const rec: Record<string, string> = {};
              let hasContent = false;
              headers.forEach((h, idx) => {
                const v = cellText(row.getCell(idx + 1).value);
                if (v) hasContent = true;
                rec[h] = v;
              });
              if (hasContent) rows.push(rec);
            }
          });
        } else {
          const parsed = parseTextFileToEditableSheet(
            payload.toString('utf8'),
            fileName,
          );
          headers = parsed.headers;
          rows = parsed.rows.slice(0, MAX_PREVIEW_ROWS);
          sheetNames = [fileName];
          selectedSheetName = fileName;
        }

        const detectedMapping = autoDetectSheetMapping(headers);
        return sendSuccess(req, res, {
          fileName,
          headers,
          rows,
          sheetNames,
          selectedSheetIndex: Math.min(
            requestedSheetIndex,
            Math.max(0, sheetNames.length - 1),
          ),
          selectedSheetName,
          detectedMapping,
          truncated: rows.length >= MAX_PREVIEW_ROWS,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/validation/jobs', async (req, res, next) => {
    try {
      const parsed = ListJobsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid validation job listing parameters.');
      }

      const orgId = Number(req.tenantContext!.organizationId);
      const jobs = await listValidationJobsPaginated({
        organizationId: orgId,
        page: parsed.data.page,
        limit: parsed.data.limit,
        status: parsed.data.status as ValidationJobStatus | undefined,
      });

      return sendSuccess(req, res, jobs);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/validation/upload',
    requireModuleAction('validation', 'create'),
    requirePermission('org:files:upload'),
    express.raw({ type: '*/*', limit: '55mb' }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const orgId = Number(tenant.organizationId);

        const rateCheck = uploadLimiter.consume(
          `val-upload:${orgId}:${principal.userId}`,
        );
        if (!rateCheck.allowed) {
          throw new RateLimitError(rateCheck.retryAfterSeconds);
        }

        const rawNameHeader = req.header('x-file-name');
        const mimeHeader =
          req.header('x-mime-type') ??
          req.header('content-type') ??
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        const sheetIndexHeader = req.header('x-sheet-index');
        const sheetIndex = sheetIndexHeader ? Number(sheetIndexHeader) : 0;

        if (!rawNameHeader || rawNameHeader.trim().length === 0) {
          throw new ValidationError(
            'X-File-Name header is required for Excel workbook uploads.',
          );
        }

        let decodedName = rawNameHeader;
        try {
          decodedName = decodeURIComponent(rawNameHeader);
        } catch {
          decodedName = rawNameHeader;
        }

        const payload = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(
              typeof req.body === 'string' ? req.body : '',
              'utf8',
            );

        const result = await uploadAndInspectValidationWorkbook({
          organizationId: orgId,
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          fileName: decodedName,
          mimeType: mimeHeader,
          payload,
          sheetIndex: Number.isInteger(sheetIndex) && sheetIndex >= 0 ? sheetIndex : 0,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/from-file',
    requireModuleAction('validation', 'create'),
    async (req, res, next) => {
      try {
        const parsed = FromStoredFileSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid storedFileId payload.');
        }

        const result = await createValidationJobFromStoredFile({
          organizationId: Number(req.tenantContext!.organizationId),
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          storedFileId: parsed.data.storedFileId,
          sheetIndex: parsed.data.sheetIndex,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/validation/jobs/:jobId', async (req, res, next) => {
    try {
      const orgId = Number(req.tenantContext!.organizationId);
      const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
      const job = await getValidationJobById(orgId, jobId);
      if (!job) {
        throw new NotFoundError('Validation job was not found.');
      }
      return sendSuccess(req, res, job);
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    '/validation/jobs/:jobId',
    requireModuleAction('validation', 'edit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const result = await deleteValidationJobAndFile({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          ipAddress: extractClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/validation/jobs/:jobId/inspect', async (req, res, next) => {
    try {
      const orgId = Number(req.tenantContext!.organizationId);
      const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
      const sheetIndex =
        req.query.sheetIndex !== undefined
          ? Number(req.query.sheetIndex)
          : 0;
      if (!Number.isInteger(sheetIndex) || sheetIndex < 0) {
        throw new ValidationError('Invalid sheetIndex parameter.');
      }

      const result = await inspectValidationJobSheet({
        organizationId: orgId,
        jobId,
        sheetIndex,
      });
      return sendSuccess(req, res, result);
    } catch (err) {
      next(err);
    }
  });

  router.put(
    '/validation/jobs/:jobId/mapping',
    requireModuleAction('validation', 'create'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const parsed = SaveMappingSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid column mapping configuration.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const updated = await confirmValidationJobMapping({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          mapping: {
            accountNumberColumn: parsed.data.accountNumberColumn,
            accountNameColumn: parsed.data.accountNameColumn,
            bankNameColumn: parsed.data.bankNameColumn,
            bankCodeColumn: parsed.data.bankCodeColumn ?? null,
          },
          nameMatchConfig: parsed.data.nameMatchConfig,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/start',
    requireModuleAction('validation', 'create'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const started = await startValidationJob({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, started, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/cancel',
    requireModuleAction('validation', 'edit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const updated = await cancelValidationJob({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/resume',
    requireModuleAction('validation', 'edit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const updated = await resumeInterruptedValidationJob({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, updated, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/process',
    requireModuleAction('validation', 'create'),
    async (req, res, next) => {
      try {
        const parsed = ProcessBatchSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid worker trigger payload.');
        }

        const outcome = await processValidationQueueBatch({
          specificJobId: parsed.data.jobId,
          maxJobs: parsed.data.maxJobs,
        });
        return sendSuccess(req, res, outcome);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/validation/jobs/:jobId/records', async (req, res, next) => {
    try {
      const orgId = Number(req.tenantContext!.organizationId);
      const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
      const parsed = ListRecordsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid validation record filters.');
      }

      const records = await listValidationRecordsPaginated({
        organizationId: orgId,
        jobId,
        page: parsed.data.page,
        limit: parsed.data.limit,
        status: parsed.data.status as
          | ValidationRecordOverallStatus
          | 'ALL'
          | 'FAILED_OR_UNAVAILABLE',
        search: parsed.data.search,
        requiresRevalidation: parsed.data.requiresRevalidation,
      });

      return sendSuccess(req, res, records);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/validation/jobs/:jobId/records/:recordId',
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const recordId = parsePositiveIntParam(req.params.recordId, 'recordId');
        const bundle = await getValidationRecordDetailBundle(
          orgId,
          jobId,
          recordId,
        );
        if (!bundle) {
          throw new NotFoundError('Validation record was not found.');
        }
        return sendSuccess(req, res, bundle);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/validation/jobs/:jobId/records/:recordId',
    requireModuleAction('validation', 'edit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const recordId = parsePositiveIntParam(req.params.recordId, 'recordId');
        const parsed = EditRecordSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid validation record edit payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const updated = await editValidationRecordEntry({
          organizationId: orgId,
          jobId,
          recordId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          accountNumber: parsed.data.accountNumber,
          accountName: parsed.data.accountName,
          bankName: parsed.data.bankName,
          bankCode: parsed.data.bankCode,
          reason: parsed.data.reason,
          forceOverride: parsed.data.forceOverride,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/records/:recordId/revalidate',
    requireModuleAction('validation', 'edit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const recordId = parsePositiveIntParam(req.params.recordId, 'recordId');

        const bundle = await revalidateSingleValidationRecord({
          organizationId: orgId,
          jobId,
          recordId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, bundle);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/revalidate',
    requireModuleAction('validation', 'edit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const parsed = BulkRevalidateSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid bulk revalidation request.');
        }

        const outcome = await triggerBulkRevalidation({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          recordIds: parsed.data.recordIds,
          filter: parsed.data.filter,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, outcome, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/export',
    requireModuleAction('validation', 'export'),
    requireModuleAction('reports', 'export'),
    requirePermission('org:exports:create'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const parsed = ExportJobSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid validation export request.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const exportJob = await exportValidationJobResults({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          format: parsed.data.format,
          statusFilter: parsed.data.statusFilter,
          title: parsed.data.title,
          processImmediately: parsed.data.processImmediately,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, exportJob, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/validation/jobs/:jobId/exports',
    requirePermission('org:exports:read'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const exports = await listValidationJobExports(orgId, jobId);
        return sendSuccess(req, res, { items: exports });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/validation/jobs/:jobId/submit',
    requireModuleAction('validation', 'create'),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const jobId = parsePositiveIntParam(req.params.jobId, 'jobId');
        const parsed = SubmitJobSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid submission request payload.');
        }

        const result = await submitValidationJobForApproval({
          organizationId: orgId,
          jobId,
          userId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          title: parsed.data.title,
          summary: parsed.data.summary,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
