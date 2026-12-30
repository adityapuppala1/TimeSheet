-- Buddy Chat, phase 3: how far the search table of a chat is filled and cleaned, and which server works on it.
--
-- Only new columns, all with a value for the rows that exist: 0 means that nothing was done yet, so the messages that are there are indexed
-- in the background (services/buddy/search/fill.ts).
--
-- @rerunnable: each column is added only when it is missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'indexedChangeSeq'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `indexedChangeSeq` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'cleanedChangeSeq'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `cleanedChangeSeq` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'indexingUntil'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `indexingUntil` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
