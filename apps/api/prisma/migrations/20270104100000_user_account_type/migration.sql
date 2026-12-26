-- Account tag: who an account belongs to (HRMS round 3, part B).
--
-- What:
--   1. `User`.`accountType`: EMPLOYEE (default), EXTERNAL or SYSTEM. Only EMPLOYEE counts in payroll, attendance, leave, HR lists and
--      reports. Everybody who is there today stays EMPLOYEE.
--   2. Service accounts ("@system.local") and AI identities (`isAgent`) become SYSTEM. SYSTEM can be neither chosen nor changed by hand,
--      so running this again changes nothing that a person decided.
--
-- No FK, no row removed. Locked payroll months keep their saved figures; nothing here touches them.
--
-- Idempotent: ADD COLUMN runs only while information_schema lacks the column, through PREPARE; the UPDATE only touches rows not yet tagged.
-- @rerunnable

-- 1. The tag.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'accountType'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `accountType` ENUM(''EMPLOYEE'', ''EXTERNAL'', ''SYSTEM'') NOT NULL DEFAULT ''EMPLOYEE''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The accounts that are not people.
UPDATE `User`
SET `accountType` = 'SYSTEM'
WHERE `accountType` <> 'SYSTEM' AND (`isAgent` = 1 OR `email` LIKE '%@system.local');
