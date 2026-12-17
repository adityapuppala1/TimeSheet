-- Storage phase B: a per-workspace storage limit over all uploads
-- (docs/superpowers/specs/2026-12-17-storage-phase-b-design.md).
--
-- Additive only: one column on the plan-tier matrix and one new table. Nothing existing is rewritten.
-- Written in canonical casing by hand (the 2.4.0 lesson, docs/DATABASE.md).

-- AlterTable
ALTER TABLE `PlanTierLimit` ADD COLUMN `storageLimitMb` INTEGER NOT NULL DEFAULT 0;

-- ===================================================================================
-- Set the per-tier limits ONCE, the same pattern as 20261214100000_hrms_entitlements:
--
-- * UPGRADES: the control seed is not re-run by update.sh, so these UPDATEs are what give each tier
--   its storage. Unlike the HRMS migration, STARTER is set too: its limit is 1 GB, not 0, and a 0
--   would refuse every new upload on Starter.
-- * FRESH INSTALLS: these match zero rows (migrations run before the seed); the seed's
--   `{ tier, ...limits }` spread writes the same values from PLAN_TIER_LIMITS.
-- * Each UPDATE is guarded on the column still being 0, so re-running an interrupted deploy cannot
--   stomp a tier a platform admin has since tuned.
-- * Values mirror PLAN_TIER_LIMITS in packages/shared/src/index.ts
--   (apps/api/tests/unit/storage-limit-migration.test.ts pins that they agree).
-- ===================================================================================

UPDATE `PlanTierLimit` SET `storageLimitMb` = 1024 WHERE `tier` = 'STARTER' AND `storageLimitMb` = 0;

UPDATE `PlanTierLimit` SET `storageLimitMb` = 25600 WHERE `tier` = 'TEAM' AND `storageLimitMb` = 0;

UPDATE `PlanTierLimit` SET `storageLimitMb` = 256000 WHERE `tier` = 'ENTERPRISE' AND `storageLimitMb` = 0;

-- The meter, one row per workspace. Created lazily by the API on a workspace's first upload or count,
-- so existing tenants need no backfill: the first hold on a never-measured workspace walks its files
-- once, and the storage worker counts every active workspace within six hours of the deploy.
-- Sizes are DOUBLE, not BIGINT, for the reason 20260829130000_tenant_db_samples gives.

-- CreateTable
CREATE TABLE `OrgStorageUsage` (
    `organizationId` VARCHAR(191) NOT NULL,
    `usedBytes` DOUBLE NOT NULL DEFAULT 0,
    `scannedBytes` DOUBLE NOT NULL DEFAULT 0,
    `breakdown` JSON NULL,
    `scannedAt` DATETIME(3) NULL,
    `warnedLevel` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`organizationId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `OrgStorageUsage` ADD CONSTRAINT `OrgStorageUsage_organizationId_fkey`
    FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
