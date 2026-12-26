-- HRMS programme phase 3, Hiring core: jobs, candidates, applications, their files and settings, and the RECRUITER role
-- (docs/superpowers/plans/2026-12-25-hrms-hiring.md D2, D4, D5, D9, D16).
--
-- What:
--   1. RECRUITER is appended to the RoleName enum on both columns that store it, so no stored index moves.
--   2. The RECRUITER Role row and the hr:hiring Permission row.
--   3. hr:hiring -> SUPER_ADMIN, HR_ADMIN, RECRUITER, and the EMPLOYEE baseline -> RECRUITER. Never HR (it reads through hr:view),
--      ADMIN, MANAGER, TEAM_LEAD or EMPLOYEE. The seed never runs on upgrade; tests/unit/hrms-roles.test.ts pins that both agree.
--   4. `HrRequisition`.`recruiterId`.
--   5. The JOB code counter, inserted once (INSERT IGNORE): a re-run never resets it.
--   6. The hiring tables. UNIQUE HrJob(requisitionId): one job per requisition. UNIQUE HrApplication(activeKey): one application in
--      progress per person and job. UNIQUE HrCandidateFile(currentKey): one current resume per application.
--
-- No FK (1b D6): people are plain ids. Statuses and codes are VARCHAR, checked by the services.
--
-- Idempotent: each MODIFY, CREATE TABLE and ADD COLUMN runs only while information_schema lacks it, through PREPARE; the role and
-- grant inserts are INSERT ... SELECT ... WHERE NOT EXISTS, which fails loudly if the enum did not land.
-- @rerunnable

-- 1. The enum on both columns.
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Role' AND COLUMN_NAME = 'name'
    AND COLUMN_TYPE LIKE '%''RECRUITER''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `Role` MODIFY `name` ENUM(''SUPER_ADMIN'', ''ADMIN'', ''MANAGER'', ''TEAM_LEAD'', ''EMPLOYEE'', ''HR'', ''HR_ADMIN'', ''RECRUITER'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'JoinRequest' AND COLUMN_NAME = 'roleGranted'
    AND COLUMN_TYPE LIKE '%''RECRUITER''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `JoinRequest` MODIFY `roleGranted` ENUM(''SUPER_ADMIN'', ''ADMIN'', ''MANAGER'', ''TEAM_LEAD'', ''EMPLOYEE'', ''HR'', ''HR_ADMIN'', ''RECRUITER'') NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The role and the key.
SET @has_role := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Role');
SET @has_perm := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Permission');
SET @has_rp   := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'RolePermission');

SET @sql := IF(@has_role > 0,
  'INSERT INTO `Role` (`id`, `name`, `description`) SELECT UUID(), ''RECRUITER'', ''RECRUITER'' WHERE NOT EXISTS (SELECT 1 FROM `Role` WHERE `name` = ''RECRUITER'')',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:hiring'', ''hr:hiring'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:hiring'')',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The grants.
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:hiring'' AND r.name IN (''SUPER_ADMIN'', ''HR_ADMIN'', ''RECRUITER'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''timesheets:write'' AND r.name IN (''RECRUITER'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''tickets:view'' AND r.name IN (''RECRUITER'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''tickets:write'' AND r.name IN (''RECRUITER'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''changes:write'' AND r.name IN (''RECRUITER'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. HrRequisition.recruiterId, with its index.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRequisition' AND COLUMN_NAME = 'recruiterId'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrRequisition` ADD COLUMN `recruiterId` VARCHAR(191) NULL, ADD INDEX `HrRequisition_recruiterId_idx`(`recruiterId`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5. The code counter.
INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('JOB', 1);

-- 6. HrHiringSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrHiringSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrHiringSettings` (
    `id` VARCHAR(16) NOT NULL DEFAULT ''default'',
    `version` INTEGER NOT NULL,
    `pipelines` JSON NOT NULL,
    `rejectionReasons` JSON NOT NULL,
    `sources` JSON NOT NULL,
    `careers` JSON NOT NULL,
    `candidateRetentionDays` INTEGER NOT NULL,
    `talentPoolDays` INTEGER NOT NULL,
    `reapplyDays` INTEGER NOT NULL,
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

-- 7. HrJob.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJob'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrJob` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `requisitionId` VARCHAR(191) NOT NULL,
    `slug` VARCHAR(120) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `departmentId` VARCHAR(191) NOT NULL,
    `hiringManagerId` VARCHAR(191) NOT NULL,
    `openings` INTEGER NOT NULL,
    `employmentType` VARCHAR(16) NOT NULL,
    `hireBy` DATE NOT NULL,
    `recruiterId` VARCHAR(191) NOT NULL,
    `description` TEXT NOT NULL,
    `skills` JSON NOT NULL,
    `experienceMin` INTEGER NOT NULL,
    `experienceMax` INTEGER NULL,
    `location` VARCHAR(120) NOT NULL,
    `workMode` VARCHAR(16) NOT NULL,
    `visibility` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `closeReason` VARCHAR(16) NULL,
    `closesOn` DATE NULL,
    `pipelineId` VARCHAR(40) NOT NULL,
    `stages` JSON NULL,
    `questions` JSON NOT NULL,
    `openedAt` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrJob_code_key`(`code`),
    UNIQUE INDEX `HrJob_requisitionId_key`(`requisitionId`),
    UNIQUE INDEX `HrJob_slug_key`(`slug`),
    INDEX `HrJob_status_visibility_idx`(`status`, `visibility`),
    INDEX `HrJob_recruiterId_idx`(`recruiterId`),
    INDEX `HrJob_hiringManagerId_idx`(`hiringManagerId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 8. HrCandidate.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCandidate'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCandidate` (
    `id` VARCHAR(191) NOT NULL,
    `email` VARCHAR(254) NULL,
    `name` VARCHAR(120) NOT NULL,
    `phone` VARCHAR(30) NULL,
    `phoneKey` VARCHAR(10) NULL,
    `talentPool` BOOLEAN NOT NULL DEFAULT false,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrCandidate_email_key`(`email`),
    INDEX `HrCandidate_phoneKey_idx`(`phoneKey`),
    INDEX `HrCandidate_talentPool_idx`(`talentPool`),
    INDEX `HrCandidate_erasedAt_idx`(`erasedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 9. HrApplication.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApplication'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrApplication` (
    `id` VARCHAR(191) NOT NULL,
    `jobId` VARCHAR(191) NOT NULL,
    `candidateId` VARCHAR(191) NOT NULL,
    `activeKey` VARCHAR(191) NULL,
    `status` VARCHAR(16) NOT NULL,
    `stageId` VARCHAR(40) NOT NULL,
    `stageAt` DATETIME(3) NOT NULL,
    `reachedKind` VARCHAR(16) NOT NULL,
    `source` VARCHAR(40) NOT NULL,
    `appliedAt` DATETIME(3) NOT NULL,
    `hiredAt` DATETIME(3) NULL,
    `sentName` VARCHAR(120) NULL,
    `sentPhone` VARCHAR(30) NULL,
    `currentCompany` VARCHAR(120) NULL,
    `currentTitle` VARCHAR(120) NULL,
    `experienceYears` DOUBLE NULL,
    `noticeDays` INTEGER NULL,
    `location` VARCHAR(120) NULL,
    `expectedPayEnc` TEXT NULL,
    `answers` JSON NULL,
    `noticeHash` VARCHAR(64) NULL,
    `noticeAcceptedAt` DATETIME(3) NULL,
    `keepForOtherJobs` BOOLEAN NOT NULL DEFAULT false,
    `ipHash` VARCHAR(64) NULL,
    `addedById` VARCHAR(191) NULL,
    `referredById` VARCHAR(191) NULL,
    `referralRelationship` VARCHAR(120) NULL,
    `referralNote` TEXT NULL,
    `rejectionReasonId` VARCHAR(40) NULL,
    `rejectedAt` DATETIME(3) NULL,
    `rejectedById` VARCHAR(191) NULL,
    `evidence` JSON NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrApplication_activeKey_key`(`activeKey`),
    INDEX `HrApplication_jobId_status_appliedAt_idx`(`jobId`, `status`, `appliedAt`),
    INDEX `HrApplication_candidateId_idx`(`candidateId`),
    INDEX `HrApplication_referredById_idx`(`referredById`),
    INDEX `HrApplication_appliedAt_idx`(`appliedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 10. HrApplicationEvent.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApplicationEvent'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrApplicationEvent` (
    `id` VARCHAR(191) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `byId` VARCHAR(191) NULL,
    `fromStageId` VARCHAR(40) NULL,
    `toStageId` VARCHAR(40) NULL,
    `text` TEXT NULL,

    INDEX `HrApplicationEvent_applicationId_at_idx`(`applicationId`, `at`),
    INDEX `HrApplicationEvent_byId_idx`(`byId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 11. HrCandidateFile.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCandidateFile'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCandidateFile` (
    `id` VARCHAR(191) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `currentKey` VARCHAR(191) NULL,
    `mime` VARCHAR(100) NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `sha256` VARCHAR(64) NULL,
    `storageKey` VARCHAR(191) NULL,
    `dataKeyEnc` TEXT NULL,
    `uploadedById` VARCHAR(191) NULL,
    `shreddedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrCandidateFile_currentKey_key`(`currentKey`),
    INDEX `HrCandidateFile_applicationId_idx`(`applicationId`),
    INDEX `HrCandidateFile_shreddedAt_idx`(`shreddedAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 12. HrCandidateNotice.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrCandidateNotice'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrCandidateNotice` (
    `hash` VARCHAR(64) NOT NULL,
    `text` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`hash`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
