-- Buddy Chat, phase 4: when a virus scanner that was trusted turns out not to work, what it passed since its last good test is closed and checked again. And a picture
-- that ended the server while it was drawn is not drawn again and again.
--
-- Only new columns and two indexes, empty or 0 for the rows that exist.
--
-- @rerunnable: each column and index is added only when it is missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyBlob' AND COLUMN_NAME = 'doubtAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyBlob` ADD COLUMN `doubtAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyFileState' AND COLUMN_NAME = 'goodAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyFileState` ADD COLUMN `goodAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyFileState' AND COLUMN_NAME = 'failures'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyFileState` ADD COLUMN `failures` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyFile' AND COLUMN_NAME = 'draws'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyFile` ADD COLUMN `draws` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyFileState' AND COLUMN_NAME = 'closeFrom'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyFileState` ADD COLUMN `closeFrom` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyBlob' AND INDEX_NAME = 'BuddyBlob_doubtAt_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `BuddyBlob_doubtAt_idx` ON `BuddyBlob`(`doubtAt`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyBlob' AND INDEX_NAME = 'BuddyBlob_scannedAt_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `BuddyBlob_scannedAt_idx` ON `BuddyBlob`(`scannedAt`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
