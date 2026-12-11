import { and, count, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  organizationMemberships,
  organizationSettings,
  organizations,
  users,
} from './schema.ts';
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
    organizationType: normalizeOrganizationType(row.organizationType),
    registeredAt: row.registeredAt.toISOString(),
    status: normalizeOrganizationStatus(row.status),
    subscriptionReference: row.subscriptionReference ?? null,
    subscriptionTier: (row.subscriptionTier as SubscriptionTier) || 'foundation',
    subscriptionStatus:
      (row.subscriptionStatus as SubscriptionVerificationStatus) || 'unverified',
    seatLimit: row.seatLimit,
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
    const shouldBootstrapSuperAdmin =
      Boolean(input.bootstrapSuperAdminEmail) &&
      normalizedEmail === input.bootstrapSuperAdminEmail?.trim().toLowerCase();

    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, input.uid))
      .limit(1);

    const existingRole = existing[0]?.platformRole;
    const resolvedRole: PlatformRole = shouldBootstrapSuperAdmin
      ? 'super_admin'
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
        ),
      )
      .orderBy(desc(organizationMemberships.createdAt));

    return rows.map(({ membership, org }) => ({
      id: String(membership.id),
      organizationId: String(org.id),
      organizationCode: org.code,
      organizationName: org.name,
      organizationSlug: org.slug,
      organizationStatus: normalizeOrganizationStatus(org.status),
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
      .where(eq(organizations.id, input.organizationId))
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
      const insertedOrg = await tx
        .insert(organizations)
        .values({
          code: derivedCode,
          name: input.name,
          slug: input.slug,
          status: 'ACTIVE',
          subscriptionTier: 'foundation',
          subscriptionStatus: 'unverified', // Never auto-activate paid subscriptions without verified payment evidence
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
        .from(organizations);
      const total = Number(totalRow?.total ?? 0);

      const rows = await db
        .select()
        .from(organizations)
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
      .where(
        and(
          eq(organizationMemberships.userId, input.userId),
          eq(organizationMemberships.status, 'active'),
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
    const orgIdNum = input.organizationId ? Number(input.organizationId) : null;
    const actorIdNum = input.actorUserId ? Number(input.actorUserId) : null;

    const inserted = await db
      .insert(auditEvents)
      .values({
        organizationId:
          orgIdNum !== null && Number.isFinite(orgIdNum) ? orgIdNum : null,
        actorUserId:
          actorIdNum !== null && Number.isFinite(actorIdNum) ? actorIdNum : null,
        actorRole: input.actorRole,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        metadata: input.metadata ?? {},
        requestId: input.requestId ?? null,
      })
      .returning();

    const row = inserted[0];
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
        metadata: row.metadata ?? {},
        requestId: row.requestId ?? undefined,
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
