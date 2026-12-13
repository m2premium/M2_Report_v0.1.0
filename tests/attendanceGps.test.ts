import crypto from 'node:crypto';
import http from 'node:http';
import { and, eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  attendanceExceptions,
  attendanceIdempotencyKeys,
  attendanceSessions,
  auditEvents,
  authSessions,
  exportJobs,
  gpsCaptureLogs,
  lgaBoundaries,
  organizationAttendancePolicies,
  organizationAuditEvents,
  organizationMemberships,
  organizations,
  storedFiles,
  userLgaAssignments,
  users,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { processExportQueueBatch } from '../src/server/services/storageService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import { buildNigeriaLgaCode } from '../src/shared/data/nigeriaLgas.ts';
import type {
  AttendanceGpsOverviewResponse,
  AttendanceSessionRecord,
} from '../src/shared/types/attendanceGps.ts';
import type { ExportJobRecord } from '../src/shared/types/tenant.ts';

describe('M2R-ATTENDANCE-GEO-002: Advanced GPS Attendance & Nigerian LGA Geofencing', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const webhookSecret = `m2_att_geo_${runId}`;
  const basePassword = 'M2Report#Geo2026';

  const superLoginId = `super_geo_${runId}`;
  const superEmail = `geo-super-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdBoundaryCodesToDelete: string[] = [];

  // Test polygons (Authoritative GeoJSON coordinates around Ikeja, Surulere, and Abuja Municipal)
  // Ikeja Polygon: lat [6.58, 6.66], lng [3.31, 3.38]
  const ikejaPolygon = {
    type: 'Polygon' as const,
    coordinates: [
      [
        [3.31, 6.58],
        [3.38, 6.58],
        [3.38, 6.66],
        [3.31, 6.66],
        [3.31, 6.58],
      ],
    ],
  };

  // Surulere Polygon: lat [6.48, 6.53], lng [3.33, 3.37]
  const surulerePolygon = {
    type: 'Polygon' as const,
    coordinates: [
      [
        [3.33, 6.48],
        [3.37, 6.48],
        [3.37, 6.53],
        [3.33, 6.53],
        [3.33, 6.48],
      ],
    ],
  };

  const IKEJA_CODE = 'NG-LA-IKEJA';
  const SURULERE_CODE = 'NG-LA-SURULERE';
  const UNCONFIGURED_LGA_CODE = buildNigeriaLgaCode('OY', 'Ibadan North');

  let server: http.Server;
  let baseUrl = '';

  let superUserId = 0;
  let superToken = '';

  let orgAId = 0;
  let orgBId = 0;

  let orgAAdminId = 0;
  let orgAAdminToken = '';
  let orgAUser1Id = 0;
  let orgAUser1Token = '';
  let orgAUser2Id = 0;
  let orgAUser2Token = '';

  let orgBAdminId = 0;
  let orgBAdminToken = '';

  async function loginUser(
    identifier: string,
    accessScope: 'super_admin' | 'team_admin' | 'user',
  ): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      identifier,
      password: basePassword,
      accessScope,
    });
    return res.data.token;
  }

  function clientFor(token: string, organizationId?: number): M2ApiClient {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token,
      getOrganizationId: () =>
        organizationId ? String(organizationId) : null,
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '4mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 300,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 300,
          windowMs: 60_000,
        }),
        webhookSecret,
      }),
    );
    app.use('/api', (req, _res, next) => {
      next(new NotFoundError(`Not found: ${req.path}`));
    });
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const pwdHash = await hashPassword(basePassword);

    // 1. Super Admin
    const sUser = await createLocalUserWithCredentials({
      loginId: superLoginId,
      email: superEmail,
      displayName: 'Geo Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superUserId = sUser.id;
    createdUserIds.push(sUser.id);

    // 2. Organizations A & B (ACTIVE)
    const [orgA] = await db
      .insert(organizations)
      .values({
        code: `GEOA_${runId.toUpperCase()}`,
        slug: `geoa-${runId}`,
        name: `GeoOrg Alpha ${runId}`,
        status: 'ACTIVE',
        seatLimit: 25,
        primaryAdminUserId: superUserId,
      })
      .returning();
    createdOrgIds.push(orgA.id);
    orgAId = orgA.id;

    const [orgB] = await db
      .insert(organizations)
      .values({
        code: `GEOB_${runId.toUpperCase()}`,
        slug: `geob-${runId}`,
        name: `GeoOrg Beta ${runId}`,
        status: 'ACTIVE',
        seatLimit: 25,
        primaryAdminUserId: superUserId,
      })
      .returning();
    createdOrgIds.push(orgB.id);
    orgBId = orgB.id;

    // 3. Users & Memberships
    const adminA = await createLocalUserWithCredentials({
      loginId: `adm_a_${runId}`,
      email: `adm-a-${runId}@m2test.local`,
      displayName: 'Alpha Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    orgAAdminId = adminA.id;
    createdUserIds.push(adminA.id);
    await db
      .update(users)
      .set({ assignedUid: `UID-ADMA-${runId}` })
      .where(eq(users.id, adminA.id));

    const userA1 = await createLocalUserWithCredentials({
      loginId: `usr_a1_${runId}`,
      email: `usr-a1-${runId}@m2test.local`,
      displayName: 'Alpha Field Officer 1',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgAUser1Id = userA1.id;
    createdUserIds.push(userA1.id);
    await db
      .update(users)
      .set({ assignedUid: `UID-A1-${runId}` })
      .where(eq(users.id, userA1.id));

    const userA2 = await createLocalUserWithCredentials({
      loginId: `usr_a2_${runId}`,
      email: `usr-a2-${runId}@m2test.local`,
      displayName: 'Alpha Field Officer 2',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgAUser2Id = userA2.id;
    createdUserIds.push(userA2.id);
    await db
      .update(users)
      .set({ assignedUid: `UID-A2-${runId}` })
      .where(eq(users.id, userA2.id));

    const adminB = await createLocalUserWithCredentials({
      loginId: `adm_b_${runId}`,
      email: `adm-b-${runId}@m2test.local`,
      displayName: 'Beta Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    orgBAdminId = adminB.id;
    createdUserIds.push(adminB.id);
    await db
      .update(users)
      .set({ assignedUid: `UID-ADMB-${runId}` })
      .where(eq(users.id, adminB.id));

    await db.insert(organizationMemberships).values([
      {
        organizationId: orgAId,
        userId: superUserId,
        role: 'org_admin',
        status: 'active',
      },
      {
        organizationId: orgAId,
        userId: orgAAdminId,
        role: 'org_admin',
        status: 'active',
      },
      {
        organizationId: orgAId,
        userId: orgAUser1Id,
        role: 'org_user',
        status: 'active',
      },
      {
        organizationId: orgAId,
        userId: orgAUser2Id,
        role: 'org_user',
        status: 'active',
      },
      {
        organizationId: orgBId,
        userId: orgBAdminId,
        role: 'org_admin',
        status: 'active',
      },
    ]);

    // Track whether Ikeja / Surulere already had boundaries before this test
    const existingBoundaries = await db
      .select({ lgaCode: lgaBoundaries.lgaCode })
      .from(lgaBoundaries)
      .where(inArray(lgaBoundaries.lgaCode, [IKEJA_CODE, SURULERE_CODE]));
    const existingSet = new Set(existingBoundaries.map((b) => b.lgaCode));
    if (!existingSet.has(IKEJA_CODE)) {
      createdBoundaryCodesToDelete.push(IKEJA_CODE);
    }
    if (!existingSet.has(SURULERE_CODE)) {
      createdBoundaryCodesToDelete.push(SURULERE_CODE);
    }

    superToken = await loginUser(superLoginId, 'super_admin');
    orgAAdminToken = await loginUser(`adm_a_${runId}`, 'team_admin');
    orgAUser1Token = await loginUser(`usr_a1_${runId}`, 'user');
    orgAUser2Token = await loginUser(`usr_a2_${runId}`, 'user');
    orgBAdminToken = await loginUser(`adm_b_${runId}`, 'team_admin');
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(exportJobs)
        .where(inArray(exportJobs.organizationId, createdOrgIds));
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds));
      await db
        .delete(attendanceIdempotencyKeys)
        .where(inArray(attendanceIdempotencyKeys.organizationId, createdOrgIds));
      await db
        .delete(attendanceExceptions)
        .where(inArray(attendanceExceptions.organizationId, createdOrgIds));
      await db
        .delete(attendanceSessions)
        .where(inArray(attendanceSessions.organizationId, createdOrgIds));
      await db
        .delete(gpsCaptureLogs)
        .where(inArray(gpsCaptureLogs.organizationId, createdOrgIds));
      await db
        .delete(userLgaAssignments)
        .where(inArray(userLgaAssignments.organizationId, createdOrgIds));
      await db
        .delete(organizationAttendancePolicies)
        .where(
          inArray(organizationAttendancePolicies.organizationId, createdOrgIds),
        );
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }

    if (createdBoundaryCodesToDelete.length > 0) {
      await db
        .delete(lgaBoundaries)
        .where(inArray(lgaBoundaries.lgaCode, createdBoundaryCodesToDelete));
    }

    if (createdUserIds.length > 0) {
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds));
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }

    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Scenario 17 & 5: Super Admin imports Nigerian LGA GeoJSON boundaries, Org Admin/User cannot import, and unconfigured LGA blocks Clock In', async () => {
    const superClient = clientFor(superToken, orgAId);
    const orgAdminClient = clientFor(orgAAdminToken, orgAId);
    const user2Client = clientFor(orgAUser2Token, orgAId);

    // Org Admin cannot import global LGA boundary datasets
    await expect(
      orgAdminClient.post('/attendance-gps/boundaries/import', {
        sourceName: 'Unauthorized Upload',
        geoJson: {
          type: 'Feature',
          properties: { stateName: 'Lagos', lgaName: 'Ikeja' },
          geometry: ikejaPolygon,
        },
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Super Admin imports Ikeja & Surulere polygon boundaries
    const importRes = await superClient.post<{
      importedCount: number;
      skippedCount: number;
    }>('/attendance-gps/boundaries/import', {
      sourceName: 'OSGOF / M2 Authoritative Test Dataset',
      geoJson: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {
              lgaCode: IKEJA_CODE,
              stateName: 'Lagos',
              lgaName: 'Ikeja',
              boundaryReference: 'NG-LA-IKEJA-POLY-V1',
            },
            geometry: ikejaPolygon,
          },
          {
            type: 'Feature',
            properties: {
              lgaCode: SURULERE_CODE,
              stateName: 'Lagos',
              lgaName: 'Surulere',
              boundaryReference: 'NG-LA-SURULERE-POLY-V1',
            },
            geometry: surulerePolygon,
          },
        ],
      },
    });
    expect(importRes.data.importedCount).toBe(2);

    // Directory lists all 36 states + FCT (37 states, 774 LGAs)
    const dirRes = await superClient.get<{
      states: Array<{ stateName: string; lgaCount: number }>;
      totalNigerianLgaCount: number;
      configuredCount: number;
    }>('/attendance-gps/lga-directory?stateName=Lagos');
    expect(dirRes.data.states.length).toBe(37);
    expect(dirRes.data.totalNigerianLgaCount).toBe(774);
    expect(dirRes.data.configuredCount).toBeGreaterThanOrEqual(2);

    // Scenario 5: Assign User2 to an LGA with NO boundary polygon uploaded yet -> Clock In rejects cleanly
    await orgAdminClient.post('/attendance-gps/assignments', {
      userId: orgAUser2Id,
      lgaCode: UNCONFIGURED_LGA_CODE,
      notes: 'Pending boundary configuration',
    });

    await expect(
      user2Client.post('/attendance-gps/clock-in', {
        latitude: 7.401,
        longitude: 3.916,
        accuracyMeters: 15,
        consentGranted: true,
      }),
    ).rejects.toThrow(/Geofencing configuration is incomplete/i);
  });

  it('Scenario 13: Regular user cannot assign LGAs, update policy, or override sessions', async () => {
    const user1Client = clientFor(orgAUser1Token, orgAId);

    await expect(
      user1Client.post('/attendance-gps/assignments', {
        userId: orgAUser1Id,
        lgaCode: IKEJA_CODE,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      user1Client.put('/attendance-gps/policy', {
        maxGpsAccuracyMeters: 500,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('Scenarios 2, 3, 4: Rejects outside-LGA Clock In, inaccurate GPS, GPS permission denied events, and mock-location flags', async () => {
    const orgAdminClient = clientFor(orgAAdminToken, orgAId);
    const user1Client = clientFor(orgAUser1Token, orgAId);

    // Configure Org A policy & assign User1 to Ikeja LGA
    await orgAdminClient.put('/attendance-gps/policy', {
      defaultLgaCode: IKEJA_CODE,
      maxGpsAccuracyMeters: 150,
      expectedClockInTime: '08:00',
      maxSpeedKmh: 250,
      requireExplicitConsent: true,
    });

    await orgAdminClient.post('/attendance-gps/assignments', {
      userId: orgAUser1Id,
      lgaCode: IKEJA_CODE,
      notes: 'Ikeja HQ Staff',
    });

    // Scenario 3: Log GPS permission denied event -> records exception, no session created
    const deniedRes = await user1Client.post<{ operationalStatus: string }>(
      '/attendance-gps/events/gps-status',
      {
        eventType: 'GPS_PERMISSION_DENIED',
        message: 'Location permission denied by browser prompt.',
      },
    );
    expect(deniedRes.data.operationalStatus).toBe('GPS_PERMISSION_DENIED');

    // Scenario 4: Accuracy exceeds threshold (450m > 150m) -> rejected
    await expect(
      user1Client.post('/attendance-gps/clock-in', {
        latitude: 6.6018,
        longitude: 3.3515,
        accuracyMeters: 450,
        consentGranted: true,
      }),
    ).rejects.toThrow(/exceeds the maximum allowed threshold/i);

    // Mock location indicator -> rejected
    await expect(
      user1Client.post('/attendance-gps/clock-in', {
        latitude: 6.6018,
        longitude: 3.3515,
        accuracyMeters: 20,
        consentGranted: true,
        isMockLocation: true,
      }),
    ).rejects.toThrow(/mock-location indicator/i);

    // Scenario 2: Coordinates inside Surulere LGA while assigned to Ikeja LGA -> rejected
    await expect(
      user1Client.post('/attendance-gps/clock-in', {
        latitude: 6.5,
        longitude: 3.35,
        accuracyMeters: 20,
        consentGranted: true,
      }),
    ).rejects.toThrow(/outside your authorized work LGA boundary/i);

    const overviewAfterReject =
      await user1Client.get<AttendanceGpsOverviewResponse>(
        '/attendance-gps/overview',
      );
    expect(overviewAfterReject.data.activeSession).toBeNull();
    expect(overviewAfterReject.data.myExceptions.length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it('Scenarios 1, 6, 7, 8, 9, 10, 11: Full 8-hour Clock In -> Persistence -> Early Block -> Same-LGA Lock -> Payload Tampering -> Successful Clock Out', async () => {
    const user1Client = clientFor(orgAUser1Token, orgAId);
    const idempKey = `clockin-${runId}-1`;

    // Scenario 1: Clock In inside Ikeja polygon
    const clockInRes = await user1Client.post<{
      session: AttendanceSessionRecord;
    }>(
      '/attendance-gps/clock-in',
      {
        latitude: 6.605,
        longitude: 3.35,
        accuracyMeters: 18,
        consentGranted: true,
      },
      { 'Idempotency-Key': idempKey },
    );

    const sessionId = Number(clockInRes.data.session.id);
    expect(clockInRes.data.session.attendanceRef).toMatch(/^ATT-\d{8}-/);
    expect(clockInRes.data.session.clockInLga).toBe('Ikeja');
    expect(clockInRes.data.session.clockInGpsStatus).toBe('VERIFIED_IN_LGA');

    // Scenario 6a: Same Idempotency-Key returns same session without duplicate
    const retryIdempRes = await user1Client.post<{
      session: AttendanceSessionRecord;
    }>(
      '/attendance-gps/clock-in',
      {
        latitude: 6.605,
        longitude: 3.35,
        accuracyMeters: 18,
        consentGranted: true,
      },
      { 'Idempotency-Key': idempKey },
    );
    expect(retryIdempRes.data.session.id).toBe(String(sessionId));

    // Scenario 6b: Duplicate Clock In without idempotency key -> 409 Conflict
    await expect(
      user1Client.post('/attendance-gps/clock-in', {
        latitude: 6.605,
        longitude: 3.35,
        accuracyMeters: 18,
        consentGranted: true,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Verify encrypted GPS coordinates at rest in Cloud SQL
    const [dbSession] = await db
      .select()
      .from(attendanceSessions)
      .where(eq(attendanceSessions.id, sessionId))
      .limit(1);
    expect(dbSession.clockInLatitudeEncrypted).toMatch(/^v1:/);
    expect(dbSession.clockInLongitudeEncrypted).toMatch(/^v1:/);

    // Scenario 7: Reload persistence via overview recomputes server-synced timing
    const reloadOverview =
      await user1Client.get<AttendanceGpsOverviewResponse>(
        '/attendance-gps/overview',
      );
    expect(reloadOverview.data.activeSession?.id).toBe(String(sessionId));
    expect(reloadOverview.data.dailySummary.canClockOutNow).toBe(false);
    expect(reloadOverview.data.dailySummary.expectedClockOutAt).toBeTruthy();

    // Scenario 8: Clock Out before 8 hours have elapsed (inside Ikeja) -> blocked by server
    await expect(
      user1Client.post('/attendance-gps/clock-out', {
        latitude: 6.61,
        longitude: 3.352,
        accuracyMeters: 15,
        consentGranted: true,
      }),
    ).rejects.toThrow(/8-hour working duration is completed/i);

    // Scenario 11: Client tries to spoof payload with extra/tampered fields -> rejected by strict schema
    await expect(
      user1Client.post('/attendance-gps/clock-out', {
        latitude: 6.5,
        longitude: 3.35,
        accuracyMeters: 15,
        consentGranted: true,
        lgaCode: SURULERE_CODE,
        elapsedSeconds: 28800,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Advance session clockInAt to 8h 5m ago directly in DB (and previous GPS log 8h 5m ago so travel speed is realistic)
    const eightHoursFiveMinAgo = new Date(Date.now() - (8 * 3600 + 300) * 1000);
    await db
      .update(attendanceSessions)
      .set({
        clockInAt: eightHoursFiveMinAgo,
        expectedClockOutAt: new Date(eightHoursFiveMinAgo.getTime() + 28800 * 1000),
      })
      .where(eq(attendanceSessions.id, sessionId));
    await db
      .update(gpsCaptureLogs)
      .set({ capturedAt: eightHoursFiveMinAgo })
      .where(eq(gpsCaptureLogs.userId, orgAUser1Id));

    // Scenario 10: Move to Surulere LGA after 8 hours -> Clock Out still rejected because Clock-In LGA is Ikeja!
    await expect(
      user1Client.post('/attendance-gps/clock-out', {
        latitude: 6.5,
        longitude: 3.35,
        accuracyMeters: 15,
        consentGranted: true,
      }),
    ).rejects.toThrow(/only permitted inside your assigned Clock-In LGA \(Ikeja/i);

    // Even if profile assignment were changed mid-session to Surulere, Clock Out still enforces original Clock-In LGA (Ikeja)
    const orgAdminClient = clientFor(orgAAdminToken, orgAId);
    await orgAdminClient.post('/attendance-gps/assignments', {
      userId: orgAUser1Id,
      lgaCode: SURULERE_CODE,
      notes: 'Mid-shift transfer attempt',
    });
    await expect(
      user1Client.post('/attendance-gps/clock-out', {
        latitude: 6.5,
        longitude: 3.35,
        accuracyMeters: 15,
        consentGranted: true,
      }),
    ).rejects.toThrow(/only permitted inside your assigned Clock-In LGA \(Ikeja/i);
    // Restore assignment back to Ikeja
    await orgAdminClient.post('/attendance-gps/assignments', {
      userId: orgAUser1Id,
      lgaCode: IKEJA_CODE,
      notes: 'Ikeja HQ Staff',
    });

    // Scenario 9: Return to Ikeja LGA after 8 hours -> Clock Out succeeds cleanly
    const clockOutRes = await user1Client.post<{
      session: AttendanceSessionRecord;
      dailySummary: { canClockOutNow: boolean; totalWorkedSecondsToday: number };
    }>('/attendance-gps/clock-out', {
      latitude: 6.612,
      longitude: 3.355,
      accuracyMeters: 14,
      consentGranted: true,
    });
    expect(clockOutRes.data.session.status).toBe('CLOCKED_OUT');
    expect(clockOutRes.data.session.clockOutLga).toBe('Ikeja');
    expect(clockOutRes.data.session.workedSeconds).toBe(28800);
    expect(clockOutRes.data.session.clockOutGpsStatus).toBe('VERIFIED_IN_LGA');

    // Scenario 4b: Impossible travel check (>500 km shift seconds after Ikeja Clock Out) -> rejected
    await expect(
      user1Client.post('/attendance-gps/capture', {
        latitude: 9.0765,
        longitude: 7.3986,
        accuracyMeters: 15,
        consentGranted: true,
      }),
    ).rejects.toThrow(/Impossible location shift detected/i);
  });

  it('Scenarios 12 & 14: Admin Override requires reason & audits immutably; Cross-Tenant Org B Admin cannot access Org A sessions', async () => {
    const orgAdminClient = clientFor(orgAAdminToken, orgAId);
    const user2Client = clientFor(orgAUser2Token, orgAId);
    const orgBAdminClient = clientFor(orgBAdminToken, orgBId);

    // Reassign User2 to Surulere LGA and Clock In
    await orgAdminClient.post('/attendance-gps/assignments', {
      userId: orgAUser2Id,
      lgaCode: SURULERE_CODE,
    });

    const ci2 = await user2Client.post<{ session: AttendanceSessionRecord }>(
      '/attendance-gps/clock-in',
      {
        latitude: 6.505,
        longitude: 3.35,
        accuracyMeters: 20,
        consentGranted: true,
      },
    );
    const session2Id = Number(ci2.data.session.id);

    // Regular user cannot override
    await expect(
      user2Client.post(`/attendance-gps/sessions/${session2Id}/override`, {
        reason: 'User trying to override self',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Scenario 14: Org B Admin cannot override Org A session (cross-tenant isolation)
    await expect(
      orgBAdminClient.post(`/attendance-gps/sessions/${session2Id}/override`, {
        reason: 'Cross tenant override attempt',
      }),
    ).rejects.toMatchObject({ status: 404 });

    // Missing/too-short reason fails
    await expect(
      orgAdminClient.post(`/attendance-gps/sessions/${session2Id}/override`, {
        reason: 'short',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Authorized Org A Admin Override succeeds and preserves original clockInAt
    const overrideRes = await orgAdminClient.post<AttendanceSessionRecord>(
      `/attendance-gps/sessions/${session2Id}/override`,
      {
        reason: 'Emergency medical dispatch authorized by HR Director',
      },
    );
    expect(overrideRes.data.status).toBe('ADMIN_OVERRIDE');
    expect(overrideRes.data.overrideApplied).toBe(true);
    expect(overrideRes.data.clockInAt).toBe(ci2.data.session.clockInAt);
    expect(overrideRes.data.overrideReason).toContain('Emergency medical dispatch');

    // Org B overview must NOT show Org A sessions
    const orgBOverview =
      await orgBAdminClient.get<AttendanceGpsOverviewResponse>(
        '/attendance-gps/overview',
      );
    expect(orgBOverview.data.organizationSessions).toHaveLength(0);
  });

  it('Scenarios 15, 16, 17, 18: History filters, Module 006 CSV/XLSX/PDF exports, Super Admin metrics, and full Audit Trail verification', async () => {
    const superClient = clientFor(superToken, orgAId);
    const orgAdminClient = clientFor(orgAAdminToken, orgAId);

    // Scenario 15: History filter by LGA and status
    const historyIkeja = await orgAdminClient.get<{
      items: AttendanceSessionRecord[];
      total: number;
    }>(`/attendance-gps/history?lgaCode=${IKEJA_CODE}&status=CLOCKED_OUT`);
    expect(historyIkeja.data.total).toBeGreaterThanOrEqual(1);
    expect(
      historyIkeja.data.items.every((item) => item.clockInLga === 'Ikeja'),
    ).toBe(true);

    // Scenario 16: Module 006 Export to CSV, XLSX, and PDF
    const waitForExportDone = async (
      exportId: string,
    ): Promise<ExportJobRecord> => {
      const deadline = Date.now() + 10_000;
      await processExportQueueBatch().catch(() => undefined);
      let latest = (
        await orgAdminClient.get<ExportJobRecord>(`/org/exports/${exportId}`)
      ).data;
      while (
        (latest.status === 'QUEUED' || latest.status === 'RUNNING') &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await processExportQueueBatch().catch(() => undefined);
        latest = (
          await orgAdminClient.get<ExportJobRecord>(`/org/exports/${exportId}`)
        ).data;
      }
      return latest;
    };

    for (const fmt of ['csv', 'xlsx', 'pdf'] as const) {
      const exportJob = await orgAdminClient.post<ExportJobRecord>(
        '/org/exports',
        {
          sourceModuleId: 'm2-attendance-gps',
          resourceType: 'attendance_report',
          format: fmt,
          title: `Attendance ${fmt.toUpperCase()} Test Export`,
          filters: { lgaCode: IKEJA_CODE },
        },
      );
      expect(exportJob.data.sourceModuleId).toBe('m2-attendance-gps');

      const completedJob = await waitForExportDone(exportJob.data.id);
      expect(completedJob.status).toBe('COMPLETED');
      expect(completedJob.outputFileId).toBeTruthy();

      const downloaded = await orgAdminClient.downloadBlob(
        `/org/exports/${exportJob.data.id}/download`,
      );
      expect(downloaded.blob.size).toBeGreaterThan(100);
    }

    // Scenario 17: Super Admin platform metrics + Org Admin metrics
    const superOverview =
      await superClient.get<AttendanceGpsOverviewResponse>(
        '/attendance-gps/overview',
      );
    expect(superOverview.data.superAdminDashboard).not.toBeNull();
    expect(
      superOverview.data.superAdminDashboard!.totalClockIns,
    ).toBeGreaterThanOrEqual(2);
    expect(
      superOverview.data.superAdminDashboard!.totalClockOuts,
    ).toBeGreaterThanOrEqual(2);
    expect(superOverview.data.organizationDashboard).not.toBeNull();
    expect(
      superOverview.data.organizationDashboard!.totalEmployees,
    ).toBeGreaterThanOrEqual(3);

    // Scenario 18: Verify critical attendance audit logs in DB
    const orgAudits = await db
      .select({ action: organizationAuditEvents.action })
      .from(organizationAuditEvents)
      .where(eq(organizationAuditEvents.organizationId, orgAId));
    const actions = new Set(orgAudits.map((a) => a.action));

    expect(actions.has('attendance.clock_in')).toBe(true);
    expect(actions.has('attendance.clock_out')).toBe(true);
    expect(actions.has('attendance.clock_out_blocked')).toBe(true);
    expect(actions.has('attendance.lga_mismatch')).toBe(true);
    expect(actions.has('attendance.gps_validation_failed')).toBe(true);
    expect(actions.has('attendance.admin_override')).toBe(true);
    expect(actions.has('attendance.record_modified')).toBe(true);
    expect(actions.has('attendance.lga_assigned')).toBe(true);
    expect(actions.has('attendance.policy_updated')).toBe(true);
    expect(actions.has('attendance.exported')).toBe(true);

    const platformAudits = await db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(eq(auditEvents.actorUserId, superUserId));
    expect(
      platformAudits.some((a) => a.action === 'attendance.lga_boundary_updated'),
    ).toBe(true);
  });
});
