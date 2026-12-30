-- Buddy Chat, phase 4: files, the messages that wait for them, the copies in reports, pinned messages, and the state of the virus scanner.
-- Names, texts and keys are encrypted. Only new tables.
--
-- @rerunnable: tables are made only when they are missing, with their keys

CREATE TABLE IF NOT EXISTS `BuddyFile` (
    `id` VARCHAR(36) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `problem` VARCHAR(24) NULL,
    `seq` INTEGER NULL,
    `place` INTEGER NOT NULL DEFAULT 0,
    `pendingId` VARCHAR(36) NULL,
    `kind` VARCHAR(16) NOT NULL,
    `contentType` VARCHAR(100) NOT NULL,
    `nameEnc` BLOB NOT NULL,
    `wrappedKey` VARCHAR(255) NULL,
    `blobId` VARCHAR(36) NULL,
    `thumbId` VARCHAR(36) NULL,
    `bytes` INTEGER NOT NULL,
    `width` INTEGER NULL,
    `height` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `touchedAt` DATETIME(3) NOT NULL,
    `sentAt` DATETIME(3) NULL,
    `tries` INTEGER NOT NULL DEFAULT 0,
    `nextTryAt` DATETIME(3) NULL,
    `leaseUntil` DATETIME(3) NULL,
    `leaseId` VARCHAR(36) NULL,

    INDEX `BuddyFile_chatId_seq_place_idx`(`chatId`, `seq`, `place`),
    INDEX `BuddyFile_chatId_kind_seq_idx`(`chatId`, `kind`, `seq`),
    INDEX `BuddyFile_ownerId_state_idx`(`ownerId`, `state`),
    INDEX `BuddyFile_state_createdAt_idx`(`state`, `createdAt`),
    INDEX `BuddyFile_pendingId_idx`(`pendingId`),
    INDEX `BuddyFile_blobId_idx`(`blobId`),
    INDEX `BuddyFile_thumbId_idx`(`thumbId`),
    INDEX `BuddyFile_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyBlob` (
    `id` VARCHAR(36) NOT NULL,
    `bytes` INTEGER NOT NULL,
    `heldBytes` INTEGER NOT NULL,
    `parts` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `scannedAt` DATETIME(3) NULL,
    `scannedBy` VARCHAR(100) NULL,
    `infectedAt` DATETIME(3) NULL,
    `releasedAt` DATETIME(3) NULL,
    `goneAt` DATETIME(3) NULL,

    INDEX `BuddyBlob_releasedAt_idx`(`releasedAt`),
    INDEX `BuddyBlob_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyBlobPart` (
    `blobId` VARCHAR(36) NOT NULL,
    `part` INTEGER NOT NULL,
    `nonce` VARCHAR(16) NOT NULL,

    PRIMARY KEY (`blobId`, `part`),
    CONSTRAINT `BuddyBlobPart_blobId_fkey` FOREIGN KEY (`blobId`) REFERENCES `BuddyBlob`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPendingSend` (
    `id` VARCHAR(36) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `senderId` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(36) NOT NULL,
    `bodyEnc` BLOB NOT NULL,
    `replyToSeq` INTEGER NULL,
    `threadSeq` INTEGER NULL,
    `state` VARCHAR(16) NOT NULL,
    `reason` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `BuddyPendingSend_chatId_senderId_clientId_key`(`chatId`, `senderId`, `clientId`),
    INDEX `BuddyPendingSend_senderId_idx`(`senderId`),
    INDEX `BuddyPendingSend_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyReportFile` (
    `reportId` VARCHAR(36) NOT NULL,
    `place` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `contentType` VARCHAR(100) NOT NULL,
    `nameEnc` BLOB NOT NULL,
    `wrappedKey` VARCHAR(255) NULL,
    `blobId` VARCHAR(36) NULL,
    `thumbId` VARCHAR(36) NULL,
    `bytes` INTEGER NOT NULL,
    `width` INTEGER NULL,
    `height` INTEGER NULL,

    INDEX `BuddyReportFile_blobId_idx`(`blobId`),
    INDEX `BuddyReportFile_thumbId_idx`(`thumbId`),
    PRIMARY KEY (`reportId`, `place`),
    CONSTRAINT `BuddyReportFile_reportId_fkey` FOREIGN KEY (`reportId`) REFERENCES `BuddyReport`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPin` (
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `byId` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `changeSeq` INTEGER NOT NULL,

    PRIMARY KEY (`chatId`, `seq`),
    CONSTRAINT `BuddyPin_chatId_seq_fkey` FOREIGN KEY (`chatId`, `seq`) REFERENCES `BuddyMessage`(`chatId`, `seq`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyFileState` (
    `id` VARCHAR(16) NOT NULL,
    `scanner` VARCHAR(16) NOT NULL DEFAULT 'UNKNOWN',
    `since` DATETIME(3) NULL,
    `message` VARCHAR(500) NULL,
    `version` VARCHAR(100) NULL,
    `definitionsAt` DATETIME(3) NULL,
    `testedAt` DATETIME(3) NULL,
    `testedMb` INTEGER NOT NULL DEFAULT 0,
    `askedAt` DATETIME(3) NULL,
    `infectedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
