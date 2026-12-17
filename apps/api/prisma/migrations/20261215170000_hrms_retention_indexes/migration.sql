-- HRMS phase 6 (Task 6, from the Task 1 review): the two lookups by subject on `HrRetentionCase`.
--
-- What: an index on `subjectUserId` and one on `preJoinerId`. Every path that finds a person's case reads by one of them:
-- the Audit log page's own-row rule and Download my data (the caller's case ids), the erase handler, the anonymiser's
-- re-check, and a pre-joiner erase. Without them each is a full scan of the table on every audit page load.
--
-- Why a follow-up and not an edit of 20261215160000_hrms_offboarding: that migration has already run on tenant databases;
-- a migration that has run is never changed.
--
-- Idempotent: each CREATE INDEX runs only while information_schema.STATISTICS has no index of that name (the house
-- information_schema + PREPARE guard, as in 20261215120000_hrms_pre_joiners), so a re-run meets its own output and does nothing.
-- @rerunnable

-- 1. HrRetentionCase.subjectUserId.
SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRetentionCase' AND INDEX_NAME = 'HrRetentionCase_subjectUserId_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrRetentionCase_subjectUserId_idx` ON `HrRetentionCase`(`subjectUserId`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrRetentionCase.preJoinerId.
SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRetentionCase' AND INDEX_NAME = 'HrRetentionCase_preJoinerId_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrRetentionCase_preJoinerId_idx` ON `HrRetentionCase`(`preJoinerId`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
