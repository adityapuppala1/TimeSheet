-- News that should reach everybody (docs/superpowers/plans/2027-01-02-daily-use.md, section 6; services/company-news/).
--
-- What:
--   1. `PushPersonChoice.news`: the choice "Company news and celebrations", on. Until now HR announcements, surveys, training and policies came under
--      "Everything else", so whoever switched that off keeps them off.
--   2. `PushSettings.news...`: one switch of the workspace for each kind of notice, on.
--   3. `CompanyNewsSent`: one row for one person and one piece of news, written together with the notice. Its key makes two servers tell it once.
-- No foreign keys, as with `PushDevice`: it holds ids only, and is deleted after some weeks (services/company-news/deliver.ts).
--
-- Additive.
-- @rerunnable: a table and a column are created only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushPersonChoice' AND COLUMN_NAME = 'news'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushPersonChoice` ADD COLUMN `news` BOOLEAN NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
-- Empty means "not copied yet", so a run that stopped in between goes on where it was, and one that is repeated later changes nobody's choice.
ALTER TABLE `PushPersonChoice` ALTER COLUMN `news` SET DEFAULT true;
UPDATE `PushPersonChoice` SET `news` = `other` WHERE `news` IS NULL;
ALTER TABLE `PushPersonChoice` MODIFY COLUMN `news` BOOLEAN NOT NULL DEFAULT true;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'newsOwnDay'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `newsOwnDay` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'newsTeamDay'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `newsTeamDay` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'newsWishes'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `newsWishes` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'newsColleague'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `newsColleague` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'newsHoliday'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `newsHoliday` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'newsClosing'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `newsClosing` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `CompanyNewsSent` (
  `kind` VARCHAR(16) NOT NULL,
  `about` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `runId` CHAR(36) NOT NULL,
  `sentAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `CompanyNewsSent_sentAt_idx` (`sentAt`),
  PRIMARY KEY (`kind`, `about`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
