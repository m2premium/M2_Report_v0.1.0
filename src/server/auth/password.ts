import crypto from 'node:crypto';

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const MAXMEM = 64 * 1024 * 1024;

function deriveScryptKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: crypto.ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keyLength, options, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

// Precomputed valid-format hash used for constant-time comparison when user does not exist
const DUMMY_SALT_B64 = Buffer.alloc(SALT_BYTES, 0x5a).toString('base64');
const DUMMY_HASH_B64 = Buffer.alloc(KEY_LENGTH, 0xa5).toString('base64');
const DUMMY_STORED_HASH = `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${DUMMY_SALT_B64}$${DUMMY_HASH_B64}`;

export interface PasswordStrengthResult {
  valid: boolean;
  errors: string[];
}

export function validatePasswordStrength(password: string): PasswordStrengthResult {
  const errors: string[] = [];
  if (password.length < 10) {
    errors.push('Password must be at least 10 characters long.');
  }
  if (password.length > 128) {
    errors.push('Password must be 128 characters or fewer.');
  }
  if (!/[A-Z]/.test(password)) {
    errors.push('Password must include at least one uppercase letter.');
  }
  if (!/[a-z]/.test(password)) {
    errors.push('Password must include at least one lowercase letter.');
  }
  if (!/[0-9]/.test(password)) {
    errors.push('Password must include at least one number.');
  }
  return {
    valid: errors.length === 0,
    errors,
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await deriveScryptKey(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: MAXMEM,
  });

  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'base64');
  const expectedHash = Buffer.from(parts[5], 'base64');

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    salt.length === 0 ||
    expectedHash.length === 0
  ) {
    return false;
  }

  const derived = await deriveScryptKey(password, salt, expectedHash.length, {
    N,
    r,
    p,
    maxmem: MAXMEM,
  });

  if (derived.length !== expectedHash.length) {
    return false;
  }

  return crypto.timingSafeEqual(derived, expectedHash);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_STORED_HASH);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export const DEFAULT_INITIAL_PASSWORD = '123456';
export const LOCKED_SUPER_ADMIN_EMAIL = 'm2premium.bus@gmail.com';

export function resolveBootstrapOwnerRole(
  canonicalRoles: readonly string[],
): string {
  const uniqueRoles = Array.from(
    new Set(canonicalRoles.map((r) => r.trim().toLowerCase()).filter(Boolean)),
  );
  if (uniqueRoles.length > 2) {
    if (uniqueRoles.includes('super_admin')) {
      return 'super_admin';
    }
    throw new Error(
      `Ambiguous RBAC role structure (${uniqueRoles.join(', ')}): expected super_admin role for multi-role application.`,
    );
  }
  if (uniqueRoles.length === 2) {
    if (uniqueRoles.includes('admin')) {
      return 'admin';
    }
    throw new Error(
      `Ambiguous RBAC role structure (${uniqueRoles.join(', ')}): expected admin role for two-role application.`,
    );
  }
  throw new Error(
    `Ambiguous RBAC role structure (${uniqueRoles.length} role(s) detected).`,
  );
}

export function isLockedSuperAdminEmail(email?: string | null): boolean {
  if (!email) {
    return false;
  }
  return email.trim().toLowerCase() === LOCKED_SUPER_ADMIN_EMAIL;
}

export function isSuperAdminEmailAuthorized(email?: string | null): boolean {
  if (!email) {
    return false;
  }
  const normalized = email.trim().toLowerCase();
  if (normalized === LOCKED_SUPER_ADMIN_EMAIL) {
    return true;
  }
  return (
    process.env.VITEST === 'true' && normalized.endsWith('@m2test.local')
  );
}

export function generateTemporaryPassword(_length = 6): string {
  return DEFAULT_INITIAL_PASSWORD;
}

