-- Benefits (docs/superpowers/plans/2026-12-28-benefits.md).
--
-- What:
--   1. `HrmsSettings.benefitsEnabled`, OFF for every workspace.
--   2. The hr:benefits Permission row, granted to SUPER_ADMIN and HR_ADMIN. The seed never runs on upgrade.
--   3. The tables. No foreign keys, as in the rest of HR. Family members, nominees, life events, member numbers and the lines told to
--      an insurer are sealed (*Enc). UNIQUE HrBenefitEnrolment(openKey): one waiting choice per person and slot. UNIQUE
--      HrBenefitInsurerFile(planId, month): a month is closed once.
--
-- Additive.
-- @rerunnable: a column is added only when missing, a table is created only when missing, inserts look first.

-- 1. HrmsSettings.benefitsEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'benefitsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `HrmsSettings` ADD COLUMN `benefitsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. hr:benefits.
SET @has_role := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Role');
SET @has_perm := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Permission');
SET @has_rp   := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'RolePermission');

SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:benefits'', ''hr:benefits'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:benefits'')',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:benefits'' AND r.name IN (''SUPER_ADMIN'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. The tables.
CREATE TABLE IF NOT EXISTS `HrBenefitPlan` (
  `id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `insurer` VARCHAR(120) NOT NULL DEFAULT '',
  `policyNumber` VARCHAR(80) NOT NULL DEFAULT '',
  `summary` TEXT NOT NULL,
  `claimHelp` TEXT NOT NULL,
  `claimLink` VARCHAR(500) NOT NULL DEFAULT '',
  `claimPhone` VARCHAR(40) NOT NULL DEFAULT '',
  `levels` JSON NOT NULL,
  `relations` JSON NOT NULL,
  `maxCovered` INTEGER NOT NULL DEFAULT 0,
  `needsNominees` BOOLEAN NOT NULL DEFAULT false,
  `rules` JSON NOT NULL,
  `archivedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitCost` (
  `id` VARCHAR(191) NOT NULL,
  `planId` VARCHAR(191) NOT NULL,
  `level` VARCHAR(16) NOT NULL,
  `validFrom` DATE NOT NULL,
  `currency` CHAR(3) NOT NULL,
  `employeeAmount` DECIMAL(16, 3) NOT NULL,
  `employerAmount` DECIMAL(16, 3) NOT NULL,
  `allowanceAmount` DECIMAL(16, 3) NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `HrBenefitCost_planId_level_validFrom_key`(`planId`, `level`, `validFrom`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitWindow` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `opensOn` DATE NOT NULL,
  `closesOn` DATE NOT NULL,
  `coverFrom` DATE NOT NULL,
  `cancelledAt` DATETIME(3) NULL,
  `toldAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrBenefitWindow_closesOn_idx`(`closesOn`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitEvent` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `openKey` VARCHAR(191) NULL,
  `detailsEnc` TEXT NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  UNIQUE INDEX `HrBenefitEvent_openKey_key`(`openKey`),
  INDEX `HrBenefitEvent_userId_idx`(`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitFamilyMember` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `detailsEnc` TEXT NOT NULL,
  `agreedEnc` TEXT NULL,
  `pendingEnc` TEXT NULL,
  `removedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `HrBenefitFamilyMember_userId_idx`(`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitEnrolment` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `slot` VARCHAR(64) NOT NULL,
  `choice` VARCHAR(8) NOT NULL,
  `planId` VARCHAR(191) NULL,
  `level` VARCHAR(16) NULL,
  `costId` VARCHAR(191) NULL,
  `currency` CHAR(3) NULL,
  `employeeAmount` DECIMAL(16, 3) NULL,
  `employerAmount` DECIMAL(16, 3) NULL,
  `allowanceAmount` DECIMAL(16, 3) NULL,
  `occasionKind` VARCHAR(16) NOT NULL,
  `occasionId` VARCHAR(191) NULL,
  `status` VARCHAR(16) NOT NULL,
  `openKey` VARCHAR(191) NULL,
  `startsOn` DATE NOT NULL,
  `endsOn` DATE NULL,
  `endReason` VARCHAR(16) NULL,
  `leftOn` DATE NULL,
  `leftFinal` BOOLEAN NOT NULL DEFAULT false,
  `deskToldAt` DATETIME(3) NULL,
  `decidedById` VARCHAR(191) NULL,
  `decidedAt` DATETIME(3) NULL,
  `rejectReason` VARCHAR(24) NULL,
  `memberNumberEnc` TEXT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  UNIQUE INDEX `HrBenefitEnrolment_openKey_key`(`openKey`),
  INDEX `HrBenefitEnrolment_userId_status_idx`(`userId`, `status`),
  INDEX `HrBenefitEnrolment_planId_status_idx`(`planId`, `status`),
  INDEX `HrBenefitEnrolment_status_createdAt_idx`(`status`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitCovered` (
  `enrolmentId` VARCHAR(191) NOT NULL,
  `memberId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,

  INDEX `HrBenefitCovered_memberId_idx`(`memberId`),
  INDEX `HrBenefitCovered_userId_idx`(`userId`),
  PRIMARY KEY (`enrolmentId`, `memberId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitNominee` (
  `id` VARCHAR(191) NOT NULL,
  `enrolmentId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `detailsEnc` TEXT NOT NULL,

  INDEX `HrBenefitNominee_enrolmentId_idx`(`enrolmentId`),
  INDEX `HrBenefitNominee_userId_idx`(`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitFile` (
  `id` VARCHAR(191) NOT NULL,
  `planId` VARCHAR(191) NULL,
  `enrolmentId` VARCHAR(191) NULL,
  `userId` VARCHAR(191) NULL,
  `nameEnc` TEXT NULL,
  `mime` VARCHAR(100) NOT NULL,
  `sizeBytes` INTEGER NOT NULL,
  `sha256` VARCHAR(64) NULL,
  `storageKey` VARCHAR(191) NULL,
  `dataKeyEnc` TEXT NULL,
  `shreddedAt` DATETIME(3) NULL,
  `uploadedById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `HrBenefitFile_planId_idx`(`planId`),
  INDEX `HrBenefitFile_enrolmentId_idx`(`enrolmentId`),
  INDEX `HrBenefitFile_userId_idx`(`userId`),
  INDEX `HrBenefitFile_shreddedAt_idx`(`shreddedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitInsurerFile` (
  `id` VARCHAR(191) NOT NULL,
  `planId` VARCHAR(191) NOT NULL,
  `month` CHAR(7) NOT NULL,
  `sha256` VARCHAR(64) NOT NULL,
  `closedById` VARCHAR(191) NOT NULL,
  `closedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `HrBenefitInsurerFile_planId_month_key`(`planId`, `month`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `HrBenefitInsurerLine` (
  `id` VARCHAR(191) NOT NULL,
  `fileId` VARCHAR(191) NOT NULL,
  `planId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `enrolmentId` VARCHAR(191) NOT NULL,
  `memberKey` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL,
  `change` VARCHAR(8) NOT NULL,
  `detailsEnc` TEXT NULL,

  UNIQUE INDEX `HrBenefitInsurerLine_fileId_position_key`(`fileId`, `position`),
  INDEX `HrBenefitInsurerLine_planId_idx`(`planId`),
  INDEX `HrBenefitInsurerLine_userId_idx`(`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
