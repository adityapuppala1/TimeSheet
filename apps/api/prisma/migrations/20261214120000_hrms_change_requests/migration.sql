-- HRMS phase 1b: the maker-checker request table (spec 3.2, S2, S3, S7).
--
-- What: one table, `HrChangeRequest`. A sensitive HR change (a bank number, a probation extension, a
-- payroll month re-open, ...) is stored here as a request by one person (the maker) and applied only
-- when a second person (the checker) approves it. The change itself is in `payloadEnc` and the value
-- it replaces in `beforeEnc`, both encrypted with the HR_DATA_KEYS field cipher (AAD binds org, table,
-- row id and column), so the plain values never sit in this table. `beforeMasked`/`afterMasked` are
-- the "XXXX1234" copies the inbox lists, so a list never decrypts.
--
-- Why these shapes:
--   - `kind` is the full list of kinds every later phase needs (profile 2, documents 3, probation 5,
--     exits 6, payroll 7). Each phase only registers a handler for its kinds in code, so the first
--     phase-2+ handler needs no DDL.
--   - `pendingKey` (S7) is "<kind>:<subjectUserId>:<field>" while the request is PENDING and NULL
--     after any decision. Its UNIQUE key is what makes "at most one pending request per field" hold
--     under two concurrent creates; NULLs never collide, so decided rows don't block a new request.
--   - No foreign keys (D6): subject, maker and checker are plain ids, like HrmsSettings.updatedById.
--     The request is an audit-grade record and must outlive the accounts it names.
--   - Indexes, for the queries the engine runs: (status, expiresAt) for the daily expiry sweep and the
--     pending counts; (status, createdAt) for the inbox in creation order; (subjectUserId, status) for
--     "is anything pending about this person" (the S1 work-email guard); (makerId, status) for "my
--     requests".
--
-- Idempotent: the CREATE runs only while information_schema has no such table (and is IF NOT EXISTS
-- besides), through the house information_schema + PREPARE guard, so a re-run meets its own output
-- and does nothing.
-- @rerunnable

SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrChangeRequest` (
    `id` VARCHAR(191) NOT NULL,
    `kind` ENUM(''PROFILE_SENSITIVE'', ''PROBATION_EXTEND'', ''PROBATION_TERMINATE'', ''NOTICE_WAIVE'', ''LWD_CHANGE'', ''PAYROLL_REOPEN'', ''DOCUMENT_PURGE'', ''FNF_SIGNOFF'') NOT NULL,
    `subjectUserId` VARCHAR(191) NOT NULL,
    `field` VARCHAR(64) NOT NULL,
    `fieldLabel` VARCHAR(80) NOT NULL,
    `payloadEnc` TEXT NOT NULL,
    `beforeEnc` TEXT NULL,
    `payloadHash` CHAR(64) NOT NULL,
    `beforeMasked` VARCHAR(120) NULL,
    `afterMasked` VARCHAR(120) NULL,
    `reason` VARCHAR(500) NOT NULL,
    `makerId` VARCHAR(191) NOT NULL,
    `checkerId` VARCHAR(191) NULL,
    `status` ENUM(''PENDING'', ''APPROVED'', ''REJECTED'', ''CANCELLED'', ''EXPIRED'') NOT NULL DEFAULT ''PENDING'',
    `decisionNote` VARCHAR(500) NULL,
    `viaFallback` BOOLEAN NOT NULL DEFAULT false,
    `pendingKey` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `decidedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrChangeRequest_pendingKey_key`(`pendingKey`),
    INDEX `HrChangeRequest_status_expiresAt_idx`(`status`, `expiresAt`),
    INDEX `HrChangeRequest_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `HrChangeRequest_subjectUserId_status_idx`(`subjectUserId`, `status`),
    INDEX `HrChangeRequest_makerId_status_idx`(`makerId`, `status`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
