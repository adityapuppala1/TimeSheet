-- Buddy Chat, phase 2: a former member does not see what was edited or reacted to after they left. Decided by the chat's change
-- number, like the last message they see: a time could be the same on both sides of leaving.
--
-- Only new columns. What was edited or reacted to before this gets the highest number it can have had, so a former member may see
-- less of it, never more. Whoever left before this has no number, which counts as 0.
--
-- @rerunnable: each column is added only when it is missing, and the numbers are filled in only where there is none

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChatMember' AND COLUMN_NAME = 'toChangeSeq'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChatMember` ADD COLUMN `toChangeSeq` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyMessage' AND COLUMN_NAME = 'editChangeSeq'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyMessage` ADD COLUMN `editChangeSeq` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyReaction' AND COLUMN_NAME = 'changeSeq'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyReaction` ADD COLUMN `changeSeq` INTEGER NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `BuddyMessage` SET `editChangeSeq` = `changeSeq` WHERE `editedAt` IS NOT NULL AND `editChangeSeq` = 0;

UPDATE `BuddyReaction` r JOIN `BuddyMessage` m ON m.`chatId` = r.`chatId` AND m.`seq` = r.`seq` SET r.`changeSeq` = m.`changeSeq` WHERE r.`changeSeq` = 0;
