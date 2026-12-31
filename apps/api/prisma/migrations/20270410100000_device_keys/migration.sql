-- Sign in with fingerprint or face (docs/superpowers/plans/2026-12-31-platform-console-app.md, step 0b).
--
-- What:
--   1. `DeviceKeySettings`: one row, `enabled`. No row means ON: nobody has a key until they add one themselves, with their password.
--   2. `DeviceKey`: the public half of a key that a phone keeps. `stamp` is a keyed code of the password and the second step it was added with: when either
--      changes, the key opens nothing. UNIQUE publicKeyHash: one key is one row, also after it was removed.
--   3. `DeviceKeyChallenge`: a question that waits for its answer, by its SHA-256. A row is deleted by the answer, so it counts once.
-- No foreign keys, as with PushDevice: a key whose person is gone opens nothing.
--
-- Additive.
-- @rerunnable: a table is created only when missing

CREATE TABLE IF NOT EXISTS `DeviceKeySettings` (
  `id` VARCHAR(191) NOT NULL DEFAULT 'global',
  `enabled` BOOLEAN NOT NULL DEFAULT true,
  `updatedById` VARCHAR(191) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `DeviceKey` (
  `id` VARCHAR(36) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `name` VARCHAR(60) NOT NULL,
  `publicKey` TEXT NOT NULL,
  `publicKeyHash` CHAR(64) NOT NULL,
  `origin` VARCHAR(255) NOT NULL,
  `withCode` BOOLEAN NOT NULL,
  `stamp` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lastUsedAt` DATETIME(3) NULL,
  `removedAt` DATETIME(3) NULL,
  `removedWhy` VARCHAR(16) NULL,
  UNIQUE INDEX `DeviceKey_publicKeyHash_key`(`publicKeyHash`),
  INDEX `DeviceKey_userId_removedAt_idx`(`userId`, `removedAt`),
  INDEX `DeviceKey_removedAt_idx`(`removedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `DeviceKeyChallenge` (
  `id` CHAR(64) NOT NULL,
  `purpose` VARCHAR(16) NOT NULL,
  `keyId` VARCHAR(36) NOT NULL,
  `userId` VARCHAR(191) NULL,
  `sessionId` VARCHAR(191) NULL,
  `withCode` BOOLEAN NOT NULL DEFAULT false,
  `stamp` VARCHAR(64) NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  INDEX `DeviceKeyChallenge_expiresAt_idx`(`expiresAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
