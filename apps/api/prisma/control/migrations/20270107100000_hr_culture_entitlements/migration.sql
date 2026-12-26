-- HR announcements, short surveys and the training register on the plan-tier matrix.
--
-- Same pattern and reasons as 20270101100000_hrms_pay_entitlements: the seed never re-runs on an existing install, so these UPDATEs set
-- the value there ONCE; a fresh install gets it from PLAN_TIER_LIMITS. A tier whose core a platform admin took away gets none.
--
-- @rerunnable: a column is added only when missing, an UPDATE touches only a column at its default

-- 1. PlanTierLimit.hrmsAnnouncementsEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsAnnouncementsEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsAnnouncementsEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsAnnouncementsEnabled` = TRUE
WHERE `tier` IN ('TEAM', 'ENTERPRISE')
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsAnnouncementsEnabled` = FALSE;

-- 2. PlanTierLimit.hrmsSurveysEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsSurveysEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsSurveysEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsSurveysEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsSurveysEnabled` = FALSE;

-- 3. PlanTierLimit.hrmsTrainingEnabled.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'hrmsTrainingEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `hrmsTrainingEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `hrmsTrainingEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `hrmsCoreEnabled` = TRUE
  AND `hrmsTrainingEnabled` = FALSE;

