-- Admin revoke: a SUPER_ADMIN may cancel approved leave, revoke an approved attendance correction, or
-- revoke a day's punch, with a reason. Leave/corrections record who and why; a revoked punch is kept
-- (voided) rather than deleted. Guarded per column: this fans out to every tenant database and a
-- re-run must be a no-op.

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRecord' AND COLUMN_NAME = 'voidedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceRecord` ADD COLUMN `voidedAt` DATETIME(3) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRecord' AND COLUMN_NAME = 'voidedById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceRecord` ADD COLUMN `voidedById` VARCHAR(64) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRecord' AND COLUMN_NAME = 'voidReason'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceRecord` ADD COLUMN `voidReason` VARCHAR(500) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRegularizationRequest' AND COLUMN_NAME = 'cancelledById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceRegularizationRequest` ADD COLUMN `cancelledById` VARCHAR(64) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRegularizationRequest' AND COLUMN_NAME = 'cancelReason'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceRegularizationRequest` ADD COLUMN `cancelReason` VARCHAR(500) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveRequest' AND COLUMN_NAME = 'cancelledById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveRequest` ADD COLUMN `cancelledById` VARCHAR(64) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveRequest' AND COLUMN_NAME = 'cancelReason'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveRequest` ADD COLUMN `cancelReason` VARCHAR(500) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
