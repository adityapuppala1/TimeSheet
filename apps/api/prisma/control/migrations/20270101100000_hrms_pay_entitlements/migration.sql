-- HRMS programme phase 8: the pay records module on the plan-tier matrix, Enterprise only.
--
-- Same pattern and reasons as 20261227200000_hrms_modules_wiring_entitlements: the seed never re-runs on an existing install, so this
-- UPDATE sets the value there ONCE; a fresh install gets it from PLAN_TIER_LIMITS. A tier whose core a platform admin took away gets none.
--
-- @rerunnable: the column is added only when missing, the UPDATE touches only a column at its default

-- 1. PlanTierLimit.hrmsPayEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsPayEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsPayEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsPayEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsPayEnabled` = FALSE;
