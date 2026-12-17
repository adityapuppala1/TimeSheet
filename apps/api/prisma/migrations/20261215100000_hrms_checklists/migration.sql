-- HRMS phase 4a: the checklist engine tables and the seeded "Standard joining" template (spec 3.3;
-- plan 4a D1, D3, D4, D9).
--
-- What:
--   1. `HrChecklistTemplate`: a named, ordered list of tasks for one kind, versioned by copy (D3): every
--      edit bumps `version`, and a run never reads its template again after start. Archived, never
--      deleted. `code` is set only on the seeded row; `(kind, name)` is unique.
--      `HrChecklistTemplateTask`: one task of a template (owner role, optional named owner, offset in
--      days from the anchor, required, an optional required document type). An edit deletes and
--      re-inserts a template's tasks.
--   2. `HrChecklistRun`: one person's checklist, with a COPY of the template's name and version. One
--      OPEN run per (kind, subject) is the nullable unique `openKey` (the S7 pattern: NULLs never clash);
--      a key longer than VARCHAR(191) is stored as "sha256:<hex>" of it (hrChecklistOpenKey, the
--      hrPendingKey rule). The (status, createdAt) index serves the runs list, newest first.
--      `HrChecklistTask`: a COPY of each template task with its resolved assignee (D4), its offset and
--      its due date (anchor + offset; re-dated while open, D8), its status and the digest's claim day.
--      Its offset is INTEGER (the template's is SMALLINT): a manual due date is stored as a new offset
--      and may sit further from the anchor than a template offset can.
--   3. The seed: "Standard joining" (code STANDARD_JOINING, kind ONBOARDING, version 1) under the FIXED
--      id 8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17, then its eleven tasks.
--
-- Why these shapes:
--   - No FK (1b D6): template, run, task, document type and people are plain ids, so a run outlives the
--     template version, the accounts and the document types it names.
--   - The kinds, owner roles and statuses are MySQL ENUM(...) columns, as on `HrDocumentType`.`category`.
--     All three kinds exist from the start so phases 6 and 7 add no enum DDL, but
--     only ONBOARDING is live; OFFBOARDING and PAYROLL are seeded by phases 6 and 7 ("Standard exit",
--     "Monthly payroll inputs"), by their own migrations (D1).
--   - A required document is looked up by its stable code through a subselect (install ids differ), and
--     never resolves to a MEDICAL or POLICY_ACK type (D9; section 7, 3a): the subselect refuses those
--     categories, so the column is NULL rather than a health document type. NULL also when the type is
--     missing.
--   - Task text and notes are free text: never logged or audited (D14). Template and task descriptions,
--     task notes and a run's cancel reason may hold personal details; none is a cipher column.
--
-- Idempotent: each CREATE TABLE runs only while information_schema.TABLES has no such table (and is IF
-- NOT EXISTS besides), through the house information_schema + PREPARE guard. The seeds are INSERT ...
-- SELECT ... WHERE NOT EXISTS: the template on its code OR (kind, name), so a re-run after HR renamed
-- things adds nothing; its tasks only WHERE the template with the fixed id EXISTS AND NOT EXISTS any task
-- of that template, so a re-run never duplicates them and never undoes an HR edit. Every comparison is a
-- column against a literal (no derived-table column is compared), so no illegal mix of collations.
-- @rerunnable

-- 1a. HrChecklistTemplate.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistTemplate'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrChecklistTemplate` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(40) NULL,
    `kind` ENUM(''ONBOARDING'', ''OFFBOARDING'', ''PAYROLL'') NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `description` VARCHAR(300) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `archivedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrChecklistTemplate_code_key`(`code`),
    UNIQUE INDEX `HrChecklistTemplate_kind_name_key`(`kind`, `name`),
    INDEX `HrChecklistTemplate_kind_archivedAt_idx`(`kind`, `archivedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 1b. HrChecklistTemplateTask.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistTemplateTask'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrChecklistTemplateTask` (
    `id` VARCHAR(191) NOT NULL,
    `templateId` VARCHAR(191) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `description` VARCHAR(500) NULL,
    `ownerRole` ENUM(''HR'', ''IT'', ''MANAGER'', ''EMPLOYEE'', ''FINANCE'', ''ADMIN'') NOT NULL,
    `ownerUserId` VARCHAR(191) NULL,
    `offsetDays` SMALLINT NOT NULL,
    `required` BOOLEAN NOT NULL DEFAULT true,
    `requiresDocumentTypeId` VARCHAR(191) NULL,
    `sortOrder` INTEGER NOT NULL,

    INDEX `HrChecklistTemplateTask_templateId_sortOrder_idx`(`templateId`, `sortOrder`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2a. HrChecklistRun.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistRun'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrChecklistRun` (
    `id` VARCHAR(191) NOT NULL,
    `templateId` VARCHAR(191) NOT NULL,
    `templateVersion` INTEGER NOT NULL,
    `templateName` VARCHAR(80) NOT NULL,
    `kind` ENUM(''ONBOARDING'', ''OFFBOARDING'', ''PAYROLL'') NOT NULL,
    `subjectUserId` VARCHAR(191) NULL,
    `anchorDate` DATE NOT NULL,
    `status` ENUM(''OPEN'', ''DONE'', ''CANCELLED'') NOT NULL DEFAULT ''OPEN'',
    `openKey` VARCHAR(191) NULL,
    `startedById` VARCHAR(191) NOT NULL,
    `cancelledById` VARCHAR(191) NULL,
    `cancelReason` VARCHAR(500) NULL,
    `completedAt` DATETIME(3) NULL,
    `cancelledAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrChecklistRun_openKey_key`(`openKey`),
    INDEX `HrChecklistRun_status_kind_idx`(`status`, `kind`),
    INDEX `HrChecklistRun_subjectUserId_idx`(`subjectUserId`),
    INDEX `HrChecklistRun_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2b. HrChecklistTask.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistTask'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrChecklistTask` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `description` VARCHAR(500) NULL,
    `ownerRole` ENUM(''HR'', ''IT'', ''MANAGER'', ''EMPLOYEE'', ''FINANCE'', ''ADMIN'') NOT NULL,
    `assigneeId` VARCHAR(191) NULL,
    `assigneeSource` ENUM(''AUTO'', ''MANUAL'') NOT NULL DEFAULT ''AUTO'',
    `offsetDays` INTEGER NOT NULL,
    `dueDate` DATE NOT NULL,
    `required` BOOLEAN NOT NULL,
    `requiresDocumentTypeId` VARCHAR(191) NULL,
    `sortOrder` INTEGER NOT NULL,
    `status` ENUM(''TODO'', ''DONE'', ''SKIPPED'', ''BLOCKED'') NOT NULL DEFAULT ''TODO'',
    `note` VARCHAR(500) NULL,
    `doneById` VARCHAR(191) NULL,
    `doneAt` DATETIME(3) NULL,
    `lastRemindedOn` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrChecklistTask_runId_sortOrder_idx`(`runId`, `sortOrder`),
    INDEX `HrChecklistTask_assigneeId_status_idx`(`assigneeId`, `status`),
    INDEX `HrChecklistTask_status_dueDate_idx`(`status`, `dueDate`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3a. The "Standard joining" template, under its fixed id. A no-op once a row with its code, or an
-- ONBOARDING template with its name, exists.
INSERT INTO `HrChecklistTemplate` (`id`, `code`, `kind`, `name`, `description`, `version`, `createdById`, `updatedAt`)
  SELECT '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17', 'STANDARD_JOINING', 'ONBOARDING', 'Standard joining', 'The usual steps for a new employee''s first month: welcome, equipment, access, documents, payroll and check-ins.', 1, NULL, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `code` = 'STANDARD_JOINING' OR (`kind` = 'ONBOARDING' AND `name` = 'Standard joining'));

-- 3b. Its eleven tasks, in one statement, only while the template exists and has no task at all.
-- Offsets are days from the join date. The HR, IT, ADMIN and FINANCE tasks name nobody: they start in
-- the HR queue until HR names an owner on the template (D4).
INSERT INTO `HrChecklistTemplateTask` (`id`, `templateId`, `title`, `description`, `ownerRole`, `ownerUserId`, `offsetDays`, `required`, `requiresDocumentTypeId`, `sortOrder`)
  SELECT UUID(), '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17', `t`.`title`, NULL, `t`.`ownerRole`, NULL, `t`.`offsetDays`, `t`.`required`, `t`.`requiresDocumentTypeId`, `t`.`sortOrder`
  FROM (
    SELECT 1 AS `sortOrder`, 'Send the welcome email and first-day plan' AS `title`, 'HR' AS `ownerRole`, -3 AS `offsetDays`, true AS `required`, NULL AS `requiresDocumentTypeId`
    UNION ALL SELECT 2, 'Prepare the laptop and work accounts', 'IT', -2, true, NULL
    UNION ALL SELECT 3, 'Set up building access and the ID card', 'ADMIN', 0, true, NULL
    UNION ALL SELECT 4, 'Share your PAN card', 'EMPLOYEE', 0, true, (SELECT `id` FROM `HrDocumentType` WHERE `code` = 'PAN_CARD' AND `category` NOT IN ('MEDICAL', 'POLICY_ACK') LIMIT 1)
    UNION ALL SELECT 5, 'Fill in your bank and emergency contact details in My HR profile', 'EMPLOYEE', 3, true, NULL
    UNION ALL SELECT 6, 'First-week check-in', 'MANAGER', 5, true, NULL
    UNION ALL SELECT 7, 'Share your address proof', 'EMPLOYEE', 7, true, (SELECT `id` FROM `HrDocumentType` WHERE `code` = 'ADDRESS_PROOF' AND `category` NOT IN ('MEDICAL', 'POLICY_ACK') LIMIT 1)
    UNION ALL SELECT 8, 'Read and accept the company policies', 'EMPLOYEE', 7, true, NULL
    UNION ALL SELECT 9, 'Add to payroll and statutory registrations (PF and ESI where they apply)', 'FINANCE', 7, true, NULL
    UNION ALL SELECT 10, 'Share your degree certificate', 'EMPLOYEE', 14, false, (SELECT `id` FROM `HrDocumentType` WHERE `code` = 'DEGREE_CERTIFICATE' AND `category` NOT IN ('MEDICAL', 'POLICY_ACK') LIMIT 1)
    UNION ALL SELECT 11, '30-day check-in', 'MANAGER', 30, false, NULL
  ) AS `t`
  WHERE EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17')
    AND NOT EXISTS (SELECT 1 FROM `HrChecklistTemplateTask` WHERE `templateId` = '8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17');
