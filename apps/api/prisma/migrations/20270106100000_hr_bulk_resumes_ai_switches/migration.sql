-- Part F of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md: bulk resume upload, "HR data uses" and the celebration AI switch.
--
-- What:
--   1. `GlobalAISettings`.`celebrationMessagesEnabled`, ON for every workspace: AI already wrote these messages, so nothing changes.
--   2. `GlobalAISettings`.`hrDataProviderId`, NULL: HR data uses the same providers as before. No FK: a missing provider stops HR AI.
--   3. `HrResumeBatch` and `HrResumeBatchItem`. The files stay in `HrCandidateFile`.
--
-- Additive. Idempotent: each step runs only while information_schema lacks it, through PREPARE.
-- @rerunnable

SET @has := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAISettings');

SET @done := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAISettings' AND COLUMN_NAME = 'celebrationMessagesEnabled');
SET @sql := IF(@has > 0 AND @done = 0, 'ALTER TABLE `GlobalAISettings` ADD COLUMN `celebrationMessagesEnabled` BOOLEAN NOT NULL DEFAULT true', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @done := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAISettings' AND COLUMN_NAME = 'hrDataProviderId');
SET @sql := IF(@has > 0 AND @done = 0, 'ALTER TABLE `GlobalAISettings` ADD COLUMN `hrDataProviderId` VARCHAR(191) NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrResumeBatch` (
  `id` VARCHAR(191) NOT NULL,
  `jobId` VARCHAR(191) NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `state` VARCHAR(16) NOT NULL,
  `confirmedAt` DATETIME(3) NOT NULL,
  `busyUntil` DATETIME(3) NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  INDEX `HrResumeBatch_createdById_state_idx`(`createdById`, `state`),
  INDEX `HrResumeBatch_expiresAt_idx`(`expiresAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrResumeBatchItem` (
  `id` VARCHAR(191) NOT NULL,
  `batchId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `state` VARCHAR(16) NOT NULL,
  `reason` VARCHAR(24) NULL,
  `detailsEnc` TEXT NULL,
  `applicationId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `HrResumeBatchItem_batchId_position_key`(`batchId`, `position`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
