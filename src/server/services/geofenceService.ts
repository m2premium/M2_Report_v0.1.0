import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  lgaBoundaries,
  organizationAttendancePolicies,
  organizationMemberships,
  userLgaAssignments,
  users,
} from '../../db/schema.ts';
import {
  NIGERIA_LGA_ENTRIES,
  NIGERIA_STATES_AND_LGAS,
  findNigeriaLgaByCode,
  findNigeriaLgaByName,
  normalizeNigeriaAdminName,
  type NigeriaLgaEntry,
} from '../../shared/data/nigeriaLgas.ts';
import type {
  GeoJsonMultiPolygonCoordinates,
  GeoJsonPolygonCoordinates,
  LgaBoundaryGeometry,
  LgaBoundarySummary,
  OrganizationAttendancePolicyRecord,
  UserLgaAssignmentRecord,
} from '../../shared/types/attendanceGps.ts';
import type { PlatformRole } from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { auditLogger } from './platformServices.ts';

function isPointOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  const cross = (py - ay) * (bx - ax) - (px - ax) * (by - ay);
  if (Math.abs(cross) > 1e-9) return false;
  const dot = (px - ax) * (bx - ax) + (py - ay) * (by - ay);
  if (dot < -1e-9) return false;
  const lenSq = (bx - ax) ** 2 + (by - ay) ** 2;
  return dot <= lenSq + 1e-9;
}

function isPointInRing(
  lng: number,
  lat: number,
  ring: readonly (readonly [number, number])[],
): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    if (isPointOnSegment(lng, lat, xi, yi, xj, yj)) {
      return true;
    }

    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isPointInSinglePolygon(
  lng: number,
  lat: number,
  rings: GeoJsonPolygonCoordinates,
): boolean {
  if (rings.length === 0 || !isPointInRing(lng, lat, rings[0])) {
    return false;
  }
  // Check interior holes
  for (let h = 1; h < rings.length; h++) {
    if (isPointInRing(lng, lat, rings[h])) {
      return false;
    }
  }
  return true;
}

export function isPointInLgaBoundaryGeometry(
  latitude: number,
  longitude: number,
  geometry: LgaBoundaryGeometry,
  boundingBox?: readonly [number, number, number, number] | null,
): boolean {
  if (boundingBox && boundingBox.length === 4) {
    const [south, north, west, east] = boundingBox;
    if (
      latitude < south - 1e-6 ||
      latitude > north + 1e-6 ||
      longitude < west - 1e-6 ||
      longitude > east + 1e-6
    ) {
      return false;
    }
  }

  if (geometry.type === 'Polygon') {
    return isPointInSinglePolygon(
      longitude,
      latitude,
      geometry.coordinates as GeoJsonPolygonCoordinates,
    );
  }

  const polys = geometry.coordinates as GeoJsonMultiPolygonCoordinates;
  for (const poly of polys) {
    if (isPointInSinglePolygon(longitude, latitude, poly)) {
      return true;
    }
  }
  return false;
}

function normalizeAndValidateRing(
  rawRing: unknown,
): readonly [number, number][] {
  if (!Array.isArray(rawRing) || rawRing.length < 3) {
    throw new ValidationError(
      'Polygon ring must contain at least 3 coordinate vertices.',
    );
  }
  const ring: [number, number][] = [];
  for (const pt of rawRing) {
    if (!Array.isArray(pt) || pt.length < 2) {
      throw new ValidationError(
        'Each GeoJSON coordinate must be [longitude, latitude].',
      );
    }
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (
      !Number.isFinite(lng) ||
      !Number.isFinite(lat) ||
      lng < -180 ||
      lng > 180 ||
      lat < -90 ||
      lat > 90
    ) {
      throw new ValidationError(
        'GeoJSON coordinates contain out-of-range latitude or longitude.',
      );
    }
    ring.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  if (ring.length < 4) {
    throw new ValidationError(
      'Closed GeoJSON polygon ring must have at least 4 coordinate positions.',
    );
  }
  return ring;
}

export function normalizeAndValidateBoundaryGeometry(rawGeometry: unknown): {
  geometry: LgaBoundaryGeometry;
  boundingBox: [number, number, number, number];
  vertexCount: number;
} {
  if (!rawGeometry || typeof rawGeometry !== 'object') {
    throw new ValidationError('Valid GeoJSON Polygon or MultiPolygon geometry is required.');
  }
  const geom = rawGeometry as { type?: unknown; coordinates?: unknown };
  if (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') {
    throw new ValidationError(
      `Boundary geometry must be a Polygon or MultiPolygon (received "${String(geom.type)}"). Single points or circles are not allowed.`,
    );
  }
  if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) {
    throw new ValidationError('Boundary geometry coordinates cannot be empty.');
  }

  let south = 90;
  let north = -90;
  let west = 180;
  let east = -180;
  let vertexCount = 0;

  const trackRing = (ring: readonly (readonly [number, number])[]) => {
    for (const [lng, lat] of ring) {
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (lng < west) west = lng;
      if (lng > east) east = lng;
      vertexCount += 1;
    }
  };

  if (geom.type === 'Polygon') {
    const rings = geom.coordinates.map((r) => normalizeAndValidateRing(r));
    rings.forEach(trackRing);
    return {
      geometry: { type: 'Polygon', coordinates: rings },
      boundingBox: [south, north, west, east],
      vertexCount,
    };
  }

  const polygons = geom.coordinates.map((poly) => {
    if (!Array.isArray(poly) || poly.length === 0) {
      throw new ValidationError('MultiPolygon contains an empty polygon.');
    }
    const rings = poly.map((r) => normalizeAndValidateRing(r));
    rings.forEach(trackRing);
    return rings;
  });

  return {
    geometry: { type: 'MultiPolygon', coordinates: polygons },
    boundingBox: [south, north, west, east],
    vertexCount,
  };
}

function mapBoundarySummary(
  entry: NigeriaLgaEntry,
  row?: typeof lgaBoundaries.$inferSelect,
): LgaBoundarySummary {
  if (!row || row.status !== 'ACTIVE') {
    return {
      lgaCode: entry.lgaCode,
      stateCode: entry.stateCode,
      stateName: entry.stateName,
      lgaName: entry.lgaName,
      hasBoundary: false,
      geometryType: null,
      boundingBox: null,
      sourceName: null,
      boundaryReference: null,
      vertexCount: 0,
      status: 'INCOMPLETE',
      updatedAt: null,
    };
  }

  return {
    lgaCode: row.lgaCode,
    stateCode: row.stateCode,
    stateName: row.stateName,
    lgaName: row.lgaName,
    hasBoundary: true,
    geometryType:
      row.geometryType === 'MultiPolygon' ? 'MultiPolygon' : 'Polygon',
    boundingBox: row.boundingBox,
    sourceName: row.sourceName,
    boundaryReference: row.boundaryReference,
    vertexCount: row.vertexCount,
    status: 'ACTIVE',
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listNigeriaLgaDirectory(filters: {
  stateName?: string;
  search?: string;
  configuredOnly?: boolean;
}): Promise<{
  states: readonly { stateCode: string; stateName: string; lgaCount: number }[];
  lgas: readonly LgaBoundarySummary[];
  configuredCount: number;
  totalNigerianLgaCount: number;
}> {
  const boundaryRows = await db.select().from(lgaBoundaries);
  const byCode = new Map(boundaryRows.map((r) => [r.lgaCode, r]));

  const normStateFilter = filters.stateName?.trim()
    ? normalizeNigeriaAdminName(filters.stateName)
    : null;
  const searchTerm = filters.search?.trim().toLowerCase() || '';

  const summaries: LgaBoundarySummary[] = [];
  for (const entry of NIGERIA_LGA_ENTRIES) {
    if (normStateFilter) {
      if (
        normalizeNigeriaAdminName(entry.stateName) !== normStateFilter &&
        entry.stateCode.toLowerCase() !== normStateFilter
      ) {
        continue;
      }
    }
    if (searchTerm) {
      const matches =
        entry.lgaName.toLowerCase().includes(searchTerm) ||
        entry.stateName.toLowerCase().includes(searchTerm) ||
        entry.lgaCode.toLowerCase().includes(searchTerm);
      if (!matches) continue;
    }

    const row = byCode.get(entry.lgaCode);
    const summary = mapBoundarySummary(entry, row);
    if (filters.configuredOnly && !summary.hasBoundary) {
      continue;
    }
    summaries.push(summary);
  }

  const configuredCount = boundaryRows.filter(
    (b) => b.status === 'ACTIVE',
  ).length;

  return {
    states: NIGERIA_STATES_AND_LGAS.map((s) => ({
      stateCode: s.stateCode,
      stateName: s.stateName,
      lgaCount: s.lgas.length,
    })),
    lgas: summaries,
    configuredCount,
    totalNigerianLgaCount: NIGERIA_LGA_ENTRIES.length,
  };
}

export async function upsertLgaBoundaryRecord(input: {
  lgaCode: string;
  geometry: unknown;
  sourceName: string;
  boundaryReference?: string;
  actorUserId: number;
  requestId?: string;
}): Promise<LgaBoundarySummary> {
  const entry = findNigeriaLgaByCode(input.lgaCode);
  if (!entry) {
    throw new ValidationError(
      `Unknown Nigerian LGA code "${input.lgaCode}". Select a valid LGA from the Nigerian states and LGAs directory.`,
    );
  }

  const normalizedGeom = normalizeAndValidateBoundaryGeometry(input.geometry);
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify(normalizedGeom.geometry))
    .digest('hex')
    .slice(0, 10)
    .toUpperCase();
  const boundaryReference =
    input.boundaryReference?.trim() || `${entry.lgaCode}-${digest}`;
  const now = new Date();

  const [saved] = await db
    .insert(lgaBoundaries)
    .values({
      lgaCode: entry.lgaCode,
      stateCode: entry.stateCode,
      stateName: entry.stateName,
      lgaName: entry.lgaName,
      lgaNormalized: entry.lgaNormalized,
      geometryType: normalizedGeom.geometry.type,
      coordinatesJson: normalizedGeom.geometry.coordinates,
      boundingBox: normalizedGeom.boundingBox,
      vertexCount: normalizedGeom.vertexCount,
      sourceName: input.sourceName.trim(),
      boundaryReference,
      status: 'ACTIVE',
      importedByUserId: input.actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [lgaBoundaries.lgaCode],
      set: {
        geometryType: normalizedGeom.geometry.type,
        coordinatesJson: normalizedGeom.geometry.coordinates,
        boundingBox: normalizedGeom.boundingBox,
        vertexCount: normalizedGeom.vertexCount,
        sourceName: input.sourceName.trim(),
        boundaryReference,
        status: 'ACTIVE',
        importedByUserId: input.actorUserId,
        updatedAt: now,
      },
    })
    .returning();

  await auditLogger
    .record({
      organizationId: null,
      actorUserId: String(input.actorUserId),
      actorRole: 'super_admin',
      action: 'attendance.lga_boundary_updated',
      resourceType: 'lga_boundary',
      resourceId: saved.lgaCode,
      metadata: {
        stateName: saved.stateName,
        lgaName: saved.lgaName,
        geometryType: saved.geometryType,
        vertexCount: saved.vertexCount,
        sourceName: saved.sourceName,
        boundaryReference: saved.boundaryReference,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return mapBoundarySummary(entry, saved);
}

export async function importLgaBoundariesFromGeoJson(input: {
  geoJson: unknown;
  sourceName: string;
  fallbackLgaCode?: string;
  actorUserId: number;
  requestId?: string;
}): Promise<{
  importedCount: number;
  skippedCount: number;
  imported: readonly LgaBoundarySummary[];
  skippedReasons: readonly string[];
}> {
  if (!input.geoJson || typeof input.geoJson !== 'object') {
    throw new ValidationError('Invalid GeoJSON payload.');
  }

  const root = input.geoJson as {
    type?: unknown;
    features?: unknown;
    geometry?: unknown;
    properties?: Record<string, unknown>;
  };

  let features: Array<{
    geometry: unknown;
    properties: Record<string, unknown>;
  }> = [];

  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) {
    features = root.features
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map((f) => ({
        geometry: f.geometry,
        properties:
          f.properties && typeof f.properties === 'object'
            ? (f.properties as Record<string, unknown>)
            : {},
      }));
  } else if (root.type === 'Feature' && root.geometry) {
    features = [
      {
        geometry: root.geometry,
        properties: root.properties ?? {},
      },
    ];
  } else if (root.type === 'Polygon' || root.type === 'MultiPolygon') {
    features = [
      {
        geometry: root,
        properties: {},
      },
    ];
  } else {
    throw new ValidationError(
      'GeoJSON must be a FeatureCollection, Feature, Polygon, or MultiPolygon.',
    );
  }

  if (features.length === 0) {
    throw new ValidationError('No GeoJSON features found to import.');
  }

  const imported: LgaBoundarySummary[] = [];
  const skippedReasons: string[] = [];

  for (let idx = 0; idx < features.length; idx++) {
    const feat = features[idx];
    const props = feat.properties;
    const rawCode =
      (props.lgaCode as string | undefined) ||
      (props.lga_code as string | undefined) ||
      (features.length === 1 ? input.fallbackLgaCode : undefined);

    const rawState =
      (props.stateName as string | undefined) ||
      (props.state_name as string | undefined) ||
      (props.ADM1_NAME as string | undefined) ||
      (props.shape1 as string | undefined) ||
      (props.state as string | undefined) ||
      null;

    const rawLga =
      (props.lgaName as string | undefined) ||
      (props.lga_name as string | undefined) ||
      (props.ADM2_NAME as string | undefined) ||
      (props.shapeName as string | undefined) ||
      (props.name as string | undefined) ||
      (props.lga as string | undefined) ||
      '';

    const matched = rawCode
      ? findNigeriaLgaByCode(rawCode)
      : rawLga
        ? findNigeriaLgaByName(rawState, rawLga)
        : undefined;

    if (!matched) {
      skippedReasons.push(
        `Feature #${idx + 1} (${rawLga || rawCode || 'unnamed'}) could not be matched to an official Nigerian LGA.`,
      );
      continue;
    }

    try {
      const saved = await upsertLgaBoundaryRecord({
        lgaCode: matched.lgaCode,
        geometry: feat.geometry,
        sourceName: input.sourceName,
        boundaryReference:
          typeof props.boundaryReference === 'string'
            ? props.boundaryReference
            : typeof props.shapeID === 'string'
              ? props.shapeID
              : undefined,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
      });
      imported.push(saved);
    } catch (err) {
      skippedReasons.push(
        `Feature #${idx + 1} (${matched.lgaName}): ${err instanceof Error ? err.message : 'Invalid geometry'}`,
      );
    }
  }

  if (imported.length === 0) {
    throw new ValidationError(
      skippedReasons[0] ?? 'No valid LGA boundaries were imported.',
    );
  }

  return {
    importedCount: imported.length,
    skippedCount: skippedReasons.length,
    imported,
    skippedReasons,
  };
}

export async function syncLgaBoundaryFromNominatim(input: {
  lgaCode: string;
  actorUserId: number;
  requestId?: string;
}): Promise<LgaBoundarySummary> {
  const entry = findNigeriaLgaByCode(input.lgaCode);
  if (!entry) {
    throw new ValidationError(`Unknown Nigerian LGA code "${input.lgaCode}".`);
  }

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', `${entry.lgaName}, ${entry.stateName}, Nigeria`);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('polygon_geojson', '1');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '5');

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'User-Agent': 'M2ReportAttendanceGeofence/1.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(7000),
  }).catch(() => null);

  if (!response || !response.ok) {
    throw new ValidationError(
      `Authoritative polygon boundary lookup for ${entry.lgaName}, ${entry.stateName} could not be reached. Upload an authoritative GeoJSON boundary directly.`,
    );
  }

  const candidates = (await response.json()) as Array<{
    osm_type?: string;
    osm_id?: number;
    category?: string;
    type?: string;
    geojson?: { type?: string; coordinates?: unknown };
  }>;

  const polygonCandidate = candidates.find(
    (c) =>
      c.geojson &&
      (c.geojson.type === 'Polygon' || c.geojson.type === 'MultiPolygon'),
  );

  if (!polygonCandidate?.geojson) {
    throw new ValidationError(
      `Geofencing configuration incomplete: OpenStreetMap did not return an administrative Polygon or MultiPolygon for ${entry.lgaName}, ${entry.stateName}. Upload authoritative Nigerian LGA GeoJSON boundary data instead.`,
    );
  }

  const ref = polygonCandidate.osm_id
    ? `OSM-${polygonCandidate.osm_type ?? 'relation'}-${polygonCandidate.osm_id}`
    : undefined;

  return upsertLgaBoundaryRecord({
    lgaCode: entry.lgaCode,
    geometry: polygonCandidate.geojson,
    sourceName: 'OpenStreetMap Administrative Boundary',
    boundaryReference: ref,
    actorUserId: input.actorUserId,
    requestId: input.requestId,
  });
}

export async function getOrganizationAttendancePolicy(
  organizationId: number,
): Promise<OrganizationAttendancePolicyRecord> {
  const [row] = await db
    .select()
    .from(organizationAttendancePolicies)
    .where(eq(organizationAttendancePolicies.organizationId, organizationId))
    .limit(1);

  if (!row) {
    return {
      organizationId: String(organizationId),
      defaultLgaCode: null,
      defaultStateName: null,
      defaultLgaName: null,
      maxGpsAccuracyMeters: 150,
      expectedClockInTime: null,
      maxSpeedKmh: 250,
      requireExplicitConsent: true,
      updatedAt: null,
    };
  }

  return {
    organizationId: String(row.organizationId),
    defaultLgaCode: row.defaultLgaCode ?? null,
    defaultStateName: row.defaultStateName ?? null,
    defaultLgaName: row.defaultLgaName ?? null,
    maxGpsAccuracyMeters: row.maxGpsAccuracyMeters,
    expectedClockInTime: row.expectedClockInTime ?? null,
    maxSpeedKmh: row.maxSpeedKmh,
    requireExplicitConsent: row.requireExplicitConsent,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function updateOrganizationAttendancePolicy(input: {
  organizationId: number;
  defaultLgaCode?: string | null;
  maxGpsAccuracyMeters?: number;
  expectedClockInTime?: string | null;
  maxSpeedKmh?: number;
  requireExplicitConsent?: boolean;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<OrganizationAttendancePolicyRecord> {
  if (input.actorRole !== 'super_admin' && input.actorRole !== 'org_admin') {
    throw new AuthorizationError(
      'Administrator permissions are required to update attendance geofencing policies.',
    );
  }

  const existing = await getOrganizationAttendancePolicy(input.organizationId);
  let defaultLgaCode = existing.defaultLgaCode;
  let defaultStateName = existing.defaultStateName;
  let defaultLgaName = existing.defaultLgaName;

  if (input.defaultLgaCode !== undefined) {
    if (!input.defaultLgaCode) {
      defaultLgaCode = null;
      defaultStateName = null;
      defaultLgaName = null;
    } else {
      const found = findNigeriaLgaByCode(input.defaultLgaCode);
      if (!found) {
        throw new ValidationError(
          `Unknown Nigerian LGA code "${input.defaultLgaCode}".`,
        );
      }
      defaultLgaCode = found.lgaCode;
      defaultStateName = found.stateName;
      defaultLgaName = found.lgaName;
    }
  }

  const maxGpsAccuracyMeters =
    input.maxGpsAccuracyMeters ?? existing.maxGpsAccuracyMeters;
  if (
    !Number.isInteger(maxGpsAccuracyMeters) ||
    maxGpsAccuracyMeters < 10 ||
    maxGpsAccuracyMeters > 1000
  ) {
    throw new ValidationError(
      'Maximum GPS accuracy threshold must be between 10 and 1000 meters.',
    );
  }

  let expectedClockInTime = existing.expectedClockInTime;
  if (input.expectedClockInTime !== undefined) {
    if (!input.expectedClockInTime) {
      expectedClockInTime = null;
    } else {
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(input.expectedClockInTime.trim())) {
        throw new ValidationError(
          'Expected Clock-In time must be in 24-hour HH:mm format (e.g. 08:00).',
        );
      }
      expectedClockInTime = input.expectedClockInTime.trim();
    }
  }

  const maxSpeedKmh = input.maxSpeedKmh ?? existing.maxSpeedKmh;
  if (!Number.isInteger(maxSpeedKmh) || maxSpeedKmh < 50 || maxSpeedKmh > 1000) {
    throw new ValidationError(
      'Maximum travel speed threshold must be between 50 and 1000 km/h.',
    );
  }

  const requireExplicitConsent =
    input.requireExplicitConsent ?? existing.requireExplicitConsent;
  const now = new Date();

  await db
    .insert(organizationAttendancePolicies)
    .values({
      organizationId: input.organizationId,
      defaultLgaCode,
      defaultStateName,
      defaultLgaName,
      maxGpsAccuracyMeters,
      expectedClockInTime,
      maxSpeedKmh,
      requireExplicitConsent,
      updatedByUserId: input.actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [organizationAttendancePolicies.organizationId],
      set: {
        defaultLgaCode,
        defaultStateName,
        defaultLgaName,
        maxGpsAccuracyMeters,
        expectedClockInTime,
        maxSpeedKmh,
        requireExplicitConsent,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      },
    });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'attendance.policy_updated',
    result: 'success',
    targetType: 'organization_attendance_policy',
    targetId: String(input.organizationId),
    details: {
      defaultLgaCode,
      defaultLgaName,
      maxGpsAccuracyMeters,
      expectedClockInTime,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return getOrganizationAttendancePolicy(input.organizationId);
}

export async function assignUserWorkLga(input: {
  organizationId: number;
  targetUserId: number;
  lgaCode: string;
  notes?: string | null;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<UserLgaAssignmentRecord> {
  if (input.actorRole !== 'super_admin' && input.actorRole !== 'org_admin') {
    throw new AuthorizationError(
      'Administrator permissions are required to assign user work LGAs.',
    );
  }

  const entry = findNigeriaLgaByCode(input.lgaCode);
  if (!entry) {
    throw new ValidationError(`Unknown Nigerian LGA code "${input.lgaCode}".`);
  }

  const [membership] = await db
    .select()
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.userId, input.targetUserId),
      ),
    )
    .limit(1);

  if (!membership) {
    throw new NotFoundError(
      'Target user is not a member of this organization.',
    );
  }

  const [targetUser] = await db
    .select()
    .from(users)
    .where(eq(users.id, input.targetUserId))
    .limit(1);

  if (!targetUser) {
    throw new NotFoundError('Target user was not found.');
  }

  const now = new Date();
  const [saved] = await db
    .insert(userLgaAssignments)
    .values({
      organizationId: input.organizationId,
      userId: input.targetUserId,
      lgaCode: entry.lgaCode,
      stateName: entry.stateName,
      lgaName: entry.lgaName,
      notes: input.notes?.trim() || null,
      assignedByUserId: input.actorUserId,
      assignedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [userLgaAssignments.organizationId, userLgaAssignments.userId],
      set: {
        lgaCode: entry.lgaCode,
        stateName: entry.stateName,
        lgaName: entry.lgaName,
        notes: input.notes?.trim() || null,
        assignedByUserId: input.actorUserId,
        assignedAt: now,
        updatedAt: now,
      },
    })
    .returning();

  const [boundary] = await db
    .select()
    .from(lgaBoundaries)
    .where(
      and(
        eq(lgaBoundaries.lgaCode, entry.lgaCode),
        eq(lgaBoundaries.status, 'ACTIVE'),
      ),
    )
    .limit(1);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'attendance.lga_assigned',
    result: 'success',
    targetType: 'user_lga_assignment',
    targetId: String(input.targetUserId),
    details: {
      lgaCode: entry.lgaCode,
      stateName: entry.stateName,
      lgaName: entry.lgaName,
      boundaryConfigured: Boolean(boundary),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    id: String(saved.id),
    organizationId: String(saved.organizationId),
    userId: String(saved.userId),
    userDisplayName: targetUser.displayName ?? null,
    userEmail: targetUser.email,
    userAssignedUid: targetUser.assignedUid ?? null,
    lgaCode: saved.lgaCode,
    stateName: saved.stateName,
    lgaName: saved.lgaName,
    source: 'user_assignment',
    boundaryConfigured: Boolean(boundary),
    boundaryReference: boundary?.boundaryReference ?? null,
    assignedAt: saved.assignedAt.toISOString(),
    notes: saved.notes ?? null,
  };
}

export async function listOrganizationLgaAssignments(
  organizationId: number,
): Promise<UserLgaAssignmentRecord[]> {
  const policy = await getOrganizationAttendancePolicy(organizationId);
  const memberRows = await db
    .select({
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      assignedUid: users.assignedUid,
      membershipStatus: organizationMemberships.status,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .where(eq(organizationMemberships.organizationId, organizationId))
    .orderBy(desc(organizationMemberships.createdAt));

  const assignmentRows = await db
    .select()
    .from(userLgaAssignments)
    .where(eq(userLgaAssignments.organizationId, organizationId));

  const boundaryRows = await db
    .select()
    .from(lgaBoundaries)
    .where(eq(lgaBoundaries.status, 'ACTIVE'));

  const assignMap = new Map(assignmentRows.map((a) => [a.userId, a]));
  const boundaryMap = new Map(boundaryRows.map((b) => [b.lgaCode, b]));

  const records: UserLgaAssignmentRecord[] = [];
  for (const m of memberRows) {
    const explicit = assignMap.get(m.userId);
    const lgaCode = explicit?.lgaCode ?? policy.defaultLgaCode;
    const stateName = explicit?.stateName ?? policy.defaultStateName;
    const lgaName = explicit?.lgaName ?? policy.defaultLgaName;
    if (!lgaCode || !stateName || !lgaName) {
      continue;
    }
    const boundary = boundaryMap.get(lgaCode);
    records.push({
      id: explicit ? String(explicit.id) : undefined,
      organizationId: String(organizationId),
      userId: String(m.userId),
      userDisplayName: m.displayName ?? null,
      userEmail: m.email,
      userAssignedUid: m.assignedUid ?? null,
      lgaCode,
      stateName,
      lgaName,
      source: explicit ? 'user_assignment' : 'organization_default',
      boundaryConfigured: Boolean(boundary),
      boundaryReference: boundary?.boundaryReference ?? null,
      assignedAt: explicit ? explicit.assignedAt.toISOString() : null,
      notes: explicit?.notes ?? null,
    });
  }

  return records;
}

export async function resolveAuthorizedLgaAndBoundaryForUser(input: {
  organizationId: number;
  userId: number;
}): Promise<{
  policy: OrganizationAttendancePolicyRecord;
  assignment: UserLgaAssignmentRecord | null;
  boundary: typeof lgaBoundaries.$inferSelect | null;
  geofenceReady: boolean;
  geofenceStatusMessage: string;
}> {
  const policy = await getOrganizationAttendancePolicy(input.organizationId);

  const [explicitRow] = await db
    .select()
    .from(userLgaAssignments)
    .where(
      and(
        eq(userLgaAssignments.organizationId, input.organizationId),
        eq(userLgaAssignments.userId, input.userId),
      ),
    )
    .limit(1);

  const [userRow] = await db
    .select()
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);

  const lgaCode = explicitRow?.lgaCode ?? policy.defaultLgaCode;
  const stateName = explicitRow?.stateName ?? policy.defaultStateName;
  const lgaName = explicitRow?.lgaName ?? policy.defaultLgaName;

  if (!lgaCode || !stateName || !lgaName) {
    return {
      policy,
      assignment: null,
      boundary: null,
      geofenceReady: false,
      geofenceStatusMessage:
        'Geofencing configuration is incomplete: no work LGA has been assigned to your account or organization yet. Contact your Organization Admin or Super Admin.',
    };
  }

  const [boundary] = await db
    .select()
    .from(lgaBoundaries)
    .where(
      and(
        eq(lgaBoundaries.lgaCode, lgaCode),
        eq(lgaBoundaries.status, 'ACTIVE'),
      ),
    )
    .limit(1);

  const assignment: UserLgaAssignmentRecord = {
    id: explicitRow ? String(explicitRow.id) : undefined,
    organizationId: String(input.organizationId),
    userId: String(input.userId),
    userDisplayName: userRow?.displayName ?? null,
    userEmail: userRow?.email ?? null,
    userAssignedUid: userRow?.assignedUid ?? null,
    lgaCode,
    stateName,
    lgaName,
    source: explicitRow ? 'user_assignment' : 'organization_default',
    boundaryConfigured: Boolean(boundary),
    boundaryReference: boundary?.boundaryReference ?? null,
    assignedAt: explicitRow ? explicitRow.assignedAt.toISOString() : null,
    notes: explicitRow?.notes ?? null,
  };

  if (!boundary) {
    return {
      policy,
      assignment,
      boundary: null,
      geofenceReady: false,
      geofenceStatusMessage: `Geofencing configuration is incomplete: authoritative polygon boundary data is unavailable for ${lgaName}, ${stateName} (${lgaCode}). A Super Admin must import or sync the authoritative LGA boundary dataset before Clock In.`,
    };
  }

  return {
    policy,
    assignment,
    boundary,
    geofenceReady: true,
    geofenceStatusMessage: `Authoritative LGA boundary active for ${lgaName}, ${stateName} (${boundary.sourceName}).`,
  };
}

export async function getBoundaryByLgaCode(
  lgaCode: string,
): Promise<typeof lgaBoundaries.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(lgaBoundaries)
    .where(
      and(
        eq(lgaBoundaries.lgaCode, lgaCode),
        eq(lgaBoundaries.status, 'ACTIVE'),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function findMatchingBoundaryForCoordinates(
  latitude: number,
  longitude: number,
): Promise<typeof lgaBoundaries.$inferSelect | null> {
  const rows = await db
    .select()
    .from(lgaBoundaries)
    .where(eq(lgaBoundaries.status, 'ACTIVE'));

  for (const row of rows) {
    const geom: LgaBoundaryGeometry = {
      type: row.geometryType === 'MultiPolygon' ? 'MultiPolygon' : 'Polygon',
      coordinates: row.coordinatesJson,
    };
    if (
      isPointInLgaBoundaryGeometry(latitude, longitude, geom, row.boundingBox)
    ) {
      return row;
    }
  }
  return null;
}
