-- 7.6 HR policies (work from home, probation, exit encashment, leave notice and purposes).
--
-- Every new column is NULL or has a default that keeps today's behaviour: work from home and
-- probation are OFF, no leave type has a notice rule, purposes or calendar-day counting, and
-- exit encashment is not configured. Nothing changes until a super admin opts in under
-- Settings -> Attendance & Leave (and the plan has hrPoliciesEnabled).
--
-- WorkFromHomeRequest: one row per request; see schema.prisma for the rules.
--
-- Idempotent through the house information_schema + PREPARE guard.
-- @rerunnable

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'workMode'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `workMode` ENUM(''OFFICE'', ''REMOTE'', ''HYBRID'') NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'probationEndDate'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `probationEndDate` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'probationConfirmedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `probationConfirmedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'probationReminderFor'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `probationReminderFor` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'lastWorkingDate'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `lastWorkingDate` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'wfhEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `wfhEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'wfhDaysPerQuarter'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `wfhDaysPerQuarter` INTEGER NOT NULL DEFAULT 6',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'wfhWorkModes'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `wfhWorkModes` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'wfhRequiresApproval'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `wfhRequiresApproval` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'wfhOverQuotaRule'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `wfhOverQuotaRule` ENUM(''BLOCK'', ''ALLOW_FLAGGED'') NOT NULL DEFAULT ''BLOCK''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'probationEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `probationEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'probationMonths'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `probationMonths` INTEGER NOT NULL DEFAULT 3',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'probationReminderDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `probationReminderDays` INTEGER NOT NULL DEFAULT 14',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'exitEncashmentMaxDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `exitEncashmentMaxDays` DECIMAL(5, 2) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'countCalendarDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `countCalendarDays` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'minNoticeWorkingDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `minNoticeWorkingDays` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'shortNoticeRule'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `shortNoticeRule` ENUM(''WARN'', ''BLOCK'') NOT NULL DEFAULT ''WARN''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'purposes'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `purposes` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveType' AND COLUMN_NAME = 'encashableOnExit'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveType` ADD COLUMN `encashableOnExit` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveRequest' AND COLUMN_NAME = 'purpose'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveRequest` ADD COLUMN `purpose` VARCHAR(80) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveRequest' AND COLUMN_NAME = 'shortNotice'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveRequest` ADD COLUMN `shortNotice` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaveRequest' AND COLUMN_NAME = 'noticeWorkingDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `LeaveRequest` ADD COLUMN `noticeWorkingDays` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `WorkFromHomeRequest` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `startDate` DATE NOT NULL,
    `endDate` DATE NOT NULL,
    `days` INTEGER NOT NULL,
    `dayKeys` JSON NOT NULL,
    `quarter` VARCHAR(7) NOT NULL,
    `reason` TEXT NULL,
    `status` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
    `overQuota` BOOLEAN NOT NULL DEFAULT false,
    `source` ENUM('WEB', 'IMPORT') NOT NULL DEFAULT 'WEB',
    `dedupeKey` VARCHAR(191) NULL,
    `approverId` VARCHAR(64) NULL,
    `decidedById` VARCHAR(64) NULL,
    `onBehalfOfId` VARCHAR(64) NULL,
    `decidedAt` DATETIME(3) NULL,
    `decisionNote` TEXT NULL,
    `overriddenBySuperAdmin` BOOLEAN NOT NULL DEFAULT false,
    `cancelledAt` DATETIME(3) NULL,
    `cancelledById` VARCHAR(64) NULL,
    `cancelReason` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `WorkFromHomeRequest_dedupeKey_key`(`dedupeKey`),
    INDEX `WorkFromHomeRequest_userId_quarter_status_idx`(`userId`, `quarter`, `status`),
    INDEX `WorkFromHomeRequest_userId_startDate_idx`(`userId`, `startDate`),
    INDEX `WorkFromHomeRequest_approverId_status_idx`(`approverId`, `status`),
    INDEX `WorkFromHomeRequest_status_startDate_endDate_idx`(`status`, `startDate`, `endDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @fk := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'WorkFromHomeRequest' AND CONSTRAINT_NAME = 'WorkFromHomeRequest_userId_fkey'
);
SET @sql := IF(@fk = 0,
  'ALTER TABLE `WorkFromHomeRequest` ADD CONSTRAINT `WorkFromHomeRequest_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
