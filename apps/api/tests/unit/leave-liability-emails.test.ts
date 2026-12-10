/**
 * The three leave-lapse notification categories (leave-liability.service.ts) ride the EXISTING email
 * pipeline. This pins their registration everywhere an admin looks: the Email channels key, the
 * category -> settings column map, the template registry, the seed, the delivery analytics card, no
 * super-admin audit BCC, and a migration that inserts exactly the seeded templates with the schema's
 * defaults. The gates themselves are exercised end to end in leave-liability.test.ts.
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
const { templates, leaveLapseDigestRows } = await import("../../src/services/mail-templates.js");

const CASES = [
  { category: "leave.lapse_warning", field: "emailLeaveLapseWarning", seedDefault: true, link: "{{appUrl}}/app/attendance/leave" },
  { category: "leave.lapse_digest", field: "emailLeaveLapseDigest", seedDefault: false, link: "{{appUrl}}/app/attendance/team?view=insights" },
  { category: "leave.lapse_summary", field: "emailLeaveLapseSummary", seedDefault: false, link: "{{appUrl}}/app/attendance/team?view=insights" }
] as const;

const MIGRATION = "20261211120000_leave_liability";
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

describe("leave-lapse emails are registered everywhere an admin looks", () => {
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

  it.each(CASES)("$field is added with its original default here and ships ON in the schema (20261211140000 flips upgrades: fresh install = upgrade)", ({ field, seedDefault }) => {
    expect(migrationSql).toContain(`ADD COLUMN \`${field}\` BOOLEAN NOT NULL DEFAULT ${seedDefault}`);
    expect(schema).toMatch(new RegExp(String.raw`\b${field}\s+Boolean\s+@default\(true\)`));
  });

  it("the report ships OFF with 60 and 30 day notices; the migration is guarded and rerunnable", () => {
    expect(migrationSql).toContain("ADD COLUMN `leaveLiabilityEnabled` BOOLEAN NOT NULL DEFAULT false");
    expect(migrationSql).toContain("ADD COLUMN `leaveLapseNoticeFirstDays` INTEGER NOT NULL DEFAULT 60");
    expect(migrationSql).toContain("ADD COLUMN `leaveLapseNoticeSecondDays` INTEGER NULL DEFAULT 30");
    expect(schema).toMatch(/\bleaveLiabilityEnabled\s+Boolean\s+@default\(false\)/);
    expect(schema).toMatch(/\bleaveLapseNoticeFirstDays\s+Int\s+@default\(60\)/);
    expect(schema).toMatch(/\bleaveLapseNoticeSecondDays\s+Int\?\s+@default\(30\)/);
    expect(migrationSql).toContain("@rerunnable");
    expect(migrationSql.match(/information_schema\.COLUMNS/g)).toHaveLength(6);
    expect(migrationSql.match(/^INSERT IGNORE INTO `EmailTemplate`/gm)).toHaveLength(3);
    // Read-only round: the migration creates no table and touches no ledger.
    expect(migrationSql).not.toMatch(/CREATE TABLE|LeaveBalanceLedger/);
  });
});

describe("content carries days and dates, nothing else", () => {
  it.each(CASES)("the $category default uses only its registered variables", ({ category }) => {
    const variables = new Set([...TEMPLATE_DEFAULTS[category].html.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]));
    const allowed = new Set(["name", "lapseDays", "lapseText", "lapseDate", "lastDateText", "peopleCount", "totalDays", "byTypeText", "rowsHtml", "appUrl"]);
    expect([...variables].filter((v) => !allowed.has(v))).toEqual([]);
  });

  it("the fallbacks render their facts and never echo a hostile name raw", () => {
    const warning = templates.leaveLapseWarning({ name: "<b>x</b>", lapseDays: 4, lapseText: "4 days of Privilege leave", lapseDate: "31 Dec 2026", lastDateText: "Start by 24 Dec 2026." });
    expect(warning).not.toContain("<b>x</b>");
    expect(warning).toContain("4 days of Privilege leave");
    expect(warning).toContain("/app/attendance/leave");
    const rows = leaveLapseDigestRows([{ name: "<script>", detail: "PL", days: 4 }]);
    expect(rows).not.toContain("<script>");
    const summary = templates.leaveLapseSummary({ name: "Sam", peopleCount: 3, totalDays: 9, lapseDate: "31 Dec 2026", byTypeText: "Privilege leave 9 days." });
    expect(summary).toContain("Privilege leave 9 days.");
  });
});
