import { eq, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { organizations, userInvitations, users } from '../../db/schema.ts';
import { ValidationError } from '../errors/AppError.ts';

export type DrizzleTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const PREFIX_PATTERN = /^[A-Z0-9]{2,8}$/;
const UID_PATTERN = /^([A-Z0-9]{2,8})-(\d{3,})-M2$/;

export function normalizeAndValidateOrgPrefix(rawPrefix: string): string {
  const cleaned = rawPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!PREFIX_PATTERN.test(cleaned)) {
    throw new ValidationError(
      'Organization prefix must be 2 to 8 uppercase alphanumeric characters (e.g., CRC).',
      [
        {
          field: 'orgPrefix',
          message:
            'Organization prefix must be 2 to 8 uppercase letters or digits.',
        },
      ],
    );
  }
  return cleaned;
}

export function deriveOrgPrefixFromCode(code: string, explicitPrefix?: string | null): string {
  if (explicitPrefix && explicitPrefix.trim().length > 0) {
    return normalizeAndValidateOrgPrefix(explicitPrefix);
  }
  const stripped = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (stripped.length >= 2) {
    return stripped.slice(0, 8);
  }
  return 'ORG';
}

export function formatM2Uid(prefix: string, serial: number): string {
  const validPrefix = normalizeAndValidateOrgPrefix(prefix);
  const safeSerial = Math.max(1, Math.floor(serial));
  return `${validPrefix}-${String(safeSerial).padStart(3, '0')}-M2`;
}

export function validateGeneratedUidFormat(
  uid: string,
  expectedPrefix?: string,
): { valid: boolean; prefix?: string; serial?: number } {
  const match = UID_PATTERN.exec(uid.trim().toUpperCase());
  if (!match) {
    return { valid: false };
  }
  const prefix = match[1];
  const serial = Number(match[2]);
  if (expectedPrefix && prefix !== normalizeAndValidateOrgPrefix(expectedPrefix)) {
    return { valid: false };
  }
  return { valid: true, prefix, serial };
}

async function isUidTakenTx(tx: DrizzleTx, candidateUid: string): Promise<boolean> {
  const normalizedLower = candidateUid.toLowerCase();

  const [orgMatch] = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.orgUid, candidateUid))
    .limit(1);

  if (orgMatch) {
    return true;
  }

  const [userMatch] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      or(
        eq(users.assignedUid, candidateUid),
        eq(users.loginId, normalizedLower),
        eq(users.loginId, candidateUid),
      ),
    )
    .limit(1);

  if (userMatch) {
    return true;
  }

  const [inviteMatch] = await tx
    .select({ id: userInvitations.id })
    .from(userInvitations)
    .where(eq(userInvitations.assignedUid, candidateUid))
    .limit(1);

  return Boolean(inviteMatch);
}

/**
 * Reserves the server-generated organization UID (<PREFIX>-001-M2) transactionally,
 * protecting against concurrent registrations with advisory locks.
 */
export async function reserveOrganizationUidTx(
  tx: DrizzleTx,
  input: { prefix: string },
): Promise<{ orgPrefix: string; orgUid: string; nextSerial: number }> {
  const prefix = normalizeAndValidateOrgPrefix(input.prefix);
  const lockKey = `m2_uid_prefix_${prefix}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  let serial = 1;
  while (serial < 999999) {
    const candidate = formatM2Uid(prefix, serial);
    const taken = await isUidTakenTx(tx, candidate);
    if (!taken) {
      return {
        orgPrefix: prefix,
        orgUid: candidate,
        nextSerial: serial + 1,
      };
    }
    serial += 1;
  }

  throw new Error('Exhausted UID serial range for organization prefix.');
}

/**
 * Allocates the next sequential, collision-resistant member UID (<PREFIX>-NNN-M2)
 * using row-level locking on the organization record and advisory lock on the prefix.
 */
export async function allocateNextMemberUidTx(
  tx: DrizzleTx,
  organizationId: number,
): Promise<{ orgPrefix: string; assignedUid: string; serial: number }> {
  const lockResult = await tx.execute<{
    id: number;
    code: string;
    org_prefix: string | null;
    org_uid: string | null;
    uid_next_serial: number;
  }>(
    sql`SELECT id, code, org_prefix, org_uid, uid_next_serial FROM organizations WHERE id = ${organizationId} FOR UPDATE`,
  );

  const row = lockResult.rows[0];
  if (!row) {
    throw new Error('Organization not found while allocating UID.');
  }

  const prefix = deriveOrgPrefixFromCode(row.code, row.org_prefix);
  const prefixLockKey = `m2_uid_prefix_${prefix}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${prefixLockKey}))`);

  let serial = Math.max(row.org_uid ? 2 : 1, Number(row.uid_next_serial || 1));

  while (serial < 999999) {
    const candidate = formatM2Uid(prefix, serial);
    const taken = await isUidTakenTx(tx, candidate);
    if (!taken) {
      await tx
        .update(organizations)
        .set({
          orgPrefix: prefix,
          uidNextSerial: serial + 1,
          updatedAt: new Date(),
        })
        .where(eq(organizations.id, organizationId));

      return {
        orgPrefix: prefix,
        assignedUid: candidate,
        serial,
      };
    }
    serial += 1;
  }

  throw new Error('Exhausted sequential UID range for organization.');
}

/**
 * Checks whether an organization prefix is unclaimed by any other organization.
 */
export async function assertOrgPrefixUniqueTx(
  tx: DrizzleTx,
  input: { prefix: string; excludeOrganizationId?: number },
): Promise<string> {
  const normalized = normalizeAndValidateOrgPrefix(input.prefix);
  const lockKey = `m2_uid_prefix_${normalized}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  const existingOrgs = await tx
    .select({ id: organizations.id, orgPrefix: organizations.orgPrefix })
    .from(organizations)
    .where(eq(organizations.orgPrefix, normalized));

  const conflict = existingOrgs.find(
    (o) => o.id !== input.excludeOrganizationId,
  );
  if (conflict) {
    throw new ValidationError(
      `Organization prefix "${normalized}" is already assigned to another organization.`,
      [
        {
          field: 'orgPrefix',
          message: `Organization prefix "${normalized}" is already in use.`,
        },
      ],
    );
  }

  return normalized;
}

/**
 * Updates an organization's UID prefix only if no member/invitation UIDs have been allocated yet.
 */
export async function updateOrganizationPrefixTx(
  tx: DrizzleTx,
  input: { organizationId: number; newPrefix: string },
): Promise<{ orgPrefix: string; orgUid: string }> {
  const lockResult = await tx.execute<{
    id: number;
    org_prefix: string | null;
    org_uid: string | null;
    uid_next_serial: number;
  }>(
    sql`SELECT id, org_prefix, org_uid, uid_next_serial FROM organizations WHERE id = ${input.organizationId} FOR UPDATE`,
  );

  const row = lockResult.rows[0];
  if (!row) {
    throw new Error('Organization not found while updating UID prefix.');
  }

  const normalized = await assertOrgPrefixUniqueTx(tx, {
    prefix: input.newPrefix,
    excludeOrganizationId: input.organizationId,
  });

  if (row.org_prefix === normalized && row.org_uid) {
    return { orgPrefix: normalized, orgUid: row.org_uid };
  }

  const [existingInvite] = await tx
    .select({ id: userInvitations.id })
    .from(userInvitations)
    .where(eq(userInvitations.organizationId, input.organizationId))
    .limit(1);

  if (existingInvite || Number(row.uid_next_serial || 1) > 2) {
    throw new ValidationError(
      'Organization UID prefix cannot be changed after member or invitation UIDs have been issued.',
      [
        {
          field: 'orgPrefix',
          message:
            'Prefix is locked once member UIDs have been generated for this organization.',
        },
      ],
    );
  }

  const newOrgUid = formatM2Uid(normalized, 1);
  if (await isUidTakenTx(tx, newOrgUid)) {
    throw new ValidationError(
      `Organization prefix "${normalized}" conflicts with an existing UID.`,
    );
  }

  await tx
    .update(organizations)
    .set({
      orgPrefix: normalized,
      orgUid: newOrgUid,
      uidNextSerial: 2,
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, input.organizationId));

  return { orgPrefix: normalized, orgUid: newOrgUid };
}

