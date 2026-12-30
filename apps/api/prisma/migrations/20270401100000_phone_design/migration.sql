-- The phone design (docs/superpowers/plans/2026-12-31-phone-design.md).
--
-- What: `PhoneDesignSettings`, one row: is the new phone design on, which look people start with, and whether that look holds for everybody.
-- OFF for every workspace until a super admin switches it on. A person's own look is a key in `User`.`appearance`.
--
-- Additive.
-- @rerunnable: a table is created only when missing

CREATE TABLE IF NOT EXISTS `PhoneDesignSettings` (
  `id` VARCHAR(191) NOT NULL DEFAULT 'global',
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  `look` VARCHAR(20) NOT NULL DEFAULT 'professional',
  `fixed` BOOLEAN NOT NULL DEFAULT false,
  `updatedById` VARCHAR(191) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
