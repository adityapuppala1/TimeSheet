/**
 * The three late-mark notification categories (attendance-late-mark.service.ts) ride the EXISTING
 * email pipeline. This pins their registration everywhere an admin looks: the Email channels key,
 * the category -> settings column map, the template registry, the seed, the delivery analytics card,
 * no super-admin audit BCC, and a migration that inserts exactly the seeded templates with the
 * schema's defaults. The gates themselves are exercised end to end in attendance-late-mark.test.ts.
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
const { templates } = await import("../../src/services/mail-templates.js");

const CASES = [
  { category: "attendance.late_mark_near", field: "emailLateMarkNear", seedDefault: false, link: "{{appUrl}}/app/attendance" },
  { category: "attendance.late_mark_decided", field: "emailLateMarkDecided", seedDefault: true, link: "{{appUrl}}/app/attendance" },
  { category: "attendance.late_mark_review", field: "emailLateMarkReview", seedDefault: false, link: "{{appUrl}}/app/attendance/team" }
] as const;

const MIGRATION = "20261210250000_attendance_late_marks";
const migrationSql = readFileSync(fileURLToPath(new URL(`../../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url)), "utf8");
const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");

/** The SQL literal that follows `marker`, unescaped (the house parity helper's shape). */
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

describe("late-mark emails are registered everywhere an admin looks", () => {
  it.each(CASES)("$category has its own Email channels key, settings column and template", ({ category, field, link }) => {
    expect(notificationPreferenceKeys).toContain(field);
    expect(notify.emailPreferenceKey(category)).toBe(field);
    expect(TEMPLATE_KEYS).toContain(category);
    expect(SEED_TEMPLATES[category]?.bodyHtml).toContain(link);
    expect(resolveLogTemplate(category)).toEqual({ cards: [category], isTest: false });
  });

  it("each has a distinct toggle", () => {
    expect(new Set(CASES.map((c) => c.field)).size).toBe(3);
  });

  it.each(CASES)("$category never goes to the super-admin audit BCC", ({ category }) => {
    expect(notify.skipsAuditBcc(category)).toBe(true);
  });

  it.each(CASES)("the migration inserts exactly the seeded $category template", ({ category }) => {
    const subject = literalAfter(migrationSql, `'${category}'`);
    expect(subject.value).toBe(SEED_TEMPLATES[category].subject);
    expect(literalAfter(migrationSql, ",", subject.end - 1).value).toBe(SEED_TEMPLATES[category].bodyHtml);
  });

  it.each(CASES)("$field is added with its original default here and ships ON in the schema (20261211140000 flips upgrades: fresh install = upgrade)", ({ field, seedDefault }) => {
    expect(migrationSql).toContain(`ADD COLUMN \`${field}\` BOOLEAN NOT NULL DEFAULT ${seedDefault}`);
    expect(schema).toMatch(new RegExp(String.raw`\b${field}\s+Boolean\s+@default\(true\)`));
  });

  it("the settings columns match the schema: the rule ships OFF, 3 lates, half a day, repeating", () => {
    expect(migrationSql).toContain("ADD COLUMN `lateMarkEnabled` BOOLEAN NOT NULL DEFAULT false");
    expect(migrationSql).toContain("ADD COLUMN `lateMarkThreshold` INTEGER NOT NULL DEFAULT 3");
    expect(migrationSql).toContain("ADD COLUMN `lateMarkDeductionDays` DECIMAL(3, 1) NOT NULL DEFAULT 0.5");
    expect(migrationSql).toContain("ADD COLUMN `lateMarkRepeat` BOOLEAN NOT NULL DEFAULT true");
    expect(schema).toMatch(/\blateMarkEnabled\s+Boolean\s+@default\(false\)/);
    expect(schema).toMatch(/\blateMarkThreshold\s+Int\s+@default\(3\)/);
  });

  it("the migration is guarded and rerunnable, and the proposal key is unique per person, month and crossing", () => {
    expect(migrationSql).toContain("@rerunnable");
    expect(migrationSql.match(/information_schema\.COLUMNS/g)).toHaveLength(9);
    expect(migrationSql.match(/INSERT IGNORE INTO `EmailTemplate`/g)).toHaveLength(3);
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS `AttendanceLateMark`");
    expect(migrationSql).toMatch(/UNIQUE INDEX `AttendanceLateMark_userId_month_sequence_key`\(`userId`, `month`, `sequence`\)/);
  });
});

describe("content carries counts and months, nothing sensitive", () => {
  it.each(CASES)("the $category default never asks for a location, a birth date or contact details", ({ category }) => {
    const variables = new Set([...TEMPLATE_DEFAULTS[category].html.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]));
    const allowed = new Set(["name", "lateCount", "threshold", "month", "decision", "decidedBy", "daysText", "note", "pendingCount", "newCount", "needsReviewText", "appUrl"]);
    expect([...variables].filter((v) => !allowed.has(v))).toEqual([]);
  });

  it("the fallbacks render their variables and never echo a hostile name raw", () => {
    const near = templates.lateMarkNear({ name: "<b>x</b>", lateCount: 2, threshold: 3, month: "December 2026" });
    expect(near).not.toContain("<b>x</b>");
    expect(near).toContain("December 2026");
    const decided = templates.lateMarkDecided({ name: "Asha", month: "December 2026", decision: "confirmed", decidedBy: "Sam", daysText: "0.5 day of Casual leave" });
    expect(decided).toContain("0.5 day of Casual leave");
    const review = templates.lateMarkReview({ name: "Sam", pendingCount: 4, newCount: 2, needsReviewText: "" });
    expect(review).toContain("4");
    expect(review).not.toMatch(/2026-\d\d-\d\d/);
  });
});
