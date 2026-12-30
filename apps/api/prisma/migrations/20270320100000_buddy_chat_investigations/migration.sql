-- Buddy Chat: investigations. Named chats can be read for a few days after two approvals. Reasons, names and notes are encrypted with a key of
-- the request; no message is ever stored here.
-- New tables only. `SignInChange` holds every change of how somebody could sign in, and who could have made it. Nothing ever clears it.
--
-- The rows below a request go with it. `chatId` has no foreign key: the record outlives the chat.
--
-- @rerunnable: tables are made only when they are missing, and a reset is copied only for somebody without any row

CREATE TABLE IF NOT EXISTS `BuddyInvestigation` (
    `id` VARCHAR(36) NOT NULL,
    `askedById` VARCHAR(191) NOT NULL,
    `state` VARCHAR(16) NOT NULL DEFAULT 'WAITING',
    `wrappedKey` VARCHAR(255) NOT NULL,
    `detailsEnc` BLOB NOT NULL,
    `scopeEnc` BLOB NOT NULL,
    `scopeHash` CHAR(64) NOT NULL,
    `peopleEnc` MEDIUMBLOB NOT NULL,
    `fromAt` DATETIME(3) NOT NULL,
    `toAt` DATETIME(3) NOT NULL,
    `days` INTEGER NOT NULL,
    `entries` INTEGER NOT NULL DEFAULT 0,
    `entriesMark` VARCHAR(64) NOT NULL DEFAULT '',
    `createdAt` DATETIME(3) NOT NULL,
    `lapsesAt` DATETIME(3) NOT NULL,
    `askedBehind` TEXT NOT NULL,
    `approvedAt` DATETIME(3) NULL,
    `accessEndsAt` DATETIME(3) NULL,
    `endedAt` DATETIME(3) NULL,
    `endedById` VARCHAR(191) NULL,
    `closingEnc` BLOB NULL,
    `toldAt` DATETIME(3) NULL,
    `remindedAt` DATETIME(3) NULL,
    `auditedAt` DATETIME(3) NULL,

    INDEX `BuddyInvestigation_state_accessEndsAt_idx`(`state`, `accessEndsAt`),
    INDEX `BuddyInvestigation_askedById_createdAt_idx`(`askedById`, `createdAt`),
    INDEX `BuddyInvestigation_createdAt_idx`(`createdAt`),
    INDEX `BuddyInvestigation_auditedAt_idx`(`auditedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyInvestigationChat` (
    `investigationId` VARCHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `result` VARCHAR(16) NOT NULL,
    `chatId` INTEGER NULL,
    `namedEnc` BLOB NULL,

    INDEX `BuddyInvestigationChat_chatId_idx`(`chatId`),
    PRIMARY KEY (`investigationId`, `position`),
    CONSTRAINT `BuddyInvestigationChat_investigationId_fkey` FOREIGN KEY (`investigationId`) REFERENCES `BuddyInvestigation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyInvestigationPerson` (
    `investigationId` VARCHAR(36) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `how` VARCHAR(16) NOT NULL DEFAULT 'NAMED',

    INDEX `BuddyInvestigationPerson_userId_idx`(`userId`),
    PRIMARY KEY (`investigationId`, `userId`),
    CONSTRAINT `BuddyInvestigationPerson_investigationId_fkey` FOREIGN KEY (`investigationId`) REFERENCES `BuddyInvestigation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyInvestigationApproval` (
    `investigationId` VARCHAR(36) NOT NULL,
    `approverId` VARCHAR(191) NOT NULL,
    `decision` VARCHAR(16) NOT NULL,
    `sealEnc` BLOB NOT NULL,
    `noteEnc` BLOB NULL,
    `approverSince` DATETIME(3) NOT NULL,
    `chosenById` VARCHAR(191) NULL,
    `chosenBehind` TEXT NOT NULL,
    `confirmedById` VARCHAR(191) NULL,
    `confirmedBehind` TEXT NOT NULL,
    `behind` TEXT NOT NULL,
    `at` DATETIME(3) NOT NULL,

    INDEX `BuddyInvestigationApproval_approverId_idx`(`approverId`),
    PRIMARY KEY (`investigationId`, `approverId`),
    CONSTRAINT `BuddyInvestigationApproval_investigationId_fkey` FOREIGN KEY (`investigationId`) REFERENCES `BuddyInvestigation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyInvestigationEvent` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `investigationId` VARCHAR(36) NOT NULL,
    `no` INTEGER NOT NULL,
    `what` VARCHAR(16) NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `position` INTEGER NULL,
    `fromSeq` INTEGER NULL,
    `toSeq` INTEGER NULL,
    `messages` INTEGER NULL,
    `fileId` VARCHAR(36) NULL,
    `at` DATETIME(3) NOT NULL,
    `mark` CHAR(64) NOT NULL,

    UNIQUE INDEX `BuddyInvestigationEvent_investigationId_no_key`(`investigationId`, `no`),
    PRIMARY KEY (`id`),
    CONSTRAINT `BuddyInvestigationEvent_investigationId_fkey` FOREIGN KEY (`investigationId`) REFERENCES `BuddyInvestigation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyInvestigationApprover` (
    `userId` VARCHAR(191) NOT NULL,
    `since` DATETIME(3) NOT NULL,
    `chosenById` VARCHAR(191) NULL,
    `chosenBehind` TEXT NOT NULL,
    `confirmedById` VARCHAR(191) NULL,
    `confirmedBehind` TEXT NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyInvestigationProposal` (
    `id` VARCHAR(16) NOT NULL,
    `peopleIds` TEXT NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `behind` TEXT NOT NULL,
    `at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `SignInChange` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `what` VARCHAR(16) NOT NULL,
    `byId` VARCHAR(191) NULL,
    `behind` TEXT NOT NULL,
    `ofId` VARCHAR(191) NULL,
    `fresh` BOOLEAN NOT NULL DEFAULT false,
    `at` DATETIME(3) NOT NULL,

    INDEX `SignInChange_at_idx`(`at`),
    INDEX `SignInChange_ofId_idx`(`ofId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Since when all of it is written down. An account that was made later and has no row is one that nobody can answer for.
CREATE TABLE IF NOT EXISTS `SignInRecord` (
    `id` VARCHAR(16) NOT NULL,
    `begunAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
INSERT INTO `SignInRecord` (`id`, `begunAt`) SELECT 'global', UTC_TIMESTAMP(3) FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `SignInRecord` WHERE `id` = 'global');

-- A reset from before this table counts as well. Who made it is not known.
INSERT INTO `SignInChange` (`what`, `byId`, `behind`, `ofId`, `at`)
SELECT 'PASSWORD_BEFORE', NULL, '[]', u.`id`, u.`signInResetByOtherAt` FROM `User` u
WHERE u.`signInResetByOtherAt` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `SignInChange` s WHERE s.`ofId` = u.`id`);
