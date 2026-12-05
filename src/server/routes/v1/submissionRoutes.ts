import { Router } from 'express';
import { z } from 'zod';
import {
  approveSubmissionTransaction,
  createOrSaveSubmission,
  getSubmissionDetailBundle,
  listSubmissionsFilteredPaginated,
  listWorkflowNotificationsForUser,
  markWorkflowNotificationRead,
  prepareRetryForFailedForwarding,
  rejectSubmissionTransaction,
  resubmitRejectedSubmission,
  startSubmissionReview,
  submitDraftSubmission,
  updateDraftSubmission,
  withdrawSubmission,
} from '../../../db/submissionRepository.ts';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type { SubmissionStatus } from '../../../shared/types/tenant.ts';
import {
  AuthorizationError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import { getActiveCentralServerTransport } from '../../services/centralServerClient.ts';
import {
  getSubmissionSourceAdapter,
  listSubmissionSourceCapabilities,
} from '../../services/submissionModuleAdapter.ts';
import {
  mapSubmissionDomainError,
  processPendingForwardingJobs,
  triggerBackgroundForwarding,
} from '../../services/submissionWorkflowService.ts';

const SubmissionTypeEnum = z.enum([
  'validation_report',
  'collect_submission',
  'analysis_report',
]);

const SubmissionStatusEnum = z.enum([
  'DRAFT',
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'FORWARDING',
  'FORWARDED',
  'FORWARD_FAILED',
  'WITHDRAWN',
]);

const FileReferenceSchema = z.object({
  fileId: z.string().trim().min(1).max(120),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(120),
  sizeBytes: z.coerce.number().int().min(0).max(500_000_000),
  checksumSha256: z.string().trim().max(128).optional(),
  storageRef: z.string().trim().max(300).optional(),
});

const CreateSubmissionSchema = z.object({
  submissionType: SubmissionTypeEnum,
  title: z
    .string()
    .trim()
    .min(3, 'Submission title must be at least 3 characters.')
    .max(160, 'Submission title must be 160 characters or fewer.'),
  summary: z.string().trim().max(1000).optional().nullable(),
  sourceRecordRef: z.string().trim().max(120).optional().nullable(),
  payload: z.record(z.string(), z.unknown()).default({}),
  fileReferences: z.array(FileReferenceSchema).max(20).optional(),
  action: z.enum(['draft', 'submit']).default('submit'),
  parentSubmissionId: z.coerce.number().int().positive().optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const UpdateDraftSubmissionSchema = z
  .object({
    title: z.string().trim().min(3).max(160).optional(),
    summary: z.string().trim().max(1000).optional().nullable(),
    sourceRecordRef: z.string().trim().max(120).optional().nullable(),
    payload: z.record(z.string(), z.unknown()).optional(),
    fileReferences: z.array(FileReferenceSchema).max(20).optional(),
  })
  .strict();

const ResubmitSchema = z.object({
  title: z.string().trim().min(3).max(160).optional(),
  summary: z.string().trim().max(1000).optional().nullable(),
  payload: z.record(z.string(), z.unknown()),
  fileReferences: z.array(FileReferenceSchema).max(20).optional(),
});

const WithdrawSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const StartReviewSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
});

const ApproveSubmissionSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
  dispatchSynchronously: z.boolean().optional(),
});

const RejectSubmissionSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Please provide a clear rejection reason (minimum 3 characters).')
    .max(1000),
  notes: z.string().trim().max(1000).optional(),
});

const RetryForwardSchema = z.object({
  dispatchSynchronously: z.boolean().optional(),
});

const ProcessForwardingSchema = z.object({
  submissionId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});

const ListSubmissionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
  status: SubmissionStatusEnum.optional(),
  submissionType: SubmissionTypeEnum.optional(),
  submittedByUserId: z.coerce.number().int().positive().optional(),
  view: z.enum(['pending', 'history', 'all']).optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
});

const NotificationsQuerySchema = z.object({
  unreadOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

function parseSubmissionIdParam(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError('Invalid submission identifier.');
  }
  return num;
}

function parseOptionalDateFilter(raw: string | undefined, label: string): Date | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(`Invalid ${label} date filter.`);
  }
  return parsed;
}

export function createSubmissionWorkflowRouter(): Router {
  const router = Router();

  router.get(
    '/org/submissions/capabilities',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    (req, res) => {
      return sendSuccess(req, res, {
        capabilities: listSubmissionSourceCapabilities(),
        centralServerConfigured:
          getActiveCentralServerTransport().isConfigured(),
      });
    },
  );

  router.get(
    '/org/submissions/mine',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const parsedQuery = ListSubmissionsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError(
            'Invalid submission query parameters.',
            parsedQuery.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const result = await listSubmissionsFilteredPaginated({
          organizationId: Number(tenant.organizationId),
          submittedByUserId: Number(principal.userId),
          submissionType: parsedQuery.data.submissionType,
          statusFilter: parsedQuery.data.status as SubmissionStatus | undefined,
          viewMode: parsedQuery.data.view ?? 'all',
          search: parsedQuery.data.q,
          fromDate: parseOptionalDateFilter(parsedQuery.data.from, 'from'),
          toDate: parseOptionalDateFilter(parsedQuery.data.to, 'to'),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });

        return sendSuccess(req, res, {
          organizationId: tenant.organizationId,
          organizationName: tenant.organizationName,
          centralServerConfigured:
            getActiveCentralServerTransport().isConfigured(),
          ...result,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/submissions/queue',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const parsedQuery = ListSubmissionsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError(
            'Invalid review queue query parameters.',
            parsedQuery.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const result = await listSubmissionsFilteredPaginated({
          organizationId: Number(tenant.organizationId),
          submittedByUserId: parsedQuery.data.submittedByUserId,
          submissionType: parsedQuery.data.submissionType,
          statusFilter: parsedQuery.data.status as SubmissionStatus | undefined,
          viewMode: parsedQuery.data.view ?? 'pending',
          search: parsedQuery.data.q,
          fromDate: parseOptionalDateFilter(parsedQuery.data.from, 'from'),
          toDate: parseOptionalDateFilter(parsedQuery.data.to, 'to'),
          page: parsedQuery.data.page,
          limit: parsedQuery.data.limit,
        });

        return sendSuccess(req, res, {
          organizationId: tenant.organizationId,
          organizationName: tenant.organizationName,
          centralServerConfigured:
            getActiveCentralServerTransport().isConfigured(),
          ...result,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/forwarding/process',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const parsed = ProcessForwardingSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid forwarding dispatch request.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        let specificJobId: number | undefined;

        if (parsed.data.submissionId) {
          let detail;
          try {
            detail = await getSubmissionDetailBundle({
              organizationId: Number(tenant.organizationId),
              submissionId: parsed.data.submissionId,
              actorUserId: Number(principal.userId),
              canReviewAllOrg: true,
              centralServerConfigured:
                getActiveCentralServerTransport().isConfigured(),
            });
          } catch (domainErr) {
            mapSubmissionDomainError(domainErr);
          }
          if (!detail.forwardingJob) {
            throw new ValidationError(
              'Selected submission does not have a queued forwarding job.',
            );
          }
          specificJobId = Number(detail.forwardingJob.id);
        }

        const report = await processPendingForwardingJobs({
          specificJobId,
          limit: parsed.data.limit,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, report);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const parsed = CreateSubmissionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the submission details.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const adapter = getSubmissionSourceAdapter(parsed.data.submissionType);

        if (tenant.effectiveRole === 'org_user') {
          const canCreate = await evaluateMemberModulePermission({
            organizationId: Number(tenant.organizationId),
            userId: Number(principal.userId),
            effectiveRole: tenant.effectiveRole,
            domain: adapter.permissionDomain,
            action: 'create',
          });
          if (!canCreate) {
            throw new AuthorizationError(
              `Your organization permissions do not allow creating "${adapter.label}" submissions.`,
            );
          }
        }

        let created;
        try {
          created = await createOrSaveSubmission({
            organizationId: Number(tenant.organizationId),
            submissionType: parsed.data.submissionType,
            title: parsed.data.title,
            summary: parsed.data.summary,
            sourceRecordRef: parsed.data.sourceRecordRef,
            payload: parsed.data.payload,
            fileReferences: parsed.data.fileReferences,
            action: parsed.data.action,
            parentSubmissionId: parsed.data.parentSubmissionId,
            idempotencyKey: parsed.data.idempotencyKey,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, created, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/submissions/:submissionId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const canReviewAllOrg =
          tenant.effectiveRole === 'super_admin' ||
          tenant.effectiveRole === 'org_admin';

        let detail;
        try {
          detail = await getSubmissionDetailBundle({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            canReviewAllOrg,
            centralServerConfigured:
              getActiveCentralServerTransport().isConfigured(),
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, detail);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/org/submissions/:submissionId',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = UpdateDraftSubmissionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid submission draft update fields.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let updated;
        try {
          updated = await updateDraftSubmission({
            organizationId: Number(tenant.organizationId),
            submissionId,
            title: parsed.data.title,
            summary: parsed.data.summary,
            sourceRecordRef: parsed.data.sourceRecordRef,
            payload: parsed.data.payload,
            fileReferences: parsed.data.fileReferences,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/submit',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let submitted;
        try {
          submitted = await submitDraftSubmission({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, submitted);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/resubmit',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = ResubmitSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please provide valid updated submission data.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let resubmitted;
        try {
          resubmitted = await resubmitRejectedSubmission({
            organizationId: Number(tenant.organizationId),
            submissionId,
            title: parsed.data.title,
            summary: parsed.data.summary,
            payload: parsed.data.payload,
            fileReferences: parsed.data.fileReferences,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, resubmitted);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/withdraw',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = WithdrawSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid withdrawal reason.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let withdrawn;
        try {
          withdrawn = await withdrawSubmission({
            organizationId: Number(tenant.organizationId),
            submissionId,
            reason: parsed.data.reason,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, withdrawn);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/review',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = StartReviewSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid review notes.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let reviewed;
        try {
          reviewed = await startSubmissionReview({
            organizationId: Number(tenant.organizationId),
            submissionId,
            reviewerUserId: Number(principal.userId),
            reviewerRole: tenant.effectiveRole,
            notes: parsed.data.notes,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, reviewed);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/approve',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = ApproveSubmissionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid approval payload.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let approvedResult;
        try {
          approvedResult = await approveSubmissionTransaction({
            organizationId: Number(tenant.organizationId),
            submissionId,
            reviewerUserId: Number(principal.userId),
            reviewerRole: tenant.effectiveRole,
            notes: parsed.data.notes,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        if (parsed.data.dispatchSynchronously) {
          await processPendingForwardingJobs({
            specificJobId: approvedResult.forwardingJobId,
            requestId: req.requestId,
          });
          const refreshed = await getSubmissionDetailBundle({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            canReviewAllOrg: true,
            centralServerConfigured:
              getActiveCentralServerTransport().isConfigured(),
          });
          return sendSuccess(req, res, {
            submission: refreshed.submission,
            forwardingJobId: String(approvedResult.forwardingJobId),
            acknowledgement: refreshed.acknowledgement,
          });
        }

        triggerBackgroundForwarding(
          approvedResult.forwardingJobId,
          req.requestId,
        );

        return sendSuccess(req, res, {
          submission: approvedResult.submission,
          forwardingJobId: String(approvedResult.forwardingJobId),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/reject',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = RejectSubmissionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'A rejection reason (minimum 3 characters) is required.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let rejected;
        try {
          rejected = await rejectSubmissionTransaction({
            organizationId: Number(tenant.organizationId),
            submissionId,
            reviewerUserId: Number(principal.userId),
            reviewerRole: tenant.effectiveRole,
            reason: parsed.data.reason,
            notes: parsed.data.notes,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, rejected);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/submissions/:submissionId/forward/retry',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = RetryForwardSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid forwarding retry options.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let retried;
        try {
          retried = await prepareRetryForFailedForwarding({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        if (parsed.data.dispatchSynchronously) {
          await processPendingForwardingJobs({
            specificJobId: retried.forwardingJobId,
            requestId: req.requestId,
          });
        } else {
          triggerBackgroundForwarding(retried.forwardingJobId, req.requestId);
        }

        const refreshed = await getSubmissionDetailBundle({
          organizationId: Number(tenant.organizationId),
          submissionId,
          actorUserId: Number(principal.userId),
          canReviewAllOrg: true,
          centralServerConfigured:
            getActiveCentralServerTransport().isConfigured(),
        });

        return sendSuccess(req, res, {
          submission: refreshed.submission,
          forwardingJob: refreshed.forwardingJob,
          acknowledgement: refreshed.acknowledgement,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/notifications',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const parsedQuery = NotificationsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid notifications query.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const data = await listWorkflowNotificationsForUser({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          unreadOnly: parsedQuery.data.unreadOnly,
          limit: parsedQuery.data.limit,
        });

        return sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/notifications/:notificationId/read',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const notificationId = Number(req.params.notificationId);
        if (!Number.isInteger(notificationId) || notificationId <= 0) {
          throw new ValidationError('Invalid notification identifier.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;

        let updated;
        try {
          updated = await markWorkflowNotificationRead({
            organizationId: Number(tenant.organizationId),
            notificationId,
            userId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
