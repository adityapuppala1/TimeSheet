-- Outside services for hiring (job boards, background checks, e-signature) on the plan-tier matrix.
--
-- Same pattern and reasons as 20270107100000_hr_culture_entitlements: the seed never re-runs on an existing install, so this UPDATE sets
-- the value there ONCE; a fresh install gets it from PLAN_TIER_LIMITS. A tier without the core or without hiring gets none.
--
-- @rerunnable: a column is added only when missing, an UPDATE touches only a column at its default

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsConnectorsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsConnectorsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsConnectorsEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsHiringEnabled` = TRUE
  AND `hrmsConnectorsEnabled` = FALSE;
