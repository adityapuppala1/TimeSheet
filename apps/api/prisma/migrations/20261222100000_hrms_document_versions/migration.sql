-- HRMS round 3, phase 2: HR document versions and the compression record.
--
-- What:
--   1. `HrDocument`.`versionGroupId` (VARCHAR(191) NULL): the rows of one document share it (the first version's id).
--   2. `HrDocument`.`version` (INT NOT NULL DEFAULT 1): 1, 2, 3 ... within a group.
--   3. `HrDocument`.`isCurrent` (BOOLEAN NOT NULL DEFAULT TRUE): the one version lists, the queue and expiry read.
--   4. `HrDocument`.`uploadedSizeBytes` (INT NULL): the uploaded size before compression; null on older rows.
--   5. Index (versionGroupId, version).
--   6. Back-fill: every existing person or pre-joiner document becomes version 1 of its own group (versionGroupId = id).
--      Policy files (no owner) keep a null group: they never have versions.
--
-- Why one row per version: each version keeps its own encrypted file, data key, status and decision, so verify/reject,
-- quota, purge, conversion (moves every row of the pre-joiner) and the storage migration command work unchanged.
--
-- Safe on existing data: the defaults make every existing row a current version 1; the back-fill only fills a NULL group.
-- Idempotent: each ADD COLUMN / ADD INDEX runs only while information_schema has no such column or index (the house
-- information_schema + PREPARE guard); the back-fill only touches rows whose group is still NULL.
-- @rerunnable

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'versionGroupId');
SET @sql := IF(@col = 0, 'ALTER TABLE `HrDocument` ADD COLUMN `versionGroupId` VARCHAR(191) NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'version');
SET @sql := IF(@col = 0, 'ALTER TABLE `HrDocument` ADD COLUMN `version` INTEGER NOT NULL DEFAULT 1', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'isCurrent');
SET @sql := IF(@col = 0, 'ALTER TABLE `HrDocument` ADD COLUMN `isCurrent` BOOLEAN NOT NULL DEFAULT TRUE', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'uploadedSizeBytes');
SET @sql := IF(@col = 0, 'ALTER TABLE `HrDocument` ADD COLUMN `uploadedSizeBytes` INTEGER NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND INDEX_NAME = 'HrDocument_versionGroupId_version_idx');
SET @sql := IF(@idx = 0, 'CREATE INDEX `HrDocument_versionGroupId_version_idx` ON `HrDocument`(`versionGroupId`, `version`)', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Existing person and pre-joiner documents: version 1 of their own group.
UPDATE `HrDocument` SET `versionGroupId` = `id` WHERE `versionGroupId` IS NULL AND (`userId` IS NOT NULL OR `preJoinerId` IS NOT NULL);

-- 6. At most one current row per group, enforced by the database: a STORED generated column that holds the group while the
--    row is current and NULL otherwise, plus a UNIQUE index on it (NULLs never collide, so old versions and policy files are
--    free). The service flips the old current row to isCurrent = false BEFORE it sets the new one (supersede and restore), so
--    the index never trips on a legitimate change; a racing second "current" fails instead of silently forking the group.
--    Not in schema.prisma: Prisma cannot model a generated column (it would try to write it), so it lives here only.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'currentGroupKey');
SET @sql := IF(@col = 0, 'ALTER TABLE `HrDocument` ADD COLUMN `currentGroupKey` VARCHAR(191) AS (IF(`isCurrent`, `versionGroupId`, NULL)) STORED', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND INDEX_NAME = 'HrDocument_currentGroupKey_key');
SET @sql := IF(@idx = 0, 'CREATE UNIQUE INDEX `HrDocument_currentGroupKey_key` ON `HrDocument`(`currentGroupKey`)', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
