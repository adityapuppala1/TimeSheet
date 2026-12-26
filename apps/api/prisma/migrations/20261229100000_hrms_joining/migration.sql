-- HRMS programme phase 5, Joining and assets (docs/superpowers/plans/2026-12-25-hrms-joining.md D2).
--
-- What:
--   1. JOINING_DETAILS is appended to `HrChangeRequest`.`kind`, last, so no stored index moves.
--   2. Columns: what a checklist task opens, document types the person does not see, and the parent's name, skill category and ESI
--      number (encrypted) of the HR profile.
--   3. The tables. UNIQUE HrJoinerLink(tokenHash). UNIQUE HrJoinerDetails(userId): one approval per person. UNIQUE HrLetter(draftKey):
--      one draft per letter; UNIQUE HrLetter(code, version). UNIQUE HrAsset(code) and (serialKey). UNIQUE HrAssetIssue(openKey): an
--      asset is with one person at a time.
--   4. The code counters LETTER and ASSET:AST (INSERT IGNORE: a re-run never resets them), and the first asset types.
--   5. Document types that the system files under: the issued letters and the background report. Sensitive, uploaded by HR only.
--   6. Two actions on the standard joining checklist, five more joining tasks and one exit task, only while nobody has edited the template (version 1, no editor);
--      it is version 2 afterwards.
--
-- No FK (1b D6): people are plain ids. Statuses are VARCHAR, checked by the services. No new permission key.
--
-- Idempotent: the MODIFY, each CREATE TABLE and ADD COLUMN runs only while information_schema lacks it, through PREPARE; the inserts
-- look first, and step 6 raises the version last, so a run that stopped half way is finished by the next one.
-- @rerunnable

-- 1. The change kind.
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'kind'
    AND COLUMN_TYPE LIKE '%''JOINING_DETAILS''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `HrChangeRequest` MODIFY `kind` ENUM(''PROFILE_SENSITIVE'', ''PROBATION_EXTEND'', ''PROBATION_TERMINATE'', ''NOTICE_WAIVE'', ''LWD_CHANGE'', ''PAYROLL_REOPEN'', ''DOCUMENT_PURGE'', ''FNF_SIGNOFF'', ''EXIT_INITIATE'', ''RETENTION_ERASE'', ''JOINING_DETAILS'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The columns.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistTemplateTask' AND COLUMN_NAME = 'action'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChecklistTemplateTask` ADD COLUMN `action` VARCHAR(24) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistTask' AND COLUMN_NAME = 'action'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChecklistTask` ADD COLUMN `action` VARCHAR(24) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocumentType' AND COLUMN_NAME = 'hiddenFromPerson'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrDocumentType` ADD COLUMN `hiddenFromPerson` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EmployeeProfile' AND COLUMN_NAME = 'parentName'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `EmployeeProfile` ADD COLUMN `parentName` VARCHAR(120) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EmployeeProfile' AND COLUMN_NAME = 'skillCategory'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `EmployeeProfile` ADD COLUMN `skillCategory` VARCHAR(16) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EmployeeProfile' AND COLUMN_NAME = 'esiEnc'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `EmployeeProfile` ADD COLUMN `esiEnc` TEXT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EmployeeProfile' AND COLUMN_NAME = 'esiLast4'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `EmployeeProfile` ADD COLUMN `esiLast4` VARCHAR(4) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.1. HrJoinerLink.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerLink'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoinerLink` (
    `id` VARCHAR(191) NOT NULL,
    `preJoinerId` VARCHAR(191) NOT NULL,
    `tokenHash` VARCHAR(64) NOT NULL,
    `expiresOn` DATE NOT NULL,
    `reason` VARCHAR(16) NOT NULL,
    `mailedAt` DATETIME(3) NULL,
    `endedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrJoinerLink_tokenHash_key`(`tokenHash`),
    INDEX `HrJoinerLink_preJoinerId_endedAt_idx`(`preJoinerId`, `endedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.2. HrJoinerPortal.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerPortal'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoinerPortal` (
    `preJoinerId` VARCHAR(191) NOT NULL,
    `employmentType` VARCHAR(16) NOT NULL,
    `rules` JSON NOT NULL,
    `openedAt` DATETIME(3) NULL,
    `again` JSON NULL,
    `cannotJoinAt` DATETIME(3) NULL,
    `cannotJoinEnc` TEXT NULL,
    `remindedAt` DATETIME(3) NULL,
    `mailsDue` JSON NULL,
    `mailDueAt` DATETIME(3) NULL,
    `mailAttempts` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrJoinerPortal_mailDueAt_idx`(`mailDueAt`),
    PRIMARY KEY (`preJoinerId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.3. HrJoinerDetails.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerDetails'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoinerDetails` (
    `preJoinerId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `dataEnc` MEDIUMTEXT NOT NULL,
    `given` JSON NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `requestId` VARCHAR(191) NULL,
    `tryAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrJoinerDetails_userId_key`(`userId`),
    INDEX `HrJoinerDetails_state_tryAt_idx`(`state`, `tryAt`),
    PRIMARY KEY (`preJoinerId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.4. HrJoinerPolicyRead.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerPolicyRead'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoinerPolicyRead` (
    `id` VARCHAR(191) NOT NULL,
    `preJoinerId` VARCHAR(191) NOT NULL,
    `policyId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `openedAt` DATETIME(3) NULL,
    `acceptedAt` DATETIME(3) NULL,

    UNIQUE INDEX `HrJoinerPolicyRead_preJoinerId_versionId_key`(`preJoinerId`, `versionId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.5. HrJoinerQuestion.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoinerQuestion'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoinerQuestion` (
    `id` VARCHAR(191) NOT NULL,
    `preJoinerId` VARCHAR(191) NOT NULL,
    `textEnc` TEXT NOT NULL,
    `askedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `answerEnc` TEXT NULL,
    `answeredAt` DATETIME(3) NULL,
    `answeredById` VARCHAR(191) NULL,

    INDEX `HrJoinerQuestion_preJoinerId_askedAt_idx`(`preJoinerId`, `askedAt`),
    INDEX `HrJoinerQuestion_answeredAt_askedAt_idx`(`answeredAt`, `askedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.6. HrDocumentHint.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocumentHint'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrDocumentHint` (
    `documentId` VARCHAR(191) NOT NULL,
    `photo` JSON NOT NULL,
    `ai` JSON NULL,
    `checkedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`documentId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.7. HrJoiningPlan.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoiningPlan'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoiningPlan` (
    `id` VARCHAR(191) NOT NULL,
    `preJoinerId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `buddyId` VARCHAR(191) NULL,
    `firstWeek` JSON NOT NULL,
    `goals` JSON NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrJoiningPlan_preJoinerId_key`(`preJoinerId`),
    UNIQUE INDEX `HrJoiningPlan_userId_key`(`userId`),
    INDEX `HrJoiningPlan_buddyId_idx`(`buddyId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.8. HrBackgroundCheck.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrBackgroundCheck'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrBackgroundCheck` (
    `id` VARCHAR(191) NOT NULL,
    `preJoinerId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `status` VARCHAR(16) NOT NULL,
    `provider` VARCHAR(120) NOT NULL,
    `agreedAt` DATETIME(3) NULL,
    `noteEnc` TEXT NULL,
    `reportDocumentId` VARCHAR(191) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrBackgroundCheck_preJoinerId_key`(`preJoinerId`),
    UNIQUE INDEX `HrBackgroundCheck_userId_key`(`userId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.9. HrLetter.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrLetter'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrLetter` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL,
    `draftKey` VARCHAR(16) NULL,
    `kind` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `seen` INTEGER NOT NULL DEFAULT 1,
    `preJoinerId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `personName` VARCHAR(120) NOT NULL,
    `letterDate` DATE NOT NULL,
    `skillCategory` VARCHAR(16) NULL,
    `contractEndsOn` DATE NULL,
    `confirmedOn` DATE NULL,
    `usesPay` BOOLEAN NOT NULL DEFAULT false,
    `letterEnc` MEDIUMTEXT NULL,
    `payEnc` TEXT NULL,
    `issuedAt` DATETIME(3) NULL,
    `issuedById` VARCHAR(191) NULL,
    `documentId` VARCHAR(191) NULL,
    `filedAt` DATETIME(3) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrLetter_draftKey_key`(`draftKey`),
    UNIQUE INDEX `HrLetter_code_version_key`(`code`, `version`),
    INDEX `HrLetter_userId_idx`(`userId`),
    INDEX `HrLetter_preJoinerId_idx`(`preJoinerId`),
    INDEX `HrLetter_status_filedAt_idx`(`status`, `filedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.10. HrJoiningSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJoiningSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJoiningSettings` (
    `id` VARCHAR(16) NOT NULL DEFAULT ''default'',
    `version` INTEGER NOT NULL,
    `portalEnabled` BOOLEAN NOT NULL,
    `sendAfterOffer` BOOLEAN NOT NULL,
    `linkDays` INTEGER NOT NULL,
    `remindDaysBefore` INTEGER NOT NULL,
    `rules` JSON NOT NULL,
    `askPolicies` BOOLEAN NOT NULL,
    `firstWeek` JSON NOT NULL,
    `goals` JSON NOT NULL,
    `offices` JSON NOT NULL,
    `guides` JSON NOT NULL,
    `companyAddress` VARCHAR(400) NOT NULL,
    `labourId` VARCHAR(40) NOT NULL,
    `letterTemplates` JSON NOT NULL,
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

-- 3.11. HrImageModelCheck.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrImageModelCheck'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrImageModelCheck` (
    `model` VARCHAR(191) NOT NULL,
    `ok` BOOLEAN NOT NULL,
    `checkedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`model`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.12. HrAssetType.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrAssetType'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrAssetType` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `prefix` VARCHAR(8) NOT NULL,
    `needsSerial` BOOLEAN NOT NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrAssetType_name_key`(`name`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.13. HrAsset.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrAsset'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrAsset` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `typeId` VARCHAR(191) NOT NULL,
    `model` VARCHAR(120) NOT NULL,
    `serial` VARCHAR(80) NOT NULL,
    `serialKey` VARCHAR(191) NULL,
    `purchasedOn` DATE NULL,
    `cost` INTEGER NULL,
    `currency` VARCHAR(3) NOT NULL,
    `warrantyEndsOn` DATE NULL,
    `condition` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `statusAt` DATETIME(3) NOT NULL,
    `siteId` VARCHAR(191) NULL,
    `note` VARCHAR(500) NOT NULL,
    `reservedUserId` VARCHAR(191) NULL,
    `reservedPreJoinerId` VARCHAR(191) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrAsset_code_key`(`code`),
    UNIQUE INDEX `HrAsset_serialKey_key`(`serialKey`),
    INDEX `HrAsset_typeId_status_idx`(`typeId`, `status`),
    INDEX `HrAsset_status_warrantyEndsOn_idx`(`status`, `warrantyEndsOn`),
    INDEX `HrAsset_siteId_idx`(`siteId`),
    INDEX `HrAsset_reservedUserId_idx`(`reservedUserId`),
    INDEX `HrAsset_reservedPreJoinerId_idx`(`reservedPreJoinerId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.14. HrAssetIssue.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrAssetIssue'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrAssetIssue` (
    `id` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `openKey` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NOT NULL,
    `issuedOn` DATE NOT NULL,
    `issuedById` VARCHAR(191) NULL,
    `conditionOut` VARCHAR(16) NOT NULL,
    `note` VARCHAR(500) NOT NULL,
    `dueBackOn` DATE NULL,
    `confirmText` VARCHAR(500) NOT NULL,
    `confirmState` VARCHAR(16) NOT NULL,
    `confirmedAt` DATETIME(3) NULL,
    `confirmNote` VARCHAR(500) NOT NULL,
    `confirmRemindedAt` DATETIME(3) NULL,
    `remindedOn` DATE NULL,
    `returnedOn` DATE NULL,
    `receivedById` VARCHAR(191) NULL,
    `conditionIn` VARCHAR(16) NULL,
    `ended` VARCHAR(16) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrAssetIssue_openKey_key`(`openKey`),
    INDEX `HrAssetIssue_assetId_issuedOn_idx`(`assetId`, `issuedOn`),
    INDEX `HrAssetIssue_userId_openKey_idx`(`userId`, `openKey`),
    INDEX `HrAssetIssue_confirmState_createdAt_idx`(`confirmState`, `createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.15. HrAssetEvent.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrAssetEvent'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrAssetEvent` (
    `id` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `byId` VARCHAR(191) NULL,
    `note` VARCHAR(500) NOT NULL,

    INDEX `HrAssetEvent_assetId_at_idx`(`assetId`, `at`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3.16. HrAssetSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrAssetSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrAssetSettings` (
    `id` VARCHAR(16) NOT NULL DEFAULT ''default'',
    `version` INTEGER NOT NULL,
    `keepersEnabled` BOOLEAN NOT NULL DEFAULT false,
    `keeperIds` JSON NOT NULL,
    `confirmText` VARCHAR(500) NOT NULL,
    `warrantyDays` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `packs` JSON NOT NULL,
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

-- 4. The code counters, and the first asset types while there is none.
INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('LETTER', 1), ('ASSET:AST', 1);

INSERT INTO `HrAssetType` (`id`, `name`, `prefix`, `needsSerial`, `updatedAt`)
  SELECT UUID(), `t`.`name`, 'AST', `t`.`needsSerial`, CURRENT_TIMESTAMP(3)
  FROM (
    SELECT 'Laptop' AS `name`, true AS `needsSerial`
    UNION ALL SELECT 'Monitor', true
    UNION ALL SELECT 'Phone', true
    UNION ALL SELECT 'Headset', false
    UNION ALL SELECT 'Access card', false
  ) AS `t`
  WHERE NOT EXISTS (SELECT 1 FROM `HrAssetType`);

-- 5. The document types. The second name is for a workspace that already uses the first for a type of its own.
INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_APPOINTMENT', 'Issued appointment letter', 'EMPLOYMENT', 'The appointment letter as it was issued here. Filed by Onboarding.', NULL, false, false, false, false, true, false, 8, 72, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_APPOINTMENT' OR `name` = 'Issued appointment letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_APPOINTMENT', 'Issued appointment letter (HR)', 'EMPLOYMENT', 'The appointment letter as it was issued here. Filed by Onboarding.', NULL, false, false, false, false, true, false, 8, 72, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_APPOINTMENT');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_CONFIRMATION', 'Issued confirmation letter', 'EMPLOYMENT', 'The confirmation letter as it was issued here. Filed by Onboarding.', NULL, false, false, false, false, true, false, 8, 74, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_CONFIRMATION' OR `name` = 'Issued confirmation letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_CONFIRMATION', 'Issued confirmation letter (HR)', 'EMPLOYMENT', 'The confirmation letter as it was issued here. Filed by Onboarding.', NULL, false, false, false, false, true, false, 8, 74, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_CONFIRMATION');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_RELIEVING', 'Issued relieving letter', 'EMPLOYMENT', 'The relieving letter as it was issued here.', NULL, false, false, false, false, true, false, 8, 76, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_RELIEVING' OR `name` = 'Issued relieving letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_RELIEVING', 'Issued relieving letter (HR)', 'EMPLOYMENT', 'The relieving letter as it was issued here.', NULL, false, false, false, false, true, false, 8, 76, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_RELIEVING');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_EXPERIENCE', 'Issued experience letter', 'EMPLOYMENT', 'The experience letter as it was issued here.', NULL, false, false, false, false, true, false, 8, 78, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_EXPERIENCE' OR `name` = 'Issued experience letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ISSUED_EXPERIENCE', 'Issued experience letter (HR)', 'EMPLOYMENT', 'The experience letter as it was issued here.', NULL, false, false, false, false, true, false, 8, 78, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ISSUED_EXPERIENCE');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'BACKGROUND_REPORT', 'Background check report', 'OTHER', 'The report of a background check. The person does not see it in their own documents.', NULL, false, false, false, false, true, true, 8, 120, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'BACKGROUND_REPORT' OR `name` = 'Background check report');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `hiddenFromPerson`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'BACKGROUND_REPORT', 'Background check report (HR)', 'OTHER', 'The report of a background check. The person does not see it in their own documents.', NULL, false, false, false, false, true, true, 8, 120, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'BACKGROUND_REPORT');

-- 6. The standard checklists, while nobody has edited them.
UPDATE `HrChecklistTemplateTask` SET `action` = 'DETAILS'
  WHERE `templateId` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17' AND `title` = 'Fill in your bank and emergency contact details in My HR profile' AND `action` IS NULL
    AND EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17' AND `version` = 1 AND `createdById` IS NULL AND `updatedById` IS NULL);

UPDATE `HrChecklistTemplateTask` SET `action` = 'POLICIES'
  WHERE `templateId` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17' AND `title` = 'Read and accept the company policies' AND `action` IS NULL
    AND EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17' AND `version` = 1 AND `createdById` IS NULL AND `updatedById` IS NULL);

INSERT INTO `HrChecklistTemplateTask` (`id`, `templateId`, `title`, `description`, `ownerRole`, `ownerUserId`, `offsetDays`, `required`, `requiresDocumentTypeId`, `action`, `sortOrder`)
  SELECT `t`.`id`, '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17', `t`.`title`, NULL, `t`.`ownerRole`, NULL, `t`.`offsetDays`, false, NULL, `t`.`action`, `t`.`sortOrder`
  FROM (
    SELECT 'bc7a67c5-0a73-4007-9952-046181bf2a52' AS `id`, 12 AS `sortOrder`, 'Choose a buddy' AS `title`, 'MANAGER' AS `ownerRole`, -3 AS `offsetDays`, 'BUDDY' AS `action`
    UNION ALL SELECT '07b2f1fe-2d7f-41f5-9d02-761968679c8f', 13, 'Plan the first week', 'MANAGER', -2, 'FIRST_WEEK'
    UNION ALL SELECT '1c1c6ab3-1158-4ee6-9d7a-92d4f610dc6b', 14, 'Set goals for the first 30, 60 and 90 days', 'MANAGER', 5, 'GOALS'
    UNION ALL SELECT '407f8d7f-59f8-4f33-935d-5e613c587022', 15, 'Issue the appointment letter', 'HR', 0, 'APPOINTMENT_LETTER'
    UNION ALL SELECT '5e0a9c1d-7b36-4c82-a1f4-93d6b8e2074a', 16, 'Issue the equipment on the asset list', 'IT', 0, 'ASSETS'
  ) AS `t`
  WHERE EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17' AND `version` = 1 AND `createdById` IS NULL AND `updatedById` IS NULL)
    AND NOT EXISTS (SELECT 1 FROM `HrChecklistTemplateTask` WHERE `id` = 'bc7a67c5-0a73-4007-9952-046181bf2a52');

INSERT INTO `HrChecklistTemplateTask` (`id`, `templateId`, `title`, `description`, `ownerRole`, `ownerUserId`, `offsetDays`, `required`, `requiresDocumentTypeId`, `action`, `sortOrder`)
  SELECT 'c2f48b7e-06d9-4a53-8e1b-1d7a5c93f860', '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31', 'Take back everything on the asset list', NULL, 'IT', NULL, 0, true, NULL, 'ASSETS_BACK', 10
  FROM DUAL WHERE EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 1 AND `createdById` IS NULL AND `updatedById` IS NULL)
    AND NOT EXISTS (SELECT 1 FROM `HrChecklistTemplateTask` WHERE `id` = 'c2f48b7e-06d9-4a53-8e1b-1d7a5c93f860');

UPDATE `HrChecklistTemplate` SET `version` = 2, `updatedAt` = CURRENT_TIMESTAMP(3)
  WHERE `id` IN ('8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17', '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31') AND `version` = 1 AND `createdById` IS NULL AND `updatedById` IS NULL;
