-- HRMS phase 7: the payroll hand-off (spec 3.9, C1, section 7; plan 7 D3, D4, D9, D12).
--
-- What:
--   1. `PayrollMonthLock` gains the nine lock request columns of the two-person lock (D4): lockRequestedById,
--      lockRequestedAt, lockReviewHash (the payrollRowsHash the requester reviewed), lockForce, lockNote,
--      lockReviewStaleAt, lockSentBackAt, lockSentBackById and lockSentBackReason. The month's state (D3) is derived
--      from them and from `status`; no state column is stored. A row at version 0 was never locked.
--   2. `PayrollMonthSnapshot`.`preparedById`: who sent the version for lock approval (the maker); lockedById stays
--      the approver. Null for a single-person lock (the payroll module off).
--   3. `HrChecklistRun`.`payrollMonth` ("YYYY-MM") and its index: the third run subject, a payroll month (D12).
--   4. `HrmsSettings`.`payrollExportProfile` (default GENERIC, D9): the provider profile the export pre-selects.
--   5. The seed (D12): "Monthly payroll inputs" (code STANDARD_PAYROLL, kind PAYROLL, version 1) under the FIXED
--      id cce4d3c3-8d78-49da-a0fb-18dc43db8996, then its nine tasks, each offset from the month's last day.
--
-- Why these shapes:
--   - No FK (1b D6): the requester, the sender-back and the preparer are plain ids, so a lock row and a snapshot
--     outlive the accounts they name. Snapshots are wage records, never anonymised (D14).
--   - lockNote and lockSentBackReason are free text: shown in-app only, never logged, audited or mailed (D4).
--   - lockReviewHash is CHAR(64): a lowercase hex sha256, like PayrollMonthSnapshot.contentHash.
--   - No enum change: PAYROLL_REOPEN is an HrChangeKind since 1b, and PAYROLL an HrChecklistKind since 4a.
--   - The template's tasks use fixed ids so a re-run never duplicates them; no task needs a document type, and every
--     owner is HR, FINANCE or ADMIN (a month has no employee or manager).
--
-- Idempotent: each ADD COLUMN runs only while information_schema.COLUMNS has no such column, and the CREATE INDEX
-- only while information_schema.STATISTICS has no index of that name, all through the house information_schema +
-- PREPARE guard. The seeds are INSERT ... SELECT ... WHERE NOT EXISTS: the template on its code OR (kind, name), its
-- tasks only WHERE the template with the fixed id EXISTS AND NOT EXISTS any task of it, so a re-run meets its own
-- output and does nothing, and never undoes an HR edit.
-- @rerunnable

-- 1a. PayrollMonthLock.lockRequestedById.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockRequestedById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockRequestedById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1b. PayrollMonthLock.lockRequestedAt.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockRequestedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockRequestedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1c. PayrollMonthLock.lockReviewHash.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockReviewHash'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockReviewHash` CHAR(64) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1d. PayrollMonthLock.lockForce.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockForce'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockForce` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1e. PayrollMonthLock.lockNote.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockNote'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockNote` VARCHAR(500) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1f. PayrollMonthLock.lockReviewStaleAt.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockReviewStaleAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockReviewStaleAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1g. PayrollMonthLock.lockSentBackAt.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockSentBackAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockSentBackAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1h. PayrollMonthLock.lockSentBackById.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockSentBackById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockSentBackById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1i. PayrollMonthLock.lockSentBackReason.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthLock' AND COLUMN_NAME = 'lockSentBackReason'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthLock` ADD COLUMN `lockSentBackReason` VARCHAR(500) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. PayrollMonthSnapshot.preparedById.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PayrollMonthSnapshot' AND COLUMN_NAME = 'preparedById'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PayrollMonthSnapshot` ADD COLUMN `preparedById` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3a. HrChecklistRun.payrollMonth.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistRun' AND COLUMN_NAME = 'payrollMonth'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChecklistRun` ADD COLUMN `payrollMonth` VARCHAR(7) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3b. HrChecklistRun.payrollMonth's index.
SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistRun' AND INDEX_NAME = 'HrChecklistRun_payrollMonth_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrChecklistRun_payrollMonth_idx` ON `HrChecklistRun`(`payrollMonth`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. HrmsSettings.payrollExportProfile.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'payrollExportProfile'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `payrollExportProfile` VARCHAR(16) NOT NULL DEFAULT ''GENERIC''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5a. The seeded "Monthly payroll inputs" template (D12).
INSERT INTO `HrChecklistTemplate` (`id`, `code`, `kind`, `name`, `description`, `version`, `createdById`, `updatedAt`)
  SELECT 'cce4d3c3-8d78-49da-a0fb-18dc43db8996', 'STANDARD_PAYROLL', 'PAYROLL', 'Monthly payroll inputs', 'The usual steps around a month''s payroll hand-off: check joiners and leavers, chase what is pending, lock the month through two people, export the inputs and confirm the provider ran it.', 1, NULL, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `code` = 'STANDARD_PAYROLL' OR (`kind` = 'PAYROLL' AND `name` = 'Monthly payroll inputs'));

-- 5b. Its nine tasks, offset in days from the month's last day, with fixed ids.
INSERT INTO `HrChecklistTemplateTask` (`id`, `templateId`, `title`, `description`, `ownerRole`, `ownerUserId`, `offsetDays`, `required`, `requiresDocumentTypeId`, `sortOrder`)
  SELECT `t`.`id`, 'cce4d3c3-8d78-49da-a0fb-18dc43db8996', `t`.`title`, NULL, `t`.`ownerRole`, NULL, `t`.`offsetDays`, `t`.`required`, NULL, `t`.`sortOrder`
  FROM (
    SELECT '30935c07-a640-45bb-bb4d-0bd588f424b7' AS `id`, 1 AS `sortOrder`, 'Confirm new joiners'' bank and PAN details are verified' AS `title`, 'HR' AS `ownerRole`, -7 AS `offsetDays`, true AS `required`
    UNION ALL SELECT 'a3651dd6-a147-4aa4-9813-05ce7556e10d', 2, 'Chase pending leave requests and attendance corrections', 'HR', -3, true
    UNION ALL SELECT '556758fb-b0d1-4dc4-9eac-99e4b97db5be', 3, 'Collect variable pay, reimbursements and deductions (outside TimeSphere)', 'FINANCE', -3, true
    UNION ALL SELECT '6911f619-ace4-4649-b9b1-c21c33f16fbe', 4, 'Review new joiners and leavers for the month', 'HR', 1, true
    UNION ALL SELECT 'b621f3a6-65ee-4a05-897c-3d87443a4160', 5, 'Send the month for lock approval', 'HR', 1, true
    UNION ALL SELECT '4a6020fc-f7e5-4b2a-bf71-9ce8815669da', 6, 'Approve and lock the month', 'HR', 2, true
    UNION ALL SELECT '763d0df6-efb0-4a0f-b918-7262a3c3b9f1', 7, 'Export inputs to the payroll provider', 'FINANCE', 2, true
    UNION ALL SELECT '0c26eee2-078b-4100-a498-c464010e236c', 8, 'Hand off full and final inputs for leavers', 'FINANCE', 2, true
    UNION ALL SELECT 'e06210dc-11e2-49a9-a125-6a0eead33a89', 9, 'Confirm the provider processed the month', 'FINANCE', 7, true
  ) AS `t`
  WHERE EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = 'cce4d3c3-8d78-49da-a0fb-18dc43db8996')
    AND NOT EXISTS (SELECT 1 FROM `HrChecklistTemplateTask` WHERE `templateId` = 'cce4d3c3-8d78-49da-a0fb-18dc43db8996');
