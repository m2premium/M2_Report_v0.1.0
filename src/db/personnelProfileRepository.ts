import { and, desc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { db } from './index.ts';
import {
  organizationMemberships,
  organizations,
  personnelProfiles,
  users,
} from './schema.ts';
import type { AccountStatus, PlatformRole } from '../shared/types/tenant.ts';

export interface PersonnelRawRecord {
  user: typeof users.$inferSelect;
  profile: typeof personnelProfiles.$inferSelect | null;
  membership: typeof organizationMemberships.$inferSelect | null;
  organization: typeof organizations.$inferSelect | null;
}

export function normalizePersonnelAccountStatus(value: string): AccountStatus {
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

export function normalizePersonnelPlatformRole(value: string): PlatformRole {
  if (value === 'super_admin' || value === 'org_admin' || value === 'org_user') {
    return value;
  }
  return 'org_user';
}

export async function findPersonnelRecordByUserId(
  targetUserId: number,
  preferredOrganizationId?: number | null,
): Promise<PersonnelRawRecord | null> {
  const [userRow] = await db
    .select()
    .from(users)
    .where(eq(users.id, targetUserId))
    .limit(1);

  if (!userRow) {
    return null;
  }

  const [profileRow] = await db
    .select()
    .from(personnelProfiles)
    .where(eq(personnelProfiles.userId, targetUserId))
    .limit(1);

  const membershipRows = await db
    .select({
      membership: organizationMemberships,
      organization: organizations,
    })
    .from(organizationMemberships)
    .innerJoin(
      organizations,
      eq(organizationMemberships.organizationId, organizations.id),
    )
    .where(eq(organizationMemberships.userId, targetUserId))
    .orderBy(desc(organizationMemberships.createdAt));

  let chosen =
    preferredOrganizationId != null
      ? membershipRows.find(
          (r) => r.organization.id === preferredOrganizationId,
        )
      : undefined;

  if (!chosen) {
    chosen =
      membershipRows.find((r) => r.membership.status === 'active') ??
      membershipRows[0];
  }

  return {
    user: userRow,
    profile: profileRow ?? null,
    membership: chosen?.membership ?? null,
    organization: chosen?.organization ?? null,
  };
}

export async function listPersonnelDirectoryRecords(input: {
  actorRole: PlatformRole;
  organizationId?: number | null;
  search?: string;
  limit?: number;
}): Promise<PersonnelRawRecord[]> {
  const conditions: SQL[] = [];

  if (input.search && input.search.trim().length > 0) {
    const pattern = `%${input.search.trim()}%`;
    conditions.push(
      or(
        ilike(users.email, pattern),
        ilike(users.displayName, pattern),
        ilike(users.assignedUid, pattern),
        ilike(users.loginId, pattern),
      )!,
    );
  }

  const maxLimit = Math.min(100, Math.max(1, input.limit ?? 50));

  if (input.actorRole !== 'super_admin' || input.organizationId != null) {
    if (!input.organizationId) {
      return [];
    }

    const memberConditions: SQL[] = [
      eq(organizationMemberships.organizationId, input.organizationId),
      ...conditions,
    ];

    const rows = await db
      .select({
        user: users,
        profile: personnelProfiles,
        membership: organizationMemberships,
        organization: organizations,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .innerJoin(
        organizations,
        eq(organizationMemberships.organizationId, organizations.id),
      )
      .leftJoin(personnelProfiles, eq(personnelProfiles.userId, users.id))
      .where(and(...memberConditions))
      .orderBy(desc(organizationMemberships.createdAt))
      .limit(maxLimit);

    return rows.filter((r) =>
      input.actorRole === 'super_admin'
        ? true
        : r.user.platformRole !== 'super_admin',
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const userRows = whereClause
    ? await db
        .select()
        .from(users)
        .where(whereClause)
        .orderBy(desc(users.createdAt))
        .limit(maxLimit)
    : await db.select().from(users).orderBy(desc(users.createdAt)).limit(maxLimit);

  if (userRows.length === 0) {
    return [];
  }

  const userIds = userRows.map((u) => u.id);
  const [profileRows, membershipRows] = await Promise.all([
    db
      .select()
      .from(personnelProfiles)
      .where(inArray(personnelProfiles.userId, userIds)),
    db
      .select({
        membership: organizationMemberships,
        organization: organizations,
      })
      .from(organizationMemberships)
      .innerJoin(
        organizations,
        eq(organizationMemberships.organizationId, organizations.id),
      )
      .where(inArray(organizationMemberships.userId, userIds))
      .orderBy(desc(organizationMemberships.createdAt)),
  ]);

  const profileMap = new Map(profileRows.map((p) => [p.userId, p]));
  const membershipMap = new Map<
    number,
    {
      membership: typeof organizationMemberships.$inferSelect;
      organization: typeof organizations.$inferSelect;
    }
  >();
  for (const row of membershipRows) {
    if (!membershipMap.has(row.membership.userId)) {
      membershipMap.set(row.membership.userId, row);
    }
  }

  return userRows.map((u) => {
    const memberInfo = membershipMap.get(u.id);
    return {
      user: u,
      profile: profileMap.get(u.id) ?? null,
      membership: memberInfo?.membership ?? null,
      organization: memberInfo?.organization ?? null,
    };
  });
}

export async function isTargetUserMemberOfOrganization(
  targetUserId: number,
  organizationId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: organizationMemberships.id })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.userId, targetUserId),
        eq(organizationMemberships.organizationId, organizationId),
      ),
    )
    .limit(1);

  return Boolean(row);
}

export async function upsertPersonnelProfileDetails(input: {
  targetUserId: number;
  actorUserId: number;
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
}): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    if (input.displayName !== undefined) {
      await tx
        .update(users)
        .set({
          displayName: input.displayName ? input.displayName.trim() : null,
          updatedAt: now,
        })
        .where(eq(users.id, input.targetUserId));
    }

    const insertValues: typeof personnelProfiles.$inferInsert = {
      userId: input.targetUserId,
      primaryPhone:
        input.primaryPhone !== undefined ? input.primaryPhone : undefined,
      departmentTeam:
        input.departmentTeam !== undefined ? input.departmentTeam : undefined,
      address: input.address !== undefined ? input.address : undefined,
      dateOfBirth:
        input.dateOfBirth !== undefined ? input.dateOfBirth : undefined,
      gender: input.gender !== undefined ? input.gender : undefined,
      qualifications:
        input.qualifications !== undefined ? input.qualifications : undefined,
      emergencyContactName:
        input.emergencyContactName !== undefined
          ? input.emergencyContactName
          : undefined,
      emergencyContactPhone:
        input.emergencyContactPhone !== undefined
          ? input.emergencyContactPhone
          : undefined,
      bio: input.bio !== undefined ? input.bio : undefined,
      avatarDataUrl:
        input.avatarDataUrl !== undefined ? input.avatarDataUrl : undefined,
      updatedByUserId: input.actorUserId,
      updatedAt: now,
    };

    const updateSet: Partial<typeof personnelProfiles.$inferInsert> = {
      updatedByUserId: input.actorUserId,
      updatedAt: now,
    };
    if (input.primaryPhone !== undefined) updateSet.primaryPhone = input.primaryPhone;
    if (input.departmentTeam !== undefined)
      updateSet.departmentTeam = input.departmentTeam;
    if (input.address !== undefined) updateSet.address = input.address;
    if (input.dateOfBirth !== undefined) updateSet.dateOfBirth = input.dateOfBirth;
    if (input.gender !== undefined) updateSet.gender = input.gender;
    if (input.qualifications !== undefined)
      updateSet.qualifications = input.qualifications;
    if (input.emergencyContactName !== undefined)
      updateSet.emergencyContactName = input.emergencyContactName;
    if (input.emergencyContactPhone !== undefined)
      updateSet.emergencyContactPhone = input.emergencyContactPhone;
    if (input.bio !== undefined) updateSet.bio = input.bio;
    if (input.avatarDataUrl !== undefined)
      updateSet.avatarDataUrl = input.avatarDataUrl;

    await tx
      .insert(personnelProfiles)
      .values(insertValues)
      .onConflictDoUpdate({
        target: personnelProfiles.userId,
        set: updateSet,
      });
  });
}

export async function upsertPersonnelFinancialDetails(input: {
  targetUserId: number;
  actorUserId: number;
  bankName: string;
  bankCode: string | null;
  bankAccountName: string;
  encryptedAccountNumber: string;
  bankAccountLast4: string;
}): Promise<void> {
  const now = new Date();
  await db
    .insert(personnelProfiles)
    .values({
      userId: input.targetUserId,
      bankName: input.bankName,
      bankCode: input.bankCode,
      bankAccountName: input.bankAccountName,
      bankAccountNumberEncrypted: input.encryptedAccountNumber,
      bankAccountLast4: input.bankAccountLast4,
      bankUpdatedAt: now,
      updatedByUserId: input.actorUserId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: personnelProfiles.userId,
      set: {
        bankName: input.bankName,
        bankCode: input.bankCode,
        bankAccountName: input.bankAccountName,
        bankAccountNumberEncrypted: input.encryptedAccountNumber,
        bankAccountLast4: input.bankAccountLast4,
        bankUpdatedAt: now,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      },
    });
}
