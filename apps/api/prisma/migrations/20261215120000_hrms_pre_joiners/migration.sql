-- HRMS phase 4b: pre-joiners, the checklist run's second subject, and the pre-joiner document index
-- (spec 3.6, C6; plan 4b D1, D2, D10, D12).
--
-- What:
--   1. `HrPreJoiner`: a person who has been offered a job and is not a user yet (spec G5): no seat, no
--      login. OFFERED -> ACCEPTED -> JOINED (through conversion only), or OFFERED | ACCEPTED -> WITHDRAWN
--      (D3). `userId` is set on conversion and is unique: one account per pre-joiner (D9). The
--      (status, plannedJoinDate) index serves the Upcoming list; the personalEmail index serves the D1
--      duplicate check, a plain lookup and never a unique key (a duplicate is harmless; HR withdraws one).
--      `employmentType` is the `User` enum, in its order: conversion copies it into User.employmentType.
--   2. `HrChecklistRun`.`preJoinerId`: a run belongs to a user (`subjectUserId`) or to a pre-joiner
--      (`preJoinerId`), never both (D10); conversion moves the run to the new user. Indexed.
--   3. The `HrDocument`.`preJoinerId` index (the 3a D12 carry-over): the column exists since 3a, nullable,
--      and a document's file AAD is keyed by the document id, so conversion re-owns rows without
--      re-encryption (D12).
--
-- Why these shapes:
--   - No FK (1b D6): managerId, siteId, userId and the actor ids are plain ids, and conversion checks the
--     manager and the site again.
--   - The status and withdraw reason are MySQL ENUM(...) columns, as on `HrChecklistRun`.`status`. The
--     reason is a fixed list, never free text: an enum carries no personal detail.
--   - personalEmail and phone are personal data of a non-user: never logged or audited (D2). They are not
--     "sensitive" in the spec 3.4 sense, so no cipher column (hr:rekey is unchanged); they are omitted by
--     default (TENANT_CLIENT_OMIT) and nulled at conversion.
--   - No seed: pre-joiners are HR's records.
--
-- Idempotent: the CREATE TABLE runs only while information_schema.TABLES has no such table (and is IF NOT
-- EXISTS besides); the ADD COLUMN only while information_schema.COLUMNS has no such column (never ADD
-- COLUMN IF NOT EXISTS, which MySQL rejects); each CREATE INDEX only while information_schema.STATISTICS
-- has no index of that name. All go through the house information_schema + PREPARE guard, so a re-run
-- meets its own output and does nothing.
-- @rerunnable

-- 1. HrPreJoiner.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrPreJoiner'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrPreJoiner` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `personalEmail` VARCHAR(254) NULL,
    `phone` VARCHAR(40) NULL,
    `plannedJoinDate` DATE NOT NULL,
    `designation` VARCHAR(120) NULL,
    `department` VARCHAR(80) NULL,
    `managerId` VARCHAR(191) NULL,
    `siteId` VARCHAR(191) NULL,
    `employmentType` ENUM(''FULL_TIME'', ''PART_TIME'', ''CONTRACT'', ''INTERN'') NULL,
    `status` ENUM(''OFFERED'', ''ACCEPTED'', ''JOINED'', ''WITHDRAWN'') NOT NULL DEFAULT ''OFFERED'',
    `userId` VARCHAR(191) NULL,
    `acceptedAt` DATETIME(3) NULL,
    `joinedAt` DATETIME(3) NULL,
    `withdrawnAt` DATETIME(3) NULL,
    `withdrawReason` ENUM(''DECLINED_OFFER'', ''OFFER_WITHDRAWN'', ''NO_SHOW'', ''OTHER'') NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `updatedById` VARCHAR(191) NULL,
    `convertedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrPreJoiner_userId_key`(`userId`),
    INDEX `HrPreJoiner_status_plannedJoinDate_idx`(`status`, `plannedJoinDate`),
    INDEX `HrPreJoiner_personalEmail_idx`(`personalEmail`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2a. HrChecklistRun.preJoinerId.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistRun' AND COLUMN_NAME = 'preJoinerId'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrChecklistRun` ADD COLUMN `preJoinerId` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2b. Its index.
SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChecklistRun' AND INDEX_NAME = 'HrChecklistRun_preJoinerId_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrChecklistRun_preJoinerId_idx` ON `HrChecklistRun`(`preJoinerId`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The HrDocument.preJoinerId index (the 3a D12 carry-over).
SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND INDEX_NAME = 'HrDocument_preJoinerId_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrDocument_preJoinerId_idx` ON `HrDocument`(`preJoinerId`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
