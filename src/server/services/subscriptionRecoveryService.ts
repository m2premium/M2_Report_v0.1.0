import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { getActivePaymentAccount } from '../../db/paymentAccountRepository.ts';
import {
  getActiveSubscriptionForEnforcement,
  listOfficialTierCatalog,
} from '../../db/subscriptionRepository.ts';
import {
  getSubscriptionRequestDuplicateMap,
  listOrgSubscriptionRequests,
} from '../../db/subscriptionRequestRepository.ts';
import {
  organizations,
  paymentTransactions,
  subscriptionRequests,
  users,
} from '../../db/schema.ts';
import { OFFICIAL_GRACE_PERIOD_DAYS } from '../../shared/config/subscriptionTiers.ts';
import type {
  AdminSubscriptionAnalytics,
  SubscriptionRecoveryBlockReason,
  SubscriptionRecoveryPortalStatus,
} from '../../shared/types/subscriptionRequest.ts';
import { NotFoundError } from '../errors/AppError.ts';
import { evaluateOrganizationOnboardingState } from './onboardingSubscriptionService.ts';

const PENDING_RECOVERY_STATUSES = new Set([
  'SUBMITTED',
  'UNDER_REVIEW',
  'PAYMENT_VERIFIED',
  'APPROVED',
]);

export async function getSubscriptionRecoveryPortalStatus(
  organizationId: number,
  now: Date = new Date(),
): Promise<SubscriptionRecoveryPortalStatus> {
  const [org] = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      orgUid: organizations.orgUid,
      code: organizations.code,
      contactEmail: organizations.contactEmail,
      contactPhone: organizations.contactPhone,
      status: organizations.status,
      organizationCreatedAt: organizations.organizationCreatedAt,
      registeredAt: organizations.registeredAt,
    })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);

  if (!org) {
    throw new NotFoundError('Organization workspace was not found.');
  }

  const [
    subCheck,
    onboarding,
    activePaymentAccount,
    tiers,
    requests,
    activeSuperAdmins,
  ] = await Promise.all([
    getActiveSubscriptionForEnforcement(organizationId, now),
    evaluateOrganizationOnboardingState(organizationId, now),
    getActivePaymentAccount(),
    listOfficialTierCatalog({ activeOnly: false }),
    listOrgSubscriptionRequests(organizationId),
    db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.platformRole, 'super_admin'),
          eq(users.accountStatus, 'active'),
        ),
      )
      .limit(1),
  ]);

  let isBlocked = false;
  let blockReason: SubscriptionRecoveryBlockReason = 'NONE';

  if (onboarding.isDashboardBlocked) {
    isBlocked = true;
    blockReason = 'ONBOARDING_INCOMPLETE';
  } else if (!subCheck.active) {
    if (subCheck.status === 'EXPIRED') {
      isBlocked = true;
      blockReason = 'SUBSCRIPTION_EXPIRED';
    } else if (subCheck.status === 'SUSPENDED') {
      isBlocked = true;
      blockReason = 'SUBSCRIPTION_SUSPENDED';
    } else if (
      subCheck.status === 'CANCELLED' ||
      subCheck.status === 'PAYMENT_FAILED'
    ) {
      isBlocked = true;
      blockReason = 'SUBSCRIPTION_EXPIRED';
    }
  }

  const sub = subCheck.subscription;
  const chatAvailable = activeSuperAdmins.length > 0;
  const fallbackEmail =
    process.env.SUBSCRIPTION_SUPPORT_EMAIL?.trim() ||
    activeSuperAdmins[0]?.email ||
    null;
  const fallbackPhone =
    process.env.SUBSCRIPTION_SUPPORT_PHONE?.trim() || null;
  const fallbackInstructions =
    activePaymentAccount?.paymentInstructions?.trim() ||
    'Contact platform support with your Organization UID and bank payment reference to verify your subscription.';

  const pendingRequestsCount = requests.filter((r) =>
    PENDING_RECOVERY_STATUSES.has(r.status),
  ).length;

  return {
    isBlocked,
    blockReason,
    organization: {
      id: String(org.id),
      name: org.name,
      orgUid: org.orgUid ?? org.code,
      code: org.code,
      email: org.contactEmail ?? '',
      phone: org.contactPhone ?? null,
      registrationDate: (org.organizationCreatedAt ?? org.registeredAt).toISOString(),
      organizationStatus: org.status,
    },
    subscription: sub
      ? {
          id: sub.id,
          planName: sub.planName,
          tierCode: sub.tierCode ?? null,
          durationMonths: sub.durationMonths ?? null,
          status: subCheck.status,
          displayStatus: sub.displayStatus ?? subCheck.effectiveAccessStatus,
          approvedMaxUsers: sub.approvedMaxUsers ?? sub.maxUsers,
          paidStartsAt: sub.paidStartsAt ?? sub.startsAt,
          paidExpiresAt: sub.paidExpiresAt ?? sub.expiresAt,
          graceExpiresAt: sub.graceExpiresAt ?? null,
          gracePeriodDays: sub.gracePeriodDays ?? OFFICIAL_GRACE_PERIOD_DAYS,
          inGracePeriod: Boolean(subCheck.inGracePeriod),
          graceDaysRemaining: subCheck.graceDaysRemaining ?? 0,
        }
      : null,
    onboarding,
    activePaymentAccount,
    supportFallback: {
      available: Boolean(fallbackEmail || fallbackPhone || fallbackInstructions),
      email: fallbackEmail,
      phone: fallbackPhone,
      instructions: fallbackInstructions,
    },
    chatAvailable,
    tiers,
    requestsCount: requests.length,
    pendingRequestsCount,
    latestRequest: requests[0] ?? null,
    lastCheckedAt: now.toISOString(),
  };
}

export async function getAdminSubscriptionAnalytics(
  now: Date = new Date(),
): Promise<AdminSubscriptionAnalytics> {
  const [revenueRows, orgRows, pendingReqRows, duplicateMap] = await Promise.all([
    db
      .select({
        currency: paymentTransactions.currency,
        totalCents: sql<string>`coalesce(sum(${paymentTransactions.amountCents}), 0)`,
        txCount: sql<string>`count(*)`,
      })
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.status, 'SUCCEEDED'),
          eq(paymentTransactions.verificationStatus, 'VERIFIED'),
        ),
      )
      .groupBy(paymentTransactions.currency),
    db
      .select({ id: organizations.id })
      .from(organizations)
      .where(isNull(organizations.deletedAt)),
    db
      .select({ id: subscriptionRequests.id })
      .from(subscriptionRequests)
      .where(
        inArray(subscriptionRequests.status, [
          'SUBMITTED',
          'UNDER_REVIEW',
          'PAYMENT_VERIFIED',
          'APPROVED',
        ]),
      ),
    getSubscriptionRequestDuplicateMap(),
  ]);

  let ngnCents = 0;
  let usdCents = 0;
  let verifiedPaymentsCount = 0;
  for (const row of revenueRows) {
    const cents = Number(row.totalCents) || 0;
    const count = Number(row.txCount) || 0;
    verifiedPaymentsCount += count;
    if (row.currency === 'NGN') {
      ngnCents += cents;
    } else if (row.currency === 'USD') {
      usdCents += cents;
    }
  }

  let activeOrganizationsCount = 0;
  let gracePeriodCount = 0;
  let expiredBlockedCount = 0;
  let onboardingPendingCount = 0;

  const orgStates = await Promise.all(
    orgRows.map(async (org) => {
      const [subCheck, onboarding] = await Promise.all([
        getActiveSubscriptionForEnforcement(org.id, now),
        evaluateOrganizationOnboardingState(org.id, now),
      ]);
      return { subCheck, onboarding };
    }),
  );

  for (const { subCheck, onboarding } of orgStates) {
    if (
      onboarding.applies &&
      (onboarding.phase === 'PHASE_A_INITIAL_10' ||
        onboarding.phase === 'PHASE_B_RESTRICTED_5')
    ) {
      onboardingPendingCount += 1;
    }

    if (onboarding.isDashboardBlocked) {
      expiredBlockedCount += 1;
    } else if (subCheck.inGracePeriod) {
      gracePeriodCount += 1;
    } else if (subCheck.active) {
      activeOrganizationsCount += 1;
    } else if (
      subCheck.status === 'EXPIRED' ||
      subCheck.status === 'SUSPENDED' ||
      subCheck.status === 'CANCELLED' ||
      subCheck.status === 'PAYMENT_FAILED'
    ) {
      expiredBlockedCount += 1;
    }
  }

  return {
    revenueByCurrency: {
      NGN: ngnCents,
      USD: usdCents,
    },
    verifiedPaymentsCount,
    activeOrganizationsCount,
    gracePeriodCount,
    expiredBlockedCount,
    onboardingPendingCount,
    pendingRequestsCount: pendingReqRows.length,
    duplicateFlaggedCount: duplicateMap.size,
    evaluatedAt: now.toISOString(),
  };
}

