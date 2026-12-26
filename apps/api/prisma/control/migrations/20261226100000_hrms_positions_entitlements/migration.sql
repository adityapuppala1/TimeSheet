-- HRMS programme phase 2: the positions and hiring modules on the plan-tier matrix (plan 2026-12-25-hrms-positions.md D1).
--
-- Same pattern and reasons as 20261214100000_hrms_entitlements: the seed never re-runs on an existing install, so these UPDATEs
-- set the values there ONCE; on a fresh install they match no row and the seed writes the same values from PLAN_TIER_LIMITS
-- (apps/api/tests/unit/hrms-positions-entitlements-migration.test.ts pins that they agree). Columns default to false.
--
-- Hiring is in Team and Enterprise, positions in Enterprise only. Both need the core, so a tier whose core a platform admin
-- took away gets neither. The two UPDATEs are guarded on their own column still being at its default.

-- AlterTable
ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsPositionsEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `hrmsHiringEnabled` BOOLEAN NOT NULL DEFAULT false;

UPDATE `PlanTierLimit`
SET `hrmsHiringEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsHiringEnabled` = FALSE;

UPDATE `PlanTierLimit`
SET `hrmsPositionsEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsPositionsEnabled` = FALSE;
