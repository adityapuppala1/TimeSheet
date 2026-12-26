-- HRMS programme phase 9, Insights and roster (docs/superpowers/plans/2026-12-26-hrms-insights-roster.md D22 to D28).
--
-- What:
--   1. Two switches on `GlobalAttendanceSettings`: the roster (off) and swaps (on, without effect while the roster is off).
--   2. The roster tables and the HR reminder table. UNIQUE AttendanceRosterWeek(managerId, weekStart), AttendanceRosterDay(userId, date)
--      and HrInsightReminder(factCode, day): one row each.
--
-- No FK (1b D6): people are plain ids. No permission key, no sealed column, no data change.
--
-- Idempotent: each ADD COLUMN and CREATE TABLE runs only while information_schema lacks it, through PREPARE.
-- @rerunnable

-- 1. The switches.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'rosterEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `rosterEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'rosterSwapsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `rosterSwapsEnabled` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2.1. AttendanceRosterTeam.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRosterTeam'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `AttendanceRosterTeam` (
    `managerId` VARCHAR(191) NOT NULL,
    `needsVersion` INTEGER NOT NULL DEFAULT 0,
    `needs` JSON NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`managerId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2.2. AttendanceRosterWeek.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRosterWeek'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `AttendanceRosterWeek` (
    `id` VARCHAR(191) NOT NULL,
    `managerId` VARCHAR(191) NOT NULL,
    `weekStart` DATE NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `draft` JSON NULL,
    `publishedAt` DATETIME(3) NULL,
    `publishedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AttendanceRosterWeek_managerId_weekStart_key`(`managerId`, `weekStart`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2.3. AttendanceRosterDay.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRosterDay'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `AttendanceRosterDay` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `managerId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(10) NOT NULL,
    `shiftId` VARCHAR(191) NULL,
    `shiftName` VARCHAR(80) NULL,
    `startMinute` INTEGER NULL,
    `endMinute` INTEGER NULL,
    `breakMinutes` INTEGER NULL,
    `graceMinutes` INTEGER NULL,
    `shiftWeekdays` JSON NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AttendanceRosterDay_userId_date_key`(`userId`, `date`),
    INDEX `AttendanceRosterDay_managerId_date_idx`(`managerId`, `date`),
    INDEX `AttendanceRosterDay_shiftId_date_idx`(`shiftId`, `date`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2.4. AttendanceRosterSwap.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AttendanceRosterSwap'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `AttendanceRosterSwap` (
    `id` VARCHAR(191) NOT NULL,
    `managerId` VARCHAR(191) NOT NULL,
    `askerId` VARCHAR(191) NOT NULL,
    `colleagueId` VARCHAR(191) NOT NULL,
    `firstDate` DATE NOT NULL,
    `date` DATE NOT NULL,
    `otherDate` DATE NULL,
    `days` JSON NOT NULL,
    `status` VARCHAR(12) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `note` VARCHAR(300) NULL,
    `decisionNote` VARCHAR(300) NULL,
    `decidedById` VARCHAR(191) NULL,
    `answeredAt` DATETIME(3) NULL,
    `decidedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AttendanceRosterSwap_managerId_status_idx`(`managerId`, `status`),
    INDEX `AttendanceRosterSwap_askerId_status_idx`(`askerId`, `status`),
    INDEX `AttendanceRosterSwap_colleagueId_status_idx`(`colleagueId`, `status`),
    INDEX `AttendanceRosterSwap_status_firstDate_idx`(`status`, `firstDate`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2.5. HrInsightReminder.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrInsightReminder'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrInsightReminder` (
    `id` VARCHAR(191) NOT NULL,
    `factCode` VARCHAR(40) NOT NULL,
    `day` DATE NOT NULL,
    `people` INTEGER NOT NULL,
    `sentById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrInsightReminder_factCode_day_key`(`factCode`, `day`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
