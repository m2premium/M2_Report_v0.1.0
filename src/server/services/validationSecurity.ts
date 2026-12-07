import crypto from 'node:crypto';
import type {
  BankDirectoryEntry,
  NameMatchConfig,
  ValidationColumnMappingConfig,
  ValidationFormatStatus,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';

const EPHEMERAL_DEV_ENCRYPTION_KEY = crypto
  .randomBytes(32)
  .toString('hex');

export const BANK_DIRECTORY: readonly BankDirectoryEntry[] = [
  {
    code: '011',
    name: 'First National Sandbox Bank',
    aliases: ['first national', 'first national bank', 'fnb', 'fnsb', '011'],
    accountNumberLength: 10,
  },
  {
    code: '033',
    name: 'United Metro Sandbox Bank',
    aliases: ['united metro', 'united metro bank', 'umb', 'umsb', '033'],
    accountNumberLength: 10,
  },
  {
    code: '044',
    name: 'Continental Trust Sandbox',
    aliases: ['continental trust', 'continental', 'ctb', 'cts', '044'],
    accountNumberLength: 10,
  },
  {
    code: '057',
    name: 'Civic Savings Sandbox',
    aliases: ['civic savings', 'civic', 'civic bank', 'csb', '057'],
    accountNumberLength: 10,
  },
  {
    code: '058',
    name: 'Apex Commercial Sandbox',
    aliases: ['apex commercial', 'apex bank', 'apex', 'acb', '058'],
    accountNumberLength: 10,
  },
  {
    code: '070',
    name: 'Fidelity Bridge Sandbox Bank',
    aliases: ['fidelity bridge', 'fidelity', 'fbb', '070'],
    accountNumberLength: 10,
  },
];

function getDerivedAesKey(): Buffer {
  const env = getServerEnv();
  const seed =
    env.validationEncryptionKey.length > 0
      ? env.validationEncryptionKey
      : env.paymentWebhookSecret.length > 0
        ? env.paymentWebhookSecret
        : EPHEMERAL_DEV_ENCRYPTION_KEY;
  return crypto
    .createHash('sha256')
    .update(`m2-validation-aes-v1:${seed}`)
    .digest();
}

function getDerivedHmacKey(): Buffer {
  const env = getServerEnv();
  const seed =
    env.validationEncryptionKey.length > 0
      ? env.validationEncryptionKey
      : env.paymentWebhookSecret.length > 0
        ? env.paymentWebhookSecret
        : EPHEMERAL_DEV_ENCRYPTION_KEY;
  return crypto
    .createHash('sha256')
    .update(`m2-validation-hmac-v1:${seed}`)
    .digest();
}

export function normalizeAccountNumberInput(raw: string): string {
  return raw.trim();
}

export function maskAccountNumber(accountNumber: string): string {
  const trimmed = accountNumber.trim();
  if (!trimmed) {
    return '—';
  }
  if (trimmed.length <= 4) {
    return '*'.repeat(trimmed.length);
  }
  const visible = trimmed.slice(-4);
  return `${'*'.repeat(Math.max(4, trimmed.length - 4))}${visible}`;
}

export function hashAccountNumber(accountNumber: string): string {
  const normalized = normalizeAccountNumberInput(accountNumber);
  return crypto
    .createHmac('sha256', getDerivedHmacKey())
    .update(normalized)
    .digest('hex');
}

export function encryptAccountNumber(accountNumber: string): string {
  const normalized = normalizeAccountNumberInput(accountNumber);
  if (!normalized) {
    return '';
  }
  const key = getDerivedAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(normalized, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptAccountNumber(payload: string): string {
  if (!payload || !payload.startsWith('v1:')) {
    return '';
  }
  const parts = payload.split(':');
  if (parts.length !== 4) {
    return '';
  }
  const [, ivHex, tagHex, cipherHex] = parts;
  const key = getDerivedAesKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function resolveBankSelection(
  bankName: string,
  bankCode?: string | null,
): {
  resolvedBank: BankDirectoryEntry | null;
  normalizedCode: string | null;
  normalizedName: string;
} {
  const cleanCode = (bankCode ?? '').trim();
  const cleanName = bankName.trim();
  const lowerName = cleanName.toLowerCase();

  if (cleanCode) {
    const byCode = BANK_DIRECTORY.find(
      (b) => b.code.toLowerCase() === cleanCode.toLowerCase(),
    );
    if (byCode) {
      return {
        resolvedBank: byCode,
        normalizedCode: byCode.code,
        normalizedName: cleanName || byCode.name,
      };
    }
  }

  if (lowerName) {
    const byName = BANK_DIRECTORY.find(
      (b) =>
        b.name.toLowerCase() === lowerName ||
        b.aliases.some((alias) => lowerName === alias || lowerName.includes(alias)),
    );
    if (byName) {
      return {
        resolvedBank: byName,
        normalizedCode: byName.code,
        normalizedName: cleanName,
      };
    }
  }

  return {
    resolvedBank: null,
    normalizedCode: cleanCode || null,
    normalizedName: cleanName,
  };
}

export interface FormatValidationOutcome {
  readonly formatStatus: ValidationFormatStatus;
  readonly cleanAccountNumber: string;
  readonly resolvedBank: BankDirectoryEntry | null;
  readonly resolvedBankCode: string | null;
  readonly failureCode: string | null;
  readonly failureReason: string | null;
}

export function validateRecordFormat(input: {
  accountNumber: string;
  accountName: string;
  bankName: string;
  bankCode?: string | null;
}): FormatValidationOutcome {
  const cleanNumber = normalizeAccountNumberInput(input.accountNumber);
  const cleanName = input.accountName.trim();
  const cleanBankName = input.bankName.trim();
  const bankInfo = resolveBankSelection(cleanBankName, input.bankCode);

  if (!cleanNumber) {
    return {
      formatStatus: 'FORMAT_INVALID',
      cleanAccountNumber: '',
      resolvedBank: bankInfo.resolvedBank,
      resolvedBankCode: bankInfo.normalizedCode,
      failureCode: 'MISSING_ACCOUNT_NUMBER',
      failureReason: 'Account number is required.',
    };
  }

  if (!/^\d+$/.test(cleanNumber)) {
    return {
      formatStatus: 'FORMAT_INVALID',
      cleanAccountNumber: cleanNumber,
      resolvedBank: bankInfo.resolvedBank,
      resolvedBankCode: bankInfo.normalizedCode,
      failureCode: 'INVALID_ACCOUNT_CHARACTERS',
      failureReason: 'Account number must contain digits only.',
    };
  }

  const expectedLength = bankInfo.resolvedBank?.accountNumberLength ?? 10;
  if (cleanNumber.length !== expectedLength) {
    return {
      formatStatus: 'FORMAT_INVALID',
      cleanAccountNumber: cleanNumber,
      resolvedBank: bankInfo.resolvedBank,
      resolvedBankCode: bankInfo.normalizedCode,
      failureCode: 'INVALID_ACCOUNT_LENGTH',
      failureReason: `Account number must be exactly ${expectedLength} digits (received ${cleanNumber.length}).`,
    };
  }

  if (!cleanName || cleanName.length < 2) {
    return {
      formatStatus: 'FORMAT_INVALID',
      cleanAccountNumber: cleanNumber,
      resolvedBank: bankInfo.resolvedBank,
      resolvedBankCode: bankInfo.normalizedCode,
      failureCode: 'MISSING_ACCOUNT_NAME',
      failureReason: 'Account holder name is required.',
    };
  }

  if (!cleanBankName && !bankInfo.normalizedCode) {
    return {
      formatStatus: 'FORMAT_INVALID',
      cleanAccountNumber: cleanNumber,
      resolvedBank: null,
      resolvedBankCode: null,
      failureCode: 'MISSING_BANK',
      failureReason: 'Bank name or bank code is required.',
    };
  }

  if (!bankInfo.resolvedBank) {
    return {
      formatStatus: 'FORMAT_INVALID',
      cleanAccountNumber: cleanNumber,
      resolvedBank: null,
      resolvedBankCode: bankInfo.normalizedCode,
      failureCode: 'UNRECOGNIZED_BANK',
      failureReason: `Bank "${cleanBankName || bankInfo.normalizedCode}" is not recognized in the configured bank directory.`,
    };
  }

  return {
    formatStatus: 'FORMAT_VALID',
    cleanAccountNumber: cleanNumber,
    resolvedBank: bankInfo.resolvedBank,
    resolvedBankCode: bankInfo.normalizedCode,
    failureCode: null,
    failureReason: null,
  };
}

function normalizeNameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) {
    dp[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export function compareAccountNames(
  suppliedName: string,
  verifiedName: string,
  config: NameMatchConfig = { mode: 'normalized', minSimilarity: 0.85 },
): {
  readonly matched: boolean;
  readonly score: number;
  readonly reason: string | null;
} {
  const cleanSupplied = suppliedName.trim();
  const cleanVerified = verifiedName.trim();

  if (!cleanSupplied || !cleanVerified) {
    return {
      matched: false,
      score: 0,
      reason: 'Supplied or verified account name is empty.',
    };
  }

  if (config.mode === 'exact') {
    const isExact =
      cleanSupplied.toLowerCase() === cleanVerified.toLowerCase();
    return {
      matched: isExact,
      score: isExact ? 100 : 0,
      reason: isExact
        ? null
        : 'Account holder name does not match verified bank record (exact match required).',
    };
  }

  const suppliedTokens = normalizeNameTokens(cleanSupplied);
  const verifiedTokens = normalizeNameTokens(cleanVerified);

  const normalizedSupplied = [...suppliedTokens].sort().join(' ');
  const normalizedVerified = [...verifiedTokens].sort().join(' ');

  if (normalizedSupplied === normalizedVerified) {
    return {
      matched: true,
      score: 100,
      reason: null,
    };
  }

  if (config.mode === 'normalized') {
    // Allow subset if all supplied tokens are present and cover at least 2 tokens
    const verifiedSet = new Set(verifiedTokens);
    const matchingCount = suppliedTokens.filter((t) =>
      verifiedSet.has(t),
    ).length;
    const unionCount = new Set([...suppliedTokens, ...verifiedTokens]).size;
    const jaccard = unionCount > 0 ? matchingCount / unionCount : 0;
    const score = Math.round(jaccard * 100);
    const threshold = Math.round((config.minSimilarity || 0.85) * 100);
    const matched = score >= threshold;
    return {
      matched,
      score,
      reason: matched
        ? null
        : `Account name similarity (${score}%) is below normalized match threshold (${threshold}%).`,
    };
  }

  // Fuzzy mode: blend token Jaccard & sorted Levenshtein ratio
  const maxLen = Math.max(
    normalizedSupplied.length,
    normalizedVerified.length,
    1,
  );
  const editSim =
    1 - levenshteinDistance(normalizedSupplied, normalizedVerified) / maxLen;
  const verifiedSet = new Set(verifiedTokens);
  const matchingCount = suppliedTokens.filter((t) =>
    verifiedSet.has(t),
  ).length;
  const unionCount = new Set([...suppliedTokens, ...verifiedTokens]).size;
  const tokenSim = unionCount > 0 ? matchingCount / unionCount : 0;
  const score = Math.round(Math.max(editSim, tokenSim) * 100);
  const threshold = Math.round((config.minSimilarity || 0.8) * 100);
  const matched = score >= threshold;

  return {
    matched,
    score,
    reason: matched
      ? null
      : `Account holder name mismatch (similarity ${score}%, required ${threshold}%).`,
  };
}

export function autoDetectColumnMapping(
  headers: readonly string[],
): Partial<ValidationColumnMappingConfig> {
  const findHeader = (patterns: RegExp[]): string | undefined => {
    for (const pattern of patterns) {
      const match = headers.find((h) => pattern.test(h.trim().toLowerCase()));
      if (match) {
        return match;
      }
    }
    return undefined;
  };

  return {
    accountNumberColumn: findHeader([
      /^account[_\s-]*number$/,
      /^acct[_\s-]*(no|num|number)$/,
      /account.*(num|no)/,
      /^nuban$/,
    ]),
    accountNameColumn: findHeader([
      /^account[_\s-]*name$/,
      /^(beneficiary|holder|customer)[_\s-]*name$/,
      /account.*name/,
      /^name$/,
    ]),
    bankNameColumn: findHeader([
      /^bank[_\s-]*name$/,
      /^(bank|institution|financial[_\s-]*institution)$/,
      /bank.*name/,
    ]),
    bankCodeColumn:
      findHeader([
        /^bank[_\s-]*code$/,
        /^(routing|sort|cbn)[_\s-]*code$/,
        /bank.*code/,
      ]) ?? null,
  };
}

export function maskSensitivePreviewCell(value: string): string {
  const trimmed = value.trim();
  if (/^\d{8,18}$/.test(trimmed)) {
    return maskAccountNumber(trimmed);
  }
  return value;
}
