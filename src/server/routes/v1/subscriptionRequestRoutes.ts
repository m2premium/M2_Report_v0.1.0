import { Router } from 'express';
import { z } from 'zod';
import {
  PaymentAccountDomainError,
  createPaymentAccount,
  getActivePaymentAccount,
  listPaymentAccountsForAdmin,
  setPaymentAccountStatus,
  updatePaymentAccount,
} from '../../../db/paymentAccountRepository.ts';
import {
  SubscriptionRequestDomainError,
  attachReceiptMetadataToRequest,
  createSubscriptionRequestRecord,
  executeDirectAdminSubscriptionAction,
  getOrganizationRequestPrefill,
  getSubscriptionRequestById,
  listAdminSubscriptionRequests,
  listOrgSubscriptionRequests,
  markSubscriptionRequestUnderReview,
  processSubscriptionRequestActivation,
  rejectSubscriptionRequest,
  submitDraftSubscriptionRequest,
  updateDraftSubscriptionRequest,
  verifySubscriptionRequestPayment,
} from '../../../db/subscriptionRequestRepository.ts';
import { evaluateOrganizationOnboardingState } from '../../services/onboardingSubscriptionService.ts';
import {
  getAdminSubscriptionAnalytics,
  getSubscriptionRecoveryPortalStatus,
} from '../../services/subscriptionRecoveryService.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  PaymentVerificationError,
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
  openAuthorizedFileDownload,
  uploadDirectFile,
} from '../../services/storageService.ts';
import { generateSubscriptionRequestPdfBuffer } from '../../services/subscriptionRequestPdf.ts';

const CreateRequestSchema = z.object({
  requestType: z.enum(['SUBSCRIBE', 'RENEWAL', 'CHANGE_PLAN']),
  requestedTierCode: z.enum(['m2_starter', 'm2_professional', 'm2_vip']),
  requestedDurationMonths: z.coerce.number().int().positive(),
  organizationPhone: z.string().trim().max(40).optional().nullable(),
  organizationEmail: z.string().trim().email().max(160).optional().nullable(),
  amountPaidCents: z.coerce.number().int().min(100, 'Enter a valid amount paid.'),
  currency: z.enum(['NGN', 'USD']).default('NGN'),
  bankTransactionReference: z
    .string()
    .trim()
    .min(3, 'Enter the bank transaction reference.')
    .max(120),
  paymentDate: z.string().trim().min(4),
  termsAccepted: z.boolean().default(false),
  accuracyDeclared: z.boolean().default(false),
  notes: z.string().trim().max(1000).optional().nullable(),
  submitNow: z.boolean().default(false),
});

const UpdateDraftSchema = CreateRequestSchema.partial().omit({ submitNow: true });

const SubmitDraftSchema = z.object({
  termsAccepted: z.literal(true, {
    message: 'You must accept the Terms & Conditions before submitting.',
  }),
  accuracyDeclared: z.literal(true, {
    message: 'You must declare that the submitted payment details are accurate.',
  }),
});

const VerifyPaymentSchema = z.object({
  decision: z.enum(['VERIFIED', 'REJECTED']),
  notes: z
    .string()
    .trim()
    .min(3, 'Provide verification notes or reason.')
    .max(500),
});

const ActivateRequestSchema = z.object({
  overrideTierCode: z.enum(['m2_starter', 'm2_professional', 'm2_vip']).optional(),
  overrideDurationMonths: z.coerce.number().int().positive().optional(),
  overrideMaxUsers: z.coerce.number().int().positive().optional(),
  reason: z.string().trim().max(300).optional().nullable(),
});

const RejectRequestSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Enter a clear rejection reason.')
    .max(500),
});

const DirectAdminActionSchema = z.object({
  tierCode: z.enum(['m2_starter', 'm2_professional', 'm2_vip']),
  durationMonths: z.coerce.number().int().positive(),
  bankTransactionReference: z
    .string()
    .trim()
    .min(3, 'Enter the verified bank transaction reference.')
    .max(120),
  amountPaidCents: z.coerce.number().int().min(100),
  currency: z.enum(['NGN', 'USD']).default('NGN'),
  paymentDate: z.string().trim().optional(),
  paymentVerified: z.literal(true, {
    message: 'Confirm independent bank payment verification before proceeding.',
  }),
  confirmed: z.literal(true, {
    message: 'Explicit confirmation is required before modifying this subscription.',
  }),
  reason: z.string().trim().max(300).optional().nullable(),
});

const PaymentAccountSchema = z.object({
  bankName: z.string().trim().min(2, 'Bank name is required.').max(120),
  accountName: z.string().trim().min(2, 'Account name is required.').max(160),
  accountNumber: z
    .string()
    .trim()
    .min(6, 'Enter a valid account number.')
    .max(40),
  accountType: z.string().trim().min(2, 'Account type is required.').max(60),
  paymentInstructions: z
    .string()
    .trim()
    .min(5, 'Payment instructions are required.')
    .max(1000),
  altBankName: z.string().trim().max(120).optional().nullable(),
  altAccountName: z.string().trim().max(160).optional().nullable(),
  altAccountNumber: z.string().trim().max(40).optional().nullable(),
  altAccountType: z.string().trim().max(60).optional().nullable(),
  altPaymentInstructions: z.string().trim().max(1000).optional().nullable(),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});

const PaymentAccountStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE']),
});

const ALLOWED_RECEIPT_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
]);

function mapReqError(err: unknown): unknown {
  if (err instanceof PaymentAccountDomainError) {
    return err.code === 'NOT_FOUND'
      ? new NotFoundError(err.message)
      : new ValidationError(err.message);
  }
  if (!(err instanceof SubscriptionRequestDomainError)) return err;
  switch (err.code) {
    case 'REQUEST_NOT_FOUND':
    case 'ORG_NOT_FOUND':
    case 'PLAN_NOT_CONFIGURED':
      return new NotFoundError(err.message);
    case 'INVALID_REQUEST_STATE':
    case 'PAYMENT_ACCOUNT_NOT_CONFIGURED':
      return new ConflictError(err.message);
    case 'PAYMENT_NOT_VERIFIED':
      return new PaymentVerificationError(err.message);
    case 'INVALID_TIER_DURATION':
    case 'RECEIPT_REQUIRED':
    case 'CONFIRMATION_REQUIRED':
    default:
      return new ValidationError(err.message);
  }
}

function assertOrgAdminOrSuper(platformRole: string) {
  if (platformRole !== 'org_admin' && platformRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only authorized Team Admins or Super Admins can access subscription requests.',
    );
  }
}

function parsePaymentDate(raw: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError('Invalid payment date format.');
  }
  return parsed;
}

export function createSubscriptionRequestRouter(): Router {
  const router = Router();

  // --- Team Admin Routes (exempt from post-grace SUBSCRIPTION_REQUIRED block) ---

  router.get(
    '/org/payment-account/active',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        const account = await getActivePaymentAccount();
        return sendSuccess(req, res, { account });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/org/onboarding-subscription-status',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        const onboarding = await evaluateOrganizationOnboardingState(
          Number(req.tenantContext!.organizationId),
        );
        return sendSuccess(req, res, { onboarding });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/org/recovery-portal/status',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const recovery = await getSubscriptionRecoveryPortalStatus(
          Number(req.tenantContext!.organizationId),
        );
        res.setHeader('Cache-Control', 'no-store');
        return sendSuccess(req, res, { recovery });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/org/subscription-requests/prefill',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const prefill = await getOrganizationRequestPrefill(
          Number(req.tenantContext!.organizationId),
        );
        return sendSuccess(req, res, prefill);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/org/subscription-requests',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const items = await listOrgSubscriptionRequests(
          Number(req.tenantContext!.organizationId),
        );
        return sendSuccess(req, res, { items });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/org/subscription-requests',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const parsed = CreateRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the subscription request form fields.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        if (
          parsed.data.submitNow &&
          (!parsed.data.termsAccepted || !parsed.data.accuracyDeclared)
        ) {
          throw new ValidationError(
            'Please accept the Terms & Conditions and declare payment accuracy before submitting.',
          );
        }

        const created = await createSubscriptionRequestRecord({
          organizationId: Number(req.tenantContext!.organizationId),
          requestedByUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          requestType: parsed.data.requestType,
          requestedTierCode: parsed.data.requestedTierCode,
          requestedDurationMonths: parsed.data.requestedDurationMonths,
          organizationPhone: parsed.data.organizationPhone ?? null,
          organizationEmail: parsed.data.organizationEmail ?? null,
          amountPaidCents: parsed.data.amountPaidCents,
          currency: parsed.data.currency,
          bankTransactionReference: parsed.data.bankTransactionReference,
          paymentDate: parsePaymentDate(parsed.data.paymentDate),
          termsAccepted: parsed.data.termsAccepted,
          accuracyDeclared: parsed.data.accuracyDeclared,
          notes: parsed.data.notes ?? null,
          submitNow: parsed.data.submitNow,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { request: created }, 201);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/org/subscription-requests/:requestId',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const record = await getSubscriptionRequestById(
          id,
          Number(req.tenantContext!.organizationId),
        );
        if (!record) {
          throw new NotFoundError('Subscription request was not found.');
        }
        return sendSuccess(req, res, { request: record });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.patch(
    '/org/subscription-requests/:requestId',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = UpdateDraftSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the draft update fields.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const updated = await updateDraftSubscriptionRequest({
          requestId: id,
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          patch: {
            ...parsed.data,
            paymentDate: parsed.data.paymentDate
              ? parsePaymentDate(parsed.data.paymentDate)
              : undefined,
          },
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, { request: updated });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/org/subscription-requests/:requestId/submit',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = SubmitDraftSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Terms acceptance and payment accuracy declaration are required.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const submitted = await submitDraftSubscriptionRequest({
          requestId: id,
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          termsAccepted: true,
          accuracyDeclared: true,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, { request: submitted });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  // Raw binary payment receipt upload -> validated via existing File Storage Engine
  router.post(
    '/org/subscription-requests/:requestId/receipt',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const existing = await getSubscriptionRequestById(
          id,
          Number(req.tenantContext!.organizationId),
        );
        if (!existing) {
          throw new NotFoundError('Subscription request was not found.');
        }

        const rawFileName = decodeURIComponent(
          req.header('x-file-name') ?? 'payment-receipt.pdf',
        ).trim();
        const ext = rawFileName.split('.').pop()?.toLowerCase() ?? '';
        if (!ALLOWED_RECEIPT_EXTENSIONS.has(ext)) {
          throw new ValidationError(
            'Unsupported receipt format. Upload a PDF, PNG, JPG, JPEG, or WEBP file.',
          );
        }
        const mimeType = (
          req.header('x-mime-type') ??
          req.header('content-type') ??
          'application/octet-stream'
        )
          .split(';')[0]
          .trim();

        const chunks: Buffer[] = [];
        let total = 0;
        const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
        await new Promise<void>((resolve, reject) => {
          req.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > MAX_RECEIPT_BYTES) {
              reject(new ValidationError('Receipt file exceeds the 10 MB limit.'));
              return;
            }
            chunks.push(chunk);
          });
          req.on('end', () => resolve());
          req.on('error', reject);
        });
        const payload = Buffer.concat(chunks);
        if (payload.length === 0) {
          throw new ValidationError('Receipt file cannot be empty.');
        }

        const stored = await uploadDirectFile({
          organizationId: Number(req.tenantContext!.organizationId),
          userId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          fileName: rawFileName,
          mimeType,
          payload,
          sourceModuleId: 'subscription_receipt',
          retentionProtected: true,
          ipAddress: extractTrustedClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        const updated = await attachReceiptMetadataToRequest({
          requestId: id,
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          fileId: Number(stored.id),
          fileName: stored.safeName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.checksumSha256,
          auditRequestId: req.requestId,
        });

        return sendSuccess(req, res, { request: updated, file: stored });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  // Authenticated private receipt download (no public URL)
  router.get(
    '/org/subscription-requests/:requestId/receipt',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const record = await getSubscriptionRequestById(
          id,
          Number(req.tenantContext!.organizationId),
        );
        if (!record || !record.receiptFileId) {
          throw new NotFoundError('No payment receipt found for this request.');
        }
        const inline = req.query.inline === '1';
        const { stream, file } = await openAuthorizedFileDownload({
          organizationId: Number(record.organizationId),
          fileId: Number(record.receiptFileId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          disposition: inline ? 'inline' : 'attachment',
          ipAddress: extractTrustedClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });
        res.setHeader('Content-Type', file.mimeType);
        res.setHeader(
          'Content-Disposition',
          `${inline ? 'inline' : 'attachment'}; filename="${file.safeName.replace(/"/g, '')}"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        stream.pipe(res);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  // Printable PDF copy download (no passwords/secrets)
  router.get(
    '/org/subscription-requests/:requestId/pdf',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.principal!.platformRole);
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const record = await getSubscriptionRequestById(
          id,
          Number(req.tenantContext!.organizationId),
        );
        if (!record) {
          throw new NotFoundError('Subscription request was not found.');
        }
        const pdf = await generateSubscriptionRequestPdfBuffer(record);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${record.requestReference}.pdf"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.send(pdf);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  // --- Super Admin Review, Verification & Direct Registry Action Routes ---

  router.get(
    '/admin/subscription-analytics',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const analytics = await getAdminSubscriptionAnalytics();
        res.setHeader('Cache-Control', 'no-store');
        return sendSuccess(req, res, { analytics });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/admin/subscription-requests',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const status =
          typeof req.query.status === 'string' && req.query.status.trim()
            ? req.query.status.trim()
            : undefined;
        const requestType =
          typeof req.query.requestType === 'string' &&
          req.query.requestType.trim()
            ? req.query.requestType.trim()
            : undefined;
        const orgId =
          typeof req.query.organizationId === 'string' &&
          Number.isInteger(Number(req.query.organizationId))
            ? Number(req.query.organizationId)
            : undefined;
        const q =
          typeof req.query.q === 'string' ? req.query.q.trim() : undefined;

        const items = await listAdminSubscriptionRequests({
          status,
          requestType,
          organizationId: orgId,
          q,
        });
        return sendSuccess(req, res, { items });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/admin/subscription-requests/:requestId',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const record = await getSubscriptionRequestById(id);
        if (!record) {
          throw new NotFoundError('Subscription request was not found.');
        }
        return sendSuccess(req, res, { request: record });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/admin/subscription-requests/:requestId/receipt',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const record = await getSubscriptionRequestById(id);
        if (!record || !record.receiptFileId) {
          throw new NotFoundError('No payment receipt found for this request.');
        }
        const inline = req.query.inline === '1';
        const { stream, file } = await openAuthorizedFileDownload({
          organizationId: Number(record.organizationId),
          fileId: Number(record.receiptFileId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          disposition: inline ? 'inline' : 'attachment',
          ipAddress: extractTrustedClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });
        res.setHeader('Content-Type', file.mimeType);
        res.setHeader(
          'Content-Disposition',
          `${inline ? 'inline' : 'attachment'}; filename="${file.safeName.replace(/"/g, '')}"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        stream.pipe(res);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.get(
    '/admin/subscription-requests/:requestId/pdf',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const record = await getSubscriptionRequestById(id);
        if (!record) {
          throw new NotFoundError('Subscription request was not found.');
        }
        const pdf = await generateSubscriptionRequestPdfBuffer(record);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${record.requestReference}.pdf"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.send(pdf);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/subscription-requests/:requestId/review',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const updated = await markSubscriptionRequestUnderReview({
          requestId: id,
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, { request: updated });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/subscription-requests/:requestId/verify-payment',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = VerifyPaymentSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Provide verification decision and notes.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const updated = await verifySubscriptionRequestPayment({
          requestId: id,
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          decision: parsed.data.decision,
          notes: parsed.data.notes,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, { request: updated });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/subscription-requests/:requestId/renew',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = ActivateRequestSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid renewal parameters.');
        }
        const result = await processSubscriptionRequestActivation({
          requestId: id,
          expectedType: 'RENEWAL',
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          ...parsed.data,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/subscription-requests/:requestId/change-plan',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = ActivateRequestSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid plan change parameters.');
        }
        const result = await processSubscriptionRequestActivation({
          requestId: id,
          expectedType: 'CHANGE_PLAN',
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          ...parsed.data,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/subscription-requests/:requestId/activate',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = ActivateRequestSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid activation parameters.');
        }
        const result = await processSubscriptionRequestActivation({
          requestId: id,
          expectedType: 'SUBSCRIBE',
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          ...parsed.data,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  // --- Super Admin Bank Payment Account Configuration Routes ---

  router.get(
    '/admin/payment-accounts',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const items = await listPaymentAccountsForAdmin();
        return sendSuccess(req, res, { items });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/payment-accounts',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const parsed = PaymentAccountSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please complete all required bank account fields.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const account = await createPaymentAccount({
          ...parsed.data,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { account }, 201);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.put(
    '/admin/payment-accounts/:accountId',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const accountId = Number(req.params.accountId);
        if (!Number.isInteger(accountId) || accountId <= 0) {
          throw new ValidationError('Invalid payment account ID.');
        }
        const parsed = PaymentAccountSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please complete all required bank account fields.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const account = await updatePaymentAccount(accountId, {
          ...parsed.data,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { account });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.patch(
    '/admin/payment-accounts/:accountId/status',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const accountId = Number(req.params.accountId);
        if (!Number.isInteger(accountId) || accountId <= 0) {
          throw new ValidationError('Invalid payment account ID.');
        }
        const parsed = PaymentAccountStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Select ACTIVE or INACTIVE status.');
        }
        const account = await setPaymentAccountStatus({
          accountId,
          status: parsed.data.status,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.principal!.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { account });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/subscription-requests/:requestId/reject',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const id = Number(req.params.requestId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new ValidationError('Invalid subscription request ID.');
        }
        const parsed = RejectRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'A rejection reason is required.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const updated = await rejectSubscriptionRequest({
          requestId: id,
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          reason: parsed.data.reason,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, { request: updated });
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  // Direct Super Admin Organization Registry actions (Renew Subscription / Change Plan)
  router.post(
    '/admin/organizations/:organizationId/renew-subscription',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.params.organizationId);
        if (!Number.isInteger(orgId) || orgId <= 0) {
          throw new ValidationError('Invalid organization ID.');
        }
        const parsed = DirectAdminActionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Payment verification, valid tier/duration, and explicit confirmation are required.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const result = await executeDirectAdminSubscriptionAction({
          organizationId: orgId,
          actionType: 'RENEWAL',
          tierCode: parsed.data.tierCode,
          durationMonths: parsed.data.durationMonths,
          bankTransactionReference: parsed.data.bankTransactionReference,
          amountPaidCents: parsed.data.amountPaidCents,
          currency: parsed.data.currency,
          paymentDate: parsed.data.paymentDate
            ? parsePaymentDate(parsed.data.paymentDate)
            : undefined,
          paymentVerified: true,
          confirmed: true,
          reason: parsed.data.reason ?? null,
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  router.post(
    '/admin/organizations/:organizationId/change-plan',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.params.organizationId);
        if (!Number.isInteger(orgId) || orgId <= 0) {
          throw new ValidationError('Invalid organization ID.');
        }
        const parsed = DirectAdminActionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Payment verification, valid tier/duration, and explicit confirmation are required.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const result = await executeDirectAdminSubscriptionAction({
          organizationId: orgId,
          actionType: 'CHANGE_PLAN',
          tierCode: parsed.data.tierCode,
          durationMonths: parsed.data.durationMonths,
          bankTransactionReference: parsed.data.bankTransactionReference,
          amountPaidCents: parsed.data.amountPaidCents,
          currency: parsed.data.currency,
          paymentDate: parsed.data.paymentDate
            ? parsePaymentDate(parsed.data.paymentDate)
            : undefined,
          paymentVerified: true,
          confirmed: true,
          reason: parsed.data.reason ?? null,
          reviewerUserId: Number(req.principal!.userId),
          reviewerRole: req.principal!.platformRole,
          auditRequestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(mapReqError(err));
      }
    },
  );

  return router;
}
