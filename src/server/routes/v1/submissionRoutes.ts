import ExcelJS from 'exceljs';
import { Router } from 'express';
import { z } from 'zod';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import {
  adminEditSubmissionTransaction,
  approveSubmissionTransaction,
  archiveSubmissionRecord,
  createOrSaveSubmission,
  getOrganizationServerIdentity,
  getSubmissionDetailBundle,
  listSubmissionContributorsForOrg,
  listSubmissionsFilteredPaginated,
  listWorkflowNotificationsForUser,
  markWorkflowNotificationRead,
  prepareRetryForFailedForwarding,
  queueApprovedSubmissionForUpload,
  rejectSubmissionTransaction,
  restoreSubmissionRecord,
  resubmitRejectedSubmission,
  softDeleteSubmissionRecord,
  startSubmissionReview,
  submitDraftSubmission,
  updateDraftSubmission,
  verifyOrganizationServerCredentials,
  withdrawSubmission,
} from '../../../db/submissionRepository.ts';
import { getActiveSubscriptionForEnforcement } from '../../../db/subscriptionRepository.ts';
import { evaluateMemberModulePermission } from '../../../db/userManagementRepository.ts';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type {
  SubmissionDetailBundle,
  SubmissionGpsMetadata,
  SubmissionStatus,
} from '../../../shared/types/tenant.ts';
import {
  AuthorizationError,
  ConflictError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireActiveSubscriptionForTeamAdmin,
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import { getActiveCentralServerTransport } from '../../services/centralServerClient.ts';
import { generateConfigurablePdfBuffer } from '../../services/pdfGenerator.ts';
import {
  createExpiringShareLink,
  uploadDirectFile,
} from '../../services/storageService.ts';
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

const GpsMetadataSchema = z.object({
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  accuracyMeters: z.number().finite().min(0).max(100_000).nullable().optional(),
  status: z.enum(['captured', 'denied', 'unavailable', 'manual', 'none']),
  capturedAt: z.string().trim().max(64).nullable().optional(),
  timezone: z.string().trim().max(80).nullable().optional(),
  consentGranted: z.boolean().optional(),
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
  clientCapturedAt: z.string().trim().max(64).optional().nullable(),
  clientTimezone: z.string().trim().max(80).optional().nullable(),
  gpsMetadata: GpsMetadataSchema.optional().nullable(),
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
  changeNotes: z.string().trim().max(500).optional(),
  clientCapturedAt: z.string().trim().max(64).optional().nullable(),
  clientTimezone: z.string().trim().max(80).optional().nullable(),
  gpsMetadata: GpsMetadataSchema.optional().nullable(),
});

const ReviseSubmissionSchema = z.object({
  title: z.string().trim().min(3).max(160).optional(),
  summary: z.string().trim().max(1000).optional().nullable(),
  payload: z.record(z.string(), z.unknown()).optional(),
  fileReferences: z.array(FileReferenceSchema).max(20).optional(),
  reason: z.string().trim().min(3).max(500).optional(),
});

const SoftDeleteSubmissionSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Please enter a reason (minimum 3 characters) for archiving/deleting.')
    .max(500),
});

const SaveCopySchema = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf', 'json']).default('xlsx'),
});

const ShareSubmissionSchema = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf', 'json']).default('pdf'),
  expiresInHours: z.coerce.number().int().min(1).max(720).optional(),
  maxDownloads: z.coerce.number().int().min(1).max(1000).nullable().optional(),
  permissionScope: z.enum(['download', 'preview']).default('download'),
});

const WithdrawSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const StartReviewSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
});

const ApproveSubmissionSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
  uploadNow: z.boolean().optional(),
  dispatchSynchronously: z.boolean().optional(),
});

const AdminEditSubmissionSchema = z.object({
  title: z.string().trim().min(3).max(160).optional(),
  summary: z.string().trim().max(1000).optional().nullable(),
  payload: z.record(z.string(), z.unknown()).optional(),
  editNotes: z.string().trim().max(500).optional(),
});

const ServerCredentialsSchema = z.object({
  serverUsername: z.string().trim().min(1, 'Server username (Organization UID) is required.').max(120),
  serverPassword: z.string().min(1, 'Server password is required.').max(200),
});

const UploadToServerSchema = z.object({
  dispatchSynchronously: z.boolean().optional(),
  serverUsername: z.string().trim().max(120).optional(),
  serverPassword: z.string().max(200).optional(),
});

const UploadBatchSchema = z.object({
  submissionIds: z.array(z.coerce.number().int().positive()).min(1).max(25),
  dispatchSynchronously: z.boolean().optional(),
  serverUsername: z.string().trim().max(120).optional(),
  serverPassword: z.string().max(200).optional(),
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
  sourceModuleId: z
    .enum(['m2-validation', 'm2-collect', 'm2-analysis'])
    .optional(),
  submittedByUserId: z.coerce.number().int().positive().optional(),
  view: z
    .enum(['pending', 'ready', 'history', 'resubmissions', 'archived', 'all'])
    .optional(),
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

function escapeCsvCell(value: unknown): string {
  const str =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${formulaSafe.replaceAll('"', '""')}"`;
}

function buildSubmissionCsv(input: {
  submissionId: string;
  title: string;
  submissionType: string;
  status: string;
  version: number;
  submittedBy: string;
  summary: string | null;
  payload: Record<string, unknown>;
}): string {
  const lines: string[] = [];
  lines.push(
    ['Field', 'Value'].map((h) => escapeCsvCell(h)).join(','),
  );
  lines.push(['Submission ID', input.submissionId].map(escapeCsvCell).join(','));
  lines.push(['Title', input.title].map(escapeCsvCell).join(','));
  lines.push(['Module Type', input.submissionType].map(escapeCsvCell).join(','));
  lines.push(['Status', input.status].map(escapeCsvCell).join(','));
  lines.push(['Version', input.version].map(escapeCsvCell).join(','));
  lines.push(['Submitter', input.submittedBy].map(escapeCsvCell).join(','));
  lines.push(['Summary', input.summary ?? ''].map(escapeCsvCell).join(','));

  for (const [k, v] of Object.entries(input.payload)) {
    lines.push([`payload.${k}`, v].map(escapeCsvCell).join(','));
  }

  return lines.join('\r\n');
}

type SubmissionExportFormat = 'xlsx' | 'csv' | 'pdf' | 'json';

function parseOptionalTimestamp(
  raw: string | null | undefined,
): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeGpsMetadataInput(
  raw: z.infer<typeof GpsMetadataSchema> | null | undefined,
): SubmissionGpsMetadata | null {
  if (!raw) return null;
  return {
    latitude: raw.latitude ?? null,
    longitude: raw.longitude ?? null,
    accuracyMeters: raw.accuracyMeters ?? null,
    status: raw.status,
    capturedAt: raw.capturedAt ?? null,
    timezone: raw.timezone ?? null,
    consentGranted: raw.consentGranted ?? raw.status === 'captured',
  };
}

function safeDownloadFilename(
  submissionId: string,
  version: number,
  moduleId: string,
  ext: string,
): string {
  const safeMod = moduleId.replace(/[^a-z0-9-]/gi, '_');
  return `m2_${safeMod}_sub_${submissionId}_v${version}.${ext}`;
}

async function buildSubmissionExportBuffer(input: {
  format: SubmissionExportFormat;
  organizationId: string;
  organizationName: string;
  organizationCode: string;
  generatedByEmail?: string | null;
  detail: SubmissionDetailBundle;
}): Promise<{ buffer: Buffer; mimeType: string; fileName: string; ext: string }> {
  const { detail } = input;
  const sub = detail.submission;
  const latestVer = detail.versions[0];
  const payload = latestVer?.payloadSnapshot ?? {};
  const submitter =
    sub.submittedByName || sub.submittedByEmail || `User #${sub.submittedByUserId}`;
  const fileName = safeDownloadFilename(
    sub.id,
    sub.currentVersion,
    sub.sourceModuleId,
    input.format,
  );

  if (input.format === 'csv') {
    const csvBody = buildSubmissionCsv({
      submissionId: sub.id,
      title: sub.title,
      submissionType: sub.submissionType,
      status: sub.status,
      version: sub.currentVersion,
      submittedBy: submitter,
      summary: sub.summary,
      payload: {
        sourceModuleId: sub.sourceModuleId,
        sourceRecordRef: sub.sourceRecordRef,
        submittedAtUtc: sub.submittedAt,
        clientCapturedAt: sub.clientCapturedAt ?? null,
        clientTimezone: sub.clientTimezone ?? null,
        gpsMetadata: sub.gpsMetadata ?? null,
        ...payload,
      },
    });
    return {
      buffer: Buffer.from(csvBody, 'utf8'),
      mimeType: 'text/csv; charset=utf-8',
      fileName,
      ext: 'csv',
    };
  }

  if (input.format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'M2 Report';
    wb.created = new Date();

    const summarySheet = wb.addWorksheet('Summary');
    summarySheet.columns = [
      { header: 'Field', key: 'field', width: 28 },
      { header: 'Value', key: 'value', width: 64 },
    ];
    summarySheet.addRows([
      { field: 'Submission ID', value: sub.id },
      { field: 'Reference', value: sub.sourceRecordRef ?? '—' },
      { field: 'Organization', value: input.organizationName },
      { field: 'Title', value: sub.title },
      { field: 'Module', value: sub.sourceModuleId },
      { field: 'Type', value: sub.submissionType },
      { field: 'Status', value: sub.status },
      { field: 'Version', value: sub.currentVersion },
      { field: 'Submitted By', value: submitter },
      { field: 'Submitted At (UTC)', value: sub.submittedAt ?? '—' },
      { field: 'Resubmitted At (UTC)', value: sub.resubmittedAt ?? '—' },
      { field: 'Device Captured At', value: sub.clientCapturedAt ?? '—' },
      { field: 'Timezone', value: sub.clientTimezone ?? '—' },
      {
        field: 'GPS Coordinates',
        value:
          sub.gpsMetadata?.latitude !== null &&
          sub.gpsMetadata?.latitude !== undefined &&
          sub.gpsMetadata?.longitude !== null &&
          sub.gpsMetadata?.longitude !== undefined
            ? `${sub.gpsMetadata.latitude}, ${sub.gpsMetadata.longitude} (±${sub.gpsMetadata.accuracyMeters ?? '?'}m)`
            : 'Not captured',
      },
      { field: 'Summary', value: sub.summary ?? '' },
    ]);

    const payloadSheet = wb.addWorksheet('Payload');
    payloadSheet.columns = [
      { header: 'Key', key: 'key', width: 32 },
      { header: 'Value', key: 'value', width: 78 },
    ];
    for (const [k, v] of Object.entries(payload)) {
      payloadSheet.addRow({
        key: k,
        value:
          v === null || v === undefined
            ? ''
            : typeof v === 'object'
              ? JSON.stringify(v)
              : String(v),
      });
    }

    const historySheet = wb.addWorksheet('History');
    historySheet.columns = [
      { header: 'Kind', key: 'kind', width: 16 },
      { header: 'Version / Action', key: 'label', width: 22 },
      { header: 'Actor', key: 'actor', width: 26 },
      { header: 'Timestamp (UTC)', key: 'ts', width: 26 },
      { header: 'Notes', key: 'notes', width: 48 },
    ];
    for (const ver of detail.versions) {
      historySheet.addRow({
        kind: 'Version',
        label: `v${ver.versionNumber}`,
        actor: ver.createdByUserId,
        ts: ver.createdAt,
        notes: ver.summary ?? '',
      });
    }
    for (const dec of detail.decisions) {
      historySheet.addRow({
        kind: 'Decision',
        label: dec.decision,
        actor: dec.reviewerDisplayName || dec.reviewerEmail || dec.reviewerUserId,
        ts: dec.createdAt,
        notes: [dec.reason, dec.notes].filter(Boolean).join(' — '),
      });
    }

    const arrayBuf = await wb.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileName,
      ext: 'xlsx',
    };
  }

  if (input.format === 'pdf') {
    const rows: Record<string, unknown>[] = Object.entries(payload).map(
      ([key, value]) => ({
        field: key,
        value:
          value === null || value === undefined
            ? '—'
            : typeof value === 'object'
              ? JSON.stringify(value).slice(0, 600)
              : String(value),
      }),
    );

    const pdf = await generateConfigurablePdfBuffer({
      organizationName: input.organizationName,
      organizationCode: input.organizationCode,
      title: `${sub.title}`,
      subtitle: `${sub.sourceModuleId.toUpperCase()} • Submission #${sub.id} (v${sub.currentVersion})`,
      generatedAt: new Date(),
      generatedByEmail: input.generatedByEmail ?? null,
      columns: [
        { key: 'field', header: 'Field', widthWeight: 1.2 },
        { key: 'value', header: 'Value', widthWeight: 2.8 },
      ],
      rows,
      summaryItems: [
        { label: 'Status', value: sub.status },
        { label: 'Version', value: `v${sub.currentVersion}` },
        { label: 'Submitted By', value: submitter },
        {
          label: 'Submitted (UTC)',
          value: sub.submittedAt
            ? sub.submittedAt.replace('T', ' ').slice(0, 19)
            : '—',
        },
        {
          label: 'GPS',
          value:
            sub.gpsMetadata?.latitude != null && sub.gpsMetadata?.longitude != null
              ? `${sub.gpsMetadata.latitude.toFixed(5)}, ${sub.gpsMetadata.longitude.toFixed(5)}`
              : 'Not captured',
        },
      ],
      formatting: {
        orientation: 'portrait',
        includeSummary: true,
        includePageNumbers: true,
      },
    });
    const pdfBuf = await pdf.done;
    return {
      buffer: pdfBuf,
      mimeType: 'application/pdf',
      fileName,
      ext: 'pdf',
    };
  }

  const jsonBody = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      organizationId: input.organizationId,
      organizationName: input.organizationName,
      submission: sub,
      payload,
      fileReferences: latestVer?.fileReferences ?? [],
      versions: detail.versions,
      decisions: detail.decisions,
      acknowledgement: detail.acknowledgement,
    },
    null,
    2,
  );
  return {
    buffer: Buffer.from(jsonBody, 'utf8'),
    mimeType: 'application/json; charset=utf-8',
    fileName,
    ext: 'json',
  };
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
          sourceModuleId: parsedQuery.data.sourceModuleId,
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
        const [result, serverIdentity, subCheck] = await Promise.all([
          listSubmissionsFilteredPaginated({
            organizationId: Number(tenant.organizationId),
            submittedByUserId: parsedQuery.data.submittedByUserId,
            submissionType: parsedQuery.data.submissionType,
            sourceModuleId: parsedQuery.data.sourceModuleId,
            statusFilter: parsedQuery.data.status as SubmissionStatus | undefined,
            viewMode: parsedQuery.data.view ?? 'pending',
            search: parsedQuery.data.q,
            fromDate: parseOptionalDateFilter(parsedQuery.data.from, 'from'),
            toDate: parseOptionalDateFilter(parsedQuery.data.to, 'to'),
            page: parsedQuery.data.page,
            limit: parsedQuery.data.limit,
          }),
          getOrganizationServerIdentity(Number(tenant.organizationId)),
          getActiveSubscriptionForEnforcement(Number(tenant.organizationId)),
        ]);

        const readOnlyExpired =
          tenant.effectiveRole === 'org_admin' && !subCheck.active;

        return sendSuccess(req, res, {
          organizationId: tenant.organizationId,
          organizationName: tenant.organizationName,
          organizationUid: serverIdentity?.organizationUid ?? null,
          serverUsername: serverIdentity?.serverUsername ?? null,
          centralServerConfigured:
            getActiveCentralServerTransport().isConfigured(),
          readOnlyExpired,
          subscriptionSummary: {
            isActive: subCheck.active,
            status: subCheck.status,
            displayStatus:
              subCheck.subscription?.displayStatus ?? subCheck.status,
            effectiveAccessStatus: subCheck.effectiveAccessStatus,
            planName: subCheck.subscription?.planName ?? null,
            expiresAt: subCheck.subscription?.expiresAt ?? null,
            paidExpiresAt: subCheck.subscription?.paidExpiresAt ?? null,
            gracePeriodDays: subCheck.subscription?.gracePeriodDays ?? 25,
            graceExpiresAt: subCheck.subscription?.graceExpiresAt ?? null,
            inGracePeriod: subCheck.inGracePeriod,
            graceDaysRemaining: subCheck.graceDaysRemaining,
          },
          ...result,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/submissions/contributors',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        const contributors = await listSubmissionContributorsForOrg(
          Number(tenant.organizationId),
        );
        return sendSuccess(req, res, { items: contributors });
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
            clientCapturedAt: parseOptionalTimestamp(
              parsed.data.clientCapturedAt,
            ),
            clientTimezone: parsed.data.clientTimezone ?? null,
            gpsMetadata: normalizeGpsMetadataInput(parsed.data.gpsMetadata),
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
            changeNotes: parsed.data.changeNotes,
            clientCapturedAt: parseOptionalTimestamp(
              parsed.data.clientCapturedAt,
            ),
            clientTimezone: parsed.data.clientTimezone ?? null,
            gpsMetadata: normalizeGpsMetadataInput(parsed.data.gpsMetadata),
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
    requireActiveSubscriptionForTeamAdmin('submission_review'),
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
    requireActiveSubscriptionForTeamAdmin('submission_approve'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = ApproveSubmissionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid approval payload.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const dispatchNow = Boolean(
          parsed.data.uploadNow || parsed.data.dispatchSynchronously,
        );

        let approvedResult;
        try {
          approvedResult = await approveSubmissionTransaction({
            organizationId: Number(tenant.organizationId),
            submissionId,
            reviewerUserId: Number(principal.userId),
            reviewerRole: tenant.effectiveRole,
            notes: parsed.data.notes,
            dispatchNow,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        if (parsed.data.dispatchSynchronously && approvedResult.forwardingJobId !== null) {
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

        if (dispatchNow && approvedResult.forwardingJobId !== null) {
          triggerBackgroundForwarding(
            approvedResult.forwardingJobId,
            req.requestId,
          );
        }

        return sendSuccess(req, res, {
          submission: approvedResult.submission,
          forwardingJobId:
            approvedResult.forwardingJobId !== null
              ? String(approvedResult.forwardingJobId)
              : null,
          heldAtTeamAdmin: !dispatchNow,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Team Admin: edit a submitted/under-review/approved/failed report before uploading to server
  router.patch(
    '/org/submissions/:submissionId/admin-edit',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    requireActiveSubscriptionForTeamAdmin('submission_admin_edit'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = AdminEditSubmissionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid report edit details.',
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
          updated = await adminEditSubmissionTransaction({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            title: parsed.data.title,
            summary: parsed.data.summary,
            payload: parsed.data.payload,
            editNotes: parsed.data.editNotes,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, { submission: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  // Download a submission package (XLSX, CSV, PDF, or JSON) — Team Admin or owning User
  router.get(
    '/org/submissions/:submissionId/download',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const formatRaw = String(req.query.format ?? 'json').toLowerCase();
        const format: SubmissionExportFormat =
          formatRaw === 'csv'
            ? 'csv'
            : formatRaw === 'xlsx'
              ? 'xlsx'
              : formatRaw === 'pdf'
                ? 'pdf'
                : 'json';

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

        const artifact = await buildSubmissionExportBuffer({
          format,
          organizationId: tenant.organizationId,
          organizationName: tenant.organizationName,
          organizationCode: tenant.organizationCode ?? tenant.organizationId,
          generatedByEmail: principal.email,
          detail,
        });

        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Type', artifact.mimeType);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${artifact.fileName}"`,
        );
        return res.status(200).send(artifact.buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  // Save a formatted copy of a submission into Organization File Storage
  router.post(
    '/org/submissions/:submissionId/save-copy',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = SaveCopySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid copy format requested.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        let detail;
        try {
          detail = await getSubmissionDetailBundle({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            canReviewAllOrg: true,
            centralServerConfigured:
              getActiveCentralServerTransport().isConfigured(),
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        const artifact = await buildSubmissionExportBuffer({
          format: parsed.data.format,
          organizationId: tenant.organizationId,
          organizationName: tenant.organizationName,
          organizationCode: tenant.organizationCode ?? tenant.organizationId,
          generatedByEmail: principal.email,
          detail,
        });

        const stored = await uploadDirectFile({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          fileName: artifact.fileName,
          mimeType: artifact.mimeType.split(';')[0].trim(),
          payload: artifact.buffer,
          sourceModuleId: detail.submission.sourceModuleId,
          linkedSubmissionId: submissionId,
          retentionProtected: true,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
          requestId: req.requestId,
        });

        await recordOrganizationAuditEvent({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          action: 'submission.copy_saved',
          result: 'success',
          targetType: 'submission',
          targetId: String(submissionId),
          details: { fileId: stored.id, fileName: stored.safeName, format: parsed.data.format },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, { file: stored }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  // Create a secure expiring share link for a submission snapshot using the existing storage engine
  router.post(
    '/org/submissions/:submissionId/share',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = ShareSubmissionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid share link options.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        let detail;
        try {
          detail = await getSubmissionDetailBundle({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            canReviewAllOrg: true,
            centralServerConfigured:
              getActiveCentralServerTransport().isConfigured(),
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        const artifact = await buildSubmissionExportBuffer({
          format: parsed.data.format,
          organizationId: tenant.organizationId,
          organizationName: tenant.organizationName,
          organizationCode: tenant.organizationCode ?? tenant.organizationId,
          generatedByEmail: principal.email,
          detail,
        });

        const stored = await uploadDirectFile({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          fileName: artifact.fileName,
          mimeType: artifact.mimeType.split(';')[0].trim(),
          payload: artifact.buffer,
          sourceModuleId: detail.submission.sourceModuleId,
          linkedSubmissionId: submissionId,
          retentionProtected: true,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
          requestId: req.requestId,
        });

        const shareLink = await createExpiringShareLink({
          organizationId: Number(tenant.organizationId),
          fileId: Number(stored.id),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          permissionScope: parsed.data.permissionScope,
          expiresInHours: parsed.data.expiresInHours,
          maxDownloads: parsed.data.maxDownloads,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, { file: stored, shareLink }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  // Archive a submission (preserves all version & audit history)
  router.post(
    '/org/submissions/:submissionId/archive',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const tenant = req.tenantContext!;
        const principal = req.principal!;
        let archived;
        try {
          archived = await archiveSubmissionRecord({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }
        return sendSuccess(req, res, { submission: archived });
      } catch (err) {
        next(err);
      }
    },
  );

  // Soft-delete / archive a submission with required audit reason (never destroys audit history)
  router.delete(
    '/org/submissions/:submissionId',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const rawReason =
          (req.body && typeof req.body === 'object' && 'reason' in req.body
            ? (req.body as { reason?: unknown }).reason
            : undefined) ?? req.query.reason;
        const parsed = SoftDeleteSubmissionSchema.safeParse({
          reason: typeof rawReason === 'string' ? rawReason : undefined,
        });
        if (!parsed.success) {
          throw new ValidationError(
            'A deletion reason (minimum 3 characters) is required.',
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const canDeleteAny =
          tenant.effectiveRole === 'super_admin' ||
          tenant.effectiveRole === 'org_admin';

        let deleted;
        try {
          deleted = await softDeleteSubmissionRecord({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            reason: parsed.data.reason,
            canDeleteAny,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }
        return sendSuccess(req, res, { submission: deleted });
      } catch (err) {
        next(err);
      }
    },
  );

  // Restore an archived or soft-deleted submission
  router.post(
    '/org/submissions/:submissionId/restore',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const tenant = req.tenantContext!;
        const principal = req.principal!;
        let restored;
        try {
          restored = await restoreSubmissionRecord({
            organizationId: Number(tenant.organizationId),
            submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }
        return sendSuccess(req, res, { submission: restored });
      } catch (err) {
        next(err);
      }
    },
  );

  // Controlled revision for APPROVED submissions (keeps approved version immutable in history)
  router.post(
    '/org/submissions/:submissionId/revise',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = ReviseSubmissionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid revision payload.');
        }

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

        if (detail.submission.status !== 'APPROVED') {
          throw new ConflictError(
            'Only APPROVED submissions require a controlled revision. Use resubmit for rejected or withdrawn records.',
          );
        }

        const latestVer = detail.versions[0];
        let revised;
        try {
          revised = await createOrSaveSubmission({
            organizationId: Number(tenant.organizationId),
            submissionType: detail.submission.submissionType,
            title: parsed.data.title ?? `${detail.submission.title} (Rev)`,
            summary:
              parsed.data.summary ??
              parsed.data.reason ??
              `Controlled revision of approved submission #${detail.submission.id}.`,
            sourceRecordRef: detail.submission.sourceRecordRef,
            payload: parsed.data.payload ?? latestVer?.payloadSnapshot ?? {},
            fileReferences:
              parsed.data.fileReferences ??
              (latestVer?.fileReferences ? [...latestVer.fileReferences] : []),
            action: 'submit',
            parentSubmissionId: submissionId,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, revised, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  // Team Admin: verify Organization UID + password as central server credentials
  router.post(
    '/org/submissions/verify-server-credentials',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    async (req, res, next) => {
      try {
        const parsed = ServerCredentialsSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Enter both Server Username (Organization UID) and Server Password.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        let verified;
        try {
          verified = await verifyOrganizationServerCredentials({
            organizationId: Number(tenant.organizationId),
            serverUsername: parsed.data.serverUsername,
            serverPassword: parsed.data.serverPassword,
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubmissionDomainError(domainErr);
        }

        return sendSuccess(req, res, {
          verified: true,
          serverUsername: verified.serverUsername,
          organizationUid: verified.organizationUid,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Team Admin: explicitly upload a single accepted submission to the central server
  router.post(
    '/org/submissions/:submissionId/upload-to-server',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    requireActiveSubscriptionForTeamAdmin('submission_upload'),
    async (req, res, next) => {
      try {
        const submissionId = parseSubmissionIdParam(req.params.submissionId);
        const parsed = UploadToServerSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid upload request options.');
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const hasUsername =
          typeof parsed.data.serverUsername === 'string' &&
          parsed.data.serverUsername.length > 0;
        const hasPassword =
          typeof parsed.data.serverPassword === 'string' &&
          parsed.data.serverPassword.length > 0;

        let ephemeralOrgAuth:
          | { username: string; password: string }
          | undefined;
        if (hasUsername || hasPassword) {
          if (!hasUsername || !hasPassword) {
            throw new ValidationError(
              'Both Server Username (Organization UID) and Server Password are required.',
            );
          }
          try {
            const verified = await verifyOrganizationServerCredentials({
              organizationId: Number(tenant.organizationId),
              serverUsername: parsed.data.serverUsername!,
              serverPassword: parsed.data.serverPassword!,
              actorUserId: Number(principal.userId),
              actorRole: tenant.effectiveRole,
              requestId: req.requestId,
            });
            ephemeralOrgAuth = {
              username: verified.serverUsername,
              password: parsed.data.serverPassword!,
            };
          } catch (domainErr) {
            mapSubmissionDomainError(domainErr);
          }
        }

        let queued;
        try {
          queued = await queueApprovedSubmissionForUpload({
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
            specificJobId: queued.forwardingJobId,
            requestId: req.requestId,
            ephemeralOrgAuth,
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
            forwardingJobId: String(queued.forwardingJobId),
            acknowledgement: refreshed.acknowledgement,
          });
        }

        triggerBackgroundForwarding(queued.forwardingJobId, req.requestId);

        return sendSuccess(req, res, {
          submission: queued.submission,
          forwardingJobId: String(queued.forwardingJobId),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Team Admin: batch upload selected accepted submissions to the central server
  router.post(
    '/org/submissions/upload-batch',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:submissions:review'),
    requireActiveSubscriptionForTeamAdmin('submission_batch_upload'),
    async (req, res, next) => {
      try {
        const parsed = UploadBatchSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Select at least one accepted submission to upload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const tenant = req.tenantContext!;
        const principal = req.principal!;
        const hasUsername =
          typeof parsed.data.serverUsername === 'string' &&
          parsed.data.serverUsername.length > 0;
        const hasPassword =
          typeof parsed.data.serverPassword === 'string' &&
          parsed.data.serverPassword.length > 0;

        let ephemeralOrgAuth:
          | { username: string; password: string }
          | undefined;
        if (hasUsername || hasPassword) {
          if (!hasUsername || !hasPassword) {
            throw new ValidationError(
              'Both Server Username (Organization UID) and Server Password are required.',
            );
          }
          try {
            const verified = await verifyOrganizationServerCredentials({
              organizationId: Number(tenant.organizationId),
              serverUsername: parsed.data.serverUsername!,
              serverPassword: parsed.data.serverPassword!,
              actorUserId: Number(principal.userId),
              actorRole: tenant.effectiveRole,
              requestId: req.requestId,
            });
            ephemeralOrgAuth = {
              username: verified.serverUsername,
              password: parsed.data.serverPassword!,
            };
          } catch (domainErr) {
            mapSubmissionDomainError(domainErr);
          }
        }

        const uniqueIds = Array.from(new Set(parsed.data.submissionIds));

        const results: Array<{
          submissionId: string;
          status: string;
          forwardingJobId?: string;
          error?: string;
        }> = [];

        for (const subId of uniqueIds) {
          try {
            const queued = await queueApprovedSubmissionForUpload({
              organizationId: Number(tenant.organizationId),
              submissionId: subId,
              actorUserId: Number(principal.userId),
              actorRole: tenant.effectiveRole,
              requestId: req.requestId,
            });
            if (parsed.data.dispatchSynchronously) {
              await processPendingForwardingJobs({
                specificJobId: queued.forwardingJobId,
                requestId: req.requestId,
                ephemeralOrgAuth,
              });
              const refreshed = await getSubmissionDetailBundle({
                organizationId: Number(tenant.organizationId),
                submissionId: subId,
                actorUserId: Number(principal.userId),
                canReviewAllOrg: true,
                centralServerConfigured:
                  getActiveCentralServerTransport().isConfigured(),
              });
              results.push({
                submissionId: String(subId),
                status: refreshed.submission.status,
                forwardingJobId: String(queued.forwardingJobId),
              });
            } else {
              triggerBackgroundForwarding(queued.forwardingJobId, req.requestId);
              results.push({
                submissionId: String(subId),
                status: 'FORWARDING',
                forwardingJobId: String(queued.forwardingJobId),
              });
            }
          } catch (err) {
            results.push({
              submissionId: String(subId),
              status: 'SKIPPED',
              error: err instanceof Error ? err.message : 'Unable to upload submission.',
            });
          }
        }

        const queuedCount = results.filter((r) => r.status !== 'SKIPPED').length;
        return sendSuccess(req, res, {
          requestedCount: uniqueIds.length,
          queuedCount,
          results,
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
    requireActiveSubscriptionForTeamAdmin('submission_reject'),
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
    requireActiveSubscriptionForTeamAdmin('submission_forward_retry'),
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
