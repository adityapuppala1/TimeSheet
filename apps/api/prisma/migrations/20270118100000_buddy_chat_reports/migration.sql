-- Buddy Chat, phase 3: reported messages, for the chosen reviewers only. Reasons, notes and the copied messages are encrypted with a key of
-- the report. Only new tables.
--
-- @rerunnable: tables are made only when they are missing, with their keys

CREATE TABLE IF NOT EXISTS `BuddyReport` (
    `id` VARCHAR(36) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `chatKind` VARCHAR(16) NOT NULL,
    `authorId` VARCHAR(191) NOT NULL,
    `reporterId` VARCHAR(191) NULL,
    `openKey` VARCHAR(64) NULL,
    `wrappedKey` VARCHAR(255) NOT NULL,
    `detailsEnc` BLOB NOT NULL,
    `noteEnc` BLOB NULL,
    `state` VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    `decision` VARCHAR(16) NULL,
    `decidedAt` DATETIME(3) NULL,
    `passingTo` DATETIME(3) NULL,
    `toldAt` DATETIME(3) NULL,
    `remindedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `BuddyReport_openKey_key`(`openKey`),
    INDEX `BuddyReport_state_createdAt_idx`(`state`, `createdAt`),
    INDEX `BuddyReport_state_decidedAt_idx`(`state`, `decidedAt`),
    INDEX `BuddyReport_reporterId_createdAt_idx`(`reporterId`, `createdAt`),
    INDEX `BuddyReport_authorId_idx`(`authorId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyReportCopy` (
    `reportId` VARCHAR(36) NOT NULL,
    `n` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `messageId` VARCHAR(36) NOT NULL,
    `senderId` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NOT NULL,
    `editedAt` DATETIME(3) NULL,
    `bodyEnc` BLOB NULL,

    INDEX `BuddyReportCopy_senderId_idx`(`senderId`),
    PRIMARY KEY (`reportId`, `n`),
    CONSTRAINT `BuddyReportCopy_reportId_fkey` FOREIGN KEY (`reportId`) REFERENCES `BuddyReport`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyReportEvent` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `reportId` VARCHAR(36) NOT NULL,
    `what` VARCHAR(16) NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `noteEnc` BLOB NULL,
    `at` DATETIME(3) NOT NULL,

    INDEX `BuddyReportEvent_reportId_id_idx`(`reportId`, `id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `BuddyReportEvent_reportId_fkey` FOREIGN KEY (`reportId`) REFERENCES `BuddyReport`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
