import { Router } from 'express';
import { z } from 'zod';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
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
  captureIndependentGpsCoordinate,
  clockInAttendance,
  clockOutAttendance,
  getAttendanceGpsOverview,
  overrideAttendanceSession,
  queryAttendanceHistory,
  recordAttendanceClientGpsEvent,
} from '../../services/attendanceGpsService.ts';
import {
  assignUserWorkLga,
  getOrganizationAttendancePolicy,
  importLgaBoundariesFromGeoJson,
  listNigeriaLgaDirectory,
  listOrganizationLgaAssignments,
  syncLgaBoundaryFromNominatim,
  updateOrganizationAttendancePolicy,
} from '../../services/geofenceService.ts';

const GpsCoordinateInputSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracyMeters: z.number().min(0).max(100_000).optional().nullable(),
    purpose: z.string().trim().min(1).max(60).optional(),
    consentGranted: z.boolean().optional(),
    isMockLocation: z.boolean().optional(),
    clientTimestamp: z.string().trim().max(64).optional().nullable(),
    idempotencyKey: z.string().trim().min(4).max(120).optional().nullable(),
  })
  .strict();

const ClientGpsEventSchema = z
  .object({
    eventType: z.enum(['GPS_PERMISSION_DENIED', 'GPS_INACCURATE']),
    message: z.string().trim().min(3).max(400),
    accuracyMeters: z.number().min(0).max(100_000).optional().nullable(),
  })
  .strict();

const HistoryQuerySchema = z.object({
  fromDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  toDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  filterOrganizationId: z.coerce.number().int().positive().optional(),
  filterUserId: z.coerce.number().int().positive().optional(),
  lgaCode: z.string().trim().max(80).optional(),
  status: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const AdminOverrideSchema = z
  .object({
    reason: z.string().trim().min(8).max(500),
  })
  .strict();

const LgaDirectoryQuerySchema = z.object({
  stateName: z.string().trim().max(80).optional(),
  search: z.string().trim().max(80).optional(),
  configuredOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const ImportGeoJsonSchema = z
  .object({
    geoJson: z.unknown(),
    sourceName: z.string().trim().min(2).max(120),
    fallbackLgaCode: z.string().trim().max(80).optional(),
  })
  .strict();

const SyncOsmBoundarySchema = z
  .object({
    lgaCode: z.string().trim().min(3).max(80),
  })
  .strict();

const UpdatePolicySchema = z
  .object({
    defaultLgaCode: z.string().trim().max(80).optional().nullable(),
    maxGpsAccuracyMeters: z.number().int().min(10).max(1000).optional(),
    expectedClockInTime: z.string().trim().max(10).optional().nullable(),
    maxSpeedKmh: z.number().int().min(50).max(1000).optional(),
    requireExplicitConsent: z.boolean().optional(),
  })
  .strict();

const AssignLgaSchema = z
  .object({
    userId: z.coerce.number().int().positive(),
    lgaCode: z.string().trim().min(3).max(80),
    notes: z.string().trim().max(240).optional().nullable(),
  })
  .strict();

function extractIdempotencyKey(
  headerVal: string | string[] | undefined,
  bodyVal: string | null | undefined,
): string | null {
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim().slice(0, 120);
  }
  if (typeof bodyVal === 'string' && bodyVal.trim()) {
    return bodyVal.trim().slice(0, 120);
  }
  return null;
}

export function createAttendanceGpsRouter(): Router {
  const router = Router();

  router.get(
    '/attendance-gps/overview',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const overview = await getAttendanceGpsOverview({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          requesterEffectiveRole: tenant.effectiveRole,
        });

        return sendSuccess(req, res, overview);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/capture',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = GpsCoordinateInputSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid GPS latitude and longitude coordinates are required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const result = await captureIndependentGpsCoordinate({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          latitude: parsed.data.latitude,
          longitude: parsed.data.longitude,
          accuracyMeters: parsed.data.accuracyMeters ?? null,
          purpose: parsed.data.purpose,
          consentGranted: parsed.data.consentGranted ?? true,
          isMockLocation: parsed.data.isMockLocation,
          clientTimestamp: parsed.data.clientTimestamp,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/clock-in',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = GpsCoordinateInputSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Live GPS coordinates and accuracy are required to Clock In.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const idempotencyKey = extractIdempotencyKey(
          req.headers['idempotency-key'],
          parsed.data.idempotencyKey,
        );

        const result = await clockInAttendance({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          latitude: parsed.data.latitude,
          longitude: parsed.data.longitude,
          accuracyMeters: parsed.data.accuracyMeters ?? null,
          consentGranted: parsed.data.consentGranted,
          isMockLocation: parsed.data.isMockLocation,
          clientTimestamp: parsed.data.clientTimestamp,
          idempotencyKey,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/clock-out',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = GpsCoordinateInputSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Live GPS coordinates and accuracy are required to verify your Clock-In LGA for Clock Out.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;
        const idempotencyKey = extractIdempotencyKey(
          req.headers['idempotency-key'],
          parsed.data.idempotencyKey,
        );

        const result = await clockOutAttendance({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          latitude: parsed.data.latitude,
          longitude: parsed.data.longitude,
          accuracyMeters: parsed.data.accuracyMeters ?? null,
          consentGranted: parsed.data.consentGranted,
          isMockLocation: parsed.data.isMockLocation,
          clientTimestamp: parsed.data.clientTimestamp,
          idempotencyKey,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/events/gps-status',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = ClientGpsEventSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid GPS status event payload.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const saved = await recordAttendanceClientGpsEvent({
          organizationId: Number(tenant.organizationId),
          userId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          eventType: parsed.data.eventType,
          message: parsed.data.message,
          accuracyMeters: parsed.data.accuracyMeters ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, saved, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/attendance-gps/history',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = HistoryQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid attendance history filter parameters.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const result = await queryAttendanceHistory({
          organizationId: Number(tenant.organizationId),
          requesterUserId: Number(principal.userId),
          requesterEffectiveRole: tenant.effectiveRole,
          fromDate: parsed.data.fromDate,
          toDate: parsed.data.toDate,
          filterOrganizationId: parsed.data.filterOrganizationId,
          filterUserId: parsed.data.filterUserId,
          lgaCode: parsed.data.lgaCode,
          status: parsed.data.status,
          page: parsed.data.page,
          limit: parsed.data.limit,
        });

        await recordOrganizationAuditEvent({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          action: 'attendance.history_viewed',
          result: 'success',
          targetType: 'attendance_history',
          details: {
            fromDate: parsed.data.fromDate ?? null,
            toDate: parsed.data.toDate ?? null,
            lgaCode: parsed.data.lgaCode ?? null,
            status: parsed.data.status ?? null,
            totalRows: result.total,
          },
          requestId: req.requestId,
        }).catch(() => undefined);

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/sessions/:sessionId/override',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const sessionId = Number(req.params.sessionId);
        if (!Number.isInteger(sessionId) || sessionId <= 0) {
          throw new ValidationError('Invalid attendance session identifier.');
        }

        const parsed = AdminOverrideSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'An override reason of at least 8 characters is required.',
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const updated = await overrideAttendanceSession({
          organizationId: Number(tenant.organizationId),
          sessionId,
          reason: parsed.data.reason,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/attendance-gps/lga-directory',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = LgaDirectoryQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new ValidationError('Invalid LGA directory filter query.');
        }

        const directory = await listNigeriaLgaDirectory({
          stateName: parsed.data.stateName,
          search: parsed.data.search,
          configuredOnly: parsed.data.configuredOnly,
        });

        return sendSuccess(req, res, directory);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/boundaries/import',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        if (
          tenant.effectiveRole !== 'super_admin' &&
          principal.platformRole !== 'super_admin'
        ) {
          throw new AuthorizationError(
            'Only Super Administrators can import or update LGA boundary datasets.',
          );
        }

        const parsed = ImportGeoJsonSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Valid GeoJSON boundary dataset and source name are required.',
          );
        }

        const result = await importLgaBoundariesFromGeoJson({
          geoJson: parsed.data.geoJson,
          sourceName: parsed.data.sourceName,
          fallbackLgaCode: parsed.data.fallbackLgaCode,
          actorUserId: Number(principal.userId),
          requestId: req.requestId,
        });

        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/boundaries/sync-osm',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;
        if (
          tenant.effectiveRole !== 'super_admin' &&
          principal.platformRole !== 'super_admin'
        ) {
          throw new AuthorizationError(
            'Only Super Administrators can synchronize Nigerian LGA boundaries.',
          );
        }

        const parsed = SyncOsmBoundarySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Valid Nigerian LGA code is required.');
        }

        const summary = await syncLgaBoundaryFromNominatim({
          lgaCode: parsed.data.lgaCode,
          actorUserId: Number(principal.userId),
          requestId: req.requestId,
        });

        return sendSuccess(req, res, summary, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/attendance-gps/policy',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const policy = await getOrganizationAttendancePolicy(
          Number(req.tenantContext!.organizationId),
        );
        return sendSuccess(req, res, policy);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/attendance-gps/policy',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = UpdatePolicySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid attendance geofence policy settings.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const policy = await updateOrganizationAttendancePolicy({
          organizationId: Number(tenant.organizationId),
          defaultLgaCode: parsed.data.defaultLgaCode,
          maxGpsAccuracyMeters: parsed.data.maxGpsAccuracyMeters,
          expectedClockInTime: parsed.data.expectedClockInTime,
          maxSpeedKmh: parsed.data.maxSpeedKmh,
          requireExplicitConsent: parsed.data.requireExplicitConsent,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, policy);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/attendance-gps/assignments',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        if (
          tenant.effectiveRole !== 'super_admin' &&
          tenant.effectiveRole !== 'org_admin'
        ) {
          throw new AuthorizationError(
            'Administrator permissions are required to view organization LGA assignments.',
          );
        }

        const assignments = await listOrganizationLgaAssignments(
          Number(tenant.organizationId),
        );
        return sendSuccess(req, res, assignments);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance-gps/assignments',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:attendance_gps:access'),
    async (req, res, next) => {
      try {
        const parsed = AssignLgaSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Valid userId and lgaCode are required.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const assignment = await assignUserWorkLga({
          organizationId: Number(tenant.organizationId),
          targetUserId: parsed.data.userId,
          lgaCode: parsed.data.lgaCode,
          notes: parsed.data.notes,
          actorUserId: Number(principal.userId),
          actorRole: tenant.effectiveRole,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, assignment);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
