import crypto from 'node:crypto';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  lte,
  sql,
} from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { notifyOrganizationAdminsEvent } from '../../db/submissionRepository.ts';
import {
  attendanceExceptions,
  attendanceIdempotencyKeys,
  attendanceSessions,
  gpsCaptureLogs,
  lgaBoundaries,
  organizationMemberships,
  organizations,
  users,
} from '../../db/schema.ts';
import {
  NIGERIA_LGA_ENTRIES,
  findNigeriaLgaByCode,
} from '../../shared/data/nigeriaLgas.ts';
import type {
  AttendanceDailySummary,
  AttendanceExceptionRecord,
  AttendanceGpsLocationResolved,
  AttendanceGpsOverviewResponse,
  AttendanceGpsVerificationStatus,
  AttendanceMonthlySummary,
  AttendanceOperationalStatus,
  AttendanceSessionRecord,
  AttendanceSessionStatus,
  GpsCaptureLogRecord,
  LgaBoundaryGeometry,
  OrgAttendanceDashboardMetrics,
  SuperAdminAttendanceMetrics,
} from '../../shared/types/attendanceGps.ts';
import type { PlatformRole } from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import {
  findMatchingBoundaryForCoordinates,
  getBoundaryByLgaCode,
  getOrganizationAttendancePolicy,
  isPointInLgaBoundaryGeometry,
  listOrganizationLgaAssignments,
  resolveAuthorizedLgaAndBoundaryForUser,
} from './geofenceService.ts';
import {
  decryptSensitivePayload,
  encryptSensitivePayload,
} from './verificationService.ts';

export const DAILY_ATTENDANCE_LIMIT_SECONDS = 8 * 3600; // 8 hours per day (28800s)
const MAX_GPS_TIMESTAMP_AGE_MS = 5 * 60 * 1000; // 5 minutes

export function normalizeLgaName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(
      /\b(local government area|local government|lga|area council|municipal council|municipality|municipal|district)\b/g,
      ' ',
    )
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw.trim().toLowerCase();
}

export function formatWorkDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function formatHmsDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function generateAttendanceRef(now: Date): string {
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ATT-${datePart}-${rand}`;
}

function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function decryptNumericCoordinate(
  encrypted: string | null | undefined,
  fallbackNumeric: number | null | undefined,
): number | null {
  if (encrypted) {
    const raw = decryptSensitivePayload(encrypted);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return typeof fallbackNumeric === 'number' && Number.isFinite(fallbackNumeric)
    ? fallbackNumeric
    : null;
}

function mapGpsVerificationStatus(
  raw: string | null | undefined,
): AttendanceGpsVerificationStatus {
  const valid: AttendanceGpsVerificationStatus[] = [
    'VERIFIED_IN_LGA',
    'OUTSIDE_LGA_BLOCKED',
    'GEOFENCE_UNCONFIGURED',
    'GPS_INACCURATE',
    'GPS_PERMISSION_DENIED',
    'EXCEPTION_DETECTED',
    'ADMIN_OVERRIDE',
    'PENDING',
  ];
  return valid.includes(raw as AttendanceGpsVerificationStatus)
    ? (raw as AttendanceGpsVerificationStatus)
    : 'PENDING';
}

function mapSessionStatus(raw: string): AttendanceSessionStatus {
  if (raw === 'CLOCKED_OUT') return 'CLOCKED_OUT';
  if (raw === 'ADMIN_OVERRIDE') return 'ADMIN_OVERRIDE';
  return 'CLOCKED_IN';
}

function deriveSessionOperationalStatus(
  row: typeof attendanceSessions.$inferSelect,
  now: Date,
): AttendanceOperationalStatus {
  if (row.overrideApplied || row.status === 'ADMIN_OVERRIDE') {
    return 'ADMIN_OVERRIDE';
  }
  if (row.status === 'CLOCKED_OUT') {
    return 'CLOCKED_OUT';
  }
  const elapsed = Math.max(
    0,
    Math.floor((now.getTime() - row.clockInAt.getTime()) / 1000),
  );
  if (elapsed >= row.targetShiftSeconds) {
    return 'EIGHT_HOURS_COMPLETED';
  }
  return elapsed < 60 ? 'CLOCKED_IN' : 'WORKING';
}

function mapGpsCaptureRow(
  row: typeof gpsCaptureLogs.$inferSelect,
  canViewCoordinates: boolean,
  userInfo?: {
    email: string | null;
    displayName: string | null;
    assignedUid: string | null;
  },
): GpsCaptureLogRecord {
  const lat = canViewCoordinates
    ? decryptNumericCoordinate(row.latitudeEncrypted, row.latitude)
    : null;
  const lng = canViewCoordinates
    ? decryptNumericCoordinate(row.longitudeEncrypted, row.longitude)
    : null;

  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    userId: String(row.userId),
    userDisplayName: userInfo?.displayName ?? null,
    userEmail: userInfo?.email ?? null,
    userAssignedUid: userInfo?.assignedUid ?? null,
    latitude: lat,
    longitude: lng,
    accuracyMeters: row.accuracyMeters ?? null,
    lgaCode: row.lgaCode ?? null,
    lgaName: row.lgaName,
    townName: row.townName ?? null,
    stateName: row.stateName ?? null,
    displayAddress: row.displayAddress,
    boundingBox: row.boundingBox ?? null,
    purpose: row.purpose,
    verificationStatus: mapGpsVerificationStatus(row.verificationStatus),
    capturedAt: row.capturedAt.toISOString(),
  };
}

function mapAttendanceRow(
  row: typeof attendanceSessions.$inferSelect,
  now: Date,
  canViewCoordinates: boolean,
  userInfo?: {
    email: string | null;
    displayName: string | null;
    assignedUid: string | null;
    organizationName?: string | null;
    overrideByEmail?: string | null;
  },
): AttendanceSessionRecord {
  const expectedOut =
    row.expectedClockOutAt ??
    new Date(row.clockInAt.getTime() + row.targetShiftSeconds * 1000);

  return {
    id: String(row.id),
    attendanceRef: row.attendanceRef ?? `ATT-LEGACY-${row.id}`,
    organizationId: String(row.organizationId),
    organizationName: userInfo?.organizationName ?? null,
    userId: String(row.userId),
    userDisplayName: userInfo?.displayName ?? null,
    userEmail: userInfo?.email ?? null,
    userAssignedUid: userInfo?.assignedUid ?? null,
    workDate: row.workDate,
    status: mapSessionStatus(row.status),
    operationalStatus: deriveSessionOperationalStatus(row, now),
    clockInAt: row.clockInAt.toISOString(),
    expectedClockOutAt: expectedOut.toISOString(),
    clockOutAt: row.clockOutAt ? row.clockOutAt.toISOString() : null,
    targetShiftSeconds: row.targetShiftSeconds,
    workedSeconds: row.workedSeconds,
    clockInLatitude: canViewCoordinates
      ? decryptNumericCoordinate(row.clockInLatitudeEncrypted, row.clockInLatitude)
      : null,
    clockInLongitude: canViewCoordinates
      ? decryptNumericCoordinate(
          row.clockInLongitudeEncrypted,
          row.clockInLongitude,
        )
      : null,
    clockInAccuracyMeters: row.clockInAccuracyMeters ?? null,
    clockInGpsStatus: mapGpsVerificationStatus(row.clockInGpsStatus),
    clockInLgaCode: row.clockInLgaCode ?? null,
    clockInLga: row.clockInLga,
    clockInTown: row.clockInTown ?? null,
    clockInState: row.clockInState ?? null,
    clockInDisplayAddress: row.clockInDisplayAddress ?? null,
    clockInBoundingBox: row.clockInBoundingBox ?? null,
    clockInBoundaryRef: row.clockInBoundaryRef ?? null,
    clockOutLatitude:
      canViewCoordinates && row.clockOutLatitude !== null
        ? decryptNumericCoordinate(
            row.clockOutLatitudeEncrypted,
            row.clockOutLatitude,
          )
        : null,
    clockOutLongitude:
      canViewCoordinates && row.clockOutLongitude !== null
        ? decryptNumericCoordinate(
            row.clockOutLongitudeEncrypted,
            row.clockOutLongitude,
          )
        : null,
    clockOutAccuracyMeters: row.clockOutAccuracyMeters ?? null,
    clockOutGpsStatus: mapGpsVerificationStatus(row.clockOutGpsStatus),
    clockOutLgaCode: row.clockOutLgaCode ?? null,
    clockOutLga: row.clockOutLga ?? null,
    clockOutTown: row.clockOutTown ?? null,
    clockOutState: row.clockOutState ?? null,
    clockOutDisplayAddress: row.clockOutDisplayAddress ?? null,
    clockOutBoundaryRef: row.clockOutBoundaryRef ?? null,
    isLateArrival: row.isLateArrival,
    lateMinutes: row.lateMinutes,
    overrideApplied: row.overrideApplied,
    overrideReason: row.overrideReason ?? null,
    overrideByUserId: row.overrideByUserId ? String(row.overrideByUserId) : null,
    overrideByEmail: userInfo?.overrideByEmail ?? null,
    overrideAt: row.overrideAt ? row.overrideAt.toISOString() : null,
    lastBlockedClockOutAt: row.lastBlockedClockOutAt
      ? row.lastBlockedClockOutAt.toISOString()
      : null,
    lastBlockedClockOutLga: row.lastBlockedClockOutLga ?? null,
    lastBlockedClockOutReason: row.lastBlockedClockOutReason ?? null,
  };
}

function mapExceptionRow(
  row: typeof attendanceExceptions.$inferSelect,
  userInfo?: {
    email: string | null;
    displayName: string | null;
  },
): AttendanceExceptionRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    userId: String(row.userId),
    userDisplayName: userInfo?.displayName ?? null,
    userEmail: userInfo?.email ?? null,
    eventType: row.eventType,
    operationalStatus: row.operationalStatus as AttendanceOperationalStatus,
    lgaCode: row.lgaCode ?? null,
    lgaName: row.lgaName ?? null,
    message: row.message,
    accuracyMeters: row.accuracyMeters ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function recordExceptionEvent(input: {
  organizationId: number;
  userId: number;
  sessionId?: number | null;
  eventType: string;
  operationalStatus: AttendanceOperationalStatus;
  lgaCode?: string | null;
  lgaName?: string | null;
  message: string;
  accuracyMeters?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  metadata?: Record<string, unknown> | null;
  now?: Date;
}): Promise<void> {
  const eventTime = input.now ?? new Date();
  await db
    .insert(attendanceExceptions)
    .values({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: input.sessionId ?? null,
      eventType: input.eventType,
      operationalStatus: input.operationalStatus,
      lgaCode: input.lgaCode ?? null,
      lgaName: input.lgaName ?? null,
      message: input.message,
      accuracyMeters: input.accuracyMeters ?? null,
      latitudeEncrypted:
        typeof input.latitude === 'number' && Number.isFinite(input.latitude)
          ? encryptSensitivePayload(String(input.latitude))
          : null,
      longitudeEncrypted:
        typeof input.longitude === 'number' && Number.isFinite(input.longitude)
          ? encryptSensitivePayload(String(input.longitude))
          : null,
      metadata: input.metadata ?? null,
      createdAt: eventTime,
    })
    .catch(() => undefined);

  const isOverride = input.operationalStatus === 'ADMIN_OVERRIDE';
  await notifyOrganizationAdminsEvent({
    organizationId: input.organizationId,
    category: 'attendance',
    referenceType: 'attendance_session',
    referenceId: input.sessionId ? String(input.sessionId) : null,
    targetView: 'attendance_gps',
    eventType: isOverride ? 'attendance.override' : 'attendance.exception',
    title: isOverride
      ? 'Attendance override applied'
      : `Attendance alert: ${input.eventType.replace(/_/g, ' ')}`,
    message: input.message,
    dedupePrefix: `att_exc:${input.organizationId}:${input.userId}:${input.eventType}:${Math.floor(eventTime.getTime() / 1000)}:${crypto.randomBytes(3).toString('hex')}`,
  }).catch(() => undefined);
}

async function ensureActiveUserAndOrganization(
  organizationId: number,
  userId: number,
): Promise<void> {
  const [userRow] = await db
    .select({ id: users.id, accountStatus: users.accountStatus })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!userRow || userRow.accountStatus !== 'active') {
    throw new AuthorizationError(
      'Active user account is required to record attendance.',
    );
  }

  const [orgRow] = await db
    .select({ id: organizations.id, status: organizations.status })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);

  if (!orgRow || orgRow.status !== 'ACTIVE') {
    throw new AuthorizationError(
      'Organization must be ACTIVE to record attendance.',
    );
  }
}

async function validateGpsIntegrity(input: {
  organizationId: number;
  userId: number;
  actorRole: PlatformRole;
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  isMockLocation?: boolean;
  clientTimestamp?: string | null;
  consentGranted?: boolean;
  maxGpsAccuracyMeters: number;
  maxSpeedKmh: number;
  requireExplicitConsent: boolean;
  requireAccuracy: boolean;
  now: Date;
  sessionId?: number | null;
  requestId?: string;
}): Promise<{
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
}> {
  if (input.requireExplicitConsent && input.consentGranted !== true) {
    throw new ValidationError(
      'Location capture consent is required before accessing GPS for attendance.',
    );
  }

  const lat = Number(input.latitude);
  const lng = Number(input.longitude);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180 ||
    (lat === 0 && lng === 0)
  ) {
    const msg = 'Invalid or missing GPS coordinates received.';
    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: input.sessionId,
      eventType: 'GPS_COORDINATES_INVALID',
      operationalStatus: 'GPS_INACCURATE',
      message: msg,
      now: input.now,
    });
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.gps_validation_failed',
      result: 'denied',
      targetType: 'attendance_gps',
      details: { reason: msg },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw new ValidationError(msg);
  }

  const latitude = Number(lat.toFixed(6));
  const longitude = Number(lng.toFixed(6));

  let accuracyMeters: number | null = null;
  if (
    input.accuracyMeters !== null &&
    input.accuracyMeters !== undefined &&
    Number.isFinite(input.accuracyMeters)
  ) {
    accuracyMeters = Math.round(input.accuracyMeters);
  }

  if (
    input.requireAccuracy &&
    (accuracyMeters === null || accuracyMeters <= 0)
  ) {
    const msg =
      'GPS accuracy reading is missing or invalid. Enable high-accuracy location services and retry.';
    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: input.sessionId,
      eventType: 'GPS_ACCURACY_MISSING',
      operationalStatus: 'GPS_INACCURATE',
      message: msg,
      latitude,
      longitude,
      now: input.now,
    });
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.gps_validation_failed',
      result: 'denied',
      targetType: 'attendance_gps',
      details: { reason: msg },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw new ValidationError(msg);
  }

  if (
    accuracyMeters !== null &&
    (accuracyMeters < 0 || accuracyMeters > input.maxGpsAccuracyMeters)
  ) {
    const msg = `GPS accuracy (±${accuracyMeters}m) exceeds the maximum allowed threshold of ${input.maxGpsAccuracyMeters}m. Move to an open area for a clearer GPS signal and retry.`;
    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: input.sessionId,
      eventType: 'GPS_INACCURATE',
      operationalStatus: 'GPS_INACCURATE',
      message: msg,
      accuracyMeters,
      latitude,
      longitude,
      now: input.now,
    });
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.gps_validation_failed',
      result: 'denied',
      targetType: 'attendance_gps',
      details: {
        reason: msg,
        accuracyMeters,
        thresholdMeters: input.maxGpsAccuracyMeters,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw new ValidationError(msg);
  }

  if (input.isMockLocation === true) {
    const msg =
      'Suspicious mock-location indicator reported by the device. Attendance action blocked.';
    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: input.sessionId,
      eventType: 'MOCK_LOCATION_SUSPECTED',
      operationalStatus: 'ATTENDANCE_EXCEPTION',
      message: msg,
      accuracyMeters,
      latitude,
      longitude,
      now: input.now,
    });
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.gps_validation_failed',
      result: 'denied',
      targetType: 'attendance_gps',
      details: { reason: msg, isMockLocation: true },
      requestId: input.requestId,
    }).catch(() => undefined);
    throw new AuthorizationError(msg);
  }

  if (input.clientTimestamp) {
    const parsedTs = Date.parse(input.clientTimestamp);
    if (
      !Number.isFinite(parsedTs) ||
      Math.abs(input.now.getTime() - parsedTs) > MAX_GPS_TIMESTAMP_AGE_MS
    ) {
      const msg =
        'GPS reading timestamp is stale or invalid. Acquire a fresh live GPS reading and retry.';
      await recordExceptionEvent({
        organizationId: input.organizationId,
        userId: input.userId,
        sessionId: input.sessionId,
        eventType: 'STALE_GPS_TIMESTAMP',
        operationalStatus: 'ATTENDANCE_EXCEPTION',
        message: msg,
        accuracyMeters,
        latitude,
        longitude,
        now: input.now,
      });
      await recordOrganizationAuditEvent({
        organizationId: input.organizationId,
        actorUserId: input.userId,
        actorRole: input.actorRole,
        action: 'attendance.gps_validation_failed',
        result: 'denied',
        targetType: 'attendance_gps',
        details: { reason: msg },
        requestId: input.requestId,
      }).catch(() => undefined);
      throw new ValidationError(msg);
    }
  }

  // Impossible travel check against user's latest recorded GPS event
  const [previousCapture] = await db
    .select()
    .from(gpsCaptureLogs)
    .where(
      and(
        eq(gpsCaptureLogs.organizationId, input.organizationId),
        eq(gpsCaptureLogs.userId, input.userId),
      ),
    )
    .orderBy(desc(gpsCaptureLogs.capturedAt))
    .limit(1);

  if (previousCapture) {
    const prevLat = decryptNumericCoordinate(
      previousCapture.latitudeEncrypted,
      previousCapture.latitude,
    );
    const prevLng = decryptNumericCoordinate(
      previousCapture.longitudeEncrypted,
      previousCapture.longitude,
    );
    if (prevLat !== null && prevLng !== null) {
      const distMeters = haversineDistanceMeters(
        prevLat,
        prevLng,
        latitude,
        longitude,
      );
      const elapsedSeconds =
        (input.now.getTime() - previousCapture.capturedAt.getTime()) / 1000;
      if (elapsedSeconds >= 0 && distMeters >= 5000) {
        const effectiveHours = Math.max(elapsedSeconds, 1) / 3600;
        const speedKmh = distMeters / 1000 / effectiveHours;
        if (speedKmh > input.maxSpeedKmh) {
          const msg = `Impossible location shift detected (${Math.round(distMeters / 1000)} km in ${Math.max(1, Math.round(elapsedSeconds))}s; ~${Math.round(speedKmh)} km/h exceeds ${input.maxSpeedKmh} km/h limit).`;
          await recordExceptionEvent({
            organizationId: input.organizationId,
            userId: input.userId,
            sessionId: input.sessionId,
            eventType: 'IMPOSSIBLE_TRAVEL_DETECTED',
            operationalStatus: 'ATTENDANCE_EXCEPTION',
            message: msg,
            accuracyMeters,
            latitude,
            longitude,
            metadata: {
              distanceMeters: Math.round(distMeters),
              elapsedSeconds: Math.round(elapsedSeconds),
              speedKmh: Math.round(speedKmh),
            },
            now: input.now,
          });
          await recordOrganizationAuditEvent({
            organizationId: input.organizationId,
            actorUserId: input.userId,
            actorRole: input.actorRole,
            action: 'attendance.gps_validation_failed',
            result: 'denied',
            targetType: 'attendance_gps',
            details: {
              reason: msg,
              distanceMeters: Math.round(distMeters),
              speedKmh: Math.round(speedKmh),
            },
            requestId: input.requestId,
          }).catch(() => undefined);
          throw new AuthorizationError(msg);
        }
      }
    }
  }

  return { latitude, longitude, accuracyMeters };
}

function buildDailySummary(
  todaySessions: readonly (typeof attendanceSessions.$inferSelect)[],
  activeSession: typeof attendanceSessions.$inferSelect | null,
  now: Date,
  workDate: string,
  geofenceReady: boolean,
): AttendanceDailySummary {
  const completedSecondsToday = todaySessions
    .filter((s) => s.status === 'CLOCKED_OUT' || s.status === 'ADMIN_OVERRIDE')
    .reduce((sum, s) => sum + Math.max(0, s.workedSeconds), 0);

  let activeElapsedSeconds = 0;
  let canClockOutNow = false;
  let expectedClockOutAt: string | null = null;

  if (activeSession && activeSession.status === 'CLOCKED_IN') {
    const rawElapsed = Math.max(
      0,
      Math.floor((now.getTime() - activeSession.clockInAt.getTime()) / 1000),
    );
    const remainingCap = Math.max(
      0,
      Math.min(
        activeSession.targetShiftSeconds,
        DAILY_ATTENDANCE_LIMIT_SECONDS - completedSecondsToday,
      ),
    );
    activeElapsedSeconds = Math.min(rawElapsed, remainingCap);
    canClockOutNow = rawElapsed >= activeSession.targetShiftSeconds;
    const expected =
      activeSession.expectedClockOutAt ??
      new Date(
        activeSession.clockInAt.getTime() +
          activeSession.targetShiftSeconds * 1000,
      );
    expectedClockOutAt = expected.toISOString();
  }

  const totalWorkedSecondsToday = Math.min(
    DAILY_ATTENDANCE_LIMIT_SECONDS,
    completedSecondsToday + activeElapsedSeconds,
  );
  const remainingSecondsToday = Math.max(
    0,
    DAILY_ATTENDANCE_LIMIT_SECONDS - totalWorkedSecondsToday,
  );
  const eightHoursCompleted =
    activeSession && activeSession.status === 'CLOCKED_IN'
      ? canClockOutNow
      : totalWorkedSecondsToday >= DAILY_ATTENDANCE_LIMIT_SECONDS;

  let operationalStatus: AttendanceOperationalStatus = 'NOT_CLOCKED_IN';
  if (activeSession && activeSession.status === 'CLOCKED_IN') {
    operationalStatus = deriveSessionOperationalStatus(activeSession, now);
  } else if (
    todaySessions.some(
      (s) => s.overrideApplied || s.status === 'ADMIN_OVERRIDE',
    )
  ) {
    operationalStatus = 'ADMIN_OVERRIDE';
  } else if (todaySessions.some((s) => s.status === 'CLOCKED_OUT')) {
    operationalStatus = 'CLOCKED_OUT';
  } else if (!geofenceReady) {
    operationalStatus = 'LOCATION_RESTRICTED';
  }

  return {
    workDate,
    dailyLimitSeconds: DAILY_ATTENDANCE_LIMIT_SECONDS,
    completedSecondsToday,
    activeElapsedSeconds,
    totalWorkedSecondsToday,
    remainingSecondsToday,
    eightHoursCompleted,
    dailyLimitReached:
      totalWorkedSecondsToday >= DAILY_ATTENDANCE_LIMIT_SECONDS,
    canClockOutNow,
    operationalStatus,
    expectedClockOutAt,
    serverNowIso: now.toISOString(),
  };
}

function buildMonthlySummary(
  monthRows: readonly (typeof attendanceSessions.$inferSelect)[],
  now: Date,
  todayWorkDate: string,
): AttendanceMonthlySummary {
  const month = todayWorkDate.slice(0, 7);
  const distinctDays = new Set<string>();
  let completedEightHourSessions = 0;
  let totalWorkedSeconds = 0;
  let lateArrivalCount = 0;
  let missedOrIncompleteCount = 0;
  let overrideCount = 0;

  for (const row of monthRows) {
    distinctDays.add(row.workDate);
    const liveSeconds =
      row.status === 'CLOCKED_IN'
        ? Math.min(
            row.targetShiftSeconds,
            Math.max(
              0,
              Math.floor((now.getTime() - row.clockInAt.getTime()) / 1000),
            ),
          )
        : row.workedSeconds;
    totalWorkedSeconds += Math.max(0, liveSeconds);

    if (row.workedSeconds >= row.targetShiftSeconds && row.status === 'CLOCKED_OUT') {
      completedEightHourSessions += 1;
    }
    if (row.isLateArrival) {
      lateArrivalCount += 1;
    }
    if (row.overrideApplied || row.status === 'ADMIN_OVERRIDE') {
      overrideCount += 1;
    }
    if (
      (row.status === 'CLOCKED_IN' && row.workDate < todayWorkDate) ||
      (row.status === 'CLOCKED_OUT' &&
        row.workedSeconds < row.targetShiftSeconds &&
        !row.overrideApplied)
    ) {
      missedOrIncompleteCount += 1;
    }
  }

  return {
    month,
    totalDaysAttended: distinctDays.size,
    completedEightHourSessions,
    totalHoursWorked: Math.round((totalWorkedSeconds / 3600) * 100) / 100,
    totalWorkedSeconds,
    lateArrivalCount,
    missedOrIncompleteCount,
    overrideCount,
  };
}

export async function recordAttendanceClientGpsEvent(input: {
  organizationId: number;
  userId: number;
  actorRole: PlatformRole;
  eventType: 'GPS_PERMISSION_DENIED' | 'GPS_INACCURATE';
  message: string;
  accuracyMeters?: number | null;
  now?: Date;
  requestId?: string;
}): Promise<AttendanceExceptionRecord> {
  const now = input.now ?? new Date();
  const operationalStatus: AttendanceOperationalStatus =
    input.eventType === 'GPS_PERMISSION_DENIED'
      ? 'GPS_PERMISSION_DENIED'
      : 'GPS_INACCURATE';

  const resolvedUserGeo = await resolveAuthorizedLgaAndBoundaryForUser({
    organizationId: input.organizationId,
    userId: input.userId,
  });

  const [saved] = await db
    .insert(attendanceExceptions)
    .values({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: null,
      eventType: input.eventType,
      operationalStatus,
      lgaCode: resolvedUserGeo.assignment?.lgaCode ?? null,
      lgaName: resolvedUserGeo.assignment?.lgaName ?? null,
      message: input.message.trim(),
      accuracyMeters: input.accuracyMeters ?? null,
      createdAt: now,
    })
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'attendance.gps_validation_failed',
    result: 'denied',
    targetType: 'attendance_gps',
    targetId: String(saved.id),
    details: {
      eventType: input.eventType,
      operationalStatus,
      message: saved.message,
      accuracyMeters: saved.accuracyMeters,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  await notifyOrganizationAdminsEvent({
    organizationId: input.organizationId,
    category: 'attendance',
    referenceType: 'attendance_exception',
    referenceId: String(saved.id),
    targetView: 'attendance_gps',
    eventType: 'attendance.exception',
    title: `Attendance alert: ${input.eventType.replace(/_/g, ' ')}`,
    message: saved.message,
    dedupePrefix: `att_cli:${input.organizationId}:${input.userId}:${saved.id}`,
  }).catch(() => undefined);

  return mapExceptionRow(saved);
}

export async function captureIndependentGpsCoordinate(input: {
  organizationId: number;
  userId: number;
  actorRole: PlatformRole;
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  purpose?: string;
  consentGranted?: boolean;
  isMockLocation?: boolean;
  clientTimestamp?: string | null;
  now?: Date;
  requestId?: string;
}): Promise<{
  capture: GpsCaptureLogRecord;
  resolved: AttendanceGpsLocationResolved;
}> {
  const now = input.now ?? new Date();
  await ensureActiveUserAndOrganization(input.organizationId, input.userId);
  const policy = await getOrganizationAttendancePolicy(input.organizationId);

  const validated = await validateGpsIntegrity({
    organizationId: input.organizationId,
    userId: input.userId,
    actorRole: input.actorRole,
    latitude: input.latitude,
    longitude: input.longitude,
    accuracyMeters: input.accuracyMeters ?? null,
    isMockLocation: input.isMockLocation,
    clientTimestamp: input.clientTimestamp,
    consentGranted: input.consentGranted ?? true,
    maxGpsAccuracyMeters: policy.maxGpsAccuracyMeters,
    maxSpeedKmh: policy.maxSpeedKmh,
    requireExplicitConsent: policy.requireExplicitConsent,
    requireAccuracy: false,
    now,
    requestId: input.requestId,
  });

  const matchedBoundary = await findMatchingBoundaryForCoordinates(
    validated.latitude,
    validated.longitude,
  );
  const assignedInfo = await resolveAuthorizedLgaAndBoundaryForUser({
    organizationId: input.organizationId,
    userId: input.userId,
  });

  let verificationStatus: AttendanceGpsVerificationStatus = 'GEOFENCE_UNCONFIGURED';
  if (matchedBoundary && assignedInfo.assignment) {
    verificationStatus =
      matchedBoundary.lgaCode === assignedInfo.assignment.lgaCode
        ? 'VERIFIED_IN_LGA'
        : 'OUTSIDE_LGA_BLOCKED';
  } else if (!assignedInfo.geofenceReady) {
    verificationStatus = 'GEOFENCE_UNCONFIGURED';
  }

  const lgaName = matchedBoundary
    ? matchedBoundary.lgaName
    : 'Boundary Unconfigured';
  const stateName = matchedBoundary ? matchedBoundary.stateName : null;
  const resolved: AttendanceGpsLocationResolved = {
    latitude: validated.latitude,
    longitude: validated.longitude,
    accuracyMeters: validated.accuracyMeters,
    lgaCode: matchedBoundary?.lgaCode ?? null,
    lgaName,
    lgaNormalized: matchedBoundary
      ? matchedBoundary.lgaNormalized
      : 'boundary unconfigured',
    townName: null,
    stateName,
    countryCode: matchedBoundary ? 'NG' : null,
    displayAddress: matchedBoundary
      ? `${matchedBoundary.lgaName}, ${matchedBoundary.stateName} (Authoritative Polygon ${matchedBoundary.boundaryReference})`
      : `Unmapped LGA Boundary (${validated.latitude}, ${validated.longitude})`,
    boundingBox: matchedBoundary?.boundingBox ?? null,
    resolutionSource: matchedBoundary ? 'polygon_geofence' : 'unconfigured',
  };

  const [saved] = await db
    .insert(gpsCaptureLogs)
    .values({
      organizationId: input.organizationId,
      userId: input.userId,
      latitude: resolved.latitude,
      longitude: resolved.longitude,
      latitudeEncrypted: encryptSensitivePayload(String(resolved.latitude)),
      longitudeEncrypted: encryptSensitivePayload(String(resolved.longitude)),
      accuracyMeters: resolved.accuracyMeters,
      lgaCode: resolved.lgaCode,
      lgaName: resolved.lgaName,
      lgaNormalized: resolved.lgaNormalized,
      townName: resolved.townName,
      stateName: resolved.stateName,
      countryCode: resolved.countryCode,
      displayAddress: resolved.displayAddress,
      boundingBox: resolved.boundingBox ? [...resolved.boundingBox] : null,
      resolutionSource: resolved.resolutionSource,
      purpose: input.purpose?.trim() || 'gps_capture',
      verificationStatus,
      capturedAt: now,
    })
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'attendance.gps_captured',
    result: 'success',
    targetType: 'gps_capture_log',
    targetId: String(saved.id),
    details: {
      lgaCode: resolved.lgaCode,
      lgaName: resolved.lgaName,
      stateName: resolved.stateName,
      verificationStatus,
      resolutionSource: resolved.resolutionSource,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    capture: mapGpsCaptureRow(saved, true),
    resolved,
  };
}

export async function clockInAttendance(input: {
  organizationId: number;
  userId: number;
  actorRole: PlatformRole;
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  consentGranted?: boolean;
  isMockLocation?: boolean;
  clientTimestamp?: string | null;
  idempotencyKey?: string | null;
  now?: Date;
  requestId?: string;
}): Promise<{
  session: AttendanceSessionRecord;
  dailySummary: AttendanceDailySummary;
}> {
  const now = input.now ?? new Date();
  const workDate = formatWorkDate(now);
  const idempotencyKey = input.idempotencyKey?.trim() || null;

  await ensureActiveUserAndOrganization(input.organizationId, input.userId);

  if (idempotencyKey) {
    const [existingIdemp] = await db
      .select()
      .from(attendanceIdempotencyKeys)
      .where(
        and(
          eq(attendanceIdempotencyKeys.organizationId, input.organizationId),
          eq(attendanceIdempotencyKeys.userId, input.userId),
          eq(attendanceIdempotencyKeys.action, 'clock_in'),
          eq(attendanceIdempotencyKeys.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);

    if (existingIdemp?.responsePayload) {
      return existingIdemp.responsePayload as unknown as {
        session: AttendanceSessionRecord;
        dailySummary: AttendanceDailySummary;
      };
    }
  }

  const assignedGeo = await resolveAuthorizedLgaAndBoundaryForUser({
    organizationId: input.organizationId,
    userId: input.userId,
  });

  const validated = await validateGpsIntegrity({
    organizationId: input.organizationId,
    userId: input.userId,
    actorRole: input.actorRole,
    latitude: input.latitude,
    longitude: input.longitude,
    accuracyMeters: input.accuracyMeters ?? null,
    isMockLocation: input.isMockLocation,
    clientTimestamp: input.clientTimestamp,
    consentGranted: input.consentGranted ?? false,
    maxGpsAccuracyMeters: assignedGeo.policy.maxGpsAccuracyMeters,
    maxSpeedKmh: assignedGeo.policy.maxSpeedKmh,
    requireExplicitConsent: assignedGeo.policy.requireExplicitConsent,
    requireAccuracy: true,
    now,
    requestId: input.requestId,
  });

  if (
    !assignedGeo.geofenceReady ||
    !assignedGeo.boundary ||
    !assignedGeo.assignment
  ) {
    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      eventType: 'GEOFENCE_INCOMPLETE',
      operationalStatus: 'LOCATION_RESTRICTED',
      lgaCode: assignedGeo.assignment?.lgaCode ?? null,
      lgaName: assignedGeo.assignment?.lgaName ?? null,
      message: assignedGeo.geofenceStatusMessage,
      accuracyMeters: validated.accuracyMeters,
      latitude: validated.latitude,
      longitude: validated.longitude,
      now,
    });
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.gps_validation_failed',
      result: 'denied',
      targetType: 'attendance_geofence',
      details: {
        reason: assignedGeo.geofenceStatusMessage,
        lgaCode: assignedGeo.assignment?.lgaCode ?? null,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new ValidationError(assignedGeo.geofenceStatusMessage);
  }

  const assignedBoundary = assignedGeo.boundary;
  const geom: LgaBoundaryGeometry = {
    type:
      assignedBoundary.geometryType === 'MultiPolygon'
        ? 'MultiPolygon'
        : 'Polygon',
    coordinates: assignedBoundary.coordinatesJson,
  };

  const insideAssignedLga = isPointInLgaBoundaryGeometry(
    validated.latitude,
    validated.longitude,
    geom,
    assignedBoundary.boundingBox,
  );

  if (!insideAssignedLga) {
    const detected = await findMatchingBoundaryForCoordinates(
      validated.latitude,
      validated.longitude,
    );
    const detectedLabel = detected
      ? `${detected.lgaName}, ${detected.stateName}`
      : `coordinates (${validated.latitude}, ${validated.longitude})`;
    const msg = `Clock In rejected: your current GPS location (${detectedLabel}) is outside your authorized work LGA boundary (${assignedBoundary.lgaName}, ${assignedBoundary.stateName}).`;

    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      eventType: 'CLOCK_IN_OUTSIDE_LGA',
      operationalStatus: 'LOCATION_RESTRICTED',
      lgaCode: assignedBoundary.lgaCode,
      lgaName: assignedBoundary.lgaName,
      message: msg,
      accuracyMeters: validated.accuracyMeters,
      latitude: validated.latitude,
      longitude: validated.longitude,
      metadata: {
        assignedLgaCode: assignedBoundary.lgaCode,
        detectedLgaCode: detected?.lgaCode ?? null,
      },
      now,
    });

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.lga_mismatch',
      result: 'denied',
      targetType: 'attendance_session',
      details: {
        action: 'clock_in',
        assignedLgaCode: assignedBoundary.lgaCode,
        assignedLgaName: assignedBoundary.lgaName,
        detectedLgaCode: detected?.lgaCode ?? null,
        detectedLgaName: detected?.lgaName ?? null,
        reason: msg,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new AuthorizationError(msg);
  }

  // Compute late arrival against org expectedClockInTime (HH:mm UTC)
  let isLateArrival = false;
  let lateMinutes = 0;
  if (assignedGeo.policy.expectedClockInTime) {
    const [expHr, expMin] = assignedGeo.policy.expectedClockInTime
      .split(':')
      .map(Number);
    const actualMins = now.getUTCHours() * 60 + now.getUTCMinutes();
    const expectedTotalMins = expHr * 60 + expMin;
    if (actualMins > expectedTotalMins) {
      isLateArrival = true;
      lateMinutes = actualMins - expectedTotalMins;
    }
  }

  const txResult = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${input.organizationId}, ${input.userId})`,
    );

    if (idempotencyKey) {
      const [idempInTx] = await tx
        .select()
        .from(attendanceIdempotencyKeys)
        .where(
          and(
            eq(attendanceIdempotencyKeys.organizationId, input.organizationId),
            eq(attendanceIdempotencyKeys.userId, input.userId),
            eq(attendanceIdempotencyKeys.action, 'clock_in'),
            eq(attendanceIdempotencyKeys.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);

      if (idempInTx?.responsePayload) {
        return {
          cached: idempInTx.responsePayload as unknown as {
            session: AttendanceSessionRecord;
            dailySummary: AttendanceDailySummary;
          },
          created: null,
        };
      }
    }

    const [existingActive] = await tx
      .select()
      .from(attendanceSessions)
      .where(
        and(
          eq(attendanceSessions.organizationId, input.organizationId),
          eq(attendanceSessions.userId, input.userId),
          eq(attendanceSessions.status, 'CLOCKED_IN'),
        ),
      )
      .orderBy(desc(attendanceSessions.clockInAt))
      .limit(1);

    if (existingActive) {
      throw new ConflictError(
        `Duplicate active session prevented: you are already clocked in (${existingActive.clockInLga}) under reference ${existingActive.attendanceRef ?? existingActive.id}. Clock out in ${existingActive.clockInLga} before starting another shift.`,
      );
    }

    const todayRows = await tx
      .select()
      .from(attendanceSessions)
      .where(
        and(
          eq(attendanceSessions.organizationId, input.organizationId),
          eq(attendanceSessions.userId, input.userId),
          eq(attendanceSessions.workDate, workDate),
        ),
      );

    const completedToday = todayRows
      .filter((r) => r.status === 'CLOCKED_OUT' || r.status === 'ADMIN_OVERRIDE')
      .reduce((sum, r) => sum + Math.max(0, r.workedSeconds), 0);

    const remainingAllowance = Math.max(
      0,
      DAILY_ATTENDANCE_LIMIT_SECONDS - completedToday,
    );
    if (remainingAllowance <= 0) {
      throw new ValidationError(
        'You have already completed the 8 hours per day attendance requirement for today.',
      );
    }

    const attendanceRef = generateAttendanceRef(now);
    const expectedClockOutAt = new Date(
      now.getTime() + remainingAllowance * 1000,
    );
    const displayAddress = `${assignedBoundary.lgaName}, ${assignedBoundary.stateName} (Verified LGA Polygon ${assignedBoundary.boundaryReference})`;

    const [created] = await tx
      .insert(attendanceSessions)
      .values({
        attendanceRef,
        organizationId: input.organizationId,
        userId: input.userId,
        workDate,
        status: 'CLOCKED_IN',
        clockInAt: now,
        expectedClockOutAt,
        targetShiftSeconds: remainingAllowance,
        workedSeconds: 0,
        clockInLatitude: validated.latitude,
        clockInLongitude: validated.longitude,
        clockInLatitudeEncrypted: encryptSensitivePayload(
          String(validated.latitude),
        ),
        clockInLongitudeEncrypted: encryptSensitivePayload(
          String(validated.longitude),
        ),
        clockInAccuracyMeters: validated.accuracyMeters,
        clockInGpsStatus: 'VERIFIED_IN_LGA',
        clockInLgaCode: assignedBoundary.lgaCode,
        clockInLga: assignedBoundary.lgaName,
        clockInLgaNormalized: assignedBoundary.lgaNormalized,
        clockInTown: null,
        clockInState: assignedBoundary.stateName,
        clockInCountryCode: 'NG',
        clockInDisplayAddress: displayAddress,
        clockInBoundingBox: [...assignedBoundary.boundingBox],
        clockInBoundaryRef: assignedBoundary.boundaryReference,
        clockInResolutionSource: 'polygon_geofence',
        clockOutGpsStatus: 'PENDING',
        isLateArrival,
        lateMinutes,
        consentGranted: true,
        consentTimestamp: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(gpsCaptureLogs).values({
      organizationId: input.organizationId,
      userId: input.userId,
      latitude: validated.latitude,
      longitude: validated.longitude,
      latitudeEncrypted: encryptSensitivePayload(String(validated.latitude)),
      longitudeEncrypted: encryptSensitivePayload(String(validated.longitude)),
      accuracyMeters: validated.accuracyMeters,
      lgaCode: assignedBoundary.lgaCode,
      lgaName: assignedBoundary.lgaName,
      lgaNormalized: assignedBoundary.lgaNormalized,
      townName: null,
      stateName: assignedBoundary.stateName,
      countryCode: 'NG',
      displayAddress,
      boundingBox: [...assignedBoundary.boundingBox],
      resolutionSource: 'polygon_geofence',
      purpose: 'attendance_clock_in',
      verificationStatus: 'VERIFIED_IN_LGA',
      capturedAt: now,
    });

    const summary = buildDailySummary(
      [...todayRows, created],
      created,
      now,
      workDate,
      true,
    );
    const mapped = mapAttendanceRow(created, now, true);
    const responsePayload = {
      session: mapped,
      dailySummary: summary,
    };

    if (idempotencyKey) {
      await tx.insert(attendanceIdempotencyKeys).values({
        organizationId: input.organizationId,
        userId: input.userId,
        action: 'clock_in',
        idempotencyKey,
        sessionId: created.id,
        responsePayload: responsePayload as unknown as Record<string, unknown>,
        createdAt: now,
      });
    }

    return {
      cached: null,
      created: {
        row: created,
        responsePayload,
      },
    };
  });

  if (txResult.cached) {
    return txResult.cached;
  }

  const createdRow = txResult.created!.row;

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'attendance.clock_in',
    result: 'success',
    targetType: 'attendance_session',
    targetId: String(createdRow.id),
    details: {
      attendanceRef: createdRow.attendanceRef,
      workDate,
      clockInLgaCode: createdRow.clockInLgaCode,
      clockInLga: createdRow.clockInLga,
      clockInState: createdRow.clockInState,
      boundaryReference: createdRow.clockInBoundaryRef,
      accuracyMeters: createdRow.clockInAccuracyMeters,
      isLateArrival,
      lateMinutes,
      targetShiftSeconds: createdRow.targetShiftSeconds,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return txResult.created!.responsePayload;
}

export async function clockOutAttendance(input: {
  organizationId: number;
  userId: number;
  actorRole: PlatformRole;
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  consentGranted?: boolean;
  isMockLocation?: boolean;
  clientTimestamp?: string | null;
  idempotencyKey?: string | null;
  now?: Date;
  requestId?: string;
}): Promise<{
  session: AttendanceSessionRecord;
  dailySummary: AttendanceDailySummary;
}> {
  const now = input.now ?? new Date();
  const idempotencyKey = input.idempotencyKey?.trim() || null;

  await ensureActiveUserAndOrganization(input.organizationId, input.userId);

  if (idempotencyKey) {
    const [existingIdemp] = await db
      .select()
      .from(attendanceIdempotencyKeys)
      .where(
        and(
          eq(attendanceIdempotencyKeys.organizationId, input.organizationId),
          eq(attendanceIdempotencyKeys.userId, input.userId),
          eq(attendanceIdempotencyKeys.action, 'clock_out'),
          eq(attendanceIdempotencyKeys.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);

    if (existingIdemp?.responsePayload) {
      return existingIdemp.responsePayload as unknown as {
        session: AttendanceSessionRecord;
        dailySummary: AttendanceDailySummary;
      };
    }
  }

  const policy = await getOrganizationAttendancePolicy(input.organizationId);

  const [active] = await db
    .select()
    .from(attendanceSessions)
    .where(
      and(
        eq(attendanceSessions.organizationId, input.organizationId),
        eq(attendanceSessions.userId, input.userId),
        eq(attendanceSessions.status, 'CLOCKED_IN'),
      ),
    )
    .orderBy(desc(attendanceSessions.clockInAt))
    .limit(1);

  if (!active) {
    throw new ValidationError(
      'No active Clock-In session found. Clock in first before clocking out.',
    );
  }

  const validated = await validateGpsIntegrity({
    organizationId: input.organizationId,
    userId: input.userId,
    actorRole: input.actorRole,
    latitude: input.latitude,
    longitude: input.longitude,
    accuracyMeters: input.accuracyMeters ?? null,
    isMockLocation: input.isMockLocation,
    clientTimestamp: input.clientTimestamp,
    consentGranted: input.consentGranted ?? false,
    maxGpsAccuracyMeters: policy.maxGpsAccuracyMeters,
    maxSpeedKmh: policy.maxSpeedKmh,
    requireExplicitConsent: policy.requireExplicitConsent,
    requireAccuracy: true,
    now,
    sessionId: active.id,
    requestId: input.requestId,
  });

  // Same-LGA Rule: Must validate against the exact Clock-In LGA boundary polygon stored server-side
  const clockInLgaCode = active.clockInLgaCode;
  const clockInBoundary = clockInLgaCode
    ? await getBoundaryByLgaCode(clockInLgaCode)
    : null;

  if (!clockInBoundary) {
    const msg = `Geofencing configuration is incomplete: authoritative polygon boundary for Clock-In LGA (${active.clockInLga}) is unavailable.`;
    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: active.id,
      eventType: 'GEOFENCE_INCOMPLETE',
      operationalStatus: 'LOCATION_RESTRICTED',
      lgaCode: clockInLgaCode,
      lgaName: active.clockInLga,
      message: msg,
      accuracyMeters: validated.accuracyMeters,
      latitude: validated.latitude,
      longitude: validated.longitude,
      now,
    });
    throw new ValidationError(msg);
  }

  const clockInGeom: LgaBoundaryGeometry = {
    type:
      clockInBoundary.geometryType === 'MultiPolygon'
        ? 'MultiPolygon'
        : 'Polygon',
    coordinates: clockInBoundary.coordinatesJson,
  };

  const insideClockInLga = isPointInLgaBoundaryGeometry(
    validated.latitude,
    validated.longitude,
    clockInGeom,
    clockInBoundary.boundingBox,
  );

  if (!insideClockInLga) {
    const detected = await findMatchingBoundaryForCoordinates(
      validated.latitude,
      validated.longitude,
    );
    const detectedName = detected
      ? `${detected.lgaName}, ${detected.stateName}`
      : `outside ${clockInBoundary.lgaName} (${validated.latitude}, ${validated.longitude})`;
    const blockedReason = `Clock Out is only permitted inside your assigned Clock-In LGA (${clockInBoundary.lgaName}, ${clockInBoundary.stateName}). Your current location (${detectedName}) is outside that LGA boundary.`;

    await db
      .update(attendanceSessions)
      .set({
        lastBlockedClockOutAt: now,
        lastBlockedClockOutLga: detected?.lgaName ?? 'Outside LGA',
        lastBlockedClockOutReason: blockedReason,
        updatedAt: now,
      })
      .where(eq(attendanceSessions.id, active.id));

    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: active.id,
      eventType: 'CLOCK_OUT_OUTSIDE_LGA',
      operationalStatus: 'LOCATION_RESTRICTED',
      lgaCode: clockInBoundary.lgaCode,
      lgaName: clockInBoundary.lgaName,
      message: blockedReason,
      accuracyMeters: validated.accuracyMeters,
      latitude: validated.latitude,
      longitude: validated.longitude,
      metadata: {
        clockInLgaCode: clockInBoundary.lgaCode,
        detectedLgaCode: detected?.lgaCode ?? null,
      },
      now,
    });

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.clock_out_blocked',
      result: 'denied',
      targetType: 'attendance_session',
      targetId: String(active.id),
      details: {
        reason: blockedReason,
        clockInLgaCode: clockInBoundary.lgaCode,
        detectedLgaCode: detected?.lgaCode ?? null,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.lga_mismatch',
      result: 'denied',
      targetType: 'attendance_session',
      targetId: String(active.id),
      details: {
        action: 'clock_out',
        clockInLga: clockInBoundary.lgaName,
        detectedLga: detected?.lgaName ?? null,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new AuthorizationError(blockedReason);
  }

  // Server-side 8-hour enforcement
  const elapsedSeconds = Math.max(
    0,
    Math.floor((now.getTime() - active.clockInAt.getTime()) / 1000),
  );
  if (elapsedSeconds < active.targetShiftSeconds) {
    const remainingSeconds = active.targetShiftSeconds - elapsedSeconds;
    const blockedReason = `Clock Out is unavailable until the 8-hour working duration is completed. Remaining time: ${formatHmsDuration(remainingSeconds)}.`;

    await recordExceptionEvent({
      organizationId: input.organizationId,
      userId: input.userId,
      sessionId: active.id,
      eventType: 'EARLY_CLOCK_OUT_BLOCKED',
      operationalStatus: 'WORKING',
      lgaCode: clockInBoundary.lgaCode,
      lgaName: clockInBoundary.lgaName,
      message: blockedReason,
      accuracyMeters: validated.accuracyMeters,
      latitude: validated.latitude,
      longitude: validated.longitude,
      metadata: {
        elapsedSeconds,
        requiredSeconds: active.targetShiftSeconds,
        remainingSeconds,
      },
      now,
    });

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'attendance.clock_out_blocked',
      result: 'denied',
      targetType: 'attendance_session',
      targetId: String(active.id),
      details: {
        reason: blockedReason,
        elapsedSeconds,
        remainingSeconds,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

    throw new AuthorizationError(blockedReason);
  }

  const txResult = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${input.organizationId}, ${input.userId})`,
    );

    if (idempotencyKey) {
      const [idempInTx] = await tx
        .select()
        .from(attendanceIdempotencyKeys)
        .where(
          and(
            eq(attendanceIdempotencyKeys.organizationId, input.organizationId),
            eq(attendanceIdempotencyKeys.userId, input.userId),
            eq(attendanceIdempotencyKeys.action, 'clock_out'),
            eq(attendanceIdempotencyKeys.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);

      if (idempInTx?.responsePayload) {
        return {
          cached: idempInTx.responsePayload as unknown as {
            session: AttendanceSessionRecord;
            dailySummary: AttendanceDailySummary;
          },
          updated: null,
        };
      }
    }

    const [freshActive] = await tx
      .select()
      .from(attendanceSessions)
      .where(
        and(
          eq(attendanceSessions.id, active.id),
          eq(attendanceSessions.status, 'CLOCKED_IN'),
        ),
      )
      .limit(1);

    if (!freshActive) {
      throw new ConflictError('This attendance session has already been closed.');
    }

    const recordedSeconds = Math.min(
      freshActive.targetShiftSeconds,
      elapsedSeconds,
    );
    const displayAddress = `${clockInBoundary.lgaName}, ${clockInBoundary.stateName} (Verified LGA Polygon ${clockInBoundary.boundaryReference})`;

    const [updated] = await tx
      .update(attendanceSessions)
      .set({
        status: 'CLOCKED_OUT',
        clockOutAt: now,
        workedSeconds: recordedSeconds,
        clockOutLatitude: validated.latitude,
        clockOutLongitude: validated.longitude,
        clockOutLatitudeEncrypted: encryptSensitivePayload(
          String(validated.latitude),
        ),
        clockOutLongitudeEncrypted: encryptSensitivePayload(
          String(validated.longitude),
        ),
        clockOutAccuracyMeters: validated.accuracyMeters,
        clockOutGpsStatus: 'VERIFIED_IN_LGA',
        clockOutLgaCode: clockInBoundary.lgaCode,
        clockOutLga: clockInBoundary.lgaName,
        clockOutLgaNormalized: clockInBoundary.lgaNormalized,
        clockOutTown: null,
        clockOutState: clockInBoundary.stateName,
        clockOutDisplayAddress: displayAddress,
        clockOutBoundaryRef: clockInBoundary.boundaryReference,
        updatedAt: now,
      })
      .where(eq(attendanceSessions.id, freshActive.id))
      .returning();

    await tx.insert(gpsCaptureLogs).values({
      organizationId: input.organizationId,
      userId: input.userId,
      latitude: validated.latitude,
      longitude: validated.longitude,
      latitudeEncrypted: encryptSensitivePayload(String(validated.latitude)),
      longitudeEncrypted: encryptSensitivePayload(String(validated.longitude)),
      accuracyMeters: validated.accuracyMeters,
      lgaCode: clockInBoundary.lgaCode,
      lgaName: clockInBoundary.lgaName,
      lgaNormalized: clockInBoundary.lgaNormalized,
      townName: null,
      stateName: clockInBoundary.stateName,
      countryCode: 'NG',
      displayAddress,
      boundingBox: [...clockInBoundary.boundingBox],
      resolutionSource: 'polygon_geofence',
      purpose: 'attendance_clock_out',
      verificationStatus: 'VERIFIED_IN_LGA',
      capturedAt: now,
    });

    const todayRows = await tx
      .select()
      .from(attendanceSessions)
      .where(
        and(
          eq(attendanceSessions.organizationId, input.organizationId),
          eq(attendanceSessions.userId, input.userId),
          eq(attendanceSessions.workDate, freshActive.workDate),
        ),
      );

    const summary = buildDailySummary(
      todayRows,
      null,
      now,
      freshActive.workDate,
      true,
    );
    const responsePayload = {
      session: mapAttendanceRow(updated, now, true),
      dailySummary: summary,
    };

    if (idempotencyKey) {
      await tx.insert(attendanceIdempotencyKeys).values({
        organizationId: input.organizationId,
        userId: input.userId,
        action: 'clock_out',
        idempotencyKey,
        sessionId: updated.id,
        responsePayload: responsePayload as unknown as Record<string, unknown>,
        createdAt: now,
      });
    }

    return {
      cached: null,
      updated: {
        row: updated,
        responsePayload,
      },
    };
  });

  if (txResult.cached) {
    return txResult.cached;
  }

  const updatedRow = txResult.updated!.row;

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'attendance.clock_out',
    result: 'success',
    targetType: 'attendance_session',
    targetId: String(updatedRow.id),
    details: {
      attendanceRef: updatedRow.attendanceRef,
      clockInLga: updatedRow.clockInLga,
      clockOutLga: updatedRow.clockOutLga,
      workedSeconds: updatedRow.workedSeconds,
      boundaryReference: updatedRow.clockOutBoundaryRef,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return txResult.updated!.responsePayload;
}

export async function overrideAttendanceSession(input: {
  organizationId: number;
  sessionId: number;
  reason: string;
  actorUserId: number;
  actorRole: PlatformRole;
  now?: Date;
  requestId?: string;
}): Promise<AttendanceSessionRecord> {
  if (input.actorRole !== 'super_admin' && input.actorRole !== 'org_admin') {
    throw new AuthorizationError(
      'Administrator permissions are required to apply an attendance override.',
    );
  }

  const reason = input.reason.trim();
  if (reason.length < 8) {
    throw new ValidationError(
      'An explicit reason of at least 8 characters is required for an administrator attendance override.',
    );
  }

  const now = input.now ?? new Date();
  const [session] = await db
    .select()
    .from(attendanceSessions)
    .where(
      and(
        eq(attendanceSessions.id, input.sessionId),
        eq(attendanceSessions.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!session) {
    throw new NotFoundError(
      'Attendance session was not found in this organization.',
    );
  }

  if (session.status !== 'CLOCKED_IN') {
    throw new ValidationError(
      'Administrator override can only close an active CLOCKED_IN attendance session.',
    );
  }

  const actualElapsed = Math.min(
    session.targetShiftSeconds,
    Math.max(0, Math.floor((now.getTime() - session.clockInAt.getTime()) / 1000)),
  );

  // Preserve original clockInAt and coordinates immutably while recording override metadata
  const [updated] = await db
    .update(attendanceSessions)
    .set({
      status: 'ADMIN_OVERRIDE',
      clockOutAt: now,
      workedSeconds: actualElapsed,
      clockOutGpsStatus: 'ADMIN_OVERRIDE',
      overrideApplied: true,
      overrideReason: reason,
      overrideByUserId: input.actorUserId,
      overrideAt: now,
      updatedAt: now,
    })
    .where(eq(attendanceSessions.id, session.id))
    .returning();

  await recordExceptionEvent({
    organizationId: input.organizationId,
    userId: session.userId,
    sessionId: session.id,
    eventType: 'ADMIN_OVERRIDE_APPLIED',
    operationalStatus: 'ADMIN_OVERRIDE',
    lgaCode: session.clockInLgaCode,
    lgaName: session.clockInLga,
    message: `Administrator override applied by user #${input.actorUserId}: ${reason}`,
    metadata: {
      overrideByUserId: input.actorUserId,
      workedSeconds: actualElapsed,
    },
    now,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'attendance.admin_override',
    result: 'success',
    targetType: 'attendance_session',
    targetId: String(updated.id),
    details: {
      attendanceRef: updated.attendanceRef,
      targetUserId: updated.userId,
      reason,
      preservedClockInAt: updated.clockInAt.toISOString(),
      overrideClockOutAt: now.toISOString(),
      workedSeconds: actualElapsed,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'attendance.record_modified',
    result: 'success',
    targetType: 'attendance_session',
    targetId: String(updated.id),
    details: {
      modificationType: 'ADMIN_OVERRIDE',
      reason,
      immutableClockInPreserved: true,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const [targetUser] = await db
    .select({
      email: users.email,
      displayName: users.displayName,
      assignedUid: users.assignedUid,
    })
    .from(users)
    .where(eq(users.id, updated.userId))
    .limit(1);

  return mapAttendanceRow(updated, now, true, {
    email: targetUser?.email ?? null,
    displayName: targetUser?.displayName ?? null,
    assignedUid: targetUser?.assignedUid ?? null,
  });
}

export async function queryAttendanceHistory(input: {
  organizationId: number;
  requesterUserId: number;
  requesterEffectiveRole: PlatformRole;
  fromDate?: string;
  toDate?: string;
  filterOrganizationId?: number;
  filterUserId?: number;
  lgaCode?: string;
  status?: string;
  page?: number;
  limit?: number;
  now?: Date;
}): Promise<{
  items: AttendanceSessionRecord[];
  total: number;
  page: number;
  limit: number;
}> {
  const now = input.now ?? new Date();
  const page = Math.max(1, input.page ?? 1);
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  const offset = (page - 1) * limit;

  const isSuperAdmin = input.requesterEffectiveRole === 'super_admin';
  const isOrgAdmin = input.requesterEffectiveRole === 'org_admin';
  const isAdmin = isSuperAdmin || isOrgAdmin;

  const targetOrgId =
    isSuperAdmin && input.filterOrganizationId
      ? input.filterOrganizationId
      : input.organizationId;

  const conditions = [eq(attendanceSessions.organizationId, targetOrgId)];
  if (!isAdmin) {
    conditions.push(eq(attendanceSessions.userId, input.requesterUserId));
  } else if (input.filterUserId) {
    conditions.push(eq(attendanceSessions.userId, input.filterUserId));
  }

  if (input.fromDate) {
    conditions.push(gte(attendanceSessions.workDate, input.fromDate));
  }
  if (input.toDate) {
    conditions.push(lte(attendanceSessions.workDate, input.toDate));
  }
  if (input.lgaCode) {
    const found = findNigeriaLgaByCode(input.lgaCode);
    if (found) {
      conditions.push(eq(attendanceSessions.clockInLgaCode, found.lgaCode));
    } else {
      conditions.push(
        eq(
          attendanceSessions.clockInLgaNormalized,
          normalizeLgaName(input.lgaCode),
        ),
      );
    }
  }
  if (input.status) {
    if (
      input.status === 'CLOCKED_IN' ||
      input.status === 'CLOCKED_OUT' ||
      input.status === 'ADMIN_OVERRIDE'
    ) {
      conditions.push(eq(attendanceSessions.status, input.status));
    }
  }

  const allMatching = await db
    .select({
      session: attendanceSessions,
      userEmail: users.email,
      userDisplayName: users.displayName,
      userAssignedUid: users.assignedUid,
      orgName: organizations.name,
    })
    .from(attendanceSessions)
    .innerJoin(users, eq(attendanceSessions.userId, users.id))
    .innerJoin(
      organizations,
      eq(attendanceSessions.organizationId, organizations.id),
    )
    .where(and(...conditions))
    .orderBy(desc(attendanceSessions.clockInAt));

  let filtered = allMatching;
  if (
    input.status &&
    input.status !== 'CLOCKED_IN' &&
    input.status !== 'CLOCKED_OUT' &&
    input.status !== 'ADMIN_OVERRIDE'
  ) {
    filtered = allMatching.filter(
      (r) => deriveSessionOperationalStatus(r.session, now) === input.status,
    );
  }

  const total = filtered.length;
  const pageSlice = filtered.slice(offset, offset + limit);

  const items = pageSlice.map((r) =>
    mapAttendanceRow(
      r.session,
      now,
      isAdmin || r.session.userId === input.requesterUserId,
      {
        email: r.userEmail,
        displayName: r.userDisplayName,
        assignedUid: r.userAssignedUid,
        organizationName: r.orgName,
      },
    ),
  );

  return {
    items,
    total,
    page,
    limit,
  };
}

export async function getAttendanceGpsOverview(input: {
  organizationId: number;
  userId: number;
  requesterEffectiveRole: PlatformRole;
  now?: Date;
}): Promise<AttendanceGpsOverviewResponse> {
  const now = input.now ?? new Date();
  const workDate = formatWorkDate(now);
  const currentMonthPrefix = `${workDate.slice(0, 7)}-`;

  const resolvedUserGeo = await resolveAuthorizedLgaAndBoundaryForUser({
    organizationId: input.organizationId,
    userId: input.userId,
  });

  const myRows = await db
    .select({
      session: attendanceSessions,
      userEmail: users.email,
      userDisplayName: users.displayName,
      userAssignedUid: users.assignedUid,
      orgName: organizations.name,
    })
    .from(attendanceSessions)
    .innerJoin(users, eq(attendanceSessions.userId, users.id))
    .innerJoin(
      organizations,
      eq(attendanceSessions.organizationId, organizations.id),
    )
    .where(
      and(
        eq(attendanceSessions.organizationId, input.organizationId),
        eq(attendanceSessions.userId, input.userId),
      ),
    )
    .orderBy(desc(attendanceSessions.clockInAt))
    .limit(100);

  const activeRow =
    myRows.find((r) => r.session.status === 'CLOCKED_IN') ?? null;

  const todaySessionRows = myRows
    .map((r) => r.session)
    .filter((s) => s.workDate === workDate);

  const monthSessionRows = myRows
    .map((r) => r.session)
    .filter((s) => s.workDate.startsWith(currentMonthPrefix));

  const dailySummary = buildDailySummary(
    todaySessionRows,
    activeRow?.session ?? null,
    now,
    workDate,
    resolvedUserGeo.geofenceReady,
  );
  const monthlySummary = buildMonthlySummary(monthSessionRows, now, workDate);

  const captureRows = await db
    .select({
      capture: gpsCaptureLogs,
      userEmail: users.email,
      userDisplayName: users.displayName,
      userAssignedUid: users.assignedUid,
    })
    .from(gpsCaptureLogs)
    .innerJoin(users, eq(gpsCaptureLogs.userId, users.id))
    .where(
      and(
        eq(gpsCaptureLogs.organizationId, input.organizationId),
        eq(gpsCaptureLogs.userId, input.userId),
      ),
    )
    .orderBy(desc(gpsCaptureLogs.capturedAt))
    .limit(30);

  const myExceptionRows = await db
    .select({
      ex: attendanceExceptions,
      userEmail: users.email,
      userDisplayName: users.displayName,
    })
    .from(attendanceExceptions)
    .innerJoin(users, eq(attendanceExceptions.userId, users.id))
    .where(
      and(
        eq(attendanceExceptions.organizationId, input.organizationId),
        eq(attendanceExceptions.userId, input.userId),
      ),
    )
    .orderBy(desc(attendanceExceptions.createdAt))
    .limit(30);

  const isOrgAdmin = input.requesterEffectiveRole === 'org_admin';
  const isSuperAdmin = input.requesterEffectiveRole === 'super_admin';
  const isAdmin = isOrgAdmin || isSuperAdmin;

  let organizationDashboard: OrgAttendanceDashboardMetrics | null = null;
  let organizationSessions: AttendanceSessionRecord[] = [];
  let organizationAssignments: Awaited<
    ReturnType<typeof listOrganizationLgaAssignments>
  > = [];
  let organizationExceptions: AttendanceExceptionRecord[] = [];

  if (isAdmin) {
    const orgRows = await db
      .select({
        session: attendanceSessions,
        userEmail: users.email,
        userDisplayName: users.displayName,
        userAssignedUid: users.assignedUid,
        orgName: organizations.name,
      })
      .from(attendanceSessions)
      .innerJoin(users, eq(attendanceSessions.userId, users.id))
      .innerJoin(
        organizations,
        eq(attendanceSessions.organizationId, organizations.id),
      )
      .where(eq(attendanceSessions.organizationId, input.organizationId))
      .orderBy(desc(attendanceSessions.clockInAt))
      .limit(200);

    organizationSessions = orgRows.map((r) =>
      mapAttendanceRow(r.session, now, true, {
        email: r.userEmail,
        displayName: r.userDisplayName,
        assignedUid: r.userAssignedUid,
        organizationName: r.orgName,
      }),
    );

    const orgExRows = await db
      .select({
        ex: attendanceExceptions,
        userEmail: users.email,
        userDisplayName: users.displayName,
      })
      .from(attendanceExceptions)
      .innerJoin(users, eq(attendanceExceptions.userId, users.id))
      .where(eq(attendanceExceptions.organizationId, input.organizationId))
      .orderBy(desc(attendanceExceptions.createdAt))
      .limit(100);

    organizationExceptions = orgExRows.map((r) =>
      mapExceptionRow(r.ex, {
        email: r.userEmail,
        displayName: r.userDisplayName,
      }),
    );

    organizationAssignments = await listOrganizationLgaAssignments(
      input.organizationId,
    );

    const orgMembers = await db
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          eq(organizationMemberships.status, 'active'),
        ),
      );

    const totalEmployees = orgMembers.length;
    const todayOrgSessions = orgRows
      .map((r) => r.session)
      .filter((s) => s.workDate === workDate);
    const presentTodayUsers = new Set(todayOrgSessions.map((s) => s.userId));
    const currentlyWorkingUsers = new Set(
      orgRows
        .map((r) => r.session)
        .filter((s) => s.status === 'CLOCKED_IN')
        .map((s) => s.userId),
    );
    const completedEightHourSessions = orgRows
      .map((r) => r.session)
      .filter(
        (s) => s.status === 'CLOCKED_OUT' && s.workedSeconds >= s.targetShiftSeconds,
      ).length;
    const lateArrivals = orgRows
      .map((r) => r.session)
      .filter((s) => s.isLateArrival).length;
    const missingClockOuts = orgRows
      .map((r) => r.session)
      .filter((s) => s.status === 'CLOCKED_IN' && s.workDate < workDate).length;

    const lgaMap = new Map<
      string,
      {
        lgaCode: string | null;
        lgaName: string;
        stateName: string | null;
        totalSessions: number;
        activeSessions: number;
      }
    >();
    for (const r of orgRows) {
      const s = r.session;
      const key = s.clockInLgaCode ?? s.clockInLgaNormalized;
      const existing = lgaMap.get(key) ?? {
        lgaCode: s.clockInLgaCode ?? null,
        lgaName: s.clockInLga,
        stateName: s.clockInState ?? null,
        totalSessions: 0,
        activeSessions: 0,
      };
      existing.totalSessions += 1;
      if (s.status === 'CLOCKED_IN') {
        existing.activeSessions += 1;
      }
      lgaMap.set(key, existing);
    }

    const trendMap = new Map<
      string,
      { date: string; clockIns: number; completedEightHours: number; exceptions: number }
    >();
    for (const r of orgRows) {
      const d = r.session.workDate;
      const cur = trendMap.get(d) ?? {
        date: d,
        clockIns: 0,
        completedEightHours: 0,
        exceptions: 0,
      };
      cur.clockIns += 1;
      if (
        r.session.status === 'CLOCKED_OUT' &&
        r.session.workedSeconds >= r.session.targetShiftSeconds
      ) {
        cur.completedEightHours += 1;
      }
      trendMap.set(d, cur);
    }
    for (const ex of orgExRows) {
      const d = formatWorkDate(ex.ex.createdAt);
      const cur = trendMap.get(d) ?? {
        date: d,
        clockIns: 0,
        completedEightHours: 0,
        exceptions: 0,
      };
      cur.exceptions += 1;
      trendMap.set(d, cur);
    }

    organizationDashboard = {
      totalEmployees,
      presentToday: presentTodayUsers.size,
      notYetClockedIn: Math.max(0, totalEmployees - presentTodayUsers.size),
      currentlyWorking: currentlyWorkingUsers.size,
      completedEightHourSessions,
      attendanceExceptions: orgExRows.length,
      lateArrivals,
      missingClockOuts,
      attendanceByLga: Array.from(lgaMap.values()).sort(
        (a, b) => b.totalSessions - a.totalSessions,
      ),
      dailyTrends: Array.from(trendMap.values())
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 14),
    };
  }

  let superAdminDashboard: SuperAdminAttendanceMetrics | null = null;
  if (isSuperAdmin) {
    const allSessions = await db
      .select({
        session: attendanceSessions,
        orgName: organizations.name,
        orgCode: organizations.code,
      })
      .from(attendanceSessions)
      .innerJoin(
        organizations,
        eq(attendanceSessions.organizationId, organizations.id),
      );

    const allExceptionsCountRows = await db
      .select({ id: attendanceExceptions.id })
      .from(attendanceExceptions);

    const activeBoundaries = await db
      .select({ id: lgaBoundaries.id })
      .from(lgaBoundaries)
      .where(eq(lgaBoundaries.status, 'ACTIVE'));

    const orgSet = new Set<number>();
    const orgAgg = new Map<
      number,
      {
        organizationId: string;
        organizationName: string;
        organizationCode: string;
        totalClockIns: number;
        activeSessions: number;
        completedSessions: number;
      }
    >();
    const lgaDistMap = new Map<
      string,
      { stateName: string; lgaName: string; sessionCount: number; activeCount: number }
    >();

    let totalClockOuts = 0;
    let activeWorkSessions = 0;

    for (const r of allSessions) {
      const s = r.session;
      orgSet.add(s.organizationId);
      if (s.status === 'CLOCKED_OUT' || s.status === 'ADMIN_OVERRIDE') {
        totalClockOuts += 1;
      } else {
        activeWorkSessions += 1;
      }

      const oEntry = orgAgg.get(s.organizationId) ?? {
        organizationId: String(s.organizationId),
        organizationName: r.orgName,
        organizationCode: r.orgCode,
        totalClockIns: 0,
        activeSessions: 0,
        completedSessions: 0,
      };
      oEntry.totalClockIns += 1;
      if (s.status === 'CLOCKED_IN') oEntry.activeSessions += 1;
      else oEntry.completedSessions += 1;
      orgAgg.set(s.organizationId, oEntry);

      const lgaKey = `${s.clockInState ?? 'Nigeria'}::${s.clockInLga}`;
      const lEntry = lgaDistMap.get(lgaKey) ?? {
        stateName: s.clockInState ?? 'Nigeria',
        lgaName: s.clockInLga,
        sessionCount: 0,
        activeCount: 0,
      };
      lEntry.sessionCount += 1;
      if (s.status === 'CLOCKED_IN') lEntry.activeCount += 1;
      lgaDistMap.set(lgaKey, lEntry);
    }

    superAdminDashboard = {
      organizationsUsingAttendance: orgSet.size,
      totalClockIns: allSessions.length,
      totalClockOuts,
      activeWorkSessions,
      attendanceExceptions: allExceptionsCountRows.length,
      configuredLgaBoundaryCount: activeBoundaries.length,
      totalNigerianLgaCount: NIGERIA_LGA_ENTRIES.length,
      organizationTrends: Array.from(orgAgg.values()).sort(
        (a, b) => b.totalClockIns - a.totalClockIns,
      ),
      lgaDistribution: Array.from(lgaDistMap.values()).sort(
        (a, b) => b.sessionCount - a.sessionCount,
      ),
    };
  }

  return {
    activeSession: activeRow
      ? mapAttendanceRow(activeRow.session, now, true, {
          email: activeRow.userEmail,
          displayName: activeRow.userDisplayName,
          assignedUid: activeRow.userAssignedUid,
          organizationName: activeRow.orgName,
        })
      : null,
    dailySummary,
    monthlySummary,
    assignedLga: resolvedUserGeo.assignment,
    policy: resolvedUserGeo.policy,
    geofenceReady: resolvedUserGeo.geofenceReady,
    geofenceStatusMessage: resolvedUserGeo.geofenceStatusMessage,
    mySessions: myRows.map((r) =>
      mapAttendanceRow(r.session, now, true, {
        email: r.userEmail,
        displayName: r.userDisplayName,
        assignedUid: r.userAssignedUid,
        organizationName: r.orgName,
      }),
    ),
    myGpsCaptures: captureRows.map((r) =>
      mapGpsCaptureRow(r.capture, true, {
        email: r.userEmail,
        displayName: r.userDisplayName,
        assignedUid: r.userAssignedUid,
      }),
    ),
    myExceptions: myExceptionRows.map((r) =>
      mapExceptionRow(r.ex, {
        email: r.userEmail,
        displayName: r.userDisplayName,
      }),
    ),
    organizationDashboard,
    organizationSessions,
    organizationAssignments,
    organizationExceptions,
    superAdminDashboard,
  };
}
