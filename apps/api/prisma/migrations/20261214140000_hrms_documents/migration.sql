-- HRMS phase 3a: the HR document types and the HR document metadata table (spec 3.5, C8, C9,
-- section 7; plan 3a D2, D4, D5, D10, D12, D14).
--
-- What:
--   1. `HrDocumentType`: the document types HR configures (PAN card, passport, offer letter, ...).
--      `restricted` (sensitive OR category MEDICAL) types are listed but not openable without
--      hr:documents:sensitive; MEDICAL types are hidden outright (D7). A MEDICAL type is always
--      sensitive. Names are unique forever; types are archived, never deleted (D5).
--   2. `HrDocument`: one row per stored document, METADATA ONLY. The bytes are not in the database:
--      they are an AES-256-GCM file at <STORAGE_HR_DIR>/<orgId>/<id>.bin under a random per-file data
--      key, and `dataKeyEnc` is that key wrapped by the HR_DATA_KEYS ring (D2, C8). A purge nulls
--      `dataKeyEnc` and `sha256` (crypto-shred, D10); `sha256` is the plaintext hash for duplicate
--      detection and the post-decrypt integrity check (D14). `dataKeyEnc`, `sha256` and `storageKey`
--      are in TENANT_CLIENT_OMIT. `userId` is nullable and `preJoinerId` exists for phase 4b (D12);
--      every 3a path sets `userId`.
--   3. The 11 seeded types, each by its stable `code` (D5, D6: Aadhaar is a masked copy only).
--
-- Why these shapes:
--   - Never the uploader's file name: file names carry ID numbers, so `fileName` is a generated
--     `<type-name-slug>-<YYYY-MM-DD>.<ext>` and no column for the original name exists (D4). A test
--     fails if one appears.
--   - The bytes are not in the database: no BLOB column; a backup of the database holds no document.
--   - No FK (1b D6): owner, uploader, decider and type are plain ids, so the HR record outlives the
--     accounts it describes.
--   - The enums are MySQL ENUM(...) columns, as on `HrChangeRequest`.
--
-- Idempotent: each CREATE runs only while information_schema has no such table (and is IF NOT EXISTS
-- besides), through the house information_schema + PREPARE guard. Each seed INSERT is
-- INSERT ... SELECT ... FROM DUAL WHERE NOT EXISTS on its code OR its name, so a re-run (or a type an
-- admin already renamed or created under that name) inserts nothing.
-- @rerunnable

-- 1. HrDocumentType.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocumentType'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrDocumentType` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(40) NULL,
    `name` VARCHAR(80) NOT NULL,
    `category` ENUM(''IDENTITY'', ''ADDRESS'', ''EDUCATION'', ''EMPLOYMENT'', ''MEDICAL'', ''POLICY_ACK'', ''OTHER'') NOT NULL,
    `description` VARCHAR(300) NULL,
    `uploadNotice` VARCHAR(300) NULL,
    `employeeCanUpload` BOOLEAN NOT NULL DEFAULT true,
    `requiresVerification` BOOLEAN NOT NULL DEFAULT true,
    `hasExpiry` BOOLEAN NOT NULL DEFAULT false,
    `maskedCopyOnly` BOOLEAN NOT NULL DEFAULT false,
    `sensitive` BOOLEAN NOT NULL DEFAULT false,
    `retentionYearsAfterExit` INTEGER NOT NULL DEFAULT 8,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `archivedAt` DATETIME(3) NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrDocumentType_code_key`(`code`),
    UNIQUE INDEX `HrDocumentType_name_key`(`name`),
    INDEX `HrDocumentType_archivedAt_sortOrder_idx`(`archivedAt`, `sortOrder`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrDocument (metadata only; the bytes are an encrypted file in STORAGE_HR_DIR).
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrDocument` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `preJoinerId` VARCHAR(191) NULL,
    `typeId` VARCHAR(191) NOT NULL,
    `fileName` VARCHAR(120) NOT NULL,
    `mime` VARCHAR(40) NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `sha256` CHAR(64) NULL,
    `storageKey` VARCHAR(120) NULL,
    `dataKeyEnc` TEXT NULL,
    `status` ENUM(''PENDING'', ''VERIFIED'', ''REJECTED'', ''NOT_REQUIRED'') NOT NULL,
    `rejectReason` VARCHAR(500) NULL,
    `expiresOn` DATE NULL,
    `uploadedById` VARCHAR(191) NOT NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `deletedAt` DATETIME(3) NULL,
    `deletedById` VARCHAR(191) NULL,
    `purgedAt` DATETIME(3) NULL,
    `purgedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrDocument_userId_deletedAt_idx`(`userId`, `deletedAt`),
    INDEX `HrDocument_status_deletedAt_createdAt_idx`(`status`, `deletedAt`, `createdAt`),
    INDEX `HrDocument_typeId_idx`(`typeId`),
    INDEX `HrDocument_userId_typeId_sha256_idx`(`userId`, `typeId`, `sha256`),
    INDEX `HrDocument_purgedAt_idx`(`purgedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The seeded types, in display order (sortOrder 10, 20, ...), every one with an 8-year retention
-- after exit. Literals only on both sides of each comparison (no derived-table column, so no
-- illegal mix of collations).
INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'PAN_CARD', 'PAN card', 'IDENTITY', NULL, NULL, true, true, false, false, true, 8, 10, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'PAN_CARD' OR `name` = 'PAN card');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'AADHAAR_MASKED', 'Aadhaar (masked copy)', 'IDENTITY', NULL, 'Upload a masked Aadhaar only, showing just the last 4 digits. TimeSphere must never hold a full Aadhaar number.', true, true, false, true, true, 8, 20, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'AADHAAR_MASKED' OR `name` = 'Aadhaar (masked copy)');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'PASSPORT', 'Passport', 'IDENTITY', NULL, NULL, true, true, true, false, true, 8, 30, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'PASSPORT' OR `name` = 'Passport');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ADDRESS_PROOF', 'Address proof', 'ADDRESS', NULL, NULL, true, true, false, false, false, 8, 40, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ADDRESS_PROOF' OR `name` = 'Address proof');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'DEGREE_CERTIFICATE', 'Degree certificate', 'EDUCATION', NULL, NULL, true, true, false, false, false, 8, 50, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'DEGREE_CERTIFICATE' OR `name` = 'Degree certificate');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'OFFER_LETTER', 'Offer letter', 'EMPLOYMENT', NULL, NULL, false, false, false, false, false, 8, 60, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'OFFER_LETTER' OR `name` = 'Offer letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'APPOINTMENT_LETTER', 'Appointment letter', 'EMPLOYMENT', NULL, NULL, false, false, false, false, false, 8, 70, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'APPOINTMENT_LETTER' OR `name` = 'Appointment letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'RELIEVING_LETTER', 'Relieving letter (previous employer)', 'EMPLOYMENT', NULL, NULL, true, true, false, false, false, 8, 80, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'RELIEVING_LETTER' OR `name` = 'Relieving letter (previous employer)');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'EXPERIENCE_LETTER', 'Experience letter (previous employer)', 'EMPLOYMENT', NULL, NULL, true, true, false, false, false, 8, 90, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'EXPERIENCE_LETTER' OR `name` = 'Experience letter (previous employer)');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'NDA', 'Signed NDA', 'EMPLOYMENT', NULL, NULL, false, false, false, false, false, 8, 100, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'NDA' OR `name` = 'Signed NDA');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'MEDICAL_FITNESS', 'Medical fitness certificate', 'MEDICAL', NULL, NULL, true, true, false, false, true, 8, 110, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'MEDICAL_FITNESS' OR `name` = 'Medical fitness certificate');
