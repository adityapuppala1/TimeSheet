-- HRMS known-gap fixes, Lane A (docs/superpowers/plans/2026-12-16-hrms-gap-fixes.md A1, A3, A5): the data access log's
-- device column, its keep period, and the shared HR rate-limit counters.
--
-- What:
--   1. `AuditLog`.`userAgent` VARCHAR(255) NULL (A1): the request's user agent, sanitised (printable ASCII only) and cut to
--      255 characters, written on `hr.*` rows only (services/audit.service.ts). The data access log shows it decoded
--      ("Chrome on Windows 10/11"), never raw. NULL on every existing row and on every non-HR row.
--   2. `HrmsSettings`.`accessLogRetentionYears` INT NOT NULL DEFAULT 7 (A5): how long a data access log row is kept. The
--      nightly worker (workers/hr-access-log-retention.worker.ts) deletes only the access log's own actions past it.
--   3. `HrRateLimitCounter` (A3): one row per HR limiter key (`<bucket>:<orgId>:<userId>`, or a sha256 of a longer key),
--      `hits` in the window that ends at `resetAt`. Every API replica counts through it with one atomic
--      INSERT ... ON DUPLICATE KEY UPDATE, so an HR limit is per workspace and person, not per replica. Expired rows are
--      deleted by the same worker and, lazily, by the limiter itself.
--
-- Why these shapes:
--   - The new AuditLog column is NULLable and added last, so MariaDB 10.3+ and MySQL 8.0.12+ add it instantly (no table
--     copy on the busiest table). No index: the column is only ever read alongside a row already found by
--     `AuditLog_action_createdAt_idx`.
--   - The counter's key is its primary key (VARCHAR(191), the house id width): the upsert needs exactly one unique key.
--     `resetAt` is indexed for the expiry sweep. The table lives in each tenant database (it is a tenant table like any
--     other), and its keys carry the org id besides, so two workspaces never share a counter.
--
-- Idempotent: each ADD COLUMN runs only while information_schema.COLUMNS has no such column, the CREATE TABLE only while
-- information_schema.TABLES has no such table (and is IF NOT EXISTS besides), all through the house information_schema +
-- PREPARE guard, so a re-run meets its own output and does nothing.
-- @rerunnable

-- 1. AuditLog.userAgent.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditLog' AND COLUMN_NAME = 'userAgent'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `AuditLog` ADD COLUMN `userAgent` VARCHAR(255) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrmsSettings.accessLogRetentionYears.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'accessLogRetentionYears'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `accessLogRetentionYears` INTEGER NOT NULL DEFAULT 7',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrRateLimitCounter.
SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRateLimitCounter'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrRateLimitCounter` (
    `key` VARCHAR(191) NOT NULL,
    `hits` INTEGER NOT NULL,
    `resetAt` DATETIME(3) NOT NULL,
    INDEX `HrRateLimitCounter_resetAt_idx`(`resetAt`),
    PRIMARY KEY (`key`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
