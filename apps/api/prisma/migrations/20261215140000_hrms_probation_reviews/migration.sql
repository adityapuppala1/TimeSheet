-- HRMS phase 5: probation reviews (spec 3.7, C5; plan 5 D2-D4, D12).
--
-- What:
--   `HrProbationReview`: the person's manager's written review at one probation checkpoint (30/60/90 days
--   by default, HrmsSettings.probationReviewCheckpoints) or at the end of probation (D2): a rating from 1 to
--   5, strengths, improvements and an advisory recommendation (CONFIRM, EXTEND or TERMINATE; HR decides,
--   D3). One row per (person, checkpoint), enforced by the unique key `(userId, checkpointDays)`: a row is
--   created PENDING when the daily reminder worker claims a due review (D12; a duplicate key means another
--   run claimed it), or SUBMITTED by the review itself; a second submit for the same checkpoint meets the
--   same key (D3). `checkpointDays` is the days from joinDate to `dueOn`; the final review's is
--   days(joinDate, endDate), so an extension moves the final review to a new key and the old final, with
--   its EXTEND, stays as history (D2).
--
-- Why these shapes:
--   - No FK (1b D6): userId and reviewerId are plain ids, so an HR record outlives the accounts.
--   - Nothing schedules reviews in the database: the schedule is a pure function of the join date, the end
--     date in force and the checkpoints (D2); reads merge it with these rows.
--   - The status and recommendation are MySQL ENUM(...) columns, in the Prisma enums' order.
--   - strengths and improvements are HR free text: never logged or audited (D4). They are not "sensitive"
--     in the spec 3.4 sense, so no cipher column (hr:rekey is unchanged); they are omitted by default
--     (TENANT_CLIENT_OMIT) and only the review views name them.
--   - The unique key's leading userId serves every per-person read (the person view, the list extras).
--   - No seed: reviews are written by managers.
--
-- Idempotent: the CREATE TABLE runs only while information_schema.TABLES has no such table (and is IF NOT
-- EXISTS besides), through the house information_schema + PREPARE guard, so a re-run meets its own output
-- and does nothing.
-- @rerunnable

SET @tbl := (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrProbationReview'
);
SET @sql := IF(@tbl = 0,
  'CREATE TABLE IF NOT EXISTS `HrProbationReview` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `checkpointDays` INTEGER NOT NULL,
    `dueOn` DATE NOT NULL,
    `final` BOOLEAN NOT NULL DEFAULT false,
    `status` ENUM(''PENDING'', ''SUBMITTED'') NOT NULL DEFAULT ''PENDING'',
    `reviewerId` VARCHAR(191) NULL,
    `rating` INTEGER NULL,
    `recommendation` ENUM(''CONFIRM'', ''EXTEND'', ''TERMINATE'') NULL,
    `strengths` TEXT NULL,
    `improvements` TEXT NULL,
    `remindedAt` DATETIME(3) NULL,
    `submittedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HrProbationReview_userId_checkpointDays_key`(`userId`, `checkpointDays`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
