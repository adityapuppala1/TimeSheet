-- Salary and tax, step 1a: the switch of the module, its tables, and which month's salary pays an expense batch.
--
-- Eight new tables and three new columns; nothing existing is changed or moved. Every amount is sealed. The four permissions are added to
-- the list and given to NO role, not even the super admin's: a super admin names people in the settings of the module instead.
--
-- @rerunnable: a column, an index and a permission are added only when missing, tables are made only when missing

-- HrmsSettings.salaryEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'salaryEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `salaryEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- HrExpenseBatch.salaryMonth.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseBatch' AND COLUMN_NAME = 'salaryMonth'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExpenseBatch` ADD COLUMN `salaryMonth` VARCHAR(7) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- HrExpenseBatch.salaryRunId.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseBatch' AND COLUMN_NAME = 'salaryRunId'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExpenseBatch` ADD COLUMN `salaryRunId` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseBatch' AND INDEX_NAME = 'HrExpenseBatch_salaryMonth_idx'
);
SET @sql := IF(@idx = 0, 'CREATE INDEX `HrExpenseBatch_salaryMonth_idx` ON `HrExpenseBatch`(`salaryMonth`)', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrSalarySettings` (
    `id` VARCHAR(16) NOT NULL DEFAULT 'default',
    `version` INTEGER NOT NULL DEFAULT 1,
    `prepareIds` JSON NOT NULL,
    `approveIds` JSON NOT NULL,
    `setupIds` JSON NOT NULL,
    `viewIds` JSON NOT NULL,
    `keepYears` INTEGER NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryEntry` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(14) NOT NULL,
    `subject` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `fromMonth` VARCHAR(7) NOT NULL,
    `state` VARCHAR(10) NOT NULL,
    `liveKey` VARCHAR(64) NULL,
    `values` JSON NULL,
    `detailsEnc` TEXT NULL,
    `proposedById` VARCHAR(191) NOT NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `noteEnc` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalaryEntry_liveKey_key`(`liveKey`),
    INDEX `HrSalaryEntry_kind_state_fromMonth_idx`(`kind`, `state`, `fromMonth`),
    INDEX `HrSalaryEntry_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryItem` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(10) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `month` VARCHAR(7) NOT NULL,
    `state` VARCHAR(8) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `detailsEnc` TEXT NULL,
    `writerIds` JSON NOT NULL,
    `fromRunId` VARCHAR(191) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrSalaryItem_state_month_idx`(`state`, `month`),
    INDEX `HrSalaryItem_userId_kind_idx`(`userId`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryGiveUp` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NULL,
    `correctionId` VARCHAR(191) NULL,
    `how` VARCHAR(8) NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `inRunId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrSalaryGiveUp_inRunId_idx`(`inRunId`),
    INDEX `HrSalaryGiveUp_correctionId_idx`(`correctionId`),
    INDEX `HrSalaryGiveUp_itemId_idx`(`itemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryMovement` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `month` VARCHAR(7) NOT NULL,
    `amountsEnc` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrSalaryMovement_runId_idx`(`runId`),
    UNIQUE INDEX `HrSalaryMovement_itemId_runId_key`(`itemId`, `runId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryRun` (
    `id` VARCHAR(191) NOT NULL,
    `month` VARCHAR(7) NOT NULL,
    `liveKey` VARCHAR(7) NULL,
    `state` VARCHAR(12) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `trial` BOOLEAN NOT NULL DEFAULT true,
    `snapshotId` VARCHAR(191) NULL,
    `snapshotVersion` INTEGER NULL,
    `calcId` VARCHAR(191) NULL,
    `pendingCalcId` VARCHAR(191) NULL,
    `heartbeatAt` DATETIME(3) NULL,
    `done` INTEGER NOT NULL DEFAULT 0,
    `total` INTEGER NOT NULL DEFAULT 0,
    `saltEnc` TEXT NULL,
    `factsMac` VARCHAR(64) NULL,
    `fingerprint` VARCHAR(64) NULL,
    `totalsEnc` TEXT NULL,
    `outOfDate` BOOLEAN NOT NULL DEFAULT false,
    `stopped` TEXT NULL,
    `touchedIds` JSON NOT NULL,
    `payBy` JSON NOT NULL,
    `ruleIds` JSON NOT NULL,
    `engineVersion` INTEGER NULL,
    `startedById` VARCHAR(191) NOT NULL,
    `sentById` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NULL,
    `approvedById` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `factsAt` DATETIME(3) NULL,
    `sentBackReasonEnc` TEXT NULL,
    `paidOn` VARCHAR(10) NULL,
    `reference` VARCHAR(80) NOT NULL DEFAULT '',
    `paidById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalaryRun_liveKey_key`(`liveKey`),
    INDEX `HrSalaryRun_month_idx`(`month`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryResult` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `calcId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(8) NOT NULL,
    `refusalCode` VARCHAR(40) NULL,
    `refusalEnc` TEXT NULL,
    `mac` VARCHAR(64) NOT NULL,
    `ruleIds` JSON NOT NULL,
    `engineVersion` INTEGER NOT NULL,
    `inputEnc` MEDIUMTEXT NULL,
    `resultEnc` MEDIUMTEXT NULL,
    `sumsEnc` TEXT NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrSalaryResult_runId_userId_idx`(`runId`, `userId`),
    INDEX `HrSalaryResult_userId_idx`(`userId`),
    UNIQUE INDEX `HrSalaryResult_calcId_userId_key`(`calcId`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryNote` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `mac` VARCHAR(64) NOT NULL DEFAULT '',
    `noteEnc` TEXT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalaryNote_runId_userId_code_key`(`runId`, `userId`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryCorrection` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `forMonth` VARCHAR(7) NOT NULL,
    `state` VARCHAR(10) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `openKey` VARCHAR(199) NULL,
    `mac` VARCHAR(64) NOT NULL,
    `detailsEnc` MEDIUMTEXT NULL,
    `noteEnc` TEXT NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `inRunId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalaryCorrection_openKey_key`(`openKey`),
    INDEX `HrSalaryCorrection_userId_forMonth_idx`(`userId`, `forMonth`),
    INDEX `HrSalaryCorrection_state_idx`(`state`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `Permission` (`id`, `key`, `description`)
SELECT UUID(), 'hr:salary:prepare', 'Work out and send a salary run, enter loans, recoveries and payments' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = 'hr:salary:prepare');
INSERT INTO `Permission` (`id`, `key`, `description`)
SELECT UUID(), 'hr:salary:approve', 'Approve a salary run or send it back' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = 'hr:salary:approve');
INSERT INTO `Permission` (`id`, `key`, `description`)
SELECT UUID(), 'hr:salary:setup', 'Set up salary and tax' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = 'hr:salary:setup');
INSERT INTO `Permission` (`id`, `key`, `description`)
SELECT UUID(), 'hr:salary:view', 'See salary results and totals' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = 'hr:salary:view');
