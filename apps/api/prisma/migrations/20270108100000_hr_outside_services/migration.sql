-- Part F item 7 of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md: job boards, background checks and e-signature.
--
-- What:
--   1. `HrmsSettings.connectorsEnabled`: the module switch, OFF for every workspace.
--   2. The connections, what was asked of a service (by hand or through a connection), the work still to send, its history and its files.
--      No foreign keys, as in the rest of HR.
--
-- `HrServiceTask` holds no personal data: what is sent is read when it is sent.
--
-- Additive.
-- @rerunnable: a column is added only when missing, a table is created only when missing.

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'connectorsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `connectorsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `HrServiceConnection` (
  `id` VARCHAR(24) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `secretsEnc` TEXT NULL,
  `webhookSecretEnc` TEXT NULL,
  `config` JSON NOT NULL,
  `connectedAt` DATETIME(3) NOT NULL,
  `connectedById` VARCHAR(191) NOT NULL,
  `testedAt` DATETIME(3) NULL,
  `testCode` VARCHAR(40) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrServiceRequest` (
  `id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(24) NOT NULL,
  `jobId` VARCHAR(191) NOT NULL,
  `applicationId` VARCHAR(191) NULL,
  `offerId` VARCHAR(191) NULL,
  `offerVersion` INTEGER NULL,
  `provider` VARCHAR(40) NOT NULL,
  `status` VARCHAR(16) NOT NULL,
  `title` VARCHAR(120) NOT NULL,
  `url` VARCHAR(1000) NULL,
  `externalId` VARCHAR(191) NULL,
  `sentHash` VARCHAR(64) NULL,
  `checks` JSON NULL,
  `consentOn` DATE NULL,
  `consentHow` VARCHAR(16) NULL,
  `consentById` VARCHAR(191) NULL,
  `result` VARCHAR(16) NULL,
  `noteEnc` TEXT NULL,
  `errorCode` VARCHAR(40) NULL,
  `openKey` VARCHAR(191) NULL,
  `openedOn` DATE NULL,
  `doneAt` DATETIME(3) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  UNIQUE INDEX `HrServiceRequest_openKey_key`(`openKey`),
  INDEX `HrServiceRequest_jobId_kind_idx`(`jobId`, `kind`),
  INDEX `HrServiceRequest_applicationId_idx`(`applicationId`),
  INDEX `HrServiceRequest_offerId_idx`(`offerId`),
  INDEX `HrServiceRequest_kind_status_idx`(`kind`, `status`),
  INDEX `HrServiceRequest_externalId_idx`(`externalId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrServiceTask` (
  `id` VARCHAR(191) NOT NULL,
  `requestId` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(24) NOT NULL,
  `action` VARCHAR(16) NOT NULL,
  `onceKey` VARCHAR(191) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'WAITING',
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `runAfter` DATETIME(3) NOT NULL,
  `lockedUntil` DATETIME(3) NULL,
  `errorCode` VARCHAR(40) NULL,
  `doneAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `HrServiceTask_onceKey_key`(`onceKey`),
  INDEX `HrServiceTask_status_runAfter_idx`(`status`, `runAfter`),
  INDEX `HrServiceTask_requestId_idx`(`requestId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrServiceEvent` (
  `id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(24) NOT NULL,
  `requestId` VARCHAR(191) NULL,
  `direction` VARCHAR(8) NOT NULL,
  `action` VARCHAR(24) NOT NULL,
  `outcome` VARCHAR(16) NOT NULL,
  `code` VARCHAR(40) NULL,
  `byId` VARCHAR(191) NULL,
  `deliveryKey` VARCHAR(191) NULL,
  `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `HrServiceEvent_deliveryKey_key`(`deliveryKey`),
  INDEX `HrServiceEvent_kind_at_idx`(`kind`, `at`),
  INDEX `HrServiceEvent_requestId_at_idx`(`requestId`, `at`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrServiceFile` (
  `id` VARCHAR(191) NOT NULL,
  `requestId` VARCHAR(191) NOT NULL,
  `nameEnc` TEXT NULL,
  `mime` VARCHAR(100) NOT NULL,
  `sizeBytes` INTEGER NOT NULL,
  `sha256` VARCHAR(64) NULL,
  `storageKey` VARCHAR(191) NULL,
  `dataKeyEnc` TEXT NULL,
  `shreddedAt` DATETIME(3) NULL,
  `filedDocumentId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `HrServiceFile_requestId_idx`(`requestId`),
  INDEX `HrServiceFile_shreddedAt_idx`(`shreddedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
