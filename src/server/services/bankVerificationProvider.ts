import crypto from 'node:crypto';
import type { BankVerificationProviderMode } from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import { BANK_DIRECTORY } from './validationSecurity.ts';

export type BankProviderOutcome =
  | 'BANK_VERIFIED'
  | 'NOT_FOUND'
  | 'VERIFICATION_UNAVAILABLE';

export interface BankVerificationRequest {
  readonly accountNumber: string;
  readonly bankCode: string;
  readonly bankName: string;
  readonly suppliedAccountName: string;
}

export interface BankVerificationResponse {
  readonly mode: BankVerificationProviderMode;
  readonly providerName: string;
  readonly outcome: BankProviderOutcome;
  readonly verifiedAccountName: string | null;
  readonly providerReference: string | null;
  readonly reason: string | null;
  readonly rawSummary: Record<string, unknown>;
}

export interface BankVerificationProvider {
  readonly mode: BankVerificationProviderMode;
  readonly providerName: string;
  verifyAccount(
    request: BankVerificationRequest,
  ): Promise<BankVerificationResponse>;
}

// Deterministic synthetic fixtures for sandbox verification & automated testing
const SANDBOX_TEST_ACCOUNT_FIXTURES: Record<
  string,
  { bankCode: string; accountName: string }
> = {
  '0112345678': { bankCode: '011', accountName: 'ACME LOGISTICS LTD' },
  '0339876543': { bankCode: '033', accountName: 'JOHNSON AND SONS TRADING' },
  '0441122334': { bankCode: '044', accountName: 'GRACE OKONKWO' },
  '0574455667': { bankCode: '057', accountName: 'NORTHGATE SUPPLIES CO' },
  '0587766554': { bankCode: '058', accountName: 'BLUEWATER ENTERPRISES' },
};

export class SandboxBankVerificationProvider
  implements BankVerificationProvider
{
  readonly mode: BankVerificationProviderMode = 'sandbox_development';
  readonly providerName = 'm2_sandbox_directory';

  async verifyAccount(
    request: BankVerificationRequest,
  ): Promise<BankVerificationResponse> {
    const bank = BANK_DIRECTORY.find((b) => b.code === request.bankCode);
    if (!bank) {
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'NOT_FOUND',
        verifiedAccountName: null,
        providerReference: null,
        reason: `Bank code "${request.bankCode}" is not registered in the sandbox bank directory.`,
        rawSummary: {
          sandbox: true,
          bankCode: request.bankCode,
        },
      };
    }

    const acct = request.accountNumber.trim();
    const ref = `SBX-${request.bankCode}-${crypto
      .createHash('sha256')
      .update(`${request.bankCode}:${acct}`)
      .digest('hex')
      .slice(0, 10)
      .toUpperCase()}`;

    // Synthetic account numbers starting with 999 simulate non-existent accounts
    if (acct.startsWith('999')) {
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'NOT_FOUND',
        verifiedAccountName: null,
        providerReference: ref,
        reason: 'Account number could not be located at the sandbox bank.',
        rawSummary: { sandbox: true, matchedFixture: 'non_existent_prefix' },
      };
    }

    // Synthetic account numbers ending in 9999 simulate temporary provider outage
    if (acct.endsWith('9999')) {
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'VERIFICATION_UNAVAILABLE',
        verifiedAccountName: null,
        providerReference: null,
        reason:
          'Sandbox bank verification provider simulated a temporary upstream outage.',
        rawSummary: { sandbox: true, matchedFixture: 'simulated_outage' },
      };
    }

    // Synthetic account numbers ending in 8888 return a distinct holder to exercise NAME_MISMATCH
    if (acct.endsWith('8888')) {
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'BANK_VERIFIED',
        verifiedAccountName: 'SANDRA MISMATCH HOLDER',
        providerReference: ref,
        reason: null,
        rawSummary: { sandbox: true, matchedFixture: 'name_mismatch_fixture' },
      };
    }

    const fixture = SANDBOX_TEST_ACCOUNT_FIXTURES[acct];
    if (fixture) {
      if (fixture.bankCode !== request.bankCode) {
        return {
          mode: this.mode,
          providerName: this.providerName,
          outcome: 'NOT_FOUND',
          verifiedAccountName: null,
          providerReference: ref,
          reason: `Account number does not belong to ${bank.name} (${request.bankCode}).`,
          rawSummary: { sandbox: true, matchedFixture: 'wrong_bank_code' },
        };
      }
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'BANK_VERIFIED',
        verifiedAccountName: fixture.accountName,
        providerReference: ref,
        reason: null,
        rawSummary: { sandbox: true, matchedFixture: 'known_directory_record' },
      };
    }

    // For general synthetic batch rows in sandbox mode, echo canonical uppercase holder unless marked mismatch
    const upperSupplied = request.suppliedAccountName.trim().toUpperCase();
    const verifiedName = upperSupplied.includes('MISMATCH')
      ? 'REGISTERED SANDBOX HOLDER'
      : upperSupplied;

    return {
      mode: this.mode,
      providerName: this.providerName,
      outcome: 'BANK_VERIFIED',
      verifiedAccountName: verifiedName,
      providerReference: ref,
      reason: null,
      rawSummary: {
        sandbox: true,
        note: 'Synthetic sandbox verification - not a live bank API call',
      },
    };
  }
}

export class HttpBankVerificationProvider implements BankVerificationProvider {
  readonly mode: BankVerificationProviderMode = 'live';
  readonly providerName = 'configured_https_bank_provider';

  async verifyAccount(
    request: BankVerificationRequest,
  ): Promise<BankVerificationResponse> {
    const env = getServerEnv();
    if (!env.isLiveBankVerificationConfigured) {
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'VERIFICATION_UNAVAILABLE',
        verifiedAccountName: null,
        providerReference: null,
        reason:
          'Live bank verification is not configured (HTTPS provider URL and API key are required).',
        rawSummary: { configured: false },
      };
    }

    try {
      const response = await fetch(env.bankVerificationProviderUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.bankVerificationApiKey}`,
        },
        body: JSON.stringify({
          accountNumber: request.accountNumber,
          bankCode: request.bankCode,
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (response.status === 404) {
        return {
          mode: this.mode,
          providerName: this.providerName,
          outcome: 'NOT_FOUND',
          verifiedAccountName: null,
          providerReference: null,
          reason: 'Account number was not found by the live banking provider.',
          rawSummary: { httpStatus: 404 },
        };
      }

      if (!response.ok) {
        return {
          mode: this.mode,
          providerName: this.providerName,
          outcome: 'VERIFICATION_UNAVAILABLE',
          verifiedAccountName: null,
          providerReference: null,
          reason: `Live banking provider returned HTTP ${response.status}.`,
          rawSummary: { httpStatus: response.status },
        };
      }

      const body = (await response.json()) as {
        verified?: boolean;
        accountName?: string;
        reference?: string;
      };

      if (!body.verified || !body.accountName) {
        return {
          mode: this.mode,
          providerName: this.providerName,
          outcome: 'NOT_FOUND',
          verifiedAccountName: null,
          providerReference: body.reference ?? null,
          reason: 'Live banking provider could not verify this account.',
          rawSummary: { httpStatus: response.status, verified: false },
        };
      }

      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'BANK_VERIFIED',
        verifiedAccountName: String(body.accountName).trim(),
        providerReference: body.reference ? String(body.reference) : null,
        reason: null,
        rawSummary: { httpStatus: response.status, verified: true },
      };
    } catch {
      return {
        mode: this.mode,
        providerName: this.providerName,
        outcome: 'VERIFICATION_UNAVAILABLE',
        verifiedAccountName: null,
        providerReference: null,
        reason:
          'Unable to reach live banking provider within timeout or network error.',
        rawSummary: { networkError: true },
      };
    }
  }
}

export class ProviderRateLimiter {
  private readonly minIntervalMs: number;
  private nextAvailableAt = 0;

  constructor(maxRequestsPerSecond: number) {
    const safeRate = Math.max(1, maxRequestsPerSecond);
    this.minIntervalMs = Math.floor(1000 / safeRate);
  }

  async waitTurn(): Promise<void> {
    if (this.minIntervalMs <= 0) {
      return;
    }
    const now = Date.now();
    const waitMs = Math.max(0, this.nextAvailableAt - now);
    this.nextAvailableAt = Math.max(now, this.nextAvailableAt) + this.minIntervalMs;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

export function resolveActiveBankVerificationProvider(
  overrideMode?: BankVerificationProviderMode,
): BankVerificationProvider {
  const env = getServerEnv();
  const mode =
    overrideMode ??
    (env.bankVerificationMode === 'live' ? 'live' : 'sandbox_development');
  if (mode === 'live') {
    return new HttpBankVerificationProvider();
  }
  return new SandboxBankVerificationProvider();
}
