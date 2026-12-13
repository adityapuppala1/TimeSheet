-- HRMS phase 1a: the HR and HR_ADMIN roles and the seven hr:* permission keys.
--
-- What this does, in order:
--   1. Widens the RoleName enum on BOTH columns that store it (spec C4): `Role`.`name` and
--      `JoinRequest`.`roleGranted`. HR and HR_ADMIN are APPENDED after the five existing values, so
--      MySQL keeps the stored index of every existing value and no row is rewritten.
--   2. Inserts the two Role rows and the seven Permission rows.
--   3. Grants them (spec C3, S5, S8):
--        hr:view, hr:manage, hr:payroll, hr:documents:sensitive -> SUPER_ADMIN, HR, HR_ADMIN
--        hr:approve, hr:sensitive:view, hr:config               -> SUPER_ADMIN, HR_ADMIN
--        the EMPLOYEE baseline (timesheets:write, tickets:view, tickets:write, changes:write)
--                                                               -> HR, HR_ADMIN (and SUPER_ADMIN,
--                                                                  a no-op: it already has them)
--      ADMIN, MANAGER, TEAM_LEAD and EMPLOYEE get NO hr:* key: running the workspace and reading
--      people's HR records are separate duties. No revoke is needed: every hr:* key is new here.
--
-- WHY IN SQL: prisma/seed.ts is a ONE-TIME bootstrap that never runs on upgrade, so a role or grant
-- added there alone reaches fresh installs and no others. `tenantRoleGrants()` in the seed is the
-- fresh-install side of the same map; tests/unit/hrms-roles.test.ts parses this file and fails if
-- the two disagree.
--
-- Idempotent: each MODIFY runs only while the column type does not yet carry 'HR_ADMIN'; every
-- insert is INSERT ... SELECT ... WHERE NOT EXISTS on its unique key (Role.name, Permission.key,
-- RolePermission's composite primary key), the form 20260817150000_v8_phase1_goals uses. Never
-- INSERT IGNORE: it would turn an enum value the column does not carry (a MODIFY that did not land)
-- into a warning and a stored '' Role row; this way that fails the migration loudly. Guarded with
-- the house information_schema + PREPARE pattern.
-- @rerunnable

-- 1. Widen the enum on Role.name (NOT NULL, as created in 20260518084954_init).
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Role' AND COLUMN_NAME = 'name'
    AND COLUMN_TYPE LIKE '%''HR_ADMIN''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `Role` MODIFY `name` ENUM(''SUPER_ADMIN'', ''ADMIN'', ''MANAGER'', ''TEAM_LEAD'', ''EMPLOYEE'', ''HR'', ''HR_ADMIN'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- ... and on JoinRequest.roleGranted (NULL, as created in 20261002100000_join_requests).
SET @done := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'JoinRequest' AND COLUMN_NAME = 'roleGranted'
    AND COLUMN_TYPE LIKE '%''HR_ADMIN''%'
);
SET @sql := IF(@done = 0,
  'ALTER TABLE `JoinRequest` MODIFY `roleGranted` ENUM(''SUPER_ADMIN'', ''ADMIN'', ''MANAGER'', ''TEAM_LEAD'', ''EMPLOYEE'', ''HR'', ''HR_ADMIN'') NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2-3. Rows and grants. A tenant database that predates any of these tables skips the step rather
-- than failing the whole migration.
SET @has_role := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Role');
SET @has_perm := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Permission');
SET @has_rp   := (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'RolePermission');

-- The two Role rows, one statement each (literals only: comparing the column with a derived table's
-- column could raise an illegal mix of collations). The description matches the seed's `name.replace("_", " ")`.
SET @sql := IF(@has_role > 0,
  'INSERT INTO `Role` (`id`, `name`, `description`) SELECT UUID(), ''HR'', ''HR'' WHERE NOT EXISTS (SELECT 1 FROM `Role` WHERE `name` = ''HR'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_role > 0,
  'INSERT INTO `Role` (`id`, `name`, `description`) SELECT UUID(), ''HR_ADMIN'', ''HR ADMIN'' WHERE NOT EXISTS (SELECT 1 FROM `Role` WHERE `name` = ''HR_ADMIN'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The seven Permission rows. The description is the key, like the seed.
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:view'', ''hr:view'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:view'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:manage'', ''hr:manage'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:manage'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:approve'', ''hr:approve'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:approve'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:sensitive:view'', ''hr:sensitive:view'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:sensitive:view'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:documents:sensitive'', ''hr:documents:sensitive'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:documents:sensitive'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:config'', ''hr:config'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:config'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@has_perm > 0,
  'INSERT INTO `Permission` (`id`, `key`, `description`) SELECT UUID(), ''hr:payroll'', ''hr:payroll'' WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `key` = ''hr:payroll'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:view: the people directory and HR profiles (sensitive fields masked).
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:view'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:manage: act as maker, run checklists, edit non-sensitive fields, upload documents.
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:manage'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:payroll: payroll periods and exports.
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:payroll'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:documents:sensitive: open documents of a sensitive type (spec S5: HR gets this one).
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:documents:sensitive'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:approve: act as checker. HR_ADMIN only (plus SUPER_ADMIN).
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:approve'' AND r.name IN (''SUPER_ADMIN'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:sensitive:view: reveal masked fields, each reveal audited. HR_ADMIN only (plus SUPER_ADMIN).
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:sensitive:view'' AND r.name IN (''SUPER_ADMIN'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- hr:config: templates, document types, notice and probation policy. HR_ADMIN only (plus SUPER_ADMIN).
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''hr:config'' AND r.name IN (''SUPER_ADMIN'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The EMPLOYEE baseline for HR and HR_ADMIN (spec S8): HR staff log time and raise tickets and
-- changes like anyone else, with no role switch.
SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''timesheets:write'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''tickets:view'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''tickets:write'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(@has_role > 0 AND @has_perm > 0 AND @has_rp > 0,
  'INSERT INTO `RolePermission` (`roleId`, `permissionId`) SELECT r.id, p.id FROM `Role` r CROSS JOIN `Permission` p WHERE p.`key` = ''changes:write'' AND r.name IN (''SUPER_ADMIN'', ''HR'', ''HR_ADMIN'') AND NOT EXISTS (SELECT 1 FROM `RolePermission` rp WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
