-- Late marks: "Keep as is" for a CONFIRMED deduction flagged needsReview
-- (attendance-late-mark.service.ts#keepLateMark). A SUPER_ADMIN keeps the deduction with a reason;
-- the row records who, when and why, and the hourly evaluation never flags it again. No ledger write.
--
-- Three nullable columns on AttendanceLateMark; NULL on every existing row (nothing kept yet), so no
-- behaviour changes until someone uses the action.
--
-- Idempotent through the house information_schema + PREPARE guard.
-- @rerunnable

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceLateMark' AND COLUMN_NAME = 'reviewKeptAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceLateMark` ADD COLUMN `reviewKeptAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceLateMark' AND COLUMN_NAME = 'reviewKeptById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceLateMark` ADD COLUMN `reviewKeptById` VARCHAR(64) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceLateMark' AND COLUMN_NAME = 'reviewKeptReason'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceLateMark` ADD COLUMN `reviewKeptReason` VARCHAR(500) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
