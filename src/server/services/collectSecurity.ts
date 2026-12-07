import crypto from 'node:crypto';
import { getServerEnv } from '../config/env.ts';

const EPHEMERAL_COLLECT_SECRET = crypto.randomBytes(32).toString('hex');

const PRIVATE_OR_METADATA_IP_PATTERN =
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|::1$|fc00:|fd00:|fe80:)/i;

function getCollectAesKey(): Buffer {
  const env = getServerEnv();
  const seed =
    env.validationEncryptionKey.length > 0
      ? env.validationEncryptionKey
      : env.paymentWebhookSecret.length > 0
        ? env.paymentWebhookSecret
        : EPHEMERAL_COLLECT_SECRET;
  return crypto
    .createHash('sha256')
    .update(`m2-collect-credentials-v1:${seed}`)
    .digest();
}

export function encryptCollectCredentials(
  payload: Record<string, unknown>,
): string {
  const plaintext = JSON.stringify(payload);
  const key = getCollectAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `c1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptCollectCredentials(
  ciphertext: string | null | undefined,
): Record<string, unknown> {
  if (!ciphertext || !ciphertext.startsWith('c1:')) {
    return {};
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4) {
    return {};
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const key = getCollectAesKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as Record<string, unknown>;
}

export function maskCredentialHint(secretValue: string | null | undefined): string | null {
  const clean = (secretValue ?? '').trim();
  if (!clean) {
    return null;
  }
  if (clean.length <= 4) {
    return '****';
  }
  return `****${clean.slice(-4)}`;
}

export function validateExternalFormSourceUrl(rawUrl: string): {
  valid: boolean;
  url?: URL;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Form source URL must be a valid URL.' };
  }

  const env = getServerEnv();
  const hostname = parsed.hostname.toLowerCase();
  const isAllowlisted = env.collectAllowedExternalHosts.includes(hostname);

  if (parsed.protocol !== 'https:' && !(isAllowlisted && parsed.protocol === 'http:')) {
    return {
      valid: false,
      reason: 'Form source URL must use HTTPS protocol.',
    };
  }

  if (
    !isAllowlisted &&
    (hostname === 'localhost' ||
      hostname === 'metadata.google.internal' ||
      PRIVATE_OR_METADATA_IP_PATTERN.test(hostname))
  ) {
    return {
      valid: false,
      reason:
        'Form source host cannot target private, loopback, or metadata network addresses.',
    };
  }

  return { valid: true, url: parsed };
}

export function extractGoogleFormId(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return '';
  }
  const match = trimmed.match(/\/forms\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function computeSchemaVersionHash(schema: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(schema))
    .digest('hex');
}
