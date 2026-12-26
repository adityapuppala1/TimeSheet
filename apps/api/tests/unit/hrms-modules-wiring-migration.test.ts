/**
 * Programme phases 5 to 7: the two migrations that add the module switches (tenant) and the plan entitlements (control), pinned
 * against schema.prisma and PLAN_TIER_LIMITS. Both can run twice.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PLAN_TIER_LIMITS } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const SWITCHES = ["performanceEnabled", "helpdeskEnabled", "expensesEnabled", "assetsEnabled"];
const LIMITS = ["hrmsPerformanceEnabled", "hrmsPerformanceAdvancedEnabled", "hrmsHelpdeskEnabled", "hrmsExpensesEnabled", "hrmsAssetsEnabled"] as const;
const url = (path: string) => new URL(`../../prisma/${path}`, import.meta.url);
const read = (path: string) => readFileSync(url(path), "utf8").replace(/\r\n/g, "\n");
const code = (path: string) => read(path).split("\n").filter((line) => !line.startsWith("--")).join("\n");

const tenant = code("migrations/20261227200000_hrms_modules_wiring/migration.sql");
const control = code("control/migrations/20261227200000_hrms_modules_wiring_entitlements/migration.sql");

describe.each([
  { name: "20261227200000_hrms_modules_wiring", dir: "migrations", sql: tenant, table: "HrmsSettings", columns: SWITCHES, schema: "schema.prisma" },
  { name: "20261227200000_hrms_modules_wiring_entitlements", dir: "control/migrations", sql: control, table: "PlanTierLimit", columns: LIMITS, schema: "control/schema.prisma" }
])("migration $name", ({ name, dir, sql, table, columns, schema }) => {
  it("adds exactly these columns, each off and only when missing", () => {
    expect([...sql.matchAll(/ADD COLUMN `(\w+)`/g)].map((m) => m[1])).toEqual([...columns]);
    const model = read(schema).split(`\nmodel ${table} {\n`)[1].split("\n}")[0];
    for (const column of columns) {
      expect(sql, column).toContain(`TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'`);
      expect(sql, column).toContain(`'ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` BOOLEAN NOT NULL DEFAULT false'`);
      expect(model, column).toMatch(new RegExp(`^ +${column} +Boolean +@default\\(false\\)`, "m"));
    }
  });

  it("can run twice and takes nothing away", () => {
    expect(isRerunnable(fileURLToPath(url(dir)), name)).toBe(true);
    expect(sql).not.toMatch(/\b(DROP|INSERT|DELETE|MODIFY|TRUNCATE)\b/);
  });
});

describe("the plans already on the server", () => {
  const updates = control.split(";").map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"));

  it.each(LIMITS)("%s ends up as PLAN_TIER_LIMITS sells it", (column) => {
    const update = updates.filter((u) => u.includes(`SET \`${column}\` = TRUE`));
    expect(update).toHaveLength(1);
    // Only where core is still in the plan, and only while the column is at its default.
    expect(update[0]).toContain("AND `hrmsCoreEnabled` = TRUE");
    expect(update[0]).toContain(`AND \`${column}\` = FALSE`);
    for (const tier of ["STARTER", "TEAM", "ENTERPRISE"] as const) expect(update[0].includes(`'${tier}'`), tier).toBe(PLAN_TIER_LIMITS[tier][column]);
  });

  it("changes no other column", () => expect(updates).toHaveLength(LIMITS.length));
});
