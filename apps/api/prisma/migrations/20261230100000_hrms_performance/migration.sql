-- HRMS programme phase 6, Performance: settings, cycles, goal sheets, check-ins, reviews, peer feedback, rating changes,
-- reminders and improvement plans (docs/superpowers/plans/2026-12-25-hrms-performance.md D5 to D22).
--
-- What: the twelve tables. UNIQUE HrPerfEntry(cycleId, userId): a person is in a cycle once. UNIQUE HrPerfReview(entryId, kind):
-- one self review and one manager review. UNIQUE HrPerfPeerRequest(entryId, authorId): somebody is asked about a person once.
-- UNIQUE HrPerfReminder(cycleId, recipientId, step, day): the claim that makes two replicas send one reminder.
--
-- No permission keys (D2): hr:view, hr:manage and hr:config decide about cycles, a relation about everything else. The module
-- switch and both entitlements came with 20261227200000_hrms_modules_wiring. No FK (1b D6): people are plain ids. Statuses are
-- VARCHAR, checked by the services.
--
-- Idempotent: every CREATE TABLE runs only while information_schema lacks it, through PREPARE.
-- @rerunnable

-- 1. HrPerfSettings.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfSettings'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfSettings` (
    `id` VARCHAR(16) NOT NULL DEFAULT ''default'',
    `version` INTEGER NOT NULL,
    `data` JSON NOT NULL,
    `updatedById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrPerfCycle.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfCycle'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfCycle` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `periodStart` VARCHAR(10) NOT NULL,
    `periodEnd` VARCHAR(10) NOT NULL,
    `publishOn` VARCHAR(10) NOT NULL,
    `config` JSON NOT NULL,
    `scale` JSON NULL,
    `competencies` JSON NULL,
    `calibrationLog` JSON NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `openedById` VARCHAR(191) NULL,
    `openedAt` DATETIME(3) NULL,
    `closedById` VARCHAR(191) NULL,
    `closedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrPerfCycle_status_periodStart_idx`(`status`, `periodStart`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrPerfEntry.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfEntry'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfEntry` (
    `id` VARCHAR(191) NOT NULL,
    `cycleId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `reviewerId` VARCHAR(191) NOT NULL,
    `reviewerNamed` BOOLEAN NOT NULL DEFAULT false,
    `state` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `departmentId` VARCHAR(191) NULL,
    `departmentName` VARCHAR(191) NULL,
    `gradeId` VARCHAR(191) NULL,
    `goalsLeftOut` BOOLEAN NOT NULL DEFAULT false,
    `finalRating` INTEGER NULL,
    `lockedAt` DATETIME(3) NULL,
    `publishedAt` DATETIME(3) NULL,
    `acknowledgedAt` DATETIME(3) NULL,
    `acknowledgementComment` TEXT NULL,
    `hrNotes` JSON NULL,
    `managerToldId` VARCHAR(191) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrPerfEntry_cycleId_userId_key`(`cycleId`, `userId`),
    INDEX `HrPerfEntry_userId_idx`(`userId`),
    INDEX `HrPerfEntry_reviewerId_idx`(`reviewerId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. HrPerfSheet.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfSheet'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfSheet` (
    `entryId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `goals` JSON NULL,
    `sentGoals` JSON NULL,
    `savedAt` DATETIME(3) NULL,
    `submittedAt` DATETIME(3) NULL,
    `decidedAt` DATETIME(3) NULL,
    `decidedById` VARCHAR(191) NULL,
    `note` TEXT NULL,

    PRIMARY KEY (`entryId`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 5. HrPerfGoalChange.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfGoalChange'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfGoalChange` (
    `id` VARCHAR(191) NOT NULL,
    `entryId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `reason` TEXT NULL,
    `beforeGoals` JSON NULL,
    `afterGoals` JSON NULL,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `decidedAt` DATETIME(3) NULL,
    `decidedById` VARCHAR(191) NULL,
    `note` TEXT NULL,

    INDEX `HrPerfGoalChange_entryId_status_idx`(`entryId`, `status`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 6. HrPerfCheckIn.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfCheckIn'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfCheckIn` (
    `id` VARCHAR(191) NOT NULL,
    `entryId` VARCHAR(191) NOT NULL,
    `goalId` VARCHAR(40) NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `progress` INTEGER NULL,
    `status` VARCHAR(16) NOT NULL,
    `comment` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrPerfCheckIn_entryId_createdAt_idx`(`entryId`, `createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 7. HrPerfReview.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfReview'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfReview` (
    `id` VARCHAR(191) NOT NULL,
    `entryId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `content` JSON NULL,
    `score` JSON NULL,
    `workFacts` JSON NULL,
    `byId` VARCHAR(191) NULL,
    `savedAt` DATETIME(3) NULL,
    `submittedAt` DATETIME(3) NULL,
    `returnedNote` TEXT NULL,

    UNIQUE INDEX `HrPerfReview_entryId_kind_key`(`entryId`, `kind`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 8. HrPerfPeerRequest.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfPeerRequest'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfPeerRequest` (
    `id` VARCHAR(191) NOT NULL,
    `entryId` VARCHAR(191) NOT NULL,
    `cycleId` VARCHAR(191) NOT NULL,
    `authorId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `strengths` TEXT NULL,
    `improvements` TEXT NULL,

    UNIQUE INDEX `HrPerfPeerRequest_entryId_authorId_key`(`entryId`, `authorId`),
    INDEX `HrPerfPeerRequest_authorId_idx`(`authorId`),
    INDEX `HrPerfPeerRequest_cycleId_status_idx`(`cycleId`, `status`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 9. HrPerfRatingChange.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfRatingChange'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfRatingChange` (
    `id` VARCHAR(191) NOT NULL,
    `entryId` VARCHAR(191) NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `fromRating` INTEGER NULL,
    `toRating` INTEGER NULL,
    `reason` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrPerfRatingChange_entryId_createdAt_idx`(`entryId`, `createdAt`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 10. HrPerfReminder.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPerfReminder'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPerfReminder` (
    `id` VARCHAR(191) NOT NULL,
    `cycleId` VARCHAR(191) NOT NULL,
    `recipientId` VARCHAR(191) NOT NULL,
    `step` VARCHAR(16) NOT NULL,
    `day` VARCHAR(10) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrPerfReminder_cycleId_recipientId_step_day_key`(`cycleId`, `recipientId`, `step`, `day`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 11. HrImprovementPlan.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrImprovementPlan'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrImprovementPlan` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `managerId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `startsOn` VARCHAR(10) NOT NULL,
    `endsOn` VARCHAR(10) NOT NULL,
    `reviewDates` JSON NOT NULL,
    `reason` TEXT NULL,
    `targets` JSON NULL,
    `support` TEXT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `startedById` VARCHAR(191) NULL,
    `startedAt` DATETIME(3) NULL,
    `readAt` DATETIME(3) NULL,
    `extensions` JSON NULL,
    `outcome` VARCHAR(16) NULL,
    `outcomeNote` TEXT NULL,
    `closedById` VARCHAR(191) NULL,
    `closedAt` DATETIME(3) NULL,
    `erasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HrImprovementPlan_userId_status_idx`(`userId`, `status`),
    INDEX `HrImprovementPlan_managerId_status_idx`(`managerId`, `status`),
    INDEX `HrImprovementPlan_status_startsOn_idx`(`status`, `startsOn`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 12. HrImprovementPlanNote.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrImprovementPlanNote'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrImprovementPlanNote` (
    `id` VARCHAR(191) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `reviewDate` VARCHAR(10) NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `progress` VARCHAR(16) NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrImprovementPlanNote_planId_reviewDate_idx`(`planId`, `reviewDate`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
