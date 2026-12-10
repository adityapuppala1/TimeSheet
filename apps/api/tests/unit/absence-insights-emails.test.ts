/**
 * 7.x absence insights: the band-alert email rides the EXISTING pipeline. This pins its registration
 * everywhere an admin looks (Email channels key, category -> column map, template registry, seed,
 * delivery analytics, no audit BCC), the migration's parity with the seed and the schema (every
 * switch OFF), and the settings validation the save route applies. The sweep itself is exercised in
 * absence-score.test.ts.
 *
 * Nothing here sends mail: no dispatch runs in this file, and the SMTP layer is mocked anyway.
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
const { absenceSettingsProblem, attendanceSettingsBody } = await import("../../src/services/attendance-settings.service.js");

const CATEGORY = "attendance.absence_score";
const FIELD = "emailAbsenceScoreAlert";
const MIGRATION = "20261211110000_absence_insights";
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

describe("the band-alert email is registered everywhere an admin looks", () => {
  it("has its own Email channels key, settings column and template", () => {
    expect(notificationPreferenceKeys).toContain(FIELD);
    expect(notify.emailPreferenceKey(CATEGORY)).toBe(FIELD);
    expect(TEMPLATE_KEYS).toContain(CATEGORY);
    expect(SEED_TEMPLATES[CATEGORY]?.bodyHtml).toContain("{{appUrl}}/app/attendance/team");
    expect(resolveLogTemplate(CATEGORY)).toEqual({ cards: [CATEGORY], isTest: false });
  });

  it("never goes to the super-admin audit BCC", () => {
    expect(notify.skipsAuditBcc(CATEGORY)).toBe(true);
  });

  it("the migration inserts exactly the seeded template", () => {
    const subject = literalAfter(migrationSql, `'${CATEGORY}'`);
    expect(subject.value).toBe(SEED_TEMPLATES[CATEGORY].subject);
    expect(literalAfter(migrationSql, ",", subject.end - 1).value).toBe(SEED_TEMPLATES[CATEGORY].bodyHtml);
  });

  it("the toggle is added OFF here and ships ON in the schema (20261211140000 flips upgrades: fresh install = upgrade)", () => {
    expect(migrationSql).toContain(`ADD COLUMN \`${FIELD}\` BOOLEAN NOT NULL DEFAULT false`);
    expect(schema).toMatch(new RegExp(String.raw`\b${FIELD}\s+Boolean\s+@default\(true\)`));
  });

  it("asks only for names and a band label: no score, no dates, no leave type", () => {
    const variables = new Set([...TEMPLATE_DEFAULTS[CATEGORY].html.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]));
    const allowed = new Set(["appUrl", "bandLabel", "name", "personName"]);
    expect([...variables].filter((v) => !allowed.has(v))).toEqual([]);
    expect(variables).toContain("personName");
    const html = templates.absenceScoreAlert({ name: "<b>x</b>", personName: "Asha", bandLabel: "Review" });
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("Review");
  });
});

describe("the migration", () => {
  it("is guarded, rerunnable, and ships every switch OFF with the documented defaults", () => {
    expect(migrationSql).toContain("@rerunnable");
    expect(migrationSql.match(/information_schema\.COLUMNS/g)).toHaveLength(21);
    expect(migrationSql.match(/INSERT IGNORE INTO `EmailTemplate`/g)).toHaveLength(1);
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS `AbsenceScoreAlert`");
    expect(migrationSql).toMatch(/UNIQUE INDEX `AbsenceScoreAlert_userId_band_key`\(`userId`, `band`\)/);
    for (const off of ["bradfordEnabled", "bradfordVisibleToEmployee", "absencePatternEnabled", "coverageWarningEnabled", "countsTowardAbsenceScore"]) {
      expect(migrationSql).toContain(`ADD COLUMN \`${off}\` BOOLEAN NOT NULL DEFAULT false`);
      expect(schema).toMatch(new RegExp(String.raw`\b${off}\s+Boolean\s+@default\(false\)`));
    }
    expect(migrationSql).toContain("ADD COLUMN `bradfordCountUnapproved` BOOLEAN NOT NULL DEFAULT true");
    expect(migrationSql).toContain("ADD COLUMN `bradfordReviewThreshold` INTEGER NOT NULL DEFAULT 50");
    expect(migrationSql).toContain("ADD COLUMN `bradfordConcernThreshold` INTEGER NOT NULL DEFAULT 125");
    expect(migrationSql).toContain("ADD COLUMN `bradfordSeriousThreshold` INTEGER NOT NULL DEFAULT 400");
    expect(migrationSql).toContain("ADD COLUMN `absencePatternSharePercent` INTEGER NOT NULL DEFAULT 60");
    expect(migrationSql).toContain("ADD COLUMN `coverageThresholdPercent` INTEGER NULL DEFAULT 30");
    expect(migrationSql).toContain("ADD COLUMN `coverageMinGroupSize` INTEGER NOT NULL DEFAULT 4");
  });
});

describe("settings validation", () => {
  const ok = { bradfordReviewThreshold: 50, bradfordConcernThreshold: 125, bradfordSeriousThreshold: 400, coverageWarningEnabled: false, coverageThresholdPercent: 30, coverageThresholdPeople: null };

  it("thresholds must rise; a coverage warning needs a threshold", () => {
    expect(absenceSettingsProblem(ok)).toBeNull();
    expect(absenceSettingsProblem({ ...ok, bradfordConcernThreshold: 50 })).toMatch(/must rise/);
    expect(absenceSettingsProblem({ ...ok, bradfordSeriousThreshold: 100 })).toMatch(/must rise/);
    expect(absenceSettingsProblem({ ...ok, coverageWarningEnabled: true, coverageThresholdPercent: null })).toMatch(/needs a share/);
    expect(absenceSettingsProblem({ ...ok, coverageWarningEnabled: true, coverageThresholdPercent: null, coverageThresholdPeople: 3 })).toBeNull();
  });

  it("refuses out-of-range numbers and markup in band names", () => {
    const parse = (body: Record<string, unknown>) => attendanceSettingsBody.safeParse(body).success;
    expect(parse({ bradfordReviewThreshold: 60, bradfordReviewLabel: "Check in" })).toBe(true);
    expect(parse({ bradfordReviewThreshold: 0 })).toBe(false);
    expect(parse({ bradfordReviewLabel: "<b>x</b>" })).toBe(false);
    expect(parse({ bradfordReviewLabel: "   " })).toBe(false);
    expect(parse({ bradfordReviewLabel: "x".repeat(41) })).toBe(false);
    expect(parse({ absencePatternWindowDays: 13 })).toBe(false);
    expect(parse({ absencePatternMinDays: 1 })).toBe(false);
    expect(parse({ coverageThresholdPercent: 100 })).toBe(false);
    expect(parse({ coverageThresholdPercent: null, coverageThresholdPeople: 2 })).toBe(true);
    expect(parse({ coverageGroupBy: "SITE" })).toBe(false);
    expect(parse({ coverageMinGroupSize: 1 })).toBe(false);
  });
});
