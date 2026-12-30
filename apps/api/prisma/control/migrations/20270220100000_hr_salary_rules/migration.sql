-- Salary and tax: a column on the plan-tier matrix, the list of legal rules and the platform's switch.
--
-- The column is FALSE in every tier: the module stays off until a payroll professional has approved the rules (plan 2026-12-28). A platform
-- admin gives it to Team or Enterprise; Starter can never have it. The list of rules starts EMPTY.
--
-- @rerunnable: a column is added only when missing, tables are made only when missing

-- PlanTierLimit.hrmsSalaryEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsSalaryEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsSalaryEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `PayrollRule` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(40) NOT NULL,
    `scope` VARCHAR(12) NOT NULL,
    `fromDay` VARCHAR(10) NOT NULL,
    `toDay` VARCHAR(10) NULL,
    `values` JSON NOT NULL,
    `sourceTitle` VARCHAR(200) NOT NULL,
    `sourceReference` VARCHAR(300) NOT NULL,
    `sourceIssuedOn` VARCHAR(10) NOT NULL,
    `sourceAddress` VARCHAR(500) NOT NULL,
    `standing` VARCHAR(16) NOT NULL,
    `note` VARCHAR(1000) NOT NULL,
    `draftKey` VARCHAR(60) NULL,
    `state` VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    `version` INTEGER NOT NULL DEFAULT 1,
    `enteredById` VARCHAR(191) NOT NULL,
    `enteredByLabel` VARCHAR(191) NOT NULL,
    `writerIds` JSON NOT NULL,
    `approvedById` VARCHAR(191) NULL,
    `approvedByLabel` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `professionalName` VARCHAR(120) NULL,
    `professionalQualification` VARCHAR(120) NULL,
    `professionalOn` VARCHAR(10) NULL,
    `withdrawnReason` VARCHAR(500) NOT NULL DEFAULT '',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PayrollRule_draftKey_key`(`draftKey`),
    INDEX `PayrollRule_state_kind_scope_idx`(`state`, `kind`, `scope`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `PayrollPlatform` (
    `id` VARCHAR(16) NOT NULL DEFAULT 'default',
    `version` INTEGER NOT NULL DEFAULT 1,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `lastCheckOn` VARCHAR(10) NULL,
    `professionalName` VARCHAR(120) NULL,
    `professionalQualification` VARCHAR(120) NULL,
    `professionalOn` VARCHAR(10) NULL,
    `approvedEngineVersion` INTEGER NULL,
    `approvedById` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
