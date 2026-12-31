-- The weather on the phone Home (docs/superpowers/plans/2026-12-31-phone-polish.md, part D).
--
-- What: `WeatherSettings`, one row: is the weather on, and where the office is, rounded to about a kilometre, for people without a work
-- site of their own. OFF for every workspace until a super admin switches it on. No position of a person or a phone is stored anywhere.
--
-- Additive.
-- @rerunnable: a table is created only when missing

CREATE TABLE IF NOT EXISTS `WeatherSettings` (
  `id` VARCHAR(191) NOT NULL DEFAULT 'global',
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  `latitude` DECIMAL(4, 2) NULL,
  `longitude` DECIMAL(5, 2) NULL,
  `updatedById` VARCHAR(191) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
