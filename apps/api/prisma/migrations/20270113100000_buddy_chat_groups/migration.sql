-- Buddy Chat, phase 2: who can send in a group, the group's name as a former member last saw it, and the words of a buddy request.
--
-- Nothing existing is changed: three new columns, two of them encrypted by the app. Every group so far lets everyone send.
--
-- @rerunnable: each column is added only when it is missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChat' AND COLUMN_NAME = 'whoCanSend'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChat` ADD COLUMN `whoCanSend` VARCHAR(16) NOT NULL DEFAULT ''EVERYONE''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChatMember' AND COLUMN_NAME = 'leftTitleEnc'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChatMember` ADD COLUMN `leftTitleEnc` BLOB NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyContact' AND COLUMN_NAME = 'noteEnc'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyContact` ADD COLUMN `noteEnc` TEXT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
