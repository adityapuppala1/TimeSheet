-- Private chat of Buddy Chat on the plan-tier matrix: Team and Enterprise.
--
-- Same pattern and reasons as 20270111100000_buddy_chat_entitlements: the seed never re-runs on an existing install, so these UPDATEs set the
-- values there ONCE; a fresh install gets them from PLAN_TIER_LIMITS. A tier whose Buddy Chat a platform admin took away gets none.
--
-- It opens nothing by itself: until the outside review, Private chat runs only as a trial (apps/api/src/services/buddy/private/mode.ts).
--
-- @rerunnable: a column is added only when missing, an UPDATE touches only a column at its default

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = 'buddyPrivateEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `PlanTierLimit` ADD COLUMN `buddyPrivateEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `PlanTierLimit`
SET `buddyPrivateEnabled` = TRUE
WHERE `tier` = 'TEAM'
  AND `buddyChatEnabled` = TRUE
  AND `buddyPrivateEnabled` = FALSE;

UPDATE `PlanTierLimit`
SET `buddyPrivateEnabled` = TRUE
WHERE `tier` = 'ENTERPRISE'
  AND `buddyChatEnabled` = TRUE
  AND `buddyPrivateEnabled` = FALSE;
