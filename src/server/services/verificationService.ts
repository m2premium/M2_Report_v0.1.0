import crypto from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  organizationSettings,
  userVerificationRecords,
  users,
} from '../../db/schema.ts';
import type {
  FaceCaptureStatus,
  PlatformRole,
  UserVerificationRecordSummary,
  VerificationOverallStatus,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import { AuthorizationError, ValidationError } from '../errors/AppError.ts';

const EPHEMERAL_VERIFICATION_KEY = crypto.randomBytes(32).toString('hex');

const VERIFICATION_HONEST_NOTE =
  'GPS coordinates only — face biometric attendance has been removed. Attendance uses GPS morning Clock In and evening Clock Out with 8 hours in between.';

function getDerivedEncryptionKey(): Buffer {
  const env = getServerEnv();
  const seed =
    env.biometricDataEncryptionKey.length > 0
      ? env.biometricDataEncryptionKey
      : env.validationEncryptionKey.length > 0
        ? env.validationEncryptionKey
        : EPHEMERAL_VERIFICATION_KEY;
  return crypto
    .createHash('sha256')
    .update(`m2-geo-biometric-v1:${seed}`)
    .digest();
}

export function encryptSensitivePayload(plaintext: string): string {
  const key = getDerivedEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSensitivePayload(ciphertext: string | null): string | null {
  if (!ciphertext || !ciphertext.startsWith('v1:')) {
    return null;
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4) {
    return null;
  }
  try {
    const [, ivHex, tagHex, dataHex] = parts;
    const key = getDerivedEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

function parseNumericCoordinate(ciphertext: string | null): number | null {
  const raw = decryptSensitivePayload(ciphertext);
  if (raw === null) {
    return null;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function mapVerificationRow(
  row: typeof userVerificationRecords.$inferSelect,
  userInfo?: {
    email: string;
    displayName: string | null;
    assignedUid: string | null;
  },
): UserVerificationRecordSummary {
  const faceStatus: FaceCaptureStatus = 'NOT_CAPTURED';

  const verificationStatus: VerificationOverallStatus = 'NOT_VERIFIED';

  const gpsLatitude = !row.deletedAt
    ? parseNumericCoordinate(row.gpsLatitudeEncrypted)
    : null;
  const gpsLongitude = !row.deletedAt
    ? parseNumericCoordinate(row.gpsLongitudeEncrypted)
    : null;

  return {
    id: String(row.id),
    userId: String(row.userId),
    userEmail: userInfo?.email ?? null,
    userDisplayName: userInfo?.displayName ?? null,
    userAssignedUid: userInfo?.assignedUid ?? null,
    organizationId: String(row.organizationId),
    faceCaptureReference: null,
    faceCaptureStatus: faceStatus,
    hasFaceCapture: false,
    gpsLatitude,
    gpsLongitude,
    gpsAccuracyMeters: !row.deletedAt ? (row.gpsAccuracyMeters ?? null) : null,
    gpsCaptureTimestamp:
      !row.deletedAt && row.gpsCaptureTimestamp
        ? row.gpsCaptureTimestamp.toISOString()
        : null,
    consentGranted: Boolean(row.consentGranted) && !row.deletedAt,
    consentTimestamp:
      !row.deletedAt && row.consentTimestamp
        ? row.consentTimestamp.toISOString()
        : null,
    verificationStatus,
    verificationNote: VERIFICATION_HONEST_NOTE,
    retentionExpiresAt: row.retentionExpiresAt
      ? row.retentionExpiresAt.toISOString()
      : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function saveUserVerificationCapture(input: {
  organizationId: number;
  userId: number;
  actorRole: PlatformRole;
  consentGranted: boolean;
  consentTimestamp?: string | null;
  faceCaptureDataUrl?: string | null;
  gpsLatitude?: number | null;
  gpsLongitude?: number | null;
  gpsAccuracyMeters?: number | null;
  gpsCaptureTimestamp?: string | null;
  requestId?: string;
}): Promise<UserVerificationRecordSummary> {
  if (!input.consentGranted) {
    throw new ValidationError(
      'Explicit user consent is required before capturing GPS location data.',
      [
        {
          field: 'consentGranted',
          message: 'Please grant explicit consent before capture.',
        },
      ],
    );
  }

  const hasFace = Boolean(
    input.faceCaptureDataUrl && input.faceCaptureDataUrl.trim().length > 0,
  );
  if (hasFace) {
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

  const hasGps =
    typeof input.gpsLatitude === 'number' &&
    typeof input.gpsLongitude === 'number';

  if (!hasGps) {
    throw new ValidationError('Provide authorized GPS coordinates.');
  }

  let gpsLatEncrypted: string | null = null;
  let gpsLngEncrypted: string | null = null;
  let gpsAccuracy: number | null = null;
  let gpsCapturedAt: Date | null = null;

  if (hasGps) {
    const lat = input.gpsLatitude!;
    const lng = input.gpsLongitude!;
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new ValidationError('Latitude must be between -90 and 90.');
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      throw new ValidationError('Longitude must be between -180 and 180.');
    }
    if (
      input.gpsAccuracyMeters !== undefined &&
      input.gpsAccuracyMeters !== null &&
      (!Number.isFinite(input.gpsAccuracyMeters) || input.gpsAccuracyMeters < 0)
    ) {
      throw new ValidationError('GPS accuracy must be a non-negative number.');
    }
    gpsLatEncrypted = encryptSensitivePayload(String(lat));
    gpsLngEncrypted = encryptSensitivePayload(String(lng));
    gpsAccuracy = input.gpsAccuracyMeters ?? null;
    gpsCapturedAt = input.gpsCaptureTimestamp
      ? new Date(input.gpsCaptureTimestamp)
      : new Date();
  }

  const now = new Date();
  const consentTime = input.consentTimestamp
    ? new Date(input.consentTimestamp)
    : now;

  const [orgSettingsRow] = await db
    .select({ dataRetentionDays: organizationSettings.dataRetentionDays })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, input.organizationId))
    .limit(1);

  const retentionDays = Math.max(30, orgSettingsRow?.dataRetentionDays ?? 365);
  const retentionExpiresAt = new Date(
    now.getTime() + retentionDays * 24 * 3600 * 1000,
  );

  const [existing] = await db
    .select()
    .from(userVerificationRecords)
    .where(
      and(
        eq(userVerificationRecords.organizationId, input.organizationId),
        eq(userVerificationRecords.userId, input.userId),
      ),
    )
    .limit(1);

  const [saved] = await db
    .insert(userVerificationRecords)
    .values({
      userId: input.userId,
      organizationId: input.organizationId,
      faceCaptureReference: null,
      faceCaptureEncryptedPayload: null,
      faceCaptureStatus: 'NOT_CAPTURED',
      gpsLatitudeEncrypted: gpsLatEncrypted,
      gpsLongitudeEncrypted: gpsLngEncrypted,
      gpsAccuracyMeters: gpsAccuracy,
      gpsCaptureTimestamp: gpsCapturedAt,
      consentGranted: true,
      consentTimestamp: consentTime,
      verificationStatus: 'NOT_VERIFIED',
      retentionExpiresAt,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        userVerificationRecords.organizationId,
        userVerificationRecords.userId,
      ],
      set: {
        faceCaptureReference: null,
        faceCaptureEncryptedPayload: null,
        faceCaptureStatus: 'NOT_CAPTURED',
        ...(hasGps
          ? {
              gpsLatitudeEncrypted: gpsLatEncrypted,
              gpsLongitudeEncrypted: gpsLngEncrypted,
              gpsAccuracyMeters: gpsAccuracy,
              gpsCaptureTimestamp: gpsCapturedAt,
            }
          : existing?.deletedAt
            ? {
                gpsLatitudeEncrypted: null,
                gpsLongitudeEncrypted: null,
                gpsAccuracyMeters: null,
                gpsCaptureTimestamp: null,
              }
            : {}),
        consentGranted: true,
        consentTimestamp: consentTime,
        verificationStatus: 'NOT_VERIFIED',
        retentionExpiresAt,
        deletedAt: null,
        updatedAt: now,
      },
    })
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.userId,
    actorRole: input.actorRole,
    action: 'security.verification_captured',
    result: 'success',
    targetType: 'user_verification_record',
    targetId: String(saved.id),
    details: {
      faceCaptureStatus: saved.faceCaptureStatus,
      hasGps: Boolean(saved.gpsLatitudeEncrypted && saved.gpsLongitudeEncrypted),
      verificationStatus: saved.verificationStatus,
      consentTimestamp: consentTime.toISOString(),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return mapVerificationRow(saved);
}

export async function getUserVerificationRecordForUser(input: {
  organizationId: number;
  targetUserId: number;
  requesterUserId: number;
  requesterEffectiveRole: PlatformRole;
}): Promise<UserVerificationRecordSummary | null> {
  if (
    input.requesterEffectiveRole !== 'super_admin' &&
    input.requesterEffectiveRole !== 'org_admin' &&
    input.requesterUserId !== input.targetUserId
  ) {
    throw new AuthorizationError(
      'You can only view your own verification record.',
    );
  }

  const [row] = await db
    .select({
      record: userVerificationRecords,
      userEmail: users.email,
      userDisplayName: users.displayName,
      userAssignedUid: users.assignedUid,
    })
    .from(userVerificationRecords)
    .innerJoin(users, eq(userVerificationRecords.userId, users.id))
    .where(
      and(
        eq(userVerificationRecords.organizationId, input.organizationId),
        eq(userVerificationRecords.userId, input.targetUserId),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  return mapVerificationRow(row.record, {
    email: row.userEmail,
    displayName: row.userDisplayName,
    assignedUid: row.userAssignedUid,
  });
}

export async function listOrganizationVerificationRecords(input: {
  organizationId: number;
  requesterEffectiveRole: PlatformRole;
}): Promise<UserVerificationRecordSummary[]> {
  if (
    input.requesterEffectiveRole !== 'super_admin' &&
    input.requesterEffectiveRole !== 'org_admin'
  ) {
    throw new AuthorizationError(
      'Administrator access is required to view organization verification records.',
    );
  }

  const rows = await db
    .select({
      record: userVerificationRecords,
      userEmail: users.email,
      userDisplayName: users.displayName,
      userAssignedUid: users.assignedUid,
    })
    .from(userVerificationRecords)
    .innerJoin(users, eq(userVerificationRecords.userId, users.id))
    .where(eq(userVerificationRecords.organizationId, input.organizationId))
    .orderBy(desc(userVerificationRecords.updatedAt))
    .limit(100);

  return rows.map((row) =>
    mapVerificationRow(row.record, {
      email: row.userEmail,
      displayName: row.userDisplayName,
      assignedUid: row.userAssignedUid,
    }),
  );
}

export async function deleteUserVerificationRecord(input: {
  organizationId: number;
  targetUserId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<{ deleted: boolean }> {
  if (
    input.actorRole !== 'super_admin' &&
    input.actorRole !== 'org_admin' &&
    input.actorUserId !== input.targetUserId
  ) {
    throw new AuthorizationError(
      'You are not authorized to delete another user verification record.',
    );
  }

  const now = new Date();
  const updated = await db
    .update(userVerificationRecords)
    .set({
      faceCaptureReference: null,
      faceCaptureEncryptedPayload: null,
      faceCaptureStatus: 'NOT_CAPTURED',
      gpsLatitudeEncrypted: null,
      gpsLongitudeEncrypted: null,
      gpsAccuracyMeters: null,
      gpsCaptureTimestamp: null,
      consentGranted: false,
      consentTimestamp: null,
      verificationStatus: 'NOT_VERIFIED',
      deletedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(userVerificationRecords.organizationId, input.organizationId),
        eq(userVerificationRecords.userId, input.targetUserId),
      ),
    )
    .returning({ id: userVerificationRecords.id });

  if (updated.length > 0) {
    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'security.verification_deleted',
      result: 'success',
      targetType: 'user_verification_record',
      targetId: String(updated[0].id),
      details: { targetUserId: String(input.targetUserId) },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return { deleted: updated.length > 0 };
}

export async function purgeExpiredVerificationRecords(
  now: Date = new Date(),
): Promise<number> {
  const purged = await db
    .update(userVerificationRecords)
    .set({
      faceCaptureReference: null,
      faceCaptureEncryptedPayload: null,
      faceCaptureStatus: 'NOT_CAPTURED',
      gpsLatitudeEncrypted: null,
      gpsLongitudeEncrypted: null,
      gpsAccuracyMeters: null,
      gpsCaptureTimestamp: null,
      consentGranted: false,
      consentTimestamp: null,
      verificationStatus: 'NOT_VERIFIED',
      deletedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        isNull(userVerificationRecords.deletedAt),
        isNotNull(userVerificationRecords.retentionExpiresAt),
        lte(userVerificationRecords.retentionExpiresAt, now),
      ),
    )
    .returning({ id: userVerificationRecords.id });

  return purged.length;
}
