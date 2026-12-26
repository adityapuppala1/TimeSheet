-- Part F items 4 to 6 of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md: announcements, short surveys, training register.
--
-- What:
--   1. `HrmsSettings`: three module switches, OFF for every workspace.
--   2. The tables of the three modules. No foreign keys, as in the rest of HR.
--
-- `HrSurveyAnswer` has no person, no time and no growing number on purpose: see its comment in schema.prisma.
--
-- Additive.
-- @rerunnable: a column is added only when missing, a table is created only when missing.

-- 1. HrmsSettings.announcementsEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'announcementsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `announcementsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrmsSettings.surveysEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'surveysEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `surveysEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrmsSettings.trainingEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'trainingEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `trainingEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrModuleSettings` (
  `id` VARCHAR(32) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `value` JSON NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrAnnouncement` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `body` TEXT NOT NULL,
  `audienceKind` VARCHAR(16) NOT NULL,
  `audienceIds` JSON NOT NULL,
  `needsConfirm` BOOLEAN NOT NULL DEFAULT false,
  `sendEmail` BOOLEAN NOT NULL DEFAULT true,
  `status` VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  `publishAt` DATETIME(3) NULL,
  `expiresAt` DATETIME(3) NULL,
  `confirmRound` INTEGER NOT NULL DEFAULT 1,
  `version` INTEGER NOT NULL DEFAULT 1,
  `publishedById` VARCHAR(191) NULL,
  `withdrawnAt` DATETIME(3) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrAnnouncement_status_publishAt_idx`(`status`, `publishAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrAnnouncementReceipt` (
  `announcementId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `toldAt` DATETIME(3) NULL,
  `readAt` DATETIME(3) NULL,
  `confirmedAt` DATETIME(3) NULL,
  `confirmedRound` INTEGER NULL,
  `remindedAt` DATETIME(3) NULL,
  `reminders` INTEGER NOT NULL DEFAULT 0,

  INDEX `HrAnnouncementReceipt_userId_idx`(`userId`),
  PRIMARY KEY (`announcementId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSurvey` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `intro` TEXT NOT NULL,
  `questions` JSON NOT NULL,
  `anonymous` BOOLEAN NOT NULL DEFAULT true,
  `breakdown` VARCHAR(16) NOT NULL DEFAULT 'NONE',
  `audienceKind` VARCHAR(16) NOT NULL,
  `audienceIds` JSON NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  `opensAt` DATETIME(3) NULL,
  `closesAt` DATETIME(3) NULL,
  `settledAt` DATETIME(3) NULL,
  `remindedAt` DATETIME(3) NULL,
  `reminders` INTEGER NOT NULL DEFAULT 0,
  `version` INTEGER NOT NULL DEFAULT 1,
  `publishedById` VARCHAR(191) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrSurvey_status_closesAt_idx`(`status`, `closesAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSurveyInvite` (
  `surveyId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `told` BOOLEAN NOT NULL DEFAULT false,
  `answered` BOOLEAN NOT NULL DEFAULT false,

  INDEX `HrSurveyInvite_userId_idx`(`userId`),
  PRIMARY KEY (`surveyId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSurveyAnswer` (
  `id` VARCHAR(191) NOT NULL,
  `surveyId` VARCHAR(191) NOT NULL,
  `questionId` VARCHAR(40) NOT NULL,
  `value` VARCHAR(40) NULL,
  `textEnc` TEXT NULL,
  `groupEnc` TEXT NULL,

  INDEX `HrSurveyAnswer_surveyId_questionId_idx`(`surveyId`, `questionId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrSurveyNamedAnswer` (
  `id` VARCHAR(191) NOT NULL,
  `surveyId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `answersEnc` TEXT NULL,
  `answeredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `HrSurveyNamedAnswer_userId_idx`(`userId`),
  UNIQUE INDEX `HrSurveyNamedAnswer_surveyId_userId_key`(`surveyId`, `userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTrainingCourse` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `summary` TEXT NOT NULL,
  `provider` VARCHAR(120) NOT NULL DEFAULT '',
  `link` VARCHAR(500) NOT NULL DEFAULT '',
  `needsCertificate` BOOLEAN NOT NULL DEFAULT false,
  `validMonths` INTEGER NULL,
  `selfComplete` BOOLEAN NOT NULL DEFAULT true,
  `archivedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTrainingSession` (
  `id` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `startsAt` DATETIME(3) NOT NULL,
  `endsAt` DATETIME(3) NOT NULL,
  `place` VARCHAR(200) NOT NULL DEFAULT '',
  `seats` INTEGER NULL,
  `cancelledAt` DATETIME(3) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrTrainingSession_courseId_startsAt_idx`(`courseId`, `startsAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTrainingRule` (
  `id` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `targetKind` VARCHAR(16) NOT NULL,
  `targetId` VARCHAR(191) NOT NULL,
  `dueDays` INTEGER NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `endedAt` DATETIME(3) NULL,

  INDEX `HrTrainingRule_courseId_idx`(`courseId`),
  INDEX `HrTrainingRule_endedAt_idx`(`endedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTrainingRecord` (
  `id` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `openKey` VARCHAR(191) NULL,
  `status` VARCHAR(16) NOT NULL,
  `dueOn` DATE NULL,
  `ruleId` VARCHAR(191) NULL,
  `assignedById` VARCHAR(191) NULL,
  `sessionId` VARCHAR(191) NULL,
  `completedOn` DATE NULL,
  `completedById` VARCHAR(191) NULL,
  `expiresOn` DATE NULL,
  `returnNote` VARCHAR(500) NOT NULL DEFAULT '',
  `perfEntryId` VARCHAR(191) NULL,
  `goalId` VARCHAR(40) NULL,
  `toldAt` DATETIME(3) NULL,
  `dueRemindedAt` DATETIME(3) NULL,
  `expiryRemindedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  UNIQUE INDEX `HrTrainingRecord_openKey_key`(`openKey`),
  INDEX `HrTrainingRecord_userId_status_idx`(`userId`, `status`),
  INDEX `HrTrainingRecord_courseId_status_idx`(`courseId`, `status`),
  INDEX `HrTrainingRecord_sessionId_idx`(`sessionId`),
  INDEX `HrTrainingRecord_perfEntryId_idx`(`perfEntryId`),
  INDEX `HrTrainingRecord_expiresOn_idx`(`expiresOn`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTrainingCertificate` (
  `id` VARCHAR(191) NOT NULL,
  `recordId` VARCHAR(191) NOT NULL,
  `nameEnc` TEXT NULL,
  `mime` VARCHAR(100) NOT NULL,
  `sizeBytes` INTEGER NOT NULL,
  `sha256` VARCHAR(64) NULL,
  `storageKey` VARCHAR(191) NULL,
  `dataKeyEnc` TEXT NULL,
  `shreddedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `HrTrainingCertificate_recordId_idx`(`recordId`),
  INDEX `HrTrainingCertificate_shreddedAt_idx`(`shreddedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
