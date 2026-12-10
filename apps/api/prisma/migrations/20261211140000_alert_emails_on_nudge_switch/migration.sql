-- Every attendance / leave alert email toggle ships ON (user decision 2026-12-11).
--
-- The fifteen GlobalNotificationSettings toggles added by 20261210240000_attendance_alert_emails,
-- 20261210250000_attendance_late_marks, 20261211100000_payroll_month_lock,
-- 20261211110000_absence_insights, 20261211120000_leave_liability and
-- 20261211130000_ai_attendance_summary get a column DEFAULT of true, and the existing settings row
-- is switched ON for each. Those migrations are applied and are never edited; this one moves them.
--
-- Every one of these emails also needs its FEATURE switch under Attendance & Leave (punch-out
-- reminder, auto-close, the unexplained-day morning notification below, late marks, payroll lock,
-- absence score, leave liability, weekly summary, anomaly alerts), and those switches stay OFF, so
-- they send nothing until an admin turns the feature on. ONE EXCEPTION, by decision: the managers'
-- weekly unexplained-days digest (unexplainedDayDigestEnabled) is an in-app feature that already
-- ships ON, so in a workspace with attendance on its Monday bell row now also goes out by email.
--
-- Idempotent through the house information_schema + PREPARE guard: a tenant without a column (a
-- database that has not run the migration that adds it) is skipped, and running the file twice equals
-- running it once (SET DEFAULT true and SET column = true are both fixed points).
--
-- And GlobalAttendanceSettings.unexplainedDayNudgeNotifyEnabled (OFF): the 9 AM unexplained-day
-- notification sweep (runUnexplainedNudge) used to run whenever its EMAIL toggle was on. With the
-- email toggles now ON, that would start it in every workspace with the (default ON) My attendance
-- card. It now has its own switch, OFF, and the email toggle only decides whether it also emails.
-- @rerunnable

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailPunchOutReminder'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailPunchOutReminder` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailPunchOutReminder` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailAutoPunchOut'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailAutoPunchOut` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailAutoPunchOut` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailUnexplainedDayNudge'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailUnexplainedDayNudge` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailUnexplainedDayNudge` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailUnexplainedDayDigest'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailUnexplainedDayDigest` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailUnexplainedDayDigest` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailLateMarkNear'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailLateMarkNear` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailLateMarkNear` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailLateMarkDecided'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailLateMarkDecided` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailLateMarkDecided` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailLateMarkReview'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailLateMarkReview` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailLateMarkReview` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailPayrollReady'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailPayrollReady` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailPayrollReady` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailPayrollLock'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailPayrollLock` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailPayrollLock` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailAbsenceScoreAlert'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailAbsenceScoreAlert` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailAbsenceScoreAlert` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailLeaveLapseWarning'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailLeaveLapseWarning` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailLeaveLapseWarning` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailLeaveLapseDigest'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailLeaveLapseDigest` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailLeaveLapseDigest` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailLeaveLapseSummary'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailLeaveLapseSummary` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailLeaveLapseSummary` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailAiAttendanceSummary'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailAiAttendanceSummary` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailAiAttendanceSummary` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalNotificationSettings' AND COLUMN_NAME = 'emailAttendanceAnomaly'
);
SET @sql := IF(@col = 1,
  'ALTER TABLE `GlobalNotificationSettings` ALTER COLUMN `emailAttendanceAnomaly` SET DEFAULT true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @sql := IF(@col = 1,
  'UPDATE `GlobalNotificationSettings` SET `emailAttendanceAnomaly` = true',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAttendanceSettings' AND COLUMN_NAME = 'unexplainedDayNudgeNotifyEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `unexplainedDayNudgeNotifyEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
