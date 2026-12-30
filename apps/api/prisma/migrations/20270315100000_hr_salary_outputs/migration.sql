-- Salary and tax, step 3: what comes out of an approved month, final settlements and the yearly bonus. Four new columns and four new tables; nothing existing
-- is changed or moved. Every run there is becomes one of the kind MONTH, which it was.
--
-- A file that was made leaves a row here and nothing else: kind, run, fingerprint, who and when. Its content is stored nowhere. The
-- permission is added to the list and given to NO role, not even the super admin's: a super admin names people instead.
--
-- @rerunnable: the columns and the permission are added only when missing, the tables are made only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalarySettings' AND COLUMN_NAME = 'fileIds'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalarySettings` ADD COLUMN `fileIds` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrSalaryFile` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `month` VARCHAR(7) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `formatId` VARCHAR(191) NULL,
    `formatName` VARCHAR(80) NULL,
    `numbers` BOOLEAN NOT NULL DEFAULT false,
    `reasonEnc` TEXT NULL,
    `afterPayment` BOOLEAN NOT NULL DEFAULT false,
    `part` VARCHAR(10) NULL,
    `rowCount` INTEGER NOT NULL,
    `fingerprint` VARCHAR(64) NOT NULL,
    `sha256` VARCHAR(64) NOT NULL,
    `madeById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrSalaryFile_runId_idx`(`runId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A table that an earlier version of this file made has no such columns.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryFile' AND COLUMN_NAME = 'afterPayment'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryFile` ADD COLUMN `afterPayment` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryFile' AND COLUMN_NAME = 'part'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryFile` ADD COLUMN `part` VARCHAR(10) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryRun' AND COLUMN_NAME = 'kind'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryRun` ADD COLUMN `kind` VARCHAR(12) NOT NULL DEFAULT ''MONTH''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Who threw a run away, and when: the approver of the next one sees it.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryRun' AND COLUMN_NAME = 'discardedById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryRun` ADD COLUMN `discardedById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryRun' AND COLUMN_NAME = 'discardedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryRun` ADD COLUMN `discardedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrSalarySettlement` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `exitId` VARCHAR(191) NOT NULL,
    `liveKey` VARCHAR(191) NULL,
    `lastDay` VARCHAR(10) NOT NULL,
    `decisionsEnc` TEXT NULL,
    `decidedById` VARCHAR(191) NULL,
    `wagesDueOn` VARCHAR(10) NULL,
    `gratuityDueOn` VARCHAR(10) NULL,
    `wagesPaidOn` VARCHAR(10) NULL,
    `wagesRef` VARCHAR(80) NOT NULL DEFAULT '',
    `gratuityPaidOn` VARCHAR(10) NULL,
    `gratuityRef` VARCHAR(80) NOT NULL DEFAULT '',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalarySettlement_liveKey_key`(`liveKey`),
    INDEX `HrSalarySettlement_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryBonusYear` (
    `id` VARCHAR(191) NOT NULL,
    `firstMonth` VARCHAR(7) NOT NULL,
    `liveKey` VARCHAR(7) NULL,
    `state` VARCHAR(12) NOT NULL DEFAULT 'NEW',
    `version` INTEGER NOT NULL DEFAULT 1,
    `trial` BOOLEAN NOT NULL DEFAULT false,
    `decisionsEnc` MEDIUMTEXT NULL,
    `decidedById` VARCHAR(191) NULL,
    `replacedEnc` MEDIUMTEXT NULL,
    `stopped` VARCHAR(500) NULL,
    `touchedIds` JSON NOT NULL,
    `startedById` VARCHAR(191) NOT NULL,
    `sentById` VARCHAR(191) NULL,
    `sentBackReasonEnc` TEXT NULL,
    `approvedById` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `discardedById` VARCHAR(191) NULL,
    `discardedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalaryBonusYear_liveKey_key`(`liveKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The table of a first version of this file has none of these four.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryBonusYear' AND COLUMN_NAME = 'decidedById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryBonusYear` ADD COLUMN `decidedById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryBonusYear' AND COLUMN_NAME = 'replacedEnc'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryBonusYear` ADD COLUMN `replacedEnc` MEDIUMTEXT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryBonusYear' AND COLUMN_NAME = 'discardedById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryBonusYear` ADD COLUMN `discardedById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalaryBonusYear' AND COLUMN_NAME = 'discardedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalaryBonusYear` ADD COLUMN `discardedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrSalaryBonusLine` (
    `id` VARCHAR(191) NOT NULL,
    `bonusId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(12) NOT NULL,
    `dataEnc` MEDIUMTEXT NULL,
    `itemId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrSalaryBonusLine_userId_idx`(`userId`),
    UNIQUE INDEX `HrSalaryBonusLine_bonusId_userId_key`(`bonusId`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `Permission` (`id`, `key`, `description`)
SELECT UUID(), 'hr:salary:files', 'Make the files of an approved salary month' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = 'hr:salary:files');
