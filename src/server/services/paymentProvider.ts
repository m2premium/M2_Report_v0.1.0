import crypto from 'node:crypto';
import type {
  PaymentTransactionStatus,
  PaymentVerificationState,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import { NotImplementedIntegrationError } from '../errors/AppError.ts';

export interface InitiateProviderPaymentInput {
  paymentReference: string;
  amountCents: number;
  currency: string;
  organizationId: string;
  organizationName: string;
  planCode: string;
}

export interface InitiateProviderPaymentResult {
  providerCode: string;
  providerMode: 'sandbox_development' | 'live';
  providerTransactionId: string;
  status: 'PENDING';
  checkoutNotice: string;
}

export interface VerifyProviderPaymentInput {
  paymentReference: string;
  providerTransactionId: string | null;
  amountCents: number;
  currency: string;
  simulateOutcome?: 'succeeded' | 'failed' | 'unverified';
}

export interface VerifyProviderPaymentResult {
  providerCode: string;
  providerMode: 'sandbox_development' | 'live';
  verified: boolean;
  outcome: PaymentVerificationState;
  transactionStatus: PaymentTransactionStatus;
  providerTransactionId: string;
  providerEventId: string;
  notes: string;
  rawSummary: Record<string, unknown>;
}

export interface WebhookSignatureCheckInput {
  rawBody: string | Buffer;
  signatureHeader: string | undefined;
  timestampHeader?: string | undefined;
  secretOverride?: string;
  nowMs?: number;
}

export interface WebhookSignatureCheckResult {
  valid: boolean;
  reason?: string;
}

export interface PaymentProviderAdapter {
  readonly providerCode: string;
  readonly mode: 'sandbox_development' | 'live';
  initiatePayment(
    input: InitiateProviderPaymentInput,
  ): Promise<InitiateProviderPaymentResult>;
  verifyPaymentWithProvider(
    input: VerifyProviderPaymentInput,
  ): Promise<VerifyProviderPaymentResult>;
  verifyWebhookSignature(
    input: WebhookSignatureCheckInput,
  ): WebhookSignatureCheckResult;
  signWebhookPayload(
    payload: string | Buffer,
    timestampSec?: number,
    secretOverride?: string,
  ): { header: string; timestamp: string };
}

// Ephemeral process-scoped fallback used only in sandbox/dev when PAYMENT_WEBHOOK_SECRET is unset.
const EPHEMERAL_DEV_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');

export function resolveWebhookSecret(secretOverride?: string): string {
  if (secretOverride && secretOverride.trim().length > 0) {
    return secretOverride.trim();
  }
  const env = getServerEnv();
  if (env.paymentWebhookSecret && env.paymentWebhookSecret.trim().length > 0) {
    return env.paymentWebhookSecret.trim();
  }
  return EPHEMERAL_DEV_WEBHOOK_SECRET;
}

function computeHmacSignature(
  secret: string,
  timestamp: string,
  rawBody: string | Buffer,
): string {
  const payload = Buffer.isBuffer(rawBody)
    ? Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody])
    : Buffer.from(`${timestamp}.${rawBody}`, 'utf8');
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b) || a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

class SandboxPaymentProvider implements PaymentProviderAdapter {
  public readonly providerCode = 'sandbox';
  public readonly mode = 'sandbox_development' as const;

  public async initiatePayment(
    input: InitiateProviderPaymentInput,
  ): Promise<InitiateProviderPaymentResult> {
    if (input.amountCents <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }
    const providerTransactionId = `sbx_tx_${crypto.randomBytes(10).toString('hex')}`;
    return {
      providerCode: this.providerCode,
      providerMode: this.mode,
      providerTransactionId,
      status: 'PENDING',
      checkoutNotice:
        'Development sandbox mode active. Payment requires server-side verification before entering Super Admin approval.',
    };
  }

  public async verifyPaymentWithProvider(
    input: VerifyProviderPaymentInput,
  ): Promise<VerifyProviderPaymentResult> {
    const txId =
      input.providerTransactionId ??
      `sbx_tx_${crypto.randomBytes(10).toString('hex')}`;
    const eventId = `sbx_evt_${crypto.randomBytes(10).toString('hex')}`;
    const outcomeMode = input.simulateOutcome ?? 'succeeded';

    if (input.amountCents <= 0) {
      return {
        providerCode: this.providerCode,
        providerMode: this.mode,
        verified: false,
        outcome: 'FAILED',
        transactionStatus: 'FAILED',
        providerTransactionId: txId,
        providerEventId: eventId,
        notes: 'Invalid payment amount during provider verification.',
        rawSummary: {
          mode: this.mode,
          paymentReference: input.paymentReference,
          reason: 'invalid_amount',
        },
      };
    }

    if (outcomeMode === 'failed') {
      return {
        providerCode: this.providerCode,
        providerMode: this.mode,
        verified: false,
        outcome: 'FAILED',
        transactionStatus: 'FAILED',
        providerTransactionId: txId,
        providerEventId: eventId,
        notes: 'Sandbox provider reported payment failure.',
        rawSummary: {
          mode: this.mode,
          paymentReference: input.paymentReference,
          simulatedOutcome: 'failed',
        },
      };
    }

    if (outcomeMode === 'unverified') {
      return {
        providerCode: this.providerCode,
        providerMode: this.mode,
        verified: false,
        outcome: 'UNVERIFIED',
        transactionStatus: 'PENDING',
        providerTransactionId: txId,
        providerEventId: eventId,
        notes: 'Sandbox provider reported payment still pending settlement.',
        rawSummary: {
          mode: this.mode,
          paymentReference: input.paymentReference,
          simulatedOutcome: 'unverified',
        },
      };
    }

    return {
      providerCode: this.providerCode,
      providerMode: this.mode,
      verified: true,
      outcome: 'VERIFIED',
      transactionStatus: 'SUCCEEDED',
      providerTransactionId: txId,
      providerEventId: eventId,
      notes: 'Sandbox development provider confirmed payment settlement.',
      rawSummary: {
        mode: this.mode,
        paymentReference: input.paymentReference,
        amountCents: input.amountCents,
        currency: input.currency,
        simulatedOutcome: 'succeeded',
      },
    };
  }

  public verifyWebhookSignature(
    input: WebhookSignatureCheckInput,
  ): WebhookSignatureCheckResult {
    const header = input.signatureHeader?.trim();
    if (!header) {
      return { valid: false, reason: 'Missing webhook signature header.' };
    }

    const parts = Object.fromEntries(
      header
        .split(',')
        .map((seg) => seg.trim().split('='))
        .filter((pair): pair is [string, string] => pair.length === 2),
    );

    const timestamp = parts.t ?? input.timestampHeader?.trim();
    const sigHex = parts.v1 ?? (header.startsWith('v1=') ? header.slice(3) : undefined);

    if (!timestamp || !sigHex) {
      return {
        valid: false,
        reason: 'Malformed webhook signature header; expected t=<unix>,v1=<hmac>.',
      };
    }

    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum)) {
      return { valid: false, reason: 'Invalid webhook timestamp.' };
    }

    const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
    if (Math.abs(nowSec - tsNum) > 300) {
      return { valid: false, reason: 'Webhook timestamp outside 5-minute tolerance.' };
    }

    const secret = resolveWebhookSecret(input.secretOverride);
    const expected = computeHmacSignature(secret, timestamp, input.rawBody);

    if (!timingSafeEqualHex(expected, sigHex)) {
      return { valid: false, reason: 'Webhook HMAC signature mismatch.' };
    }

    return { valid: true };
  }

  public signWebhookPayload(
    payload: string | Buffer,
    timestampSec = Math.floor(Date.now() / 1000),
    secretOverride?: string,
  ): { header: string; timestamp: string } {
    const ts = String(timestampSec);
    const secret = resolveWebhookSecret(secretOverride);
    const sig = computeHmacSignature(secret, ts, payload);
    return {
      timestamp: ts,
      header: `t=${ts},v1=${sig}`,
    };
  }
}

class ConfiguredLivePaymentProvider implements PaymentProviderAdapter {
  public readonly providerCode = 'live_gateway';
  public readonly mode = 'live' as const;

  private assertConfigured(): { webhookSecret: string } {
    const env = getServerEnv();
    if (!env.isLivePaymentProviderConfigured || !env.paymentWebhookSecret) {
      throw new NotImplementedIntegrationError(
        'Live payment gateway mode is selected, but PAYMENT_PROVIDER_API_KEY and PAYMENT_WEBHOOK_SECRET are not configured.',
      );
    }
    return {
      webhookSecret: env.paymentWebhookSecret,
    };
  }

  public async initiatePayment(): Promise<InitiateProviderPaymentResult> {
    this.assertConfigured();
    throw new NotImplementedIntegrationError(
      'External live payment gateway HTTP adapter requires provider-specific SDK endpoints before live checkout can run.',
    );
  }

  public async verifyPaymentWithProvider(): Promise<VerifyProviderPaymentResult> {
    this.assertConfigured();
    throw new NotImplementedIntegrationError(
      'External live payment gateway verification endpoint is not bound to a live merchant account.',
    );
  }

  public verifyWebhookSignature(
    input: WebhookSignatureCheckInput,
  ): WebhookSignatureCheckResult {
    const cfg = this.assertConfigured();
    return sandboxProvider.verifyWebhookSignature({
      ...input,
      secretOverride: input.secretOverride ?? cfg.webhookSecret,
    });
  }

  public signWebhookPayload(
    payload: string | Buffer,
    timestampSec = Math.floor(Date.now() / 1000),
    secretOverride?: string,
  ): { header: string; timestamp: string } {
    const cfg = this.assertConfigured();
    return sandboxProvider.signWebhookPayload(
      payload,
      timestampSec,
      secretOverride ?? cfg.webhookSecret,
    );
  }
}

const sandboxProvider = new SandboxPaymentProvider();
const liveProvider = new ConfiguredLivePaymentProvider();

export function getActivePaymentProvider(): PaymentProviderAdapter {
  const env = getServerEnv();
  if (env.paymentProviderMode === 'live') {
    return liveProvider;
  }
  return sandboxProvider;
}

export function getSandboxProviderForTesting(): PaymentProviderAdapter {
  return sandboxProvider;
}
