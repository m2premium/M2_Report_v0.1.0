import crypto from 'node:crypto';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { FileScanStatus } from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import { ValidationError } from '../errors/AppError.ts';

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

export interface AllowedFormatRule {
  readonly extension: string;
  readonly canonicalMime: string;
  readonly acceptedDeclaredMimes: readonly string[];
  readonly kind:
    | 'zip_office'
    | 'pdf'
    | 'png'
    | 'jpeg'
    | 'webp'
    | 'text'
    | 'json'
    | 'audio_webm'
    | 'audio_ogg'
    | 'audio_wav'
    | 'audio_mp3'
    | 'audio_mp4';
}

export const PERMITTED_FILE_FORMATS: Readonly<Record<string, AllowedFormatRule>> = {
  xlsx: {
    extension: 'xlsx',
    canonicalMime:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    acceptedDeclaredMimes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream',
      'application/zip',
    ],
    kind: 'zip_office',
  },
  docx: {
    extension: 'docx',
    canonicalMime:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    acceptedDeclaredMimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream',
      'application/zip',
    ],
    kind: 'zip_office',
  },
  csv: {
    extension: 'csv',
    canonicalMime: 'text/csv',
    acceptedDeclaredMimes: [
      'text/csv',
      'application/csv',
      'text/plain',
      'application/vnd.ms-excel',
      'application/octet-stream',
    ],
    kind: 'text',
  },
  txt: {
    extension: 'txt',
    canonicalMime: 'text/plain',
    acceptedDeclaredMimes: ['text/plain', 'application/octet-stream'],
    kind: 'text',
  },
  json: {
    extension: 'json',
    canonicalMime: 'application/json',
    acceptedDeclaredMimes: ['application/json', 'text/json', 'text/plain'],
    kind: 'json',
  },
  pdf: {
    extension: 'pdf',
    canonicalMime: 'application/pdf',
    acceptedDeclaredMimes: ['application/pdf', 'application/octet-stream'],
    kind: 'pdf',
  },
  png: {
    extension: 'png',
    canonicalMime: 'image/png',
    acceptedDeclaredMimes: ['image/png', 'application/octet-stream'],
    kind: 'png',
  },
  jpg: {
    extension: 'jpg',
    canonicalMime: 'image/jpeg',
    acceptedDeclaredMimes: ['image/jpeg', 'image/jpg', 'application/octet-stream'],
    kind: 'jpeg',
  },
  jpeg: {
    extension: 'jpeg',
    canonicalMime: 'image/jpeg',
    acceptedDeclaredMimes: ['image/jpeg', 'image/jpg', 'application/octet-stream'],
    kind: 'jpeg',
  },
  webp: {
    extension: 'webp',
    canonicalMime: 'image/webp',
    acceptedDeclaredMimes: ['image/webp', 'application/octet-stream'],
    kind: 'webp',
  },
  webm: {
    extension: 'webm',
    canonicalMime: 'audio/webm',
    acceptedDeclaredMimes: ['audio/webm', 'video/webm', 'application/octet-stream'],
    kind: 'audio_webm',
  },
  ogg: {
    extension: 'ogg',
    canonicalMime: 'audio/ogg',
    acceptedDeclaredMimes: ['audio/ogg', 'application/ogg', 'application/octet-stream'],
    kind: 'audio_ogg',
  },
  wav: {
    extension: 'wav',
    canonicalMime: 'audio/wav',
    acceptedDeclaredMimes: ['audio/wav', 'audio/x-wav', 'audio/wave', 'application/octet-stream'],
    kind: 'audio_wav',
  },
  mp3: {
    extension: 'mp3',
    canonicalMime: 'audio/mpeg',
    acceptedDeclaredMimes: ['audio/mpeg', 'audio/mp3', 'application/octet-stream'],
    kind: 'audio_mp3',
  },
  m4a: {
    extension: 'm4a',
    canonicalMime: 'audio/mp4',
    acceptedDeclaredMimes: ['audio/mp4', 'audio/x-m4a', 'audio/aac', 'application/octet-stream'],
    kind: 'audio_mp4',
  },
};

export function sanitizeFileName(rawName: string): {
  originalName: string;
  safeName: string;
  extension: string;
} {
  const base = path.posix.basename(rawName.replace(/\\/g, '/').trim());
  if (!base || base === '.' || base === '..') {
    throw new ValidationError('A valid filename is required.');
  }

  const extWithDot = path.posix.extname(base).toLowerCase();
  const extension = extWithDot.startsWith('.') ? extWithDot.slice(1) : extWithDot;
  const stemRaw = base.slice(0, base.length - extWithDot.length) || 'file';
  const safeStem = stemRaw
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96) || 'document';

  const safeName = extension ? `${safeStem}.${extension}` : safeStem;

  return {
    originalName: base.slice(0, 180),
    safeName,
    extension,
  };
}

function hasExecutableOrUnsafeMagic(header: Buffer): boolean {
  if (header.length >= 2 && header[0] === 0x4d && header[1] === 0x5a) {
    // MZ (Windows PE/EXE/DLL)
    return true;
  }
  if (
    header.length >= 4 &&
    header[0] === 0x7f &&
    header[1] === 0x45 &&
    header[2] === 0x4c &&
    header[3] === 0x46
  ) {
    // ELF Linux binary
    return true;
  }
  if (header.length >= 2 && header[0] === 0x23 && header[1] === 0x21) {
    // Shebang #! script
    return true;
  }
  if (
    header.length >= 4 &&
    ((header[0] === 0xfe && header[1] === 0xed && header[2] === 0xfa) ||
      (header[0] === 0xcf && header[1] === 0xfa && header[2] === 0xed))
  ) {
    // Mach-O binary
    return true;
  }
  return false;
}

function isLikelyPrintableUtf8Text(sample: Buffer): boolean {
  if (sample.length === 0) {
    return false;
  }
  if (sample.includes(0x00)) {
    return false;
  }
  const text = sample.toString('utf8');
  if (text.includes('\uFFFD')) {
    return false;
  }
  // Reject HTML/SVG script payloads masquerading as CSV or TXT
  const lower = text.trimStart().toLowerCase();
  if (
    lower.startsWith('<!doctype html') ||
    lower.startsWith('<html') ||
    lower.startsWith('<script') ||
    lower.startsWith('<svg')
  ) {
    return false;
  }
  return true;
}

export function validateDeclaredFormatMetadata(input: {
  fileName: string;
  declaredMimeType: string;
  allowedExtensions: readonly string[];
}): {
  originalName: string;
  safeName: string;
  extension: string;
  rule: AllowedFormatRule;
} {
  const { originalName, safeName, extension } = sanitizeFileName(input.fileName);
  const allowedSet = new Set(input.allowedExtensions.map((e) => e.toLowerCase()));
  if (!extension || !allowedSet.has(extension)) {
    throw new ValidationError(
      `File type ".${extension || 'unknown'}" is not permitted by platform storage policy.`,
    );
  }

  const rule = PERMITTED_FILE_FORMATS[extension];
  if (!rule) {
    throw new ValidationError(
      `Unsupported file format ".${extension}".`,
    );
  }

  const normalizedMime = input.declaredMimeType.split(';')[0].trim().toLowerCase();
  if (
    normalizedMime &&
    !rule.acceptedDeclaredMimes.includes(normalizedMime)
  ) {
    throw new ValidationError(
      `Declared MIME type "${normalizedMime}" does not match ".${extension}" file policy.`,
    );
  }

  return { originalName, safeName, extension, rule };
}

export function verifyMagicBytesMatchesFormat(
  header: Buffer,
  rule: AllowedFormatRule,
): { detectedMimeType: string } {
  if (header.length === 0) {
    throw new ValidationError('Uploaded file cannot be empty.');
  }

  if (hasExecutableOrUnsafeMagic(header)) {
    throw new ValidationError(
      'File signature matches a restricted executable or script format and was rejected.',
    );
  }

  switch (rule.kind) {
    case 'pdf': {
      const prefix = header.subarray(0, 5).toString('ascii');
      if (prefix !== '%PDF-') {
        throw new ValidationError(
          'File content does not match PDF signature (%PDF-).',
        );
      }
      return { detectedMimeType: 'application/pdf' };
    }
    case 'png': {
      const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (header.length < 8 || !header.subarray(0, 8).equals(pngSig)) {
        throw new ValidationError('File content does not match PNG image signature.');
      }
      return { detectedMimeType: 'image/png' };
    }
    case 'jpeg': {
      if (
        header.length < 3 ||
        header[0] !== 0xff ||
        header[1] !== 0xd8 ||
        header[2] !== 0xff
      ) {
        throw new ValidationError('File content does not match JPEG image signature.');
      }
      return { detectedMimeType: 'image/jpeg' };
    }
    case 'webp': {
      if (
        header.length < 12 ||
        header.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        header.subarray(8, 12).toString('ascii') !== 'WEBP'
      ) {
        throw new ValidationError('File content does not match WEBP image signature.');
      }
      return { detectedMimeType: 'image/webp' };
    }
    case 'zip_office': {
      if (
        header.length < 4 ||
        header[0] !== 0x50 ||
        header[1] !== 0x4b ||
        (header[2] !== 0x03 && header[2] !== 0x05 && header[2] !== 0x07)
      ) {
        throw new ValidationError(
          `File content does not match valid .${rule.extension} OpenXML archive signature.`,
        );
      }
      return { detectedMimeType: rule.canonicalMime };
    }
    case 'json': {
      if (!isLikelyPrintableUtf8Text(header)) {
        throw new ValidationError(
          'JSON upload contains binary or invalid UTF-8 bytes.',
        );
      }
      const trimmed = header.toString('utf8').trimStart();
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        throw new ValidationError('File content does not appear to be valid JSON.');
      }
      return { detectedMimeType: 'application/json' };
    }
    case 'text': {
      if (!isLikelyPrintableUtf8Text(header)) {
        throw new ValidationError(
          `File content contains binary or restricted markup bytes disallowed for .${rule.extension}.`,
        );
      }
      return { detectedMimeType: rule.canonicalMime };
    }
    case 'audio_webm': {
      if (
        header.length < 4 ||
        header[0] !== 0x1a ||
        header[1] !== 0x45 ||
        header[2] !== 0xdf ||
        header[3] !== 0xa3
      ) {
        throw new ValidationError('File content does not match WebM audio signature.');
      }
      return { detectedMimeType: 'audio/webm' };
    }
    case 'audio_ogg': {
      if (header.length < 4 || header.subarray(0, 4).toString('ascii') !== 'OggS') {
        throw new ValidationError('File content does not match OGG audio signature.');
      }
      return { detectedMimeType: 'audio/ogg' };
    }
    case 'audio_wav': {
      if (
        header.length < 12 ||
        header.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        header.subarray(8, 12).toString('ascii') !== 'WAVE'
      ) {
        throw new ValidationError('File content does not match WAV audio signature.');
      }
      return { detectedMimeType: 'audio/wav' };
    }
    case 'audio_mp3': {
      const isId3 = header.length >= 3 && header.subarray(0, 3).toString('ascii') === 'ID3';
      const isSync =
        header.length >= 2 &&
        header[0] === 0xff &&
        (header[1] === 0xfb || header[1] === 0xf3 || header[1] === 0xf2 || header[1] === 0xe3);
      if (!isId3 && !isSync) {
        throw new ValidationError('File content does not match MP3 audio signature.');
      }
      return { detectedMimeType: 'audio/mpeg' };
    }
    case 'audio_mp4': {
      if (header.length < 8 || header.subarray(4, 8).toString('ascii') !== 'ftyp') {
        throw new ValidationError('File content does not match M4A/MP4 audio signature.');
      }
      return { detectedMimeType: 'audio/mp4' };
    }
  }
}

export function buildPrivateObjectKey(
  organizationId: number,
  extension: string,
): { fileKey: string; objectKey: string } {
  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const uuid = crypto.randomUUID();
  const fileKey = `m2f_${uuid.replace(/-/g, '')}`;
  const safeExt = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  return {
    fileKey,
    objectKey: `org-${organizationId}/${year}/${month}/${uuid}.${safeExt}`,
  };
}

export interface MalwareScanInput {
  fileKey: string;
  safeName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  openStream: () => Promise<Readable>;
}

export interface MalwareScanResult {
  status: FileScanStatus;
  details: string;
}

export interface MalwareScanner {
  scan(input: MalwareScanInput): Promise<MalwareScanResult>;
}

/**
 * Malware scanner integration client.
 * When MALWARE_SCANNER_URL is unset, returns explicit SKIPPED_UNCONFIGURED instead of faking AV scans.
 */
export class HttpMalwareScannerClient implements MalwareScanner {
  public async scan(input: MalwareScanInput): Promise<MalwareScanResult> {
    const env = getServerEnv();
    if (!env.isMalwareScannerConfigured) {
      return {
        status: 'SKIPPED_UNCONFIGURED',
        details:
          'External malware scanning endpoint is not configured (MALWARE_SCANNER_URL unset); magic-byte & MIME validation passed.',
      };
    }

    const stream = await input.openStream();
    const chunks: Buffer[] = [];
    for await (const c of stream) {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    }
    const payload = Buffer.concat(chunks);

    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': input.safeName,
      'X-File-Sha256': input.sha256,
    };
    if (env.malwareScannerApiKey) {
      headers['Authorization'] = `Bearer ${env.malwareScannerApiKey}`;
    }

    const res = await fetch(env.malwareScannerUrl, {
      method: 'POST',
      headers,
      body: new Uint8Array(payload),
    });

    if (!res.ok) {
      return {
        status: 'PENDING',
        details: `Malware scanner returned HTTP ${res.status}; queued for retry.`,
      };
    }

    const body = (await res.json().catch(() => ({}))) as {
      clean?: boolean;
      infected?: boolean;
      signature?: string;
    };
    if (body.infected === true || body.clean === false) {
      return {
        status: 'INFECTED',
        details: body.signature
          ? `Malware detected: ${body.signature}`
          : 'Malware scanner flagged uploaded file.',
      };
    }

    return {
      status: 'CLEAN',
      details: 'Verified clean by external malware scanner.',
    };
  }
}

export function getStorageSigningSecret(): string {
  const env = getServerEnv();
  if (env.storageSigningSecret.length >= 16) {
    return env.storageSigningSecret;
  }
  if (env.paymentWebhookSecret.length >= 16) {
    return env.paymentWebhookSecret;
  }
  return EPHEMERAL_SIGNING_KEY;
}

export function createSignedShareToken(): {
  shareToken: string;
  tokenHash: string;
} {
  const nonce = crypto.randomBytes(24).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getStorageSigningSecret())
    .update(nonce)
    .digest('base64url');
  const shareToken = `${nonce}.${sig}`;
  const tokenHash = hashShareToken(shareToken);
  return { shareToken, tokenHash };
}

export function verifySignedShareTokenFormat(shareToken: string): boolean {
  const parts = shareToken.trim().split('.');
  if (parts.length !== 2) {
    return false;
  }
  const [nonce, sig] = parts;
  if (!nonce || !sig) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', getStorageSigningSecret())
    .update(nonce)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  return (
    sigBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(sigBuf, expectedBuf)
  );
}

export function hashShareToken(shareToken: string): string {
  return crypto.createHash('sha256').update(shareToken.trim()).digest('hex');
}
