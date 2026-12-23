import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import { getActiveSubscriptionForEnforcement } from '../../db/subscriptionRepository.ts';
import {
  organizationMemberships,
  organizationSubscriptions,
  organizations,
  subscriptionRequests,
  workflowNotifications,
} from '../../db/schema.ts';
import { calculateOnboardingDeadlineMetrics } from '../../shared/config/subscriptionTiers.ts';
import type {
  OnboardingSubscriptionSummary,
  SubscriptionRecoveryBlockReason,
  SubscriptionRequestStatus,
} from '../../shared/types/subscriptionRequest.ts';

const SUBMITTED_REQUEST_STATUSES: readonly string[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'PAYMENT_VERIFIED',
  'APPROVED',
  'COMPLETED',
];

const ESTABLISHED_SUBSCRIPTION_STATUSES: readonly string[] = [
  'ACTIVE',
  'EXPIRED',
  'SUSPENDED',
];

async function notifyOrgAdminsOfPhaseTransition(input: {
  organizationId: number;
  orgName: string;
  phase: 'PHASE_B_RESTRICTED_5' | 'PHASE_C_REQUIRED';
  daysRemaining: number;
  requestId?: string;
}) {
  const admins = await db
    .select({ userId: organizationMemberships.userId })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.role, 'org_admin'),
        eq(organizationMemberships.status, 'active'),
      ),
    );

  const isPhaseC = input.phase === 'PHASE_C_REQUIRED';
  const title = isPhaseC
    ? 'Subscription Required to Continue'
    : `Final ${input.daysRemaining}-Day Subscription Window`;
  const message = isPhaseC
    ? `Your organization (${input.orgName}) has passed the 15-day onboarding subscription period without an active subscription. Please submit your payment details and receipt to restore dashboard access.`
    : `Your initial 10-day subscription completion period has ended. You have ${input.daysRemaining} day(s) remaining in the additional 5-day period to complete your subscription request and upload payment evidence.`;

  for (const admin of admins) {
    await db
      .insert(workflowNotifications)
      .values({
        organizationId: input.organizationId,
        recipientUserId: admin.userId,
        category: 'onboarding_subscription',
        referenceType: 'organization',
        referenceId: String(input.organizationId),
        targetView: 'chat',
        eventType: isPhaseC
          ? 'onboarding_subscription.subscription_required'
          : 'onboarding_subscription.restricted_notification',
        title,
        message,
        dedupeKey: `onboarding:${input.organizationId}:${input.phase}:admin:${admin.userId}`,
      })
      .catch(() => undefined);
  }
}

export async function evaluateOrganizationOnboardingState(
  organizationId: number,
  now: Date = new Date(),
  options?: { persistTransition?: boolean; requestId?: string },
): Promise<OnboardingSubscriptionSummary> {
  const [org] = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      organizationCreatedAt: organizations.organizationCreatedAt,
      subscriptionCompletionDeadline: organizations.subscriptionCompletionDeadline,
      restrictedNotificationStartAt: organizations.restrictedNotificationStartAt,
      onboardingSubscriptionStatus: organizations.onboardingSubscriptionStatus,
    })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);

  if (!org) {
    return {
      applies: false,
      status: 'NOT_APPLICABLE',
      phase: 'NONE',
      organizationCreatedAt: null,
      subscriptionCompletionDeadline: null,
      restrictedNotificationStartAt: null,
      finalRestrictionAt: null,
      daysRemainingInInitial: 0,
      daysRemainingInRestricted: 0,
      totalDaysRemaining: 0,
      hasSubmittedRequest: false,
      latestRequestStatus: null,
      isDashboardBlocked: false,
    };
  }

  // Organizations with an established subscription history ALWAYS use the
  // existing 25-day grace period policy — never the 10+5 onboarding deadline.
  const [establishedSub] = await db
    .select({ id: organizationSubscriptions.id })
    .from(organizationSubscriptions)
    .where(
      and(
        eq(organizationSubscriptions.organizationId, organizationId),
        inArray(organizationSubscriptions.status, [...ESTABLISHED_SUBSCRIPTION_STATUSES]),
      ),
    )
    .limit(1);

  const hasEstablishedSubscription = Boolean(establishedSub);

  const recentRequests = await db
    .select({ status: subscriptionRequests.status })
    .from(subscriptionRequests)
    .where(eq(subscriptionRequests.organizationId, organizationId))
    .orderBy(desc(subscriptionRequests.createdAt), desc(subscriptionRequests.id))
    .limit(10);

  const hasSubmittedRequest = recentRequests.some((r) =>
    SUBMITTED_REQUEST_STATUSES.includes(r.status),
  );
  const latestRequestStatus = (recentRequests[0]?.status ??
    null) as SubscriptionRequestStatus | null;

  const metrics = calculateOnboardingDeadlineMetrics({
    organizationCreatedAt: org.organizationCreatedAt,
    subscriptionCompletionDeadline: org.subscriptionCompletionDeadline,
    restrictedNotificationStartAt: org.restrictedNotificationStartAt,
    storedStatus: org.onboardingSubscriptionStatus,
    hasEstablishedSubscription,
    hasSubmittedRequest,
    now,
  });

  if (
    options?.persistTransition !== false &&
    org.onboardingSubscriptionStatus !== metrics.status &&
    !(
      org.onboardingSubscriptionStatus === 'NOT_APPLICABLE' &&
      metrics.status === 'COMPLETED'
    )
  ) {
    await db
      .update(organizations)
      .set({
        onboardingSubscriptionStatus: metrics.status,
        updatedAt: now,
      })
      .where(eq(organizations.id, organizationId));

    await recordOrganizationAuditEvent({
      organizationId,
      actorUserId: null,
      actorRole: 'system',
      action:
        metrics.status === 'COMPLETED'
          ? 'onboarding_subscription.completed'
          : 'onboarding_subscription.phase_changed',
      result: 'success',
      targetType: 'organization',
      targetId: String(organizationId),
      details: {
        previousStatus: org.onboardingSubscriptionStatus,
        newStatus: metrics.status,
        phase: metrics.phase,
        hasSubmittedRequest,
        evaluatedAt: now.toISOString(),
      },
      requestId: options?.requestId,
    }).catch(() => undefined);

    if (
      metrics.status === 'RESTRICTED_NOTIFICATION_PERIOD' &&
      org.onboardingSubscriptionStatus !== 'RESTRICTED_NOTIFICATION_PERIOD'
    ) {
      await notifyOrgAdminsOfPhaseTransition({
        organizationId,
        orgName: org.name,
        phase: 'PHASE_B_RESTRICTED_5',
        daysRemaining: metrics.daysRemainingInRestricted,
        requestId: options?.requestId,
      });
    } else if (
      metrics.status === 'SUBSCRIPTION_REQUIRED' &&
      org.onboardingSubscriptionStatus !== 'SUBSCRIPTION_REQUIRED'
    ) {
      await notifyOrgAdminsOfPhaseTransition({
        organizationId,
        orgName: org.name,
        phase: 'PHASE_C_REQUIRED',
        daysRemaining: 0,
        requestId: options?.requestId,
      });
    }
  }

  return {
    applies: metrics.applies,
    status: metrics.status,
    phase: metrics.phase,
    organizationCreatedAt: metrics.organizationCreatedAt
      ? metrics.organizationCreatedAt.toISOString()
      : null,
    subscriptionCompletionDeadline: metrics.subscriptionCompletionDeadline
      ? metrics.subscriptionCompletionDeadline.toISOString()
      : null,
    restrictedNotificationStartAt: metrics.restrictedNotificationStartAt
      ? metrics.restrictedNotificationStartAt.toISOString()
      : null,
    finalRestrictionAt: metrics.finalRestrictionAt
      ? metrics.finalRestrictionAt.toISOString()
      : null,
    daysRemainingInInitial: metrics.daysRemainingInInitial,
    daysRemainingInRestricted: metrics.daysRemainingInRestricted,
    totalDaysRemaining: metrics.totalDaysRemaining,
    hasSubmittedRequest,
    latestRequestStatus,
    isDashboardBlocked: metrics.isDashboardBlocked,
  };
}

export async function runOnboardingDeadlineSweep(
  now: Date = new Date(),
  requestId?: string,
): Promise<{ transitionedCount: number }> {
  const candidates = await db
    .select({
      id: organizations.id,
      status: organizations.onboardingSubscriptionStatus,
    })
    .from(organizations)
    .where(
      inArray(organizations.onboardingSubscriptionStatus, [
        'PENDING_SUBSCRIPTION',
        'RESTRICTED_NOTIFICATION_PERIOD',
      ]),
    )
    .limit(500);

  let transitionedCount = 0;
  for (const org of candidates) {
    const updated = await evaluateOrganizationOnboardingState(org.id, now, {
      persistTransition: true,
      requestId,
    }).catch(() => null);
    if (updated && updated.status !== org.status) {
      transitionedCount += 1;
    }
  }

  return { transitionedCount };
}

export async function evaluateTeamAdminRecoveryBlock(
  organizationId: number,
  now: Date = new Date(),
): Promise<{
  isBlocked: boolean;
  blockReason: SubscriptionRecoveryBlockReason;
}> {
  const [subCheck, onboarding] = await Promise.all([
    getActiveSubscriptionForEnforcement(organizationId, now),
    evaluateOrganizationOnboardingState(organizationId, now),
  ]);

  if (onboarding.isDashboardBlocked) {
    return { isBlocked: true, blockReason: 'ONBOARDING_INCOMPLETE' };
  }

  if (!subCheck.active) {
    if (subCheck.status === 'SUSPENDED') {
      return { isBlocked: true, blockReason: 'SUBSCRIPTION_SUSPENDED' };
    }
    if (
      subCheck.status === 'EXPIRED' ||
      subCheck.status === 'CANCELLED' ||
      subCheck.status === 'PAYMENT_FAILED'
    ) {
      return { isBlocked: true, blockReason: 'SUBSCRIPTION_EXPIRED' };
    }
  }

  return { isBlocked: false, blockReason: 'NONE' };
}

