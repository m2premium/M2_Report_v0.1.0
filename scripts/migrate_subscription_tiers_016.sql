-- Safe, idempotent migration for M2R-SUBSCRIPTION-TIERS-016
-- Preserves all organizations, historical subscriptions, payments, references, audit logs, and expiry dates.

BEGIN;

ALTER TABLE subscription_plans
  ADD COLUMN IF NOT EXISTS tier_code text;

ALTER TABLE subscription_plans
  ADD COLUMN IF NOT EXISTS duration_months integer;

CREATE INDEX IF NOT EXISTS subscription_plans_tier_duration_idx
  ON subscription_plans (tier_code, duration_months);

-- Deactivate legacy non-tier plans WITHOUT deleting them so historical FKs stay intact.
UPDATE subscription_plans
SET is_active = false,
    updated_at = NOW()
WHERE tier_code IS NULL
  AND is_active = true;

COMMIT;
