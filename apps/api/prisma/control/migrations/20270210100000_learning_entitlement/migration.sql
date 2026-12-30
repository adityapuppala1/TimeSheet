-- Learning courses on the plan-tier matrix.
--
-- Same pattern and reasons as 20270107100000_hr_culture_entitlements: the seed never re-runs on an existing install, so this UPDATE sets
-- the value there ONCE; a fresh install gets it from PLAN_TIER_LIMITS. A tier without the core or without training gets none.
--
-- @rerunnable: a column is added only when missing, an UPDATE touches only a column at its default

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsLearningEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsLearningEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsLearningEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsTrainingEnabled` = TRUE
  AND `hrmsLearningEnabled` = FALSE;
