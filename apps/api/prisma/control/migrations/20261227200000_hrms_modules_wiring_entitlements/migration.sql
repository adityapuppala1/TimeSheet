-- HRMS programme, wiring of phases 5 to 7: the performance, helpdesk, expenses and assets modules on the plan-tier matrix.
-- The phases must not add these columns again.
--
-- Same pattern and reasons as 20261226100000_hrms_positions_entitlements: the seed never re-runs on an existing install, so these
-- UPDATEs set the values there ONCE; a fresh install gets them from PLAN_TIER_LIMITS
-- (apps/api/tests/unit/hrms-modules-wiring-migration.test.ts pins that they agree). Columns default to false, Starter's value.
--
-- A tier whose core a platform admin took away gets none. Each column is added only when it is missing and each UPDATE is guarded on
-- its column still being at its default, so the file can run twice.
--
-- @rerunnable: each column is added only when missing, each UPDATE touches only a column at its default

-- 1. PlanTierLimit.hrmsPerformanceEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsPerformanceEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsPerformanceEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsPerformanceEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsPerformanceEnabled` = FALSE;

-- 2. PlanTierLimit.hrmsPerformanceAdvancedEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsPerformanceAdvancedEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsPerformanceAdvancedEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsPerformanceAdvancedEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsPerformanceAdvancedEnabled` = FALSE;

-- 3. PlanTierLimit.hrmsHelpdeskEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsHelpdeskEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsHelpdeskEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsHelpdeskEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsHelpdeskEnabled` = FALSE;

-- 4. PlanTierLimit.hrmsExpensesEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsExpensesEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsExpensesEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsExpensesEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsExpensesEnabled` = FALSE;

-- 5. PlanTierLimit.hrmsAssetsEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsAssetsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsAssetsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsAssetsEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsAssetsEnabled` = FALSE;
