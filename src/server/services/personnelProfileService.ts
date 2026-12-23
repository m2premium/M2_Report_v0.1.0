import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  findPersonnelRecordByUserId,
  isTargetUserMemberOfOrganization,
  listPersonnelDirectoryRecords,
  normalizePersonnelAccountStatus,
  normalizePersonnelPlatformRole,
  upsertPersonnelFinancialDetails,
  upsertPersonnelProfileDetails,
  type PersonnelRawRecord,
} from '../../db/personnelProfileRepository.ts';
import type {
  AuthenticatedPrincipal,
  PersonnelDirectoryEntry,
  PersonnelProfileBundle,
  PersonnelProfileCompletion,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { auditLogger } from './platformServices.ts';
import {
  PERMITTED_FILE_FORMATS,
  verifyMagicBytesMatchesFormat,
} from './fileSecurity.ts';
import {
  decryptAccountNumber,
  encryptAccountNumber,
} from './validationSecurity.ts';

const MAX_AVATAR_BYTES = 300 * 1024;
const ALLOWED_AVATAR_MIME_REGEX =
  /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/;

function formatRoleLabel(role: PlatformRole): string {
  if (role === 'super_admin') return 'Super Admin';
  if (role === 'org_admin') return 'Organization Admin';
  return 'User';
}

export function computePersonnelProfileCompletion(input: {
  displayName?: string | null;
  primaryPhone?: string | null;
  departmentTeam?: string | null;
  address?: string | null;
  dateOfBirth?: string | null;
  gender?: string | null;
  qualifications?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  avatarDataUrl?: string | null;
}): PersonnelProfileCompletion {
  const checks: { label: string; present: boolean }[] = [
    { label: 'Full Name', present: Boolean(input.displayName?.trim()) },
    { label: 'Primary Phone', present: Boolean(input.primaryPhone?.trim()) },
    { label: 'Department / Team', present: Boolean(input.departmentTeam?.trim()) },
    { label: 'Address', present: Boolean(input.address?.trim()) },
    { label: 'Date of Birth', present: Boolean(input.dateOfBirth?.trim()) },
    { label: 'Gender', present: Boolean(input.gender?.trim()) },
    { label: 'Qualifications', present: Boolean(input.qualifications?.trim()) },
    {
      label: 'Emergency Contact Name',
      present: Boolean(input.emergencyContactName?.trim()),
    },
    {
      label: 'Emergency Contact Phone',
      present: Boolean(input.emergencyContactPhone?.trim()),
    },
    { label: 'Profile Photo', present: Boolean(input.avatarDataUrl?.trim()) },
  ];

  const completedFields = checks.filter((c) => c.present).length;
  const totalFields = checks.length;
  const percentage = Math.round((completedFields / totalFields) * 100);
  const missingFields = checks.filter((c) => !c.present).map((c) => c.label);

  return {
    completedFields,
    totalFields,
    percentage,
    missingFields,
  };
}

export function validateAvatarDataUrl(raw?: string | null): string | null {
  if (raw === undefined || raw === null || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  const match = ALLOWED_AVATAR_MIME_REGEX.exec(trimmed);
  if (!match) {
    throw new ValidationError(
      'Profile photo must be a valid PNG, JPEG, or WebP image (SVG and remote URLs are blocked).',
      [
        {
          field: 'avatarDataUrl',
          message: 'Unsupported image format. Upload a PNG, JPEG, or WebP image.',
        },
      ],
    );
  }
  const decoded = Buffer.from(match[2], 'base64');
  if (decoded.byteLength < 16 || decoded.byteLength > MAX_AVATAR_BYTES) {
    throw new ValidationError(
      'Profile photo size must be between 16 bytes and 300 KB.',
      [
        {
          field: 'avatarDataUrl',
          message: 'Profile photo exceeds the 300 KB maximum upload size.',
        },
      ],
    );
  }
  const lowerPayload = decoded.toString('utf8', 0, Math.min(256, decoded.length)).toLowerCase();
  if (lowerPayload.includes('<svg') || lowerPayload.includes('<script')) {
    throw new ValidationError('Invalid image payload rejected for security reasons.');
  }
  const declaredSubtype = match[1].toLowerCase();
  const formatRule =
    PERMITTED_FILE_FORMATS[declaredSubtype === 'jpg' ? 'jpg' : declaredSubtype];
  if (!formatRule) {
    throw new ValidationError(
      'Profile photo must be a valid PNG, JPEG, or WebP image.',
    );
  }
  verifyMagicBytesMatchesFormat(decoded, formatRule);
  return trimmed;
}

function buildMaskedAccountNumber(last4?: string | null): string | null {
  if (!last4 || last4.trim().length === 0) {
    return null;
  }
  return `****${last4.trim()}`;
}

function mapRawToProfileBundle(
  record: PersonnelRawRecord,
  permissions: {
    canEditProfile: boolean;
    canManageFinancial: boolean;
    canRevealFinancial: boolean;
  },
): PersonnelProfileBundle {
  const role = normalizePersonnelPlatformRole(record.user.platformRole);
  const accountStatus = normalizePersonnelAccountStatus(
    record.user.accountStatus,
  );
  const profile = record.profile;
  const completion = computePersonnelProfileCompletion({
    displayName: record.user.displayName,
    primaryPhone: profile?.primaryPhone,
    departmentTeam: profile?.departmentTeam,
    address: profile?.address,
    dateOfBirth: profile?.dateOfBirth,
    gender: profile?.gender,
    qualifications: profile?.qualifications,
    emergencyContactName: profile?.emergencyContactName,
    emergencyContactPhone: profile?.emergencyContactPhone,
    avatarDataUrl: profile?.avatarDataUrl,
  });

  const hasBankDetails = Boolean(
    profile?.bankName &&
      profile?.bankAccountName &&
      profile?.bankAccountNumberEncrypted &&
      profile?.bankAccountLast4,
  );

  return {
    userId: String(record.user.id),
    organizationId: record.organization ? String(record.organization.id) : null,
    organizationName: record.organization?.name ?? null,
    organizationUid: record.organization?.orgUid ?? null,
    assignedUid: record.user.assignedUid ?? null,
    loginId: record.user.loginId ?? null,
    email: record.user.email,
    displayName: record.user.displayName,
    role,
    roleLabel: formatRoleLabel(role),
    accountStatus,
    membershipStatus: record.membership?.status ?? null,
    registrationDate: record.user.createdAt.toISOString(),
    lastLoginAt: record.user.lastLoginAt
      ? record.user.lastLoginAt.toISOString()
      : null,
    primaryPhone: profile?.primaryPhone ?? null,
    departmentTeam: profile?.departmentTeam ?? null,
    address: profile?.address ?? null,
    dateOfBirth: profile?.dateOfBirth ?? null,
    gender: profile?.gender ?? null,
    qualifications: profile?.qualifications ?? null,
    emergencyContactName: profile?.emergencyContactName ?? null,
    emergencyContactPhone: profile?.emergencyContactPhone ?? null,
    bio: profile?.bio ?? null,
    avatarDataUrl: profile?.avatarDataUrl ?? null,
    completion,
    financial: {
      hasBankDetails,
      bankName: profile?.bankName ?? null,
      bankCode: profile?.bankCode ?? null,
      bankAccountName: profile?.bankAccountName ?? null,
      maskedAccountNumber: hasBankDetails
        ? buildMaskedAccountNumber(profile?.bankAccountLast4)
        : null,
      bankAccountLast4: hasBankDetails ? (profile?.bankAccountLast4 ?? null) : null,
      updatedAt: profile?.bankUpdatedAt
        ? profile.bankUpdatedAt.toISOString()
        : null,
    },
    canEditProfile: permissions.canEditProfile,
    canManageFinancial: permissions.canManageFinancial,
    canRevealFinancial: permissions.canRevealFinancial,
    updatedAt: profile?.updatedAt ? profile.updatedAt.toISOString() : null,
  };
}

async function resolveAccessRightsForTarget(input: {
  principal: AuthenticatedPrincipal;
  activeOrganizationId?: number | null;
  targetUserId: number;
}): Promise<{
  record: PersonnelRawRecord;
  canEditProfile: boolean;
  canManageFinancial: boolean;
  canRevealFinancial: boolean;
}> {
  const actorUserId = Number(input.principal.userId);
  const isOwner = actorUserId === input.targetUserId;
  const actorRole = input.principal.platformRole;

  if (!isOwner && actorRole === 'org_user') {
    throw new AuthorizationError(
      'Standard users may only access and update their own Personnel Credentials profile.',
    );
  }

  const record = await findPersonnelRecordByUserId(
    input.targetUserId,
    input.activeOrganizationId,
  );
  if (!record) {
    throw new NotFoundError('Personnel profile was not found.');
  }

  if (isOwner) {
    return {
      record,
      canEditProfile: true,
      canManageFinancial: true,
      canRevealFinancial: true,
    };
  }

  if (actorRole === 'super_admin') {
    return {
      record,
      canEditProfile: true,
      canManageFinancial: true,
      canRevealFinancial: true,
    };
  }

  // actorRole === 'org_admin'
  if (record.user.platformRole === 'super_admin') {
    throw new AuthorizationError(
      'Organization Admins cannot access Super Admin personnel records.',
    );
  }

  if (!input.activeOrganizationId) {
    throw new AuthorizationError(
      'Select an active organization workspace to view organization personnel.',
    );
  }

  const sameOrg = await isTargetUserMemberOfOrganization(
    input.targetUserId,
    input.activeOrganizationId,
  );
  if (!sameOrg) {
    throw new AuthorizationError(
      'Cross-organization access to personnel records is prohibited.',
    );
  }

  const targetIsOrgAdmin =
    record.user.platformRole === 'org_admin' ||
    record.membership?.role === 'org_admin';

  if (targetIsOrgAdmin) {
    throw new AuthorizationError(
      'Organization Admins cannot modify or reveal another Organization Admin’s personal credentials.',
    );
  }

  return {
    record,
    canEditProfile: true,
    canManageFinancial: true,
    canRevealFinancial: true,
  };
}

export async function getAuthorizedPersonnelProfile(input: {
  principal: AuthenticatedPrincipal;
  activeOrganizationId?: number | null;
  targetUserId: number;
}): Promise<PersonnelProfileBundle> {
  const access = await resolveAccessRightsForTarget(input);
  return mapRawToProfileBundle(access.record, access);
}

export async function listAuthorizedPersonnelDirectory(input: {
  principal: AuthenticatedPrincipal;
  activeOrganizationId?: number | null;
  organizationFilterId?: number | null;
  search?: string;
}): Promise<{ items: PersonnelDirectoryEntry[] }> {
  if (input.principal.platformRole === 'org_user') {
    throw new AuthorizationError(
      'Only Organization Admins and Super Admins can browse the personnel directory.',
    );
  }

  const scopedOrgId =
    input.principal.platformRole === 'super_admin'
      ? (input.organizationFilterId ?? null)
      : (input.activeOrganizationId ?? null);

  if (input.principal.platformRole === 'org_admin' && !scopedOrgId) {
    throw new AuthorizationError(
      'An active organization context is required to list organization personnel.',
    );
  }

  const records = await listPersonnelDirectoryRecords({
    actorRole: input.principal.platformRole,
    organizationId: scopedOrgId,
    search: input.search,
  });

  return {
    items: records.map((r) => {
      const completion = computePersonnelProfileCompletion({
        displayName: r.user.displayName,
        primaryPhone: r.profile?.primaryPhone,
        departmentTeam: r.profile?.departmentTeam,
        address: r.profile?.address,
        dateOfBirth: r.profile?.dateOfBirth,
        gender: r.profile?.gender,
        qualifications: r.profile?.qualifications,
        emergencyContactName: r.profile?.emergencyContactName,
        emergencyContactPhone: r.profile?.emergencyContactPhone,
        avatarDataUrl: r.profile?.avatarDataUrl,
      });

      return {
        userId: String(r.user.id),
        organizationId: r.organization ? String(r.organization.id) : null,
        organizationName: r.organization?.name ?? null,
        assignedUid: r.user.assignedUid ?? null,
        loginId: r.user.loginId ?? null,
        email: r.user.email,
        displayName: r.user.displayName,
        role: normalizePersonnelPlatformRole(r.user.platformRole),
        accountStatus: normalizePersonnelAccountStatus(r.user.accountStatus),
        departmentTeam: r.profile?.departmentTeam ?? null,
        hasBankDetails: Boolean(
          r.profile?.bankName && r.profile?.bankAccountNumberEncrypted,
        ),
        completionPercentage: completion.percentage,
      };
    }),
  };
}

export async function updateAuthorizedPersonnelProfile(input: {
  principal: AuthenticatedPrincipal;
  activeOrganizationId?: number | null;
  targetUserId: number;
  fields: {
    displayName?: string | null;
    primaryPhone?: string | null;
    departmentTeam?: string | null;
    address?: string | null;
    dateOfBirth?: string | null;
    gender?: string | null;
    qualifications?: string | null;
    emergencyContactName?: string | null;
    emergencyContactPhone?: string | null;
    bio?: string | null;
    avatarDataUrl?: string | null;
  };
  requestId?: string;
}): Promise<PersonnelProfileBundle> {
  const access = await resolveAccessRightsForTarget({
    principal: input.principal,
    activeOrganizationId: input.activeOrganizationId,
    targetUserId: input.targetUserId,
  });

  if (!access.canEditProfile) {
    throw new AuthorizationError('You do not have permission to edit this profile.');
  }

  const sanitizedAvatar =
    input.fields.avatarDataUrl !== undefined
      ? validateAvatarDataUrl(input.fields.avatarDataUrl)
      : undefined;

  const cleanStr = (v?: string | null) =>
    v === undefined ? undefined : v && v.trim().length > 0 ? v.trim() : null;

  await upsertPersonnelProfileDetails({
    targetUserId: input.targetUserId,
    actorUserId: Number(input.principal.userId),
    displayName: cleanStr(input.fields.displayName),
    primaryPhone: cleanStr(input.fields.primaryPhone),
    departmentTeam: cleanStr(input.fields.departmentTeam),
    address: cleanStr(input.fields.address),
    dateOfBirth: cleanStr(input.fields.dateOfBirth),
    gender: cleanStr(input.fields.gender),
    qualifications: cleanStr(input.fields.qualifications),
    emergencyContactName: cleanStr(input.fields.emergencyContactName),
    emergencyContactPhone: cleanStr(input.fields.emergencyContactPhone),
    bio: cleanStr(input.fields.bio),
    avatarDataUrl: sanitizedAvatar,
  });

  const orgIdNum = access.record.organization?.id ?? input.activeOrganizationId ?? null;
  const changedFields = Object.entries(input.fields)
    .filter(([, val]) => val !== undefined)
    .map(([key]) => key);

  await auditLogger
    .record({
      organizationId: orgIdNum ? String(orgIdNum) : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'personnel.profile_updated',
      resourceType: 'personnel_profile',
      resourceId: String(input.targetUserId),
      metadata: {
        targetUserId: String(input.targetUserId),
        changedFields,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  if (orgIdNum) {
    await recordOrganizationAuditEvent({
      organizationId: orgIdNum,
      actorUserId: Number(input.principal.userId),
      actorRole: input.principal.platformRole,
      action: 'personnel.profile_updated',
      result: 'success',
      targetType: 'personnel_profile',
      targetId: String(input.targetUserId),
      details: { changedFields },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  const refreshed = await findPersonnelRecordByUserId(
    input.targetUserId,
    input.activeOrganizationId,
  );
  if (!refreshed) {
    throw new NotFoundError('Personnel profile was not found.');
  }

  return mapRawToProfileBundle(refreshed, access);
}

export async function updateAuthorizedPersonnelFinancial(input: {
  principal: AuthenticatedPrincipal;
  activeOrganizationId?: number | null;
  targetUserId: number;
  bankName: string;
  bankCode?: string | null;
  bankAccountName: string;
  accountNumber: string;
  requestId?: string;
}): Promise<PersonnelProfileBundle> {
  const access = await resolveAccessRightsForTarget({
    principal: input.principal,
    activeOrganizationId: input.activeOrganizationId,
    targetUserId: input.targetUserId,
  });

  if (!access.canManageFinancial) {
    throw new AuthorizationError(
      'You are not authorized to update financial details for this personnel record.',
    );
  }

  const digitsOnly = input.accountNumber.replace(/[\s-]+/g, '');
  if (!/^[0-9]{6,20}$/.test(digitsOnly)) {
    throw new ValidationError(
      'Bank account number must contain 6 to 20 numeric digits.',
      [
        {
          field: 'accountNumber',
          message: 'Account number must be 6 to 20 digits.',
        },
      ],
    );
  }

  const encrypted = encryptAccountNumber(digitsOnly);
  const last4 = digitsOnly.slice(-4);
  const masked = buildMaskedAccountNumber(last4);

  await upsertPersonnelFinancialDetails({
    targetUserId: input.targetUserId,
    actorUserId: Number(input.principal.userId),
    bankName: input.bankName.trim(),
    bankCode: input.bankCode?.trim() || null,
    bankAccountName: input.bankAccountName.trim(),
    encryptedAccountNumber: encrypted,
    bankAccountLast4: last4,
  });

  const orgIdNum = access.record.organization?.id ?? input.activeOrganizationId ?? null;

  await auditLogger
    .record({
      organizationId: orgIdNum ? String(orgIdNum) : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'personnel.financial_updated',
      resourceType: 'personnel_financial',
      resourceId: String(input.targetUserId),
      metadata: {
        targetUserId: String(input.targetUserId),
        bankName: input.bankName.trim(),
        maskedAccountNumber: masked,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  if (orgIdNum) {
    await recordOrganizationAuditEvent({
      organizationId: orgIdNum,
      actorUserId: Number(input.principal.userId),
      actorRole: input.principal.platformRole,
      action: 'personnel.financial_updated',
      result: 'success',
      targetType: 'personnel_financial',
      targetId: String(input.targetUserId),
      details: {
        bankName: input.bankName.trim(),
        maskedAccountNumber: masked,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  const refreshed = await findPersonnelRecordByUserId(
    input.targetUserId,
    input.activeOrganizationId,
  );
  if (!refreshed) {
    throw new NotFoundError('Personnel profile was not found.');
  }

  return mapRawToProfileBundle(refreshed, access);
}

export async function revealAuthorizedPersonnelFinancial(input: {
  principal: AuthenticatedPrincipal;
  activeOrganizationId?: number | null;
  targetUserId: number;
  requestId?: string;
}): Promise<{
  userId: string;
  bankName: string;
  bankCode: string | null;
  bankAccountName: string;
  accountNumber: string;
  maskedAccountNumber: string;
  revealedAt: string;
}> {
  const access = await resolveAccessRightsForTarget({
    principal: input.principal,
    activeOrganizationId: input.activeOrganizationId,
    targetUserId: input.targetUserId,
  });

  if (!access.canRevealFinancial) {
    throw new AuthorizationError(
      'You are not authorized to reveal bank account details for this user.',
    );
  }

  const profile = access.record.profile;
  if (
    !profile?.bankName ||
    !profile?.bankAccountName ||
    !profile?.bankAccountNumberEncrypted
  ) {
    throw new NotFoundError(
      'No bank account details have been configured for this personnel record.',
    );
  }

  const decrypted = decryptAccountNumber(profile.bankAccountNumberEncrypted);
  if (!decrypted) {
    throw new ValidationError(
      'Stored bank account number could not be decrypted. Please save bank details again.',
    );
  }

  const masked =
    buildMaskedAccountNumber(profile.bankAccountLast4 ?? decrypted.slice(-4)) ??
    '****';
  const orgIdNum = access.record.organization?.id ?? input.activeOrganizationId ?? null;

  await auditLogger
    .record({
      organizationId: orgIdNum ? String(orgIdNum) : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'personnel.financial_revealed',
      resourceType: 'personnel_financial',
      resourceId: String(input.targetUserId),
      metadata: {
        targetUserId: String(input.targetUserId),
        bankName: profile.bankName,
        maskedAccountNumber: masked,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  if (orgIdNum) {
    await recordOrganizationAuditEvent({
      organizationId: orgIdNum,
      actorUserId: Number(input.principal.userId),
      actorRole: input.principal.platformRole,
      action: 'personnel.financial_revealed',
      result: 'success',
      targetType: 'personnel_financial',
      targetId: String(input.targetUserId),
      details: {
        bankName: profile.bankName,
        maskedAccountNumber: masked,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return {
    userId: String(input.targetUserId),
    bankName: profile.bankName,
    bankCode: profile.bankCode ?? null,
    bankAccountName: profile.bankAccountName,
    accountNumber: decrypted,
    maskedAccountNumber: masked,
    revealedAt: new Date().toISOString(),
  };
}
