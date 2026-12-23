import crypto from 'node:crypto';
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

export async function isUidTakenTx(
  tx: DrizzleTx,
  candidateUid: string,
): Promise<boolean> {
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
 * Guarantees existing Organization UIDs remain immutable. Only permits assigning a UID
 * when a legacy organization record has a null orgUid.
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
    throw new Error('Organization not found while checking UID prefix.');
  }

  const normalized = normalizeAndValidateOrgPrefix(input.newPrefix);

  if (row.org_uid) {
    if (row.org_prefix === normalized) {
      return { orgPrefix: normalized, orgUid: row.org_uid };
    }
    throw new ValidationError(
      'Organization UID is permanent and immutable once generated.',
      [
        {
          field: 'orgPrefix',
          message:
            'Existing Organization UID cannot be edited or regenerated.',
        },
      ],
    );
  }

  const reserved = await reserveOrganizationUidTx(tx, { prefix: normalized });

  await tx
    .update(organizations)
    .set({
      orgPrefix: reserved.orgPrefix,
      orgUid: reserved.orgUid,
      uidNextSerial: reserved.nextSerial,
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, input.organizationId));

  return { orgPrefix: reserved.orgPrefix, orgUid: reserved.orgUid };
}

/**
 * Generates an unused, collision-checked member UID preview for the organization.
 * - mode='emergency': <PREFIX>-E<6-HEX>-M2 (cryptographically random emergency UID)
 * - mode='sequential': next unused <PREFIX>-NNN-M2
 */
export async function generateAvailableMemberUid(input: {
  organizationId: number;
  mode?: 'sequential' | 'emergency';
}): Promise<{ uid: string; orgPrefix: string; mode: 'sequential' | 'emergency' }> {
  const mode = input.mode === 'sequential' ? 'sequential' : 'emergency';

  return db.transaction(async (tx) => {
    const [org] = await tx
      .select({
        id: organizations.id,
        code: organizations.code,
        orgPrefix: organizations.orgPrefix,
        orgUid: organizations.orgUid,
        uidNextSerial: organizations.uidNextSerial,
      })
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    if (!org) {
      throw new ValidationError('Organization was not found.');
    }

    const prefix = deriveOrgPrefixFromCode(org.code, org.orgPrefix);

    if (mode === 'sequential') {
      let serial = Math.max(org.orgUid ? 2 : 1, Number(org.uidNextSerial || 1));
      while (serial < 999999) {
        const candidate = formatM2Uid(prefix, serial);
        const taken = await isUidTakenTx(tx, candidate);
        if (!taken) {
          return { uid: candidate, orgPrefix: prefix, mode: 'sequential' };
        }
        serial += 1;
      }
      throw new Error('Exhausted sequential UID range for organization.');
    }

    // Cryptographically random non-sequential emergency UID
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const bytes = crypto.randomBytes(6);
      let code = '';
      for (let i = 0; i < 6; i += 1) {
        code += alphabet[bytes[i] % alphabet.length];
      }
      const candidate = `${prefix}-E${code}-M2`;
      const taken = await isUidTakenTx(tx, candidate);
      if (!taken) {
        return { uid: candidate, orgPrefix: prefix, mode: 'emergency' };
      }
    }

    throw new Error('Unable to generate a unique emergency UID. Please retry.');
  });
}

