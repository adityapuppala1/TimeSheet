-- HRMS phase 2: the HR profile table and the request flag (spec 3.4, C9; plan 2 D1, D10).
--
-- What:
--   1. `EmployeeProfile`, one row per person, keyed by `userId` (1:1 with User). It holds what an
--      employee keeps up to date themselves (personal email, addresses, emergency contacts, blood
--      group, marital status, nationality), HR's notice period, and the sensitive fields that change
--      only through a PROFILE_SENSITIVE maker-checker request (legal name, PAN, Aadhaar last 4, UAN,
--      bank details). PAN, UAN and the bank account number are encrypted with the HR_DATA_KEYS field
--      cipher (`panEnc`, `uanEnc`, `bankAccountEnc`; AAD binds org, table, userId and column); their
--      `*Last4` copies are what every view masks with, so a list never decrypts. `bankAccountIdx` is
--      the keyed blind index of the account number, so the engine can flag the same account on
--      another person's record without decrypting anything (C9, D10). `previousWorkEmail` and
--      `workEmailChangedAt` back the S1 work-email-swap guard (bank cooling, dual notices).
--   2. `HrChangeRequest`.`flag`: a handler's fixed warning for the checker (D10), never naming who.
--   3. `HrChangeRequest`.`matchIdx` and its index: the keyed blind index of the requested value (the
--      bank account), set only while the request is PENDING and cleared with `pendingKey`, so two
--      people's pending requests for the same account flag each other (D10). Never plaintext.
--
-- Why these shapes:
--   - Date of birth stays on User (C9), so it is not here.
--   - Never a full Aadhaar column: only `aadhaarLast4` CHAR(4) exists (spec anti-goal). A test fails
--     if any wider Aadhaar column appears.
--   - No foreign key (1b D6): the profile is plain-keyed by the user id, like HrChangeRequest, so the
--     HR record outlives the account it describes.
--
-- Idempotent: the CREATE runs only while information_schema has no such table (and is IF NOT EXISTS
-- besides); each ADD COLUMN runs only while information_schema has no such column (never MariaDB's
-- ADD COLUMN IF NOT EXISTS, which MySQL rejects); the ADD INDEX only while information_schema.STATISTICS
-- has no index of that name (CREATE INDEX). Both go through the house information_schema +
-- PREPARE guard, so a re-run meets its own output and does nothing.
-- @rerunnable

-- 1. EmployeeProfile.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'EmployeeProfile'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `EmployeeProfile` (
    `userId` VARCHAR(191) NOT NULL,
    `personalEmail` VARCHAR(254) NULL,
    `currentAddress` JSON NULL,
    `permanentAddress` JSON NULL,
    `emergencyContacts` JSON NULL,
    `bloodGroup` VARCHAR(3) NULL,
    `maritalStatus` VARCHAR(16) NULL,
    `nationality` VARCHAR(60) NULL,
    `noticePeriodDays` INTEGER NULL,
    `legalName` VARCHAR(120) NULL,
    `panEnc` TEXT NULL,
    `panLast4` VARCHAR(4) NULL,
    `aadhaarLast4` CHAR(4) NULL,
    `uanEnc` TEXT NULL,
    `uanLast4` VARCHAR(4) NULL,
    `bankAccountEnc` TEXT NULL,
    `bankAccountLast4` VARCHAR(4) NULL,
    `bankAccountIdx` VARCHAR(80) NULL,
    `bankIfsc` VARCHAR(11) NULL,
    `bankName` VARCHAR(120) NULL,
    `accountHolderName` VARCHAR(120) NULL,
    `previousWorkEmail` VARCHAR(191) NULL,
    `workEmailChangedAt` DATETIME(3) NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `EmployeeProfile_bankAccountIdx_idx`(`bankAccountIdx`),
    PRIMARY KEY (`userId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrChangeRequest.flag (the table is created by 20261214120000_hrms_change_requests).
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'flag'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChangeRequest` ADD COLUMN `flag` VARCHAR(160) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrChangeRequest.matchIdx, then its index.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'matchIdx'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChangeRequest` ADD COLUMN `matchIdx` VARCHAR(80) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND INDEX_NAME = 'HrChangeRequest_matchIdx_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrChangeRequest_matchIdx_idx` ON `HrChangeRequest`(`matchIdx`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
