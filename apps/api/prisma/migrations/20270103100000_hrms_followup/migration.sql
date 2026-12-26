-- HRMS programme, follow-up of phases 8 and 9: leave days that a roster changes afterwards, and the sealed note of a pay decision.
--
-- What:
--   1. `LeaveRequest`.`countedDays`: the days the request was counted on when it was made, so that payroll pays what the balance was debited
--      also when a roster is published, changed or cleared afterwards. NULL = a request from before this column: payroll counts as it did.
--   2. `HrChangeRequest`.`decisionNoteEnc`: the note of a decision about pay, sealed. New notes of those kinds go only here; notes already in
--      `decisionNote` stay there and are still read.
--
-- No FK, no data change. Both columns are nullable.
--
-- Idempotent: each ADD COLUMN runs only while information_schema lacks the column, through PREPARE.
-- @rerunnable

-- 1. The counted days of a leave request.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveRequest' AND COLUMN_NAME = 'countedDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveRequest` ADD COLUMN `countedDays` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The sealed note of a decision about pay.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'decisionNoteEnc'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChangeRequest` ADD COLUMN `decisionNoteEnc` TEXT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
