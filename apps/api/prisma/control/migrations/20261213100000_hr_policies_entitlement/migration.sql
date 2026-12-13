-- 7.6: HR policies (work from home, probation, exit leave encashment) on the plan-tier matrix.
--
-- Written in canonical `PlanTierLimit` casing by hand (the 2.4.0 lesson, docs/DATABASE.md).

-- AlterTable
ALTER TABLE `PlanTierLimit` ADD COLUMN `hrPoliciesEnabled` BOOLEAN NOT NULL DEFAULT false;

-- ===================================================================================
-- Set the intended per-tier entitlement ONCE, same pattern and reasons as
-- 20261123100000_attendance_entitlements: the control seed is not re-run by update.sh, so an upgraded
-- install would otherwise come out with HR policies dark on every tier. A FRESH install matches the
-- row here too (the seed runs after migrations and its `...limits` spread writes the same value).
--
-- Enterprise only, like leave: these are HR-system-of-record features. The guard on the leave
-- entitlement means a platform admin who took leave away from Enterprise does not get HR policies
-- switched on behind their back. Values mirror PLAN_TIER_LIMITS in packages/shared/src/index.ts.
-- ===================================================================================

UPDATE `PlanTierLimit`
SET `hrPoliciesEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `leaveManagementEnabled` = TRUE
  AND `hrPoliciesEnabled` = FALSE;
