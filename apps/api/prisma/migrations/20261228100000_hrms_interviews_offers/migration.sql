-- HRMS programme phase 4, Interviews and offers (docs/superpowers/plans/2026-12-25-hrms-interviews-offers.md D2).
--
-- What:
--   1. `HrJob`.`interviewPlan` (the job's own rounds) and `HrRequisition`.`budgetEnc` (its pay range, AES encrypted).
--   2. The OFFER code counter, inserted once (INSERT IGNORE): a re-run never resets it.
--   3. The document type ACCEPTED_OFFER, sensitive: an accepted letter is filed under it (D26).
--   4. to 10. The tables. UNIQUE HrInterview(openKey): one arranged interview per application and round. UNIQUE HrOffer(openKey): one
--      live offer per application. UNIQUE HrOffer(preJoinerId): accepting makes one pre-joiner. UNIQUE HrOffer(tokenHash).
--
-- No FK (1b D6): people are plain ids. Statuses are VARCHAR, checked by the services. No new permission key.
--
-- Idempotent: each CREATE TABLE and ADD COLUMN runs only while information_schema lacks it, through PREPARE; the inserts look first.
-- @rerunnable

-- 1. The columns.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrJob' AND COLUMN_NAME = 'interviewPlan'
);
SET @sql := IF(@col = 0, 'ALTER TABLE `HrJob` ADD COLUMN `interviewPlan` JSON NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRequisition' AND COLUMN_NAME = 'budgetEnc'
);
SET @sql := IF(@col = 0, 'ALTER TABLE `HrRequisition` ADD COLUMN `budgetEnc` TEXT NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. The code counter.
INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('OFFER', 1);

-- 3. The document type. The second name is for a workspace that already uses the first for a type of its own.
INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ACCEPTED_OFFER', 'Accepted offer letter', 'EMPLOYMENT', 'The offer letter as it was accepted. Filed by Hiring.', NULL, false, false, false, false, true, 8, 65, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ACCEPTED_OFFER' OR `name` = 'Accepted offer letter');

INSERT INTO `HrDocumentType` (`id`, `code`, `name`, `category`, `description`, `uploadNotice`, `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `maskedCopyOnly`, `sensitive`, `retentionYearsAfterExit`, `sortOrder`, `updatedAt`)
  SELECT UUID(), 'ACCEPTED_OFFER', 'Accepted offer letter (Hiring)', 'EMPLOYMENT', 'The offer letter as it was accepted. Filed by Hiring.', NULL, false, false, false, false, true, 8, 65, CURRENT_TIMESTAMP(3)
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE `code` = 'ACCEPTED_OFFER');

-- 4. HrInterviewOfferSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrInterviewOfferSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrInterviewOfferSettings` (
    `id` VARCHAR(16) NOT NULL DEFAULT ''default'',
    `version` INTEGER NOT NULL,
    `defaultRounds` JSON NOT NULL,
    `pipelineRounds` JSON NOT NULL,
    `feedbackDueHours` INTEGER NOT NULL,
    `offerApproval` BOOLEAN NOT NULL,
    `approversSeePay` BOOLEAN NOT NULL,
    `offerDays` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `minBasicPercent` INTEGER NOT NULL,
    `offerTemplates` JSON NOT NULL,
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

-- 5. HrInterview.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrInterview'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrInterview` (
    `id` VARCHAR(191) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `jobId` VARCHAR(191) NOT NULL,
    `roundId` VARCHAR(40) NOT NULL,
    `openKey` VARCHAR(191) NULL,
    `roundName` VARCHAR(60) NOT NULL,
    `guidance` TEXT NOT NULL,
    `skills` JSON NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `startsAt` DATETIME(3) NOT NULL,
    `endsAt` DATETIME(3) NOT NULL,
    `timeZone` VARCHAR(80) NOT NULL,
    `mode` VARCHAR(16) NOT NULL,
    `link` VARCHAR(500) NULL,
    `place` VARCHAR(300) NULL,
    `note` TEXT NULL,
    `sequence` INTEGER NOT NULL DEFAULT 0,
    `version` INTEGER NOT NULL DEFAULT 1,
    `candidateTold` BOOLEAN NULL,
    `candidateInvited` BOOLEAN NOT NULL DEFAULT false,
    `noShow` VARCHAR(16) NULL,
    `cancelNote` VARCHAR(500) NULL,
    `feedbackDueAt` DATETIME(3) NOT NULL,
    `recruiterRemindedAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrInterview_openKey_key`(`openKey`),
    INDEX `HrInterview_applicationId_idx`(`applicationId`),
    INDEX `HrInterview_jobId_status_startsAt_idx`(`jobId`, `status`, `startsAt`),
    INDEX `HrInterview_status_endsAt_idx`(`status`, `endsAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6. HrInterviewer.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrInterviewer'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrInterviewer` (
    `id` VARCHAR(191) NOT NULL,
    `interviewId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `reminders` INTEGER NOT NULL DEFAULT 0,
    `remindedAt` DATETIME(3) NULL,
    `askedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrInterviewer_interviewId_userId_key`(`interviewId`, `userId`),
    INDEX `HrInterviewer_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 7. HrScorecard.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrScorecard'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrScorecard` (
    `id` VARCHAR(191) NOT NULL,
    `interviewId` VARCHAR(191) NOT NULL,
    `interviewerId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `skills` JSON NOT NULL,
    `strengths` TEXT NULL,
    `concerns` TEXT NULL,
    `recommendation` VARCHAR(16) NULL,
    `notes` TEXT NULL,
    `submittedAt` DATETIME(3) NULL,
    `reopenedAt` DATETIME(3) NULL,
    `reopenedById` VARCHAR(191) NULL,
    `reopenedReason` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrScorecard_interviewId_interviewerId_version_key`(`interviewId`, `interviewerId`, `version`),
    INDEX `HrScorecard_interviewerId_idx`(`interviewerId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 8. HrOffer.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrOffer'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrOffer` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(16) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `candidateId` VARCHAR(191) NOT NULL,
    `jobId` VARCHAR(191) NOT NULL,
    `departmentId` VARCHAR(191) NOT NULL,
    `positionId` VARCHAR(191) NULL,
    `openKey` VARCHAR(191) NULL,
    `status` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `seen` INTEGER NOT NULL DEFAULT 1,
    `expiresOn` DATE NOT NULL,
    `tokenHash` VARCHAR(64) NULL,
    `sentAt` DATETIME(3) NULL,
    `openedAt` DATETIME(3) NULL,
    `answeredAt` DATETIME(3) NULL,
    `answerIpHash` VARCHAR(64) NULL,
    `recordedById` VARCHAR(191) NULL,
    `recordedHow` VARCHAR(500) NULL,
    `declineReason` VARCHAR(16) NULL,
    `declineNote` VARCHAR(500) NULL,
    `withdrawNote` VARCHAR(500) NULL,
    `preJoinerId` VARCHAR(191) NULL,
    `positionFilled` BOOLEAN NULL,
    `letterDocumentId` VARCHAR(191) NULL,
    `letterFiledAt` DATETIME(3) NULL,
    `erasedAt` DATETIME(3) NULL,
    `preparedById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrOffer_code_key`(`code`),
    UNIQUE INDEX `HrOffer_openKey_key`(`openKey`),
    UNIQUE INDEX `HrOffer_tokenHash_key`(`tokenHash`),
    UNIQUE INDEX `HrOffer_preJoinerId_key`(`preJoinerId`),
    INDEX `HrOffer_applicationId_idx`(`applicationId`),
    INDEX `HrOffer_candidateId_idx`(`candidateId`),
    INDEX `HrOffer_jobId_status_idx`(`jobId`, `status`),
    INDEX `HrOffer_status_expiresOn_idx`(`status`, `expiresOn`),
    INDEX `HrOffer_preparedById_idx`(`preparedById`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 9. HrOfferVersion.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrOfferVersion'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrOfferVersion` (
    `id` VARCHAR(191) NOT NULL,
    `offerId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `letterName` VARCHAR(120) NOT NULL,
    `designation` VARCHAR(120) NOT NULL,
    `gradeId` VARCHAR(191) NULL,
    `joiningDate` DATE NOT NULL,
    `siteId` VARCHAR(191) NULL,
    `managerId` VARCHAR(191) NOT NULL,
    `employmentType` VARCHAR(16) NOT NULL,
    `contractEndsOn` DATE NULL,
    `expiresOn` DATE NOT NULL,
    `payEnc` TEXT NULL,
    `letterEnc` MEDIUMTEXT NULL,
    `submittedAt` DATETIME(3) NULL,
    `submittedById` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NULL,
    `outcome` VARCHAR(16) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrOfferVersion_offerId_version_key`(`offerId`, `version`),
    INDEX `HrOfferVersion_submittedById_idx`(`submittedById`),
    INDEX `HrOfferVersion_managerId_idx`(`managerId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 10. HrOfferEvent.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrOfferEvent'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrOfferEvent` (
    `id` VARCHAR(191) NOT NULL,
    `offerId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `byId` VARCHAR(191) NULL,
    `version` INTEGER NOT NULL,

    INDEX `HrOfferEvent_offerId_at_idx`(`offerId`, `at`),
    INDEX `HrOfferEvent_byId_idx`(`byId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
