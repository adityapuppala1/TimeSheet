-- Outside services, what happens after something was sent (review of part F item 7).
--
-- What:
--   1. `HrServiceRequest`.`maybeSent`: a send whose answer got lost, so a later cancel or erasure knows there may be something to take back.
--      `consentWithdrawnOn`: the day the person took back their consent to a check.
--   2. `HrServiceTask`.`externalId`: the service's own id of what is to be taken back, so the item itself keeps none.
--   3. `HrApplication`.`noticeDueAt`, `noticeSentAt`: somebody a job board sent has to get the privacy notice, once.
--      `resumeRefused`: their file came, and could not be accepted.
--
-- Rows that exist get no notice: `noticeDueAt` stays empty for them.
--
-- Additive.
-- @rerunnable: every column is added only when missing.

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrServiceRequest' AND COLUMN_NAME = 'maybeSent'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrServiceRequest` ADD COLUMN `maybeSent` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrServiceRequest' AND COLUMN_NAME = 'consentWithdrawnOn'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrServiceRequest` ADD COLUMN `consentWithdrawnOn` DATE NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrServiceTask' AND COLUMN_NAME = 'externalId'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrServiceTask` ADD COLUMN `externalId` VARCHAR(191) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApplication' AND COLUMN_NAME = 'noticeDueAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrApplication` ADD COLUMN `noticeDueAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApplication' AND COLUMN_NAME = 'noticeSentAt'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrApplication` ADD COLUMN `noticeSentAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrApplication' AND COLUMN_NAME = 'resumeRefused'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrApplication` ADD COLUMN `resumeRefused` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
