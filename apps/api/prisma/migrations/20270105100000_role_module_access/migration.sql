-- Roles & access (HRMS round 3, part D): which roles must not reach which module or sub-module.
--
-- `GlobalNotificationSettings`.`roleModuleDenies` is a deny list, like `emailRoleMutes`. It stays NULL here, so nobody loses anything
-- on an upgrade: access changes only when a super admin switches something off.
--
-- @rerunnable: the column is added only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'roleModuleDenies'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalNotificationSettings` ADD COLUMN `roleModuleDenies` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
