import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  organizationMemberships,
  organizationSettings,
  organizations,
  users,
} from './schema.ts';
import {
  computeAuditEventHash,
  redactSensitiveData,
} from '../server/services/securityUtils.ts';
import {
  OFFICIAL_ONBOARDING_INITIAL_DAYS,
  addCalendarDaysUtc,
} from '../shared/config/subscriptionTiers.ts';
import type { AuditEventInput, AuditEventRecord, PaginatedResult } from '../shared/types/common.ts';
import type {
  Organization,
  OrganizationMemberRole,
  OrganizationMembership,
  OrganizationStatus,
  OrganizationType,
  PlatformRole,
  SubscriptionTier,
  SubscriptionVerificationStatus,
} from '../shared/types/tenant.ts';

function normalizePlatformRole(value: string): PlatformRole {
  if (value === 'super_admin' || value === 'org_admin' || value === 'org_user') {
    return value;
  }
  return 'org_user';
}

function normalizeMemberRole(value: string): OrganizationMemberRole {
  return value === 'org_admin' ? 'org_admin' : 'org_user';
}

export function normalizeOrganizationStatus(value: string): OrganizationStatus {
  const upper = value.trim().toUpperCase();
  if (
    upper === 'PENDING' ||
    upper === 'ACTIVE' ||
    upper === 'SUSPENDED' ||
    upper === 'INACTIVE' ||
    upper === 'CLOSED'
  ) {
    return upper;
  }
  return 'PENDING';
}

export function normalizeOrganizationType(value: string): OrganizationType {
  const lower = value.trim().toLowerCase();
  if (
    lower === 'enterprise' ||
    lower === 'government' ||
    lower === 'ngo' ||
    lower === 'healthcare' ||
    lower === 'education' ||
    lower === 'research' ||
    lower === 'other'
  ) {
    return lower;
  }
  return 'enterprise';
}

export function mapOrganizationRow(
  row: typeof organizations.$inferSelect,
): Organization {
  return {
    id: String(row.id),
    code: row.code,
    orgPrefix: row.orgPrefix ?? null,
    orgUid: row.orgUid ?? null,
    slug: row.slug,
    name: row.name,
    contactEmail: row.contactEmail ?? null,
    contactPhone: row.contactPhone ?? null,
    address: row.address ?? null,
    country: row.country ?? null,
    stateName: row.stateName ?? null,
    lgaName: row.lgaName ?? null,
    assignedWorkLgaCode: row.assignedWorkLgaCode ?? null,
    assignedWorkStateName: row.assignedWorkStateName ?? null,
    assignedWorkLgaName: row.assignedWorkLgaName ?? null,
    geofenceConfigured: Boolean(row.geofenceConfigured),
    organizationType: normalizeOrganizationType(row.organizationType),
    registeredAt: row.registeredAt.toISOString(),
    firstLoginCompletedAt: row.firstLoginCompletedAt
      ? row.firstLoginCompletedAt.toISOString()
      : null,
    status: normalizeOrganizationStatus(row.status),
    subscriptionReference: row.subscriptionReference ?? null,
    subscriptionTier: (row.subscriptionTier as SubscriptionTier) || 'foundation',
    subscriptionStatus:
      (row.subscriptionStatus as SubscriptionVerificationStatus) || 'unverified',
    seatLimit: row.seatLimit,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    deletionReason: row.deletionReason ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function upsertAuthenticatedUser(input: {
  uid: string;
  email: string;
  displayName: string | null;
  bootstrapSuperAdminEmail?: string;
}) {
  try {
    const normalizedEmail = input.email.trim().toLowerCase();
    const isLockedSuper = normalizedEmail === 'm2premium.bus@gmail.com';
    const isTestSuper =
      process.env.VITEST === 'true' &&
      normalizedEmail.endsWith('@m2test.local');

    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, input.uid))
      .limit(1);

    const existingRole = existing[0]?.platformRole;
    const resolvedRole: PlatformRole = isLockedSuper
      ? 'super_admin'
      : existingRole === 'super_admin' && !isTestSuper
        ? 'org_user'
        : normalizePlatformRole(existingRole ?? 'org_user');

    const result = await db
      .insert(users)
      .values({
        uid: input.uid,
        email: normalizedEmail,
        displayName: input.displayName,
        platformRole: resolvedRole,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: normalizedEmail,
          displayName: input.displayName,
          platformRole: resolvedRole,
          updatedAt: new Date(),
        },
      })
      .returning();

    return {
      id: result[0].id,
      uid: result[0].uid,
      email: result[0].email,
      displayName: result[0].displayName,
      platformRole: normalizePlatformRole(result[0].platformRole),
      accountStatus:
        result[0].accountStatus === 'locked' ||
        result[0].accountStatus === 'suspended' ||
        result[0].accountStatus === 'disabled'
          ? result[0].accountStatus
          : ('active' as const),
    };
  } catch (error) {
    throw new Error('Failed to synchronize authenticated user profile.', {
      cause: error,
    });
  }
}

export async function getUserMemberships(
  userId: number,
): Promise<OrganizationMembership[]> {
  try {
    const rows = await db
      .select({
        membership: organizationMemberships,
        org: organizations,
      })
      .from(organizationMemberships)
      .innerJoin(
        organizations,
        eq(organizationMemberships.organizationId, organizations.id),
      )
      .where(
        and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'active'),
          isNull(organizations.deletedAt),
        ),
      )
      .orderBy(desc(organizationMemberships.createdAt));

    return rows.map(({ membership, org }) => ({
      id: String(membership.id),
      organizationId: String(org.id),
      organizationCode: org.code,
      organizationUid: org.orgUid ?? null,
      organizationName: org.name,
      organizationSlug: org.slug,
      organizationStatus: normalizeOrganizationStatus(org.status),
      firstLoginCompletedAt: org.firstLoginCompletedAt
        ? org.firstLoginCompletedAt.toISOString()
        : null,
      userId: String(membership.userId),
      role: normalizeMemberRole(membership.role),
      status: 'active',
      createdAt: membership.createdAt.toISOString(),
    }));
  } catch (error) {
    throw new Error('Failed to load organization memberships.', { cause: error });
  }
}

export async function getOrganizationByIdForUser(input: {
  organizationId: number;
  userId: number;
  platformRole: PlatformRole;
}) {
  try {
    const orgRows = await db
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.id, input.organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);

    const org = orgRows[0];
    if (!org) {
      return null;
    }

    const membershipRows = await db
      .select()
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          eq(organizationMemberships.userId, input.userId),
          eq(organizationMemberships.status, 'active'),
        ),
      )
      .limit(1);

    const membership = membershipRows[0] ?? null;
    if (!membership && input.platformRole !== 'super_admin') {
      return { organization: mapOrganizationRow(org), membership: null, authorized: false as const };
    }

    return {
      organization: mapOrganizationRow(org),
      membership: membership ? normalizeMemberRole(membership.role) : null,
      authorized: true as const,
    };
  } catch (error) {
    throw new Error('Failed to verify organization access.', { cause: error });
  }
}

export async function createOrganizationWithAdmin(input: {
  name: string;
  slug: string;
  code?: string;
  creatorUserId: number;
  creatorCurrentPlatformRole: PlatformRole;
}): Promise<Organization> {
  try {
    const derivedCode = (
      input.code ??
      `ORG-${input.slug.replace(/[^a-zA-Z0-9]+/g, '-').toUpperCase()}`
    ).slice(0, 32);

    const created = await db.transaction(async (tx) => {
      const createdAt = new Date();
      const onboardingDeadline = addCalendarDaysUtc(
        createdAt,
        OFFICIAL_ONBOARDING_INITIAL_DAYS,
      );
      const insertedOrg = await tx
        .insert(organizations)
        .values({
          code: derivedCode,
          name: input.name,
          slug: input.slug,
          status: 'ACTIVE',
          subscriptionTier: 'foundation',
          subscriptionStatus: 'unverified', // Never auto-activate paid subscriptions without verified payment evidence
          organizationCreatedAt: createdAt,
          subscriptionCompletionDeadline: onboardingDeadline,
          restrictedNotificationStartAt: onboardingDeadline,
          onboardingSubscriptionStatus: 'PENDING_SUBSCRIPTION',
          seatLimit: 10,
          primaryAdminUserId: input.creatorUserId,
        })
        .returning();

      const org = insertedOrg[0];

      await tx.insert(organizationSettings).values({
        organizationId: org.id,
        updatedByUserId: input.creatorUserId,
      });

      await tx.insert(organizationMemberships).values({
        organizationId: org.id,
        userId: input.creatorUserId,
        role: 'org_admin',
        status: 'active',
      });

      if (input.creatorCurrentPlatformRole === 'org_user') {
        await tx
          .update(users)
          .set({ platformRole: 'org_admin', updatedAt: new Date() })
          .where(eq(users.id, input.creatorUserId));
      }

      return org;
    });

    return mapOrganizationRow(created);
  } catch (error) {
    throw new Error('Failed to create organization workspace.', { cause: error });
  }
}

export async function listOrganizationsPaginated(input: {
  page: number;
  limit: number;
  userId: number;
  platformRole: PlatformRole;
}): Promise<PaginatedResult<Organization>> {
  try {
    const offset = (input.page - 1) * input.limit;

    if (input.platformRole === 'super_admin') {
      const [totalRow] = await db
        .select({ total: count() })
        .from(organizations)
        .where(isNull(organizations.deletedAt));
      const total = Number(totalRow?.total ?? 0);

      const rows = await db
        .select()
        .from(organizations)
        .where(isNull(organizations.deletedAt))
        .orderBy(desc(organizations.createdAt))
        .limit(input.limit)
        .offset(offset);

      const totalPages = Math.max(1, Math.ceil(total / input.limit));
      return {
        items: rows.map(mapOrganizationRow),
        page: input.page,
        limit: input.limit,
        total,
        totalPages,
        hasNextPage: input.page < totalPages,
        hasPreviousPage: input.page > 1,
      };
    }

    const [totalRow] = await db
      .select({ total: count() })
      .from(organizationMemberships)
      .innerJoin(
        organizations,
        eq(organizationMemberships.organizationId, organizations.id),
      )
      .where(
        and(
          eq(organizationMemberships.userId, input.userId),
          eq(organizationMemberships.status, 'active'),
          isNull(organizations.deletedAt),
        ),
      );
    const total = Number(totalRow?.total ?? 0);

    const rows = await db
      .select({ org: organizations })
      .from(organizationMemberships)
      .innerJoin(
        organizations,
        eq(organizationMemberships.organizationId, organizations.id),
      )
      .where(
        and(
          eq(organizationMemberships.userId, input.userId),
          eq(organizationMemberships.status, 'active'),
          isNull(organizations.deletedAt),
        ),
      )
      .orderBy(desc(organizations.createdAt))
      .limit(input.limit)
      .offset(offset);

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items: rows.map((r) => mapOrganizationRow(r.org)),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to retrieve organizations.', { cause: error });
  }
}

export async function recordAuditEvent(
  input: AuditEventInput,
): Promise<AuditEventRecord> {
  try {
    const rawOrgId = input.organizationId ? Number(input.organizationId) : null;
    const orgIdNum =
      rawOrgId !== null && Number.isFinite(rawOrgId) ? rawOrgId : null;
    const rawActorId = input.actorUserId ? Number(input.actorUserId) : null;
    const actorIdNum =
      rawActorId !== null && Number.isFinite(rawActorId) ? rawActorId : null;
    const safeMetadata = redactSensitiveData(input.metadata ?? {});
    const createdAt = new Date();

    const row = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('m2_audit_chain_global'))`,
      );
      const [latest] = await tx
        .select({ eventHash: auditEvents.eventHash })
        .from(auditEvents)
        .orderBy(desc(auditEvents.id))
        .limit(1);

      const previousHash = latest?.eventHash ?? null;
      const eventHash = computeAuditEventHash({
        previousHash,
        organizationId: orgIdNum,
        actorUserId: actorIdNum,
        actorRole: input.actorRole,
        action: input.action,
        targetType: input.resourceType,
        targetId: input.resourceId ?? null,
        details: safeMetadata,
        createdAtIso: createdAt.toISOString(),
      });

      const inserted = await tx
        .insert(auditEvents)
        .values({
          organizationId: orgIdNum,
          actorUserId: actorIdNum,
          actorRole: input.actorRole,
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId ?? null,
          metadata: safeMetadata,
          requestId: input.requestId ?? null,
          ipSummary: input.ipSummary ?? null,
          deviceSummary: input.deviceSummary ?? null,
          previousHash,
          eventHash,
          createdAt,
        })
        .returning();

      return inserted[0];
    });

    return {
      id: String(row.id),
      organizationId: row.organizationId ? String(row.organizationId) : null,
      actorUserId: row.actorUserId ? String(row.actorUserId) : null,
      actorRole: row.actorRole,
      action: row.action as AuditEventInput['action'],
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      metadata: row.metadata ?? {},
      requestId: row.requestId ?? undefined,
      ipSummary: row.ipSummary ?? null,
      deviceSummary: row.deviceSummary ?? null,
      previousHash: row.previousHash ?? null,
      eventHash: row.eventHash ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  } catch (error) {
    throw new Error('Failed to record audit event.', { cause: error });
  }
}

export async function listAuditEventsPaginated(input: {
  page: number;
  limit: number;
  organizationId: number | null;
}): Promise<PaginatedResult<AuditEventRecord>> {
  try {
    const offset = (input.page - 1) * input.limit;

    const whereClause =
      input.organizationId !== null
        ? eq(auditEvents.organizationId, input.organizationId)
        : undefined;

    const [totalRow] = whereClause
      ? await db.select({ total: count() }).from(auditEvents).where(whereClause)
      : await db.select({ total: count() }).from(auditEvents);

    const total = Number(totalRow?.total ?? 0);

    const rows = whereClause
      ? await db
          .select()
          .from(auditEvents)
          .where(whereClause)
          .orderBy(desc(auditEvents.createdAt))
          .limit(input.limit)
          .offset(offset)
      : await db
          .select()
          .from(auditEvents)
          .orderBy(desc(auditEvents.createdAt))
          .limit(input.limit)
          .offset(offset);

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items: rows.map((row) => ({
        id: String(row.id),
        organizationId: row.organizationId ? String(row.organizationId) : null,
        actorUserId: row.actorUserId ? String(row.actorUserId) : null,
        actorRole: row.actorRole,
        action: row.action as AuditEventInput['action'],
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        metadata: redactSensitiveData(row.metadata ?? {}),
        requestId: row.requestId ?? undefined,
        ipSummary: row.ipSummary ?? null,
        deviceSummary: row.deviceSummary ?? null,
        previousHash: row.previousHash ?? null,
        eventHash: row.eventHash ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to retrieve audit events.', { cause: error });
  }
}
