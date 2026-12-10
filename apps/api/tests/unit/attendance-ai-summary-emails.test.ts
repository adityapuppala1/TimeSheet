/**
 * The weekly team summary and anomaly alert notifications ride the EXISTING email pipeline. This
 * pins their registration everywhere an admin looks (Email channels key, settings column, template
 * registry, seed, delivery analytics), no super-admin audit BCC, and a migration that inserts exactly
 * the seeded templates with the schema's defaults.
 *
 * Nothing here sends mail: no dispatch runs in this file.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { notificationPreferenceKeys } from "@timesheet/shared";

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));

const notify = await import("../../src/services/notify.service.js");
const { TEMPLATE_KEYS, TEMPLATE_DEFAULTS } = await import("../../src/services/template-store.service.js");
const { resolveLogTemplate } = await import("../../src/services/email-analytics.service.js");
const { SEED_TEMPLATES } = await import("../../prisma/email-templates-seed.js");
const { templates, summaryListHtml } = await import("../../src/services/mail-templates.js");

const CASES = [
  {
    category: "attendance.ai_weekly_summary",
    field: "emailAiAttendanceSummary",
    link: "{{appUrl}}/app/attendance/team?view=insights",
    vars: ["name", "weekLabel", "summaryHtml", "sourceText", "appUrl"]
  },
  { category: "attendance.anomaly", field: "emailAttendanceAnomaly", link: "{{appUrl}}/app/attendance/team", vars: ["name", "personName", "detail", "appUrl"] }
] as const;

const MIGRATION = "20261211130000_ai_attendance_summary";
const migrationSql = readFileSync(fileURLToPath(new URL(`../../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url)), "utf8");
const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");

function literalAfter(sql: string, marker: string, from = 0): { value: string; end: number } {
  const start = sql.indexOf("'", sql.indexOf(marker, from) + marker.length) + 1;
  let end = start;
  for (;;) {
    if (sql[end] === "'" && sql[end + 1] === "'") end += 2;
    else if (sql[end] === "'") break;
    else end += 1;
  }
  return { value: sql.slice(start, end).replaceAll("''", "'"), end: end + 1 };
}

describe("weekly summary and anomaly emails are registered everywhere an admin looks", () => {
  it.each(CASES)("$category has its own Email channels key, settings column and template", ({ category, field, link }) => {
    expect(notificationPreferenceKeys).toContain(field);
    expect(notify.emailPreferenceKey(category)).toBe(field);
    expect(TEMPLATE_KEYS).toContain(category);
    expect(SEED_TEMPLATES[category]?.bodyHtml).toContain(link);
    expect(resolveLogTemplate(category)).toEqual({ cards: [category], isTest: false });
  });

  it.each(CASES)("$category never goes to the super-admin audit BCC", ({ category }) => {
    expect(notify.skipsAuditBcc(category)).toBe(true);
  });

  it.each(CASES)("the migration inserts exactly the seeded $category template", ({ category }) => {
    const subject = literalAfter(migrationSql, `'${category}'`);
    expect(subject.value).toBe(SEED_TEMPLATES[category].subject);
    expect(literalAfter(migrationSql, ",", subject.end - 1).value).toBe(SEED_TEMPLATES[category].bodyHtml);
  });

  it.each(CASES)("$field is added OFF here and ships ON in the schema (20261211140000 flips upgrades: fresh install = upgrade)", ({ field }) => {
    expect(migrationSql).toContain(`ADD COLUMN \`${field}\` BOOLEAN NOT NULL DEFAULT false`);
    expect(schema).toMatch(new RegExp(String.raw`\b${field}\s+Boolean\s+@default\(true\)`));
  });

  it.each(CASES)("the $category default uses only its registered variables", ({ category, vars }) => {
    const used = new Set([...TEMPLATE_DEFAULTS[category].html.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]));
    const allowed = new Set<string>(vars);
    expect([...used].filter((v) => !allowed.has(v))).toEqual([]);
  });

  it("both features ship OFF; the migration is guarded, rerunnable and creates the two claim tables", () => {
    for (const [col, ddl, prismaType] of [
      ["aiAttendanceSummaryEnabled", "BOOLEAN NOT NULL DEFAULT false", String.raw`Boolean\s+@default\(false\)`],
      ["attendanceAnomalyAlertsEnabled", "BOOLEAN NOT NULL DEFAULT false", String.raw`Boolean\s+@default\(false\)`],
      ["anomalyLocationKm", "INTEGER NOT NULL DEFAULT 5", String.raw`Int\s+@default\(5\)`],
      ["anomalyPunchShiftMinutes", "INTEGER NOT NULL DEFAULT 60", String.raw`Int\s+@default\(60\)`]
    ] as const) {
      expect(migrationSql).toContain(`ADD COLUMN \`${col}\` ${ddl}`);
      expect(schema).toMatch(new RegExp(String.raw`\b${col}\s+${prismaType}`));
    }
    expect(migrationSql).toContain("@rerunnable");
    expect(migrationSql.match(/information_schema\.COLUMNS/g)).toHaveLength(7);
    expect(migrationSql.match(/^INSERT IGNORE INTO `EmailTemplate`/gm)).toHaveLength(2);
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS `AttendanceAiSummary`");
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS `AttendanceAnomalyAlert`");
    expect(migrationSql).toContain("AttendanceAiSummary_managerId_weekStart_key");
    expect(migrationSql).toContain("AttendanceAnomalyAlert_userId_rule_key");
  });
});

describe("the fallbacks escape what they are given", () => {
  it("the weekly summary escapes names and summary lines", () => {
    const list = summaryListHtml(["<script>alert(1)</script>", "Attendance 90%"]);
    expect(list).not.toContain("<script>");
    expect(list).toContain("&lt;script&gt;");
    const html = templates.aiWeeklySummary({ name: "<b>x</b>", weekLabel: "30 Nov to 6 Dec", summaryHtml: list, sourceText: "Made from the figures" });
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("/app/attendance/team?view=insights");
  });

  it("the anomaly alert escapes the person and the detail", () => {
    const html = templates.attendanceAnomaly({ name: "Sam", personName: "<img src=x>", detail: "Punch-in 7.2 km from <i>'s usual location on 11 Dec." });
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("<i>");
    expect(html).toContain("7.2 km");
  });
});
