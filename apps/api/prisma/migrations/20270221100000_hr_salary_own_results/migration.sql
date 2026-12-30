-- Salary and tax: "People can see their own results". Off for every workspace until a super admin switches it on.
--
-- @rerunnable: the column is added only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalarySettings' AND COLUMN_NAME = 'peopleSeeOwn'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalarySettings` ADD COLUMN `peopleSeeOwn` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
