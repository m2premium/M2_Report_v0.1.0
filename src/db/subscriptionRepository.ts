import crypto from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  lte,
  ne,
  or,
} from 'drizzle-orm';
import { db } from './index.ts';
import { recordOrganizationAuditEvent } from './organizationRepository.ts';
import { raiseSecurityAlert } from '../server/services/securityAlertService.ts';
import {
  organizationMemberships,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  users,
} from './schema.ts';
import type {
  ApprovalDecisionState,
  ApprovalMode,
  Module003SubscriptionStatus,
  OrganizationBillingOverview,
  OrganizationSubscriptionRecord,
  PaymentReceipt,
  PaymentTransactionRecord,
  PaymentTransactionStatus,
  PaymentVerificationRecord,
  PaymentVerificationState,
  PlanDurationType,
  SubscriptionApprovalRecord,
  SubscriptionAuditEventRecord,
  SubscriptionPlanFeatures,
  SubscriptionPlanRecord,
  SubscriptionTier,
  SubscriptionVerificationStatus,
} from '../shared/types/tenant.ts';

export class SubscriptionDomainError extends Error {
  public readonly reason:
    | 'PLAN_NOT_FOUND'
    | 'PLAN_INACTIVE'
    | 'DUPLICATE_PLAN_CODE'
    | 'INVALID_PLAN_DURATION'
    | 'ORG_NOT_FOUND'
    | 'ORG_CLOSED'
    | 'SUBSCRIPTION_NOT_FOUND'
    | 'PAYMENT_NOT_FOUND'
    | 'INVALID_SUBSCRIPTION_STATE'
    | 'PAYMENT_NOT_VERIFIED'
    | 'AMOUNT_MISMATCH'
    | 'SUBSCRIPTION_EXPIRED';

  constructor(
    reason: SubscriptionDomainError['reason'],
    message: string,
  ) {
    super(message);
    this.name = 'SubscriptionDomainError';
    this.reason = reason;
  }
}

export function resolveDurationDays(
  durationType: PlanDurationType,
  customDurationDays?: number | null,
): number {
  if (durationType === 'monthly') {
    return customDurationDays && customDurationDays > 0 ? customDurationDays : 30;
  }
  if (durationType === 'quarterly') {
    return customDurationDays && customDurationDays > 0 ? customDurationDays : 90;
  }
  if (durationType === 'yearly') {
    return customDurationDays && customDurationDays > 0 ? customDurationDays : 365;
  }
  if (!customDurationDays || customDurationDays < 1) {
    throw new SubscriptionDomainError(
      'INVALID_PLAN_DURATION',
      'Custom duration plans require durationDays >= 1.',
    );
  }
  return customDurationDays;
}

function mapPlanRow(
  row: typeof subscriptionPlans.$inferSelect,
  subscribedOrgCount?: number,
): SubscriptionPlanRecord {
  const durationType: PlanDurationType =
    row.durationType === 'quarterly' ||
    row.durationType === 'yearly' ||
    row.durationType === 'custom'
      ? row.durationType
      : 'monthly';

  return {
    id: String(row.id),
    code: row.code,
    name: row.name,
    description: row.description,
    priceCents: row.priceCents,
    currency: row.currency,
    durationType,
    durationDays: row.durationDays,
    maxUsers: row.maxUsers,
    features: row.features,
    isActive: row.isActive,
    subscribedOrgCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function deriveLegacyTierFromPlan(
  planCode: string,
  maxUsers: number,
): SubscriptionTier {
  const lower = planCode.toLowerCase();
  if (lower.includes('enterprise') || maxUsers >= 50) {
    return 'enterprise';
  }
  if (lower.includes('team') || lower.includes('growth') || maxUsers >= 20) {
    return 'team';
  }
  return 'foundation';
}

function mapStatusToLegacyVerificationStatus(
  status: Module003SubscriptionStatus,
): SubscriptionVerificationStatus {
  switch (status) {
    case 'ACTIVE':
      return 'verified_active';
    case 'PAYMENT_VERIFIED':
    case 'PENDING_APPROVAL':
    case 'PENDING_PAYMENT':
      return 'pending_verification';
    case 'SUSPENDED':
      return 'suspended';
    case 'EXPIRED':
      return 'expired';
    case 'CANCELLED':
    case 'PAYMENT_FAILED':
    default:
      return 'unverified';
  }
}

function normalizeSubscriptionStatus(value: string): Module003SubscriptionStatus {
  if (
    value === 'PENDING_PAYMENT' ||
    value === 'PAYMENT_VERIFIED' ||
    value === 'PENDING_APPROVAL' ||
    value === 'ACTIVE' ||
    value === 'EXPIRED' ||
    value === 'SUSPENDED' ||
    value === 'CANCELLED' ||
    value === 'PAYMENT_FAILED'
  ) {
    return value;
  }
  return 'PENDING_PAYMENT';
}

function normalizePaymentStatus(value: string): PaymentTransactionStatus {
  if (
    value === 'PENDING' ||
    value === 'SUCCEEDED' ||
    value === 'FAILED' ||
    value === 'REFUNDED'
  ) {
    return value;
  }
  return 'PENDING';
}

function normalizeVerificationState(value: string): PaymentVerificationState {
  if (
    value === 'UNVERIFIED' ||
    value === 'VERIFIED' ||
    value === 'FAILED' ||
    value === 'DISPUTED'
  ) {
    return value;
  }
  return 'UNVERIFIED';
}

function mapPaymentRow(
  row: typeof paymentTransactions.$inferSelect,
  extra?: {
    organizationName?: string;
    organizationCode?: string;
    planName?: string;
  },
): PaymentTransactionRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    organizationName: extra?.organizationName,
    organizationCode: extra?.organizationCode,
    subscriptionId: String(row.subscriptionId),
    planId: String(row.planId),
    planName: extra?.planName,
    paymentReference: row.paymentReference,
    providerCode: row.providerCode,
    providerTransactionId: row.providerTransactionId,
    providerMode:
      row.providerMode === 'live' ? 'live' : 'sandbox_development',
    amountCents: row.amountCents,
    currency: row.currency,
    status: normalizePaymentStatus(row.status),
    verificationStatus: normalizeVerificationState(row.verificationStatus),
    failureReason: row.failureReason,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    refundedAt: row.refundedAt ? row.refundedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapApprovalRow(
  row: typeof subscriptionApprovals.$inferSelect,
  decidedByEmail?: string | null,
): SubscriptionApprovalRecord {
  const decision: ApprovalDecisionState =
    row.decision === 'APPROVED' || row.decision === 'REJECTED'
      ? row.decision
      : 'PENDING';
  const approvalType: ApprovalMode | null =
    row.approvalType === 'MANUAL' || row.approvalType === 'AUTO_24H'
      ? row.approvalType
      : null;

  return {
    id: String(row.id),
    subscriptionId: String(row.subscriptionId),
    organizationId: String(row.organizationId),
    paymentTransactionId: row.paymentTransactionId
      ? String(row.paymentTransactionId)
      : null,
    decision,
    approvalType,
    decidedByUserId: row.decidedByUserId ? String(row.decidedByUserId) : null,
    decidedByEmail: decidedByEmail ?? null,
    reason: row.reason,
    scheduledAutoApproveAt: row.scheduledAutoApproveAt
      ? row.scheduledAutoApproveAt.toISOString()
      : null,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function writeSubscriptionAudit(
  txOrDb: typeof db,
  input: {
    organizationId: number;
    subscriptionId?: number | null;
    paymentTransactionId?: number | null;
    actorUserId?: number | null;
    actorRole?: string | null;
    action: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    details?: Record<string, unknown>;
    requestId?: string;
    createdAt?: Date;
  },
): Promise<void> {
  await txOrDb.insert(subscriptionAuditEvents).values({
    organizationId: input.organizationId,
    subscriptionId: input.subscriptionId ?? null,
    paymentTransactionId: input.paymentTransactionId ?? null,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    action: input.action,
    previousStatus: input.previousStatus ?? null,
    newStatus: input.newStatus ?? null,
    details: input.details ?? {},
    requestId: input.requestId ?? null,
    createdAt: input.createdAt ?? new Date(),
  });
}

function generateUniquePaymentReference(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `M2PAY-${datePart}-${randomPart}`;
}

export async function createSubscriptionPlan(input: {
  code: string;
  name: string;
  description?: string | null;
  priceCents: number;
  currency: string;
  durationType: PlanDurationType;
  durationDays?: number | null;
  maxUsers: number;
  features: SubscriptionPlanFeatures;
  isActive?: boolean;
  createdByUserId: number;
}): Promise<SubscriptionPlanRecord> {
  const normalizedCode = input.code.trim().toUpperCase();
  const durationDays = resolveDurationDays(input.durationType, input.durationDays);

  const existing = await db
    .select({ id: subscriptionPlans.id })
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.code, normalizedCode))
    .limit(1);

  if (existing.length > 0) {
    throw new SubscriptionDomainError(
      'DUPLICATE_PLAN_CODE',
      'A subscription plan with that code already exists.',
    );
  }

  const [inserted] = await db
    .insert(subscriptionPlans)
    .values({
      code: normalizedCode,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      priceCents: input.priceCents,
      currency: input.currency.trim().toUpperCase(),
      durationType: input.durationType,
      durationDays,
      maxUsers: input.maxUsers,
      features: input.features,
      isActive: input.isActive ?? true,
      createdByUserId: input.createdByUserId,
    })
    .returning();

  return mapPlanRow(inserted, 0);
}

export async function updateSubscriptionPlan(
  planId: number,
  input: {
    name?: string;
    description?: string | null;
    priceCents?: number;
    currency?: string;
    durationType?: PlanDurationType;
    durationDays?: number | null;
    maxUsers?: number;
    features?: SubscriptionPlanFeatures;
  },
): Promise<SubscriptionPlanRecord> {
  const existingRows = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.id, planId))
    .limit(1);

  const existing = existingRows[0];
  if (!existing) {
    throw new SubscriptionDomainError(
      'PLAN_NOT_FOUND',
      'Subscription plan was not found.',
    );
  }

  const nextDurationType: PlanDurationType =
    input.durationType ??
    (existing.durationType === 'quarterly' ||
    existing.durationType === 'yearly' ||
    existing.durationType === 'custom'
      ? existing.durationType
      : 'monthly');

  const nextDurationDays =
    input.durationType !== undefined || input.durationDays !== undefined
      ? resolveDurationDays(
          nextDurationType,
          input.durationDays ??
            (input.durationType && input.durationType !== 'custom'
              ? undefined
              : existing.durationDays),
        )
      : existing.durationDays;

  const updates: Partial<typeof subscriptionPlans.$inferInsert> = {
    updatedAt: new Date(),
    durationType: nextDurationType,
    durationDays: nextDurationDays,
  };

  if (input.name !== undefined) updates.name = input.name.trim();
  if (input.description !== undefined) {
    updates.description = input.description ? input.description.trim() : null;
  }
  if (input.priceCents !== undefined) updates.priceCents = input.priceCents;
  if (input.currency !== undefined) {
    updates.currency = input.currency.trim().toUpperCase();
  }
  if (input.maxUsers !== undefined) updates.maxUsers = input.maxUsers;
  if (input.features !== undefined) updates.features = input.features;

  const [updated] = await db
    .update(subscriptionPlans)
    .set(updates)
    .where(eq(subscriptionPlans.id, planId))
    .returning();

  const [subCountRow] = await db
    .select({ total: count() })
    .from(organizationSubscriptions)
    .where(
      and(
        eq(organizationSubscriptions.planId, planId),
        inArray(organizationSubscriptions.status, [
          'ACTIVE',
          'PENDING_APPROVAL',
          'PAYMENT_VERIFIED',
        ]),
      ),
    );

  return mapPlanRow(updated, Number(subCountRow?.total ?? 0));
}

export async function setSubscriptionPlanActive(
  planId: number,
  isActive: boolean,
): Promise<SubscriptionPlanRecord> {
  const [updated] = await db
    .update(subscriptionPlans)
    .set({ isActive, updatedAt: new Date() })
    .where(eq(subscriptionPlans.id, planId))
    .returning();

  if (!updated) {
    throw new SubscriptionDomainError(
      'PLAN_NOT_FOUND',
      'Subscription plan was not found.',
    );
  }

  return mapPlanRow(updated);
}

export async function listSubscriptionPlans(options?: {
  includeInactive?: boolean;
}): Promise<SubscriptionPlanRecord[]> {
  const rows = options?.includeInactive
    ? await db
        .select()
        .from(subscriptionPlans)
        .orderBy(subscriptionPlans.priceCents, subscriptionPlans.id)
    : await db
        .select()
        .from(subscriptionPlans)
        .where(eq(subscriptionPlans.isActive, true))
        .orderBy(subscriptionPlans.priceCents, subscriptionPlans.id);

  if (rows.length === 0) {
    return [];
  }

  const planIds = rows.map((r) => r.id);
  const subRows = await db
    .select({
      planId: organizationSubscriptions.planId,
      organizationId: organizationSubscriptions.organizationId,
    })
    .from(organizationSubscriptions)
    .where(
      and(
        inArray(organizationSubscriptions.planId, planIds),
        inArray(organizationSubscriptions.status, [
          'ACTIVE',
          'PENDING_APPROVAL',
          'PAYMENT_VERIFIED',
        ]),
      ),
    );

  const countMap = new Map<number, Set<number>>();
  for (const row of subRows) {
    const existingSet = countMap.get(row.planId) ?? new Set<number>();
    existingSet.add(row.organizationId);
    countMap.set(row.planId, existingSet);
  }

  return rows.map((row) => mapPlanRow(row, countMap.get(row.id)?.size ?? 0));
}

async function hydrateSubscriptionRow(
  row: typeof organizationSubscriptions.$inferSelect,
): Promise<OrganizationSubscriptionRecord> {
  const [planRow] = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.id, row.planId))
    .limit(1);

  const [orgRow] = await db
    .select({ name: organizations.name, code: organizations.code })
    .from(organizations)
    .where(eq(organizations.id, row.organizationId))
    .limit(1);

  let approvedByEmail: string | null = null;
  if (row.approvedByUserId !== null) {
    const [approver] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, row.approvedByUserId))
      .limit(1);
    approvedByEmail = approver?.email ?? null;
  }

  const approvalType: ApprovalMode | null =
    row.approvalType === 'MANUAL' || row.approvalType === 'AUTO_24H'
      ? row.approvalType
      : null;

  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    organizationName: orgRow?.name,
    organizationCode: orgRow?.code,
    planId: String(row.planId),
    planCode: planRow?.code ?? 'UNKNOWN',
    planName: planRow?.name ?? 'Subscription Plan',
    priceCents: planRow?.priceCents ?? 0,
    currency: planRow?.currency ?? 'GBP',
    maxUsers: planRow?.maxUsers ?? 10,
    features: planRow?.features ?? {
      validation: true,
      collect: true,
      analysis: true,
      exportFormats: ['csv'],
      maxMonthlyRecords: null,
    },
    status: normalizeSubscriptionStatus(row.status),
    startsAt: row.startsAt ? row.startsAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    paymentVerifiedAt: row.paymentVerifiedAt
      ? row.paymentVerifiedAt.toISOString()
      : null,
    autoApproveAt: row.autoApproveAt ? row.autoApproveAt.toISOString() : null,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    approvedByUserId: row.approvedByUserId ? String(row.approvedByUserId) : null,
    approvedByEmail,
    approvalType,
    rejectionReason: row.rejectionReason,
    suspensionReason: row.suspensionReason,
    renewalOfSubscriptionId: row.renewalOfSubscriptionId
      ? String(row.renewalOfSubscriptionId)
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function initiateSubscriptionAndPayment(input: {
  organizationId: number;
  planId: number;
  initiatedByUserId: number;
  actorRole: string;
  providerCode: string;
  providerMode: 'sandbox_development' | 'live';
  providerTransactionId: string;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<{
  subscription: OrganizationSubscriptionRecord;
  payment: PaymentTransactionRecord;
  deduplicated: boolean;
}> {
  if (input.idempotencyKey) {
    const existingTx = await db
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingTx[0] && existingTx[0].organizationId === input.organizationId) {
      const [subRow] = await db
        .select()
        .from(organizationSubscriptions)
        .where(eq(organizationSubscriptions.id, existingTx[0].subscriptionId))
        .limit(1);
      if (subRow) {
        return {
          subscription: await hydrateSubscriptionRow(subRow),
          payment: mapPaymentRow(existingTx[0]),
          deduplicated: true,
        };
      }
    }
  }

  const result = await db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);

    if (!org) {
      throw new SubscriptionDomainError(
        'ORG_NOT_FOUND',
        'Organization was not found.',
      );
    }
    if (org.status === 'CLOSED') {
      throw new SubscriptionDomainError(
        'ORG_CLOSED',
        'Closed organizations cannot initiate subscriptions.',
      );
    }

    const [plan] = await tx
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, input.planId))
      .limit(1);

    if (!plan) {
      throw new SubscriptionDomainError(
        'PLAN_NOT_FOUND',
        'Selected subscription plan was not found.',
      );
    }
    if (!plan.isActive) {
      throw new SubscriptionDomainError(
        'PLAN_INACTIVE',
        'Selected subscription plan is currently inactive.',
      );
    }

    const [previousSub] = await tx
      .select({ id: organizationSubscriptions.id })
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.organizationId, input.organizationId))
      .orderBy(desc(organizationSubscriptions.createdAt))
      .limit(1);

    const [createdSub] = await tx
      .insert(organizationSubscriptions)
      .values({
        organizationId: input.organizationId,
        planId: plan.id,
        status: 'PENDING_PAYMENT',
        renewalOfSubscriptionId: previousSub?.id ?? null,
      })
      .returning();

    const paymentReference = generateUniquePaymentReference();

    const [createdPayment] = await tx
      .insert(paymentTransactions)
      .values({
        organizationId: input.organizationId,
        subscriptionId: createdSub.id,
        planId: plan.id,
        initiatedByUserId: input.initiatedByUserId,
        paymentReference,
        providerCode: input.providerCode,
        providerTransactionId: input.providerTransactionId,
        providerMode: input.providerMode,
        amountCents: plan.priceCents,
        currency: plan.currency,
        status: 'PENDING',
        verificationStatus: 'UNVERIFIED',
        idempotencyKey: input.idempotencyKey ?? null,
      })
      .returning();

    await writeSubscriptionAudit(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      subscriptionId: createdSub.id,
      paymentTransactionId: createdPayment.id,
      actorUserId: input.initiatedByUserId,
      actorRole: input.actorRole,
      action: 'subscription.created',
      previousStatus: null,
      newStatus: 'PENDING_PAYMENT',
      details: {
        planCode: plan.code,
        planName: plan.name,
        renewalOfSubscriptionId: previousSub?.id ?? null,
      },
      requestId: input.requestId,
    });

    await writeSubscriptionAudit(tx as unknown as typeof db, {
      organizationId: input.organizationId,
      subscriptionId: createdSub.id,
      paymentTransactionId: createdPayment.id,
      actorUserId: input.initiatedByUserId,
      actorRole: input.actorRole,
      action: 'payment.initiated',
      previousStatus: null,
      newStatus: 'PENDING',
      details: {
        paymentReference,
        amountCents: plan.priceCents,
        currency: plan.currency,
        providerCode: input.providerCode,
        providerMode: input.providerMode,
      },
      requestId: input.requestId,
    });

    return {
      createdSub,
      createdPayment,
      orgName: org.name,
      orgCode: org.code,
      planName: plan.name,
    };
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.initiatedByUserId,
    actorRole: input.actorRole,
    action: 'payment.initiated',
    result: 'success',
    targetType: 'payment_transaction',
    targetId: result.createdPayment.paymentReference,
    details: {
      subscriptionId: result.createdSub.id,
      planName: result.planName,
      amountCents: result.createdPayment.amountCents,
      currency: result.createdPayment.currency,
      providerMode: input.providerMode,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return {
    subscription: await hydrateSubscriptionRow(result.createdSub),
    payment: mapPaymentRow(result.createdPayment, {
      organizationName: result.orgName,
      organizationCode: result.orgCode,
      planName: result.planName,
    }),
    deduplicated: false,
  };
}

export async function recordPaymentVerificationOutcome(input: {
  paymentId?: number;
  paymentReference?: string;
  expectedOrganizationId?: number;
  providerCode: string;
  providerEventId: string;
  providerTransactionId: string | null;
  verificationMethod: 'api' | 'webhook' | 'sandbox_webhook';
  signatureValid: boolean;
  verified: boolean;
  outcome: PaymentVerificationState;
  transactionStatus: PaymentTransactionStatus;
  amountCents?: number;
  currency?: string;
  notes?: string | null;
  rawSummary?: Record<string, unknown>;
  actorUserId?: number | null;
  actorRole?: string | null;
  autoApproveHours: number;
  now?: Date;
  requestId?: string;
}): Promise<{
  duplicate: boolean;
  payment: PaymentTransactionRecord;
  subscription: OrganizationSubscriptionRecord;
  verification: PaymentVerificationRecord | null;
}> {
  const effectiveNow = input.now ?? new Date();

  const txResult = await db.transaction(async (tx) => {
    const existingVerif = await tx
      .select()
      .from(paymentVerificationRecords)
      .where(
        and(
          eq(paymentVerificationRecords.providerCode, input.providerCode),
          eq(paymentVerificationRecords.providerEventId, input.providerEventId),
        ),
      )
      .limit(1);

    if (existingVerif[0]) {
      const [txRow] = await tx
        .select()
        .from(paymentTransactions)
        .where(eq(paymentTransactions.id, existingVerif[0].paymentTransactionId))
        .limit(1);
      const [subRow] = txRow
        ? await tx
            .select()
            .from(organizationSubscriptions)
            .where(eq(organizationSubscriptions.id, txRow.subscriptionId))
            .limit(1)
        : [];

      if (txRow && subRow) {
        await writeSubscriptionAudit(tx as unknown as typeof db, {
          organizationId: txRow.organizationId,
          subscriptionId: subRow.id,
          paymentTransactionId: txRow.id,
          actorUserId: input.actorUserId ?? null,
          actorRole: input.actorRole ?? 'webhook',
          action: 'webhook.duplicate_ignored',
          previousStatus: txRow.verificationStatus,
          newStatus: txRow.verificationStatus,
          details: {
            providerCode: input.providerCode,
            providerEventId: input.providerEventId,
          },
          requestId: input.requestId,
          createdAt: effectiveNow,
        });

        return {
          duplicate: true,
          paymentRow: txRow,
          subRow,
          verifRow: existingVerif[0],
        };
      }
    }

    const paymentRows = input.paymentId
      ? await tx
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.id, input.paymentId))
          .limit(1)
      : input.paymentReference
        ? await tx
            .select()
            .from(paymentTransactions)
            .where(eq(paymentTransactions.paymentReference, input.paymentReference))
            .limit(1)
        : [];

    const payment = paymentRows[0];
    if (!payment) {
      throw new SubscriptionDomainError(
        'PAYMENT_NOT_FOUND',
        'Payment transaction was not found.',
      );
    }

    if (
      input.expectedOrganizationId !== undefined &&
      payment.organizationId !== input.expectedOrganizationId
    ) {
      throw new SubscriptionDomainError(
        'PAYMENT_NOT_FOUND',
        'Payment transaction was not found for this organization.',
      );
    }

    const [sub] = await tx
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, payment.subscriptionId))
      .limit(1);

    if (!sub) {
      throw new SubscriptionDomainError(
        'SUBSCRIPTION_NOT_FOUND',
        'Associated subscription was not found.',
      );
    }

    // Independent server-side amount/currency integrity check
    const amountMismatch =
      (input.amountCents !== undefined &&
        input.amountCents !== payment.amountCents) ||
      (input.currency !== undefined &&
        input.currency.toUpperCase() !== payment.currency.toUpperCase());

    const effectiveVerified =
      !amountMismatch &&
      input.signatureValid &&
      input.verified &&
      input.outcome === 'VERIFIED' &&
      input.transactionStatus === 'SUCCEEDED';

    const effectiveOutcome: PaymentVerificationState = amountMismatch
      ? 'DISPUTED'
      : input.outcome;
    const effectiveTxStatus: PaymentTransactionStatus = amountMismatch
      ? 'FAILED'
      : input.transactionStatus;
    const effectiveNotes = amountMismatch
      ? 'Payment amount or currency did not match the server-side plan record.'
      : (input.notes ?? null);

    const [verifInserted] = await tx
      .insert(paymentVerificationRecords)
      .values({
        paymentTransactionId: payment.id,
        organizationId: payment.organizationId,
        providerCode: input.providerCode,
        providerEventId: input.providerEventId,
        verificationMethod: input.verificationMethod,
        signatureValid: input.signatureValid,
        verified: effectiveVerified,
        outcome: effectiveOutcome,
        notes: effectiveNotes,
        rawSummary: input.rawSummary ?? {},
        verifiedAt: effectiveNow,
        createdAt: effectiveNow,
      })
      .returning();

    if (effectiveVerified) {
      const autoApproveAt = new Date(
        effectiveNow.getTime() + input.autoApproveHours * 60 * 60 * 1000,
      );

      const [updatedPayment] = await tx
        .update(paymentTransactions)
        .set({
          status: 'SUCCEEDED',
          verificationStatus: 'VERIFIED',
          providerTransactionId:
            input.providerTransactionId ?? payment.providerTransactionId,
          failureReason: null,
          paidAt: payment.paidAt ?? effectiveNow,
          verifiedAt: effectiveNow,
          updatedAt: effectiveNow,
        })
        .where(eq(paymentTransactions.id, payment.id))
        .returning();

      let updatedSub = sub;
      if (
        sub.status === 'PENDING_PAYMENT' ||
        sub.status === 'PAYMENT_FAILED' ||
        sub.status === 'PAYMENT_VERIFIED'
      ) {
        const [subNext] = await tx
          .update(organizationSubscriptions)
          .set({
            status: 'PENDING_APPROVAL',
            paymentVerifiedAt: effectiveNow,
            autoApproveAt,
            updatedAt: effectiveNow,
          })
          .where(eq(organizationSubscriptions.id, sub.id))
          .returning();

        updatedSub = subNext;

        await tx.insert(subscriptionApprovals).values({
          subscriptionId: sub.id,
          organizationId: sub.organizationId,
          paymentTransactionId: payment.id,
          decision: 'PENDING',
          scheduledAutoApproveAt: autoApproveAt,
          createdAt: effectiveNow,
        });

        await tx
          .update(organizations)
          .set({
            subscriptionReference: payment.paymentReference,
            subscriptionStatus: 'pending_verification',
            updatedAt: effectiveNow,
          })
          .where(eq(organizations.id, payment.organizationId));
      }

      await writeSubscriptionAudit(tx as unknown as typeof db, {
        organizationId: payment.organizationId,
        subscriptionId: sub.id,
        paymentTransactionId: payment.id,
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? 'payment_verifier',
        action: 'payment.verified',
        previousStatus: payment.status,
        newStatus: 'SUCCEEDED',
        details: {
          paymentReference: payment.paymentReference,
          providerEventId: input.providerEventId,
          verificationMethod: input.verificationMethod,
          autoApproveAt: autoApproveAt.toISOString(),
        },
        requestId: input.requestId,
        createdAt: effectiveNow,
      });

      return {
        duplicate: false,
        paymentRow: updatedPayment,
        subRow: updatedSub,
        verifRow: verifInserted,
      };
    }

    if (effectiveTxStatus === 'FAILED' || effectiveOutcome === 'FAILED' || effectiveOutcome === 'DISPUTED') {
      const [updatedPayment] = await tx
        .update(paymentTransactions)
        .set({
          status: 'FAILED',
          verificationStatus: effectiveOutcome,
          failureReason: effectiveNotes ?? 'Payment verification failed.',
          updatedAt: effectiveNow,
        })
        .where(eq(paymentTransactions.id, payment.id))
        .returning();

      let updatedSub = sub;
      if (sub.status === 'PENDING_PAYMENT' || sub.status === 'PAYMENT_VERIFIED') {
        const [subNext] = await tx
          .update(organizationSubscriptions)
          .set({
            status: 'PAYMENT_FAILED',
            paymentVerifiedAt: null,
            autoApproveAt: null,
            updatedAt: effectiveNow,
          })
          .where(eq(organizationSubscriptions.id, sub.id))
          .returning();
        updatedSub = subNext;
      }

      await writeSubscriptionAudit(tx as unknown as typeof db, {
        organizationId: payment.organizationId,
        subscriptionId: sub.id,
        paymentTransactionId: payment.id,
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? 'payment_verifier',
        action: 'payment.verification_failed',
        previousStatus: payment.status,
        newStatus: 'FAILED',
        details: {
          paymentReference: payment.paymentReference,
          outcome: effectiveOutcome,
          reason: effectiveNotes,
        },
        requestId: input.requestId,
        createdAt: effectiveNow,
      });

      return {
        duplicate: false,
        paymentRow: updatedPayment,
        subRow: updatedSub,
        verifRow: verifInserted,
      };
    }

    // Still UNVERIFIED / PENDING: explicitly ensure autoApproveAt remains null
    await writeSubscriptionAudit(tx as unknown as typeof db, {
      organizationId: payment.organizationId,
      subscriptionId: sub.id,
      paymentTransactionId: payment.id,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? 'payment_verifier',
      action: 'payment.verification_failed',
      previousStatus: payment.status,
      newStatus: payment.status,
      details: {
        paymentReference: payment.paymentReference,
        outcome: effectiveOutcome,
        reason: effectiveNotes ?? 'Payment remains unverified.',
      },
      requestId: input.requestId,
      createdAt: effectiveNow,
    });

    return {
      duplicate: false,
      paymentRow: payment,
      subRow: sub,
      verifRow: verifInserted,
    };
  });

  if (!txResult.duplicate) {
    await recordOrganizationAuditEvent({
      organizationId: txResult.paymentRow.organizationId,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? 'system',
      action:
        txResult.paymentRow.verificationStatus === 'VERIFIED'
          ? 'payment.verified'
          : 'payment.verification_failed',
      result:
        txResult.paymentRow.verificationStatus === 'VERIFIED'
          ? 'success'
          : 'failure',
      targetType: 'payment_transaction',
      targetId: txResult.paymentRow.paymentReference,
      details: {
        subscriptionId: txResult.subRow.id,
        subscriptionStatus: txResult.subRow.status,
        verificationStatus: txResult.paymentRow.verificationStatus,
      },
      requestId: input.requestId,
    }).catch(() => undefined);
  }

  return {
    duplicate: txResult.duplicate,
    payment: mapPaymentRow(txResult.paymentRow),
    subscription: await hydrateSubscriptionRow(txResult.subRow),
    verification: txResult.verifRow
      ? {
          id: String(txResult.verifRow.id),
          paymentTransactionId: String(txResult.verifRow.paymentTransactionId),
          organizationId: String(txResult.verifRow.organizationId),
          providerCode: txResult.verifRow.providerCode,
          providerEventId: txResult.verifRow.providerEventId,
          verificationMethod:
            txResult.verifRow.verificationMethod === 'webhook' ||
            txResult.verifRow.verificationMethod === 'sandbox_webhook'
              ? txResult.verifRow.verificationMethod
              : 'api',
          signatureValid: txResult.verifRow.signatureValid,
          verified: txResult.verifRow.verified,
          outcome: normalizeVerificationState(txResult.verifRow.outcome),
          notes: txResult.verifRow.notes,
          verifiedAt: txResult.verifRow.verifiedAt.toISOString(),
        }
      : null,
  };
}

export async function approveSubscriptionManually(input: {
  subscriptionId: number;
  approvedByUserId: number;
  reason?: string | null;
  now?: Date;
  requestId?: string;
}): Promise<OrganizationSubscriptionRecord> {
  const effectiveNow = input.now ?? new Date();

  const updatedRow = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, input.subscriptionId))
      .limit(1);

    if (!existing) {
      throw new SubscriptionDomainError(
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription record was not found.',
      );
    }

    if (existing.status !== 'PENDING_APPROVAL' && existing.status !== 'PAYMENT_VERIFIED') {
      throw new SubscriptionDomainError(
        'INVALID_SUBSCRIPTION_STATE',
        `Subscription cannot be approved from status ${existing.status}.`,
      );
    }

    const [verifiedPayment] = await tx
      .select()
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.subscriptionId, existing.id),
          eq(paymentTransactions.status, 'SUCCEEDED'),
          eq(paymentTransactions.verificationStatus, 'VERIFIED'),
        ),
      )
      .orderBy(desc(paymentTransactions.verifiedAt))
      .limit(1);

    if (!verifiedPayment || !existing.paymentVerifiedAt) {
      throw new SubscriptionDomainError(
        'PAYMENT_NOT_VERIFIED',
        'Subscription cannot be approved without a verified successful payment.',
      );
    }

    const [plan] = await tx
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, existing.planId))
      .limit(1);

    if (!plan) {
      throw new SubscriptionDomainError(
        'PLAN_NOT_FOUND',
        'Subscription plan was not found.',
      );
    }

    const expiresAt = new Date(
      effectiveNow.getTime() + plan.durationDays * 24 * 60 * 60 * 1000,
    );

    const [activated] = await tx
      .update(organizationSubscriptions)
      .set({
        status: 'ACTIVE',
        startsAt: effectiveNow,
        expiresAt,
        approvedAt: effectiveNow,
        approvedByUserId: input.approvedByUserId,
        approvalType: 'MANUAL',
        rejectionReason: null,
        suspensionReason: null,
        updatedAt: effectiveNow,
      })
      .where(
        and(
          eq(organizationSubscriptions.id, existing.id),
          inArray(organizationSubscriptions.status, [
            'PENDING_APPROVAL',
            'PAYMENT_VERIFIED',
          ]),
        ),
      )
      .returning();

    if (!activated) {
      throw new SubscriptionDomainError(
        'INVALID_SUBSCRIPTION_STATE',
        'Subscription state changed concurrently and could not be approved.',
      );
    }

    // Expire any older ACTIVE subscription for this organization on renewal/upgrade
    await tx
      .update(organizationSubscriptions)
      .set({
        status: 'EXPIRED',
        updatedAt: effectiveNow,
      })
      .where(
        and(
          eq(organizationSubscriptions.organizationId, existing.organizationId),
          eq(organizationSubscriptions.status, 'ACTIVE'),
          ne(organizationSubscriptions.id, existing.id),
        ),
      );

    await tx
      .update(subscriptionApprovals)
      .set({
        decision: 'APPROVED',
        approvalType: 'MANUAL',
        decidedByUserId: input.approvedByUserId,
        reason: input.reason?.trim() || 'Approved manually by Super Admin.',
        decidedAt: effectiveNow,
      })
      .where(
        and(
          eq(subscriptionApprovals.subscriptionId, existing.id),
          eq(subscriptionApprovals.decision, 'PENDING'),
        ),
      );

    await tx
      .update(organizations)
      .set({
        subscriptionStatus: 'verified_active',
        subscriptionTier: deriveLegacyTierFromPlan(plan.code, plan.maxUsers),
        seatLimit: plan.maxUsers,
        subscriptionReference: verifiedPayment.paymentReference,
        updatedAt: effectiveNow,
      })
      .where(eq(organizations.id, existing.organizationId));

    await writeSubscriptionAudit(tx as unknown as typeof db, {
      organizationId: existing.organizationId,
      subscriptionId: existing.id,
      paymentTransactionId: verifiedPayment.id,
      actorUserId: input.approvedByUserId,
      actorRole: 'super_admin',
      action: 'subscription.approved',
      previousStatus: existing.status,
      newStatus: 'ACTIVE',
      details: {
        approvalType: 'MANUAL',
        expiresAt: expiresAt.toISOString(),
        seatLimit: plan.maxUsers,
        reason: input.reason ?? null,
      },
      requestId: input.requestId,
      createdAt: effectiveNow,
    });

    return activated;
  });

  await recordOrganizationAuditEvent({
    organizationId: updatedRow.organizationId,
    actorUserId: input.approvedByUserId,
    actorRole: 'super_admin',
    action: 'subscription.activated',
    result: 'success',
    targetType: 'organization_subscription',
    targetId: String(updatedRow.id),
    details: {
      approvalType: 'MANUAL',
      expiresAt: updatedRow.expiresAt?.toISOString() ?? null,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  return hydrateSubscriptionRow(updatedRow);
}

export async function rejectSubscriptionManually(input: {
  subscriptionId: number;
  rejectedByUserId: number;
  reason: string;
  now?: Date;
  requestId?: string;
}): Promise<OrganizationSubscriptionRecord> {
  const effectiveNow = input.now ?? new Date();
  const cleanReason = input.reason.trim();

  const updatedRow = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, input.subscriptionId))
      .limit(1);

    if (!existing) {
      throw new SubscriptionDomainError(
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription record was not found.',
      );
    }

    if (
      existing.status !== 'PENDING_APPROVAL' &&
      existing.status !== 'PAYMENT_VERIFIED' &&
      existing.status !== 'PENDING_PAYMENT'
    ) {
      throw new SubscriptionDomainError(
        'INVALID_SUBSCRIPTION_STATE',
        `Subscription cannot be rejected from status ${existing.status}.`,
      );
    }

    const [rejected] = await tx
      .update(organizationSubscriptions)
      .set({
        status: 'CANCELLED',
        rejectionReason: cleanReason,
        autoApproveAt: null,
        updatedAt: effectiveNow,
      })
      .where(eq(organizationSubscriptions.id, existing.id))
      .returning();

    await tx
      .update(subscriptionApprovals)
      .set({
        decision: 'REJECTED',
        approvalType: 'MANUAL',
        decidedByUserId: input.rejectedByUserId,
        reason: cleanReason,
        decidedAt: effectiveNow,
      })
      .where(
        and(
          eq(subscriptionApprovals.subscriptionId, existing.id),
          eq(subscriptionApprovals.decision, 'PENDING'),
        ),
      );

    const [otherActive] = await tx
      .select({ id: organizationSubscriptions.id })
      .from(organizationSubscriptions)
      .where(
        and(
          eq(organizationSubscriptions.organizationId, existing.organizationId),
          eq(organizationSubscriptions.status, 'ACTIVE'),
        ),
      )
      .limit(1);

    if (!otherActive) {
      await tx
        .update(organizations)
        .set({
          subscriptionStatus: 'cancelled',
          updatedAt: effectiveNow,
        })
        .where(eq(organizations.id, existing.organizationId));
    }

    await writeSubscriptionAudit(tx as unknown as typeof db, {
      organizationId: existing.organizationId,
      subscriptionId: existing.id,
      actorUserId: input.rejectedByUserId,
      actorRole: 'super_admin',
      action: 'subscription.rejected',
      previousStatus: existing.status,
      newStatus: 'CANCELLED',
      details: { reason: cleanReason },
      requestId: input.requestId,
      createdAt: effectiveNow,
    });

    return rejected;
  });

  await recordOrganizationAuditEvent({
    organizationId: updatedRow.organizationId,
    actorUserId: input.rejectedByUserId,
    actorRole: 'super_admin',
    action: 'subscription.rejected',
    result: 'success',
    targetType: 'organization_subscription',
    targetId: String(updatedRow.id),
    details: { reason: cleanReason },
    requestId: input.requestId,
  }).catch(() => undefined);

  return hydrateSubscriptionRow(updatedRow);
}

export async function autoApproveDueSubscriptions(
  now: Date = new Date(),
  requestId?: string,
): Promise<number> {
  const candidates = await db
    .select({ id: organizationSubscriptions.id })
    .from(organizationSubscriptions)
    .where(
      and(
        eq(organizationSubscriptions.status, 'PENDING_APPROVAL'),
        isNotNull(organizationSubscriptions.paymentVerifiedAt),
        isNotNull(organizationSubscriptions.autoApproveAt),
        lte(organizationSubscriptions.autoApproveAt, now),
      ),
    );

  let approvedCount = 0;

  for (const candidate of candidates) {
    const activatedSub = await db.transaction(async (tx) => {
      const [sub] = await tx
        .select()
        .from(organizationSubscriptions)
        .where(
          and(
            eq(organizationSubscriptions.id, candidate.id),
            eq(organizationSubscriptions.status, 'PENDING_APPROVAL'),
            isNotNull(organizationSubscriptions.paymentVerifiedAt),
            isNotNull(organizationSubscriptions.autoApproveAt),
            lte(organizationSubscriptions.autoApproveAt, now),
          ),
        )
        .limit(1);

      if (!sub) {
        return null;
      }

      const [verifiedPayment] = await tx
        .select()
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.subscriptionId, sub.id),
            eq(paymentTransactions.status, 'SUCCEEDED'),
            eq(paymentTransactions.verificationStatus, 'VERIFIED'),
          ),
        )
        .orderBy(desc(paymentTransactions.verifiedAt))
        .limit(1);

      if (!verifiedPayment) {
        return null;
      }

      const [plan] = await tx
        .select()
        .from(subscriptionPlans)
        .where(eq(subscriptionPlans.id, sub.planId))
        .limit(1);

      if (!plan) {
        return null;
      }

      const expiresAt = new Date(
        now.getTime() + plan.durationDays * 24 * 60 * 60 * 1000,
      );

      const [activated] = await tx
        .update(organizationSubscriptions)
        .set({
          status: 'ACTIVE',
          startsAt: now,
          expiresAt,
          approvedAt: now,
          approvedByUserId: null,
          approvalType: 'AUTO_24H',
          rejectionReason: null,
          suspensionReason: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(organizationSubscriptions.id, sub.id),
            eq(organizationSubscriptions.status, 'PENDING_APPROVAL'),
          ),
        )
        .returning();

      if (!activated) {
        return null;
      }

      await tx
        .update(organizationSubscriptions)
        .set({ status: 'EXPIRED', updatedAt: now })
        .where(
          and(
            eq(organizationSubscriptions.organizationId, sub.organizationId),
            eq(organizationSubscriptions.status, 'ACTIVE'),
            ne(organizationSubscriptions.id, sub.id),
          ),
        );

      await tx
        .update(subscriptionApprovals)
        .set({
          decision: 'APPROVED',
          approvalType: 'AUTO_24H',
          decidedByUserId: null,
          reason:
            'Automatically approved 24 hours after independent payment verification.',
          decidedAt: now,
        })
        .where(
          and(
            eq(subscriptionApprovals.subscriptionId, sub.id),
            eq(subscriptionApprovals.decision, 'PENDING'),
          ),
        );

      await tx
        .update(organizations)
        .set({
          subscriptionStatus: 'verified_active',
          subscriptionTier: deriveLegacyTierFromPlan(plan.code, plan.maxUsers),
          seatLimit: plan.maxUsers,
          subscriptionReference: verifiedPayment.paymentReference,
          updatedAt: now,
        })
        .where(eq(organizations.id, sub.organizationId));

      await writeSubscriptionAudit(tx as unknown as typeof db, {
        organizationId: sub.organizationId,
        subscriptionId: sub.id,
        paymentTransactionId: verifiedPayment.id,
        actorUserId: null,
        actorRole: 'system_auto_approver',
        action: 'subscription.auto_approved',
        previousStatus: 'PENDING_APPROVAL',
        newStatus: 'ACTIVE',
        details: {
          approvalType: 'AUTO_24H',
          paymentVerifiedAt: sub.paymentVerifiedAt?.toISOString() ?? null,
          autoApproveAt: sub.autoApproveAt?.toISOString() ?? null,
          expiresAt: expiresAt.toISOString(),
        },
        requestId,
        createdAt: now,
      });

      return activated;
    });

    if (activatedSub) {
      approvedCount += 1;
      await recordOrganizationAuditEvent({
        organizationId: activatedSub.organizationId,
        actorUserId: null,
        actorRole: 'system_auto_approver',
        action: 'subscription.auto_approved',
        result: 'success',
        targetType: 'organization_subscription',
        targetId: String(activatedSub.id),
        details: {
          approvalType: 'AUTO_24H',
          expiresAt: activatedSub.expiresAt?.toISOString() ?? null,
          notificationMessage:
            'Subscription automatically approved after 24-hour verification window.',
        },
        requestId,
      }).catch(() => undefined);
    }
  }

  return approvedCount;
}

export async function expireDueSubscriptions(
  now: Date = new Date(),
  requestId?: string,
): Promise<number> {
  const dueRows = await db
    .select({ id: organizationSubscriptions.id })
    .from(organizationSubscriptions)
    .where(
      and(
        eq(organizationSubscriptions.status, 'ACTIVE'),
        isNotNull(organizationSubscriptions.expiresAt),
        lte(organizationSubscriptions.expiresAt, now),
      ),
    );

  let expiredCount = 0;

  for (const candidate of dueRows) {
    const expiredSub = await db.transaction(async (tx) => {
      const [expired] = await tx
        .update(organizationSubscriptions)
        .set({
          status: 'EXPIRED',
          updatedAt: now,
        })
        .where(
          and(
            eq(organizationSubscriptions.id, candidate.id),
            eq(organizationSubscriptions.status, 'ACTIVE'),
            isNotNull(organizationSubscriptions.expiresAt),
            lte(organizationSubscriptions.expiresAt, now),
          ),
        )
        .returning();

      if (!expired) {
        return null;
      }

      const [otherActive] = await tx
        .select({ id: organizationSubscriptions.id })
        .from(organizationSubscriptions)
        .where(
          and(
            eq(organizationSubscriptions.organizationId, expired.organizationId),
            eq(organizationSubscriptions.status, 'ACTIVE'),
          ),
        )
        .limit(1);

      if (!otherActive) {
        await tx
          .update(organizations)
          .set({
            subscriptionStatus: 'expired',
            updatedAt: now,
          })
          .where(eq(organizations.id, expired.organizationId));
      }

      await writeSubscriptionAudit(tx as unknown as typeof db, {
        organizationId: expired.organizationId,
        subscriptionId: expired.id,
        actorUserId: null,
        actorRole: 'system_scheduler',
        action: 'subscription.expired',
        previousStatus: 'ACTIVE',
        newStatus: 'EXPIRED',
        details: {
          expiredAt: expired.expiresAt?.toISOString() ?? null,
          dataPreserved: true,
        },
        requestId,
        createdAt: now,
      });

      return expired;
    });

    if (expiredSub) {
      expiredCount += 1;
      await recordOrganizationAuditEvent({
        organizationId: expiredSub.organizationId,
        actorUserId: null,
        actorRole: 'system_scheduler',
        action: 'subscription.expired',
        result: 'success',
        targetType: 'organization_subscription',
        targetId: String(expiredSub.id),
        details: {
          expiredAt: expiredSub.expiresAt?.toISOString() ?? null,
          dataPreserved: true,
        },
        requestId,
      }).catch(() => undefined);
    }
  }

  return expiredCount;
}

export async function setOrganizationSubscriptionSuspension(input: {
  subscriptionId: number;
  action: 'suspend' | 'reactivate';
  actorUserId: number;
  reason?: string | null;
  now?: Date;
  requestId?: string;
}): Promise<OrganizationSubscriptionRecord> {
  const effectiveNow = input.now ?? new Date();

  const updatedRow = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, input.subscriptionId))
      .limit(1);

    if (!existing) {
      throw new SubscriptionDomainError(
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription record was not found.',
      );
    }

    if (input.action === 'suspend') {
      if (existing.status !== 'ACTIVE') {
        throw new SubscriptionDomainError(
          'INVALID_SUBSCRIPTION_STATE',
          `Only ACTIVE subscriptions can be suspended (current status: ${existing.status}).`,
        );
      }
      const cleanReason =
        input.reason?.trim() || 'Suspended by Super Admin review.';
      const [suspended] = await tx
        .update(organizationSubscriptions)
        .set({
          status: 'SUSPENDED',
          suspensionReason: cleanReason,
          updatedAt: effectiveNow,
        })
        .where(eq(organizationSubscriptions.id, existing.id))
        .returning();

      await tx
        .update(organizations)
        .set({
          subscriptionStatus: 'suspended',
          updatedAt: effectiveNow,
        })
        .where(eq(organizations.id, existing.organizationId));

      await writeSubscriptionAudit(tx as unknown as typeof db, {
        organizationId: existing.organizationId,
        subscriptionId: existing.id,
        actorUserId: input.actorUserId,
        actorRole: 'super_admin',
        action: 'subscription.suspended',
        previousStatus: 'ACTIVE',
        newStatus: 'SUSPENDED',
        details: { reason: cleanReason },
        requestId: input.requestId,
        createdAt: effectiveNow,
      });

      return suspended;
    }

    if (existing.status !== 'SUSPENDED') {
      throw new SubscriptionDomainError(
        'INVALID_SUBSCRIPTION_STATE',
        `Only SUSPENDED subscriptions can be reactivated (current status: ${existing.status}).`,
      );
    }

    if (existing.expiresAt && existing.expiresAt <= effectiveNow) {
      await tx
        .update(organizationSubscriptions)
        .set({ status: 'EXPIRED', updatedAt: effectiveNow })
        .where(eq(organizationSubscriptions.id, existing.id));

      await tx
        .update(organizations)
        .set({ subscriptionStatus: 'expired', updatedAt: effectiveNow })
        .where(eq(organizations.id, existing.organizationId));

      throw new SubscriptionDomainError(
        'SUBSCRIPTION_EXPIRED',
        'Cannot reactivate an already expired subscription; organization must renew.',
      );
    }

    const [reactivated] = await tx
      .update(organizationSubscriptions)
      .set({
        status: 'ACTIVE',
        suspensionReason: null,
        updatedAt: effectiveNow,
      })
      .where(eq(organizationSubscriptions.id, existing.id))
      .returning();

    const [plan] = await tx
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, existing.planId))
      .limit(1);

    await tx
      .update(organizations)
      .set({
        subscriptionStatus: 'verified_active',
        seatLimit: plan?.maxUsers ?? 10,
        updatedAt: effectiveNow,
      })
      .where(eq(organizations.id, existing.organizationId));

    await writeSubscriptionAudit(tx as unknown as typeof db, {
      organizationId: existing.organizationId,
      subscriptionId: existing.id,
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'subscription.reactivated',
      previousStatus: 'SUSPENDED',
      newStatus: 'ACTIVE',
      details: { reason: input.reason ?? null },
      requestId: input.requestId,
      createdAt: effectiveNow,
    });

    return reactivated;
  });

  await recordOrganizationAuditEvent({
    organizationId: updatedRow.organizationId,
    actorUserId: input.actorUserId,
    actorRole: 'super_admin',
    action:
      input.action === 'suspend'
        ? 'subscription.suspended'
        : 'subscription.reactivated',
    result: 'success',
    targetType: 'organization_subscription',
    targetId: String(updatedRow.id),
    details: { reason: input.reason ?? null },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.action === 'suspend') {
    await raiseSecurityAlert({
      alertCode: 'SUBSCRIPTION_SUSPENDED',
      severity: 'HIGH',
      category: 'tenant',
      organizationId: updatedRow.organizationId,
      title: 'Organization subscription suspended',
      message:
        input.reason?.trim() ||
        'Organization subscription was suspended by Super Admin review.',
      sourceRef: String(updatedRow.id),
      metadata: {
        subscriptionId: String(updatedRow.id),
        actorUserId: String(input.actorUserId),
      },
      dispatchEmail: true,
    }).catch(() => undefined);
  }

  return hydrateSubscriptionRow(updatedRow);
}

export async function getActiveSubscriptionForEnforcement(
  organizationId: number,
  now: Date = new Date(),
): Promise<{
  active: boolean;
  status: Module003SubscriptionStatus | 'NONE';
  subscription: OrganizationSubscriptionRecord | null;
}> {
  const [latest] = await db
    .select()
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.organizationId, organizationId))
    .orderBy(desc(organizationSubscriptions.createdAt))
    .limit(1);

  if (!latest) {
    return { active: false, status: 'NONE', subscription: null };
  }

  if (
    latest.status === 'ACTIVE' &&
    latest.expiresAt &&
    latest.expiresAt <= now
  ) {
    await expireDueSubscriptions(now);
    const [reloaded] = await db
      .select()
      .from(organizationSubscriptions)
      .where(eq(organizationSubscriptions.id, latest.id))
      .limit(1);
    const sub = reloaded ? await hydrateSubscriptionRow(reloaded) : null;
    return { active: false, status: 'EXPIRED', subscription: sub };
  }

  const hydrated = await hydrateSubscriptionRow(latest);
  return {
    active: hydrated.status === 'ACTIVE',
    status: hydrated.status,
    subscription: hydrated,
  };
}

export async function getOrganizationBillingOverview(input: {
  organizationId: number;
  providerMode: 'sandbox_development' | 'live';
  isLiveProviderConfigured: boolean;
}): Promise<OrganizationBillingOverview> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new SubscriptionDomainError(
      'ORG_NOT_FOUND',
      'Organization was not found.',
    );
  }

  // Prefer the latest ACTIVE subscription if present; otherwise latest subscription overall
  const orgSubs = await db
    .select()
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.organizationId, input.organizationId))
    .orderBy(desc(organizationSubscriptions.createdAt))
    .limit(20);

  const activeSubRow = orgSubs.find((s) => s.status === 'ACTIVE') ?? orgSubs[0] ?? null;
  const currentSubscription = activeSubRow
    ? await hydrateSubscriptionRow(activeSubRow)
    : null;

  const paymentRows = await db
    .select({
      payment: paymentTransactions,
      planName: subscriptionPlans.name,
    })
    .from(paymentTransactions)
    .innerJoin(
      subscriptionPlans,
      eq(paymentTransactions.planId, subscriptionPlans.id),
    )
    .where(eq(paymentTransactions.organizationId, input.organizationId))
    .orderBy(desc(paymentTransactions.createdAt))
    .limit(50);

  const payments = paymentRows.map(({ payment, planName }) =>
    mapPaymentRow(payment, {
      organizationName: org.name,
      organizationCode: org.code,
      planName,
    }),
  );

  let latestApproval: SubscriptionApprovalRecord | null = null;
  if (activeSubRow) {
    const [approvalRow] = await db
      .select()
      .from(subscriptionApprovals)
      .where(eq(subscriptionApprovals.subscriptionId, activeSubRow.id))
      .orderBy(desc(subscriptionApprovals.createdAt))
      .limit(1);
    if (approvalRow) {
      let decidedByEmail: string | null = null;
      if (approvalRow.decidedByUserId !== null) {
        const [decider] = await db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, approvalRow.decidedByUserId))
          .limit(1);
        decidedByEmail = decider?.email ?? null;
      }
      latestApproval = mapApprovalRow(approvalRow, decidedByEmail);
    }
  }

  const [memberCountRow] = await db
    .select({ total: count() })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.status, 'active'),
      ),
    );

  const plans = await listSubscriptionPlans({ includeInactive: false });

  const auditRows = await db
    .select({
      event: subscriptionAuditEvents,
      actorEmail: users.email,
    })
    .from(subscriptionAuditEvents)
    .leftJoin(users, eq(subscriptionAuditEvents.actorUserId, users.id))
    .where(eq(subscriptionAuditEvents.organizationId, input.organizationId))
    .orderBy(desc(subscriptionAuditEvents.createdAt))
    .limit(30);

  const auditHistory: SubscriptionAuditEventRecord[] = auditRows.map(
    ({ event, actorEmail }) => ({
      id: String(event.id),
      organizationId: String(event.organizationId),
      subscriptionId: event.subscriptionId ? String(event.subscriptionId) : null,
      paymentTransactionId: event.paymentTransactionId
        ? String(event.paymentTransactionId)
        : null,
      actorUserId: event.actorUserId ? String(event.actorUserId) : null,
      actorEmail: actorEmail ?? null,
      actorRole: event.actorRole,
      action: event.action,
      previousStatus: event.previousStatus,
      newStatus: event.newStatus,
      details: event.details ?? {},
      requestId: event.requestId ?? undefined,
      createdAt: event.createdAt.toISOString(),
    }),
  );

  return {
    organizationId: String(org.id),
    organizationName: org.name,
    organizationCode: org.code,
    providerMode: input.providerMode,
    isLiveProviderConfigured: input.isLiveProviderConfigured,
    currentSubscription,
    latestPayment: payments[0] ?? null,
    latestApproval,
    activeUserCount: Number(memberCountRow?.total ?? 0),
    plans,
    payments,
    auditHistory,
  };
}

export async function getAdminBillingOverview(input: {
  providerMode: 'sandbox_development' | 'live';
  isLiveProviderConfigured: boolean;
  statusFilter?: string;
}): Promise<{
  providerMode: 'sandbox_development' | 'live';
  isLiveProviderConfigured: boolean;
  summary: {
    totalOrganizations: number;
    activePlans: number;
    pendingPayments: number;
    pendingApprovals: number;
    activeSubscriptions: number;
  };
  plans: SubscriptionPlanRecord[];
  subscriptions: OrganizationSubscriptionRecord[];
  payments: PaymentTransactionRecord[];
}> {
  const [totalOrgRow] = await db.select({ total: count() }).from(organizations);
  const [activePlanRow] = await db
    .select({ total: count() })
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.isActive, true));
  const [pendingPayRow] = await db
    .select({ total: count() })
    .from(paymentTransactions)
    .where(
      or(
        eq(paymentTransactions.status, 'PENDING'),
        eq(paymentTransactions.verificationStatus, 'UNVERIFIED'),
      ),
    );
  const [pendingApprovalRow] = await db
    .select({ total: count() })
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.status, 'PENDING_APPROVAL'));
  const [activeSubRow] = await db
    .select({ total: count() })
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.status, 'ACTIVE'));

  const plans = await listSubscriptionPlans({ includeInactive: true });

  const subRows = input.statusFilter
    ? await db
        .select()
        .from(organizationSubscriptions)
        .where(eq(organizationSubscriptions.status, input.statusFilter))
        .orderBy(desc(organizationSubscriptions.updatedAt))
        .limit(100)
    : await db
        .select()
        .from(organizationSubscriptions)
        .orderBy(desc(organizationSubscriptions.updatedAt))
        .limit(100);

  const subscriptions = await Promise.all(
    subRows.map((row) => hydrateSubscriptionRow(row)),
  );

  const paymentRows = await db
    .select({
      payment: paymentTransactions,
      orgName: organizations.name,
      orgCode: organizations.code,
      planName: subscriptionPlans.name,
    })
    .from(paymentTransactions)
    .innerJoin(
      organizations,
      eq(paymentTransactions.organizationId, organizations.id),
    )
    .innerJoin(
      subscriptionPlans,
      eq(paymentTransactions.planId, subscriptionPlans.id),
    )
    .orderBy(desc(paymentTransactions.createdAt))
    .limit(100);

  const payments = paymentRows.map(({ payment, orgName, orgCode, planName }) =>
    mapPaymentRow(payment, {
      organizationName: orgName,
      organizationCode: orgCode,
      planName,
    }),
  );

  return {
    providerMode: input.providerMode,
    isLiveProviderConfigured: input.isLiveProviderConfigured,
    summary: {
      totalOrganizations: Number(totalOrgRow?.total ?? 0),
      activePlans: Number(activePlanRow?.total ?? 0),
      pendingPayments: Number(pendingPayRow?.total ?? 0),
      pendingApprovals: Number(pendingApprovalRow?.total ?? 0),
      activeSubscriptions: Number(activeSubRow?.total ?? 0),
    },
    plans,
    subscriptions,
    payments,
  };
}

export async function getPaymentReceipt(input: {
  paymentId: number;
  scopedOrganizationId?: number;
}): Promise<PaymentReceipt | null> {
  const rows = await db
    .select({
      payment: paymentTransactions,
      org: organizations,
      plan: subscriptionPlans,
      sub: organizationSubscriptions,
    })
    .from(paymentTransactions)
    .innerJoin(
      organizations,
      eq(paymentTransactions.organizationId, organizations.id),
    )
    .innerJoin(
      subscriptionPlans,
      eq(paymentTransactions.planId, subscriptionPlans.id),
    )
    .innerJoin(
      organizationSubscriptions,
      eq(paymentTransactions.subscriptionId, organizationSubscriptions.id),
    )
    .where(eq(paymentTransactions.id, input.paymentId))
    .limit(1);

  const match = rows[0];
  if (!match) {
    return null;
  }

  if (
    input.scopedOrganizationId !== undefined &&
    match.payment.organizationId !== input.scopedOrganizationId
  ) {
    return null;
  }

  return {
    receiptNumber: `RCPT-${match.payment.paymentReference}`,
    paymentReference: match.payment.paymentReference,
    providerTransactionId: match.payment.providerTransactionId,
    providerCode: match.payment.providerCode,
    providerMode:
      match.payment.providerMode === 'live' ? 'live' : 'sandbox_development',
    organizationId: String(match.org.id),
    organizationName: match.org.name,
    organizationCode: match.org.code,
    planName: match.plan.name,
    planCode: match.plan.code,
    subscriptionId: String(match.sub.id),
    subscriptionStatus: normalizeSubscriptionStatus(match.sub.status),
    amountCents: match.payment.amountCents,
    currency: match.payment.currency,
    paymentStatus: normalizePaymentStatus(match.payment.status),
    verificationStatus: normalizeVerificationState(
      match.payment.verificationStatus,
    ),
    paidAt: match.payment.paidAt ? match.payment.paidAt.toISOString() : null,
    verifiedAt: match.payment.verifiedAt
      ? match.payment.verifiedAt.toISOString()
      : null,
    issuedAt: new Date().toISOString(),
  };
}

export async function getPaymentTransactionById(
  paymentId: number,
): Promise<PaymentTransactionRecord | null> {
  const [row] = await db
    .select()
    .from(paymentTransactions)
    .where(eq(paymentTransactions.id, paymentId))
    .limit(1);

  if (!row) {
    return null;
  }

  return mapPaymentRow(row);
}
