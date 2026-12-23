export type OfficialTierCode = 'm2_starter' | 'm2_professional' | 'm2_vip';
export type OfficialDurationMonths = 1 | 2 | 3 | 6 | 9 | 12;

export type SubscriptionDisplayStatus =
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'GRACE_PERIOD'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'PENDING_RENEWAL'
  | 'PENDING_PAYMENT'
  | 'PAYMENT_VERIFIED'
  | 'PENDING_APPROVAL'
  | 'CANCELLED'
  | 'PAYMENT_FAILED';

export interface OfficialTierDefinition {
  readonly tierCode: OfficialTierCode;
  readonly name: string;
  readonly tagline: string;
  readonly allowedDurations: readonly [
    OfficialDurationMonths,
    OfficialDurationMonths,
  ];
  readonly planCodes: Partial<Record<OfficialDurationMonths, string>>;
  readonly defaultUserLimits: Partial<Record<OfficialDurationMonths, number>>;
}

export const OFFICIAL_SUBSCRIPTION_TIERS: readonly OfficialTierDefinition[] = [
  {
    tierCode: 'm2_starter',
    name: 'M2 Starter',
    tagline: 'Short-term plans for getting teams started.',
    allowedDurations: [1, 2],
    planCodes: {
      1: 'M2_STARTER_1M',
      2: 'M2_STARTER_2M',
    },
    defaultUserLimits: {
      1: 25,
      2: 50,
    },
  },
  {
    tierCode: 'm2_professional',
    name: 'M2 Professional',
    tagline: 'Quarterly and half-year plans for active teams.',
    allowedDurations: [3, 6],
    planCodes: {
      3: 'M2_PRO_3M',
      6: 'M2_PRO_6M',
    },
    defaultUserLimits: {
      3: 100,
      6: 200,
    },
  },
  {
    tierCode: 'm2_vip',
    name: 'M2 VIP',
    tagline: 'Extended plans for full-scale operations.',
    allowedDurations: [9, 12],
    planCodes: {
      9: 'M2_VIP_9M',
      12: 'M2_VIP_12M',
    },
    defaultUserLimits: {
      9: 300,
      12: 500,
    },
  },
] as const;

export const OFFICIAL_DEFAULT_USER_LIMITS: Readonly<
  Record<OfficialTierCode, Readonly<Partial<Record<OfficialDurationMonths, number>>>>
> = {
  m2_starter: { 1: 25, 2: 50 },
  m2_professional: { 3: 100, 6: 200 },
  m2_vip: { 9: 300, 12: 500 },
};

export const OFFICIAL_EXPIRING_SOON_DAYS = 7;
export const OFFICIAL_GRACE_PERIOD_DAYS = 25;
export const OFFICIAL_ONBOARDING_INITIAL_DAYS = 10;
export const OFFICIAL_ONBOARDING_RESTRICTED_DAYS = 5;
export const OFFICIAL_ONBOARDING_TOTAL_DAYS =
  OFFICIAL_ONBOARDING_INITIAL_DAYS + OFFICIAL_ONBOARDING_RESTRICTED_DAYS;

export function calculateOnboardingDeadlineMetrics(input: {
  organizationCreatedAt: Date | string | null;
  subscriptionCompletionDeadline?: Date | string | null;
  restrictedNotificationStartAt?: Date | string | null;
  storedStatus?: string | null;
  hasEstablishedSubscription: boolean;
  hasSubmittedRequest: boolean;
  now?: Date;
}): {
  applies: boolean;
  status:
    | 'PENDING_SUBSCRIPTION'
    | 'RESTRICTED_NOTIFICATION_PERIOD'
    | 'SUBSCRIPTION_REQUIRED'
    | 'COMPLETED'
    | 'NOT_APPLICABLE';
  phase: 'PHASE_A_INITIAL_10' | 'PHASE_B_RESTRICTED_5' | 'PHASE_C_REQUIRED' | 'NONE';
  organizationCreatedAt: Date | null;
  subscriptionCompletionDeadline: Date | null;
  restrictedNotificationStartAt: Date | null;
  finalRestrictionAt: Date | null;
  daysRemainingInInitial: number;
  daysRemainingInRestricted: number;
  totalDaysRemaining: number;
  isDashboardBlocked: boolean;
} {
  if (input.hasEstablishedSubscription || input.storedStatus === 'COMPLETED') {
    return {
      applies: false,
      status: 'COMPLETED',
      phase: 'NONE',
      organizationCreatedAt: input.organizationCreatedAt
        ? new Date(input.organizationCreatedAt)
        : null,
      subscriptionCompletionDeadline: input.subscriptionCompletionDeadline
        ? new Date(input.subscriptionCompletionDeadline)
        : null,
      restrictedNotificationStartAt: input.restrictedNotificationStartAt
        ? new Date(input.restrictedNotificationStartAt)
        : null,
      finalRestrictionAt: null,
      daysRemainingInInitial: 0,
      daysRemainingInRestricted: 0,
      totalDaysRemaining: 0,
      isDashboardBlocked: false,
    };
  }

  if (
    !input.organizationCreatedAt ||
    input.storedStatus === 'NOT_APPLICABLE' ||
    !input.storedStatus
  ) {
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
      isDashboardBlocked: false,
    };
  }

  const createdAt = new Date(input.organizationCreatedAt);
  if (Number.isNaN(createdAt.getTime())) {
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
      isDashboardBlocked: false,
    };
  }

  const phaseAEnd = input.subscriptionCompletionDeadline
    ? new Date(input.subscriptionCompletionDeadline)
    : addCalendarDaysUtc(createdAt, OFFICIAL_ONBOARDING_INITIAL_DAYS);
  const restrictedStart = input.restrictedNotificationStartAt
    ? new Date(input.restrictedNotificationStartAt)
    : phaseAEnd;
  const phaseBEnd = addCalendarDaysUtc(
    restrictedStart,
    OFFICIAL_ONBOARDING_RESTRICTED_DAYS,
  );
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const phaseAEndMs = phaseAEnd.getTime();
  const phaseBEndMs = phaseBEnd.getTime();

  if (nowMs < phaseAEndMs) {
    const daysRemainingInInitial = Math.max(
      1,
      Math.min(
        OFFICIAL_ONBOARDING_INITIAL_DAYS,
        Math.ceil((phaseAEndMs - nowMs) / DAY_MS),
      ),
    );
    const totalDaysRemaining = Math.max(
      1,
      Math.min(
        OFFICIAL_ONBOARDING_TOTAL_DAYS,
        Math.ceil((phaseBEndMs - nowMs) / DAY_MS),
      ),
    );
    return {
      applies: true,
      status: 'PENDING_SUBSCRIPTION',
      phase: 'PHASE_A_INITIAL_10',
      organizationCreatedAt: createdAt,
      subscriptionCompletionDeadline: phaseAEnd,
      restrictedNotificationStartAt: restrictedStart,
      finalRestrictionAt: phaseBEnd,
      daysRemainingInInitial,
      daysRemainingInRestricted: OFFICIAL_ONBOARDING_RESTRICTED_DAYS,
      totalDaysRemaining,
      isDashboardBlocked: false,
    };
  }

  if (nowMs < phaseBEndMs) {
    const daysRemainingInRestricted = Math.max(
      1,
      Math.min(
        OFFICIAL_ONBOARDING_RESTRICTED_DAYS,
        Math.ceil((phaseBEndMs - nowMs) / DAY_MS),
      ),
    );
    return {
      applies: true,
      status: input.hasSubmittedRequest
        ? 'PENDING_SUBSCRIPTION'
        : 'RESTRICTED_NOTIFICATION_PERIOD',
      phase: 'PHASE_B_RESTRICTED_5',
      organizationCreatedAt: createdAt,
      subscriptionCompletionDeadline: phaseAEnd,
      restrictedNotificationStartAt: restrictedStart,
      finalRestrictionAt: phaseBEnd,
      daysRemainingInInitial: 0,
      daysRemainingInRestricted,
      totalDaysRemaining: daysRemainingInRestricted,
      isDashboardBlocked: false,
    };
  }

  return {
    applies: true,
    status: 'SUBSCRIPTION_REQUIRED',
    phase: 'PHASE_C_REQUIRED',
    organizationCreatedAt: createdAt,
    subscriptionCompletionDeadline: phaseAEnd,
    restrictedNotificationStartAt: restrictedStart,
    finalRestrictionAt: phaseBEnd,
    daysRemainingInInitial: 0,
    daysRemainingInRestricted: 0,
    totalDaysRemaining: 0,
    isDashboardBlocked: true,
  };
}

export function getDefaultUserLimitForSlot(
  tierCode: OfficialTierCode,
  durationMonths: OfficialDurationMonths,
): number {
  const limit = OFFICIAL_DEFAULT_USER_LIMITS[tierCode]?.[durationMonths];
  if (!limit) {
    throw new Error(
      `No official default user limit for "${tierCode}" (${durationMonths} month(s)).`,
    );
  }
  return limit;
}

export function isOfficialTierCode(value: string): value is OfficialTierCode {
  return (
    value === 'm2_starter' ||
    value === 'm2_professional' ||
    value === 'm2_vip'
  );
}

export function getOfficialTierDefinition(
  tierCode: string,
): OfficialTierDefinition | null {
  return (
    OFFICIAL_SUBSCRIPTION_TIERS.find((tier) => tier.tierCode === tierCode) ??
    null
  );
}

export function isValidTierDurationCombination(
  tierCode: string,
  durationMonths: number,
): durationMonths is OfficialDurationMonths {
  const tier = getOfficialTierDefinition(tierCode);
  if (!tier) return false;
  return (tier.allowedDurations as readonly number[]).includes(durationMonths);
}

export function getOfficialPlanCode(
  tierCode: OfficialTierCode,
  durationMonths: OfficialDurationMonths,
): string {
  const tier = getOfficialTierDefinition(tierCode);
  const code = tier?.planCodes[durationMonths];
  if (!tier || !code) {
    throw new Error(
      `Invalid duration (${durationMonths} month(s)) for tier "${tierCode}".`,
    );
  }
  return code;
}

export function getOfficialPlanName(
  tierCode: OfficialTierCode,
  durationMonths: OfficialDurationMonths,
): string {
  const tier = getOfficialTierDefinition(tierCode);
  if (!tier) {
    throw new Error(`Unknown official tier "${tierCode}".`);
  }
  return `${tier.name} — ${formatDurationLabel(durationMonths)}`;
}

export function formatDurationLabel(months: number): string {
  return months === 1 ? '1 Month' : `${months} Months`;
}

/**
 * Adds exact calendar months in UTC without day overflow.
 * Example: 2026-01-31 + 1 month -> 2026-02-28 (same UTC time).
 */
export function addCalendarMonthsUtc(startDate: Date, months: number): Date {
  if (!Number.isInteger(months) || months <= 0) {
    throw new Error('Duration months must be a positive integer.');
  }

  const year = startDate.getUTCFullYear();
  const month = startDate.getUTCMonth();
  const day = startDate.getUTCDate();
  const hours = startDate.getUTCHours();
  const minutes = startDate.getUTCMinutes();
  const seconds = startDate.getUTCSeconds();
  const ms = startDate.getUTCMilliseconds();

  const targetMonthTotal = month + months;
  const targetYear = year + Math.floor(targetMonthTotal / 12);
  const targetMonth = ((targetMonthTotal % 12) + 12) % 12;

  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);

  return new Date(
    Date.UTC(targetYear, targetMonth, clampedDay, hours, minutes, seconds, ms),
  );
}

/**
 * Adds exact calendar days in UTC without DST or local-timezone drift.
 * Example: paidExpiresAt 2026-01-01 + 25 days -> graceExpiresAt 2026-01-26 (same UTC time).
 */
export function addCalendarDaysUtc(startDate: Date, days: number): Date {
  if (!Number.isInteger(days) || days < 0) {
    throw new Error('Calendar days must be a non-negative integer.');
  }
  return new Date(
    Date.UTC(
      startDate.getUTCFullYear(),
      startDate.getUTCMonth(),
      startDate.getUTCDate() + days,
      startDate.getUTCHours(),
      startDate.getUTCMinutes(),
      startDate.getUTCSeconds(),
      startDate.getUTCMilliseconds(),
    ),
  );
}

export interface GracePeriodMetrics {
  readonly gracePeriodDays: number;
  readonly graceExpiresAt: Date | null;
  readonly inGracePeriod: boolean;
  readonly graceDaysRemaining: number;
  readonly isFullyExpired: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function calculateGracePeriodMetrics(input: {
  paidExpiresAt: Date | string | null;
  gracePeriodDays?: number | null;
  graceExpiresAt?: Date | string | null;
  now?: Date;
}): GracePeriodMetrics {
  const gracePeriodDays =
    typeof input.gracePeriodDays === 'number' &&
    Number.isInteger(input.gracePeriodDays) &&
    input.gracePeriodDays >= 0
      ? input.gracePeriodDays
      : OFFICIAL_GRACE_PERIOD_DAYS;

  const paidExp = input.paidExpiresAt ? new Date(input.paidExpiresAt) : null;
  if (!paidExp || Number.isNaN(paidExp.getTime())) {
    return {
      gracePeriodDays,
      graceExpiresAt: null,
      inGracePeriod: false,
      graceDaysRemaining: 0,
      isFullyExpired: false,
    };
  }

  const storedGraceExp = input.graceExpiresAt
    ? new Date(input.graceExpiresAt)
    : null;
  const graceExp =
    storedGraceExp && !Number.isNaN(storedGraceExp.getTime())
      ? storedGraceExp
      : addCalendarDaysUtc(paidExp, gracePeriodDays);

  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const paidExpMs = paidExp.getTime();
  const graceExpMs = graceExp.getTime();

  if (nowMs < paidExpMs) {
    return {
      gracePeriodDays,
      graceExpiresAt: graceExp,
      inGracePeriod: false,
      graceDaysRemaining: gracePeriodDays,
      isFullyExpired: false,
    };
  }

  if (nowMs < graceExpMs) {
    const remainingMs = graceExpMs - nowMs;
    const graceDaysRemaining = Math.max(
      1,
      Math.min(gracePeriodDays, Math.ceil(remainingMs / DAY_MS)),
    );
    return {
      gracePeriodDays,
      graceExpiresAt: graceExp,
      inGracePeriod: true,
      graceDaysRemaining,
      isFullyExpired: false,
    };
  }

  return {
    gracePeriodDays,
    graceExpiresAt: graceExp,
    inGracePeriod: false,
    graceDaysRemaining: 0,
    isFullyExpired: true,
  };
}

/**
 * Returns the exact calendar day span from `now` for informational `durationDays`.
 * Actual subscription expiry ALWAYS uses addCalendarMonthsUtc(startsAt, durationMonths).
 */
export function estimateCalendarDaysForMonths(
  months: OfficialDurationMonths,
  fromDate: Date = new Date(),
): number {
  const end = addCalendarMonthsUtc(fromDate, months);
  return Math.max(
    1,
    Math.round((end.getTime() - fromDate.getTime()) / DAY_MS),
  );
}

export function deriveSubscriptionDisplayStatus(input: {
  status: string;
  expiresAt: Date | string | null;
  graceExpiresAt?: Date | string | null;
  gracePeriodDays?: number | null;
  renewalOfSubscriptionId: number | string | null;
  now?: Date;
  expiringSoonDays?: number;
}): SubscriptionDisplayStatus {
  const now = input.now ?? new Date();
  const expiringSoonMs =
    (input.expiringSoonDays ?? OFFICIAL_EXPIRING_SOON_DAYS) * DAY_MS;
  const expDate = input.expiresAt ? new Date(input.expiresAt) : null;

  if (input.status === 'ACTIVE') {
    if (expDate && !Number.isNaN(expDate.getTime())) {
      const grace = calculateGracePeriodMetrics({
        paidExpiresAt: expDate,
        gracePeriodDays: input.gracePeriodDays,
        graceExpiresAt: input.graceExpiresAt,
        now,
      });
      if (grace.isFullyExpired) {
        return 'EXPIRED';
      }
      if (grace.inGracePeriod) {
        return 'GRACE_PERIOD';
      }
      if (expDate.getTime() - now.getTime() <= expiringSoonMs) {
        return 'EXPIRING_SOON';
      }
    }
    return 'ACTIVE';
  }

  if (
    input.status === 'PENDING_PAYMENT' &&
    input.renewalOfSubscriptionId !== null &&
    input.renewalOfSubscriptionId !== undefined
  ) {
    return 'PENDING_RENEWAL';
  }

  switch (input.status) {
    case 'EXPIRED':
      return 'EXPIRED';
    case 'SUSPENDED':
      return 'SUSPENDED';
    case 'PENDING_PAYMENT':
      return 'PENDING_PAYMENT';
    case 'PAYMENT_VERIFIED':
      return 'PAYMENT_VERIFIED';
    case 'PENDING_APPROVAL':
      return 'PENDING_APPROVAL';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'PAYMENT_FAILED':
      return 'PAYMENT_FAILED';
    default:
      return 'PENDING_PAYMENT';
  }
}

export function mapTierCodeToLegacyTier(
  tierCode: OfficialTierCode | null | undefined,
): 'foundation' | 'team' | 'enterprise' {
  switch (tierCode) {
    case 'm2_vip':
      return 'enterprise';
    case 'm2_professional':
      return 'team';
    case 'm2_starter':
    default:
      return 'foundation';
  }
}
