-- User.department: a display-only department name, edited like designation.
-- Guarded because it fans out to every tenant database and a re-run must be a no-op: the column is
-- added only when it is not there yet.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'department'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `department` VARCHAR(80) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
