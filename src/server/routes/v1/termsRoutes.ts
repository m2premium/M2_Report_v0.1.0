import { Router } from 'express';
import { z } from 'zod';
import {
  TermsDomainError,
  checkUserTermsAcceptanceStatus,
  createTermsDraftVersion,
  getTermsAdminMonitoringOverview,
  listAllTermsVersions,
  publishTermsVersion,
  recordTermsAcceptance,
  updateTermsDraftVersion,
} from '../../../db/termsRepository.ts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import { requireAuth, requirePermission } from '../../middleware/auth.ts';
import { extractTrustedClientIp } from '../../services/securityUtils.ts';

const TermsSectionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  order: z.coerce.number().int().positive(),
  heading: z.string().trim().min(2).max(160),
  body: z.string().trim().min(5).max(8000),
});

const AcceptTermsSchema = z.object({
  termsVersionId: z.coerce.number().int().positive(),
  versionCode: z.string().trim().min(2).max(64),
  documentHash: z.string().trim().min(16).max(128).optional(),
  accepted: z.literal(true, {
    message:
      'You must check the agreement box to accept the M2 Terms & Conditions.',
  }),
});

const CreateTermsVersionSchema = z.object({
  versionCode: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(
      /^[A-Za-z0-9._-]+$/,
      'Version code may only contain letters, numbers, dots, underscores, and hyphens.',
    ),
  title: z.string().trim().min(3).max(200),
  summary: z.string().trim().max(500).optional().nullable(),
  isMandatory: z.boolean().default(true),
  privacyPolicyVersion: z.string().trim().min(2).max(64).optional(),
  locationPolicyVersion: z.string().trim().min(2).max(64).optional(),
  sections: z.array(TermsSectionSchema).min(1).max(50),
});

const UpdateTermsVersionSchema = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  summary: z.string().trim().max(500).optional().nullable(),
  isMandatory: z.boolean().optional(),
  privacyPolicyVersion: z.string().trim().min(2).max(64).optional(),
  locationPolicyVersion: z.string().trim().min(2).max(64).optional(),
  sections: z.array(TermsSectionSchema).min(1).max(50).optional(),
});

function mapTermsError(err: unknown): unknown {
  if (!(err instanceof TermsDomainError)) return err;
  switch (err.code) {
    case 'TERMS_NOT_FOUND':
      return new NotFoundError(err.message);
    case 'TERMS_VERSION_EXISTS':
    case 'TERMS_NOT_CURRENT':
    case 'TERMS_NOT_DRAFT':
      return new ConflictError(err.message);
    case 'TERMS_HASH_MISMATCH':
    case 'TERMS_INVALID_SECTIONS':
    default:
      return new ValidationError(err.message);
  }
}

export function createTermsRouter(): Router {
  const router = Router();

  // Authenticated users can retrieve the current Terms & acceptance status
  // (Exempt from TERMS_ACCEPTANCE_REQUIRED gate inside requireAuth.)
  router.get('/terms/current', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      const status = await checkUserTermsAcceptanceStatus(
        Number(principal.userId),
      );
      return sendSuccess(req, res, {
        required:
          principal.platformRole === 'org_admin' ? status.required : false,
        acceptedCurrent: status.acceptedCurrent,
        activeVersion: status.activeVersion,
        latestAcceptance: status.latestAcceptance,
        gpsConsentSeparate: true,
      });
    } catch (err) {
      next(mapTermsError(err));
    }
  });

  router.post('/terms/accept', requireAuth, async (req, res, next) => {
    try {
      const parsed = AcceptTermsSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Please read the Terms & Conditions and check the agreement checkbox before continuing.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const principal = req.principal!;
      const rawOrgId = req.header('x-organization-id')?.trim();
      const orgIdNum =
        rawOrgId && Number.isInteger(Number(rawOrgId)) && Number(rawOrgId) > 0
          ? Number(rawOrgId)
          : null;

      const acceptance = await recordTermsAcceptance({
        userId: Number(principal.userId),
        organizationId: orgIdNum,
        actorRole: principal.platformRole,
        termsVersionId: parsed.data.termsVersionId,
        versionCode: parsed.data.versionCode,
        documentHash: parsed.data.documentHash ?? null,
        requestId: req.requestId ?? null,
        ipAddress: extractTrustedClientIp(req),
      });

      return sendSuccess(req, res, { acceptance }, 201);
    } catch (err) {
      next(mapTermsError(err));
    }
  });

  // --- Super Admin Terms Management & Acceptance Monitoring ---

  router.get(
    '/admin/terms/overview',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const overview = await getTermsAdminMonitoringOverview();
        return sendSuccess(req, res, overview);
      } catch (err) {
        next(mapTermsError(err));
      }
    },
  );

  router.get(
    '/admin/terms/versions',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const versions = await listAllTermsVersions();
        return sendSuccess(req, res, { versions });
      } catch (err) {
        next(mapTermsError(err));
      }
    },
  );

  router.post(
    '/admin/terms/versions',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const parsed = CreateTermsVersionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the Terms & Conditions draft fields.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const created = await createTermsDraftVersion({
          ...parsed.data,
          actorUserId: Number(req.principal!.userId),
          requestId: req.requestId ?? null,
        });
        return sendSuccess(req, res, created, 201);
      } catch (err) {
        next(mapTermsError(err));
      }
    },
  );

  router.patch(
    '/admin/terms/versions/:versionId',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const versionId = Number(req.params.versionId);
        if (!Number.isInteger(versionId) || versionId <= 0) {
          throw new ValidationError('Invalid Terms version identifier.');
        }

        const parsed = UpdateTermsVersionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the Terms & Conditions update fields.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const updated = await updateTermsDraftVersion({
          versionId,
          ...parsed.data,
          actorUserId: Number(req.principal!.userId),
          requestId: req.requestId ?? null,
        });
        return sendSuccess(req, res, updated);
      } catch (err) {
        next(mapTermsError(err));
      }
    },
  );

  router.post(
    '/admin/terms/versions/:versionId/publish',
    requireAuth,
    requirePermission('platform:manage'),
    async (req, res, next) => {
      try {
        const versionId = Number(req.params.versionId);
        if (!Number.isInteger(versionId) || versionId <= 0) {
          throw new ValidationError('Invalid Terms version identifier.');
        }

        const published = await publishTermsVersion({
          versionId,
          actorUserId: Number(req.principal!.userId),
          requestId: req.requestId ?? null,
        });
        return sendSuccess(req, res, published);
      } catch (err) {
        next(mapTermsError(err));
      }
    },
  );

  return router;
}
