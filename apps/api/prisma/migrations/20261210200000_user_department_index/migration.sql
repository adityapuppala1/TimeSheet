-- Attendance → Team filters: an index on User.department, so "Engineering OR Sales" and the filter
-- bar's grouped department counts read an index instead of scanning User. managerId and siteId are
-- already indexed (User_managerId_idx, User_siteId_idx).
--
-- Idempotent through the house information_schema + PREPARE guard (MySQL 8 has no CREATE INDEX IF
-- NOT EXISTS): a re-run, or a tenant that already has it, is a no-op.
-- @rerunnable

SET @stmt := (
  SELECT IF(
    COUNT(*) = 0,
    'CREATE INDEX `User_department_idx` ON `User`(`department`)',
    'DO 0'
  )
  FROM `information_schema`.`STATISTICS`
  WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'User' AND `INDEX_NAME` = 'User_department_idx'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
