-- Learning courses (docs/superpowers/plans/2026-12-28-learning-courses.md): content for the courses of the training register.
--
-- What:
--   1. `HrmsSettings.learningEnabled`: the module switch, OFF for every workspace.
--   2. The tables of the module. No foreign keys, as in the rest of HR. Nothing of the training register changes.
--
-- Additive.
-- @rerunnable: a column is added only when missing, a table is created only when missing.

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'learningEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `learningEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrLearningCourse` (
  `id` VARCHAR(191) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  `category` VARCHAR(80) NOT NULL DEFAULT '',
  `catalogue` BOOLEAN NOT NULL DEFAULT false,
  `ordered` BOOLEAN NOT NULL DEFAULT false,
  `certificate` BOOLEAN NOT NULL DEFAULT true,
  `publishedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrLearningCourse_status_catalogue_idx`(`status`, `catalogue`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningSection` (
  `id` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `HrLearningSection_courseId_position_idx`(`courseId`, `position`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningLesson` (
  `id` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `sectionId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `minutes` INTEGER NULL,
  `required` BOOLEAN NOT NULL DEFAULT true,
  `preview` BOOLEAN NOT NULL DEFAULT false,
  `body` MEDIUMTEXT NULL,
  `link` VARCHAR(1000) NULL,
  `fileId` VARCHAR(191) NULL,
  `quiz` JSON NULL,
  `retiredAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrLearningLesson_courseId_idx`(`courseId`),
  INDEX `HrLearningLesson_fileId_idx`(`fileId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningFile` (
  `id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `mime` VARCHAR(100) NOT NULL,
  `sizeBytes` INTEGER NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removedAt` DATETIME(3) NULL,

  INDEX `HrLearningFile_createdAt_idx`(`createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningFilePart` (
  `id` VARCHAR(191) NOT NULL,
  `fileId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `sizeBytes` INTEGER NOT NULL,
  `sha256` VARCHAR(64) NOT NULL,
  `storageKey` VARCHAR(191) NOT NULL,
  `dataKeyEnc` TEXT NOT NULL,

  UNIQUE INDEX `HrLearningFilePart_fileId_position_key`(`fileId`, `position`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningPackage` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(200) NOT NULL,
  `launch` VARCHAR(500) NOT NULL,
  `entries` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningQuestion` (
  `id` VARCHAR(191) NOT NULL,
  `topic` VARCHAR(80) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `text` TEXT NOT NULL,
  `options` JSON NOT NULL,
  `correct` JSON NOT NULL,
  `explanation` TEXT NOT NULL,
  `archivedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrLearningQuestion_topic_idx`(`topic`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningAuthor` (
  `kind` VARCHAR(16) NOT NULL,
  `subjectId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `HrLearningAuthor_userId_idx`(`userId`),
  PRIMARY KEY (`kind`, `subjectId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningQuizQuestion` (
  `lessonId` VARCHAR(191) NOT NULL,
  `questionId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,

  INDEX `HrLearningQuizQuestion_questionId_idx`(`questionId`),
  PRIMARY KEY (`lessonId`, `questionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningProgress` (
  `recordId` VARCHAR(191) NOT NULL,
  `lessonId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `openedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `doneAt` DATETIME(3) NULL,
  `positionSeconds` INTEGER NOT NULL DEFAULT 0,
  `extraAttempts` INTEGER NOT NULL DEFAULT 0,
  `scorm` JSON NULL,
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrLearningProgress_userId_idx`(`userId`),
  INDEX `HrLearningProgress_lessonId_idx`(`lessonId`),
  PRIMARY KEY (`recordId`, `lessonId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningAttempt` (
  `id` VARCHAR(191) NOT NULL,
  `recordId` VARCHAR(191) NOT NULL,
  `lessonId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `number` INTEGER NOT NULL,
  `openKey` VARCHAR(191) NULL,
  `sheetEnc` MEDIUMTEXT NOT NULL,
  `answersEnc` MEDIUMTEXT NULL,
  `passPercent` INTEGER NOT NULL,
  `startedAt` DATETIME(3) NOT NULL,
  `endsAt` DATETIME(3) NULL,
  `finishedAt` DATETIME(3) NULL,
  `scorePercent` INTEGER NULL,
  `passed` BOOLEAN NULL,
  `late` BOOLEAN NOT NULL DEFAULT false,

  UNIQUE INDEX `HrLearningAttempt_recordId_lessonId_number_key`(`recordId`, `lessonId`, `number`),
  UNIQUE INDEX `HrLearningAttempt_openKey_key`(`openKey`),
  INDEX `HrLearningAttempt_userId_idx`(`userId`),
  INDEX `HrLearningAttempt_lessonId_idx`(`lessonId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningPath` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `summary` TEXT NOT NULL,
  `archivedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningPathCourse` (
  `pathId` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `dueDays` INTEGER NULL,

  INDEX `HrLearningPathCourse_courseId_idx`(`courseId`),
  PRIMARY KEY (`pathId`, `courseId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningPathRule` (
  `id` VARCHAR(191) NOT NULL,
  `pathId` VARCHAR(191) NOT NULL,
  `targetKind` VARCHAR(16) NOT NULL,
  `targetId` VARCHAR(191) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `endedAt` DATETIME(3) NULL,

  INDEX `HrLearningPathRule_pathId_idx`(`pathId`),
  INDEX `HrLearningPathRule_endedAt_idx`(`endedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningPathEnrolment` (
  `id` VARCHAR(191) NOT NULL,
  `pathId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  `ruleId` VARCHAR(191) NULL,
  `assignedById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `completedAt` DATETIME(3) NULL,
  `doneToldAt` DATETIME(3) NULL,

  UNIQUE INDEX `HrLearningPathEnrolment_pathId_userId_key`(`pathId`, `userId`),
  INDEX `HrLearningPathEnrolment_userId_idx`(`userId`),
  INDEX `HrLearningPathEnrolment_status_idx`(`status`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningCertificate` (
  `id` VARCHAR(191) NOT NULL,
  `number` VARCHAR(40) NOT NULL,
  `recordId` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `personName` VARCHAR(191) NOT NULL,
  `courseTitle` VARCHAR(150) NOT NULL,
  `issuedOn` DATE NOT NULL,
  `expiresOn` DATE NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `HrLearningCertificate_recordId_key`(`recordId`),
  UNIQUE INDEX `HrLearningCertificate_number_key`(`number`),
  INDEX `HrLearningCertificate_userId_idx`(`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningSuggestion` (
  `id` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `managerId` VARCHAR(191) NOT NULL,
  `openKey` VARCHAR(191) NULL,
  `note` VARCHAR(300) NOT NULL DEFAULT '',
  `status` VARCHAR(16) NOT NULL DEFAULT 'OPEN',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `answeredAt` DATETIME(3) NULL,

  UNIQUE INDEX `HrLearningSuggestion_openKey_key`(`openKey`),
  INDEX `HrLearningSuggestion_userId_idx`(`userId`),
  INDEX `HrLearningSuggestion_managerId_idx`(`managerId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrLearningDraft` (
  `id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `title` VARCHAR(80) NOT NULL,
  `content` JSON NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrLearningDraft_createdAt_idx`(`createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
