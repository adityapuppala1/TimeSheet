-- Pictures, videos, YouTube links, hashtags and mentions in announcements, surveys and lessons (packages/shared/src/hrms-media.ts).
--
-- What: `HrMediaItem`, what stands beside a text, in its order. `HrTextTag`, the hashtags of a text for the filter. `HrTextMention`, whom a text
-- names and whether they were told. `HrLearningFile` gets the size of a picture; the files themselves are its blocks, as before.
-- No foreign keys, as with the other HR tables: the services that write or remove an owner do the same with these rows
-- (apps/api/src/services/hr-media). A tag is compared byte by byte, so two words that differ in an accent stay two tags.
--
-- Additive.
-- @rerunnable: tables and columns are created only when missing

CREATE TABLE IF NOT EXISTS `HrMediaItem` (
  `ownerKind` VARCHAR(16) NOT NULL,
  `ownerId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `fileId` VARCHAR(191) NULL,
  `youtubeId` VARCHAR(11) NULL,
  `startSeconds` INTEGER NOT NULL DEFAULT 0,
  `alt` VARCHAR(300) NOT NULL,
  `decorative` BOOLEAN NOT NULL DEFAULT false,
  INDEX `HrMediaItem_fileId_idx` (`fileId`),
  PRIMARY KEY (`ownerKind`, `ownerId`, `position`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTextTag` (
  `ownerKind` VARCHAR(16) NOT NULL,
  `ownerId` VARCHAR(191) NOT NULL,
  `tag` VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  INDEX `HrTextTag_ownerKind_tag_idx` (`ownerKind`, `tag`),
  PRIMARY KEY (`ownerKind`, `ownerId`, `tag`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrTextMention` (
  `ownerKind` VARCHAR(16) NOT NULL,
  `ownerId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `current` BOOLEAN NOT NULL DEFAULT true,
  `told` BOOLEAN NOT NULL DEFAULT false,
  INDEX `HrTextMention_userId_idx` (`userId`),
  PRIMARY KEY (`ownerKind`, `ownerId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrLearningFile' AND COLUMN_NAME = 'width'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrLearningFile` ADD COLUMN `width` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrLearningFile' AND COLUMN_NAME = 'height'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrLearningFile` ADD COLUMN `height` INTEGER NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
