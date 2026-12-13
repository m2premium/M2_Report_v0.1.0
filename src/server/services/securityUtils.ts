import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SENSITIVE_KEY_PATTERN =
  /(password|passphrase|secret|token|authorization|cookie|apikey|api_key|privatekey|private_key|signingsecret|webhooksecret|accountnumber|account_number|bankaccount|facecapture|facedata|biometric|imagedata|rawpayload|credential|encryptionkey)/i;

const REDACTED_MARKER = '[REDACTED]';

function sanitizeStringValue(val: string): string {
  if (/^Bearer\s+[A-Za-z0-9._~+/-]+=*$/i.test(val.trim())) {
    return 'Bearer [REDACTED]';
  }
  return val.replace(/Bearer\s+[A-Za-z0-9._~+/-]{10,}=*/gi, 'Bearer [REDACTED]');
}

export function redactSensitiveData<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeStringValue(value) as T;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1)) as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      if (
        typeof v === 'string' &&
        /account/i.test(k) &&
        !/(secret|token|key|password)/i.test(k) &&
        v.trim().length >= 4
      ) {
        const digits = v.trim();
        out[k] = `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
      } else {
        out[k] = REDACTED_MARKER;
      }
    } else {
      out[k] = redactSensitiveData(v, depth + 1);
    }
  }
  return out as T;
}

export function extractTrustedClientIp(req: {
  ip?: string | null;
  socket?: { remoteAddress?: string | null } | null;
}): string | null {
  const candidate =
    typeof req.ip === 'string' && req.ip.trim().length > 0
      ? req.ip.trim()
      : typeof req.socket?.remoteAddress === 'string' &&
          req.socket.remoteAddress.trim().length > 0
        ? req.socket.remoteAddress.trim()
        : null;

  if (!candidate) {
    return null;
  }
  // Strip IPv6-mapped IPv4 prefix cleanly
  return candidate.startsWith('::ffff:') ? candidate.slice(7) : candidate;
}

export function summarizeClientIp(rawIp: string | null | undefined): string | null {
  if (!rawIp || !rawIp.trim()) {
    return null;
  }
  const clean = rawIp.trim().startsWith('::ffff:')
    ? rawIp.trim().slice(7)
    : rawIp.trim();
  if (clean === '::1' || clean === '127.0.0.1') {
    return 'loopback';
  }
  const ipv4Parts = clean.split('.');
  if (ipv4Parts.length === 4) {
    return `${ipv4Parts[0]}.${ipv4Parts[1]}.${ipv4Parts[2]}.x`;
  }
  const ipv6Parts = clean.split(':').filter(Boolean);
  if (ipv6Parts.length >= 2) {
    return `${ipv6Parts[0]}:${ipv6Parts[1]}::/32`;
  }
  return 'masked-network';
}

export function summarizeDeviceFromUserAgent(
  userAgent: string | null | undefined,
): string {
  if (!userAgent || !userAgent.trim()) {
    return 'Unknown client';
  }
  const ua = userAgent.toLowerCase();
  let browser = 'Browser';
  if (ua.includes('edg/')) browser = 'Edge';
  else if (ua.includes('chrome/') && !ua.includes('edg/')) browser = 'Chrome';
  else if (ua.includes('firefox/')) browser = 'Firefox';
  else if (ua.includes('safari/') && !ua.includes('chrome/')) browser = 'Safari';
  else if (ua.includes('node') || ua.includes('undici') || ua.includes('fetch'))
    browser = 'API Client';
  else if (ua.includes('curl/')) browser = 'CLI Client';

  let os = '';
  if (ua.includes('android')) os = 'Android';
  else if (ua.includes('iphone') || ua.includes('ipad')) os = 'iOS';
  else if (ua.includes('windows')) os = 'Windows';
  else if (ua.includes('mac os')) os = 'macOS';
  else if (ua.includes('linux')) os = 'Linux';

  return os ? `${browser} · ${os}` : browser;
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeJson(v)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
    .join(',')}}`;
}

export function computeAuditEventHash(input: {
  previousHash: string | null;
  organizationId: number | null;
  actorUserId: number | null;
  actorRole: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAtIso: string;
}): string {
  const canonicalPayload = canonicalizeJson({
    previousHash: input.previousHash ?? 'GENESIS',
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    details: redactSensitiveData(input.details),
    createdAtIso: input.createdAtIso,
  });

  return crypto.createHash('sha256').update(canonicalPayload).digest('hex');
}

/**
 * HTTP Security Headers middleware compatible with AI Studio cross-origin iFrame hosting
 * (explicitly avoids X-Frame-Options or restrictive CSP frame-ancestors).
 */
export function iframeSafeSecurityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), geolocation=(self), microphone=()',
  );
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] ?? '')
      .toLowerCase()
      .includes('https');
  if (process.env.NODE_ENV === 'production' && isHttps) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains',
    );
  }

  if (req.path.startsWith('/api/')) {
    res.setHeader(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, private',
    );
    res.setHeader('Pragma', 'no-cache');
  }

  next();
}
