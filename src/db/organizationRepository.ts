import crypto from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from './index.ts';
import {
  mapOrganizationRow,
  normalizeOrganizationStatus,
  recordAuditEvent,
} from './repositories.ts';
import {
  OFFICIAL_ONBOARDING_INITIAL_DAYS,
  addCalendarDaysUtc,
} from '../shared/config/subscriptionTiers.ts';
import {
  attendanceSessions,
  auditEvents,
  authSessions,
  collectForms,
  collectRecords,
  gpsCaptureLogs,
  lgaBoundaries,
  organizationAttendancePolicies,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  roleDefinitions,
  savedAnalyses,
  savedReports,
  storedFiles,
  submissions,
  userCredentials,
  userInvitations,
  userRoleAssignments,
  users,
  validationJobs,
} from './schema.ts';
import {
  DEFAULT_INITIAL_PASSWORD,
  LOCKED_SUPER_ADMIN_EMAIL,
  generateOpaqueToken,
  generateTemporaryPassword,
  hashPassword,
  hashToken,
  isLockedSuperAdminEmail,
  validatePasswordStrength,
  verifyPassword,
} from '../server/auth/password.ts';
import { getServerEnv } from '../server/config/env.ts';
import { ValidationError } from '../server/errors/AppError.ts';
import { raiseSecurityAlert } from '../server/services/securityAlertService.ts';
import {
  computeAuditEventHash,
  redactSensitiveData,
} from '../server/services/securityUtils.ts';
import {
  allocateNextMemberUidTx,
  deriveOrgPrefixFromCode,
  reserveOrganizationUidTx,
  updateOrganizationPrefixTx,
} from '../server/services/uidService.ts';
import {
  findNigeriaLgaByCode,
  findNigeriaLgaByName,
} from '../shared/data/nigeriaLgas.ts';
import type {
  AuditResultStatus,
  ExportFormat,
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../shared/types/common.ts';
import {
  ALL_GRANULAR_PERMISSIONS,
  type AccountStatus,
  type AdminCredentialStatus,
  type EligibleAdminCandidate,
  type Organization,
  type OrganizationAdminSummary,
  type OrganizationDashboardData,
  type OrganizationDeleteImpact,
  type OrganizationMemberRecord,
  type OrganizationMemberRole,
  type OrganizationProfileDetails,
  type OrganizationSettings,
  type OrganizationStatus,
  type OrganizationType,
  type PlatformRole,
  type ResetOrganizationAdminCredentialsResult,
} from '../shared/types/tenant.ts';

export class OrganizationDomainError extends Error {
  public readonly reason:
    | 'DUPLICATE_CODE'
    | 'DUPLICATE_SLUG'
    | 'DUPLICATE_PREFIX'
    | 'DUPLICATE_CONTACT_EMAIL'
    | 'INITIAL_ADMIN_NOT_FOUND'
    | 'INITIAL_ADMIN_INACTIVE'
    | 'TARGET_USER_NOT_FOUND'
    | 'TARGET_USER_INACTIVE'
    | 'CANNOT_DOWNGRADE_SUPER_ADMIN'
    | 'ORG_NOT_FOUND'
    | 'ORG_DELETED'
    | 'INVALID_STATUS_TRANSITION'
    | 'INVALID_INITIAL_ADMIN_DATA'
    | 'DUPLICATE_INITIAL_ADMIN_LOGIN'
    | 'INVALID_WORK_LGA'
    | 'BOUNDARY_MISSING'
    | 'MEMBERSHIP_MISSING'
    | 'DELETE_BLOCKED';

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

function normalizeMembershipStatus(
  value: string,
): 'active' | 'invited' | 'revoked' {
  if (value === 'active' || value === 'invited' || value === 'revoked') {
    return value;
  }
  return 'revoked';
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

async function resolveAdminCredentialMeta(
  accountStatusRaw: string,
  cred:
    | {
        passwordHash: string;
        mustChangePassword: boolean;
        tempPasswordExpiresAt: Date | null;
      }
    | undefined
    | null,
): Promise<{
  accountStatus: AccountStatus;
  mustChangePassword: boolean;
  usesDefaultPassword: boolean;
  defaultPassword: string | null;
  credentialStatus: AdminCredentialStatus;
}> {
  const accountStatus = normalizeAccountStatus(accountStatusRaw);
  const mustChangePassword = Boolean(cred?.mustChangePassword);

  if (accountStatus === 'pending_activation' || accountStatus === 'invited') {
    return {
      accountStatus,
      mustChangePassword,
      usesDefaultPassword: false,
      defaultPassword: null,
      credentialStatus: 'pending_activation',
    };
  }

  if (!cred) {
    return {
      accountStatus,
      mustChangePassword,
      usesDefaultPassword: false,
      defaultPassword: null,
      credentialStatus: 'missing',
    };
  }

  if (
    cred.tempPasswordExpiresAt &&
    cred.tempPasswordExpiresAt.getTime() <= Date.now()
  ) {
    return {
      accountStatus,
      mustChangePassword,
      usesDefaultPassword: false,
      defaultPassword: null,
      credentialStatus: 'expired',
    };
  }

  const usesDefaultPassword = await verifyPassword(
    DEFAULT_INITIAL_PASSWORD,
    cred.passwordHash,
  );
  return {
    accountStatus,
    mustChangePassword,
    usesDefaultPassword,
    defaultPassword: usesDefaultPassword ? DEFAULT_INITIAL_PASSWORD : null,
    credentialStatus: usesDefaultPassword ? 'default' : 'custom',
  };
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
    const safeDetails = redactSensitiveData(input.details ?? {});
    const createdAt = new Date();

    const inserted = await db.transaction(async (tx) => {
      const lockKey = `m2_org_audit_${input.organizationId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
      const [latest] = await tx
        .select({ eventHash: organizationAuditEvents.eventHash })
        .from(organizationAuditEvents)
        .where(eq(organizationAuditEvents.organizationId, input.organizationId))
        .orderBy(desc(organizationAuditEvents.id))
        .limit(1);

      const previousHash = latest?.eventHash ?? null;
      const eventHash = computeAuditEventHash({
        previousHash,
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        details: safeDetails,
        createdAtIso: createdAt.toISOString(),
      });

      const [saved] = await tx
        .insert(organizationAuditEvents)
        .values({
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          action: input.action,
          result: input.result,
          targetType: input.targetType,
          targetId: input.targetId ?? null,
          details: safeDetails,
          requestId: input.requestId ?? null,
          previousHash,
          eventHash,
          createdAt,
        })
        .returning();

      return saved;
    });

    await recordAuditEvent({
      organizationId: String(input.organizationId),
      actorUserId: input.actorUserId ? String(input.actorUserId) : null,
      actorRole: input.actorRole,
      action: input.action as Parameters<typeof recordAuditEvent>[0]['action'],
      resourceType: input.targetType,
      resourceId: input.targetId ?? null,
      metadata: {
        ...safeDetails,
        result: input.result,
      },
      requestId: input.requestId,
    }).catch(() => undefined);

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

type DrizzleTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function resolveAndValidateWorkLgaTx(
  tx: DrizzleTx,
  input: {
    assignedWorkLgaCode?: string | null;
    assignedWorkStateName?: string | null;
    assignedWorkLgaName?: string | null;
    requireBoundaryConfigured?: boolean;
  },
): Promise<{
  lgaCode: string;
  stateName: string;
  lgaName: string;
  geofenceConfigured: boolean;
  boundaryReference: string | null;
} | null> {
  const rawCode = input.assignedWorkLgaCode?.trim();
  const rawLgaName = input.assignedWorkLgaName?.trim();
  if (!rawCode && !rawLgaName) {
    return null;
  }

  const entry = rawCode
    ? findNigeriaLgaByCode(rawCode)
    : findNigeriaLgaByName(input.assignedWorkStateName, rawLgaName!);

  if (!entry) {
    throw new OrganizationDomainError(
      'INVALID_WORK_LGA',
      'Assigned Work LGA must be selected from the Nigerian LGA registry.',
    );
  }

  const [boundary] = await tx
    .select({
      lgaCode: lgaBoundaries.lgaCode,
      geometryType: lgaBoundaries.geometryType,
      vertexCount: lgaBoundaries.vertexCount,
      status: lgaBoundaries.status,
      boundaryReference: lgaBoundaries.boundaryReference,
    })
    .from(lgaBoundaries)
    .where(
      and(
        eq(lgaBoundaries.lgaCode, entry.lgaCode),
        eq(lgaBoundaries.status, 'ACTIVE'),
      ),
    )
    .limit(1);

  const hasValidBoundary = Boolean(
    boundary &&
      (boundary.geometryType === 'Polygon' ||
        boundary.geometryType === 'MultiPolygon') &&
      Number(boundary.vertexCount) >= 4,
  );

  if (input.requireBoundaryConfigured && !hasValidBoundary) {
    throw new OrganizationDomainError(
      'BOUNDARY_MISSING',
      `Geofencing cannot be marked complete for ${entry.lgaName} (${entry.stateName}) until a valid Polygon/MultiPolygon boundary is loaded for ${entry.lgaCode}.`,
    );
  }

  return {
    lgaCode: entry.lgaCode,
    stateName: entry.stateName,
    lgaName: entry.lgaName,
    geofenceConfigured: hasValidBoundary,
    boundaryReference: hasValidBoundary
      ? boundary?.boundaryReference ?? null
      : null,
  };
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
  stateName?: string | null;
  lgaName?: string | null;
  assignedWorkLgaCode?: string | null;
  requireBoundaryConfigured?: boolean;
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
  optionalInitialPasswordChange?: boolean;
  sendActivationInvite?: boolean;
  actorUserId: number;
}): Promise<{
  organization: Organization;
  primaryAdmin: OrganizationAdminSummary;
  initialAdminCreatedNew: boolean;
  initialPassword?: string;
  temporaryPassword?: string;
  optionalPasswordChange?: boolean;
  activationRequired: boolean;
  rawInviteToken?: string;
  inviteExpiresAt?: string;
  invitationId?: string;
  workLgaGeofenceConfigured: boolean;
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

  // Team Admins activate immediately and log in with UID + password only (no email activation or forced password change).
  const useActivationInviteFlow = false;

  const allowAutoCreateAdmin =
    input.createInitialAdmin !== false && !input.initialAdminUserId;

  const strictMustChangePassword = false;
  const enableOptionalFirstLoginChange = false;

  let generatedInitialPassword: string | undefined;
  let passwordHashToProvision: string | null = null;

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
    } else if (strictMustChangePassword || allowAutoCreateAdmin) {
      generatedInitialPassword = generateTemporaryPassword(14);
      passwordHashToProvision = await hashPassword(generatedInitialPassword);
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

      const [existingByEmail] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(
          and(
            eq(organizations.contactEmail, normalizedContactEmail),
            isNull(organizations.deletedAt),
          ),
        )
        .limit(1);

      if (existingByEmail) {
        throw new OrganizationDomainError(
          'DUPLICATE_CONTACT_EMAIL',
          'An active organization is already registered with that organization email address.',
        );
      }

      const resolvedWorkLga = await resolveAndValidateWorkLgaTx(tx, {
        assignedWorkLgaCode: input.assignedWorkLgaCode,
        requireBoundaryConfigured: input.requireBoundaryConfigured,
      });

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

        if (
          !adminUser &&
          input.createInitialAdmin === false &&
          !input.initialAdminPassword &&
          !useActivationInviteFlow
        ) {
          throw new OrganizationDomainError(
            'INITIAL_ADMIN_NOT_FOUND',
            'Initial Organization Admin account was not found. Register or select an existing active user account.',
          );
        }
      } else if (input.createInitialAdmin === false) {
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
      const onboardingDeadline = addCalendarDaysUtc(
        now,
        OFFICIAL_ONBOARDING_INITIAL_DAYS,
      );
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
          stateName: input.stateName?.trim() || null,
          lgaName: input.lgaName?.trim() || null,
          assignedWorkLgaCode: resolvedWorkLga?.lgaCode ?? null,
          assignedWorkStateName: resolvedWorkLga?.stateName ?? null,
          assignedWorkLgaName: resolvedWorkLga?.lgaName ?? null,
          geofenceConfigured: resolvedWorkLga?.geofenceConfigured ?? false,
          organizationType: input.organizationType,
          status: input.initialStatus ?? 'ACTIVE',
          subscriptionReference:
            input.subscriptionReference?.trim() || 'PENDING-MODULE-003',
          subscriptionTier: 'foundation',
          subscriptionStatus: 'unverified',
          organizationCreatedAt: now,
          subscriptionCompletionDeadline: onboardingDeadline,
          restrictedNotificationStartAt: onboardingDeadline,
          onboardingSubscriptionStatus: 'PENDING_SUBSCRIPTION',
          seatLimit: 10,
          primaryAdminUserId: adminUser?.id ?? null,
          firstLoginCompletedAt: now,
        })
        .returning();

      if (resolvedWorkLga) {
        await tx
          .insert(organizationAttendancePolicies)
          .values({
            organizationId: insertedOrg.id,
            defaultLgaCode: resolvedWorkLga.lgaCode,
            defaultStateName: resolvedWorkLga.stateName,
            defaultLgaName: resolvedWorkLga.lgaName,
            updatedByUserId: input.actorUserId,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [organizationAttendancePolicies.organizationId],
            set: {
              defaultLgaCode: resolvedWorkLga.lgaCode,
              defaultStateName: resolvedWorkLga.stateName,
              defaultLgaName: resolvedWorkLga.lgaName,
              updatedByUserId: input.actorUserId,
              updatedAt: now,
            },
          });
      }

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
            displayName: input.initialAdminName?.trim() || 'Team Admin',
            platformRole: 'org_admin',
            accountStatus: useActivationInviteFlow ? 'pending_activation' : 'active',
          })
          .returning();

        if (!useActivationInviteFlow) {
          const hashToStore =
            passwordHashToProvision ??
            (await hashPassword(
              (generatedInitialPassword = generateTemporaryPassword(14)),
            ));
          const tempExpiresAt = strictMustChangePassword
            ? new Date(now.getTime() + env.tempCredentialTtlHours * 3600 * 1000)
            : null;

          await tx.insert(userCredentials).values({
            userId: createdAdmin.id,
            passwordHash: hashToStore,
            algorithm: 'scrypt',
            failedAttempts: 0,
            mustChangePassword: strictMustChangePassword,
            optionalPasswordChange: enableOptionalFirstLoginChange,
            tempPasswordExpiresAt: tempExpiresAt,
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
        initialPassword: initialAdminCreatedNew
          ? generatedInitialPassword
          : undefined,
        temporaryPassword: initialAdminCreatedNew
          ? generatedInitialPassword
          : undefined,
        optionalPasswordChange: initialAdminCreatedNew
          ? enableOptionalFirstLoginChange
          : false,
        activationRequired: Boolean(rawInviteToken),
        rawInviteToken,
        inviteExpiresAt: inviteExpiresAtIso,
        invitationId,
        workLgaGeofenceConfigured: Boolean(resolvedWorkLga?.geofenceConfigured),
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
  stateName?: string;
  assignedWorkLgaCode?: string;
}): Promise<PaginatedResult<Organization>> {
  try {
    const offset = (input.page - 1) * input.limit;
    const filters: SQL[] = [isNull(organizations.deletedAt)];

    if (input.search && input.search.trim().length > 0) {
      const pattern = `%${input.search.trim()}%`;
      const searchCond = or(
        ilike(organizations.name, pattern),
        ilike(organizations.orgUid, pattern),
        ilike(organizations.code, pattern),
        ilike(organizations.slug, pattern),
        ilike(organizations.contactEmail, pattern),
        ilike(organizations.country, pattern),
        ilike(organizations.stateName, pattern),
        ilike(organizations.lgaName, pattern),
        ilike(organizations.assignedWorkLgaName, pattern),
        ilike(organizations.assignedWorkStateName, pattern),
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

    if (input.stateName && input.stateName.trim().length > 0) {
      filters.push(
        or(
          ilike(organizations.stateName, `%${input.stateName.trim()}%`),
          ilike(
            organizations.assignedWorkStateName,
            `%${input.stateName.trim()}%`,
          ),
        )!,
      );
    }

    if (input.assignedWorkLgaCode && input.assignedWorkLgaCode.trim().length > 0) {
      filters.push(
        eq(
          organizations.assignedWorkLgaCode,
          input.assignedWorkLgaCode.trim().toUpperCase(),
        ),
      );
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
            accountStatus: users.accountStatus,
            platformRole: users.platformRole,
          })
          .from(users)
          .where(inArray(users.id, adminIds));

        const credByUserId = new Map<
          number,
          {
            passwordHash: string;
            mustChangePassword: boolean;
            tempPasswordExpiresAt: Date | null;
          }
        >();

        if (input.platformRole === 'super_admin') {
          const credRows = await db
            .select({
              userId: userCredentials.userId,
              passwordHash: userCredentials.passwordHash,
              mustChangePassword: userCredentials.mustChangePassword,
              tempPasswordExpiresAt: userCredentials.tempPasswordExpiresAt,
            })
            .from(userCredentials)
            .where(inArray(userCredentials.userId, adminIds));

          for (const cred of credRows) {
            credByUserId.set(cred.userId, cred);
          }
        }

        await Promise.all(
          adminUsers.map(async (admin) => {
            const isProtectedSuperAdmin =
              admin.platformRole === 'super_admin' ||
              isLockedSuperAdminEmail(admin.email);
            const baseSummary: OrganizationAdminSummary = {
              userId: String(admin.id),
              loginId: admin.loginId ?? null,
              assignedUid: admin.assignedUid ?? null,
              email: admin.email,
              displayName: admin.displayName,
              role: 'org_admin',
              status:
                admin.accountStatus === 'pending_activation' ||
                admin.accountStatus === 'invited'
                  ? 'invited'
                  : 'active',
              isProtectedSuperAdmin,
            };

            if (input.platformRole === 'super_admin' && !isProtectedSuperAdmin) {
              const credMeta = await resolveAdminCredentialMeta(
                admin.accountStatus,
                credByUserId.get(admin.id),
              );
              Object.assign(baseSummary, credMeta);
            }

            primaryAdminMap.set(admin.id, baseSummary);
          }),
        );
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
  options?: { includeSuperAdminCredentialMeta?: boolean },
): Promise<OrganizationProfileDetails | null> {
  try {
    const orgRows = await db
      .select()
      .from(organizations)
      .where(
        and(eq(organizations.id, organizationId), isNull(organizations.deletedAt)),
      )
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
    let primaryAdminAccountStatus = 'active';
    if (org.primaryAdminUserId !== null) {
      const adminRows = await db
        .select({
          id: users.id,
          loginId: users.loginId,
          assignedUid: users.assignedUid,
          email: users.email,
          displayName: users.displayName,
          accountStatus: users.accountStatus,
          platformRole: users.platformRole,
        })
        .from(users)
        .where(eq(users.id, org.primaryAdminUserId))
        .limit(1);

      if (adminRows[0]) {
        primaryAdminAccountStatus = adminRows[0].accountStatus;
        primaryAdmin = {
          userId: String(adminRows[0].id),
          loginId: adminRows[0].loginId ?? null,
          assignedUid: adminRows[0].assignedUid ?? null,
          email: adminRows[0].email,
          displayName: adminRows[0].displayName,
          role: 'org_admin',
          status:
            adminRows[0].accountStatus === 'pending_activation' ||
            adminRows[0].accountStatus === 'invited'
              ? 'invited'
              : 'active',
          isProtectedSuperAdmin:
            adminRows[0].platformRole === 'super_admin' ||
            isLockedSuperAdminEmail(adminRows[0].email),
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
          accountStatus: users.accountStatus,
          platformRole: users.platformRole,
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
        primaryAdminAccountStatus = fallbackAdminRows[0].accountStatus;
        primaryAdmin = {
          userId: String(fallbackAdminRows[0].userId),
          loginId: fallbackAdminRows[0].loginId ?? null,
          assignedUid: fallbackAdminRows[0].assignedUid ?? null,
          email: fallbackAdminRows[0].email,
          displayName: fallbackAdminRows[0].displayName,
          role: 'org_admin',
          status: 'active',
          isProtectedSuperAdmin:
            fallbackAdminRows[0].platformRole === 'super_admin' ||
            isLockedSuperAdminEmail(fallbackAdminRows[0].email),
        };
      }
    }

    if (
      primaryAdmin &&
      !primaryAdmin.isProtectedSuperAdmin &&
      options?.includeSuperAdminCredentialMeta
    ) {
      const [credRow] = await db
        .select({
          passwordHash: userCredentials.passwordHash,
          mustChangePassword: userCredentials.mustChangePassword,
          tempPasswordExpiresAt: userCredentials.tempPasswordExpiresAt,
        })
        .from(userCredentials)
        .where(eq(userCredentials.userId, Number(primaryAdmin.userId)))
        .limit(1);

      const credMeta = await resolveAdminCredentialMeta(
        primaryAdminAccountStatus,
        credRow,
      );
      primaryAdmin = {
        ...primaryAdmin,
        ...credMeta,
      };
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
  stateName?: string | null;
  lgaName?: string | null;
  organizationType?: OrganizationType;
  subscriptionReference?: string | null;
  orgPrefix?: string | null;
}): Promise<Organization | null> {
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(
          and(
            eq(organizations.id, input.organizationId),
            isNull(organizations.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        return null;
      }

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
        const nextEmail = input.contactEmail
          ? input.contactEmail.trim().toLowerCase()
          : null;
        if (nextEmail) {
          const [dup] = await tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(
              and(
                eq(organizations.contactEmail, nextEmail),
                ne(organizations.id, input.organizationId),
                isNull(organizations.deletedAt),
              ),
            )
            .limit(1);
          if (dup) {
            throw new OrganizationDomainError(
              'DUPLICATE_CONTACT_EMAIL',
              'Another active organization is already using that email address.',
            );
          }
        }
        updates.contactEmail = nextEmail;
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
      if (input.stateName !== undefined) {
        updates.stateName = input.stateName ? input.stateName.trim() : null;
      }
      if (input.lgaName !== undefined) {
        updates.lgaName = input.lgaName ? input.lgaName.trim() : null;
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
    const result = await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(organizations)
        .where(
          and(
            eq(organizations.id, input.organizationId),
            isNull(organizations.deletedAt),
          ),
        )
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

      const now = new Date();
      const [updated] = await tx
        .update(organizations)
        .set({
          status: input.targetStatus,
          updatedAt: now,
        })
        .where(eq(organizations.id, input.organizationId))
        .returning();

      if (
        input.targetStatus === 'SUSPENDED' ||
        input.targetStatus === 'INACTIVE' ||
        input.targetStatus === 'CLOSED'
      ) {
        const memberRows = await tx
          .select({ userId: organizationMemberships.userId })
          .from(organizationMemberships)
          .innerJoin(users, eq(organizationMemberships.userId, users.id))
          .where(
            and(
              eq(organizationMemberships.organizationId, input.organizationId),
              sql`${users.platformRole} <> 'super_admin'`,
            ),
          );
        const memberUserIds = Array.from(
          new Set(memberRows.map((m) => m.userId)),
        );

        await tx
          .update(authSessions)
          .set({
            revokedAt: now,
            revokedReason: `organization_${input.targetStatus.toLowerCase()}`,
          })
          .where(
            and(
              isNull(authSessions.revokedAt),
              memberUserIds.length > 0
                ? or(
                    eq(authSessions.activeOrganizationId, input.organizationId),
                    inArray(authSessions.userId, memberUserIds),
                  )
                : eq(authSessions.activeOrganizationId, input.organizationId),
            ),
          );
      }

      return {
        previousStatus,
        organization: mapOrganizationRow(updated),
      };
    });

    if (
      input.targetStatus === 'SUSPENDED' &&
      result.previousStatus !== 'SUSPENDED'
    ) {
      await raiseSecurityAlert({
        alertCode: 'ORG_SUSPENDED',
        severity: 'HIGH',
        category: 'tenant',
        organizationId: input.organizationId,
        title: `Organization ${result.organization.name} suspended`,
        message: `Organization ${result.organization.name} (${result.organization.code}) transitioned from ${result.previousStatus} to SUSPENDED; active member sessions were revoked.`,
        dispatchEmail: true,
      }).catch(() => undefined);
    }

    return result;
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
        .where(
          and(
            eq(organizations.id, input.organizationId),
            isNull(organizations.deletedAt),
          ),
        )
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

export async function updateOrganizationWorkLga(input: {
  organizationId: number;
  assignedWorkLgaCode: string;
  requireBoundaryConfigured?: boolean;
  actorUserId: number;
}): Promise<{
  organization: Organization;
  previousWorkLgaCode: string | null;
  geofenceConfigured: boolean;
}> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.id, input.organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new OrganizationDomainError(
        'ORG_NOT_FOUND',
        'Organization was not found.',
      );
    }

    const resolved = await resolveAndValidateWorkLgaTx(tx, {
      assignedWorkLgaCode: input.assignedWorkLgaCode,
      requireBoundaryConfigured: input.requireBoundaryConfigured,
    });

    if (!resolved) {
      throw new OrganizationDomainError(
        'INVALID_WORK_LGA',
        'A valid Nigerian Work LGA code must be selected.',
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(organizations)
      .set({
        assignedWorkLgaCode: resolved.lgaCode,
        assignedWorkStateName: resolved.stateName,
        assignedWorkLgaName: resolved.lgaName,
        geofenceConfigured: resolved.geofenceConfigured,
        updatedAt: now,
      })
      .where(eq(organizations.id, input.organizationId))
      .returning();

    await tx
      .insert(organizationAttendancePolicies)
      .values({
        organizationId: input.organizationId,
        defaultLgaCode: resolved.lgaCode,
        defaultStateName: resolved.stateName,
        defaultLgaName: resolved.lgaName,
        updatedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [organizationAttendancePolicies.organizationId],
        set: {
          defaultLgaCode: resolved.lgaCode,
          defaultStateName: resolved.stateName,
          defaultLgaName: resolved.lgaName,
          updatedByUserId: input.actorUserId,
          updatedAt: now,
        },
      });

    return {
      organization: mapOrganizationRow(updated),
      previousWorkLgaCode: existing.assignedWorkLgaCode ?? null,
      geofenceConfigured: resolved.geofenceConfigured,
    };
  });
}

export async function correctOrganizationEmailIdentity(input: {
  organizationId: number;
  newEmail: string;
  syncPrimaryAdminEmail?: boolean;
}): Promise<{
  organization: Organization;
  previousEmail: string | null;
  newEmail: string;
  primaryAdminSynced: boolean;
}> {
  const normalizedNewEmail = input.newEmail.trim().toLowerCase();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.id, input.organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new OrganizationDomainError(
        'ORG_NOT_FOUND',
        'Organization was not found.',
      );
    }

    const [dupOrg] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(
        and(
          eq(organizations.contactEmail, normalizedNewEmail),
          ne(organizations.id, input.organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);

    if (dupOrg) {
      throw new OrganizationDomainError(
        'DUPLICATE_CONTACT_EMAIL',
        'Another active organization is already registered with that email address.',
      );
    }

    const now = new Date();
    let primaryAdminSynced = false;

    if (input.syncPrimaryAdminEmail && existing.primaryAdminUserId !== null) {
      const [primaryAdmin] = await tx
        .select({ id: users.id, email: users.email, platformRole: users.platformRole })
        .from(users)
        .where(eq(users.id, existing.primaryAdminUserId))
        .limit(1);

      if (
        primaryAdmin &&
        (primaryAdmin.platformRole === 'super_admin' ||
          isLockedSuperAdminEmail(primaryAdmin.email))
      ) {
        throw new OrganizationDomainError(
          'CANNOT_DOWNGRADE_SUPER_ADMIN',
          `The permanent Super Admin email (${LOCKED_SUPER_ADMIN_EMAIL}) cannot be modified.`,
        );
      }

      if (isLockedSuperAdminEmail(normalizedNewEmail)) {
        throw new OrganizationDomainError(
          'DUPLICATE_CONTACT_EMAIL',
          `${LOCKED_SUPER_ADMIN_EMAIL} is reserved exclusively for the platform Super Admin account.`,
        );
      }

      const [dupUser] = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.email, normalizedNewEmail),
            ne(users.id, existing.primaryAdminUserId),
          ),
        )
        .limit(1);

      if (dupUser) {
        throw new OrganizationDomainError(
          'DUPLICATE_CONTACT_EMAIL',
          'Another platform user account is already using that email address.',
        );
      }

      await tx
        .update(users)
        .set({
          email: normalizedNewEmail,
          updatedAt: now,
        })
        .where(eq(users.id, existing.primaryAdminUserId));
      primaryAdminSynced = true;
    }

    const [updated] = await tx
      .update(organizations)
      .set({
        contactEmail: normalizedNewEmail,
        updatedAt: now,
      })
      .where(eq(organizations.id, input.organizationId))
      .returning();

    return {
      organization: mapOrganizationRow(updated),
      previousEmail: existing.contactEmail ?? null,
      newEmail: normalizedNewEmail,
      primaryAdminSynced,
    };
  });
}

export async function getOrganizationDeleteImpact(
  organizationId: number,
): Promise<OrganizationDeleteImpact | null> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(
      and(eq(organizations.id, organizationId), isNull(organizations.deletedAt)),
    )
    .limit(1);

  if (!org) {
    return null;
  }

  const [
    [membersRow],
    [activeMembersWhoLoggedInRow],
    [activeSubsRow],
    [subsRow],
    [paymentsRow],
    [submissionsRow],
    [attendanceRow],
    [gpsRow],
    [filesRow],
    [validationRow],
    [collectRecordsRow],
    [collectFormsRow],
    [analysesRow],
    [reportsRow],
    [orgAuditRow],
    [globalAuditRow],
  ] = await Promise.all([
    db
      .select({ total: count() })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          ne(organizationMemberships.status, 'revoked'),
        ),
      ),
    db
      .select({ total: count() })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          ne(organizationMemberships.status, 'revoked'),
          sql`${users.lastLoginAt} IS NOT NULL`,
        ),
      ),
    db
      .select({ total: count() })
      .from(organizationSubscriptions)
      .where(
        and(
          eq(organizationSubscriptions.organizationId, organizationId),
          eq(organizationSubscriptions.status, 'ACTIVE'),
        ),
      ),
    db
      .select({ total: count() })
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(paymentTransactions)
      .where(eq(paymentTransactions.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(submissions)
      .where(eq(submissions.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(attendanceSessions)
      .where(eq(attendanceSessions.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(gpsCaptureLogs)
      .where(eq(gpsCaptureLogs.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(storedFiles)
      .where(eq(storedFiles.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(validationJobs)
      .where(eq(validationJobs.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(collectRecords)
      .where(eq(collectRecords.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(collectForms)
      .where(eq(collectForms.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(savedAnalyses)
      .where(eq(savedAnalyses.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(savedReports)
      .where(eq(savedReports.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(organizationAuditEvents)
      .where(eq(organizationAuditEvents.organizationId, organizationId)),
    db
      .select({ total: count() })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, organizationId)),
  ]);

  const memberCount = Number(membersRow?.total ?? 0);
  const loggedInMembers = Number(activeMembersWhoLoggedInRow?.total ?? 0);
  const activeSubscriptionCount = Number(activeSubsRow?.total ?? 0);
  const subscriptionCount = Number(subsRow?.total ?? 0);
  const paymentTransactionCount = Number(paymentsRow?.total ?? 0);
  const submissionCount = Number(submissionsRow?.total ?? 0);
  const attendanceSessionCount = Number(attendanceRow?.total ?? 0);
  const gpsCaptureLogCount = Number(gpsRow?.total ?? 0);
  const storedFileCount = Number(filesRow?.total ?? 0);
  const validationJobCount = Number(validationRow?.total ?? 0);
  const collectRecordCount = Number(collectRecordsRow?.total ?? 0);
  const collectFormCount = Number(collectFormsRow?.total ?? 0);
  const savedAnalysisCount = Number(analysesRow?.total ?? 0);
  const savedReportCount = Number(reportsRow?.total ?? 0);
  const auditEventCount =
    Number(orgAuditRow?.total ?? 0) + Number(globalAuditRow?.total ?? 0);

  const blockReasons: string[] = [];
  if (memberCount > 1 || loggedInMembers > 0) {
    blockReasons.push(
      `${memberCount} member assignment(s) (${loggedInMembers} signed-in user account(s))`,
    );
  }
  if (subscriptionCount > 0 || paymentTransactionCount > 0) {
    blockReasons.push(
      `${subscriptionCount} subscription record(s) and ${paymentTransactionCount} payment transaction(s)`,
    );
  }
  if (submissionCount > 0) {
    blockReasons.push(`${submissionCount} submission record(s)`);
  }
  if (attendanceSessionCount > 0 || gpsCaptureLogCount > 0) {
    blockReasons.push(
      `${attendanceSessionCount} attendance session(s) and ${gpsCaptureLogCount} GPS capture log(s)`,
    );
  }
  if (storedFileCount > 0) {
    blockReasons.push(`${storedFileCount} stored file(s)`);
  }
  if (
    validationJobCount > 0 ||
    collectRecordCount > 0 ||
    collectFormCount > 0 ||
    savedAnalysisCount > 0 ||
    savedReportCount > 0
  ) {
    blockReasons.push(
      `${validationJobCount} validation job(s), ${collectFormCount + collectRecordCount} collect item(s), ${savedAnalysisCount} analysis item(s), and ${savedReportCount} report(s)`,
    );
  }

  const protectedRecordCount =
    subscriptionCount +
    paymentTransactionCount +
    submissionCount +
    attendanceSessionCount +
    gpsCaptureLogCount +
    storedFileCount +
    validationJobCount +
    collectRecordCount +
    collectFormCount +
    savedAnalysisCount +
    savedReportCount +
    (memberCount > 1 || loggedInMembers > 0 ? memberCount : 0);

  const canHardDelete = blockReasons.length === 0;
  const status = normalizeOrganizationStatus(org.status);
  const recommendedActions: ('suspend' | 'close' | 'archive')[] =
    status === 'CLOSED'
      ? ['archive']
      : ['suspend', 'close', 'archive'];

  return {
    organizationId: String(org.id),
    organizationName: org.name,
    orgUid: org.orgUid ?? null,
    status,
    memberCount,
    activeSubscriptionCount,
    subscriptionCount,
    paymentTransactionCount,
    submissionCount,
    attendanceSessionCount,
    gpsCaptureLogCount,
    storedFileCount,
    validationJobCount,
    collectRecordCount,
    collectFormCount,
    savedAnalysisCount,
    savedReportCount,
    auditEventCount,
    protectedRecordCount,
    canHardDelete,
    recommendedActions,
    blockReasons,
  };
}

export async function resetOrganizationPrimaryAdminCredentials(input: {
  organizationId: number;
  mode: 'default' | 'custom';
  newPassword?: string | null;
  actorUserId: number;
}): Promise<ResetOrganizationAdminCredentialsResult> {
  let rawPasswordToHash = DEFAULT_INITIAL_PASSWORD;
  if (input.mode === 'custom') {
    const candidate = input.newPassword?.trim() ?? '';
    const strength = validatePasswordStrength(candidate);
    if (!strength.valid) {
      throw new OrganizationDomainError(
        'INVALID_INITIAL_ADMIN_DATA',
        strength.errors.join(' '),
      );
    }
    rawPasswordToHash = candidate;
  }

  const newPasswordHash = await hashPassword(rawPasswordToHash);
  const now = new Date();

  return db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.id, input.organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);

    if (!org) {
      throw new OrganizationDomainError(
        'ORG_NOT_FOUND',
        'Organization was not found.',
      );
    }

    let adminUser: typeof users.$inferSelect | undefined;
    if (org.primaryAdminUserId !== null) {
      [adminUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, org.primaryAdminUserId))
        .limit(1);
    }

    if (!adminUser) {
      const [fallback] = await tx
        .select({ user: users })
        .from(organizationMemberships)
        .innerJoin(users, eq(organizationMemberships.userId, users.id))
        .where(
          and(
            eq(organizationMemberships.organizationId, input.organizationId),
            eq(organizationMemberships.role, 'org_admin'),
            ne(organizationMemberships.status, 'revoked'),
            ne(users.platformRole, 'super_admin'),
          ),
        )
        .limit(1);
      adminUser = fallback?.user;
    }

    if (!adminUser) {
      throw new OrganizationDomainError(
        'TARGET_USER_NOT_FOUND',
        'No primary Team Admin account is assigned to this organization.',
      );
    }

    if (
      adminUser.platformRole === 'super_admin' ||
      isLockedSuperAdminEmail(adminUser.email)
    ) {
      throw new OrganizationDomainError(
        'CANNOT_DOWNGRADE_SUPER_ADMIN',
        'Super Admin account passwords cannot be reset from the organization panel. Assign a dedicated Team Admin to this organization first.',
      );
    }

    if (
      adminUser.accountStatus === 'pending_activation' ||
      adminUser.accountStatus === 'invited' ||
      adminUser.accountStatus === 'locked'
    ) {
      const [activated] = await tx
        .update(users)
        .set({ accountStatus: 'active', updatedAt: now })
        .where(eq(users.id, adminUser.id))
        .returning();
      adminUser = activated;
    }

    const [existingMembership] = await tx
      .select()
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, org.id),
          eq(organizationMemberships.userId, adminUser.id),
        ),
      )
      .limit(1);

    if (!existingMembership) {
      throw new OrganizationDomainError(
        'MEMBERSHIP_MISSING',
        'The assigned primary Team Admin is missing an organization membership record. Re-assign the Team Admin through organization administration before resetting credentials.',
      );
    }

    let membershipStatus = normalizeMembershipStatus(existingMembership.status);
    if (membershipStatus === 'invited') {
      await tx
        .update(organizationMemberships)
        .set({ status: 'active', updatedAt: now })
        .where(eq(organizationMemberships.id, existingMembership.id));
      membershipStatus = 'active';
    }

    await tx
      .insert(userCredentials)
      .values({
        userId: adminUser.id,
        passwordHash: newPasswordHash,
        algorithm: 'scrypt',
        failedAttempts: 0,
        lockedUntil: null,
        mustChangePassword: false,
        optionalPasswordChange: false,
        tempPasswordExpiresAt: null,
        passwordChangedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [userCredentials.userId],
        set: {
          passwordHash: newPasswordHash,
          algorithm: 'scrypt',
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
          optionalPasswordChange: false,
          tempPasswordExpiresAt: null,
          passwordChangedAt: now,
          updatedAt: now,
        },
      });

    const revokedRows = await tx
      .update(authSessions)
      .set({
        revokedAt: now,
        revokedReason: 'admin_credential_reset',
      })
      .where(
        and(
          eq(authSessions.userId, adminUser.id),
          isNull(authSessions.revokedAt),
        ),
      )
      .returning({ id: authSessions.id });

    const usesDefaultPassword = input.mode === 'default';
    return {
      organizationId: String(org.id),
      organizationName: org.name,
      orgUid: org.orgUid ?? null,
      organizationEmail: org.contactEmail ?? null,
      primaryAdmin: {
        userId: String(adminUser.id),
        loginId: adminUser.loginId ?? null,
        assignedUid: adminUser.assignedUid ?? null,
        email: adminUser.email,
        displayName: adminUser.displayName,
        role: normalizeMemberRole(existingMembership.role),
        status: membershipStatus,
        accountStatus: normalizeAccountStatus(adminUser.accountStatus),
        mustChangePassword: false,
        usesDefaultPassword,
        defaultPassword: usesDefaultPassword ? DEFAULT_INITIAL_PASSWORD : null,
        credentialStatus: usesDefaultPassword ? 'default' : 'custom',
      },
      mode: input.mode,
      defaultPassword: usesDefaultPassword ? DEFAULT_INITIAL_PASSWORD : null,
      revokedSessions: revokedRows.length,
    };
  });
}

export async function deleteOrArchiveOrganization(input: {
  organizationId: number;
  mode: 'delete' | 'archive';
  force?: boolean;
  reason?: string | null;
  actorUserId: number;
}): Promise<{
  outcome: 'deleted' | 'archived';
  organization: Organization;
  impact: OrganizationDeleteImpact;
}> {
  const impact = await getOrganizationDeleteImpact(input.organizationId);
  if (!impact) {
    throw new OrganizationDomainError(
      'ORG_NOT_FOUND',
      'Organization was not found or has already been removed.',
    );
  }

  if (input.mode === 'delete' && !impact.canHardDelete && !input.force) {
    throw new OrganizationDomainError(
      'DELETE_BLOCKED',
      `Organization cannot be deleted because protected records exist (${impact.blockReasons.join('; ')}). Suspend, close, or archive this organization instead to preserve history.`,
    );
  }

  return db.transaction(async (tx) => {
    const now = new Date();
    const memberRows = await tx
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          sql`${users.platformRole} <> 'super_admin'`,
        ),
      );
    const memberUserIds = Array.from(new Set(memberRows.map((m) => m.userId)));

    await tx
      .update(authSessions)
      .set({
        revokedAt: now,
        revokedReason:
          input.mode === 'delete'
            ? 'organization_deleted'
            : 'organization_archived',
      })
      .where(
        and(
          isNull(authSessions.revokedAt),
          memberUserIds.length > 0
            ? or(
                eq(authSessions.activeOrganizationId, input.organizationId),
                inArray(authSessions.userId, memberUserIds),
              )
            : eq(authSessions.activeOrganizationId, input.organizationId),
        ),
      );

    // Safe archival / soft-delete never triggers ON DELETE CASCADE on financial, audit, or attendance records.
    const [updated] = await tx
      .update(organizations)
      .set({
        status: 'CLOSED',
        archivedAt: now,
        deletedAt: input.mode === 'delete' ? now : null,
        deletedByUserId: input.mode === 'delete' ? input.actorUserId : null,
        deletionReason: input.reason?.trim() || null,
        updatedAt: now,
      })
      .where(eq(organizations.id, input.organizationId))
      .returning();

    return {
      outcome: input.mode === 'delete' ? 'deleted' : 'archived',
      organization: mapOrganizationRow(updated),
      impact,
    };
  });
}

export async function listEligibleAdminCandidates(input: {
  search?: string;
  organizationId?: number;
  limit?: number;
}): Promise<readonly EligibleAdminCandidate[]> {
  const limit = Math.min(Math.max(1, input.limit ?? 20), 50);
  const filters: SQL[] = [
    ne(users.platformRole, 'super_admin'),
    eq(users.accountStatus, 'active'),
  ];

  if (input.search && input.search.trim().length > 0) {
    const pattern = `%${input.search.trim()}%`;
    const cond = or(
      ilike(users.email, pattern),
      ilike(users.displayName, pattern),
      ilike(users.assignedUid, pattern),
      ilike(users.loginId, pattern),
    );
    if (cond) {
      filters.push(cond);
    }
  }

  const candidateRows = await db
    .select()
    .from(users)
    .where(and(...filters))
    .orderBy(desc(users.createdAt))
    .limit(limit);

  if (candidateRows.length === 0) {
    return [];
  }

  const membershipByUserId = new Map<number, OrganizationMemberRole>();
  if (input.organizationId) {
    const memberships = await db
      .select({
        userId: organizationMemberships.userId,
        role: organizationMemberships.role,
      })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, input.organizationId),
          inArray(
            organizationMemberships.userId,
            candidateRows.map((u) => u.id),
          ),
          ne(organizationMemberships.status, 'revoked'),
        ),
      );
    for (const m of memberships) {
      membershipByUserId.set(m.userId, normalizeMemberRole(m.role));
    }
  }

  return candidateRows.map((u) => {
    const existingRole = membershipByUserId.get(u.id) ?? null;
    return {
      userId: String(u.id),
      assignedUid: u.assignedUid ?? null,
      loginId: u.loginId ?? null,
      email: u.email,
      displayName: u.displayName ?? null,
      accountStatus: normalizeAccountStatus(u.accountStatus),
      platformRole:
        u.platformRole === 'org_admin'
          ? 'org_admin'
          : u.platformRole === 'super_admin'
            ? 'super_admin'
            : 'org_user',
      alreadyMember: existingRole !== null,
      currentOrgRole: existingRole,
    };
  });
}
