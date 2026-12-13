import crypto from 'node:crypto';
import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { db } from './index.ts';
import {
  mapOrganizationRow,
  normalizeOrganizationStatus,
} from './repositories.ts';
import {
  auditEvents,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizations,
  roleDefinitions,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
} from './schema.ts';
import {
  generateOpaqueToken,
  generateTemporaryPassword,
  hashPassword,
  hashToken,
  validatePasswordStrength,
} from '../server/auth/password.ts';
import { getServerEnv } from '../server/config/env.ts';
import { ValidationError } from '../server/errors/AppError.ts';
import {
  allocateNextMemberUidTx,
  deriveOrgPrefixFromCode,
  reserveOrganizationUidTx,
  updateOrganizationPrefixTx,
} from '../server/services/uidService.ts';
import type {
  AuditResultStatus,
  ExportFormat,
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../shared/types/common.ts';
import {
  ALL_GRANULAR_PERMISSIONS,
  type AccountStatus,
  type Organization,
  type OrganizationAdminSummary,
  type OrganizationDashboardData,
  type OrganizationMemberRecord,
  type OrganizationMemberRole,
  type OrganizationProfileDetails,
  type OrganizationSettings,
  type OrganizationStatus,
  type OrganizationType,
  type PlatformRole,
} from '../shared/types/tenant.ts';

export class OrganizationDomainError extends Error {
  public readonly reason:
    | 'DUPLICATE_CODE'
    | 'DUPLICATE_SLUG'
    | 'DUPLICATE_PREFIX'
    | 'INITIAL_ADMIN_NOT_FOUND'
    | 'INITIAL_ADMIN_INACTIVE'
    | 'TARGET_USER_NOT_FOUND'
    | 'TARGET_USER_INACTIVE'
    | 'CANNOT_DOWNGRADE_SUPER_ADMIN'
    | 'ORG_NOT_FOUND'
    | 'INVALID_STATUS_TRANSITION'
    | 'INVALID_INITIAL_ADMIN_DATA'
    | 'DUPLICATE_INITIAL_ADMIN_LOGIN';

  constructor(
    reason: OrganizationDomainError['reason'],
    message: string,
  ) {
    super(message);
    this.name = 'OrganizationDomainError';
    this.reason = reason;
  }
}

export const ALLOWED_STATUS_TRANSITIONS: Readonly<
  Record<OrganizationStatus, readonly OrganizationStatus[]>
> = {
  PENDING: ['ACTIVE', 'SUSPENDED', 'INACTIVE', 'CLOSED'],
  ACTIVE: ['SUSPENDED', 'INACTIVE', 'CLOSED'],
  SUSPENDED: ['ACTIVE', 'INACTIVE', 'CLOSED'],
  INACTIVE: ['ACTIVE', 'SUSPENDED', 'CLOSED'],
  CLOSED: [],
};

function normalizeMemberRole(value: string): OrganizationMemberRole {
  return value === 'org_admin' ? 'org_admin' : 'org_user';
}

function normalizeAccountStatus(value: string): AccountStatus {
  if (
    value === 'active' ||
    value === 'invited' ||
    value === 'pending_activation' ||
    value === 'locked' ||
    value === 'suspended' ||
    value === 'disabled'
  ) {
    return value;
  }
  return 'active';
}

function mapSettingsRow(
  row: typeof organizationSettings.$inferSelect,
): OrganizationSettings {
  const format =
    row.defaultExportFormat === 'xlsx' ||
    row.defaultExportFormat === 'json' ||
    row.defaultExportFormat === 'pdf'
      ? row.defaultExportFormat
      : 'csv';

  return {
    organizationId: String(row.organizationId),
    timezone: row.timezone,
    locale: row.locale,
    defaultExportFormat: format,
    requireAdminApproval: row.requireAdminApproval,
    dataRetentionDays: row.dataRetentionDays,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function recordOrganizationAuditEvent(input: {
  organizationId: number;
  actorUserId: number | null;
  actorRole: string | null;
  action: string;
  result: AuditResultStatus;
  targetType: string;
  targetId?: string | null;
  details?: Record<string, unknown>;
  requestId?: string;
}): Promise<OrganizationAuditEventRecord> {
  try {
    const [inserted] = await db
      .insert(organizationAuditEvents)
      .values({
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        action: input.action,
        result: input.result,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        details: input.details ?? {},
        requestId: input.requestId ?? null,
      })
      .returning();

    await db
      .insert(auditEvents)
      .values({
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        action: input.action,
        resourceType: input.targetType,
        resourceId: input.targetId ?? null,
        metadata: {
          ...(input.details ?? {}),
          result: input.result,
        },
        requestId: input.requestId ?? null,
      })
      .catch(() => undefined);

    return {
      id: String(inserted.id),
      organizationId: String(inserted.organizationId),
      actorUserId: inserted.actorUserId ? String(inserted.actorUserId) : null,
      actorRole: inserted.actorRole,
      action: inserted.action,
      result: (inserted.result as AuditResultStatus) || 'success',
      targetType: inserted.targetType,
      targetId: inserted.targetId,
      details: inserted.details ?? {},
      requestId: inserted.requestId ?? undefined,
      createdAt: inserted.createdAt.toISOString(),
    };
  } catch (error) {
    throw new Error('Failed to record organization audit event.', {
      cause: error,
    });
  }
}

export async function registerOrganizationWithInitialAdmin(input: {
  name: string;
  code: string;
  orgPrefix?: string | null;
  slug: string;
  contactEmail: string;
  contactPhone?: string | null;
  address?: string | null;
  country?: string | null;
  organizationType: OrganizationType;
  initialStatus?: 'PENDING' | 'ACTIVE';
  subscriptionReference?: string | null;
  initialAdminEmail?: string | null;
  initialAdminUserId?: number | null;
  createInitialAdmin?: boolean;
  initialAdminName?: string | null;
  initialAdminLoginId?: string | null;
  initialAdminPassword?: string | null;
  issueTemporaryPassword?: boolean;
  sendActivationInvite?: boolean;
  actorUserId: number;
}): Promise<{
  organization: Organization;
  primaryAdmin: OrganizationAdminSummary;
  initialAdminCreatedNew: boolean;
  temporaryPassword?: string;
  activationRequired: boolean;
  rawInviteToken?: string;
  inviteExpiresAt?: string;
  invitationId?: string;
  verifiedTenantAccess: {
    organizationId: string;
    userId: string;
    membershipRole: 'org_admin';
    verified: true;
  };
}> {
  const normalizedCode = input.code.trim().toUpperCase();
  const normalizedSlug = input.slug.trim().toLowerCase();
  const normalizedContactEmail = input.contactEmail.trim().toLowerCase();
  const resolvedPrefix = deriveOrgPrefixFromCode(normalizedCode, input.orgPrefix);
  const env = getServerEnv();

  const useActivationInviteFlow = Boolean(
    input.sendActivationInvite &&
      !input.issueTemporaryPassword &&
      (!input.initialAdminPassword || !input.initialAdminPassword.trim()),
  );

  let generatedTempPassword: string | undefined;
  let passwordHashToProvision: string | null = null;
  const shouldUseTempPass = Boolean(
    !useActivationInviteFlow &&
      (input.issueTemporaryPassword ||
        (input.createInitialAdmin && !input.initialAdminPassword)),
  );

  if (!useActivationInviteFlow) {
    if (input.initialAdminPassword && input.initialAdminPassword.trim().length > 0) {
      const strength = validatePasswordStrength(input.initialAdminPassword);
      if (!strength.valid) {
        throw new OrganizationDomainError(
          'INVALID_INITIAL_ADMIN_DATA',
          strength.errors.join(' '),
        );
      }
      passwordHashToProvision = await hashPassword(input.initialAdminPassword);
    } else if (shouldUseTempPass || input.createInitialAdmin) {
      generatedTempPassword = generateTemporaryPassword(14);
      passwordHashToProvision = await hashPassword(generatedTempPassword);
    }
  }

  try {
    return await db.transaction(async (tx) => {
      const existingByCodeOrSlug = await tx
        .select({
          id: organizations.id,
          code: organizations.code,
          slug: organizations.slug,
        })
        .from(organizations)
        .where(
          or(
            eq(organizations.code, normalizedCode),
            eq(organizations.slug, normalizedSlug),
          ),
        )
        .limit(1);

      if (existingByCodeOrSlug.length > 0) {
        if (existingByCodeOrSlug[0].code === normalizedCode) {
          throw new OrganizationDomainError(
            'DUPLICATE_CODE',
            'An organization with that organization code already exists.',
          );
        }
        throw new OrganizationDomainError(
          'DUPLICATE_SLUG',
          'An organization with that identifier slug already exists.',
        );
      }

      const prefixLockKey = `m2_uid_prefix_${resolvedPrefix}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${prefixLockKey}))`);
      const [existingByPrefix] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.orgPrefix, resolvedPrefix))
        .limit(1);

      if (existingByPrefix) {
        throw new OrganizationDomainError(
          'DUPLICATE_PREFIX',
          `An organization with UID prefix "${resolvedPrefix}" already exists.`,
        );
      }

      const reservedOrgUid = await reserveOrganizationUidTx(tx, {
        prefix: resolvedPrefix,
      });

      let adminUser: typeof users.$inferSelect | undefined;
      let initialAdminCreatedNew = false;

      if (input.initialAdminUserId) {
        const adminRows = await tx
          .select()
          .from(users)
          .where(eq(users.id, input.initialAdminUserId))
          .limit(1);
        adminUser = adminRows[0];
        if (!adminUser) {
          throw new OrganizationDomainError(
            'INITIAL_ADMIN_NOT_FOUND',
            'Initial Organization Admin account was not found. Register or select an existing active user account.',
          );
        }
      } else if (input.initialAdminEmail) {
        const normalizedAdminEmail = input.initialAdminEmail.trim().toLowerCase();
        const adminRows = await tx
          .select()
          .from(users)
          .where(eq(users.email, normalizedAdminEmail))
          .limit(1);
        adminUser = adminRows[0];

        if (!adminUser && !input.createInitialAdmin && !passwordHashToProvision && !useActivationInviteFlow) {
          throw new OrganizationDomainError(
            'INITIAL_ADMIN_NOT_FOUND',
            'Initial Organization Admin account was not found. Register or select an existing active user account.',
          );
        }
      } else if (!input.createInitialAdmin) {
        const adminRows = await tx
          .select()
          .from(users)
          .where(eq(users.id, input.actorUserId))
          .limit(1);
        adminUser = adminRows[0];
        if (!adminUser) {
          throw new OrganizationDomainError(
            'INITIAL_ADMIN_NOT_FOUND',
            'Initial Organization Admin account was not found.',
          );
        }
      }

      if (adminUser && normalizeAccountStatus(adminUser.accountStatus) !== 'active') {
        throw new OrganizationDomainError(
          'INITIAL_ADMIN_INACTIVE',
          'Initial Organization Admin account must be active.',
        );
      }

      const now = new Date();
      const [insertedOrg] = await tx
        .insert(organizations)
        .values({
          code: normalizedCode,
          orgPrefix: reservedOrgUid.orgPrefix,
          orgUid: reservedOrgUid.orgUid,
          uidNextSerial: reservedOrgUid.nextSerial,
          slug: normalizedSlug,
          name: input.name.trim(),
          contactEmail: normalizedContactEmail,
          contactPhone: input.contactPhone?.trim() || null,
          address: input.address?.trim() || null,
          country: input.country?.trim() || null,
          organizationType: input.organizationType,
          status: input.initialStatus ?? 'ACTIVE',
          subscriptionReference:
            input.subscriptionReference?.trim() || 'PENDING-MODULE-003',
          subscriptionTier: 'foundation',
          subscriptionStatus: 'unverified',
          seatLimit: 10,
          primaryAdminUserId: adminUser?.id ?? null,
        })
        .returning();

      let finalOrg = insertedOrg;
      let rawInviteToken: string | undefined;
      let inviteExpiresAtIso: string | undefined;
      let invitationId: string | undefined;

      if (!adminUser) {
        const targetEmail = (
          input.initialAdminEmail?.trim() || normalizedContactEmail
        ).toLowerCase();
        const allocated = await allocateNextMemberUidTx(tx, insertedOrg.id);
        const rawLoginId = input.initialAdminLoginId?.trim().toLowerCase();
        const finalLoginId = rawLoginId || allocated.assignedUid.toLowerCase();

        const [dupLogin] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.loginId, finalLoginId))
          .limit(1);

        if (dupLogin) {
          throw new OrganizationDomainError(
            'DUPLICATE_INITIAL_ADMIN_LOGIN',
            'The requested Company Admin Login ID is already in use.',
          );
        }

        const [createdAdmin] = await tx
          .insert(users)
          .values({
            uid: `local_${crypto.randomUUID()}`,
            loginId: finalLoginId,
            assignedUid: allocated.assignedUid,
            email: targetEmail,
            displayName: input.initialAdminName?.trim() || 'Company Admin',
            platformRole: 'org_admin',
            accountStatus: useActivationInviteFlow ? 'pending_activation' : 'active',
          })
          .returning();

        if (!useActivationInviteFlow) {
          const hashToStore =
            passwordHashToProvision ??
            (await hashPassword(
              (generatedTempPassword = generateTemporaryPassword(14)),
            ));
          const tempExpiresAt = new Date(
            now.getTime() + env.tempCredentialTtlHours * 3600 * 1000,
          );

          await tx.insert(userCredentials).values({
            userId: createdAdmin.id,
            passwordHash: hashToStore,
            algorithm: 'scrypt',
            failedAttempts: 0,
            mustChangePassword: shouldUseTempPass || Boolean(generatedTempPassword),
            tempPasswordExpiresAt:
              shouldUseTempPass || generatedTempPassword ? tempExpiresAt : null,
          });
        } else {
          rawInviteToken = generateOpaqueToken(32);
          const tokenHash = hashToken(rawInviteToken);
          const inviteExpiresAt = new Date(now.getTime() + 72 * 3600 * 1000);
          inviteExpiresAtIso = inviteExpiresAt.toISOString();
          const [insertedInvite] = await tx
            .insert(userInvitations)
            .values({
              organizationId: insertedOrg.id,
              email: targetEmail,
              displayName: createdAdmin.displayName,
              invitedRole: 'org_admin',
              initialPermissions: [...ALL_GRANULAR_PERMISSIONS],
              tokenHash,
              assignedUid: allocated.assignedUid,
              status: 'PENDING',
              invitedByUserId: input.actorUserId,
              expiresAt: inviteExpiresAt,
              lastSentAt: now,
              resendCount: 0,
            })
            .returning();
          invitationId = String(insertedInvite.id);
        }

        const [orgWithPrimary] = await tx
          .update(organizations)
          .set({ primaryAdminUserId: createdAdmin.id, updatedAt: now })
          .where(eq(organizations.id, insertedOrg.id))
          .returning();
        finalOrg = orgWithPrimary;
        adminUser = createdAdmin;
        initialAdminCreatedNew = true;
      }

      const initialMembershipStatus =
        initialAdminCreatedNew && useActivationInviteFlow ? 'invited' : 'active';

      await tx.insert(organizationSettings).values({
        organizationId: finalOrg.id,
        updatedByUserId: input.actorUserId,
      });

      await tx
        .insert(organizationMemberships)
        .values({
          organizationId: finalOrg.id,
          userId: adminUser.id,
          role: 'org_admin',
          status: initialMembershipStatus,
        })
        .onConflictDoUpdate({
          target: [
            organizationMemberships.organizationId,
            organizationMemberships.userId,
          ],
          set: {
            role: 'org_admin',
            status: initialMembershipStatus,
          },
        });

      // Promote org_user -> org_admin while strictly preserving super_admin
      if (adminUser.platformRole === 'org_user') {
        const [promoted] = await tx
          .update(users)
          .set({ platformRole: 'org_admin', updatedAt: new Date() })
          .where(eq(users.id, adminUser.id))
          .returning();
        adminUser = promoted;
      }

      const roleRows = await tx
        .select({ id: roleDefinitions.id })
        .from(roleDefinitions)
        .where(eq(roleDefinitions.code, 'org_admin'))
        .limit(1);

      if (roleRows[0]) {
        await tx.insert(userRoleAssignments).values({
          userId: adminUser.id,
          roleId: roleRows[0].id,
          organizationId: finalOrg.id,
          assignedByUserId: input.actorUserId,
        });
      }

      for (const permCode of ALL_GRANULAR_PERMISSIONS) {
        await tx
          .insert(organizationMemberPermissions)
          .values({
            organizationId: finalOrg.id,
            userId: adminUser.id,
            permissionCode: permCode,
            granted: true,
            updatedByUserId: input.actorUserId,
          })
          .onConflictDoUpdate({
            target: [
              organizationMemberPermissions.organizationId,
              organizationMemberPermissions.userId,
              organizationMemberPermissions.permissionCode,
            ],
            set: {
              granted: true,
              updatedByUserId: input.actorUserId,
              updatedAt: now,
            },
          });
      }

      // Verify persisted membership in the transaction
      const [verifiedMembership] = await tx
        .select()
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, finalOrg.id),
            eq(organizationMemberships.userId, adminUser.id),
            eq(organizationMemberships.status, initialMembershipStatus),
          ),
        )
        .limit(1);

      if (!verifiedMembership || verifiedMembership.role !== 'org_admin') {
        throw new Error('Failed to verify initial Organization Admin tenant assignment.');
      }

      const [reloadedOrg] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, finalOrg.id))
        .limit(1);

      const mapped = mapOrganizationRow(reloadedOrg ?? finalOrg);
      const primaryAdmin: OrganizationAdminSummary = {
        userId: String(adminUser.id),
        loginId: adminUser.loginId ?? null,
        assignedUid: adminUser.assignedUid ?? null,
        email: adminUser.email,
        displayName: adminUser.displayName,
        role: 'org_admin',
        status: initialMembershipStatus === 'invited' ? 'invited' : 'active',
      };

      return {
        organization: {
          ...mapped,
          userCount: 1,
          primaryAdmin,
        },
        primaryAdmin,
        initialAdminCreatedNew,
        temporaryPassword: generatedTempPassword,
        activationRequired: Boolean(rawInviteToken),
        rawInviteToken,
        inviteExpiresAt: inviteExpiresAtIso,
        invitationId,
        verifiedTenantAccess: {
          organizationId: String(finalOrg.id),
          userId: String(adminUser.id),
          membershipRole: 'org_admin',
          verified: true,
        },
      };
    });
  } catch (error) {
    if (error instanceof OrganizationDomainError) {
      throw error;
    }
    const causeMsg =
      error instanceof Error && error.cause instanceof Error
        ? error.cause.message
        : error instanceof Error
          ? error.message
          : '';
    if (causeMsg.includes('organizations_code_idx')) {
      throw new OrganizationDomainError(
        'DUPLICATE_CODE',
        'An organization with that organization code already exists.',
      );
    }
    if (causeMsg.includes('organizations_slug_idx')) {
      throw new OrganizationDomainError(
        'DUPLICATE_SLUG',
        'An organization with that identifier slug already exists.',
      );
    }
    throw new Error('Failed to register organization.', { cause: error });
  }
}

export async function listOrganizationsAdvancedPaginated(input: {
  page: number;
  limit: number;
  userId: number;
  platformRole: PlatformRole;
  search?: string;
  status?: OrganizationStatus;
  organizationType?: OrganizationType;
  country?: string;
}): Promise<PaginatedResult<Organization>> {
  try {
    const offset = (input.page - 1) * input.limit;
    const filters: SQL[] = [];

    if (input.search && input.search.trim().length > 0) {
      const pattern = `%${input.search.trim()}%`;
      const searchCond = or(
        ilike(organizations.name, pattern),
        ilike(organizations.code, pattern),
        ilike(organizations.slug, pattern),
        ilike(organizations.contactEmail, pattern),
        ilike(organizations.country, pattern),
      );
      if (searchCond) {
        filters.push(searchCond);
      }
    }

    if (input.status) {
      filters.push(eq(organizations.status, input.status));
    }

    if (input.organizationType) {
      filters.push(eq(organizations.organizationType, input.organizationType));
    }

    if (input.country && input.country.trim().length > 0) {
      filters.push(ilike(organizations.country, `%${input.country.trim()}%`));
    }

    let orgRows: (typeof organizations.$inferSelect)[];
    let total = 0;

    if (input.platformRole === 'super_admin') {
      const whereClause = filters.length > 0 ? and(...filters) : undefined;
      const [totalRow] = whereClause
        ? await db.select({ total: count() }).from(organizations).where(whereClause)
        : await db.select({ total: count() }).from(organizations);
      total = Number(totalRow?.total ?? 0);

      orgRows = whereClause
        ? await db
            .select()
            .from(organizations)
            .where(whereClause)
            .orderBy(desc(organizations.createdAt))
            .limit(input.limit)
            .offset(offset)
        : await db
            .select()
            .from(organizations)
            .orderBy(desc(organizations.createdAt))
            .limit(input.limit)
            .offset(offset);
    } else {
      const memberConditions: SQL[] = [
        eq(organizationMemberships.userId, input.userId),
        eq(organizationMemberships.status, 'active'),
        ...filters,
      ];
      const whereClause = and(...memberConditions);

      const [totalRow] = await db
        .select({ total: count() })
        .from(organizationMemberships)
        .innerJoin(
          organizations,
          eq(organizationMemberships.organizationId, organizations.id),
        )
        .where(whereClause);
      total = Number(totalRow?.total ?? 0);

      const joinedRows = await db
        .select({ org: organizations })
        .from(organizationMemberships)
        .innerJoin(
          organizations,
          eq(organizationMemberships.organizationId, organizations.id),
        )
        .where(whereClause)
        .orderBy(desc(organizations.createdAt))
        .limit(input.limit)
        .offset(offset);

      orgRows = joinedRows.map((r) => r.org);
    }

    const orgIds = orgRows.map((o) => o.id);
    const userCountMap = new Map<number, number>();
    const primaryAdminMap = new Map<number, OrganizationAdminSummary>();

    if (orgIds.length > 0) {
      const countRows = await db
        .select({
          organizationId: organizationMemberships.organizationId,
          total: count(),
        })
        .from(organizationMemberships)
        .where(
          and(
            inArray(organizationMemberships.organizationId, orgIds),
            eq(organizationMemberships.status, 'active'),
          ),
        )
        .groupBy(organizationMemberships.organizationId);

      for (const row of countRows) {
        userCountMap.set(row.organizationId, Number(row.total));
      }

      const adminIds = Array.from(
        new Set(
          orgRows
            .map((o) => o.primaryAdminUserId)
            .filter((id): id is number => id !== null),
        ),
      );
      if (adminIds.length > 0) {
        const adminUsers = await db
          .select({
            id: users.id,
            loginId: users.loginId,
            assignedUid: users.assignedUid,
            email: users.email,
            displayName: users.displayName,
          })
          .from(users)
          .where(inArray(users.id, adminIds));

        for (const admin of adminUsers) {
          primaryAdminMap.set(admin.id, {
            userId: String(admin.id),
            loginId: admin.loginId ?? null,
            assignedUid: admin.assignedUid ?? null,
            email: admin.email,
            displayName: admin.displayName,
            role: 'org_admin',
            status: 'active',
          });
        }
      }
    }

    const items: Organization[] = orgRows.map((row) => ({
      ...mapOrganizationRow(row),
      userCount: userCountMap.get(row.id) ?? 0,
      primaryAdmin:
        row.primaryAdminUserId !== null
          ? primaryAdminMap.get(row.primaryAdminUserId) ?? null
          : null,
    }));

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items,
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to search organizations.', { cause: error });
  }
}

export async function getOrganizationProfileById(
  organizationId: number,
): Promise<OrganizationProfileDetails | null> {
  try {
    const orgRows = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .limit(1);

    const org = orgRows[0];
    if (!org) {
      return null;
    }

    let [settingsRow] = await db
      .select()
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId))
      .limit(1);

    if (!settingsRow) {
      const inserted = await db
        .insert(organizationSettings)
        .values({ organizationId })
        .onConflictDoNothing()
        .returning();
      if (inserted[0]) {
        settingsRow = inserted[0];
      } else {
        [settingsRow] = await db
          .select()
          .from(organizationSettings)
          .where(eq(organizationSettings.organizationId, organizationId))
          .limit(1);
      }
    }

    const [totalUsersRow] = await db
      .select({ total: count() })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.status, 'active'),
        ),
      );

    const [activeAdminsRow] = await db
      .select({ total: count() })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.status, 'active'),
          eq(organizationMemberships.role, 'org_admin'),
        ),
      );

    let primaryAdmin: OrganizationAdminSummary | null = null;
    if (org.primaryAdminUserId !== null) {
      const adminRows = await db
        .select({
          id: users.id,
          loginId: users.loginId,
          assignedUid: users.assignedUid,
          email: users.email,
          displayName: users.displayName,
        })
        .from(users)
        .where(eq(users.id, org.primaryAdminUserId))
        .limit(1);

      if (adminRows[0]) {
        primaryAdmin = {
          userId: String(adminRows[0].id),
          loginId: adminRows[0].loginId ?? null,
          assignedUid: adminRows[0].assignedUid ?? null,
          email: adminRows[0].email,
          displayName: adminRows[0].displayName,
          role: 'org_admin',
          status: 'active',
        };
      }
    }

    if (!primaryAdmin) {
      const fallbackAdminRows = await db
        .select({
          userId: users.id,
          loginId: users.loginId,
          assignedUid: users.assignedUid,
          email: users.email,
          displayName: users.displayName,
        })
        .from(organizationMemberships)
        .innerJoin(users, eq(organizationMemberships.userId, users.id))
        .where(
          and(
            eq(organizationMemberships.organizationId, organizationId),
            eq(organizationMemberships.status, 'active'),
            eq(organizationMemberships.role, 'org_admin'),
          ),
        )
        .limit(1);

      if (fallbackAdminRows[0]) {
        primaryAdmin = {
          userId: String(fallbackAdminRows[0].userId),
          loginId: fallbackAdminRows[0].loginId ?? null,
          assignedUid: fallbackAdminRows[0].assignedUid ?? null,
          email: fallbackAdminRows[0].email,
          displayName: fallbackAdminRows[0].displayName,
          role: 'org_admin',
          status: 'active',
        };
      }
    }

    const userCount = Number(totalUsersRow?.total ?? 0);
    const activeAdminCount = Number(activeAdminsRow?.total ?? 0);

    return {
      organization: {
        ...mapOrganizationRow(org),
        userCount,
        primaryAdmin,
      },
      settings: mapSettingsRow(settingsRow),
      userCount,
      activeAdminCount,
      primaryAdmin,
    };
  } catch (error) {
    throw new Error('Failed to load organization profile.', { cause: error });
  }
}

export async function getOrganizationDashboardData(
  organizationId: number,
  options?: { actorUserIdFilter?: number },
): Promise<OrganizationDashboardData | null> {
  try {
    const profile = await getOrganizationProfileById(organizationId);
    if (!profile) {
      return null;
    }

    const auditPage = await listOrganizationAuditEventsPaginated({
      organizationId,
      page: 1,
      limit: 10,
      actorUserId: options?.actorUserIdFilter,
    });

    return {
      ...profile,
      subscriptionPlaceholder: {
        tier: profile.organization.subscriptionTier,
        verificationStatus: profile.organization.subscriptionStatus,
        reference: profile.organization.subscriptionReference,
        seatLimit: profile.organization.seatLimit,
        billingConnected: false,
        notice:
          'Subscription verification and billing automation belong to Module 003+. Current status is a non-billing placeholder.',
      },
      recentActivity: auditPage.items,
    };
  } catch (error) {
    throw new Error('Failed to build organization dashboard.', { cause: error });
  }
}

export async function updateOrganizationDetails(input: {
  organizationId: number;
  name?: string;
  contactEmail?: string | null;
  contactPhone?: string | null;
  address?: string | null;
  country?: string | null;
  organizationType?: OrganizationType;
  subscriptionReference?: string | null;
  orgPrefix?: string | null;
}): Promise<Organization | null> {
  try {
    return await db.transaction(async (tx) => {
      if (input.orgPrefix !== undefined && input.orgPrefix !== null && input.orgPrefix.trim().length > 0) {
        await updateOrganizationPrefixTx(tx, {
          organizationId: input.organizationId,
          newPrefix: input.orgPrefix,
        });
      }

      const updates: Partial<typeof organizations.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (input.name !== undefined) updates.name = input.name.trim();
      if (input.contactEmail !== undefined) {
        updates.contactEmail = input.contactEmail
          ? input.contactEmail.trim().toLowerCase()
          : null;
      }
      if (input.contactPhone !== undefined) {
        updates.contactPhone = input.contactPhone ? input.contactPhone.trim() : null;
      }
      if (input.address !== undefined) {
        updates.address = input.address ? input.address.trim() : null;
      }
      if (input.country !== undefined) {
        updates.country = input.country ? input.country.trim() : null;
      }
      if (input.organizationType !== undefined) {
        updates.organizationType = input.organizationType;
      }
      if (input.subscriptionReference !== undefined) {
        updates.subscriptionReference = input.subscriptionReference
          ? input.subscriptionReference.trim()
          : null;
      }

      const updated = await tx
        .update(organizations)
        .set(updates)
        .where(eq(organizations.id, input.organizationId))
        .returning();

      if (updated.length === 0) {
        return null;
      }

      return mapOrganizationRow(updated[0]);
    });
  } catch (error) {
    if (error instanceof OrganizationDomainError || error instanceof ValidationError) {
      throw error;
    }
    throw new Error('Failed to update organization details.', { cause: error });
  }
}

export async function transitionOrganizationStatus(input: {
  organizationId: number;
  targetStatus: OrganizationStatus;
}): Promise<{
  previousStatus: OrganizationStatus;
  organization: Organization;
}> {
  try {
    return await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, input.organizationId))
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new OrganizationDomainError(
          'ORG_NOT_FOUND',
          'Organization was not found.',
        );
      }

      const previousStatus = normalizeOrganizationStatus(existing.status);
      if (previousStatus === input.targetStatus) {
        return {
          previousStatus,
          organization: mapOrganizationRow(existing),
        };
      }

      const allowedTargets = ALLOWED_STATUS_TRANSITIONS[previousStatus];
      if (!allowedTargets.includes(input.targetStatus)) {
        throw new OrganizationDomainError(
          'INVALID_STATUS_TRANSITION',
          `Cannot transition organization from ${previousStatus} to ${input.targetStatus}.`,
        );
      }

      const [updated] = await tx
        .update(organizations)
        .set({
          status: input.targetStatus,
          updatedAt: new Date(),
        })
        .where(eq(organizations.id, input.organizationId))
        .returning();

      return {
        previousStatus,
        organization: mapOrganizationRow(updated),
      };
    });
  } catch (error) {
    if (error instanceof OrganizationDomainError) {
      throw error;
    }
    throw new Error('Failed to transition organization status.', {
      cause: error,
    });
  }
}

export async function assignOrganizationMemberRole(input: {
  organizationId: number;
  targetUserId?: number;
  targetEmail?: string;
  role: OrganizationMemberRole;
  makePrimaryAdmin?: boolean;
  assignedByUserId: number;
}): Promise<{
  organizationId: string;
  member: OrganizationAdminSummary;
  verifiedTenantAccess: {
    organizationId: string;
    userId: string;
    membershipRole: OrganizationMemberRole;
    verified: true;
  };
}> {
  try {
    return await db.transaction(async (tx) => {
      const orgRows = await tx
        .select({
          id: organizations.id,
          primaryAdminUserId: organizations.primaryAdminUserId,
        })
        .from(organizations)
        .where(eq(organizations.id, input.organizationId))
        .limit(1);

      const org = orgRows[0];
      if (!org) {
        throw new OrganizationDomainError(
          'ORG_NOT_FOUND',
          'Organization was not found.',
        );
      }

      const userRows = input.targetUserId
        ? await tx
            .select()
            .from(users)
            .where(eq(users.id, input.targetUserId))
            .limit(1)
        : input.targetEmail
          ? await tx
              .select()
              .from(users)
              .where(eq(users.email, input.targetEmail.trim().toLowerCase()))
              .limit(1)
          : [];

      const targetUser = userRows[0];
      if (!targetUser) {
        throw new OrganizationDomainError(
          'TARGET_USER_NOT_FOUND',
          'Target user account was not found.',
        );
      }

      if (normalizeAccountStatus(targetUser.accountStatus) !== 'active') {
        throw new OrganizationDomainError(
          'TARGET_USER_INACTIVE',
          'Target user account must be active before assignment.',
        );
      }

      // Critical guard: prevent accidental assignment of a Super Admin as an ordinary Organization User
      if (targetUser.platformRole === 'super_admin' && input.role === 'org_user') {
        throw new OrganizationDomainError(
          'CANNOT_DOWNGRADE_SUPER_ADMIN',
          'Super Admin accounts cannot be assigned as ordinary Organization Users.',
        );
      }

      await tx
        .insert(organizationMemberships)
        .values({
          organizationId: org.id,
          userId: targetUser.id,
          role: input.role,
          status: 'active',
        })
        .onConflictDoUpdate({
          target: [
            organizationMemberships.organizationId,
            organizationMemberships.userId,
          ],
          set: {
            role: input.role,
            status: 'active',
          },
        });

      if (input.role === 'org_admin' && targetUser.platformRole === 'org_user') {
        await tx
          .update(users)
          .set({ platformRole: 'org_admin', updatedAt: new Date() })
          .where(eq(users.id, targetUser.id));
      }

      if (
        input.role === 'org_admin' &&
        (input.makePrimaryAdmin || org.primaryAdminUserId === null)
      ) {
        await tx
          .update(organizations)
          .set({
            primaryAdminUserId: targetUser.id,
            updatedAt: new Date(),
          })
          .where(eq(organizations.id, org.id));
      }

      const roleRows = await tx
        .select({ id: roleDefinitions.id })
        .from(roleDefinitions)
        .where(eq(roleDefinitions.code, input.role))
        .limit(1);

      if (roleRows[0]) {
        await tx.insert(userRoleAssignments).values({
          userId: targetUser.id,
          roleId: roleRows[0].id,
          organizationId: org.id,
          assignedByUserId: input.assignedByUserId,
        });
      }

      const [verifiedMembership] = await tx
        .select()
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, org.id),
            eq(organizationMemberships.userId, targetUser.id),
            eq(organizationMemberships.status, 'active'),
          ),
        )
        .limit(1);

      if (!verifiedMembership) {
        throw new Error('Failed to verify tenant membership after assignment.');
      }

      const memberRole = normalizeMemberRole(verifiedMembership.role);
      return {
        organizationId: String(org.id),
        member: {
          userId: String(targetUser.id),
          email: targetUser.email,
          displayName: targetUser.displayName,
          role: memberRole,
          status: 'active',
        },
        verifiedTenantAccess: {
          organizationId: String(org.id),
          userId: String(targetUser.id),
          membershipRole: memberRole,
          verified: true,
        },
      };
    });
  } catch (error) {
    if (error instanceof OrganizationDomainError) {
      throw error;
    }
    throw new Error('Failed to assign organization administrator.', {
      cause: error,
    });
  }
}

export async function updateOrganizationSettings(input: {
  organizationId: number;
  updatedByUserId: number;
  timezone?: string;
  locale?: string;
  defaultExportFormat?: ExportFormat;
  requireAdminApproval?: boolean;
  dataRetentionDays?: number;
}): Promise<OrganizationSettings> {
  try {
    const now = new Date();
    const updatePayload: Partial<typeof organizationSettings.$inferInsert> = {
      updatedByUserId: input.updatedByUserId,
      updatedAt: now,
    };

    if (input.timezone !== undefined) updatePayload.timezone = input.timezone.trim();
    if (input.locale !== undefined) updatePayload.locale = input.locale.trim();
    if (input.defaultExportFormat !== undefined) {
      updatePayload.defaultExportFormat = input.defaultExportFormat;
    }
    if (input.requireAdminApproval !== undefined) {
      updatePayload.requireAdminApproval = input.requireAdminApproval;
    }
    if (input.dataRetentionDays !== undefined) {
      updatePayload.dataRetentionDays = input.dataRetentionDays;
    }

    const [row] = await db
      .insert(organizationSettings)
      .values({
        organizationId: input.organizationId,
        timezone: input.timezone?.trim() ?? 'UTC',
        locale: input.locale?.trim() ?? 'en-GB',
        defaultExportFormat: input.defaultExportFormat ?? 'csv',
        requireAdminApproval: input.requireAdminApproval ?? true,
        dataRetentionDays: input.dataRetentionDays ?? 365,
        updatedByUserId: input.updatedByUserId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: organizationSettings.organizationId,
        set: updatePayload,
      })
      .returning();

    return mapSettingsRow(row);
  } catch (error) {
    throw new Error('Failed to update organization settings.', { cause: error });
  }
}

export async function listOrganizationMembersPaginated(input: {
  organizationId: number;
  page: number;
  limit: number;
}): Promise<PaginatedResult<OrganizationMemberRecord>> {
  try {
    const offset = (input.page - 1) * input.limit;

    const orgRows = await db
      .select({ primaryAdminUserId: organizations.primaryAdminUserId })
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    const primaryAdminId = orgRows[0]?.primaryAdminUserId ?? null;

    const whereClause = eq(
      organizationMemberships.organizationId,
      input.organizationId,
    );

    const [totalRow] = await db
      .select({ total: count() })
      .from(organizationMemberships)
      .where(whereClause);
    const total = Number(totalRow?.total ?? 0);

    const rows = await db
      .select({
        membership: organizationMemberships,
        user: {
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          accountStatus: users.accountStatus,
        },
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(whereClause)
      .orderBy(desc(organizationMemberships.createdAt))
      .limit(input.limit)
      .offset(offset);

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items: rows.map(({ membership, user }) => ({
        membershipId: String(membership.id),
        organizationId: String(membership.organizationId),
        userId: String(user.id),
        email: user.email,
        displayName: user.displayName,
        memberRole: normalizeMemberRole(membership.role),
        membershipStatus:
          membership.status === 'invited' || membership.status === 'revoked'
            ? membership.status
            : 'active',
        accountStatus: normalizeAccountStatus(user.accountStatus),
        isPrimaryAdmin: primaryAdminId === user.id,
        joinedAt: membership.createdAt.toISOString(),
      })),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to load organization members.', { cause: error });
  }
}

export async function listOrganizationAuditEventsPaginated(input: {
  organizationId: number;
  page: number;
  limit: number;
  actorUserId?: number;
}): Promise<PaginatedResult<OrganizationAuditEventRecord>> {
  try {
    const offset = (input.page - 1) * input.limit;
    const conditions: SQL[] = [
      eq(organizationAuditEvents.organizationId, input.organizationId),
    ];
    if (input.actorUserId !== undefined) {
      conditions.push(eq(organizationAuditEvents.actorUserId, input.actorUserId));
    }

    const whereClause = and(...conditions);

    const [totalRow] = await db
      .select({ total: count() })
      .from(organizationAuditEvents)
      .where(whereClause);
    const total = Number(totalRow?.total ?? 0);

    const rows = await db
      .select({
        event: organizationAuditEvents,
        actor: {
          email: users.email,
          displayName: users.displayName,
        },
      })
      .from(organizationAuditEvents)
      .leftJoin(users, eq(organizationAuditEvents.actorUserId, users.id))
      .where(whereClause)
      .orderBy(desc(organizationAuditEvents.createdAt))
      .limit(input.limit)
      .offset(offset);

    const totalPages = Math.max(1, Math.ceil(total / input.limit));
    return {
      items: rows.map(({ event, actor }) => ({
        id: String(event.id),
        organizationId: String(event.organizationId),
        actorUserId: event.actorUserId ? String(event.actorUserId) : null,
        actorEmail: actor?.email ?? null,
        actorDisplayName: actor?.displayName ?? null,
        actorRole: event.actorRole,
        action: event.action,
        result: (event.result as AuditResultStatus) || 'success',
        targetType: event.targetType,
        targetId: event.targetId,
        details: event.details ?? {},
        requestId: event.requestId ?? undefined,
        createdAt: event.createdAt.toISOString(),
      })),
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1,
    };
  } catch (error) {
    throw new Error('Failed to load organization audit history.', {
      cause: error,
    });
  }
}
