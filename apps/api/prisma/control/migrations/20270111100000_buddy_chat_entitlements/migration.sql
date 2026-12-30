-- Buddy Chat on the plan-tier matrix: four modules and three limits.
--
-- Same pattern as 20261227200000_hrms_modules_wiring_entitlements: the seed never re-runs on an existing install, so these UPDATEs
-- set the values there; a fresh install gets them from PLAN_TIER_LIMITS (tests/unit/buddy-surfaces.test.ts pins that they agree).
-- Columns default to false and 0, Starter's values. Starter can never have Buddy Chat, so no UPDATE touches it.
--
-- Nothing changes for users: each workspace has to switch Buddy Chat on for itself, and it starts off.
--
-- @rerunnable: each column is added only when missing, each UPDATE touches only a column at its default

-- 1. PlanTierLimit.buddyChatEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyChatEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyChatEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyChatEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `buddyChatEnabled` = FALSE;

-- 2. PlanTierLimit.buddyGroupsEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyGroupsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyGroupsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyGroupsEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `buddyGroupsEnabled` = FALSE;

-- 3. PlanTierLimit.buddyFilesEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyFilesEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyFilesEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyFilesEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `buddyFilesEnabled` = FALSE;

-- 4. PlanTierLimit.buddyAiEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyAiEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyAiEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyAiEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `buddyAiEnabled` = FALSE;

-- 5. PlanTierLimit.buddyMaxGroupSize.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyMaxGroupSize'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyMaxGroupSize` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyMaxGroupSize` = 200
WHERE `tier` = 'TEAM'
  AND `buddyMaxGroupSize` = 0;

UPDATE `PlanTierLimit`
SET `buddyMaxGroupSize` = 1000
WHERE `tier` = 'ENTERPRISE'
  AND `buddyMaxGroupSize` = 0;

-- 6. PlanTierLimit.buddyMaxFileMb.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyMaxFileMb'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyMaxFileMb` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyMaxFileMb` = 100
WHERE `tier` = 'TEAM'
  AND `buddyMaxFileMb` = 0;

UPDATE `PlanTierLimit`
SET `buddyMaxFileMb` = 250
WHERE `tier` = 'ENTERPRISE'
  AND `buddyMaxFileMb` = 0;

-- 7. PlanTierLimit.buddyStorageMb.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyStorageMb'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyStorageMb` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyStorageMb` = 10240
WHERE `tier` = 'TEAM'
  AND `buddyStorageMb` = 0;

UPDATE `PlanTierLimit`
SET `buddyStorageMb` = 102400
WHERE `tier` = 'ENTERPRISE'
  AND `buddyStorageMb` = 0;
