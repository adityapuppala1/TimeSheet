-- 8.x: HRMS (People) entitlements on the plan-tier matrix: the core, documents, onboarding,
-- offboarding and payroll hand-off modules, and the HR document storage quota.
--
-- Written in canonical `PlanTierLimit` casing by hand (the 2.4.0 lesson, docs/DATABASE.md).

-- AlterTable
ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsCoreEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `hrmsDocumentsEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `hrmsOnboardingEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `hrmsOffboardingEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `hrmsPayrollEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `hrDocumentStorageMb` INTEGER NOT NULL DEFAULT 0;

-- ===================================================================================
-- Set the intended per-tier entitlements ONCE, same pattern and reasons as
-- 20261123100000_attendance_entitlements:
--
-- * The control seed is a bootstrap step that update.sh does not re-run, so an upgraded install
--   would otherwise come out with HRMS dark on every tier.
-- * FRESH INSTALLS: these UPDATEs match zero rows there (migrations run before the seed), and the
--   control seed's `{ tier, ...limits }` spread writes the same values from PLAN_TIER_LIMITS.
--   Verify a change here with the TEAM delete-and-reseed check, never STARTER (all false / 0).
-- * Columns default restrictive, so a skipped UPDATE under-entitles rather than over-entitles.
-- * Each UPDATE is guarded on every column it sets still being at its default, so re-running an
--   interrupted deploy cannot stomp a tier a platform admin has since hand-tuned.
-- * Values mirror PLAN_TIER_LIMITS in packages/shared/src/index.ts. Change both together
--   (apps/api/tests/unit/hrms-entitlements-migration.test.ts pins that they agree).
--
-- Team gets the core, documents and onboarding with 2 GB of HR document storage. Offboarding and the
-- payroll hand-off are what Enterprise buys, with 20 GB. Payroll is only switched on where
-- attendance is, because the payroll hand-off exports attendance: a platform admin who took
-- attendance away from Enterprise does not get payroll switched on behind their back.
-- ===================================================================================

UPDATE `PlanTierLimit`
SET `hrmsCoreEnabled`       = TRUE,
    `hrmsDocumentsEnabled`  = TRUE,
    `hrmsOnboardingEnabled` = TRUE,
    `hrDocumentStorageMb`   = 2048
WHERE `tier` = 'TEAM'
  AND `hrmsCoreEnabled` = FALSE
  AND `hrmsDocumentsEnabled` = FALSE
  AND `hrmsOnboardingEnabled` = FALSE
  AND `hrDocumentStorageMb` = 0;

UPDATE `PlanTierLimit`
SET `hrmsCoreEnabled`        = TRUE,
    `hrmsDocumentsEnabled`   = TRUE,
    `hrmsOnboardingEnabled`  = TRUE,
    `hrmsOffboardingEnabled` = TRUE,
    `hrDocumentStorageMb`    = 20480
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = FALSE
  AND `hrmsDocumentsEnabled` = FALSE
  AND `hrmsOnboardingEnabled` = FALSE
  AND `hrmsOffboardingEnabled` = FALSE
  AND `hrDocumentStorageMb` = 0;

UPDATE `PlanTierLimit`
SET `hrmsPayrollEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `attendanceEnabled` = TRUE
  AND `hrmsPayrollEnabled` = FALSE;
