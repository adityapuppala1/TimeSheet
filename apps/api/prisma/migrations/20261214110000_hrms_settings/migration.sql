-- HRMS phase 1a: the People (HR) workspace switch.
--
-- One table, one row ("global"), created by the service on first read (hrms-settings.service.ts,
-- an upsert on the fixed primary key, so two concurrent first reads can never make two rows).
-- Every switch defaults OFF and both JSON columns are NULL: nothing changes for any workspace until
-- a super admin or an hr:config holder switches People (HR) on, and the plan entitles it.
-- The JSON defaults ({} notice days, [30, 60, 90] review checkpoints) live in the service.
--
-- No foreign keys: `updatedById` is a plain id so the row outlives the account that saved it.
--
-- Idempotent: the CREATE runs only while information_schema has no such table (and is IF NOT
-- EXISTS besides), through the house information_schema + PREPARE guard, so a re-run meets its own
-- output and does nothing.
-- @rerunnable

SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrmsSettings` (
    `id` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `documentsEnabled` BOOLEAN NOT NULL DEFAULT false,
    `onboardingEnabled` BOOLEAN NOT NULL DEFAULT false,
    `offboardingEnabled` BOOLEAN NOT NULL DEFAULT false,
    `payrollEnabled` BOOLEAN NOT NULL DEFAULT false,
    `noticeDaysByType` JSON NULL,
    `probationReviewCheckpoints` JSON NULL,
    `includeBankInPayrollExport` BOOLEAN NOT NULL DEFAULT false,
    `checkerFallbackToSuperAdmin` BOOLEAN NOT NULL DEFAULT false,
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
