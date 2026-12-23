import crypto from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  organizationMemberPermissions,
  organizationMemberships,
  organizations,
  personnelProfiles,
  registrationNotifications,
  roleDefinitions,
  staffRegistrationLinks,
  userCredentials,
  userRegistrationRequests,
  userRoleAssignments,
  users,
} from '../../db/schema.ts';
import { getActiveSubscriptionForEnforcement } from '../../db/subscriptionRepository.ts';
import { notifyOrganizationAdminsEvent } from '../../db/submissionRepository.ts';
import {
  DEFAULT_ORG_USER_PERMISSIONS,
  UserDomainError,
  assertSeatPolicyAllowsAddition,
  getOrganizationSeatPolicy,
  isPermissionAllowedBySubscription,
} from '../../db/userManagementRepository.ts';
import { auditLogger } from './platformServices.ts';
import {
  generateOpaqueToken,
  generateTemporaryPassword,
  hashPassword,
  hashToken,
} from '../auth/password.ts';
import {
  dispatchRegistrationEmailNotification,
  getAppBaseUrl,
  retryRegistrationNotificationDelivery,
} from './registrationNotificationService.ts';
import { allocateNextMemberUidTx } from './uidService.ts';
import {
  decryptSensitivePayload,
  encryptSensitivePayload,
} from './verificationService.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ApproveUserRegistrationResult,
  OrganizationMemberRecord,
  OrganizationStatus,
  PlatformRole,
  PublicRegistrationOrganizationInfo,
  PublicUserRegistrationConfirmation,
  RegistrationNotificationRecord,
  RegistrationNotificationStatus,
  StaffRegistrationLinkDetailBundle,
  StaffRegistrationLinkRecord,
  StaffRegistrationLinkStatus,
  UserRegistrationRequestRecord,
  UserRegistrationRequestStatus,
  UserRegistrationSummaryCounts,
} from '../../shared/types/tenant.ts';

export const PERMANENT_USER_UID_EMAIL_SENTENCE =
  'Your User UID is your permanent login identity. Use your UID and password whenever you log in. You may change your password whenever you wish.';

export class UserRegistrationDomainError extends Error {
  public readonly reason:
    | 'ORG_NOT_FOUND'
    | 'ORG_NOT_ACTIVE'
    | 'REQUEST_NOT_FOUND'
    | 'DUPLICATE_PENDING_REQUEST'
    | 'CONFLICTING_ACCOUNT'
    | 'ALREADY_PROCESSED'
    | 'INVALID_INPUT'
    | 'CANNOT_RETRY_UNAPPROVED'
    | 'LINK_NOT_FOUND'
    | 'LINK_EXPIRED'
    | 'LINK_REVOKED'
    | 'LINK_LIMIT_REACHED'
    | 'LINK_INACTIVE';

  constructor(reason: UserRegistrationDomainError['reason'], message: string) {
    super(message);
    this.name = 'UserRegistrationDomainError';
    this.reason = reason;
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_ALLOWED_PATTERN = /^[+0-9()\s-]{7,32}$/;

function normalizeOrgStatus(value: string): OrganizationStatus {
  if (
    value === 'PENDING' ||
    value === 'ACTIVE' ||
    value === 'SUSPENDED' ||
    value === 'INACTIVE' ||
    value === 'CLOSED'
  ) {
    return value;
  }
  return 'PENDING';
}

function normalizeRequestStatus(value: string): UserRegistrationRequestStatus {
  if (value === 'APPROVED' || value === 'REJECTED' || value === 'PENDING') {
    return value;
  }
  return 'PENDING';
}

function normalizeNotificationStatus(
  value: string,
): RegistrationNotificationStatus {
  if (
    value === 'PENDING' ||
    value === 'PROCESSING' ||
    value === 'SENT' ||
    value === 'FAILED' ||
    value === 'EXPIRED' ||
    value === 'COMPLETED'
  ) {
    return value;
  }
  return 'PENDING';
}

export function validateRegistrationFields(input: {
  fullName: string;
  email: string;
  phoneNumber: string;
}): {
  fullName: string;
  email: string;
  phoneNumber: string;
} {
  const fullName = input.fullName.trim().replace(/\s+/g, ' ');
  const email = input.email.trim().toLowerCase();
  const phoneNumber = input.phoneNumber.trim().replace(/\s+/g, ' ');

  if (fullName.length < 2 || fullName.length > 80) {
    throw new UserRegistrationDomainError(
      'INVALID_INPUT',
      'Full Name must be between 2 and 80 characters.',
    );
  }
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new UserRegistrationDomainError(
      'INVALID_INPUT',
      'Please enter a valid Email Address.',
    );
  }
  const digitsOnly = phoneNumber.replace(/\D/g, '');
  if (
    !PHONE_ALLOWED_PATTERN.test(phoneNumber) ||
    digitsOnly.length < 7 ||
    digitsOnly.length > 15
  ) {
    throw new UserRegistrationDomainError(
      'INVALID_INPUT',
      'Please enter a valid Phone Number (7 to 15 digits).',
    );
  }

  return { fullName, email, phoneNumber };
}

async function findAuthorizedOrganizationByIdentifier(orgIdentifier: string) {
  const trimmed = orgIdentifier.trim();
  if (!trimmed) {
    throw new UserRegistrationDomainError(
      'ORG_NOT_FOUND',
      'A valid organization registration link or organization code is required.',
    );
  }
  const lowered = trimmed.toLowerCase();

  const [org] = await db
    .select()
    .from(organizations)
    .where(
      and(
        isNull(organizations.deletedAt),
        or(
          sql`lower(${organizations.orgUid}) = ${lowered}`,
          sql`lower(${organizations.code}) = ${lowered}`,
          sql`lower(${organizations.slug}) = ${lowered}`,
        ),
      ),
    )
    .limit(1);

  if (!org) {
    throw new UserRegistrationDomainError(
      'ORG_NOT_FOUND',
      'The requested organization registration link is invalid or unavailable.',
    );
  }

  if (org.status !== 'ACTIVE') {
    throw new UserRegistrationDomainError(
      'ORG_NOT_ACTIVE',
      'This organization is not currently accepting new user registrations.',
    );
  }

  return org;
}

function buildLinkCode(): string {
  return `REG-LNK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function buildRegistrationLinkUrl(rawToken: string): string {
  return `${getAppBaseUrl()}/register?token=${encodeURIComponent(rawToken)}`;
}

function computeEffectiveLinkStatus(
  row: typeof staffRegistrationLinks.$inferSelect,
  now: Date = new Date(),
): StaffRegistrationLinkStatus {
  if (row.status === 'REVOKED' || row.revokedAt) {
    return 'REVOKED';
  }
  if (
    row.status === 'EXPIRED' ||
    (row.expiresAt && row.expiresAt.getTime() <= now.getTime())
  ) {
    return 'EXPIRED';
  }
  if (
    row.status === 'LIMIT_REACHED' ||
    (row.maxRegistrations !== null &&
      row.registrationsCount >= row.maxRegistrations)
  ) {
    return 'LIMIT_REACHED';
  }
  return 'ACTIVE';
}

function assertLinkRowIsUsable(
  row: typeof staffRegistrationLinks.$inferSelect,
  now: Date = new Date(),
): void {
  const effective = computeEffectiveLinkStatus(row, now);
  if (effective === 'REVOKED') {
    throw new UserRegistrationDomainError(
      'LINK_REVOKED',
      'This staff registration link has been revoked by your Organization Administrator.',
    );
  }
  if (effective === 'EXPIRED') {
    throw new UserRegistrationDomainError(
      'LINK_EXPIRED',
      'This staff registration link has expired. Please request a new registration link.',
    );
  }
  if (effective === 'LIMIT_REACHED') {
    throw new UserRegistrationDomainError(
      'LINK_LIMIT_REACHED',
      'This staff registration link has reached its maximum registration limit.',
    );
  }
  if (row.status !== 'ACTIVE') {
    throw new UserRegistrationDomainError(
      'LINK_INACTIVE',
      'This staff registration link is no longer active.',
    );
  }
}

async function hydrateRegistrationLinkRows(
  rows: readonly (typeof staffRegistrationLinks.$inferSelect)[],
  now: Date = new Date(),
): Promise<StaffRegistrationLinkRecord[]> {
  if (rows.length === 0) {
    return [];
  }
  const creatorIds = Array.from(
    new Set(
      rows
        .map((r) => r.createdByUserId)
        .filter((id): id is number => id !== null && id !== undefined),
    ),
  );
  const creatorRows =
    creatorIds.length > 0
      ? await db
          .select({
            id: users.id,
            displayName: users.displayName,
            email: users.email,
          })
          .from(users)
          .where(inArray(users.id, creatorIds))
      : [];
  const creatorMap = new Map(creatorRows.map((u) => [u.id, u]));

  return rows.map((row) => {
    const creator = row.createdByUserId
      ? creatorMap.get(row.createdByUserId)
      : undefined;
    const effectiveStatus = computeEffectiveLinkStatus(row, now);
    const remainingRegistrations =
      row.maxRegistrations !== null
        ? Math.max(0, row.maxRegistrations - row.registrationsCount)
        : null;
    let rawToken = '';
    try {
      rawToken = decryptSensitivePayload(row.tokenEncrypted) ?? '';
    } catch {
      rawToken = '';
    }
    const storedStatus: StaffRegistrationLinkStatus =
      row.status === 'REVOKED' ||
      row.status === 'EXPIRED' ||
      row.status === 'LIMIT_REACHED'
        ? row.status
        : 'ACTIVE';

    return {
      id: String(row.id),
      organizationId: String(row.organizationId),
      linkCode: row.linkCode,
      description: row.description ?? null,
      status: storedStatus,
      effectiveStatus,
      maxRegistrations: row.maxRegistrations ?? null,
      registrationsCount: row.registrationsCount,
      remainingRegistrations,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      createdByUserId: row.createdByUserId ? String(row.createdByUserId) : null,
      createdByName: creator?.displayName || creator?.email || null,
      registrationUrl: rawToken ? buildRegistrationLinkUrl(rawToken) : '',
      isUsable: effectiveStatus === 'ACTIVE',
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

async function resolveLinkAndOrgForPublicInput(input: {
  token?: string | null;
  orgIdentifier?: string | null;
}): Promise<{
  org: typeof organizations.$inferSelect;
  link: typeof staffRegistrationLinks.$inferSelect | null;
}> {
  const token = input.token?.trim() || null;
  const orgIdentifier = input.orgIdentifier?.trim() || null;
  const now = new Date();

  if (token) {
    const tokenHash = hashToken(token);
    const [linkRow] = await db
      .select()
      .from(staffRegistrationLinks)
      .where(eq(staffRegistrationLinks.tokenHash, tokenHash))
      .limit(1);

    if (!linkRow) {
      throw new UserRegistrationDomainError(
        'LINK_NOT_FOUND',
        'This staff registration link is invalid or unavailable.',
      );
    }

    assertLinkRowIsUsable(linkRow, now);

    const [orgRow] = await db
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.id, linkRow.organizationId),
          isNull(organizations.deletedAt),
        ),
      )
      .limit(1);

    if (!orgRow) {
      throw new UserRegistrationDomainError(
        'ORG_NOT_FOUND',
        'The organization associated with this registration link is unavailable.',
      );
    }
    if (orgRow.status !== 'ACTIVE') {
      throw new UserRegistrationDomainError(
        'ORG_NOT_ACTIVE',
        'This organization is not currently accepting new staff registrations.',
      );
    }

    if (orgIdentifier) {
      const lowered = orgIdentifier.toLowerCase();
      const matches =
        orgRow.orgUid?.toLowerCase() === lowered ||
        orgRow.code.toLowerCase() === lowered ||
        orgRow.slug.toLowerCase() === lowered;
      if (!matches) {
        throw new UserRegistrationDomainError(
          'ORG_NOT_FOUND',
          'Organization identifier does not match the registration link.',
        );
      }
    }

    return { org: orgRow, link: linkRow };
  }

  if (orgIdentifier) {
    const orgRow = await findAuthorizedOrganizationByIdentifier(orgIdentifier);
    return { org: orgRow, link: null };
  }

  throw new UserRegistrationDomainError(
    'LINK_NOT_FOUND',
    'A valid staff registration link token or organization code is required.',
  );
}

export async function resolvePublicRegistrationTarget(input: {
  token?: string | null;
  org?: string | null;
}): Promise<PublicRegistrationOrganizationInfo> {
  const { org, link } = await resolveLinkAndOrgForPublicInput({
    token: input.token,
    orgIdentifier: input.org,
  });

  const remaining =
    link && link.maxRegistrations !== null
      ? Math.max(0, link.maxRegistrations - link.registrationsCount)
      : null;

  return {
    organizationName: org.name,
    organizationUid: org.orgUid ?? null,
    registrationCode: org.orgUid ?? org.code,
    status: normalizeOrgStatus(org.status),
    linkCode: link?.linkCode ?? null,
    linkDescription: link?.description ?? null,
    expiresAt: link?.expiresAt ? link.expiresAt.toISOString() : null,
    maxRegistrations: link?.maxRegistrations ?? null,
    registrationsCount: link?.registrationsCount ?? null,
    remainingRegistrations: remaining,
  };
}

export async function resolvePublicRegistrationOrganization(
  orgIdentifier: string,
): Promise<PublicRegistrationOrganizationInfo> {
  return resolvePublicRegistrationTarget({ org: orgIdentifier });
}

export async function createStaffRegistrationLink(input: {
  organizationId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  description?: string | null;
  expiresAt?: string | null;
  maxRegistrations?: number | null;
  requestId?: string;
}): Promise<StaffRegistrationLinkRecord> {
  const now = new Date();
  const [org] = await db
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
    throw new UserRegistrationDomainError(
      'ORG_NOT_FOUND',
      'Organization was not found.',
    );
  }
  if (org.status !== 'ACTIVE') {
    throw new UserRegistrationDomainError(
      'ORG_NOT_ACTIVE',
      'Registration links can only be created for ACTIVE organizations.',
    );
  }

  let parsedExpiresAt: Date | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    const dt = new Date(input.expiresAt);
    if (Number.isNaN(dt.getTime())) {
      throw new UserRegistrationDomainError(
        'INVALID_INPUT',
        'Please provide a valid expiration date and time.',
      );
    }
    if (dt.getTime() <= now.getTime() + 60_000) {
      throw new UserRegistrationDomainError(
        'INVALID_INPUT',
        'Expiration date and time must be in the future.',
      );
    }
    parsedExpiresAt = dt;
  }

  let cleanMax: number | null = null;
  if (input.maxRegistrations !== undefined && input.maxRegistrations !== null) {
    const num = Number(input.maxRegistrations);
    if (!Number.isInteger(num) || num < 1 || num > 10000) {
      throw new UserRegistrationDomainError(
        'INVALID_INPUT',
        'Maximum registrations must be a whole number between 1 and 10,000.',
      );
    }
    cleanMax = num;
  }

  const cleanDescription = input.description?.trim() || null;
  if (cleanDescription && cleanDescription.length > 200) {
    throw new UserRegistrationDomainError(
      'INVALID_INPUT',
      'Link description must be 200 characters or fewer.',
    );
  }

  const rawToken = generateOpaqueToken(24);
  const tokenHash = hashToken(rawToken);
  const tokenEncrypted = encryptSensitivePayload(rawToken);
  const linkCode = buildLinkCode();

  const [created] = await db
    .insert(staffRegistrationLinks)
    .values({
      organizationId: input.organizationId,
      createdByUserId: input.actorUserId,
      linkCode,
      tokenHash,
      tokenEncrypted,
      description: cleanDescription,
      status: 'ACTIVE',
      maxRegistrations: cleanMax,
      registrationsCount: 0,
      expiresAt: parsedExpiresAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'staff_registration_link.created',
    result: 'success',
    targetType: 'staff_registration_link',
    targetId: String(created.id),
    details: {
      linkCode: created.linkCode,
      maxRegistrations: created.maxRegistrations,
      expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  await auditLogger
    .record({
      organizationId: String(input.organizationId),
      actorUserId: String(input.actorUserId),
      actorRole: input.actorRole,
      action: 'staff_registration_link.created',
      resourceType: 'staff_registration_link',
      resourceId: String(created.id),
      metadata: {
        linkCode: created.linkCode,
        maxRegistrations: created.maxRegistrations,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const [hydrated] = await hydrateRegistrationLinkRows([created], now);
  return hydrated;
}

export async function listStaffRegistrationLinks(input: {
  organizationId: number;
}): Promise<StaffRegistrationLinkRecord[]> {
  const rows = await db
    .select()
    .from(staffRegistrationLinks)
    .where(eq(staffRegistrationLinks.organizationId, input.organizationId))
    .orderBy(desc(staffRegistrationLinks.createdAt));

  return hydrateRegistrationLinkRows(rows, new Date());
}

export async function getStaffRegistrationLinkDetail(input: {
  organizationId: number;
  linkId: number;
}): Promise<StaffRegistrationLinkDetailBundle> {
  const [linkRow] = await db
    .select()
    .from(staffRegistrationLinks)
    .where(
      and(
        eq(staffRegistrationLinks.id, input.linkId),
        eq(staffRegistrationLinks.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!linkRow) {
    throw new UserRegistrationDomainError(
      'LINK_NOT_FOUND',
      'Staff registration link was not found in this organization.',
    );
  }

  const reqRows = await db
    .select()
    .from(userRegistrationRequests)
    .where(
      and(
        eq(userRegistrationRequests.organizationId, input.organizationId),
        eq(userRegistrationRequests.registrationLinkId, linkRow.id),
      ),
    )
    .orderBy(desc(userRegistrationRequests.createdAt));

  const [[hydratedLink], requests] = await Promise.all([
    hydrateRegistrationLinkRows([linkRow], new Date()),
    hydrateRequestRecords(reqRows),
  ]);

  return {
    link: hydratedLink,
    requests,
  };
}

export async function revokeStaffRegistrationLink(input: {
  organizationId: number;
  linkId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestId?: string;
}): Promise<StaffRegistrationLinkRecord> {
  const now = new Date();
  const [existing] = await db
    .select()
    .from(staffRegistrationLinks)
    .where(
      and(
        eq(staffRegistrationLinks.id, input.linkId),
        eq(staffRegistrationLinks.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new UserRegistrationDomainError(
      'LINK_NOT_FOUND',
      'Staff registration link was not found in this organization.',
    );
  }

  let updatedRow = existing;
  if (existing.status !== 'REVOKED') {
    const [revoked] = await db
      .update(staffRegistrationLinks)
      .set({
        status: 'REVOKED',
        revokedAt: now,
        revokedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(
        and(
          eq(staffRegistrationLinks.id, input.linkId),
          eq(staffRegistrationLinks.organizationId, input.organizationId),
        ),
      )
      .returning();
    if (revoked) {
      updatedRow = revoked;
    }

    await recordOrganizationAuditEvent({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: 'staff_registration_link.revoked',
      result: 'success',
      targetType: 'staff_registration_link',
      targetId: String(updatedRow.id),
      details: {
        linkCode: updatedRow.linkCode,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  const [hydrated] = await hydrateRegistrationLinkRows([updatedRow], now);
  return hydrated;
}

export async function regenerateStaffRegistrationLink(input: {
  organizationId: number;
  linkId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  description?: string | null;
  expiresAt?: string | null;
  maxRegistrations?: number | null;
  requestId?: string;
}): Promise<{
  revokedPreviousLink: StaffRegistrationLinkRecord;
  newLink: StaffRegistrationLinkRecord;
}> {
  const [existing] = await db
    .select()
    .from(staffRegistrationLinks)
    .where(
      and(
        eq(staffRegistrationLinks.id, input.linkId),
        eq(staffRegistrationLinks.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new UserRegistrationDomainError(
      'LINK_NOT_FOUND',
      'Staff registration link was not found in this organization.',
    );
  }

  const revokedPreviousLink = await revokeStaffRegistrationLink({
    organizationId: input.organizationId,
    linkId: existing.id,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    requestId: input.requestId,
  });

  const newLink = await createStaffRegistrationLink({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    description:
      input.description !== undefined ? input.description : existing.description,
    expiresAt:
      input.expiresAt !== undefined
        ? input.expiresAt
        : existing.expiresAt && existing.expiresAt.getTime() > Date.now() + 60_000
          ? existing.expiresAt.toISOString()
          : null,
    maxRegistrations:
      input.maxRegistrations !== undefined
        ? input.maxRegistrations
        : existing.maxRegistrations,
    requestId: input.requestId,
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'staff_registration_link.regenerated',
    result: 'success',
    targetType: 'staff_registration_link',
    targetId: newLink.id,
    details: {
      previousLinkId: revokedPreviousLink.id,
      previousLinkCode: revokedPreviousLink.linkCode,
      newLinkCode: newLink.linkCode,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return { revokedPreviousLink, newLink };
}

function buildRegistrationReference(orgPrefix?: string | null): string {
  const cleanPrefix = (orgPrefix ?? 'M2')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6) || 'M2';
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `REG-${cleanPrefix}-${rand}`;
}

export function buildSelfRegisteredUserWelcomeEmailBody(input: {
  fullName: string;
  organizationName: string;
  assignedUid: string;
  initialPassword: string;
  loginUrl: string;
}): string {
  return [
    `Welcome to M2 Report, ${input.fullName}!`,
    '',
    `Your registration request for "${input.organizationName}" has been approved by your Organization Administrator.`,
    '',
    `Organization: ${input.organizationName}`,
    `User UID: ${input.assignedUid}`,
    `Initial Password: ${input.initialPassword}`,
    `Application Login Link: ${input.loginUrl}`,
    '',
    'Login Instructions:',
    `1. Open the login portal: ${input.loginUrl}`,
    '2. Select the User login option and enter your User UID and Initial Password above.',
    '3. Changing your password after logging in is optional — you may change your password now or continue without changing.',
    '',
    PERMANENT_USER_UID_EMAIL_SENTENCE,
  ].join('\n');
}

export function buildSelfRegisteredUserReminderEmailBody(input: {
  fullName: string;
  organizationName: string;
  assignedUid: string;
  loginUrl: string;
}): string {
  return [
    `Welcome to M2 Report, ${input.fullName}!`,
    '',
    `Your registration request for "${input.organizationName}" has been approved.`,
    '',
    `Organization: ${input.organizationName}`,
    `User UID: ${input.assignedUid}`,
    `Application Login Link: ${input.loginUrl}`,
    '',
    'Login Instructions:',
    `1. Open the login portal: ${input.loginUrl}`,
    '2. Select the User login option and sign in with your User UID and password.',
    '3. If you do not have your initial password from the approval screen, ask your Organization Administrator or use the Forgot Password option after signing in.',
    '4. Changing your password after logging in is optional — you may update it whenever you wish from your profile or security settings.',
    '',
    PERMANENT_USER_UID_EMAIL_SENTENCE,
  ].join('\n');
}

export async function submitUserRegistrationRequest(input: {
  token?: string | null;
  orgIdentifier?: string | null;
  fullName: string;
  email: string;
  phoneNumber: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string;
}): Promise<PublicUserRegistrationConfirmation> {
  const { org, link } = await resolveLinkAndOrgForPublicInput({
    token: input.token,
    orgIdentifier: input.orgIdentifier,
  });
  const validated = validateRegistrationFields({
    fullName: input.fullName,
    email: input.email,
    phoneNumber: input.phoneNumber,
  });

  const now = new Date();
  const inserted = await db.transaction(async (tx) => {
    const [existingPending] = await tx
      .select({ id: userRegistrationRequests.id })
      .from(userRegistrationRequests)
      .where(
        and(
          eq(userRegistrationRequests.organizationId, org.id),
          eq(userRegistrationRequests.email, validated.email),
          eq(userRegistrationRequests.status, 'PENDING'),
        ),
      )
      .limit(1);

    if (existingPending) {
      throw new UserRegistrationDomainError(
        'DUPLICATE_PENDING_REQUEST',
        'A pending registration request with this email address already exists for this organization.',
      );
    }

    const [existingUser] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, validated.email))
      .limit(1);

    if (existingUser) {
      const [existingMembership] = await tx
        .select({ id: organizationMemberships.id })
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, org.id),
            eq(organizationMemberships.userId, existingUser.id),
          ),
        )
        .limit(1);

      if (existingMembership) {
        throw new UserRegistrationDomainError(
          'CONFLICTING_ACCOUNT',
          'An account with this email address is already registered with this organization.',
        );
      }

      throw new UserRegistrationDomainError(
        'CONFLICTING_ACCOUNT',
        'An account with this email address already exists in the platform and cannot be re-registered.',
      );
    }

    let claimedLinkId: number | null = null;
    if (link) {
      const [claimedLink] = await tx
        .update(staffRegistrationLinks)
        .set({
          registrationsCount: sql`${staffRegistrationLinks.registrationsCount} + 1`,
          status: sql`CASE WHEN ${staffRegistrationLinks.maxRegistrations} IS NOT NULL AND (${staffRegistrationLinks.registrationsCount} + 1) >= ${staffRegistrationLinks.maxRegistrations} THEN 'LIMIT_REACHED' ELSE ${staffRegistrationLinks.status} END`,
          updatedAt: now,
        })
        .where(
          and(
            eq(staffRegistrationLinks.id, link.id),
            eq(staffRegistrationLinks.status, 'ACTIVE'),
            or(
              isNull(staffRegistrationLinks.expiresAt),
              gt(staffRegistrationLinks.expiresAt, now),
            ),
            or(
              isNull(staffRegistrationLinks.maxRegistrations),
              lt(
                staffRegistrationLinks.registrationsCount,
                staffRegistrationLinks.maxRegistrations,
              ),
            ),
          ),
        )
        .returning();

      if (!claimedLink) {
        const [freshLink] = await tx
          .select()
          .from(staffRegistrationLinks)
          .where(eq(staffRegistrationLinks.id, link.id))
          .limit(1);
        if (!freshLink) {
          throw new UserRegistrationDomainError(
            'LINK_NOT_FOUND',
            'This staff registration link is no longer available.',
          );
        }
        assertLinkRowIsUsable(freshLink, now);
        throw new UserRegistrationDomainError(
          'LINK_INACTIVE',
          'This staff registration link is no longer accepting submissions.',
        );
      }

      claimedLinkId = claimedLink.id;
    }

    const requestReference = buildRegistrationReference(org.orgPrefix ?? org.code);

    const [created] = await tx
      .insert(userRegistrationRequests)
      .values({
        requestReference,
        organizationId: org.id,
        registrationLinkId: claimedLinkId,
        fullName: validated.fullName,
        email: validated.email,
        phoneNumber: validated.phoneNumber,
        status: 'PENDING',
        submittedIp: input.ipAddress ?? null,
        submittedUserAgent: input.userAgent?.slice(0, 240) ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return created;
  });

  await recordOrganizationAuditEvent({
    organizationId: org.id,
    actorUserId: null,
    actorRole: null,
    action: 'user_registration.submitted',
    result: 'success',
    targetType: 'user_registration_request',
    targetId: String(inserted.id),
    details: {
      requestReference: inserted.requestReference,
      email: inserted.email,
      organizationUid: org.orgUid ?? null,
      linkCode: link?.linkCode ?? null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  await auditLogger
    .record({
      organizationId: String(org.id),
      actorUserId: null,
      actorRole: null,
      action: 'user_registration.submitted',
      resourceType: 'user_registration_request',
      resourceId: String(inserted.id),
      metadata: {
        requestReference: inserted.requestReference,
        email: inserted.email,
        linkCode: link?.linkCode ?? null,
      },
      requestId: input.requestId,
      ipSummary: input.ipAddress ?? null,
    })
    .catch(() => undefined);

  await notifyOrganizationAdminsEvent({
    organizationId: org.id,
    category: 'staff_registration',
    referenceType: 'user_registration_request',
    referenceId: String(inserted.id),
    targetView: 'users',
    eventType: 'user.registration_requested',
    title: 'New staff registration request',
    message: `${inserted.fullName} (${inserted.email}) requested access via ${link?.linkCode ?? org.orgUid ?? org.code}. Ref: ${inserted.requestReference}.`,
    dedupePrefix: `reg_req:${inserted.id}`,
  }).catch(() => undefined);

  return {
    requestReference: inserted.requestReference,
    fullName: inserted.fullName,
    email: inserted.email,
    phoneNumber: inserted.phoneNumber,
    organizationName: org.name,
    organizationUid: org.orgUid ?? null,
    linkCode: link?.linkCode ?? null,
    status: 'PENDING',
    submittedAt: inserted.createdAt.toISOString(),
  };
}

async function hydrateRequestRecords(
  rows: readonly (typeof userRegistrationRequests.$inferSelect)[],
): Promise<UserRegistrationRequestRecord[]> {
  if (rows.length === 0) {
    return [];
  }

  const orgIds = Array.from(new Set(rows.map((r) => r.organizationId)));
  const reviewerIds = Array.from(
    new Set(
      rows
        .map((r) => r.reviewedByUserId)
        .filter((id): id is number => id !== null && id !== undefined),
    ),
  );
  const notificationIds = Array.from(
    new Set(
      rows
        .map((r) => r.lastNotificationId)
        .filter((id): id is number => id !== null && id !== undefined),
    ),
  );
  const linkIds = Array.from(
    new Set(
      rows
        .map((r) => r.registrationLinkId)
        .filter((id): id is number => id !== null && id !== undefined),
    ),
  );

  const [orgRows, reviewerRows, notifRows, linkRows] = await Promise.all([
    db
      .select({
        id: organizations.id,
        name: organizations.name,
        orgUid: organizations.orgUid,
      })
      .from(organizations)
      .where(inArray(organizations.id, orgIds)),
    reviewerIds.length > 0
      ? db
          .select({
            id: users.id,
            displayName: users.displayName,
            email: users.email,
          })
          .from(users)
          .where(inArray(users.id, reviewerIds))
      : Promise.resolve([]),
    notificationIds.length > 0
      ? db
          .select()
          .from(registrationNotifications)
          .where(inArray(registrationNotifications.id, notificationIds))
      : Promise.resolve([]),
    linkIds.length > 0
      ? db
          .select({
            id: staffRegistrationLinks.id,
            linkCode: staffRegistrationLinks.linkCode,
          })
          .from(staffRegistrationLinks)
          .where(inArray(staffRegistrationLinks.id, linkIds))
      : Promise.resolve([]),
  ]);

  const orgMap = new Map(orgRows.map((o) => [o.id, o]));
  const reviewerMap = new Map(reviewerRows.map((u) => [u.id, u]));
  const notifMap = new Map(notifRows.map((n) => [n.id, n]));
  const linkMap = new Map(linkRows.map((l) => [l.id, l]));

  return rows.map((row) => {
    const org = orgMap.get(row.organizationId);
    const reviewer = row.reviewedByUserId
      ? reviewerMap.get(row.reviewedByUserId)
      : undefined;
    const notif = row.lastNotificationId
      ? notifMap.get(row.lastNotificationId)
      : undefined;
    const regLink = row.registrationLinkId
      ? linkMap.get(row.registrationLinkId)
      : undefined;
    const notifMeta = (notif?.metadata ?? {}) as Record<string, unknown>;

    return {
      id: String(row.id),
      requestReference: row.requestReference,
      organizationId: String(row.organizationId),
      organizationName: org?.name ?? 'Organization',
      organizationUid: org?.orgUid ?? null,
      registrationLinkId: row.registrationLinkId
        ? String(row.registrationLinkId)
        : null,
      registrationLinkCode: regLink?.linkCode ?? null,
      fullName: row.fullName,
      email: row.email,
      phoneNumber: row.phoneNumber,
      status: normalizeRequestStatus(row.status),
      rejectionReason: row.rejectionReason ?? null,
      assignedUid: row.assignedUid ?? null,
      createdUserId: row.createdUserId ? String(row.createdUserId) : null,
      reviewedByUserId: row.reviewedByUserId
        ? String(row.reviewedByUserId)
        : null,
      reviewedByName: reviewer?.displayName || reviewer?.email || null,
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      submittedAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      emailNotification: notif
        ? {
            id: String(notif.id),
            status: normalizeNotificationStatus(notif.status),
            errorMessage: notif.errorMessage ?? null,
            attemptCount: notif.attemptCount,
            requiresConfiguration: Boolean(notifMeta.requiresConfiguration),
            sentAt:
              notif.status === 'SENT'
                ? notif.updatedAt.toISOString()
                : null,
          }
        : null,
    };
  });
}

export async function listRegistrationRequests(input: {
  organizationId?: number;
  status?: UserRegistrationRequestStatus;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<
  PaginatedResult<UserRegistrationRequestRecord> & {
    summary: UserRegistrationSummaryCounts;
  }
> {
  const page = Math.max(1, input.page ?? 1);
  const limit = Math.min(100, Math.max(1, input.limit ?? 25));
  const offset = (page - 1) * limit;

  const baseConditions: SQL[] = [];
  if (input.organizationId !== undefined) {
    baseConditions.push(
      eq(userRegistrationRequests.organizationId, input.organizationId),
    );
  }

  const filterConditions: SQL[] = [...baseConditions];
  if (input.status) {
    filterConditions.push(eq(userRegistrationRequests.status, input.status));
  }
  if (input.search && input.search.trim().length > 0) {
    const q = `%${input.search.trim()}%`;
    filterConditions.push(
      or(
        ilike(userRegistrationRequests.fullName, q),
        ilike(userRegistrationRequests.email, q),
        ilike(userRegistrationRequests.phoneNumber, q),
        ilike(userRegistrationRequests.requestReference, q),
        ilike(userRegistrationRequests.assignedUid, q),
      )!,
    );
  }

  const baseWhere =
    baseConditions.length > 0 ? and(...baseConditions) : undefined;
  const filterWhere =
    filterConditions.length > 0 ? and(...filterConditions) : undefined;

  const [countRow, summaryRows, rawRows] = await Promise.all([
    db
      .select({ total: count() })
      .from(userRegistrationRequests)
      .where(filterWhere),
    db
      .select({
        status: userRegistrationRequests.status,
        total: count(),
      })
      .from(userRegistrationRequests)
      .where(baseWhere)
      .groupBy(userRegistrationRequests.status),
    db
      .select()
      .from(userRegistrationRequests)
      .where(filterWhere)
      .orderBy(desc(userRegistrationRequests.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  const total = Number(countRow[0]?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));

  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of summaryRows) {
    const n = Number(row.total ?? 0);
    if (row.status === 'PENDING') pending = n;
    else if (row.status === 'APPROVED') approved = n;
    else if (row.status === 'REJECTED') rejected = n;
  }

  const items = await hydrateRequestRecords(rawRows);

  return {
    items,
    summary: {
      pending,
      approved,
      rejected,
      total: pending + approved + rejected,
    },
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export async function getRegistrationRequestDetail(input: {
  organizationId?: number;
  requestId: number;
}): Promise<UserRegistrationRequestRecord> {
  const conditions = [eq(userRegistrationRequests.id, input.requestId)];
  if (input.organizationId !== undefined) {
    conditions.push(
      eq(userRegistrationRequests.organizationId, input.organizationId),
    );
  }

  const [row] = await db
    .select()
    .from(userRegistrationRequests)
    .where(and(...conditions))
    .limit(1);

  if (!row) {
    throw new UserRegistrationDomainError(
      'REQUEST_NOT_FOUND',
      'User registration request was not found.',
    );
  }

  const [hydrated] = await hydrateRequestRecords([row]);
  return hydrated;
}

export async function approveUserRegistrationRequest(input: {
  organizationId: number;
  requestId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestIdHeader?: string;
}): Promise<ApproveUserRegistrationResult> {
  const now = new Date();

  const [orgCheck] = await db
    .select()
    .from(organizations)
    .where(
      and(
        eq(organizations.id, input.organizationId),
        isNull(organizations.deletedAt),
      ),
    )
    .limit(1);

  if (!orgCheck) {
    throw new UserRegistrationDomainError(
      'ORG_NOT_FOUND',
      'Organization was not found.',
    );
  }
  if (orgCheck.status !== 'ACTIVE') {
    throw new UserRegistrationDomainError(
      'ORG_NOT_ACTIVE',
      'Users can only be approved for ACTIVE organizations.',
    );
  }

  const seatPolicy = await getOrganizationSeatPolicy(input.organizationId, now);
  try {
    assertSeatPolicyAllowsAddition(seatPolicy);
  } catch (err) {
    await notifyOrganizationAdminsEvent({
      organizationId: input.organizationId,
      category: 'staff_registration',
      referenceType: 'user_registration_request',
      referenceId: String(input.requestId),
      targetView: 'users',
      eventType: 'user.registration_approval_failed',
      title: 'Staff registration approval blocked',
      message:
        err instanceof Error
          ? err.message
          : 'Staff registration approval could not be completed due to subscription seat limits.',
      dedupePrefix: `reg_fail:${input.requestId}:${Date.now()}`,
    }).catch(() => undefined);
    throw err;
  }

  const subCheck = await getActiveSubscriptionForEnforcement(
    input.organizationId,
    now,
  );
  const subFeatures = subCheck.active
    ? (subCheck.subscription?.features ?? null)
    : null;
  const grantedPermissions = DEFAULT_ORG_USER_PERMISSIONS.filter((code) =>
    isPermissionAllowedBySubscription(code, subFeatures),
  );

  const initialPassword = generateTemporaryPassword(14);
  const passwordHash = await hashPassword(initialPassword);

  let txResult;
  try {
    txResult = await db.transaction(async (tx) => {
    // Atomically transition PENDING -> APPROVED to prevent concurrent duplicate approvals
    const [claimed] = await tx
      .update(userRegistrationRequests)
      .set({
        status: 'APPROVED',
        reviewedByUserId: input.actorUserId,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(userRegistrationRequests.id, input.requestId),
          eq(userRegistrationRequests.organizationId, input.organizationId),
          eq(userRegistrationRequests.status, 'PENDING'),
        ),
      )
      .returning();

    if (!claimed) {
      const [existing] = await tx
        .select({
          id: userRegistrationRequests.id,
          status: userRegistrationRequests.status,
        })
        .from(userRegistrationRequests)
        .where(
          and(
            eq(userRegistrationRequests.id, input.requestId),
            eq(userRegistrationRequests.organizationId, input.organizationId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new UserRegistrationDomainError(
          'REQUEST_NOT_FOUND',
          'User registration request was not found in this organization.',
        );
      }

      throw new UserRegistrationDomainError(
        'ALREADY_PROCESSED',
        `This registration request has already been ${existing.status.toLowerCase()}.`,
      );
    }

    const [existingUser] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, claimed.email))
      .limit(1);

    if (existingUser) {
      throw new UserRegistrationDomainError(
        'CONFLICTING_ACCOUNT',
        'A user account with this email address already exists and cannot be created again.',
      );
    }

    const uidAlloc = await allocateNextMemberUidTx(tx, input.organizationId);
    const assignedUid = uidAlloc.assignedUid;

    const [createdUser] = await tx
      .insert(users)
      .values({
        uid: `local_${crypto.randomUUID()}`,
        loginId: assignedUid.toLowerCase(),
        assignedUid,
        email: claimed.email,
        displayName: claimed.fullName,
        platformRole: 'org_user',
        accountStatus: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(userCredentials).values({
      userId: createdUser.id,
      passwordHash,
      algorithm: 'scrypt',
      failedAttempts: 0,
      mustChangePassword: false,
      optionalPasswordChange: true,
      passwordChangedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const [membership] = await tx
      .insert(organizationMemberships)
      .values({
        organizationId: input.organizationId,
        userId: createdUser.id,
        role: 'org_user',
        status: 'active',
        invitedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const [roleDef] = await tx
      .select({ id: roleDefinitions.id })
      .from(roleDefinitions)
      .where(eq(roleDefinitions.code, 'org_user'))
      .limit(1);

    if (roleDef) {
      await tx
        .insert(userRoleAssignments)
        .values({
          userId: createdUser.id,
          roleId: roleDef.id,
          organizationId: input.organizationId,
          assignedByUserId: input.actorUserId,
          createdAt: now,
        })
        .onConflictDoNothing();
    }

    if (grantedPermissions.length > 0) {
      await tx.insert(organizationMemberPermissions).values(
        grantedPermissions.map((code) => ({
          organizationId: input.organizationId,
          userId: createdUser.id,
          permissionCode: code,
          granted: true,
          updatedByUserId: input.actorUserId,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }

    await tx
      .insert(personnelProfiles)
      .values({
        userId: createdUser.id,
        primaryPhone: claimed.phoneNumber,
        updatedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    const [updatedRequest] = await tx
      .update(userRegistrationRequests)
      .set({
        assignedUid,
        createdUserId: createdUser.id,
        updatedAt: now,
      })
      .where(eq(userRegistrationRequests.id, claimed.id))
      .returning();

    return {
      request: updatedRequest,
      user: createdUser,
      membership,
      assignedUid,
    };
  });
  } catch (err) {
    if (err instanceof UserRegistrationDomainError && err.reason === 'CONFLICTING_ACCOUNT') {
      await notifyOrganizationAdminsEvent({
        organizationId: input.organizationId,
        category: 'staff_registration',
        referenceType: 'user_registration_request',
        referenceId: String(input.requestId),
        targetView: 'users',
        eventType: 'user.registration_approval_failed',
        title: 'Staff registration approval conflict',
        message: err.message,
        dedupePrefix: `reg_fail:${input.requestId}:${Date.now()}`,
      }).catch(() => undefined);
    }
    throw err;
  }

  const loginUrl = `${getAppBaseUrl()}/login`;
  const emailBody = buildSelfRegisteredUserWelcomeEmailBody({
    fullName: txResult.request.fullName,
    organizationName: orgCheck.name,
    assignedUid: txResult.assignedUid,
    initialPassword,
    loginUrl,
  });

  const notification = await dispatchRegistrationEmailNotification({
    organizationId: input.organizationId,
    userId: txResult.user.id,
    eventType: 'user.created',
    recipientEmail: txResult.request.email,
    subject: `Welcome to ${orgCheck.name} — Your M2 Report User Credentials (${txResult.assignedUid})`,
    bodyText: emailBody,
    assignedUid: txResult.assignedUid,
    metadata: {
      requestReference: txResult.request.requestReference,
      source: 'self_registration_approval',
    },
  });

  const notifIdNum = Number(notification.id);
  if (Number.isInteger(notifIdNum) && notifIdNum > 0) {
    await db
      .update(userRegistrationRequests)
      .set({
        lastNotificationId: notifIdNum,
        updatedAt: new Date(),
      })
      .where(eq(userRegistrationRequests.id, txResult.request.id));
  }

  await notifyOrganizationAdminsEvent({
    organizationId: input.organizationId,
    category: 'staff_registration',
    referenceType: 'user_registration_request',
    referenceId: String(txResult.request.id),
    targetView: 'users',
    eventType: 'user.registration_approved',
    title: 'Staff account approved & created',
    message: `${txResult.request.fullName} (${txResult.request.email}) was approved and assigned User UID ${txResult.assignedUid}.`,
    dedupePrefix: `reg_ok:${txResult.request.id}`,
  }).catch(() => undefined);

  if (notification.status === 'FAILED') {
    await notifyOrganizationAdminsEvent({
      organizationId: input.organizationId,
      category: 'email_delivery',
      referenceType: 'user_registration_request',
      referenceId: String(txResult.request.id),
      targetView: 'users',
      eventType: 'user.registration_email_failed',
      title: 'Welcome credential email delivery failed',
      message: `Credential email for ${txResult.request.fullName} (${txResult.assignedUid}) failed to deliver: ${notification.errorMessage ?? 'Email delivery failed.'}`,
      dedupePrefix: `reg_mail_fail:${txResult.request.id}:${notification.attemptCount}`,
    }).catch(() => undefined);
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'user_registration.approved',
    result: 'success',
    targetType: 'user_registration_request',
    targetId: String(txResult.request.id),
    details: {
      requestReference: txResult.request.requestReference,
      assignedUid: txResult.assignedUid,
      createdUserId: String(txResult.user.id),
      email: txResult.request.email,
      notificationStatus: notification.status,
    },
    requestId: input.requestIdHeader,
  }).catch(() => undefined);

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'user.created',
    result: 'success',
    targetType: 'user',
    targetId: String(txResult.user.id),
    details: {
      assignedUid: txResult.assignedUid,
      email: txResult.user.email,
      memberRole: 'org_user',
      source: 'self_registration_approval',
    },
    requestId: input.requestIdHeader,
  }).catch(() => undefined);

  await auditLogger
    .record({
      organizationId: String(input.organizationId),
      actorUserId: String(input.actorUserId),
      actorRole: input.actorRole,
      action: 'user_registration.approved',
      resourceType: 'user_registration_request',
      resourceId: String(txResult.request.id),
      metadata: {
        requestReference: txResult.request.requestReference,
        assignedUid: txResult.assignedUid,
        createdUserId: String(txResult.user.id),
      },
      requestId: input.requestIdHeader,
    })
    .catch(() => undefined);

  const hydratedRequest = await getRegistrationRequestDetail({
    organizationId: input.organizationId,
    requestId: txResult.request.id,
  });

  const member: OrganizationMemberRecord = {
    membershipId: String(txResult.membership.id),
    organizationId: String(txResult.membership.organizationId),
    userId: String(txResult.user.id),
    loginId: txResult.user.loginId ?? null,
    assignedUid: txResult.user.assignedUid ?? null,
    email: txResult.user.email,
    displayName: txResult.user.displayName,
    memberRole: 'org_user',
    membershipStatus: 'active',
    accountStatus: 'active',
    isPrimaryAdmin: orgCheck.primaryAdminUserId === txResult.user.id,
    mustChangePassword: false,
    lastLoginAt: null,
    lastActivityAt: null,
    grantedPermissions: [...grantedPermissions],
    joinedAt: txResult.membership.createdAt.toISOString(),
  };

  return {
    request: hydratedRequest,
    member,
    credentials: {
      assignedUid: txResult.assignedUid,
      initialPassword,
    },
    notification,
  };
}

export async function rejectUserRegistrationRequest(input: {
  organizationId: number;
  requestId: number;
  reason?: string | null;
  actorUserId: number;
  actorRole: PlatformRole;
  requestIdHeader?: string;
}): Promise<UserRegistrationRequestRecord> {
  const now = new Date();
  const cleanReason = input.reason?.trim() || null;

  const [updated] = await db
    .update(userRegistrationRequests)
    .set({
      status: 'REJECTED',
      rejectionReason: cleanReason,
      reviewedByUserId: input.actorUserId,
      reviewedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(userRegistrationRequests.id, input.requestId),
        eq(userRegistrationRequests.organizationId, input.organizationId),
        eq(userRegistrationRequests.status, 'PENDING'),
      ),
    )
    .returning();

  if (!updated) {
    const [existing] = await db
      .select({
        id: userRegistrationRequests.id,
        status: userRegistrationRequests.status,
      })
      .from(userRegistrationRequests)
      .where(
        and(
          eq(userRegistrationRequests.id, input.requestId),
          eq(userRegistrationRequests.organizationId, input.organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new UserRegistrationDomainError(
        'REQUEST_NOT_FOUND',
        'User registration request was not found in this organization.',
      );
    }

    throw new UserRegistrationDomainError(
      'ALREADY_PROCESSED',
      `This registration request has already been ${existing.status.toLowerCase()}.`,
    );
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'user_registration.rejected',
    result: 'success',
    targetType: 'user_registration_request',
    targetId: String(updated.id),
    details: {
      requestReference: updated.requestReference,
      email: updated.email,
      reason: cleanReason,
    },
    requestId: input.requestIdHeader,
  }).catch(() => undefined);

  await auditLogger
    .record({
      organizationId: String(input.organizationId),
      actorUserId: String(input.actorUserId),
      actorRole: input.actorRole,
      action: 'user_registration.rejected',
      resourceType: 'user_registration_request',
      resourceId: String(updated.id),
      metadata: {
        requestReference: updated.requestReference,
        reason: cleanReason,
      },
      requestId: input.requestIdHeader,
    })
    .catch(() => undefined);

  return getRegistrationRequestDetail({
    organizationId: input.organizationId,
    requestId: updated.id,
  });
}

export async function retryUserRegistrationEmail(input: {
  organizationId: number;
  requestId: number;
  actorUserId: number;
  actorRole: PlatformRole;
  requestIdHeader?: string;
}): Promise<{
  request: UserRegistrationRequestRecord;
  notification: RegistrationNotificationRecord;
}> {
  const [reqRow] = await db
    .select()
    .from(userRegistrationRequests)
    .where(
      and(
        eq(userRegistrationRequests.id, input.requestId),
        eq(userRegistrationRequests.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!reqRow) {
    throw new UserRegistrationDomainError(
      'REQUEST_NOT_FOUND',
      'User registration request was not found in this organization.',
    );
  }

  if (reqRow.status !== 'APPROVED' || !reqRow.assignedUid) {
    throw new UserRegistrationDomainError(
      'CANNOT_RETRY_UNAPPROVED',
      'Email notifications can only be retried for approved registration requests.',
    );
  }

  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  const orgName = org?.name ?? 'M2 Report Organization';
  const loginUrl = `${getAppBaseUrl()}/login`;
  const subject = `${orgName} — Your M2 Report User Login UID (${reqRow.assignedUid})`;
  const bodyText = buildSelfRegisteredUserReminderEmailBody({
    fullName: reqRow.fullName,
    organizationName: orgName,
    assignedUid: reqRow.assignedUid,
    loginUrl,
  });

  let notification: RegistrationNotificationRecord | null = null;
  if (reqRow.lastNotificationId) {
    notification = await retryRegistrationNotificationDelivery({
      notificationId: reqRow.lastNotificationId,
      organizationId: input.organizationId,
      subject,
      bodyText,
    });
  }

  if (!notification) {
    notification = await dispatchRegistrationEmailNotification({
      organizationId: input.organizationId,
      userId: reqRow.createdUserId ?? null,
      eventType: 'user.created',
      recipientEmail: reqRow.email,
      subject,
      bodyText,
      assignedUid: reqRow.assignedUid,
      metadata: {
        requestReference: reqRow.requestReference,
        source: 'self_registration_retry',
      },
    });
  }

  const notifIdNum = Number(notification.id);
  if (Number.isInteger(notifIdNum) && notifIdNum > 0) {
    await db
      .update(userRegistrationRequests)
      .set({
        lastNotificationId: notifIdNum,
        updatedAt: new Date(),
      })
      .where(eq(userRegistrationRequests.id, reqRow.id));
  }

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'user_registration.email_retried',
    result: notification.status === 'SENT' ? 'success' : 'failure',
    targetType: 'user_registration_request',
    targetId: String(reqRow.id),
    details: {
      requestReference: reqRow.requestReference,
      assignedUid: reqRow.assignedUid,
      notificationStatus: notification.status,
    },
    requestId: input.requestIdHeader,
  }).catch(() => undefined);

  if (notification.status === 'FAILED') {
    await notifyOrganizationAdminsEvent({
      organizationId: input.organizationId,
      category: 'email_delivery',
      referenceType: 'user_registration_request',
      referenceId: String(reqRow.id),
      targetView: 'users',
      eventType: 'user.registration_email_failed',
      title: 'Credential email retry failed',
      message: `Retry of credential email for ${reqRow.fullName} (${reqRow.assignedUid}) failed: ${notification.errorMessage ?? 'Delivery failed.'}`,
      dedupePrefix: `reg_mail_retry_fail:${reqRow.id}:${Date.now()}`,
    }).catch(() => undefined);
  }

  const request = await getRegistrationRequestDetail({
    organizationId: input.organizationId,
    requestId: reqRow.id,
  });

  return { request, notification };
}

export function isUserRegistrationDomainError(
  err: unknown,
): err is UserRegistrationDomainError | UserDomainError {
  return (
    err instanceof UserRegistrationDomainError || err instanceof UserDomainError
  );
}
