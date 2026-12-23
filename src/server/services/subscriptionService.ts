import {
  expireDueSubscriptions,
  getActiveSubscriptionForEnforcement,
  getPaymentTransactionById,
  initiateSubscriptionAndPayment,
  recordPaymentVerificationOutcome,
  SubscriptionDomainError,
} from '../../db/subscriptionRepository.ts';
import { getOrganizationByIdForUser } from '../../db/repositories.ts';
import { expireDueInvitations } from '../../db/userManagementRepository.ts';
import {
  formatBillingMoney,
  type BillingCurrency,
} from '../../shared/config/currency.ts';
import type {
  OrganizationSubscriptionRecord,
  PaymentReceipt,
  PaymentTransactionRecord,
  PaymentTransactionStatus,
  PaymentVerificationState,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  PaymentVerificationError,
  SubscriptionRequiredError,
  ValidationError,
} from '../errors/AppError.ts';
import { createLogger } from '../logging/logger.ts';
import {
  evaluateOrganizationOnboardingState,
  runOnboardingDeadlineSweep,
} from './onboardingSubscriptionService.ts';
import { getActivePaymentProvider } from './paymentProvider.ts';

const logger = createLogger('subscription-service');

export function mapSubscriptionDomainError(err: unknown): never {
  if (err instanceof SubscriptionDomainError) {
    if (
      err.reason === 'DUPLICATE_PLAN_CODE' ||
      err.reason === 'INVALID_SUBSCRIPTION_STATE' ||
      err.reason === 'SUBSCRIPTION_EXPIRED'
    ) {
      throw new ConflictError(err.message);
    }
    if (
      err.reason === 'PLAN_NOT_FOUND' ||
      err.reason === 'ORG_NOT_FOUND' ||
      err.reason === 'SUBSCRIPTION_NOT_FOUND' ||
      err.reason === 'PAYMENT_NOT_FOUND'
    ) {
      throw new NotFoundError(err.message);
    }
    if (
      err.reason === 'PAYMENT_NOT_VERIFIED' ||
      err.reason === 'AMOUNT_MISMATCH'
    ) {
      throw new PaymentVerificationError(err.message);
    }
    throw new ValidationError(err.message);
  }
  throw err;
}

export async function initiateOrganizationSubscriptionPayment(input: {
  organizationId: number;
  planId: number;
  initiatedByUserId: number;
  actorRole: string;
  currency?: BillingCurrency;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<{
  subscription: OrganizationSubscriptionRecord;
  payment: PaymentTransactionRecord;
  deduplicated: boolean;
  checkoutNotice: string;
}> {
  const provider = getActivePaymentProvider();
  const orgAccess = await getOrganizationByIdForUser({
    organizationId: input.organizationId,
    userId: input.initiatedByUserId,
    platformRole: 'super_admin',
  });

  if (!orgAccess) {
    throw new NotFoundError('Organization workspace was not found.');
  }

  // Initiate provider session first; if DB already has idempotencyKey we safely reuse
  const initiated = await initiateSubscriptionAndPayment({
    organizationId: input.organizationId,
    planId: input.planId,
    initiatedByUserId: input.initiatedByUserId,
    actorRole: input.actorRole,
    providerCode: provider.providerCode,
    providerMode: provider.mode,
    providerTransactionId: `pending_${Date.now()}`,
    preferredCurrency: input.currency,
    idempotencyKey: input.idempotencyKey,
    requestId: input.requestId,
  });

  if (initiated.deduplicated) {
    return {
      ...initiated,
      checkoutNotice:
        provider.mode === 'sandbox_development'
          ? 'Development sandbox mode active. Existing pending payment reused.'
          : 'Existing payment session reused.',
    };
  }

  const providerInit = await provider.initiatePayment({
    paymentReference: initiated.payment.paymentReference,
    amountCents: initiated.payment.amountCents,
    currency: initiated.payment.currency,
    organizationId: initiated.subscription.organizationId,
    organizationName: orgAccess.organization.name,
    planCode: initiated.subscription.planCode,
  });

  return {
    subscription: initiated.subscription,
    payment: {
      ...initiated.payment,
      providerTransactionId: providerInit.providerTransactionId,
    },
    deduplicated: false,
    checkoutNotice: providerInit.checkoutNotice,
  };
}

export async function verifyOrganizationPaymentFromProvider(input: {
  paymentId: number;
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  simulateOutcome?: 'succeeded' | 'failed' | 'unverified';
  now?: Date;
  requestId?: string;
}) {
  const env = getServerEnv();
  const existing = await getPaymentTransactionById(input.paymentId);
  if (!existing || Number(existing.organizationId) !== input.organizationId) {
    throw new NotFoundError('Payment transaction was not found for this organization.');
  }

  if (
    input.simulateOutcome &&
    env.paymentProviderMode === 'live'
  ) {
    throw new AuthorizationError(
      'Simulated outcomes are disabled in live payment mode.',
    );
  }

  const provider = getActivePaymentProvider();
  const providerResult = await provider.verifyPaymentWithProvider({
    paymentReference: existing.paymentReference,
    providerTransactionId: existing.providerTransactionId,
    amountCents: existing.amountCents,
    currency: existing.currency,
    simulateOutcome: input.simulateOutcome,
  });

  return recordPaymentVerificationOutcome({
    paymentId: Number(existing.id),
    expectedOrganizationId: input.organizationId,
    providerCode: providerResult.providerCode,
    providerEventId: providerResult.providerEventId,
    providerTransactionId: providerResult.providerTransactionId,
    verificationMethod: 'api',
    signatureValid: true,
    verified: providerResult.verified,
    outcome: providerResult.outcome,
    transactionStatus: providerResult.transactionStatus,
    amountCents: existing.amountCents,
    currency: existing.currency,
    notes: providerResult.notes,
    rawSummary: providerResult.rawSummary,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    autoApproveHours: env.subscriptionAutoApproveHours,
    now: input.now,
    requestId: input.requestId,
  });
}

export async function processVerifiedPaymentWebhook(input: {
  rawBody: string | Buffer;
  signatureHeader: string | undefined;
  timestampHeader?: string | undefined;
  secretOverride?: string;
  payload: {
    eventId: string;
    paymentReference: string;
    providerTransactionId?: string;
    status: 'succeeded' | 'failed' | 'disputed' | 'pending';
    amountCents?: number;
    currency?: string;
    notes?: string;
  };
  now?: Date;
  requestId?: string;
}) {
  const env = getServerEnv();
  const provider = getActivePaymentProvider();
  const sigCheck = provider.verifyWebhookSignature({
    rawBody: input.rawBody,
    signatureHeader: input.signatureHeader,
    timestampHeader: input.timestampHeader,
    secretOverride: input.secretOverride,
    nowMs: input.now?.getTime(),
  });

  if (!sigCheck.valid) {
    throw new AuthorizationError(
      sigCheck.reason ?? 'Invalid payment webhook signature.',
    );
  }

  let verified = false;
  let outcome: PaymentVerificationState = 'UNVERIFIED';
  let transactionStatus: PaymentTransactionStatus = 'PENDING';

  if (input.payload.status === 'succeeded') {
    verified = true;
    outcome = 'VERIFIED';
    transactionStatus = 'SUCCEEDED';
  } else if (input.payload.status === 'failed') {
    verified = false;
    outcome = 'FAILED';
    transactionStatus = 'FAILED';
  } else if (input.payload.status === 'disputed') {
    verified = false;
    outcome = 'DISPUTED';
    transactionStatus = 'FAILED';
  }

  return recordPaymentVerificationOutcome({
    paymentReference: input.payload.paymentReference,
    providerCode: provider.providerCode,
    providerEventId: input.payload.eventId,
    providerTransactionId: input.payload.providerTransactionId ?? null,
    verificationMethod:
      provider.mode === 'sandbox_development' ? 'sandbox_webhook' : 'webhook',
    signatureValid: true,
    verified,
    outcome,
    transactionStatus,
    amountCents: input.payload.amountCents,
    currency: input.payload.currency,
    notes: input.payload.notes ?? `Webhook event ${input.payload.status}`,
    rawSummary: {
      eventId: input.payload.eventId,
      paymentReference: input.payload.paymentReference,
      status: input.payload.status,
      providerMode: provider.mode,
    },
    actorUserId: null,
    actorRole: 'webhook',
    autoApproveHours: env.subscriptionAutoApproveHours,
    now: input.now,
    requestId: input.requestId,
  });
}

export async function runSubscriptionLifecycleSweep(
  now: Date = new Date(),
  requestId?: string,
): Promise<{
  autoApprovedCount: number;
  expiredCount: number;
  expiredInvitesCount: number;
  evaluatedAt: string;
}> {
  // M2R-MANUAL-SUBSCRIPTION-019: Automatic subscription renewal and auto-approval
  // are disabled. Only expiry monitoring and invitation expiration run automatically.
  const autoApprovedCount = 0;
  const expiredCount = await expireDueSubscriptions(now, requestId);
  const expiredInvitesCount = await expireDueInvitations(now, requestId);
  const onboardingSweep = await runOnboardingDeadlineSweep(now, requestId).catch(
    () => ({ transitionedCount: 0 }),
  );

  if (
    expiredCount > 0 ||
    expiredInvitesCount > 0 ||
    onboardingSweep.transitionedCount > 0
  ) {
    logger.info('Subscription expiry sweep processed updates (manual renewal only)', {
      expiredCount,
      expiredInvitesCount,
      onboardingTransitions: onboardingSweep.transitionedCount,
      evaluatedAt: now.toISOString(),
      requestId: requestId ?? null,
    });
  }

  return {
    autoApprovedCount,
    expiredCount,
    expiredInvitesCount,
    evaluatedAt: now.toISOString(),
  };
}

let lifecycleTimer: NodeJS.Timeout | null = null;

export function startSubscriptionLifecycleScheduler(
  intervalMs = 60_000,
): () => void {
  if (lifecycleTimer) {
    return () => {
      if (lifecycleTimer) {
        clearInterval(lifecycleTimer);
        lifecycleTimer = null;
      }
    };
  }

  lifecycleTimer = setInterval(() => {
    void runSubscriptionLifecycleSweep().catch((err) => {
      logger.warn('Scheduled subscription lifecycle sweep failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, intervalMs);

  lifecycleTimer.unref();

  return () => {
    if (lifecycleTimer) {
      clearInterval(lifecycleTimer);
      lifecycleTimer = null;
    }
  };
}

export async function assertActiveSubscriptionForOrganization(
  organizationId: number,
  requiredFeature?: 'validation' | 'collect' | 'analysis',
  now: Date = new Date(),
): Promise<OrganizationSubscriptionRecord> {
  const check = await getActiveSubscriptionForEnforcement(organizationId, now);
  if (!check.active || !check.subscription) {
    const onboarding = await evaluateOrganizationOnboardingState(
      organizationId,
      now,
    ).catch(() => null);
    if (onboarding?.isDashboardBlocked) {
      throw new SubscriptionRequiredError(
        'Your 15-day new-organization subscription completion period has ended. Submit payment details and receipt for Super Admin approval to unlock workspace access.',
      );
    }

    const detail =
      check.status === 'EXPIRED'
        ? 'Your organization subscription has expired. Please renew your plan to restore paid module access.'
        : check.status === 'SUSPENDED'
          ? 'Your organization subscription is currently suspended. Contact platform support or renew billing.'
          : check.status === 'PENDING_APPROVAL'
            ? 'Your payment is awaiting manual Super Admin verification and approval.'
            : 'An active verified subscription is required to access this module.';
    throw new SubscriptionRequiredError(detail);
  }

  if (requiredFeature && !check.subscription.features[requiredFeature]) {
    throw new SubscriptionRequiredError(
      `Your current plan (${check.subscription.planName}) does not include the ${requiredFeature} module.`,
    );
  }

  return check.subscription;
}

export function formatReceiptAsText(receipt: PaymentReceipt): string {
  const amountFormatted = formatBillingMoney(
    receipt.amountCents,
    receipt.currency,
  );
  return [
    'M2 REPORT — PAYMENT RECEIPT',
    '========================================',
    `Receipt Number:        ${receipt.receiptNumber}`,
    `Payment Reference:     ${receipt.paymentReference}`,
    `Provider Reference:    ${receipt.providerTransactionId ?? 'N/A'}`,
    `Provider Mode:         ${receipt.providerMode === 'sandbox_development' ? 'Development Sandbox' : 'Live'}`,
    `Organization:          ${receipt.organizationName} (${receipt.organizationCode})`,
    `Subscription Plan:     ${receipt.planName} (${receipt.planCode})`,
    `Subscription Status:   ${receipt.subscriptionStatus}`,
    `Amount:                ${amountFormatted}`,
    `Payment Status:        ${receipt.paymentStatus}`,
    `Verification Status:   ${receipt.verificationStatus}`,
    `Paid At:               ${receipt.paidAt ?? 'Pending'}`,
    `Verified At:           ${receipt.verifiedAt ?? 'Pending'}`,
    `Issued At:             ${receipt.issuedAt}`,
    '========================================',
  ].join('\n');
}
