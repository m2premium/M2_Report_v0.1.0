import { Router } from 'express';
import { z } from 'zod';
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
import {
  deleteUserVerificationRecord,
  getUserVerificationRecordForUser,
  listOrganizationVerificationRecords,
  purgeExpiredVerificationRecords,
  saveUserVerificationCapture,
} from '../../services/verificationService.ts';

const SaveVerificationSchema = z
  .object({
    consentGranted: z.boolean(),
    consentTimestamp: z.string().datetime().optional().nullable(),
    faceCaptureDataUrl: z.string().max(3_000_000).optional().nullable(),
    gpsLatitude: z.number().min(-90).max(90).optional().nullable(),
    gpsLongitude: z.number().min(-180).max(180).optional().nullable(),
    gpsAccuracyMeters: z.number().min(0).max(100_000).optional().nullable(),
    gpsCaptureTimestamp: z.string().datetime().optional().nullable(),
  })
  .strict();

export function createVerificationRouter(): Router {
  const router = Router();

  router.get(
    '/org/verification/me',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const record = await getUserVerificationRecordForUser({
          organizationId: Number(tenant.organizationId),
          targetUserId: Number(principal.userId),
          requesterUserId: Number(principal.userId),
          requesterEffectiveRole: tenant.effectiveRole,
        });

        return sendSuccess(req, res, { record });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/verification/capture',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const parsed = SaveVerificationSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please verify consent and GPS coordinate fields before submitting.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        if (
          parsed.data.faceCaptureDataUrl &&
          parsed.data.faceCaptureDataUrl.trim().length > 0
        ) {
          throw new ValidationError(
            'Face biometric capture has been removed from M2 Report. Use Attendance & GPS for morning Clock In and evening Clock Out (8 hours apart).',
            [
              {
                field: 'faceCaptureDataUrl',
                message: 'Face biometric capture is disabled.',
              },
            ],
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const record = await saveUserVerificationCapture({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          consentGranted: parsed.data.consentGranted,
          consentTimestamp: parsed.data.consentTimestamp ?? null,
          faceCaptureDataUrl: null,
          gpsLatitude: parsed.data.gpsLatitude ?? null,
          gpsLongitude: parsed.data.gpsLongitude ?? null,
          gpsAccuracyMeters: parsed.data.gpsAccuracyMeters ?? null,
          gpsCaptureTimestamp: parsed.data.gpsCaptureTimestamp ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, { record }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/org/verification/me',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:read'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const result = await deleteUserVerificationRecord({
          organizationId: Number(tenant.organizationId),
          targetUserId: Number(principal.userId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/verification/records',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        if (
          tenant.effectiveRole !== 'super_admin' &&
          tenant.effectiveRole !== 'org_admin'
        ) {
          throw new AuthorizationError(
            'Administrator access is required to inspect organization verification records.',
          );
        }

        const items = await listOrganizationVerificationRecords({
          organizationId: Number(tenant.organizationId),
          requesterEffectiveRole: tenant.effectiveRole,
        });

        return sendSuccess(req, res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/verification/records/:userId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:read'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const record = await getUserVerificationRecordForUser({
          organizationId: Number(tenant.organizationId),
          targetUserId,
          requesterUserId: Number(principal.userId),
          requesterEffectiveRole: tenant.effectiveRole,
        });

        return sendSuccess(req, res, { record });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/org/verification/records/:userId',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:members:manage'),
    async (req, res, next) => {
      try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          throw new ValidationError('Invalid user identifier.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const result = await deleteUserVerificationRecord({
          organizationId: Number(tenant.organizationId),
          targetUserId,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/verification/purge-expired',
    requireAuth,
    requirePermission('platform:manage'),
    async (_req, res, next) => {
      try {
        const purgedCount = await purgeExpiredVerificationRecords();
        return sendSuccess(_req, res, { purgedCount });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
