-- V28 Celebrations page: the one stored note per occasion (AI or template) and the wishes wall.
-- Guarded because it fans out to every tenant database and a re-run must be a no-op: each table is
-- CREATE TABLE IF NOT EXISTS, and each foreign key is added only when it is not there yet.
CREATE TABLE IF NOT EXISTS `CelebrationMessage` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `kind` ENUM('BIRTHDAY', 'ANNIVERSARY') NOT NULL,
    `date` DATE NOT NULL,
    `short` VARCHAR(200) NULL,
    `special` TEXT NULL,
    `source` VARCHAR(16) NULL,
    `model` VARCHAR(120) NULL,
    `lockedUntil` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `CelebrationMessage_userId_kind_date_key`(`userId`, `kind`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `CelebrationWish` (
    `id` VARCHAR(191) NOT NULL,
    `celebrantId` VARCHAR(191) NOT NULL,
    `kind` ENUM('BIRTHDAY', 'ANNIVERSARY') NOT NULL,
    `date` DATE NOT NULL,
    `authorId` VARCHAR(191) NOT NULL,
    `body` VARCHAR(280) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CelebrationWish_authorId_idx`(`authorId`),
    UNIQUE INDEX `CelebrationWish_celebrantId_kind_date_authorId_key`(`celebrantId`, `kind`, `date`, `authorId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @fk := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'CelebrationMessage' AND CONSTRAINT_NAME = 'CelebrationMessage_userId_fkey'
);
SET @sql := IF(@fk = 0,
  'ALTER TABLE `CelebrationMessage` ADD CONSTRAINT `CelebrationMessage_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @fk := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'CelebrationWish' AND CONSTRAINT_NAME = 'CelebrationWish_celebrantId_fkey'
);
SET @sql := IF(@fk = 0,
  'ALTER TABLE `CelebrationWish` ADD CONSTRAINT `CelebrationWish_celebrantId_fkey` FOREIGN KEY (`celebrantId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @fk := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'CelebrationWish' AND CONSTRAINT_NAME = 'CelebrationWish_authorId_fkey'
);
SET @sql := IF(@fk = 0,
  'ALTER TABLE `CelebrationWish` ADD CONSTRAINT `CelebrationWish_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
