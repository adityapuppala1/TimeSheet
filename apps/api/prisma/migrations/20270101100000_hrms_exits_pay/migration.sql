-- HRMS programme phase 8, Exits and pay records (docs/superpowers/plans/2026-12-26-hrms-exits-pay.md D2, D3).
--
-- What:
--   1. `HrmsSettings`.`payEnabled`: the switch of the new module, off.
--   2. Nine columns and one index on `HrExit`: the clearance rules of this exit, the settlement rule, due day and paid day. Exits from
--      before have no due date.
--   3. PAY_RECORD and PAY_ROUND are appended to `HrChangeRequest`.`kind`, last, so no stored index moves.
--   4. The hr:pay Permission row, granted to SUPER_ADMIN and HR_ADMIN. The seed never runs on upgrade; tests/unit/hrms-roles.test.ts
--      pins that both agree.
--   5. The tables. UNIQUE HrExitClearance(exitId, area) and HrExitHandover(exitId, kind, itemId): one row each. UNIQUE
--      HrPayRecord(liveKey): one live record per person and day. UNIQUE HrPayRecord(roundId, userId): a pay review writes each person
--      once. Pay, notes and budgets are sealed (*Enc); no amount is stored in the clear.
--   6. Two actions on the standard exit checklist, only while nobody has edited it (version 2, no editor); it is version 3 afterwards.
--
-- No FK (1b D6): people are plain ids. Statuses are VARCHAR, checked by the services.
--
-- Idempotent: each column, index, table and the MODIFY runs only while information_schema lacks it, through PREPARE; the inserts look
-- first, and step 6 raises the version last, so a run that stopped half way is finished by the next one.
--
-- @rerunnable: each column, table and enum value is added only when information_schema lacks it; inserts and updates look first

-- 1. HrmsSettings.payEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'payEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `payEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.clearanceRules.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'clearanceRules'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `clearanceRules` JSON NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.clearanceAskedOn.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'clearanceAskedOn'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `clearanceAskedOn` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.fnfDays.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'fnfDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `fnfDays` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.fnfDayKind.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'fnfDayKind'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `fnfDayKind` VARCHAR(8) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.fnfDueOn.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'fnfDueOn'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `fnfDueOn` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.fnfPaidOn.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'fnfPaidOn'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `fnfPaidOn` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.fnfPaidById.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'fnfPaidById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `fnfPaidById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.fnfRemindedOn.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'fnfRemindedOn'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `fnfRemindedOn` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrExit.settlementVersion.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND COLUMN_NAME = 'settlementVersion'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrExit` ADD COLUMN `settlementVersion` INTEGER NOT NULL DEFAULT 1',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit' AND INDEX_NAME = 'HrExit_fnfPaidOn_fnfDueOn_idx'
);
SET @sql := IF(@idx = 0,
  'ALTER TABLE `HrExit` ADD INDEX `HrExit_fnfPaidOn_fnfDueOn_idx`(`fnfPaidOn`, `fnfDueOn`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The change kinds.
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'kind'
    AND COLUMN_TYPE LIKE '%''PAY_ROUND''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `HrChangeRequest` MODIFY `kind` ENUM(''PROFILE_SENSITIVE'', ''PROBATION_EXTEND'', ''PROBATION_TERMINATE'', ''NOTICE_WAIVE'', ''LWD_CHANGE'', ''PAYROLL_REOPEN'', ''DOCUMENT_PURGE'', ''FNF_SIGNOFF'', ''EXIT_INITIATE'', ''RETENTION_ERASE'', ''JOINING_DETAILS'', ''PAY_RECORD'', ''PAY_ROUND'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. The permission and its grants.
SET @has_role := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Role');
SET @has_perm := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Permission');
SET @has_rp   := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'RolePermission');

SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:pay'', ''hr:pay'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:pay'')',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:pay'' AND r.name IN (''SUPER_ADMIN'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.1. HrExitClearance.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExitClearance'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExitClearance` (
    `id` VARCHAR(191) NOT NULL,
    `exitId` VARCHAR(191) NOT NULL,
    `area` VARCHAR(12) NOT NULL,
    `state` VARCHAR(12) NOT NULL DEFAULT ''OPEN'',
    `version` INTEGER NOT NULL DEFAULT 1,
    `noteEnc` TEXT NULL,
    `clearedById` VARCHAR(191) NULL,
    `clearedAt` DATETIME(3) NULL,
    `remindedOn` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrExitClearance_exitId_area_key`(`exitId`, `area`),
    INDEX `HrExitClearance_state_area_idx`(`state`, `area`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.2. HrExitHandover.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExitHandover'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExitHandover` (
    `id` VARCHAR(191) NOT NULL,
    `exitId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(12) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `newOwnerId` VARCHAR(191) NULL,
    `note` VARCHAR(500) NULL,
    `plannedById` VARCHAR(191) NOT NULL,
    `doneAt` DATETIME(3) NULL,
    `doneById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrExitHandover_exitId_kind_itemId_key`(`exitId`, `kind`, `itemId`),
    INDEX `HrExitHandover_newOwnerId_idx`(`newOwnerId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.3. HrExitSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExitSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExitSettings` (
    `id` VARCHAR(20) NOT NULL,
    `version` INTEGER NOT NULL,
    `clearanceOn` BOOLEAN NOT NULL DEFAULT false,
    `areas` JSON NOT NULL,
    `askDaysBefore` INTEGER NOT NULL,
    `settlementDays` INTEGER NOT NULL,
    `settlementDayKind` VARCHAR(8) NOT NULL,
    `settlementWarnDays` INTEGER NOT NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.4. HrPayPerson.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPayPerson'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPayPerson` (
    `id` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.5. HrPayRecord.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPayRecord'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPayRecord` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `effectiveFrom` DATE NOT NULL,
    `liveKey` VARCHAR(191) NULL,
    `payEnc` TEXT NULL,
    `noteEnc` TEXT NULL,
    `reason` VARCHAR(16) NOT NULL,
    `source` VARCHAR(8) NOT NULL,
    `offerId` VARCHAR(191) NULL,
    `roundId` VARCHAR(191) NULL,
    `requestId` VARCHAR(191) NOT NULL,
    `preparedById` VARCHAR(191) NOT NULL,
    `approvedById` VARCHAR(191) NOT NULL,
    `approvedAt` DATETIME(3) NOT NULL,
    `endedAs` VARCHAR(8) NULL,
    `endedAt` DATETIME(3) NULL,
    `endRequestId` VARCHAR(191) NULL,
    `toldOn` DATE NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrPayRecord_liveKey_key`(`liveKey`),
    UNIQUE INDEX `HrPayRecord_roundId_userId_key`(`roundId`, `userId`),
    INDEX `HrPayRecord_userId_effectiveFrom_idx`(`userId`, `effectiveFrom`),
    INDEX `HrPayRecord_effectiveFrom_toldOn_idx`(`effectiveFrom`, `toldOn`),
    INDEX `HrPayRecord_approvedAt_idx`(`approvedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.6. HrPayRound.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPayRound'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPayRound` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `status` VARCHAR(12) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `effectiveFrom` DATE NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `cycleId` VARCHAR(191) NULL,
    `departmentIds` JSON NOT NULL,
    `budgetEnc` TEXT NULL,
    `overBudgetNoteEnc` TEXT NULL,
    `managersPropose` BOOLEAN NOT NULL DEFAULT false,
    `proposeBy` DATE NULL,
    `askedAt` DATETIME(3) NULL,
    `requestId` VARCHAR(191) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `submittedById` VARCHAR(191) NULL,
    `approvedById` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrPayRound_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.7. HrPayRoundLine.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPayRoundLine'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPayRoundLine` (
    `id` VARCHAR(191) NOT NULL,
    `roundId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `baseRecordId` VARCHAR(191) NULL,
    `decision` VARCHAR(12) NOT NULL DEFAULT ''OPEN'',
    `effectiveFrom` DATE NULL,
    `payEnc` TEXT NULL,
    `noteEnc` TEXT NULL,
    `designationId` VARCHAR(191) NULL,
    `writerIds` JSON NOT NULL,
    `applied` BOOLEAN NULL,
    `leftOut` VARCHAR(20) NULL,
    `promotedAt` DATETIME(3) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrPayRoundLine_roundId_userId_key`(`roundId`, `userId`),
    INDEX `HrPayRoundLine_userId_idx`(`userId`),
    INDEX `HrPayRoundLine_roundId_applied_idx`(`roundId`, `applied`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5.8. HrPaySettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPaySettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPaySettings` (
    `id` VARCHAR(20) NOT NULL,
    `version` INTEGER NOT NULL,
    `components` JSON NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `staffIds` JSON NOT NULL,
    `managersSeePay` BOOLEAN NOT NULL DEFAULT false,
    `employeesSeePay` BOOLEAN NOT NULL DEFAULT true,
    `includeInPayrollExport` BOOLEAN NOT NULL DEFAULT false,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6. The standard exit checklist, only while nobody has edited it.
UPDATE `HrChecklistTemplateTask` SET `action` = 'HANDOVER'
  WHERE `id` = '473c231e-e831-4dbb-9ebf-e09f347f2d17' AND `action` IS NULL
    AND EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 2 AND `createdById` IS NULL AND `updatedById` IS NULL);
UPDATE `HrChecklistTemplateTask` SET `action` = 'EXIT_LETTERS'
  WHERE `id` = 'a075d9bf-9ecd-4ae6-899c-12ac480f065b' AND `action` IS NULL
    AND EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 2 AND `createdById` IS NULL AND `updatedById` IS NULL);
UPDATE `HrChecklistTemplate` SET `version` = 3, `updatedAt` = CURRENT_TIMESTAMP(3)
  WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 2 AND `createdById` IS NULL AND `updatedById` IS NULL;
