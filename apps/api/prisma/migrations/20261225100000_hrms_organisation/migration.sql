-- HRMS programme phase 1: organisation, employee code numbering, approval chains and the People AI switches
-- (docs/superpowers/plans/2026-12-25-hrms-foundations.md D3 to D7).
--
-- What:
--   1. `HrDepartment`, `HrGrade`, `HrDesignation`: the company's structure. Archived, never deleted.
--   2. `HrOrgText`: every text a department or designation owns, its current name (isName) and its aliases. People keep
--      their free-text `User`.`department` and `User`.`designation`; nothing here rewrites them (D3).
--   3. `HrNumberSeries`: one row per scope (DEFAULT or an employment type), locked FOR UPDATE by a conversion (D5).
--   4. `HrApprovalChain`: one row per kind, the steps as JSON (D6).
--   5. `HrmsSettings`.`aiFeatures`: the People AI switches; null reads as all off (D7).
--   6. `HrPreJoiner`.`employeeCodeReason`: why HR typed an employee ID while automatic codes were on (D5). Free text: never
--      audited or logged, cleared when the candidate is erased.
--
-- Why these shapes:
--   - One text table for names and aliases, so UNIQUE (kind, textKey) alone makes a text belong to one department.
--   - The two key columns are utf8mb4_bin. They hold hrOrgTextKey (already trimmed and lower-cased), and the unicode_ci of the
--     other columns would treat an accented and a plain spelling as one key where the code sees two.
--   - No FK (1b D6): people are plain ids, and the rows the other ids name are never deleted.
--   - No seed: no row means off, or not configured.
--
-- Idempotent: each CREATE TABLE and ADD COLUMN runs only while information_schema has no such table or column, through
-- PREPARE, so a re-run does nothing.
-- @rerunnable

-- 1a. HrDepartment.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDepartment'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrDepartment` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `code` VARCHAR(8) NOT NULL,
    `parentId` VARCHAR(191) NULL,
    `headId` VARCHAR(191) NULL,
    `costCentre` VARCHAR(40) NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrDepartment_code_key`(`code`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1b. HrGrade.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrGrade'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrGrade` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `nameKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `rank` INTEGER NOT NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrGrade_nameKey_key`(`nameKey`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1c. HrDesignation.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDesignation'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrDesignation` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `gradeId` VARCHAR(191) NULL,
    `jobFamily` VARCHAR(80) NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrOrgText.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrOrgText'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrOrgText` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `textKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `text` VARCHAR(191) NOT NULL,
    `targetId` VARCHAR(191) NOT NULL,
    `isName` BOOLEAN NOT NULL DEFAULT false,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrOrgText_kind_textKey_key`(`kind`, `textKey`),
    INDEX `HrOrgText_targetId_idx`(`targetId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrNumberSeries.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrNumberSeries'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrNumberSeries` (
    `scope` VARCHAR(16) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `prefix` VARCHAR(8) NOT NULL,
    `separator` VARCHAR(1) NOT NULL,
    `yearMode` VARCHAR(4) NOT NULL,
    `includeDepartment` BOOLEAN NOT NULL DEFAULT false,
    `digits` INTEGER NOT NULL,
    `nextNumber` INTEGER NOT NULL,
    `resetYearly` BOOLEAN NOT NULL DEFAULT false,
    `counterYear` INTEGER NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`scope`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. HrApprovalChain.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApprovalChain'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrApprovalChain` (
    `kind` VARCHAR(16) NOT NULL,
    `steps` JSON NOT NULL,
    `fallbackId` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`kind`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5. HrmsSettings.aiFeatures.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'aiFeatures'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `aiFeatures` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6. HrPreJoiner.employeeCodeReason.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPreJoiner' AND COLUMN_NAME = 'employeeCodeReason'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrPreJoiner` ADD COLUMN `employeeCodeReason` VARCHAR(200) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
