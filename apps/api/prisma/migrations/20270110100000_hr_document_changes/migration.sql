-- HR document changes (docs/superpowers/plans/2026-12-26-hr-document-changes.md R1 to R6).
--
-- What:
--   1. `HrDocumentType`.`allowSeveral`: a person may hold several documents of the type, each with a label. Off, except for the seeded
--      codes of step 4.
--   2. `HrDocument`.`label`: the label of one of several documents. Null on every row from before.
--   3. `HrDocument`.`proposedFor`, with an index: the id of the document this row would replace, while its owner waits for a decision.
--   4. allowSeveral is switched on for the seeded types a person has several of. The rest stay off.
--   5. DOCUMENT_CHANGE is appended to `HrChangeRequest`.`kind`, last, so no stored index moves.
--
-- No document changes and none is deleted: a person who already has two of a type that now allows one keeps both.
--
-- Idempotent: each column, the index and the MODIFY run only while information_schema lacks them, through PREPARE. Step 4 runs only
-- while step 5 has not, so a run that stopped half way is finished by the next one, and a later run never undoes what HR chose.
--
-- @rerunnable: each column, index and enum value is added only when information_schema lacks it; the update runs only before the last step

-- 1. HrDocumentType.allowSeveral.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocumentType' AND COLUMN_NAME = 'allowSeveral'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrDocumentType` ADD COLUMN `allowSeveral` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. HrDocument.label.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'label'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrDocument` ADD COLUMN `label` VARCHAR(60) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. HrDocument.proposedFor and its index.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND COLUMN_NAME = 'proposedFor'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrDocument` ADD COLUMN `proposedFor` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrDocument' AND INDEX_NAME = 'HrDocument_proposedFor_idx'
);
SET @sql := IF(@idx = 0,
  'CREATE INDEX `HrDocument_proposedFor_idx` ON `HrDocument`(`proposedFor`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. The seeded types a person has several of. LEFT, not LIKE: `_` is a wildcard there.
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'kind'
    AND COLUMN_TYPE LIKE '%''DOCUMENT_CHANGE''%'
);
UPDATE `HrDocumentType` SET `allowSeveral` = true
WHERE @done = 0
  AND (`code` IN ('DEGREE_CERTIFICATE', 'RELIEVING_LETTER', 'EXPERIENCE_LETTER', 'ACCEPTED_OFFER', 'BACKGROUND_REPORT') OR LEFT(`code`, 7) = 'ISSUED_');

-- 5. The change kind, last.
SET @sql := IF(@done = 0,
  'ALTER TABLE `HrChangeRequest` MODIFY `kind` ENUM(''PROFILE_SENSITIVE'', ''PROBATION_EXTEND'', ''PROBATION_TERMINATE'', ''NOTICE_WAIVE'', ''LWD_CHANGE'', ''PAYROLL_REOPEN'', ''DOCUMENT_PURGE'', ''FNF_SIGNOFF'', ''EXIT_INITIATE'', ''RETENTION_ERASE'', ''JOINING_DETAILS'', ''PAY_RECORD'', ''PAY_ROUND'', ''DOCUMENT_CHANGE'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
