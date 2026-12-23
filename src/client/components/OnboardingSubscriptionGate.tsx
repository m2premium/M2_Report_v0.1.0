import type {
  ActivePaymentAccountView,
  OnboardingSubscriptionSummary,
  SubscriptionRecoveryPortalStatus,
} from '../../shared/types/subscriptionRequest.ts';
import type { OfficialTierCatalogEntry } from '../../shared/types/tenant.ts';
import { SubscriptionRecoveryPortal } from './SubscriptionRecoveryPortal.tsx';

export function OnboardingSubscriptionGate({
  recovery,
  onboarding,
  activePaymentAccount,
  tiers,
  onRefresh,
}: {
  recovery?: SubscriptionRecoveryPortalStatus | null;
  onboarding: OnboardingSubscriptionSummary;
  activePaymentAccount: ActivePaymentAccountView | null;
  tiers: readonly OfficialTierCatalogEntry[];
  onRefresh: () => void;
}) {
  return (
    <SubscriptionRecoveryPortal
      recovery={recovery}
      onboarding={onboarding}
      activePaymentAccount={activePaymentAccount}
      tiers={tiers}
      onRefresh={onRefresh}
    />
  );
}
