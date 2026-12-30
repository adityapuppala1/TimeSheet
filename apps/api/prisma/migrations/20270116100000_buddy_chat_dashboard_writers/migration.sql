-- Buddy Chat, phase 2: an index for the dashboard's count of a day.
--
-- How many messages were written on a day, and by how many people, is counted every ten minutes. Without this index the database reads every
-- message there is; with it, only the index entries of that day. Nothing else changes, and the count is right without it too, only slower.
--
-- @rerunnable: the index is created only when it is missing

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyMessage' AND INDEX_NAME = 'BuddyMessage_kind_sentAt_senderId_idx'
);
SET @sql := IF(@idx = 0,
  'ALTER TABLE `BuddyMessage` ADD INDEX `BuddyMessage_kind_sentAt_senderId_idx`(`kind`, `sentAt`, `senderId`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
