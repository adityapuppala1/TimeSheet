-- Buddy Chat: Private chat. Two people write to each other and only their own devices can open it.
--
-- Seven new tables and one new column; nothing existing is changed or moved. What the tables hold is public keys, the server's half of a storage key
-- (sealed), copies the server has no key for, and that a message was sent. A person is a plain id, as in the neighbours: no foreign key to `User`.
-- `proof` of a report says whether the text a device sent is the one that was written; the reports there are have none.
--
-- The names of one-time keys differ in upper and lower case only, so `keyId` is utf8mb4_bin.
--
-- @rerunnable: tables are made only when they are missing, and so is the column

CREATE TABLE IF NOT EXISTS `BuddyPrivatePerson` (
    `userId` VARCHAR(191) NOT NULL,
    `identityKeys` TEXT NULL,
    `identityVersion` INTEGER NOT NULL DEFAULT 0,
    `deviceVersion` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `startedAgainAt` DATETIME(3) NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPrivateDevice` (
    `id` VARCHAR(36) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL DEFAULT 'WEB',
    `name` VARCHAR(60) NOT NULL,
    `browserId` VARCHAR(64) NOT NULL,
    `deviceKeys` TEXT NULL,
    `shareEnc` VARCHAR(255) NULL,
    `state` VARCHAR(16) NOT NULL DEFAULT 'WAITING',
    `main` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `approvedAt` DATETIME(3) NULL,
    `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `removedAt` DATETIME(3) NULL,
    `removedWhy` VARCHAR(16) NULL,

    INDEX `BuddyPrivateDevice_userId_state_idx`(`userId`, `state`),
    INDEX `BuddyPrivateDevice_lastSeenAt_idx`(`lastSeenAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPrivateKey` (
    `deviceId` VARCHAR(36) NOT NULL,
    `keyId` VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `value` TEXT NOT NULL,
    `fallback` BOOLEAN NOT NULL DEFAULT false,
    `givenAt` DATETIME(3) NULL,

    PRIMARY KEY (`deviceId`, `fallback`, `keyId`),
    CONSTRAINT `BuddyPrivateKey_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `BuddyPrivateDevice`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPrivateChat` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `pairKey` VARCHAR(191) NULL,
    `firstId` VARCHAR(191) NULL,
    `secondId` VARCHAR(191) NULL,
    `createdById` VARCHAR(191) NULL,
    `lastSeq` INTEGER NOT NULL DEFAULT 0,
    `lastMessageAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `joinedAt` DATETIME(3) NULL,

    UNIQUE INDEX `BuddyPrivateChat_pairKey_key`(`pairKey`),
    INDEX `BuddyPrivateChat_firstId_idx`(`firstId`),
    INDEX `BuddyPrivateChat_secondId_idx`(`secondId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPrivateMessage` (
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `id` VARCHAR(36) NOT NULL,
    `senderId` VARCHAR(191) NULL,
    `senderDeviceId` VARCHAR(36) NULL,
    `commitment` BINARY(32) NULL,
    `sentAt` DATETIME(3) NOT NULL,
    `removedAt` DATETIME(3) NULL,

    UNIQUE INDEX `BuddyPrivateMessage_id_key`(`id`),
    INDEX `BuddyPrivateMessage_sentAt_idx`(`sentAt`),
    INDEX `BuddyPrivateMessage_senderId_sentAt_idx`(`senderId`, `sentAt`),
    INDEX `BuddyPrivateMessage_chatId_removedAt_idx`(`chatId`, `removedAt`),
    PRIMARY KEY (`chatId`, `seq`),
    CONSTRAINT `BuddyPrivateMessage_chatId_fkey` FOREIGN KEY (`chatId`) REFERENCES `BuddyPrivateChat`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPrivateItem` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `deviceId` VARCHAR(36) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `silent` BOOLEAN NOT NULL DEFAULT false,
    `copyEnc` MEDIUMBLOB NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `BuddyPrivateItem_deviceId_id_idx`(`deviceId`, `id`),
    INDEX `BuddyPrivateItem_chatId_seq_idx`(`chatId`, `seq`),
    INDEX `BuddyPrivateItem_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`),
    CONSTRAINT `BuddyPrivateItem_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `BuddyPrivateDevice`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPrivateEvent` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `userId` VARCHAR(191) NOT NULL,
    `what` VARCHAR(16) NOT NULL,
    `deviceName` VARCHAR(60) NOT NULL,
    `at` DATETIME(3) NOT NULL,

    INDEX `BuddyPrivateEvent_userId_id_idx`(`userId`, `id`),
    INDEX `BuddyPrivateEvent_at_idx`(`at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyReport' AND COLUMN_NAME = 'proof'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `BuddyReport` ADD COLUMN `proof` VARCHAR(16) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
