-- Buddy Chat, phase 2: usage and health for super admins, and alerts.
--
-- 1. Four tables of numbers. None of them holds a person, a chat or a group: BuddyDailyTotal (one row a day and per measure, kept for 13
--    months), BuddyHealthMinute (what each server counted in a minute, kept for 3 days), BuddyDashboardState (one row: when things were
--    last counted, the storage estimate, the last night) and BuddyAlert (one row for each kind of problem).
-- 2. An index over who wrote when, so that counting the active people reads one entry for each person and not every message.
-- 3. The switch for the emails of these alerts, on, next to the others.
--
-- Nothing existing is changed.
--
-- @rerunnable: every table, the index and the column are created only when they are missing

CREATE TABLE IF NOT EXISTS `BuddyDailyTotal` (
    `day` VARCHAR(10) NOT NULL,
    `measure` VARCHAR(24) NOT NULL,
    `value` BIGINT NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`day`, `measure`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyHealthMinute` (
    `minute` INTEGER NOT NULL,
    `server` VARCHAR(36) NOT NULL,
    `sent` INTEGER NOT NULL DEFAULT 0,
    `failedSends` INTEGER NOT NULL DEFAULT 0,
    `opened` INTEGER NOT NULL DEFAULT 0,
    `openFailed` INTEGER NOT NULL DEFAULT 0,
    `reconnects` INTEGER NOT NULL DEFAULT 0,
    `slowClosed` INTEGER NOT NULL DEFAULT 0,
    `fastPeople` INTEGER NOT NULL DEFAULT 0,
    `connections` INTEGER NOT NULL DEFAULT 0,
    `people` INTEGER NOT NULL DEFAULT 0,
    `stalled` BOOLEAN NOT NULL DEFAULT false,
    `keysWrong` BOOLEAN NOT NULL DEFAULT false,
    `under100` INTEGER NOT NULL DEFAULT 0,
    `under300` INTEGER NOT NULL DEFAULT 0,
    `under1000` INTEGER NOT NULL DEFAULT 0,
    `under1500` INTEGER NOT NULL DEFAULT 0,
    `under5000` INTEGER NOT NULL DEFAULT 0,
    `under10000` INTEGER NOT NULL DEFAULT 0,
    `over10000` INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (`minute`, `server`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyDashboardState` (
    `id` VARCHAR(16) NOT NULL,
    `onSince` DATETIME(3) NULL,
    `checkedAt` DATETIME(3) NULL,
    `countingAt` DATETIME(3) NULL,
    `countedAt` DATETIME(3) NULL,
    `storageBytes` BIGINT NULL,
    `storageAt` DATETIME(3) NULL,
    `nightDay` VARCHAR(10) NULL,
    `nightAt` DATETIME(3) NULL,
    `nightOk` BOOLEAN NULL,
    `nightUnfinished` BOOLEAN NULL,
    `nightsFailed` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyAlert` (
    `code` VARCHAR(32) NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `since` DATETIME(3) NOT NULL,
    `lastBadAt` DATETIME(3) NOT NULL,
    `goodSince` DATETIME(3) NULL,
    `toldAt` DATETIME(3) NULL,
    `amount` INTEGER NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyMessage' AND INDEX_NAME = 'BuddyMessage_senderId_sentAt_idx'
);
SET @sql := IF(@idx = 0,
  'ALTER TABLE `BuddyMessage` ADD INDEX `BuddyMessage_senderId_sentAt_idx`(`senderId`, `sentAt`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailBuddyChatAlert'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalNotificationSettings` ADD COLUMN `emailBuddyChatAlert` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
