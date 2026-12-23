import type { BillingCurrency } from '../config/currency.ts';
import type {
  OfficialDurationMonths,
  OfficialTierCode,
} from '../config/subscriptionTiers.ts';
import type { OfficialTierCatalogEntry } from './tenant.ts';

export type SubscriptionRequestType = 'SUBSCRIBE' | 'RENEWAL' | 'CHANGE_PLAN';

export type SubscriptionRequestStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'PAYMENT_VERIFIED'
  | 'APPROVED'
  | 'REJECTED'
  | 'COMPLETED';

export type RequestPaymentVerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';

export type PaymentAccountStatus = 'ACTIVE' | 'INACTIVE';

export type OnboardingSubscriptionStatus =
  | 'PENDING_SUBSCRIPTION'
  | 'RESTRICTED_NOTIFICATION_PERIOD'
  | 'SUBSCRIPTION_REQUIRED'
  | 'COMPLETED'
  | 'NOT_APPLICABLE';

export interface PaymentAccountSnapshot {
  readonly bankName: string;
  readonly accountName: string;
  readonly accountNumber: string;
  readonly accountType: string;
  readonly paymentInstructions: string;
  readonly altBankName?: string | null;
  readonly altAccountName?: string | null;
  readonly altAccountNumber?: string | null;
  readonly altAccountType?: string | null;
  readonly altPaymentInstructions?: string | null;
  readonly capturedAt: string;
}

export interface ActivePaymentAccountView {
  readonly id: string;
  readonly bankName: string;
  readonly accountName: string;
  readonly accountNumber: string;
  readonly accountType: string;
  readonly paymentInstructions: string;
  readonly altBankName: string | null;
  readonly altAccountName: string | null;
  readonly altAccountNumber: string | null;
  readonly altAccountType: string | null;
  readonly altPaymentInstructions: string | null;
  readonly status: PaymentAccountStatus;
  readonly updatedAt: string;
}

export interface SubscriptionPaymentAccountRecord extends ActivePaymentAccountView {
  readonly isPrimary: boolean;
  readonly createdByEmail?: string | null;
  readonly updatedByEmail?: string | null;
  readonly createdAt: string;
}

export interface OnboardingSubscriptionSummary {
  readonly applies: boolean;
  readonly status: OnboardingSubscriptionStatus;
  readonly phase: 'PHASE_A_INITIAL_10' | 'PHASE_B_RESTRICTED_5' | 'PHASE_C_REQUIRED' | 'NONE';
  readonly organizationCreatedAt: string | null;
  readonly subscriptionCompletionDeadline: string | null;
  readonly restrictedNotificationStartAt: string | null;
  readonly finalRestrictionAt: string | null;
  readonly daysRemainingInInitial: number;
  readonly daysRemainingInRestricted: number;
  readonly totalDaysRemaining: number;
  readonly hasSubmittedRequest: boolean;
  readonly latestRequestStatus: SubscriptionRequestStatus | null;
  readonly isDashboardBlocked: boolean;
}

export interface SubscriptionRequestRecord {
  readonly id: string;
  readonly requestReference: string;
  readonly paymentReference?: string | null;
  readonly organizationId: string;
  readonly requestedByUserId: string;
  readonly requestedByName?: string | null;
  readonly requestedByEmail?: string | null;
  readonly requestType: SubscriptionRequestType;
  readonly status: SubscriptionRequestStatus;

  readonly organizationName: string;
  readonly organizationEmail: string;
  readonly organizationUid: string;
  readonly organizationPhone: string | null;

  readonly currentSubscriptionId: string | null;
  readonly currentPlanName: string | null;
  readonly currentTierCode: OfficialTierCode | null;
  readonly currentDurationMonths: number | null;
  readonly currentMaxUsers: number | null;
  readonly currentStartsAt: string | null;
  readonly currentExpiresAt: string | null;

  readonly requestedTierCode: OfficialTierCode;
  readonly requestedDurationMonths: OfficialDurationMonths;
  readonly requestedPlanId: string | null;
  readonly requestedPlanName: string;
  readonly requestedMaxUsers: number;
  readonly configuredPriceCents: number | null;
  readonly configuredCurrency: BillingCurrency | null;

  readonly amountPaidCents: number;
  readonly currency: BillingCurrency;
  readonly bankTransactionReference: string;
  readonly paymentDate: string;
  readonly paymentAccountId: string | null;
  readonly paymentAccountSnapshot: PaymentAccountSnapshot | null;

  readonly receiptFileId: string | null;
  readonly receiptFileName: string | null;
  readonly receiptMimeType: string | null;
  readonly receiptSizeBytes: number | null;
  readonly receiptSha256: string | null;

  readonly termsAccepted: boolean;
  readonly accuracyDeclared: boolean;
  readonly notes: string | null;
  readonly submittedAt: string | null;

  readonly paymentVerificationStatus: RequestPaymentVerificationStatus;
  readonly paymentVerifiedByUserId: string | null;
  readonly paymentVerifiedByEmail?: string | null;
  readonly paymentVerifiedAt: string | null;
  readonly paymentVerificationNotes: string | null;

  readonly reviewedByUserId: string | null;
  readonly reviewedByEmail?: string | null;
  readonly reviewedAt: string | null;
  readonly rejectionReason: string | null;
  readonly approvedSubscriptionId: string | null;
  readonly approvedAt: string | null;
  readonly completedAt: string | null;

  readonly organizationRegistrationDate?: string | null;
  readonly organizationSubscriptionDeadline?: string | null;
  readonly organizationOnboardingStatus?: OnboardingSubscriptionStatus | null;

  readonly duplicateReferenceWarning?: boolean;
  readonly duplicateReceiptWarning?: boolean;
  readonly matchingReferenceRefs?: readonly string[];
  readonly matchingReceiptRefs?: readonly string[];

  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubscriptionRequestPrefill {
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly orgUid: string;
    readonly phone: string | null;
    readonly subscriptionStatus: string;
    readonly registrationDate?: string | null;
  };
  readonly currentSubscription: {
    readonly id: string;
    readonly planName: string;
    readonly tierCode: OfficialTierCode | null;
    readonly durationMonths: number | null;
    readonly approvedMaxUsers: number;
    readonly paidStartsAt: string | null;
    readonly paidExpiresAt: string | null;
    readonly graceExpiresAt: string | null;
    readonly gracePeriodDays: number;
    readonly inGracePeriod: boolean;
    readonly graceDaysRemaining: number;
    readonly displayStatus: string;
  } | null;
  readonly activePaymentAccount: ActivePaymentAccountView | null;
  readonly onboarding: OnboardingSubscriptionSummary | null;
  readonly tiers: readonly OfficialTierCatalogEntry[];
  readonly supportedCurrencies: readonly BillingCurrency[];
}

export type SubscriptionRecoveryBlockReason =
  | 'ONBOARDING_INCOMPLETE'
  | 'SUBSCRIPTION_EXPIRED'
  | 'SUBSCRIPTION_SUSPENDED'
  | 'NONE';

export interface SubscriptionSupportFallback {
  readonly available: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly instructions: string | null;
}

export interface SubscriptionRecoveryPortalStatus {
  readonly isBlocked: boolean;
  readonly blockReason: SubscriptionRecoveryBlockReason;
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly orgUid: string;
    readonly code: string;
    readonly email: string;
    readonly phone: string | null;
    readonly registrationDate: string | null;
    readonly organizationStatus: string;
  };
  readonly subscription: {
    readonly id: string;
    readonly planName: string;
    readonly tierCode: OfficialTierCode | null;
    readonly durationMonths: number | null;
    readonly status: string;
    readonly displayStatus: string;
    readonly approvedMaxUsers: number;
    readonly paidStartsAt: string | null;
    readonly paidExpiresAt: string | null;
    readonly graceExpiresAt: string | null;
    readonly gracePeriodDays: number;
    readonly inGracePeriod: boolean;
    readonly graceDaysRemaining: number;
  } | null;
  readonly onboarding: OnboardingSubscriptionSummary;
  readonly activePaymentAccount: ActivePaymentAccountView | null;
  readonly supportFallback: SubscriptionSupportFallback;
  readonly chatAvailable: boolean;
  readonly tiers: readonly OfficialTierCatalogEntry[];
  readonly requestsCount: number;
  readonly pendingRequestsCount: number;
  readonly latestRequest: SubscriptionRequestRecord | null;
  readonly lastCheckedAt: string;
}

export interface AdminSubscriptionAnalytics {
  readonly revenueByCurrency: {
    readonly NGN: number;
    readonly USD: number;
  };
  readonly verifiedPaymentsCount: number;
  readonly activeOrganizationsCount: number;
  readonly gracePeriodCount: number;
  readonly expiredBlockedCount: number;
  readonly onboardingPendingCount: number;
  readonly pendingRequestsCount: number;
  readonly duplicateFlaggedCount: number;
  readonly evaluatedAt: string;
}
