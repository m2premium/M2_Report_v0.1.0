-- Safe rollback for M2R-SUBSCRIPTION-TIERS-016
-- Note: Re-enabling specific legacy plans should be reviewed against business records before running.

BEGIN;

DROP INDEX IF EXISTS subscription_plans_tier_duration_idx;

ALTER TABLE subscription_plans
  DROP COLUMN IF EXISTS duration_months;

ALTER TABLE subscription_plans
  DROP COLUMN IF EXISTS tier_code;

COMMIT;
