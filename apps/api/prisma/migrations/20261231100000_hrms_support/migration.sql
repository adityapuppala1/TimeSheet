-- HRMS programme phase 7, Support: HR cases, private reports to the committee, expense claims, policy text for answers
-- (docs/superpowers/plans/2026-12-25-hrms-support.md D2, D4, D9, D13, D17, D18, D22, D28, D30).
--
-- What:
--   1. `User`.`signInResetByOtherAt`: somebody else reset how this account signs in (D18). Existing accounts are not locked.
--   2. The CASE, EXPENSE and EXPENSE_BATCH code counters, inserted once (INSERT IGNORE): a re-run never resets one.
--   3. The support tables. UNIQUE HrCommitteeMember(liveKey): a person is a member once. UNIQUE HrPrivateCaseReader(caseId, personIdx):
--      one row per reader of a report. UNIQUE HrExpenseBatchClaim(liveKey): a claim is in one live payment batch.
--
-- No permission keys: hr:view, hr:manage and hr:config decide, and for private reports nothing but a reader row.
-- No FK (1b D6): people are plain ids, sealed in the private tables. Statuses and codes are VARCHAR, checked by the services.
--
-- Idempotent: the ADD COLUMN and every CREATE TABLE run only while information_schema lacks them, through PREPARE.
-- @rerunnable

-- 1. User.signInResetByOtherAt.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'signInResetByOtherAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `User` ADD COLUMN `signInResetByOtherAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The code counters.
INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('CASE', 1), ('EXPENSE', 1), ('EXPENSE_BATCH', 1);

-- 3. HrHelpdeskSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrHelpdeskSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrHelpdeskSettings` (
    `id` VARCHAR(20) NOT NULL,
    `version` INTEGER NOT NULL,
    `categories` JSON NOT NULL,
    `waitingDays` INTEGER NOT NULL,
    `closeAfterDays` INTEGER NOT NULL,
    `reopenDays` INTEGER NOT NULL,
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

-- 4. HrCase.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCase'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCase` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `personId` VARCHAR(191) NOT NULL,
    `raisedById` VARCHAR(191) NOT NULL,
    `categoryId` VARCHAR(40) NOT NULL,
    `subject` VARCHAR(120) NOT NULL,
    `detailsEnc` MEDIUMTEXT NULL,
    `priority` VARCHAR(8) NOT NULL,
    `status` VARCHAR(12) NOT NULL,
    `assigneeId` VARCHAR(191) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `targetMinutes` INTEGER NOT NULL,
    `dueAt` DATETIME(3) NULL,
    `minutesLeft` INTEGER NULL,
    `waitingSince` DATETIME(3) NULL,
    `remindedAt` DATETIME(3) NULL,
    `escalatedAt` DATETIME(3) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `rating` INTEGER NULL,
    `ratingCommentEnc` TEXT NULL,
    `personNewsAt` DATETIME(3) NULL,
    `deskNewsAt` DATETIME(3) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrCase_code_key`(`code`),
    INDEX `HrCase_personId_createdAt_idx`(`personId`, `createdAt`),
    INDEX `HrCase_status_dueAt_idx`(`status`, `dueAt`),
    INDEX `HrCase_categoryId_status_idx`(`categoryId`, `status`),
    INDEX `HrCase_assigneeId_status_idx`(`assigneeId`, `status`),
    INDEX `HrCase_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5. HrCaseEvent.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCaseEvent'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCaseEvent` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `seq` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `byId` VARCHAR(191) NULL,
    `textEnc` MEDIUMTEXT NULL,
    `fromText` VARCHAR(191) NULL,
    `toText` VARCHAR(191) NULL,

    UNIQUE INDEX `HrCaseEvent_caseId_seq_key`(`caseId`, `seq`),
    INDEX `HrCaseEvent_byId_idx`(`byId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6. HrCaseFile.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCaseFile'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCaseFile` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(191) NULL,
    `nameEnc` TEXT NULL,
    `mime` VARCHAR(100) NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `sha256` VARCHAR(64) NULL,
    `storageKey` VARCHAR(191) NULL,
    `dataKeyEnc` TEXT NULL,
    `uploadedById` VARCHAR(191) NULL,
    `shreddedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrCaseFile_caseId_idx`(`caseId`),
    INDEX `HrCaseFile_shreddedAt_idx`(`shreddedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 7. HrCaseSeen.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCaseSeen'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCaseSeen` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `personId` VARCHAR(191) NOT NULL,
    `seenAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrCaseSeen_caseId_personId_key`(`caseId`, `personId`),
    INDEX `HrCaseSeen_personId_idx`(`personId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 8. HrPrivateSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPrivateSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPrivateSettings` (
    `id` VARCHAR(20) NOT NULL,
    `version` INTEGER NOT NULL,
    `poshDays` JSON NOT NULL,
    `remindBeforeDays` INTEGER NOT NULL,
    `keepYears` INTEGER NOT NULL,
    `outsideHelp` TEXT NOT NULL,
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

-- 9. HrCommitteeMember.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCommitteeMember'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCommitteeMember` (
    `id` VARCHAR(191) NOT NULL,
    `personId` VARCHAR(191) NULL,
    `externalName` VARCHAR(120) NULL,
    `role` VARCHAR(16) NOT NULL,
    `kinds` JSON NOT NULL,
    `everKinds` JSON NOT NULL,
    `since` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `removedAt` DATETIME(3) NULL,
    `liveKey` VARCHAR(191) NULL,

    UNIQUE INDEX `HrCommitteeMember_liveKey_key`(`liveKey`),
    INDEX `HrCommitteeMember_removedAt_idx`(`removedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 10. HrCommitteeChange.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCommitteeChange'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCommitteeChange` (
    `id` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `byId` VARCHAR(191) NOT NULL,
    `what` VARCHAR(16) NOT NULL,
    `name` VARCHAR(191) NULL,

    INDEX `HrCommitteeChange_at_idx`(`at`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 11. HrPrivateCase.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPrivateCase'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPrivateCase` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `raisedByEnc` TEXT NULL,
    `raisedByIdx` VARCHAR(80) NULL,
    `bodyEnc` MEDIUMTEXT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `statusVersion` INTEGER NOT NULL DEFAULT 1,
    `raiserNewsAt` DATETIME(3) NULL,
    `raiserSeenAt` DATETIME(3) NULL,
    `readerNewsAt` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `keepUntil` DATE NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrPrivateCase_code_key`(`code`),
    INDEX `HrPrivateCase_raisedByIdx_idx`(`raisedByIdx`),
    INDEX `HrPrivateCase_status_idx`(`status`),
    INDEX `HrPrivateCase_keepUntil_idx`(`keepUntil`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 12. HrPrivateCaseEvent.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPrivateCaseEvent'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPrivateCaseEvent` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `seq` INTEGER NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `bodyEnc` MEDIUMTEXT NOT NULL,

    UNIQUE INDEX `HrPrivateCaseEvent_caseId_seq_key`(`caseId`, `seq`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 13. HrPrivateCaseReader.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPrivateCaseReader'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPrivateCaseReader` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `personEnc` TEXT NOT NULL,
    `personIdx` VARCHAR(80) NOT NULL,
    `addedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `endedAt` DATETIME(3) NULL,
    `seenAt` DATETIME(3) NULL,

    UNIQUE INDEX `HrPrivateCaseReader_caseId_personIdx_key`(`caseId`, `personIdx`),
    INDEX `HrPrivateCaseReader_personIdx_idx`(`personIdx`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 14. HrPrivateCaseFile.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPrivateCaseFile'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPrivateCaseFile` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `metaEnc` TEXT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `storageKey` VARCHAR(191) NULL,
    `dataKeyEnc` TEXT NULL,
    `shreddedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrPrivateCaseFile_caseId_idx`(`caseId`),
    INDEX `HrPrivateCaseFile_shreddedAt_idx`(`shreddedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 15. HrPrivateCaseAccess.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPrivateCaseAccess'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPrivateCaseAccess` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `entryEnc` TEXT NOT NULL,

    INDEX `HrPrivateCaseAccess_caseId_at_idx`(`caseId`, `at`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 16. HrPolicySection.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPolicySection'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPolicySection` (
    `id` VARCHAR(191) NOT NULL,
    `policyId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `seq` INTEGER NOT NULL,
    `heading` VARCHAR(200) NOT NULL,
    `page` INTEGER NULL,
    `text` MEDIUMTEXT NOT NULL,

    UNIQUE INDEX `HrPolicySection_versionId_seq_key`(`versionId`, `seq`),
    INDEX `HrPolicySection_policyId_idx`(`policyId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 17. HrPolicyText.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPolicyText'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPolicyText` (
    `versionId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `readAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`versionId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 18. HrExpenseSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExpenseSettings` (
    `id` VARCHAR(20) NOT NULL,
    `version` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `categories` JSON NOT NULL,
    `receiptAbove` VARCHAR(16) NULL,
    `windowDays` INTEGER NULL,
    `lateRule` VARCHAR(8) NOT NULL,
    `fixedRates` JSON NOT NULL,
    `payerIds` JSON NOT NULL,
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

-- 19. HrExpenseClaim.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseClaim'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExpenseClaim` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `personId` VARCHAR(191) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `projectId` VARCHAR(191) NULL,
    `status` VARCHAR(12) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `currency` VARCHAR(3) NOT NULL,
    `total` DECIMAL(16, 3) NULL,
    `billableTotal` DECIMAL(16, 3) NULL,
    `rates` JSON NOT NULL,
    `submittedAt` DATETIME(3) NULL,
    `approvedAt` DATETIME(3) NULL,
    `paidAt` DATETIME(3) NULL,
    `returnedAt` DATETIME(3) NULL,
    `returnedById` VARCHAR(191) NULL,
    `returnNote` TEXT NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrExpenseClaim_code_key`(`code`),
    INDEX `HrExpenseClaim_personId_createdAt_idx`(`personId`, `createdAt`),
    INDEX `HrExpenseClaim_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `HrExpenseClaim_projectId_status_idx`(`projectId`, `status`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 20. HrExpenseLine.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseLine'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExpenseLine` (
    `id` VARCHAR(191) NOT NULL,
    `claimId` VARCHAR(191) NOT NULL,
    `lineId` VARCHAR(40) NOT NULL,
    `seq` INTEGER NOT NULL,
    `date` DATE NOT NULL,
    `categoryId` VARCHAR(40) NOT NULL,
    `amount` DECIMAL(16, 3) NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `rate` DECIMAL(18, 8) NULL,
    `converted` DECIMAL(16, 3) NULL,
    `units` DECIMAL(8, 1) NULL,
    `note` VARCHAR(300) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `billable` BOOLEAN NOT NULL DEFAULT false,

    UNIQUE INDEX `HrExpenseLine_claimId_lineId_key`(`claimId`, `lineId`),
    INDEX `HrExpenseLine_date_idx`(`date`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 21. HrExpenseReceipt.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseReceipt'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExpenseReceipt` (
    `id` VARCHAR(191) NOT NULL,
    `claimId` VARCHAR(191) NOT NULL,
    `lineId` VARCHAR(40) NOT NULL,
    `nameEnc` TEXT NULL,
    `mime` VARCHAR(100) NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `sourceSha256` VARCHAR(64) NULL,
    `sha256` VARCHAR(64) NULL,
    `storageKey` VARCHAR(191) NULL,
    `dataKeyEnc` TEXT NULL,
    `shreddedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrExpenseReceipt_claimId_idx`(`claimId`),
    INDEX `HrExpenseReceipt_sourceSha256_idx`(`sourceSha256`),
    INDEX `HrExpenseReceipt_shreddedAt_idx`(`shreddedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 22. HrExpenseBatch.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseBatch'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExpenseBatch` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `status` VARCHAR(12) NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `total` DECIMAL(16, 3) NOT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `paidOn` DATE NULL,
    `reference` VARCHAR(80) NULL,
    `paidById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrExpenseBatch_code_key`(`code`),
    INDEX `HrExpenseBatch_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 23. HrExpenseBatchClaim.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExpenseBatchClaim'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExpenseBatchClaim` (
    `id` VARCHAR(191) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `claimId` VARCHAR(191) NOT NULL,
    `liveKey` VARCHAR(191) NULL,

    UNIQUE INDEX `HrExpenseBatchClaim_liveKey_key`(`liveKey`),
    INDEX `HrExpenseBatchClaim_batchId_idx`(`batchId`),
    INDEX `HrExpenseBatchClaim_claimId_idx`(`claimId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
