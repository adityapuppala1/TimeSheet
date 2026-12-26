/**
 * Programme phase 2: the control migration that puts the positions and hiring modules on the plan-tier matrix. Pinned against
 * PLAN_TIER_LIMITS for the reasons in hrms-entitlements-migration.test.ts: the seed writes a fresh install, these UPDATEs an existing one.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLAN_TIER_LIMITS } from "@timesheet/shared";

const KEYS = ["hrmsPositionsEnabled", "hrmsHiringEnabled"] as const;
const sql = readFileSync(new URL("../../prisma/control/migrations/20261226100000_hrms_positions_entitlements/migration.sql", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n")
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n");
const updates = sql.split(";").map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"));

describe("control migration 20261226100000_hrms_positions_entitlements", () => {
  it("adds both columns, off by default, and nothing else", () => {
    for (const key of KEYS) expect(sql).toContain(`ADD COLUMN \`${key}\` BOOLEAN NOT NULL DEFAULT false`);
    expect(sql.match(/ADD COLUMN/g)).toHaveLength(2);
    expect(sql).not.toMatch(/\b(DROP|INSERT|DELETE|MODIFY)\b/);
  });

  it("leaves every tier with what PLAN_TIER_LIMITS sells", () => {
    const grants = (tier: string, key: string) => updates.some((u) => u.includes(`SET \`${key}\` = TRUE`) && u.includes(`'${tier}'`));
    for (const tier of ["STARTER", "TEAM", "ENTERPRISE"] as const) for (const key of KEYS) expect(grants(tier, key), `${tier} ${key}`).toBe(PLAN_TIER_LIMITS[tier][key]);
  });

  it("only turns a module on where it is still at its default and the core is included", () => {
    expect(updates).toHaveLength(2);
    for (const update of updates) {
      const key = /SET `(\w+)` = TRUE/.exec(update)![1];
      expect(update).toContain(`AND \`${key}\` = FALSE`);
      expect(update).toContain("AND `hrmsCoreEnabled` = TRUE");
    }
  });
});
