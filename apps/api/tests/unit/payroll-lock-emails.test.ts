/**
 * The two payroll notification categories (payroll-lock.service.ts) ride the EXISTING email pipeline.
 * This pins their registration everywhere an admin looks: the Email channels key, the category ->
 * settings column map, the template registry, the seed, the delivery analytics card, no super-admin
 * audit BCC, and a migration that inserts exactly the seeded templates with the schema's defaults.
 * The sends themselves are exercised (with dispatch mocked) in payroll-lock.test.ts.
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
  { category: "attendance.payroll_ready", field: "emailPayrollReady", seedDefault: false },
  { category: "attendance.payroll_lock", field: "emailPayrollLock", seedDefault: true }
] as const;

const MIGRATION = "20261211100000_payroll_month_lock";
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

describe("payroll emails are registered everywhere an admin looks", () => {
  it.each(CASES)("$category has its own Email channels key, settings column and template", ({ category, field }) => {
    expect(notificationPreferenceKeys).toContain(field);
    expect(notify.emailPreferenceKey(category)).toBe(field);
    expect(TEMPLATE_KEYS).toContain(category);
    expect(SEED_TEMPLATES[category]?.bodyHtml).toContain("{{appUrl}}/app/attendance/org");
    expect(resolveLogTemplate(category)).toEqual({ cards: [category], isTest: false });
  });

  it.each(CASES)("$category never goes to the super-admin audit BCC (the recipients ARE the admins)", ({ category }) => {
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

  it("both payroll settings ship OFF, in the migration and the schema", () => {
    for (const field of ["payrollAbsentIsUnpaid", "payrollLockEnabled"]) {
      expect(migrationSql).toContain(`ADD COLUMN \`${field}\` BOOLEAN NOT NULL DEFAULT false`);
      expect(schema).toMatch(new RegExp(String.raw`\b${field}\s+Boolean\s+@default\(false\)`));
    }
  });

  it("the migration is guarded and rerunnable; one lock row per month, one snapshot per version", () => {
    expect(migrationSql).toContain("@rerunnable");
    expect(migrationSql.match(/information_schema\.COLUMNS/g)).toHaveLength(4);
    expect(migrationSql.match(/INSERT IGNORE INTO `EmailTemplate`/g)).toHaveLength(2);
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS `PayrollMonthLock`");
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS `PayrollMonthSnapshot`");
    expect(migrationSql).toMatch(/UNIQUE INDEX `PayrollMonthLock_month_key`\(`month`\)/);
    expect(migrationSql).toMatch(/UNIQUE INDEX `PayrollMonthSnapshot_month_version_key`\(`month`, `version`\)/);
    expect(schema).toMatch(/month\s+String\s+@unique @db\.VarChar\(7\)/);
    expect(schema).toMatch(/@@unique\(\[month, version\]\)/);
  });
});

describe("content carries months, counts and the reason, nothing sensitive", () => {
  it.each(CASES)("the $category default asks only for its own variables", ({ category }) => {
    const variables = new Set([...TEMPLATE_DEFAULTS[category].html.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]));
    const allowed = new Set(["name", "month", "pendingCount", "pendingText", "action", "actor", "reason", "appUrl"]);
    expect([...variables].filter((v) => !allowed.has(v))).toEqual([]);
  });

  it("the fallbacks render their variables and never echo hostile input raw", () => {
    const ready = templates.payrollReady({ name: "<b>x</b>", month: "November 2026", pendingText: "3 items are still waiting." });
    expect(ready).not.toContain("<b>x</b>");
    expect(ready).toContain("November 2026");
    expect(ready).toContain("3 items are still waiting.");
    const lock = templates.payrollLock({ name: "Sam", month: "November 2026", action: "unlocked", actor: "Ravi", reason: "<script>alert(1)</script>" });
    expect(lock).toContain("unlocked");
    expect(lock).toContain("Ravi");
    expect(lock).not.toContain("<script>");
  });
});
