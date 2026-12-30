-- Buddy Chat, phase 3: who is mentioned where, and what each person chose about notices. Only new tables.
--
-- Mentions of messages written before this are not in the table: they are encrypted, and only what was never read would count.
--
-- @rerunnable: tables are made only when they are missing, with their keys

CREATE TABLE IF NOT EXISTS `BuddyMention` (
    `chatId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL,

    INDEX `BuddyMention_userId_chatId_seq_idx`(`userId`, `chatId`, `seq`),
    INDEX `BuddyMention_at_idx`(`at`),
    PRIMARY KEY (`chatId`, `seq`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `BuddyPersonChoice` (
    `userId` VARCHAR(191) NOT NULL,
    `notices` BOOLEAN NOT NULL DEFAULT true,
    `showText` BOOLEAN NOT NULL DEFAULT false,
    `outsideHours` VARCHAR(16) NOT NULL DEFAULT 'WORKSPACE',
    `emailMentions` BOOLEAN NOT NULL DEFAULT true,
    `mentionMailAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
