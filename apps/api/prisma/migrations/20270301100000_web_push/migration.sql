-- Push notifications on a device (docs/superpowers/plans/2026-12-28-installable-app.md).
--
-- What:
--   1. `PushSettings`: one row, `enabled`. OFF for every workspace until a super admin switches it on.
--   2. `PushPersonChoice`: what a person wants to be told, and when.
--   3. `PushDevice`: a browser that gets pushes, for one person and one session. Its address and keys are sealed (*Enc). UNIQUE endpointHash:
--      a browser belongs to one person at a time. `browserId` is Session.deviceId, with an index: every sign-in asks by it.
-- No foreign keys: a device whose session or person is gone gets nothing, and is deleted at night (services/push/clean.ts).
--
-- Additive.
-- @rerunnable: a table is created only when missing

CREATE TABLE IF NOT EXISTS `PushSettings` (
  `id` VARCHAR(191) NOT NULL DEFAULT 'global',
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  `updatedById` VARCHAR(191) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `PushPersonChoice` (
  `userId` VARCHAR(191) NOT NULL,
  `chat` BOOLEAN NOT NULL DEFAULT true,
  `tickets` BOOLEAN NOT NULL DEFAULT true,
  `time` BOOLEAN NOT NULL DEFAULT true,
  `other` BOOLEAN NOT NULL DEFAULT true,
  `showNames` BOOLEAN NOT NULL DEFAULT false,
  `outsideHours` VARCHAR(8) NOT NULL DEFAULT 'HOLD',
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `PushDevice` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `sessionId` VARCHAR(191) NOT NULL,
  `channel` VARCHAR(16) NOT NULL DEFAULT 'WEB',
  `endpointHash` CHAR(64) NOT NULL,
  `addressEnc` TEXT NOT NULL,
  `keyId` VARCHAR(16) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `browserId` VARCHAR(64) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lastSentAt` DATETIME(3) NULL,
  `failingSince` DATETIME(3) NULL,
  `lastFailedAt` DATETIME(3) NULL,
  UNIQUE INDEX `PushDevice_endpointHash_key`(`endpointHash`),
  INDEX `PushDevice_userId_idx`(`userId`),
  INDEX `PushDevice_sessionId_idx`(`sessionId`),
  INDEX `PushDevice_browserId_idx`(`browserId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
