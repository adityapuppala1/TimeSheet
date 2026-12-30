-- Salary and tax, step 2: choice of regime, declaration, claims, earlier employers and proofs of a tax year.
--
-- Five new tables and one new column; nothing existing is changed or moved. Every amount is sealed, and so is what a claim is for. The
-- permission is added to the list and given to NO role, not even the super admin's: a super admin names people instead.
--
-- @rerunnable: the column and the permission are added only when missing, tables are made only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrSalarySettings' AND COLUMN_NAME = 'proofIds'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrSalarySettings` ADD COLUMN `proofIds` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrSalaryDeclaration` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `taxYear` VARCHAR(7) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `submittedAt` DATETIME(3) NULL,
    `openUntil` VARCHAR(10) NULL,
    `openedById` VARCHAR(191) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrSalaryDeclaration_userId_taxYear_key`(`userId`, `taxYear`),
    INDEX `HrSalaryDeclaration_taxYear_idx`(`taxYear`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryTaxChoice` (
    `id` VARCHAR(191) NOT NULL,
    `declarationId` VARCHAR(191) NOT NULL,
    `liveKey` VARCHAR(191) NULL,
    `regime` VARCHAR(3) NOT NULL,
    `chosenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrSalaryTaxChoice_liveKey_key`(`liveKey`),
    INDEX `HrSalaryTaxChoice_declarationId_idx`(`declarationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryClaim` (
    `id` VARCHAR(191) NOT NULL,
    `declarationId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(9) NOT NULL,
    `detailsEnc` TEXT NULL,
    `reasonEnc` TEXT NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `withdrawnAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrSalaryClaim_declarationId_idx`(`declarationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryPreviousIncome` (
    `id` VARCHAR(191) NOT NULL,
    `declarationId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(9) NOT NULL,
    `detailsEnc` TEXT NULL,
    `reasonEnc` TEXT NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `withdrawnAt` DATETIME(3) NULL,
    `replacesId` VARCHAR(191) NULL,
    `releasedAt` DATETIME(3) NULL,
    `releasedById` VARCHAR(191) NULL,
    `changeReasonEnc` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrSalaryPreviousIncome_declarationId_idx`(`declarationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSalaryProof` (
    `id` VARCHAR(191) NOT NULL,
    `declarationId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `nameEnc` TEXT NULL,
    `mime` VARCHAR(100) NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `sha256` VARCHAR(64) NULL,
    `storageKey` VARCHAR(191) NULL,
    `dataKeyEnc` TEXT NULL,
    `shreddedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrSalaryProof_declarationId_idx`(`declarationId`),
    INDEX `HrSalaryProof_itemId_idx`(`itemId`),
    INDEX `HrSalaryProof_shreddedAt_idx`(`shreddedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `Permission` (`id`, `key`, `description`)
SELECT UUID(), 'hr:salary:proofs', 'Check tax declarations and their proofs' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = 'hr:salary:proofs');
