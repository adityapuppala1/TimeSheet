-- HRMS phase 8 (plan 8 D9): the index the data access log reads through.
--
-- What: a secondary index `AuditLog_action_createdAt_idx` on `AuditLog`(`action`, `createdAt`). No new table and no new
-- column: the data access log (services/hr-access-report/) is a read over AuditLog restricted to a fixed list of personal-data
-- access actions (HR_ACCESS_LOG_ACTIONS) inside a date range, newest first.
--
-- Why: without it every page of the log scans the whole audit table, the busiest table in a tenant database. With it the
-- query is a range read per listed action over the chosen dates.
--
-- How: ALGORITHM=INPLACE, LOCK=NONE. Adding a secondary index to an InnoDB table is an online, in-place operation on
-- MariaDB 10.4 and on MySQL 8, so writes to AuditLog carry on while it builds; the clauses make the server refuse rather
-- than silently fall back to a copying, locking rebuild.
--
-- Idempotent: the ALTER runs only while information_schema.STATISTICS has no index of that name (the house
-- information_schema + PREPARE guard, as in 20261215170000_hrms_retention_indexes), so a re-run meets its own output and
-- does nothing.
-- @rerunnable

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditLog' AND INDEX_NAME = 'AuditLog_action_createdAt_idx'
);
SET @sql := IF(@idx = 0,
  'ALTER TABLE `AuditLog` ADD INDEX `AuditLog_action_createdAt_idx`(`action`, `createdAt`), ALGORITHM=INPLACE, LOCK=NONE',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
