-- 7.6 HR policies: leave granted per event (maternity, paternity, bereavement).
--
-- LeaveType.grantedPerEvent: such a type is not an annual allowance, so the lapse forecast, the
-- liability report and the lapse reminders leave it out. Default false keeps today's behaviour.
--
-- Idempotent through the house information_schema + PREPARE guard.
-- @rerunnable

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'grantedPerEvent'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `grantedPerEvent` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
