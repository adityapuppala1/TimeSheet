-- HRMS programme phase 5, Joining and assets: columns that the review of the phase asked for.
--
-- What: three columns, each NULL or with a default, so rows written before stay as they are.
--   1. HrJoinerPortal.accessEndedAt.
--   2. HrJoinerDetails.attempts.
--   3. HrLetter.filingTriedAt.
-- No table, no key, no sealed column, no data change.
--
-- Idempotent: each ADD COLUMN runs only while information_schema lacks the column, through PREPARE.
-- @rerunnable

-- 1. HR ended the joiner's access: no mail with a link goes out until HR sends a new one.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerPortal' AND COLUMN_NAME = 'accessEndedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrJoinerPortal` ADD COLUMN `accessEndedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. Failed tries to raise the request for the sealed details; the worker stops at a limit.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerDetails' AND COLUMN_NAME = 'attempts'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrJoinerDetails` ADD COLUMN `attempts` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The last try to file an issued letter: the hourly run takes the longest untried first.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrLetter' AND COLUMN_NAME = 'filingTriedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrLetter` ADD COLUMN `filingTriedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
