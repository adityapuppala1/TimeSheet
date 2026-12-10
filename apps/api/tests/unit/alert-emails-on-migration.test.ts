/**
 * 2026-12-11 user decision: every attendance / leave alert email toggle ships ON. The migrations that
 * added them are applied and never edited, so 20261211140000_alert_emails_on_nudge_switch moves the
 * column DEFAULT and switches existing rows ON; the schema says the same, so a fresh install equals an
 * upgrade. The FEATURE switches stay OFF, and the unexplained-day morning sweep gets its own switch
 * (OFF) so an email toggle alone can never start it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const MIGRATION = "20261211140000_alert_emails_on_nudge_switch";
const sql = readFileSync(fileURLToPath(new URL(`../../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url)), "utf8");
const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");

const TOGGLES = [
  "emailPunchOutReminder",
  "emailAutoPunchOut",
  "emailUnexplainedDayNudge",
  "emailUnexplainedDayDigest",
  "emailLateMarkNear",
  "emailLateMarkDecided",
  "emailLateMarkReview",
  "emailPayrollReady",
  "emailPayrollLock",
  "emailAbsenceScoreAlert",
  "emailLeaveLapseWarning",
  "emailLeaveLapseDigest",
  "emailLeaveLapseSummary",
  "emailAiAttendanceSummary",
  "emailAttendanceAnomaly"
];

const FEATURES_OFF = [
  "punchOutReminderEnabled",
  "autoPunchOutEnabled",
  "lateMarkEnabled",
  "payrollLockEnabled",
  "bradfordEnabled",
  "leaveLiabilityEnabled",
  "aiAttendanceSummaryEnabled",
  "attendanceAnomalyAlertsEnabled",
  "unexplainedDayNudgeNotifyEnabled"
];

describe(MIGRATION, () => {
  it.each(TOGGLES)("%s: default true and existing rows ON, guarded, in the migration; true in the schema", (field) => {
    expect(sql).toContain(`COLUMN_NAME = '${field}'`);
    expect(sql).toContain(`'ALTER TABLE \`GlobalNotificationSettings\` ALTER COLUMN \`${field}\` SET DEFAULT true'`);
    expect(sql).toContain(`'UPDATE \`GlobalNotificationSettings\` SET \`${field}\` = true'`);
    expect(schema).toMatch(new RegExp(String.raw`\n  ${field}\s+Boolean @default\(true\)`));
  });

  it("touches exactly these fifteen toggles and nothing else in the notification settings", () => {
    expect(sql.match(/ALTER COLUMN `\w+` SET DEFAULT true/g)).toHaveLength(TOGGLES.length);
    expect(sql.match(/UPDATE `GlobalNotificationSettings` SET `\w+` = true/g)).toHaveLength(TOGGLES.length);
  });

  it("is guarded (every statement behind an information_schema check) and declares itself rerunnable", () => {
    expect(sql.match(/information_schema\.COLUMNS/g)).toHaveLength(TOGGLES.length + 1);
    expect(sql).toMatch(/^-- @rerunnable$/m);
  });

  it("adds the unexplained-day morning sweep switch OFF", () => {
    expect(sql).toContain("ADD COLUMN `unexplainedDayNudgeNotifyEnabled` BOOLEAN NOT NULL DEFAULT false");
  });

  it.each(FEATURES_OFF)("the feature switch %s still ships OFF", (field) => {
    expect(schema).toMatch(new RegExp(String.raw`\n  ${field}\s+Boolean\s+@default\(false\)`));
  });
});
