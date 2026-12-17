-- 7.6 HR policies: gender-restricted leave types (maternity for women, paternity for men).
--
-- User.gender: NULL = not recorded. LeaveType.scopeGenders: JSON array, NULL = everyone (today's
-- behaviour). Nothing changes until an admin restricts a type and records people's gender.
--
-- Idempotent through the house information_schema + PREPARE guard.
-- @rerunnable

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'gender'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `gender` ENUM(''FEMALE'', ''MALE'', ''OTHER'') NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'scopeGenders'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `scopeGenders` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
