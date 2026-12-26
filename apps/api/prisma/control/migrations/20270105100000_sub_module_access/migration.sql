-- Sub-modules per plan tier (HRMS round 3, part E), and the exceptions of single workspaces.
--
-- Both stay NULL: every tier keeps every sub-module of the modules it includes until a platform admin switches one off.
--
-- @rerunnable: each column is added only when missing

-- 1. What a tier leaves out.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'subModuleDenies'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `subModuleDenies` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The exceptions of one workspace.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Organization' AND COLUMN_NAME = 'subModuleOverrides'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `Organization` ADD COLUMN `subModuleOverrides` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
