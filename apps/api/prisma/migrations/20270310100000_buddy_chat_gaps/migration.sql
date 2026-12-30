-- Buddy Chat, what was missing in the first release:
--   a person can hide what they have read, and whether they are there. Both are off, so nothing changes for anybody until they choose it;
--   a group can have a picture, and its owners decide who may add people. Groups that exist go on as they are: owners and admins add people.
--
-- @rerunnable: columns are added only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyPersonChoice' AND COLUMN_NAME = 'hideReads'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyPersonChoice` ADD COLUMN `hideReads` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyPersonChoice' AND COLUMN_NAME = 'hideStatus'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyPersonChoice` ADD COLUMN `hideStatus` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'pictureId'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `pictureId` VARCHAR(36) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'pictureAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `pictureAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'whoCanAdd'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `whoCanAdd` VARCHAR(16) NOT NULL DEFAULT ''ADMINS''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- What a file is for: every one there is belongs to a message.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyFile' AND COLUMN_NAME = 'purpose'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyFile` ADD COLUMN `purpose` VARCHAR(16) NOT NULL DEFAULT ''MESSAGE''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
