-- Deciding from a notification (docs/superpowers/plans/2027-01-02-daily-use.md, section 3; services/push/approve.ts).
--
-- What:
--   1. `PushSettings.decideAllowed`: may people switch it on for themselves? Yes, until a super admin forbids it.
--   2. `PushPersonChoice.decide`: the person's own switch. OFF for everybody.
--   3. `PushApproval`: one row for one push that can approve one request, for one person on one device. It holds the SHA-256 of the secret, never the
--      secret. UNIQUE (deviceId, kind, requestId): a push that is sent again takes the place of the first.
-- No foreign keys, as with `PushDevice`: a row counts only while its device and session do, and is deleted after a day (services/push/clean.ts).
--
-- Additive.
-- @rerunnable: a table and a column are created only when missing

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSettings' AND COLUMN_NAME = 'decideAllowed'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushSettings` ADD COLUMN `decideAllowed` BOOLEAN NOT NULL DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushPersonChoice' AND COLUMN_NAME = 'decide'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PushPersonChoice` ADD COLUMN `decide` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `PushApproval` (
  `id` VARCHAR(191) NOT NULL,
  `secretHash` CHAR(64) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `deviceId` VARCHAR(191) NOT NULL,
  `sessionId` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `requestId` VARCHAR(191) NOT NULL,
  `requestHash` CHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expiresAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `PushApproval_secretHash_key` (`secretHash`),
  UNIQUE INDEX `PushApproval_deviceId_kind_requestId_key` (`deviceId`, `kind`, `requestId`),
  INDEX `PushApproval_userId_idx` (`userId`),
  INDEX `PushApproval_kind_requestId_idx` (`kind`, `requestId`),
  INDEX `PushApproval_expiresAt_idx` (`expiresAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
