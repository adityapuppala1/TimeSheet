-- HRMS known-gap fixes, Lane D (docs/superpowers/plans/2026-12-16-hrms-gap-fixes.md D1-D3): documents and policies.
--
-- What:
--   1. `HrDocument`.`expiryReminderAttempts` (TINYINT, default 0), D2: failed sends of the claimed expiry stage. A failed
--      notice gives its claim back while this stays under the bound; a sent one resets it to 0.
--   2. `HrPolicyVersionOpen`, D3: one row per person and policy version whose file the download route SERVED to them.
--      Accepting a POLICY version needs one. Unique (versionId, userId); an index on userId.
--   3. `HrStorageMeter`, D1: the one row ('workspace') a storage reservation locks, seeded here.
--   4. `HrStorageReservation`, D1: bytes held for an upload in flight (id = the document id it will store), with indexes
--      on createdAt (the TTL and the sweep) and selfUploaderId (the self-upload cap).
--
-- Why these shapes:
--   - No FK (1b D6): ids only, so the opened record (evidence next to the acceptance) outlives the rows it names.
--   - A reservation row per upload, not a counter: a crash leaves a row with a time and a document id, so the sweep can
--     tell a dead reservation (older than the TTL) and remove its orphan file; a counter could not be reconciled.
--   - Existing acceptances stay valid: nothing is back-filled, and the accept route only asks for an opened row when it
--     would write a NEW acceptance.
--
-- Idempotent: the ADD COLUMN runs only while information_schema.COLUMNS has no such column, and each CREATE TABLE only
-- while information_schema.TABLES has no such table (and is IF NOT EXISTS besides), all through the house
-- information_schema + PREPARE guard. The meter seed is INSERT ... SELECT ... FROM DUAL WHERE NOT EXISTS. A re-run meets
-- its own output and does nothing.
-- @rerunnable

-- 1. HrDocument.expiryReminderAttempts.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'expiryReminderAttempts'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrDocument` ADD COLUMN `expiryReminderAttempts` TINYINT NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrPolicyVersionOpen.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPolicyVersionOpen'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPolicyVersionOpen` (
    `id` VARCHAR(191) NOT NULL,
    `policyId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `openedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `HrPolicyVersionOpen_versionId_userId_key`(`versionId`, `userId`),
    INDEX `HrPolicyVersionOpen_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrStorageMeter, then its one row.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrStorageMeter'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrStorageMeter` (
    `id` VARCHAR(20) NOT NULL,
    `touchedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT INTO `HrStorageMeter` (`id`, `touchedAt`)
SELECT 'workspace', CURRENT_TIMESTAMP(3) FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `HrStorageMeter` WHERE `id` = 'workspace');

-- 4. HrStorageReservation.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrStorageReservation'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrStorageReservation` (
    `id` VARCHAR(191) NOT NULL,
    `bytes` INTEGER NOT NULL,
    `selfUploaderId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `HrStorageReservation_createdAt_idx`(`createdAt`),
    INDEX `HrStorageReservation_selfUploaderId_idx`(`selfUploaderId`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
