-- HRMS programme phase 3: how many jobs a workspace may have open at once (plan 2026-12-25-hrms-hiring.md D1).
--
-- Same pattern and reasons as 20261226100000_hrms_positions_entitlements: the seed never re-runs on an existing install, so these
-- UPDATEs set the values there ONCE; a fresh install gets them from PLAN_TIER_LIMITS
-- (apps/api/tests/unit/hrms-hiring-entitlements-migration.test.ts pins that they agree). The column defaults to 0, Starter's value.
--
-- A tier whose hiring module a platform admin took away stays at 0. Each UPDATE is guarded on the column still being at its default.

-- AlterTable
ALTER TABLE `PlanTierLimit` ADD COLUMN `maxOpenJobs` INTEGER NOT NULL DEFAULT 0;

UPDATE `PlanTierLimit`
SET `maxOpenJobs` = 5
WHERE `tier` = 'TEAM'
  AND `hrmsHiringEnabled` = TRUE
  AND `maxOpenJobs` = 0;

UPDATE `PlanTierLimit`
SET `maxOpenJobs` = 1000000
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsHiringEnabled` = TRUE
  AND `maxOpenJobs` = 0;
