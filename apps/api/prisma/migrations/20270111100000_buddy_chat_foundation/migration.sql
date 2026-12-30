-- Buddy Chat, phase 1: settings, keys and the tables of chats, people, messages and search. Nothing existing is changed, and the
-- tables stay empty until a workspace switches Buddy Chat on.
--
-- Design: docs/superpowers/specs/2026-12-26-buddy-chat-architecture.md, sections 6 and 7. A message is keyed by chat and number;
-- the search table keeps the positions of 1,024 messages in one row.
--
-- @rerunnable: every table is created only when it is missing

CREATE TABLE IF NOT EXISTS `BuddyChatSettings` (
    `id` VARCHAR(16) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `value` JSON NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyWorkspaceKey` (
    `version` INTEGER NOT NULL,
    `wrappedKey` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyChat` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `kind` VARCHAR(16) NOT NULL,
    `directKey` VARCHAR(191) NULL,
    `titleEnc` BLOB NULL,
    `descriptionEnc` BLOB NULL,
    `wrappedKey` VARCHAR(255) NULL,
    `lastSeq` INTEGER NOT NULL DEFAULT 0,
    `lastChangeSeq` INTEGER NOT NULL DEFAULT 0,
    `indexedSeq` INTEGER NOT NULL DEFAULT 0,
    `lastMessageAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `BuddyChat_directKey_key`(`directKey`),
    INDEX `BuddyChat_lastMessageAt_idx`(`lastMessageAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyChatMember` (
    `chatId` INTEGER NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `role` VARCHAR(16) NOT NULL DEFAULT 'MEMBER',
    `joinedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `leftAt` DATETIME(3) NULL,
    `fromSeq` INTEGER NOT NULL DEFAULT 0,
    `lastReadSeq` INTEGER NOT NULL DEFAULT 0,
    `mutedUntil` DATETIME(3) NULL,
    `favourite` BOOLEAN NOT NULL DEFAULT false,
    INDEX `BuddyChatMember_userId_leftAt_idx`(`userId`, `leftAt`),
    PRIMARY KEY (`chatId`, `userId`),
    CONSTRAINT `BuddyChatMember_chatId_fkey` FOREIGN KEY (`chatId`) REFERENCES `BuddyChat`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyMessage` (
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `id` VARCHAR(36) NOT NULL,
    `senderId` VARCHAR(191) NULL,
    `clientId` VARCHAR(36) NOT NULL,
    `kind` VARCHAR(16) NOT NULL DEFAULT 'TEXT',
    `bodyEnc` BLOB NULL,
    `replyToSeq` INTEGER NULL,
    `threadSeq` INTEGER NULL,
    `sentAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `editedAt` DATETIME(3) NULL,
    `deletedAt` DATETIME(3) NULL,
    `deletedById` VARCHAR(191) NULL,
    `changeSeq` INTEGER NOT NULL DEFAULT 0,
    UNIQUE INDEX `BuddyMessage_id_key`(`id`),
    UNIQUE INDEX `BuddyMessage_chatId_senderId_clientId_key`(`chatId`, `senderId`, `clientId`),
    INDEX `BuddyMessage_chatId_threadSeq_idx`(`chatId`, `threadSeq`),
    INDEX `BuddyMessage_chatId_changeSeq_idx`(`chatId`, `changeSeq`),
    INDEX `BuddyMessage_sentAt_idx`(`sentAt`),
    PRIMARY KEY (`chatId`, `seq`),
    CONSTRAINT `BuddyMessage_chatId_fkey` FOREIGN KEY (`chatId`) REFERENCES `BuddyChat`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- `emoji` byte by byte: utf8mb4_unicode_ci counts many emoji as equal, and two reactions would meet in the primary key.
CREATE TABLE IF NOT EXISTS `BuddyReaction` (
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `emoji` VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`chatId`, `seq`, `userId`, `emoji`),
    CONSTRAINT `BuddyReaction_chatId_seq_fkey` FOREIGN KEY (`chatId`, `seq`) REFERENCES `BuddyMessage`(`chatId`, `seq`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyContact` (
    `userId` VARCHAR(191) NOT NULL,
    `otherId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    INDEX `BuddyContact_otherId_state_idx`(`otherId`, `state`),
    PRIMARY KEY (`userId`, `otherId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyDraft` (
    `chatId` INTEGER NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `bodyEnc` BLOB NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    INDEX `BuddyDraft_userId_idx`(`userId`),
    PRIMARY KEY (`chatId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddySaved` (
    `userId` VARCHAR(191) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `BuddySaved_chatId_seq_idx`(`chatId`, `seq`),
    PRIMARY KEY (`userId`, `chatId`, `seq`),
    CONSTRAINT `BuddySaved_chatId_seq_fkey` FOREIGN KEY (`chatId`, `seq`) REFERENCES `BuddyMessage`(`chatId`, `seq`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyEvent` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `chatId` INTEGER NOT NULL,
    `userId` VARCHAR(191) NULL,
    `kind` VARCHAR(24) NOT NULL,
    `seq` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `BuddyEvent_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddySearchWord` (
    `chatId` INTEGER NOT NULL,
    `code` BINARY(8) NOT NULL,
    `block` INTEGER NOT NULL,
    `positions` VARBINARY(2048) NOT NULL,
    PRIMARY KEY (`chatId`, `code`, `block`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
