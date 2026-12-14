-- HRMS phase 3b: document expiry reminders, the company policy library with acknowledgements, and the
-- HR privacy notice (spec 3.5, 7; plan 3b D1, D3, D7, D9).
--
-- What:
--   1. `HrDocument`.`expiryRemindedDays` (the smallest reminder stage already sent, 30 or 7) and an
--      index on `expiresOn`, for the daily expiry sweep and the Expiring view (D9, D11). The stage is
--      claimed with a conditional update before any notice goes, so a reminder is sent at most once.
--   2. `HrCompanyPolicy`: a company policy, or the one privacy notice (kind PRIVACY_NOTICE with
--      singletonKey 'PRIVACY_NOTICE', unique). Its scope uses the leave axes (null or [] = everyone),
--      worked out at read time over active people, never snapshotted (D6).
--      `HrCompanyPolicyVersion`: one row per published version (every version asks again, D5). A
--      POLICY version names the owner-less `HrDocument` row holding its file (D1: same encrypted
--      store, same rotation, same quota); a PRIVACY_NOTICE version carries plain text (D3).
--      `HrPolicyAcknowledgement`: who accepted which version, when, and from which IP (D7), one row
--      per version and person.
--   3. The `COMPANY_POLICY` document type (category POLICY_ACK) that policy files are stored under
--      (D1): not employee-uploadable, not verified, not sensitive.
--
-- Why these shapes:
--   - No FK (1b D6): policy, version, document and person are plain ids, so the acceptance record (the
--     evidence of what a person accepted) outlives the accounts and versions it describes.
--   - The privacy notice text is not personal data, so it is stored as plain MEDIUMTEXT (20 000
--     characters of utf8mb4 overflow a TEXT). The acceptance IP is personal data: it is omitted
--     (TENANT_CLIENT_OMIT) and served by no 3b route.
--   - The enum is a MySQL ENUM(...) column, as on `HrDocumentType`.`category`.
--
-- Idempotent: the ADD COLUMN runs only while information_schema.COLUMNS has no such column (never
-- ADD COLUMN IF NOT EXISTS, which MySQL rejects); the CREATE INDEX only while
-- information_schema.STATISTICS has no index of that name; each CREATE TABLE only while
-- information_schema.TABLES has no such table (and is IF NOT EXISTS besides). All go through the house
-- information_schema + PREPARE guard. The seed INSERTs are INSERT ... SELECT ... FROM DUAL WHERE NOT
-- EXISTS: the first on the code OR the name "Company policy"; the second, with the fallback name
-- "Company policy (policy library)", on the code OR that name (an HR-made type already holds the first
-- name); the third, the last resort when HR-made types hold both names (compared case-insensitively
-- under utf8mb4_unicode_ci), on the code only, with that name plus a random 8-character suffix. A
-- re-run meets its own output and does nothing. `sensitive` is a reserved word: it is backticked.
-- @rerunnable

-- 1. HrDocument.expiryRemindedDays, then the expiresOn index.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'expiryRemindedDays'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrDocument` ADD COLUMN `expiryRemindedDays` TINYINT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND INDEX_NAME = 'HrDocument_expiresOn_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrDocument_expiresOn_idx` ON `HrDocument`(`expiresOn`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2a. HrCompanyPolicy.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCompanyPolicy'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCompanyPolicy` (
    `id` VARCHAR(191) NOT NULL,
    `kind` ENUM(''POLICY'', ''PRIVACY_NOTICE'') NOT NULL,
    `singletonKey` VARCHAR(20) NULL,
    `title` VARCHAR(120) NOT NULL,
    `description` VARCHAR(300) NULL,
    `scopeEmploymentTypes` JSON NULL,
    `scopeSiteIds` JSON NULL,
    `currentVersionId` VARCHAR(191) NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrCompanyPolicy_singletonKey_key`(`singletonKey`),
    UNIQUE INDEX `HrCompanyPolicy_kind_title_key`(`kind`, `title`),
    INDEX `HrCompanyPolicy_archivedAt_idx`(`archivedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2b. HrCompanyPolicyVersion.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCompanyPolicyVersion'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCompanyPolicyVersion` (
    `id` VARCHAR(191) NOT NULL,
    `policyId` VARCHAR(191) NOT NULL,
    `number` INTEGER NOT NULL,
    `documentId` VARCHAR(191) NULL,
    `body` MEDIUMTEXT NULL,
    `changeNote` VARCHAR(300) NULL,
    `publishedById` VARCHAR(191) NOT NULL,
    `publishedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrCompanyPolicyVersion_documentId_key`(`documentId`),
    UNIQUE INDEX `HrCompanyPolicyVersion_policyId_number_key`(`policyId`, `number`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2c. HrPolicyAcknowledgement.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPolicyAcknowledgement'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPolicyAcknowledgement` (
    `id` VARCHAR(191) NOT NULL,
    `policyId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `acknowledgedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `ipAddress` VARCHAR(45) NULL,

    UNIQUE INDEX `HrPolicyAcknowledgement_versionId_userId_key`(`versionId`, `userId`),
    INDEX `HrPolicyAcknowledgement_userId_idx`(`userId`),
    INDEX `HrPolicyAcknowledgement_policyId_userId_idx`(`policyId`, `userId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The COMPANY_POLICY document type (D1). Literals only on both sides of each comparison (no derived-
-- table column, so no illegal mix of collations). Three steps, each a no-op once a COMPANY_POLICY row
-- exists: the name "Company policy"; else the fallback name "Company policy (policy library)" when an
-- HR-made type already holds the first; else a suffixed name when HR-made types hold both.
INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'COMPANY_POLICY', 'Company policy', 'POLICY_ACK', NULL, NULL, false, false, false, false, false, 8, 200, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'COMPANY_POLICY' OR `name` = 'Company policy');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'COMPANY_POLICY', 'Company policy (policy library)', 'POLICY_ACK', NULL, NULL, false, false, false, false, false, 8, 200, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'COMPANY_POLICY' OR `name` = 'Company policy (policy library)');

-- Last resort: HR-made types hold both names (the collation compares them case-insensitively), so the
-- name gets a random 8-character suffix (from UUID(), converted to utf8mb4 so CONCAT mixes no
-- collations) that no type in practice already holds, so the migration does not halt on
-- HrDocumentType_name_key.
INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'COMPANY_POLICY', CONCAT('Company policy (policy library) ', CONVERT(LEFT(UUID(), 8) USING utf8mb4)), 'POLICY_ACK', NULL, NULL, false, false, false, false, false, 8, 200, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'COMPANY_POLICY');
