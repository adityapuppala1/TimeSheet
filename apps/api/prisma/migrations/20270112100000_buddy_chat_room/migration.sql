-- Buddy Chat: room in the search table, an index for clearing it, and where a former member's view of a chat ends.
--
-- 1. `positions` had room for exactly one full block. Added twice, a position did not fit: strict mode refuses the write, other
--    modes cut it off without a word. The rule for the job that fills it stands at the model in schema.prisma.
-- 2. Old blocks are deleted by chat and block. The primary key has the word in between and can't find them.
-- 3. `toSeq`: what a former member may read is decided by message number, never by comparing times.
--
-- Nothing existing is lost: the column only gets wider, the new one starts empty. No workspace has chats yet.
--
-- @rerunnable: the column is widened only while it is smaller, the index and the new column are added only when missing

SET @size := (
  SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddySearchWord' AND COLUMN_NAME = 'positions'
);
SET @sql := IF(@size < 8192,
  'ALTER TABLE `BuddySearchWord` MODIFY COLUMN `positions` VARBINARY(8192) NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddySearchWord' AND INDEX_NAME = 'BuddySearchWord_chatId_block_idx'
);
SET @sql := IF(@idx = 0,
  'ALTER TABLE `BuddySearchWord` ADD INDEX `BuddySearchWord_chatId_block_idx`(`chatId`, `block`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyChatMember' AND COLUMN_NAME = 'toSeq'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyChatMember` ADD COLUMN `toSeq` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
