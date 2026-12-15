-- HRMS phase 6: offboarding and record retention (spec 3.8, C11, section 7; plan 6 D2, D9, D10, D11).
--
-- What:
--   1. `HrExit`: one person's exit (resignation, termination, probation termination, end of contract,
--      other): SUBMITTED -> ACCEPTED -> COMPLETED, or WITHDRAWN. One open exit per person (D2) is the
--      nullable unique `openKey` ("exit:<userId>" while SUBMITTED or ACCEPTED, NULL once closed: the S7
--      pattern, NULLs never clash). The (status, lastWorkingDate) index serves the deactivation worker's
--      scan; the (userId, status) index serves every per-person read.
--   2. `HrRetentionCase`: one subject's (a former employee's or a withdrawn pre-joiner's) record retention
--      case (D10): OPEN, HELD (legal claim, investigation, statutory) or CLOSED. One open case per subject
--      is the nullable unique `openKey`; the (status, nextDueOn) index serves the queue and the daily sweep.
--   3. `HrChangeRequest`.`kind` gains EXIT_INITIATE and RETENTION_ERASE, appended after the eight existing
--      kinds (an ENUM append keeps every stored value).
--   4. `HrChangeRequest`.`erasedAt` and `HrPreJoiner`.`erasedAt`: set when the retention erase cleared a
--      row's personal details (D11); the row itself stays as a tombstone.
--   5. `HrmsSettings`.`hrRecordRetentionYears` (default 8, D10): how long HR records are kept after exit.
--   6. The seed (D9): "Standard exit" (code STANDARD_EXIT, kind OFFBOARDING, version 1) under the FIXED id
--      5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31, then its nine tasks, each offset from the last working day.
--
-- Why these shapes:
--   - No FK (1b D6): people, requests and pre-joiners are plain ids, so an exit and a retention case
--     outlive the accounts they name.
--   - reasonEnc and interviewEnc are ciphertext (D2, D6): the resignation reason and the exit interview
--     answers, sealed with the HR data key like every other HR cipher column, so hr:rekey covers them.
--     They are TEXT, omitted by default (TENANT_CLIENT_OMIT) and never logged or audited.
--   - The types, statuses, the F&F status, the subject kind and the hold reason are MySQL ENUM(...)
--     columns, in the Prisma enums' order.
--   - Days (submittedOn, the last days, exitDay, nextDueOn, holdUntil) are DATE: they are calendar days.
--   - The template's tasks use fixed ids so a re-run never duplicates them; no task needs a document type.
--
-- Idempotent: each CREATE TABLE runs only while information_schema.TABLES has no such table (and is IF
-- NOT EXISTS besides), each ADD COLUMN only while information_schema.COLUMNS has no such column, and the
-- ENUM append only while COLUMN_TYPE lacks either new kind, all through the house information_schema +
-- PREPARE guard. The seeds are INSERT ... SELECT ... WHERE NOT EXISTS: the template on its code OR (kind,
-- name), its tasks only WHERE the template with the fixed id EXISTS AND NOT EXISTS any task of it, so a
-- re-run meets its own output and does nothing, and never undoes an HR edit.
-- @rerunnable

-- 1. HrExit.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrExit'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrExit` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `type` ENUM(''RESIGNATION'', ''TERMINATION'', ''PROBATION_TERMINATION'', ''END_OF_CONTRACT'', ''OTHER'') NOT NULL,
    `status` ENUM(''SUBMITTED'', ''ACCEPTED'', ''WITHDRAWN'', ''COMPLETED'') NOT NULL DEFAULT ''SUBMITTED'',
    `openKey` VARCHAR(191) NULL,
    `submittedOn` DATE NOT NULL,
    `submittedById` VARCHAR(191) NOT NULL,
    `recordedById` VARCHAR(191) NULL,
    `noticeDays` INTEGER NULL,
    `policyLastDay` DATE NULL,
    `proposedLastDay` DATE NOT NULL,
    `lastWorkingDate` DATE NULL,
    `managerAcceptedAt` DATETIME(3) NULL,
    `managerAcceptedById` VARCHAR(191) NULL,
    `acceptedAt` DATETIME(3) NULL,
    `acceptedById` VARCHAR(191) NULL,
    `requestId` VARCHAR(191) NULL,
    `makerId` VARCHAR(191) NULL,
    `withdrawnAt` DATETIME(3) NULL,
    `withdrawnById` VARCHAR(191) NULL,
    `completedAt` DATETIME(3) NULL,
    `deactivationBlockedAt` DATETIME(3) NULL,
    `reasonEnc` TEXT NULL,
    `interviewEnc` TEXT NULL,
    `interviewAt` DATETIME(3) NULL,
    `interviewById` VARCHAR(191) NULL,
    `rehireEligible` BOOLEAN NULL,
    `fnfStatus` ENUM(''PENDING'', ''HANDED_OFF'', ''SIGNED_OFF'') NOT NULL DEFAULT ''PENDING'',
    `fnfHandedOffAt` DATETIME(3) NULL,
    `fnfHandedOffById` VARCHAR(191) NULL,
    `fnfSignedOffAt` DATETIME(3) NULL,
    `fnfSignedOffById` VARCHAR(191) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrExit_openKey_key`(`openKey`),
    INDEX `HrExit_status_lastWorkingDate_idx`(`status`, `lastWorkingDate`),
    INDEX `HrExit_userId_status_idx`(`userId`, `status`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrRetentionCase.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRetentionCase'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrRetentionCase` (
    `id` VARCHAR(191) NOT NULL,
    `subjectKind` ENUM(''USER'', ''PRE_JOINER'') NOT NULL,
    `subjectUserId` VARCHAR(191) NULL,
    `preJoinerId` VARCHAR(191) NULL,
    `openKey` VARCHAR(191) NULL,
    `status` ENUM(''OPEN'', ''HELD'', ''CLOSED'') NOT NULL DEFAULT ''OPEN'',
    `exitDay` DATE NOT NULL,
    `nextDueOn` DATE NOT NULL,
    `holdReason` ENUM(''LEGAL_CLAIM'', ''INVESTIGATION'', ''STATUTORY'', ''OTHER'') NULL,
    `holdUntil` DATE NULL,
    `heldById` VARCHAR(191) NULL,
    `heldAt` DATETIME(3) NULL,
    `lastErasedAt` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrRetentionCase_openKey_key`(`openKey`),
    INDEX `HrRetentionCase_status_nextDueOn_idx`(`status`, `nextDueOn`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrChangeRequest.kind: append EXIT_INITIATE and RETENTION_ERASE (NOT NULL, as created in
-- 20261214120000_hrms_change_requests).
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'kind'
    AND COLUMN_TYPE LIKE '%''EXIT_INITIATE''%' AND COLUMN_TYPE LIKE '%''RETENTION_ERASE''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `HrChangeRequest` MODIFY `kind` ENUM(''PROFILE_SENSITIVE'', ''PROBATION_EXTEND'', ''PROBATION_TERMINATE'', ''NOTICE_WAIVE'', ''LWD_CHANGE'', ''PAYROLL_REOPEN'', ''DOCUMENT_PURGE'', ''FNF_SIGNOFF'', ''EXIT_INITIATE'', ''RETENTION_ERASE'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4a. HrChangeRequest.erasedAt.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'erasedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChangeRequest` ADD COLUMN `erasedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4b. HrPreJoiner.erasedAt.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPreJoiner' AND COLUMN_NAME = 'erasedAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrPreJoiner` ADD COLUMN `erasedAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5. HrmsSettings.hrRecordRetentionYears (D10).
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'hrRecordRetentionYears'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `hrRecordRetentionYears` INTEGER NOT NULL DEFAULT 8',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6a. The seeded "Standard exit" template (D9).
INSERT INTO `HrChecklistTemplate` (`id`, `code`, `kind`, `name`, `description`, `version`, `createdById`, `updatedAt`)
  SELECT '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31', 'STANDARD_EXIT', 'OFFBOARDING', 'Standard exit', 'The usual steps before and after a person''s last working day: notice, handover, exit interview, assets, access, settlement and letters.', 1, NULL, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `code` = 'STANDARD_EXIT' OR (`kind` = 'OFFBOARDING' AND `name` = 'Standard exit'));

-- 6b. Its nine tasks, offset in days from the last working day, with fixed ids.
INSERT INTO `HrChecklistTemplateTask` (`id`, `templateId`, `title`, `description`, `ownerRole`, `ownerUserId`, `offsetDays`, `required`, `requiresDocumentTypeId`, `sortOrder`)
  SELECT `t`.`id`, '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31', `t`.`title`, NULL, `t`.`ownerRole`, NULL, `t`.`offsetDays`, `t`.`required`, NULL, `t`.`sortOrder`
  FROM (
    SELECT 'db09331a-36cb-437f-a9a7-b23f3bf54b04' AS `id`, 1 AS `sortOrder`, 'Confirm the last working day and notice' AS `title`, 'HR' AS `ownerRole`, -30 AS `offsetDays`, true AS `required`
    UNION ALL SELECT '473c231e-e831-4dbb-9ebf-e09f347f2d17', 2, 'Plan the knowledge handover', 'MANAGER', -21, true
    UNION ALL SELECT '82bd1433-c16a-4739-9fca-f2ae4146cca6', 3, 'Exit interview', 'HR', -7, false
    UNION ALL SELECT '20e8d719-d9de-46da-ad50-14133de5c13c', 4, 'Return laptop, ID card and other assets', 'EMPLOYEE', -1, true
    UNION ALL SELECT '30be23ec-2e76-4ee9-96f8-93dc4df96194', 5, 'Collect assets and confirm their condition', 'IT', 0, true
    UNION ALL SELECT '4314eabb-d32c-46e5-a081-5acf1b388705', 6, 'Remove system access: email, SaaS tools, VPN', 'IT', 0, true
    UNION ALL SELECT '4e1c285f-1b95-4da0-81c4-a0d21a0a27b3', 7, 'Review API keys and integrations they created', 'ADMIN', 0, true
    UNION ALL SELECT '0b19a5a2-5284-40da-84e4-394ca94c12a0', 8, 'Hand off full and final settlement inputs', 'FINANCE', 3, true
    UNION ALL SELECT 'a075d9bf-9ecd-4ae6-899c-12ac480f065b', 9, 'Issue the relieving and experience letters', 'HR', 7, true
  ) AS `t`
  WHERE EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31')
    AND NOT EXISTS (SELECT 1 FROM `HrChecklistTemplateTask` WHERE `templateId` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31');
