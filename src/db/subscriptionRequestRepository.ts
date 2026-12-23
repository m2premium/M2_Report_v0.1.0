import crypto from 'node:crypto';
import { and, desc, eq, ilike, inArray, notInArray, or } from 'drizzle-orm';
import { db } from './index.ts';
import { recordOrganizationAuditEvent } from './organizationRepository.ts';
import {
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  subscriptionRequests,
  users,
  workflowNotifications,
} from './schema.ts';
import {
  buildPaymentAccountSnapshot,
  getActivePaymentAccount,
} from './paymentAccountRepository.ts';
import {
  getOrganizationBillingOverview,
  listOfficialTierCatalog,
  resolveOfficialPlanByTierAndDuration,
} from './subscriptionRepository.ts';
import { evaluateOrganizationOnboardingState } from '../server/services/onboardingSubscriptionService.ts';
import type { BillingCurrency } from '../shared/config/currency.ts';
import {
  OFFICIAL_GRACE_PERIOD_DAYS,
  addCalendarDaysUtc,
  addCalendarMonthsUtc,
  getDefaultUserLimitForSlot,
  getOfficialPlanName,
  isOfficialTierCode,
  isValidTierDurationCombination,
  mapTierCodeToLegacyTier,
  type OfficialDurationMonths,
  type OfficialTierCode,
} from '../shared/config/subscriptionTiers.ts';
import type {
  RequestPaymentVerificationStatus,
  SubscriptionRequestPrefill,
  SubscriptionRequestRecord,
  SubscriptionRequestStatus,
  SubscriptionRequestType,
} from '../shared/types/subscriptionRequest.ts';

export type SubscriptionRequestErrorCode =
  | 'REQUEST_NOT_FOUND'
  | 'ORG_NOT_FOUND'
  | 'INVALID_TIER_DURATION'
  | 'INVALID_REQUEST_STATE'
  | 'PAYMENT_NOT_VERIFIED'
  | 'RECEIPT_REQUIRED'
  | 'CONFIRMATION_REQUIRED'
  | 'PLAN_NOT_CONFIGURED'
  | 'PAYMENT_ACCOUNT_NOT_CONFIGURED';

export class SubscriptionRequestDomainError extends Error {
  readonly code: SubscriptionRequestErrorCode;
  constructor(code: SubscriptionRequestErrorCode, message: string) {
    super(message);
    this.name = 'SubscriptionRequestDomainError';
    this.code = code;
  }
}

export function generateSubscriptionRequestReference(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `M2-SUBREQ-${y}${m}${d}-${suffix}`;
}

export function generatePaymentReference(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `M2-PAY-${y}${m}${d}-${suffix}`;
}

async function resolveUserMetaMap(ids: Array<number | null | undefined>) {
  const uniqueIds = Array.from(
    new Set(ids.filter((v): v is number => typeof v === 'number' && v > 0)),
  );
  if (uniqueIds.length === 0) {
    return new Map<number, { displayName: string | null; email: string }>();
  }
  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
    })
    .from(users)
    .where(inArray(users.id, uniqueIds));

  return new Map(
    rows.map((r) => [r.id, { displayName: r.displayName, email: r.email }]),
  );
}

function mapRequestRow(
  row: typeof subscriptionRequests.$inferSelect,
  userMap: Map<number, { displayName: string | null; email: string }>,
  orgMetaMap?: Map<
    number,
    {
      organizationCreatedAt: Date | null;
      subscriptionCompletionDeadline: Date | null;
      onboardingSubscriptionStatus: string;
    }
  >,
): SubscriptionRequestRecord {
  const reqUser = userMap.get(row.requestedByUserId);
  const verifUser = row.paymentVerifiedByUserId
    ? userMap.get(row.paymentVerifiedByUserId)
    : undefined;
  const revUser = row.reviewedByUserId
    ? userMap.get(row.reviewedByUserId)
    : undefined;
  const orgMeta = orgMetaMap?.get(row.organizationId);

  return {
    id: String(row.id),
    requestReference: row.requestReference,
    paymentReference: row.paymentReference ?? null,
    organizationId: String(row.organizationId),
    requestedByUserId: String(row.requestedByUserId),
    requestedByName: reqUser?.displayName ?? null,
    requestedByEmail: reqUser?.email ?? null,
    requestType: row.requestType as SubscriptionRequestType,
    status: row.status as SubscriptionRequestStatus,

    organizationName: row.organizationName,
    organizationEmail: row.organizationEmail,
    organizationUid: row.organizationUid,
    organizationPhone: row.organizationPhone,

    currentSubscriptionId: row.currentSubscriptionId
      ? String(row.currentSubscriptionId)
      : null,
    currentPlanName: row.currentPlanName,
    currentTierCode: isOfficialTierCode(row.currentTierCode ?? '')
      ? (row.currentTierCode as OfficialTierCode)
      : null,
    currentDurationMonths: row.currentDurationMonths,
    currentMaxUsers: row.currentMaxUsers,
    currentStartsAt: row.currentStartsAt ? row.currentStartsAt.toISOString() : null,
    currentExpiresAt: row.currentExpiresAt ? row.currentExpiresAt.toISOString() : null,

    requestedTierCode: row.requestedTierCode as OfficialTierCode,
    requestedDurationMonths: row.requestedDurationMonths as OfficialDurationMonths,
    requestedPlanId: row.requestedPlanId ? String(row.requestedPlanId) : null,
    requestedPlanName: row.requestedPlanName,
    requestedMaxUsers: row.requestedMaxUsers,
    configuredPriceCents: row.configuredPriceCents,
    configuredCurrency:
      row.configuredCurrency === 'USD'
        ? 'USD'
        : row.configuredCurrency === 'NGN'
          ? 'NGN'
          : null,

    amountPaidCents: row.amountPaidCents,
    currency: row.currency === 'USD' ? 'USD' : 'NGN',
    bankTransactionReference: row.bankTransactionReference,
    paymentDate: row.paymentDate.toISOString(),
    paymentAccountId: row.paymentAccountId ? String(row.paymentAccountId) : null,
    paymentAccountSnapshot: row.paymentAccountSnapshot ?? null,
    receiptFileId: row.receiptFileId ? String(row.receiptFileId) : null,
    receiptFileName: row.receiptFileName,
    receiptMimeType: row.receiptMimeType,
    receiptSizeBytes: row.receiptSizeBytes,
    receiptSha256: row.receiptSha256,

    termsAccepted: row.termsAccepted,
    accuracyDeclared: row.accuracyDeclared,
    notes: row.notes,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,

    paymentVerificationStatus:
      row.paymentVerificationStatus as RequestPaymentVerificationStatus,
    paymentVerifiedByUserId: row.paymentVerifiedByUserId
      ? String(row.paymentVerifiedByUserId)
      : null,
    paymentVerifiedByEmail: verifUser?.email ?? null,
    paymentVerifiedAt: row.paymentVerifiedAt
      ? row.paymentVerifiedAt.toISOString()
      : null,
    paymentVerificationNotes: row.paymentVerificationNotes,

    reviewedByUserId: row.reviewedByUserId ? String(row.reviewedByUserId) : null,
    reviewedByEmail: revUser?.email ?? null,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    rejectionReason: row.rejectionReason,
    approvedSubscriptionId: row.approvedSubscriptionId
      ? String(row.approvedSubscriptionId)
      : null,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,

    organizationRegistrationDate: orgMeta?.organizationCreatedAt
      ? orgMeta.organizationCreatedAt.toISOString()
      : null,
    organizationSubscriptionDeadline: orgMeta?.subscriptionCompletionDeadline
      ? orgMeta.subscriptionCompletionDeadline.toISOString()
      : null,
    organizationOnboardingStatus: (orgMeta?.onboardingSubscriptionStatus ??
      null) as SubscriptionRequestRecord['organizationOnboardingStatus'],

    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function resolveOrgMetaMap(orgIds: number[]) {
  const unique = Array.from(new Set(orgIds.filter((id) => id > 0)));
  if (unique.length === 0) {
    return new Map<
      number,
      {
        organizationCreatedAt: Date | null;
        subscriptionCompletionDeadline: Date | null;
        onboardingSubscriptionStatus: string;
      }
    >();
  }
  const rows = await db
    .select({
      id: organizations.id,
      organizationCreatedAt: organizations.organizationCreatedAt,
      subscriptionCompletionDeadline: organizations.subscriptionCompletionDeadline,
      onboardingSubscriptionStatus: organizations.onboardingSubscriptionStatus,
    })
    .from(organizations)
    .where(inArray(organizations.id, unique));
  return new Map(
    rows.map((r) => [
      r.id,
      {
        organizationCreatedAt: r.organizationCreatedAt,
        subscriptionCompletionDeadline: r.subscriptionCompletionDeadline,
        onboardingSubscriptionStatus: r.onboardingSubscriptionStatus,
      },
    ]),
  );
}

async function notifySuperAdmins(input: {
  organizationId: number;
  requestId: number;
  requestReference: string;
  title: string;
  message: string;
  eventType: string;
}) {
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.platformRole, 'super_admin'), eq(users.accountStatus, 'active')));

  for (const admin of admins) {
    await db
      .insert(workflowNotifications)
      .values({
        organizationId: input.organizationId,
        recipientUserId: admin.id,
        category: 'subscription_request',
        referenceType: 'subscription_request',
        referenceId: String(input.requestId),
        targetView: 'billing',
        eventType: input.eventType,
        title: input.title,
        message: input.message,
        dedupeKey: `${input.eventType}:${input.requestId}:admin:${admin.id}:${Date.now()}`,
      })
      .catch(() => undefined);
  }
}

async function notifyOrganizationUser(input: {
  organizationId: number;
  recipientUserId: number;
  requestId: number;
  title: string;
  message: string;
  eventType: string;
}) {
  await db
    .insert(workflowNotifications)
    .values({
      organizationId: input.organizationId,
      recipientUserId: input.recipientUserId,
      category: 'subscription_request',
      referenceType: 'subscription_request',
      referenceId: String(input.requestId),
      targetView: 'chat',
      eventType: input.eventType,
      title: input.title,
      message: input.message,
      dedupeKey: `${input.eventType}:${input.requestId}:user:${input.recipientUserId}:${Date.now()}`,
    })
    .catch(() => undefined);
}

export async function getOrganizationRequestPrefill(
  organizationId: number,
): Promise<SubscriptionRequestPrefill> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);

  if (!org) {
    throw new SubscriptionRequestDomainError(
      'ORG_NOT_FOUND',
      'Organization workspace was not found.',
    );
  }

  const [billing, tiers, activePaymentAccount, onboarding] = await Promise.all([
    getOrganizationBillingOverview({
      organizationId,
      providerMode: 'sandbox_development',
      isLiveProviderConfigured: false,
    }),
    listOfficialTierCatalog(),
    getActivePaymentAccount(),
    evaluateOrganizationOnboardingState(organizationId),
  ]);

  const cur = billing.currentSubscription;
  return {
    organization: {
      id: String(org.id),
      name: org.name,
      email: org.contactEmail ?? '',
      orgUid: org.orgUid ?? org.code,
      phone: org.contactPhone ?? null,
      subscriptionStatus: org.subscriptionStatus,
      registrationDate: (org.organizationCreatedAt ?? org.registeredAt).toISOString(),
    },
    currentSubscription: cur
      ? {
          id: cur.id,
          planName: cur.planName,
          tierCode: cur.tierCode ?? null,
          durationMonths: cur.durationMonths ?? null,
          approvedMaxUsers: cur.approvedMaxUsers ?? cur.maxUsers,
          paidStartsAt: cur.paidStartsAt ?? cur.startsAt,
          paidExpiresAt: cur.paidExpiresAt ?? cur.expiresAt,
          graceExpiresAt: cur.graceExpiresAt ?? null,
          gracePeriodDays: cur.gracePeriodDays ?? OFFICIAL_GRACE_PERIOD_DAYS,
          inGracePeriod: Boolean(cur.inGracePeriod),
          graceDaysRemaining: cur.graceDaysRemaining ?? 0,
          displayStatus: cur.displayStatus ?? cur.status,
        }
      : null,
    activePaymentAccount,
    onboarding,
    tiers,
    supportedCurrencies: ['NGN', 'USD'],
  };
}

export async function createSubscriptionRequestRecord(input: {
  organizationId: number;
  requestedByUserId: number;
  actorRole: string;
  requestType: SubscriptionRequestType;
  requestedTierCode: string;
  requestedDurationMonths: number;
  organizationPhone?: string | null;
  organizationEmail?: string | null;
  amountPaidCents: number;
  currency: BillingCurrency;
  bankTransactionReference: string;
  paymentDate: Date;
  termsAccepted: boolean;
  accuracyDeclared: boolean;
  notes?: string | null;
  submitNow?: boolean;
  requestId?: string;
}): Promise<SubscriptionRequestRecord> {
  if (!isOfficialTierCode(input.requestedTierCode)) {
    throw new SubscriptionRequestDomainError(
      'INVALID_TIER_DURATION',
      'Invalid subscription tier selected.',
    );
  }
  if (
    !isValidTierDurationCombination(
      input.requestedTierCode,
      input.requestedDurationMonths,
    )
  ) {
    throw new SubscriptionRequestDomainError(
      'INVALID_TIER_DURATION',
      'Invalid duration for the selected subscription tier.',
    );
  }

  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!org) {
    throw new SubscriptionRequestDomainError(
      'ORG_NOT_FOUND',
      'Organization workspace was not found.',
    );
  }

  const billing = await getOrganizationBillingOverview({
    organizationId: input.organizationId,
    providerMode: 'sandbox_development',
    isLiveProviderConfigured: false,
  });
  const currentSub = billing.currentSubscription;
  const officialPlan = await resolveOfficialPlanByTierAndDuration(
    input.requestedTierCode,
    input.requestedDurationMonths,
  ).catch(() => null);

  const requestedMaxUsers =
    officialPlan?.maxUsers ??
    getDefaultUserLimitForSlot(
      input.requestedTierCode,
      input.requestedDurationMonths,
    );
  const requestedPlanName =
    officialPlan?.name ??
    getOfficialPlanName(input.requestedTierCode, input.requestedDurationMonths);

  const activePaymentAccount = await getActivePaymentAccount();
  if (!activePaymentAccount) {
    throw new SubscriptionRequestDomainError(
      'PAYMENT_ACCOUNT_NOT_CONFIGURED',
      'No active Super Admin bank payment account is configured yet. Please contact M2 Report support before submitting payment.',
    );
  }

  const now = new Date();
  const status: SubscriptionRequestStatus = input.submitNow
    ? 'SUBMITTED'
    : 'DRAFT';
  const requestReference = generateSubscriptionRequestReference(now);
  const paymentReference = generatePaymentReference(now);
  const paymentAccountSnapshot = buildPaymentAccountSnapshot(
    activePaymentAccount,
    now,
  );

  // Never trust client-supplied organizationUid or organizationName — always read from DB.
  const [inserted] = await db
    .insert(subscriptionRequests)
    .values({
      requestReference,
      paymentReference,
      organizationId: org.id,
      requestedByUserId: input.requestedByUserId,
      requestType: input.requestType,
      status,

      organizationName: org.name,
      organizationEmail: input.organizationEmail?.trim() || org.contactEmail || '',
      organizationUid: org.orgUid ?? org.code,
      organizationPhone: input.organizationPhone?.trim() || org.contactPhone || null,

      currentSubscriptionId: currentSub ? Number(currentSub.id) : null,
      currentPlanName: currentSub?.planName ?? null,
      currentTierCode: currentSub?.tierCode ?? null,
      currentDurationMonths: currentSub?.durationMonths ?? null,
      currentMaxUsers: currentSub
        ? currentSub.approvedMaxUsers ?? currentSub.maxUsers
        : null,
      currentStartsAt:
        currentSub?.paidStartsAt || currentSub?.startsAt
          ? new Date((currentSub.paidStartsAt ?? currentSub.startsAt)!)
          : null,
      currentExpiresAt:
        currentSub?.paidExpiresAt || currentSub?.expiresAt
          ? new Date((currentSub.paidExpiresAt ?? currentSub.expiresAt)!)
          : null,

      requestedTierCode: input.requestedTierCode,
      requestedDurationMonths: input.requestedDurationMonths,
      requestedPlanId: officialPlan ? Number(officialPlan.id) : null,
      requestedPlanName,
      requestedMaxUsers,
      configuredPriceCents: officialPlan?.priceCents ?? null,
      configuredCurrency: officialPlan?.currency ?? null,

      amountPaidCents: input.amountPaidCents,
      currency: input.currency,
      bankTransactionReference: input.bankTransactionReference.trim(),
      paymentDate: input.paymentDate,
      paymentAccountId: Number(activePaymentAccount.id),
      paymentAccountSnapshot,

      termsAccepted: Boolean(input.termsAccepted),
      accuracyDeclared: Boolean(input.accuracyDeclared),
      notes: input.notes?.trim() || null,
      submittedAt: input.submitNow ? now : null,
      paymentVerificationStatus: 'PENDING',
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: org.id,
    actorUserId: input.requestedByUserId,
    actorRole: input.actorRole,
    action: input.submitNow
      ? 'subscription_request.submitted'
      : 'subscription_request.created',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(inserted.id),
    details: {
      requestReference: inserted.requestReference,
      requestType: inserted.requestType,
      requestedPlanName: inserted.requestedPlanName,
      requestedDurationMonths: inserted.requestedDurationMonths,
      amountPaidCents: inserted.amountPaidCents,
      currency: inserted.currency,
      bankTransactionReference: inserted.bankTransactionReference,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.submitNow) {
    await notifySuperAdmins({
      organizationId: org.id,
      requestId: inserted.id,
      requestReference: inserted.requestReference,
      eventType: 'subscription_request.submitted',
      title: `New ${inserted.requestType === 'CHANGE_PLAN' ? 'Plan Change' : 'Renewal'} Request (${inserted.requestReference})`,
      message: `${org.name} (${org.orgUid ?? org.code}) submitted a manual subscription request for ${inserted.requestedPlanName}. Manual bank payment verification is required.`,
    });
    await notifyOrganizationUser({
      organizationId: org.id,
      recipientUserId: input.requestedByUserId,
      requestId: inserted.id,
      eventType: 'subscription_request.submitted',
      title: `Subscription Request Submitted (${inserted.requestReference})`,
      message: `Your ${inserted.requestType === 'CHANGE_PLAN' ? 'plan change' : 'renewal'} request for ${inserted.requestedPlanName} was sent to Super Admin for manual payment verification.`,
    });
  }

  const userMap = await resolveUserMetaMap([inserted.requestedByUserId]);
  return mapRequestRow(inserted, userMap);
}

export async function updateDraftSubscriptionRequest(input: {
  requestId: number;
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  patch: {
    requestType?: SubscriptionRequestType;
    requestedTierCode?: string;
    requestedDurationMonths?: number;
    organizationPhone?: string | null;
    organizationEmail?: string | null;
    amountPaidCents?: number;
    currency?: BillingCurrency;
    bankTransactionReference?: string;
    paymentDate?: Date;
    termsAccepted?: boolean;
    accuracyDeclared?: boolean;
    notes?: string | null;
  };
  auditRequestId?: string;
}): Promise<SubscriptionRequestRecord> {
  const [existing] = await db
    .select()
    .from(subscriptionRequests)
    .where(
      and(
        eq(subscriptionRequests.id, input.requestId),
        eq(subscriptionRequests.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new SubscriptionRequestDomainError(
      'REQUEST_NOT_FOUND',
      'Subscription request was not found for this organization.',
    );
  }
  if (existing.status !== 'DRAFT') {
    throw new SubscriptionRequestDomainError(
      'INVALID_REQUEST_STATE',
      'Only draft requests can be edited before submission.',
    );
  }

  const nextTier = input.patch.requestedTierCode ?? existing.requestedTierCode;
  const nextMonths =
    input.patch.requestedDurationMonths ?? existing.requestedDurationMonths;
  if (
    !isOfficialTierCode(nextTier) ||
    !isValidTierDurationCombination(nextTier, nextMonths)
  ) {
    throw new SubscriptionRequestDomainError(
      'INVALID_TIER_DURATION',
      'Invalid tier and duration combination.',
    );
  }

  const officialPlan = await resolveOfficialPlanByTierAndDuration(
    nextTier,
    nextMonths,
  ).catch(() => null);

  const [updated] = await db
    .update(subscriptionRequests)
    .set({
      requestType: input.patch.requestType ?? existing.requestType,
      requestedTierCode: nextTier,
      requestedDurationMonths: nextMonths,
      requestedPlanId: officialPlan ? Number(officialPlan.id) : null,
      requestedPlanName:
        officialPlan?.name ?? getOfficialPlanName(nextTier, nextMonths),
      requestedMaxUsers:
        officialPlan?.maxUsers ?? getDefaultUserLimitForSlot(nextTier, nextMonths),
      configuredPriceCents: officialPlan?.priceCents ?? null,
      configuredCurrency: officialPlan?.currency ?? null,
      organizationPhone:
        input.patch.organizationPhone !== undefined
          ? input.patch.organizationPhone?.trim() || null
          : existing.organizationPhone,
      organizationEmail:
        input.patch.organizationEmail !== undefined
          ? input.patch.organizationEmail?.trim() || existing.organizationEmail
          : existing.organizationEmail,
      amountPaidCents: input.patch.amountPaidCents ?? existing.amountPaidCents,
      currency: input.patch.currency ?? existing.currency,
      bankTransactionReference:
        input.patch.bankTransactionReference?.trim() ??
        existing.bankTransactionReference,
      paymentDate: input.patch.paymentDate ?? existing.paymentDate,
      termsAccepted:
        input.patch.termsAccepted !== undefined
          ? input.patch.termsAccepted
          : existing.termsAccepted,
      accuracyDeclared:
        input.patch.accuracyDeclared !== undefined
          ? input.patch.accuracyDeclared
          : existing.accuracyDeclared,
      notes:
        input.patch.notes !== undefined
          ? input.patch.notes?.trim() || null
          : existing.notes,
      updatedAt: new Date(),
    })
    .where(eq(subscriptionRequests.id, existing.id))
    .returning();

  const userMap = await resolveUserMetaMap([updated.requestedByUserId]);
  return mapRequestRow(updated, userMap);
}

export async function attachReceiptMetadataToRequest(input: {
  requestId: number;
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  fileId: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  auditRequestId?: string;
}): Promise<SubscriptionRequestRecord> {
  const [existing] = await db
    .select()
    .from(subscriptionRequests)
    .where(
      and(
        eq(subscriptionRequests.id, input.requestId),
        eq(subscriptionRequests.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new SubscriptionRequestDomainError(
      'REQUEST_NOT_FOUND',
      'Subscription request was not found for this organization.',
    );
  }
  if (
    existing.status === 'COMPLETED' ||
    existing.status === 'APPROVED' ||
    existing.status === 'REJECTED'
  ) {
    throw new SubscriptionRequestDomainError(
      'INVALID_REQUEST_STATE',
      'Receipts cannot be modified on finalized requests.',
    );
  }

  const [updated] = await db
    .update(subscriptionRequests)
    .set({
      receiptFileId: input.fileId,
      receiptFileName: input.fileName,
      receiptMimeType: input.mimeType,
      receiptSizeBytes: input.sizeBytes,
      receiptSha256: input.sha256,
      updatedAt: new Date(),
    })
    .where(eq(subscriptionRequests.id, existing.id))
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'subscription_request.receipt_uploaded',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(existing.id),
    details: {
      requestReference: existing.requestReference,
      receiptFileId: input.fileId,
      receiptFileName: input.fileName,
      receiptMimeType: input.mimeType,
      receiptSizeBytes: input.sizeBytes,
    },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  const userMap = await resolveUserMetaMap([
    updated.requestedByUserId,
    updated.paymentVerifiedByUserId,
    updated.reviewedByUserId,
  ]);
  return mapRequestRow(updated, userMap);
}

export async function submitDraftSubscriptionRequest(input: {
  requestId: number;
  organizationId: number;
  actorUserId: number;
  actorRole: string;
  termsAccepted: boolean;
  accuracyDeclared: boolean;
  auditRequestId?: string;
}): Promise<SubscriptionRequestRecord> {
  const [existing] = await db
    .select()
    .from(subscriptionRequests)
    .where(
      and(
        eq(subscriptionRequests.id, input.requestId),
        eq(subscriptionRequests.organizationId, input.organizationId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new SubscriptionRequestDomainError(
      'REQUEST_NOT_FOUND',
      'Subscription request was not found for this organization.',
    );
  }
  if (existing.status !== 'DRAFT') {
    throw new SubscriptionRequestDomainError(
      'INVALID_REQUEST_STATE',
      'This request has already been submitted.',
    );
  }
  if (!input.termsAccepted || !input.accuracyDeclared) {
    throw new SubscriptionRequestDomainError(
      'CONFIRMATION_REQUIRED',
      'You must accept the Terms & Conditions and declare payment accuracy before submitting.',
    );
  }

  // Preserve existing payment account snapshot if already captured on draft creation.
  // If none exists yet, require an active payment account configuration.
  let nextAccountId = existing.paymentAccountId;
  let nextSnapshot = existing.paymentAccountSnapshot;
  if (!nextSnapshot) {
    const activeAcct = await getActivePaymentAccount();
    if (!activeAcct) {
      throw new SubscriptionRequestDomainError(
        'PAYMENT_ACCOUNT_NOT_CONFIGURED',
        'No active Super Admin bank payment account is configured yet. Please wait for configuration before submitting.',
      );
    }
    nextAccountId = Number(activeAcct.id);
    nextSnapshot = buildPaymentAccountSnapshot(activeAcct, new Date());
  }

  const now = new Date();
  const [updated] = await db
    .update(subscriptionRequests)
    .set({
      status: 'SUBMITTED',
      termsAccepted: true,
      accuracyDeclared: true,
      paymentAccountId: nextAccountId,
      paymentAccountSnapshot: nextSnapshot,
      submittedAt: now,
      updatedAt: now,
    })
    .where(eq(subscriptionRequests.id, existing.id))
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: updated.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'subscription_request.submitted',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(updated.id),
    details: {
      requestReference: updated.requestReference,
      requestType: updated.requestType,
      requestedPlanName: updated.requestedPlanName,
      amountPaidCents: updated.amountPaidCents,
      currency: updated.currency,
      bankTransactionReference: updated.bankTransactionReference,
      receiptFileId: updated.receiptFileId,
    },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  await notifySuperAdmins({
    organizationId: updated.organizationId,
    requestId: updated.id,
    requestReference: updated.requestReference,
    eventType: 'subscription_request.submitted',
    title: `New ${updated.requestType === 'CHANGE_PLAN' ? 'Plan Change' : 'Renewal'} Request (${updated.requestReference})`,
    message: `${updated.organizationName} (${updated.organizationUid}) submitted a manual payment request for ${updated.requestedPlanName}. Independent payment verification is required.`,
  });
  await notifyOrganizationUser({
    organizationId: updated.organizationId,
    recipientUserId: updated.requestedByUserId,
    requestId: updated.id,
    eventType: 'subscription_request.submitted',
    title: `Subscription Request Submitted (${updated.requestReference})`,
    message: `Your ${updated.requestType === 'CHANGE_PLAN' ? 'plan change' : 'renewal'} request for ${updated.requestedPlanName} is now in the Super Admin review queue.`,
  });

  const userMap = await resolveUserMetaMap([updated.requestedByUserId]);
  return mapRequestRow(updated, userMap);
}

export async function listOrgSubscriptionRequests(
  organizationId: number,
): Promise<SubscriptionRequestRecord[]> {
  const rows = await db
    .select()
    .from(subscriptionRequests)
    .where(eq(subscriptionRequests.organizationId, organizationId))
    .orderBy(desc(subscriptionRequests.createdAt));

  const userMap = await resolveUserMetaMap(
    rows.flatMap((r) => [
      r.requestedByUserId,
      r.paymentVerifiedByUserId,
      r.reviewedByUserId,
    ]),
  );
  return rows.map((r) => mapRequestRow(r, userMap));
}

export interface DuplicatePaymentWarningEntry {
  duplicateReferenceWarning: boolean;
  duplicateReceiptWarning: boolean;
  matchingReferenceRefs: string[];
  matchingReceiptRefs: string[];
}

export async function getSubscriptionRequestDuplicateMap(): Promise<
  Map<number, DuplicatePaymentWarningEntry>
> {
  const candidates = await db
    .select({
      id: subscriptionRequests.id,
      requestReference: subscriptionRequests.requestReference,
      bankTransactionReference: subscriptionRequests.bankTransactionReference,
      receiptSha256: subscriptionRequests.receiptSha256,
    })
    .from(subscriptionRequests)
    .where(notInArray(subscriptionRequests.status, ['DRAFT', 'REJECTED']));

  const refBuckets = new Map<string, Array<{ id: number; ref: string }>>();
  const shaBuckets = new Map<string, Array<{ id: number; ref: string }>>();

  for (const row of candidates) {
    const normRef = row.bankTransactionReference?.trim().toLowerCase();
    if (normRef) {
      const list = refBuckets.get(normRef) ?? [];
      list.push({ id: row.id, ref: row.requestReference });
      refBuckets.set(normRef, list);
    }
    const normSha = row.receiptSha256?.trim().toLowerCase();
    if (normSha) {
      const list = shaBuckets.get(normSha) ?? [];
      list.push({ id: row.id, ref: row.requestReference });
      shaBuckets.set(normSha, list);
    }
  }

  const warningMap = new Map<number, DuplicatePaymentWarningEntry>();
  for (const row of candidates) {
    const normRef = row.bankTransactionReference?.trim().toLowerCase();
    const normSha = row.receiptSha256?.trim().toLowerCase();

    const refMatches = normRef
      ? (refBuckets.get(normRef) ?? [])
          .filter((entry) => entry.id !== row.id)
          .map((entry) => entry.ref)
      : [];
    const shaMatches = normSha
      ? (shaBuckets.get(normSha) ?? [])
          .filter((entry) => entry.id !== row.id)
          .map((entry) => entry.ref)
      : [];

    if (refMatches.length > 0 || shaMatches.length > 0) {
      warningMap.set(row.id, {
        duplicateReferenceWarning: refMatches.length > 0,
        duplicateReceiptWarning: shaMatches.length > 0,
        matchingReferenceRefs: Array.from(new Set(refMatches)).slice(0, 5),
        matchingReceiptRefs: Array.from(new Set(shaMatches)).slice(0, 5),
      });
    }
  }

  return warningMap;
}

export async function listAdminSubscriptionRequests(filters?: {
  status?: string;
  requestType?: string;
  organizationId?: number;
  q?: string;
}): Promise<SubscriptionRequestRecord[]> {
  const conditions = [];
  if (filters?.status) {
    conditions.push(eq(subscriptionRequests.status, filters.status));
  }
  if (filters?.requestType) {
    conditions.push(eq(subscriptionRequests.requestType, filters.requestType));
  }
  if (filters?.organizationId) {
    conditions.push(eq(subscriptionRequests.organizationId, filters.organizationId));
  }
  if (filters?.q?.trim()) {
    const pattern = `%${filters.q.trim()}%`;
    conditions.push(
      or(
        ilike(subscriptionRequests.requestReference, pattern),
        ilike(subscriptionRequests.organizationName, pattern),
        ilike(subscriptionRequests.organizationUid, pattern),
        ilike(subscriptionRequests.bankTransactionReference, pattern),
      ),
    );
  }

  const rows =
    conditions.length > 0
      ? await db
          .select()
          .from(subscriptionRequests)
          .where(and(...conditions))
          .orderBy(desc(subscriptionRequests.submittedAt), desc(subscriptionRequests.createdAt))
      : await db
          .select()
          .from(subscriptionRequests)
          .orderBy(desc(subscriptionRequests.submittedAt), desc(subscriptionRequests.createdAt));

  const [userMap, orgMetaMap, duplicateMap] = await Promise.all([
    resolveUserMetaMap(
      rows.flatMap((r) => [
        r.requestedByUserId,
        r.paymentVerifiedByUserId,
        r.reviewedByUserId,
      ]),
    ),
    resolveOrgMetaMap(rows.map((r) => r.organizationId)),
    getSubscriptionRequestDuplicateMap(),
  ]);
  return rows.map((r) => {
    const base = mapRequestRow(r, userMap, orgMetaMap);
    const dup = duplicateMap.get(r.id);
    if (!dup) return base;
    return {
      ...base,
      duplicateReferenceWarning: dup.duplicateReferenceWarning,
      duplicateReceiptWarning: dup.duplicateReceiptWarning,
      matchingReferenceRefs: dup.matchingReferenceRefs,
      matchingReceiptRefs: dup.matchingReceiptRefs,
    };
  });
}

export async function getSubscriptionRequestById(
  requestId: number,
  expectedOrganizationId?: number,
): Promise<SubscriptionRequestRecord | null> {
  const whereClause = expectedOrganizationId
    ? and(
        eq(subscriptionRequests.id, requestId),
        eq(subscriptionRequests.organizationId, expectedOrganizationId),
      )
    : eq(subscriptionRequests.id, requestId);

  const [row] = await db
    .select()
    .from(subscriptionRequests)
    .where(whereClause)
    .limit(1);

  if (!row) return null;

  const [userMap, orgMetaMap] = await Promise.all([
    resolveUserMetaMap([
      row.requestedByUserId,
      row.paymentVerifiedByUserId,
      row.reviewedByUserId,
    ]),
    resolveOrgMetaMap([row.organizationId]),
  ]);
  return mapRequestRow(row, userMap, orgMetaMap);
}

export async function markSubscriptionRequestUnderReview(input: {
  requestId: number;
  reviewerUserId: number;
  reviewerRole: string;
  auditRequestId?: string;
}): Promise<SubscriptionRequestRecord> {
  const [existing] = await db
    .select()
    .from(subscriptionRequests)
    .where(eq(subscriptionRequests.id, input.requestId))
    .limit(1);

  if (!existing) {
    throw new SubscriptionRequestDomainError(
      'REQUEST_NOT_FOUND',
      'Subscription request was not found.',
    );
  }
  if (existing.status !== 'SUBMITTED') {
    throw new SubscriptionRequestDomainError(
      'INVALID_REQUEST_STATE',
      `Only SUBMITTED requests can enter review (current status: ${existing.status}).`,
    );
  }

  const now = new Date();
  const [updated] = await db
    .update(subscriptionRequests)
    .set({
      status: 'UNDER_REVIEW',
      reviewedByUserId: input.reviewerUserId,
      reviewedAt: now,
      updatedAt: now,
    })
    .where(eq(subscriptionRequests.id, existing.id))
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: updated.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'subscription_request.under_review',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(updated.id),
    details: { requestReference: updated.requestReference },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  await notifyOrganizationUser({
    organizationId: updated.organizationId,
    recipientUserId: updated.requestedByUserId,
    requestId: updated.id,
    eventType: 'subscription_request.under_review',
    title: `Request Under Review (${updated.requestReference})`,
    message: `Super Admin is now reviewing your ${updated.requestType === 'CHANGE_PLAN' ? 'plan change' : 'renewal'} request.`,
  });

  const userMap = await resolveUserMetaMap([
    updated.requestedByUserId,
    updated.reviewedByUserId,
  ]);
  return mapRequestRow(updated, userMap);
}

export async function verifySubscriptionRequestPayment(input: {
  requestId: number;
  reviewerUserId: number;
  reviewerRole: string;
  decision: 'VERIFIED' | 'REJECTED';
  notes: string;
  auditRequestId?: string;
}): Promise<SubscriptionRequestRecord> {
  const [existing] = await db
    .select()
    .from(subscriptionRequests)
    .where(eq(subscriptionRequests.id, input.requestId))
    .limit(1);

  if (!existing) {
    throw new SubscriptionRequestDomainError(
      'REQUEST_NOT_FOUND',
      'Subscription request was not found.',
    );
  }
  if (existing.status !== 'SUBMITTED' && existing.status !== 'UNDER_REVIEW') {
    throw new SubscriptionRequestDomainError(
      'INVALID_REQUEST_STATE',
      `Payment can only be verified on SUBMITTED or UNDER_REVIEW requests (current: ${existing.status}).`,
    );
  }

  const now = new Date();
  const nextStatus: SubscriptionRequestStatus =
    input.decision === 'VERIFIED' ? 'PAYMENT_VERIFIED' : 'REJECTED';

  const [updated] = await db
    .update(subscriptionRequests)
    .set({
      status: nextStatus,
      paymentVerificationStatus: input.decision,
      paymentVerifiedByUserId: input.reviewerUserId,
      paymentVerifiedAt: now,
      paymentVerificationNotes: input.notes.trim(),
      reviewedByUserId: input.reviewerUserId,
      reviewedAt: now,
      rejectionReason:
        input.decision === 'REJECTED' ? input.notes.trim() : null,
      updatedAt: now,
    })
    .where(eq(subscriptionRequests.id, existing.id))
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: updated.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action:
      input.decision === 'VERIFIED'
        ? 'subscription_request.payment_verified'
        : 'subscription_request.payment_rejected',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(updated.id),
    details: {
      requestReference: updated.requestReference,
      bankTransactionReference: updated.bankTransactionReference,
      amountPaidCents: updated.amountPaidCents,
      currency: updated.currency,
      decision: input.decision,
      notes: input.notes.trim(),
    },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  await notifyOrganizationUser({
    organizationId: updated.organizationId,
    recipientUserId: updated.requestedByUserId,
    requestId: updated.id,
    eventType:
      input.decision === 'VERIFIED'
        ? 'subscription_request.payment_verified'
        : 'subscription_request.payment_rejected',
    title:
      input.decision === 'VERIFIED'
        ? `Payment Verified (${updated.requestReference})`
        : `Payment Verification Rejected (${updated.requestReference})`,
    message:
      input.decision === 'VERIFIED'
        ? `Your bank payment (${updated.bankTransactionReference}) was manually verified by Super Admin. Activation will follow shortly.`
        : `Your bank payment (${updated.bankTransactionReference}) could not be verified: ${input.notes.trim()}`,
  });

  const userMap = await resolveUserMetaMap([
    updated.requestedByUserId,
    updated.paymentVerifiedByUserId,
    updated.reviewedByUserId,
  ]);
  return mapRequestRow(updated, userMap);
}

/**
 * Shared atomic helper to activate a manually verified renewal or plan change.
 * Preserves remaining paid time on active subscriptions, never stacks duplicate
 * grace periods, snapshots approvedMaxUsers, and writes payment + audit records.
 */
async function executeManualSubscriptionActivationTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: {
    organizationId: number;
    tierCode: OfficialTierCode;
    durationMonths: OfficialDurationMonths;
    amountPaidCents: number;
    currency: BillingCurrency;
    bankTransactionReference: string;
    paymentDate: Date;
    reviewerUserId: number;
    reviewerRole: string;
    actionType: 'SUBSCRIBE' | 'RENEWAL' | 'CHANGE_PLAN';
    reason?: string | null;
    overrideMaxUsers?: number;
    now: Date;
    auditRequestId?: string;
  },
) {
  const [org] = await tx
    .select()
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);
  if (!org) {
    throw new SubscriptionRequestDomainError(
      'ORG_NOT_FOUND',
      'Organization workspace was not found.',
    );
  }

  const officialPlan = await resolveOfficialPlanByTierAndDuration(
    input.tierCode,
    input.durationMonths,
  ).catch(() => null);
  if (!officialPlan) {
    throw new SubscriptionRequestDomainError(
      'PLAN_NOT_CONFIGURED',
      `${getOfficialPlanName(input.tierCode, input.durationMonths)} is not configured with a price yet.`,
    );
  }

  const [latestActive] = await tx
    .select()
    .from(organizationSubscriptions)
    .where(
      and(
        eq(organizationSubscriptions.organizationId, input.organizationId),
        eq(organizationSubscriptions.status, 'ACTIVE'),
      ),
    )
    .orderBy(desc(organizationSubscriptions.expiresAt))
    .limit(1);

  // Preserve remaining paid time if actively paid and not yet expired.
  // If expired or in grace period, start fresh from `now` without stacking duplicate grace days.
  const startsAt =
    input.actionType === 'RENEWAL' &&
    latestActive?.expiresAt &&
    latestActive.expiresAt.getTime() > input.now.getTime()
      ? latestActive.expiresAt
      : input.now;

  const expiresAt = addCalendarMonthsUtc(startsAt, input.durationMonths);
  const graceExpiresAt = addCalendarDaysUtc(expiresAt, OFFICIAL_GRACE_PERIOD_DAYS);
  const approvedMaxUsers =
    typeof input.overrideMaxUsers === 'number' && input.overrideMaxUsers > 0
      ? input.overrideMaxUsers
      : officialPlan.maxUsers;

  if (latestActive) {
    await tx
      .update(organizationSubscriptions)
      .set({
        status: 'EXPIRED',
        updatedAt: input.now,
      })
      .where(eq(organizationSubscriptions.id, latestActive.id));
  }

  const [newSub] = await tx
    .insert(organizationSubscriptions)
    .values({
      organizationId: input.organizationId,
      planId: Number(officialPlan.id),
      status: 'ACTIVE',
      startsAt,
      expiresAt,
      approvedMaxUsers,
      gracePeriodDays: OFFICIAL_GRACE_PERIOD_DAYS,
      graceExpiresAt,
      renewalOfSubscriptionId: latestActive ? latestActive.id : null,
      paymentVerifiedAt: input.now,
      autoApproveAt: null,
      approvedAt: input.now,
      approvedByUserId: input.reviewerUserId,
      approvalType: 'MANUAL',
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning();

  const paymentRef = `M2-BANK-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const [paymentTx] = await tx
    .insert(paymentTransactions)
    .values({
      organizationId: input.organizationId,
      subscriptionId: newSub.id,
      planId: Number(officialPlan.id),
      paymentReference: paymentRef,
      providerCode: 'manual_bank_transfer',
      providerMode: 'live',
      providerTransactionId: input.bankTransactionReference,
      amountCents: input.amountPaidCents,
      currency: input.currency,
      status: 'SUCCEEDED',
      verificationStatus: 'VERIFIED',
      idempotencyKey: `manual_${input.organizationId}_${input.bankTransactionReference}_${Date.now()}`,
      initiatedByUserId: input.reviewerUserId,
      paidAt: input.paymentDate,
      verifiedAt: input.now,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning();

  await tx.insert(subscriptionApprovals).values({
    subscriptionId: newSub.id,
    organizationId: input.organizationId,
    paymentTransactionId: paymentTx.id,
    decision: 'APPROVED',
    approvalType: 'MANUAL',
    decidedByUserId: input.reviewerUserId,
    reason:
      input.reason?.trim() ||
      `Manual bank payment verified (${input.bankTransactionReference})`,
    scheduledAutoApproveAt: null,
    decidedAt: input.now,
    createdAt: input.now,
  });

  await tx
    .update(organizations)
    .set({
      subscriptionStatus: 'verified_active',
      subscriptionTier: mapTierCodeToLegacyTier(input.tierCode),
      seatLimit: approvedMaxUsers,
      subscriptionReference: paymentRef,
      onboardingSubscriptionStatus: 'COMPLETED',
      updatedAt: input.now,
    })
    .where(eq(organizations.id, input.organizationId));

  await tx.insert(subscriptionAuditEvents).values({
    organizationId: input.organizationId,
    subscriptionId: newSub.id,
    paymentTransactionId: paymentTx.id,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'subscription.renewed',
    previousStatus: latestActive?.status ?? null,
    newStatus: 'ACTIVE',
    details: {
      actionType: input.actionType,
      previousSubscriptionId: latestActive?.id ?? null,
      previousExpiresAt: latestActive?.expiresAt?.toISOString() ?? null,
      newTierCode: input.tierCode,
      newDurationMonths: input.durationMonths,
      approvedMaxUsers,
      startsAt: startsAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      graceExpiresAt: graceExpiresAt.toISOString(),
      bankTransactionReference: input.bankTransactionReference,
      manualApproval: true,
    },
    requestId: input.auditRequestId ?? null,
    createdAt: input.now,
  });

  return { newSub, paymentTx, previousSub: latestActive ?? null, org };
}

export async function processSubscriptionRequestActivation(input: {
  requestId: number;
  expectedType: SubscriptionRequestType;
  reviewerUserId: number;
  reviewerRole: string;
  overrideTierCode?: string;
  overrideDurationMonths?: number;
  overrideMaxUsers?: number;
  reason?: string | null;
  auditRequestId?: string;
}): Promise<{
  request: SubscriptionRequestRecord;
  subscriptionId: string;
  startsAt: string;
  expiresAt: string;
  graceExpiresAt: string;
}> {
  const now = new Date();

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(subscriptionRequests)
      .where(eq(subscriptionRequests.id, input.requestId))
      .for('update')
      .limit(1);

    if (!existing) {
      throw new SubscriptionRequestDomainError(
        'REQUEST_NOT_FOUND',
        'Subscription request was not found.',
      );
    }
    if (
      existing.status === 'COMPLETED' ||
      existing.status === 'APPROVED'
    ) {
      throw new SubscriptionRequestDomainError(
        'INVALID_REQUEST_STATE',
        'This subscription request has already been processed and cannot be renewed twice.',
      );
    }
    if (existing.status === 'REJECTED') {
      throw new SubscriptionRequestDomainError(
        'INVALID_REQUEST_STATE',
        'Rejected requests cannot be activated.',
      );
    }
    if (
      existing.status !== 'PAYMENT_VERIFIED' ||
      existing.paymentVerificationStatus !== 'VERIFIED'
    ) {
      throw new SubscriptionRequestDomainError(
        'PAYMENT_NOT_VERIFIED',
        'Manual payment verification is required before activating or renewing this subscription.',
      );
    }

    const tierCode = (input.overrideTierCode ?? existing.requestedTierCode) as OfficialTierCode;
    const durationMonths = (input.overrideDurationMonths ??
      existing.requestedDurationMonths) as OfficialDurationMonths;

    if (
      !isOfficialTierCode(tierCode) ||
      !isValidTierDurationCombination(tierCode, durationMonths)
    ) {
      throw new SubscriptionRequestDomainError(
        'INVALID_TIER_DURATION',
        'Invalid subscription tier and duration combination.',
      );
    }

    const activation = await executeManualSubscriptionActivationTx(tx, {
      organizationId: existing.organizationId,
      tierCode,
      durationMonths,
      amountPaidCents: existing.amountPaidCents,
      currency: existing.currency === 'USD' ? 'USD' : 'NGN',
      bankTransactionReference: existing.bankTransactionReference,
      paymentDate: existing.paymentDate,
      reviewerUserId: input.reviewerUserId,
      reviewerRole: input.reviewerRole,
      actionType: input.expectedType,
      reason: input.reason ?? `Approved request ${existing.requestReference}`,
      overrideMaxUsers: input.overrideMaxUsers ?? existing.requestedMaxUsers,
      now,
      auditRequestId: input.auditRequestId,
    });

    const [updatedReq] = await tx
      .update(subscriptionRequests)
      .set({
        status: 'COMPLETED',
        reviewedByUserId: input.reviewerUserId,
        reviewedAt: now,
        approvedSubscriptionId: activation.newSub.id,
        approvedAt: now,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(subscriptionRequests.id, existing.id))
      .returning();

    return { updatedReq, activation };
  });

  const { updatedReq, activation } = result;
  await recordOrganizationAuditEvent({
    organizationId: updatedReq.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'subscription_request.completed',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(updatedReq.id),
    details: {
      requestReference: updatedReq.requestReference,
      actionType: input.expectedType,
      previousPlanName: updatedReq.currentPlanName,
      newPlanName: updatedReq.requestedPlanName,
      approvedSubscriptionId: activation.newSub.id,
      approvedMaxUsers: activation.newSub.approvedMaxUsers,
      startsAt: activation.newSub.startsAt?.toISOString() ?? null,
      expiresAt: activation.newSub.expiresAt?.toISOString() ?? null,
      graceExpiresAt: activation.newSub.graceExpiresAt?.toISOString() ?? null,
    },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  await notifyOrganizationUser({
    organizationId: updatedReq.organizationId,
    recipientUserId: updatedReq.requestedByUserId,
    requestId: updatedReq.id,
    eventType: 'subscription_request.completed',
    title: `${input.expectedType === 'CHANGE_PLAN' ? 'Plan Changed' : 'Subscription Renewed'} (${updatedReq.requestReference})`,
    message: `Your organization's ${input.expectedType === 'CHANGE_PLAN' ? 'plan change' : 'renewal'} to ${updatedReq.requestedPlanName} is now active until ${activation.newSub.expiresAt?.toISOString().slice(0, 10)}.`,
  });

  const userMap = await resolveUserMetaMap([
    updatedReq.requestedByUserId,
    updatedReq.paymentVerifiedByUserId,
    updatedReq.reviewedByUserId,
  ]);
  return {
    request: mapRequestRow(updatedReq, userMap),
    subscriptionId: String(activation.newSub.id),
    startsAt: activation.newSub.startsAt!.toISOString(),
    expiresAt: activation.newSub.expiresAt!.toISOString(),
    graceExpiresAt: activation.newSub.graceExpiresAt!.toISOString(),
  };
}

export async function rejectSubscriptionRequest(input: {
  requestId: number;
  reviewerUserId: number;
  reviewerRole: string;
  reason: string;
  auditRequestId?: string;
}): Promise<SubscriptionRequestRecord> {
  const [existing] = await db
    .select()
    .from(subscriptionRequests)
    .where(eq(subscriptionRequests.id, input.requestId))
    .limit(1);

  if (!existing) {
    throw new SubscriptionRequestDomainError(
      'REQUEST_NOT_FOUND',
      'Subscription request was not found.',
    );
  }
  if (existing.status === 'COMPLETED' || existing.status === 'APPROVED') {
    throw new SubscriptionRequestDomainError(
      'INVALID_REQUEST_STATE',
      'Completed requests cannot be rejected.',
    );
  }

  const now = new Date();
  const [updated] = await db
    .update(subscriptionRequests)
    .set({
      status: 'REJECTED',
      rejectionReason: input.reason.trim(),
      reviewedByUserId: input.reviewerUserId,
      reviewedAt: now,
      updatedAt: now,
    })
    .where(eq(subscriptionRequests.id, existing.id))
    .returning();

  await recordOrganizationAuditEvent({
    organizationId: updated.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'subscription_request.rejected',
    result: 'success',
    targetType: 'subscription_request',
    targetId: String(updated.id),
    details: {
      requestReference: updated.requestReference,
      reason: input.reason.trim(),
    },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  await notifyOrganizationUser({
    organizationId: updated.organizationId,
    recipientUserId: updated.requestedByUserId,
    requestId: updated.id,
    eventType: 'subscription_request.rejected',
    title: `Subscription Request Rejected (${updated.requestReference})`,
    message: `Your request for ${updated.requestedPlanName} was rejected: ${input.reason.trim()}`,
  });

  const userMap = await resolveUserMetaMap([
    updated.requestedByUserId,
    updated.paymentVerifiedByUserId,
    updated.reviewedByUserId,
  ]);
  return mapRequestRow(updated, userMap);
}

/**
 * Direct Super Admin action from Organization Registry:
 * Requires explicit confirmation AND verified bank payment reference.
 */
export async function executeDirectAdminSubscriptionAction(input: {
  organizationId: number;
  actionType: 'RENEWAL' | 'CHANGE_PLAN';
  tierCode: string;
  durationMonths: number;
  bankTransactionReference: string;
  amountPaidCents: number;
  currency: BillingCurrency;
  paymentDate?: Date;
  paymentVerified: boolean;
  confirmed: boolean;
  reason?: string | null;
  reviewerUserId: number;
  reviewerRole: string;
  auditRequestId?: string;
}) {
  if (!input.confirmed || !input.paymentVerified) {
    throw new SubscriptionRequestDomainError(
      'PAYMENT_NOT_VERIFIED',
      'Both manual payment verification and explicit confirmation are required.',
    );
  }
  if (
    !isOfficialTierCode(input.tierCode) ||
    !isValidTierDurationCombination(input.tierCode, input.durationMonths)
  ) {
    throw new SubscriptionRequestDomainError(
      'INVALID_TIER_DURATION',
      'Invalid subscription tier and duration combination.',
    );
  }

  const now = new Date();
  const activation = await db.transaction(async (tx) =>
    executeManualSubscriptionActivationTx(tx, {
      organizationId: input.organizationId,
      tierCode: input.tierCode as OfficialTierCode,
      durationMonths: input.durationMonths as OfficialDurationMonths,
      amountPaidCents: input.amountPaidCents,
      currency: input.currency,
      bankTransactionReference: input.bankTransactionReference.trim(),
      paymentDate: input.paymentDate ?? now,
      reviewerUserId: input.reviewerUserId,
      reviewerRole: input.reviewerRole,
      actionType: input.actionType,
      reason: input.reason ?? `Direct registry ${input.actionType.toLowerCase()}`,
      now,
      auditRequestId: input.auditRequestId,
    }),
  );

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.reviewerUserId,
    actorRole: input.reviewerRole,
    action: 'subscription.renewed',
    result: 'success',
    targetType: 'organization_subscription',
    targetId: String(activation.newSub.id),
    details: {
      source: 'organization_registry',
      actionType: input.actionType,
      tierCode: input.tierCode,
      durationMonths: input.durationMonths,
      approvedMaxUsers: activation.newSub.approvedMaxUsers,
      bankTransactionReference: input.bankTransactionReference.trim(),
      startsAt: activation.newSub.startsAt?.toISOString() ?? null,
      expiresAt: activation.newSub.expiresAt?.toISOString() ?? null,
      graceExpiresAt: activation.newSub.graceExpiresAt?.toISOString() ?? null,
    },
    requestId: input.auditRequestId,
  }).catch(() => undefined);

  return {
    subscriptionId: String(activation.newSub.id),
    paymentId: String(activation.paymentTx.id),
    paymentReference: activation.paymentTx.paymentReference,
    tierCode: input.tierCode,
    durationMonths: input.durationMonths,
    approvedMaxUsers: activation.newSub.approvedMaxUsers,
    startsAt: activation.newSub.startsAt!.toISOString(),
    expiresAt: activation.newSub.expiresAt!.toISOString(),
    graceExpiresAt: activation.newSub.graceExpiresAt!.toISOString(),
  };
}
