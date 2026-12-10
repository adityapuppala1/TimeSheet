-- Worked hours from punches (attendance-work-hours.ts) and a lateness grace per shift
-- (attendance-work-window.ts). Four workspace settings, the feature OFF by default so no existing
-- workspace sees anything new, and one AttendanceShift column whose default (0) is today's rule:
-- any punch-in after the start is late.
--
-- Idempotent through the house information_schema + PREPARE guard: it fans out to every tenant
-- database, and a re-run (or a tenant that already has a column) is a no-op.
-- @rerunnable

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'workHoursEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `workHoursEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'workHoursOvertimeAfterMinutes'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `workHoursOvertimeAfterMinutes` INTEGER NOT NULL DEFAULT 30',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'workHoursShortAfterMinutes'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `workHoursShortAfterMinutes` INTEGER NOT NULL DEFAULT 30',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'workHoursDayOffAsOvertime'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `workHoursDayOffAsOvertime` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceShift' AND COLUMN_NAME = 'graceMinutes'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AttendanceShift` ADD COLUMN `graceMinutes` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
