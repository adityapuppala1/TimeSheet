-- HRMS programme phase 2: positions, the headcount plan, requisitions and the approval requests that run on approval chains
-- (docs/superpowers/plans/2026-12-25-hrms-positions.md D2, D4, D7, D9, D10).
--
-- What:
--   1. `HrCodeCounter`: the next POS- and REQ- number, locked by the creating transaction. Its two rows are inserted here
--      once (INSERT IGNORE): a re-run never resets a counter.
--   2. `HrPosition`. UNIQUE (holderId): one person holds one position. NULLs never clash.
--   3. `HrHeadcountPlan`: approved headcount per department and calendar quarter; no row = not planned.
--   4. `HrRequisition`. UNIQUE (openKey): a position carries one requisition that is DRAFT, PENDING or APPROVED.
--   5. `HrApprovalRequest` and `HrApprovalStep`: one run of a chain, its steps copied at submission.
--   6. `HrmsSettings`: the two module switches (off), positionRequired and overBudgetRule.
--
-- No FK (1b D6): people are plain ids. Statuses and codes are VARCHAR, checked by the services.
--
-- Idempotent: each CREATE TABLE and ADD COLUMN runs only while information_schema has no such table or column, through
-- PREPARE, so a re-run does nothing.
-- @rerunnable

-- 1. HrCodeCounter.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCodeCounter'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCodeCounter` (
    `scope` VARCHAR(16) NOT NULL,
    `nextNumber` INTEGER NOT NULL,

    PRIMARY KEY (`scope`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('POSITION', 1), ('REQUISITION', 1);

-- 2. HrPosition.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPosition'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPosition` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `departmentId` VARCHAR(191) NOT NULL,
    `designationId` VARCHAR(191) NOT NULL,
    `gradeId` VARCHAR(191) NULL,
    `siteId` VARCHAR(191) NULL,
    `reportsToId` VARCHAR(191) NULL,
    `employmentType` VARCHAR(16) NOT NULL,
    `budgeted` BOOLEAN NOT NULL DEFAULT false,
    `status` VARCHAR(16) NOT NULL,
    `targetDate` DATE NULL,
    `replacementForId` VARCHAR(191) NULL,
    `reason` VARCHAR(500) NOT NULL,
    `holderId` VARCHAR(191) NULL,
    `vacantSince` DATE NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrPosition_code_key`(`code`),
    UNIQUE INDEX `HrPosition_holderId_key`(`holderId`),
    INDEX `HrPosition_departmentId_status_idx`(`departmentId`, `status`),
    INDEX `HrPosition_reportsToId_idx`(`reportsToId`),
    INDEX `HrPosition_replacementForId_idx`(`replacementForId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrHeadcountPlan.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrHeadcountPlan'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrHeadcountPlan` (
    `id` VARCHAR(191) NOT NULL,
    `departmentId` VARCHAR(191) NOT NULL,
    `year` INTEGER NOT NULL,
    `quarter` INTEGER NOT NULL,
    `approved` INTEGER NOT NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrHeadcountPlan_departmentId_year_quarter_key`(`departmentId`, `year`, `quarter`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. HrRequisition.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRequisition'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrRequisition` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `positionId` VARCHAR(191) NULL,
    `openKey` VARCHAR(191) NULL,
    `title` VARCHAR(120) NOT NULL,
    `departmentId` VARCHAR(191) NOT NULL,
    `siteId` VARCHAR(191) NULL,
    `openings` INTEGER NOT NULL,
    `employmentType` VARCHAR(16) NOT NULL,
    `reason` VARCHAR(16) NOT NULL,
    `replacesId` VARCHAR(191) NULL,
    `hireBy` DATE NOT NULL,
    `experienceMin` INTEGER NOT NULL,
    `experienceMax` INTEGER NULL,
    `skills` JSON NOT NULL,
    `justification` TEXT NOT NULL,
    `hiringManagerId` VARCHAR(191) NOT NULL,
    `description` TEXT NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `inBudget` BOOLEAN NULL,
    `requestedById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrRequisition_code_key`(`code`),
    UNIQUE INDEX `HrRequisition_openKey_key`(`openKey`),
    INDEX `HrRequisition_departmentId_status_idx`(`departmentId`, `status`),
    INDEX `HrRequisition_requestedById_idx`(`requestedById`),
    INDEX `HrRequisition_hiringManagerId_idx`(`hiringManagerId`),
    INDEX `HrRequisition_replacesId_idx`(`replacesId`),
    INDEX `HrRequisition_positionId_idx`(`positionId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5. HrApprovalRequest.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApprovalRequest'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrApprovalRequest` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `subjectId` VARCHAR(191) NOT NULL,
    `requestedById` VARCHAR(191) NOT NULL,
    `submittedById` VARCHAR(191) NOT NULL,
    `inBudget` BOOLEAN NOT NULL,
    `fallbackId` VARCHAR(191) NULL,
    `status` VARCHAR(16) NOT NULL,
    `openKey` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrApprovalRequest_openKey_key`(`openKey`),
    INDEX `HrApprovalRequest_subjectId_idx`(`subjectId`),
    INDEX `HrApprovalRequest_requestedById_idx`(`requestedById`),
    INDEX `HrApprovalRequest_status_idx`(`status`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6. HrApprovalStep.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApprovalStep'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrApprovalStep` (
    `id` VARCHAR(191) NOT NULL,
    `requestId` VARCHAR(191) NOT NULL,
    `sortOrder` INTEGER NOT NULL,
    `approver` VARCHAR(24) NOT NULL,
    `outcome` VARCHAR(24) NOT NULL,
    `personId` VARCHAR(191) NULL,
    `movedFromId` VARCHAR(191) NULL,
    `escalateAfterDays` INTEGER NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `askedAt` DATETIME(3) NULL,
    `dueAt` DATETIME(3) NULL,
    `decidedAt` DATETIME(3) NULL,
    `note` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrApprovalStep_requestId_sortOrder_key`(`requestId`, `sortOrder`),
    INDEX `HrApprovalStep_personId_status_idx`(`personId`, `status`),
    INDEX `HrApprovalStep_movedFromId_idx`(`movedFromId`),
    INDEX `HrApprovalStep_status_dueAt_idx`(`status`, `dueAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 7. HrmsSettings.positionsEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'positionsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `positionsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 8. HrmsSettings.hiringEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'hiringEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `hiringEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 9. HrmsSettings.positionRequired.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'positionRequired'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `positionRequired` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 10. HrmsSettings.overBudgetRule.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'overBudgetRule'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `overBudgetRule` VARCHAR(16) NOT NULL DEFAULT ''ANYONE''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
