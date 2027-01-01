-- Welcome moments on the phone Home (packages/shared/src/welcome-moments.ts, services/welcome-moments).
--
-- What: two switches in the attendance settings, a person's own day and the holidays of their calendar. One switch for AI that drafts a design.
-- `HolidayWelcome`, one row for a holiday whose design was changed, switched off or drafted: no row means the design that comes with the app.
-- The key is made from the holiday's name, so a calendar that is uploaded again finds its designs. No foreign key: who saved it is kept as an id.
--
-- Additive. The switches are on: both only show what the workspace already has, and AI is asked only when an admin presses a button.
-- @rerunnable: tables and columns are created only when missing

CREATE TABLE IF NOT EXISTS `HolidayWelcome` (
  `id` VARCHAR(191) NOT NULL,
  `key` VARCHAR(80) NOT NULL,
  `title` VARCHAR(120) NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT true,
  `source` VARCHAR(16) NOT NULL DEFAULT 'BUILT_IN',
  `liveRecipe` JSON NULL,
  `draftRecipe` JSON NULL,
  `aiProblem` VARCHAR(300) NULL,
  `aiUntil` DATETIME(3) NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `HolidayWelcome_key_key` (`key`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'ownDayWelcomeEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `ownDayWelcomeEnabled` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'holidayWelcomeEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `holidayWelcomeEnabled` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAISettings' AND COLUMN_NAME = 'holidayWelcomeDesignsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAISettings` ADD COLUMN `holidayWelcomeDesignsEnabled` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
