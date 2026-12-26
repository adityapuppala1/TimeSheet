/**
 * Programme phase 3: the control migration that puts the number of open jobs on the plan-tier matrix. Pinned against
 * PLAN_TIER_LIMITS: the seed writes a fresh install, these UPDATEs an existing one.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLAN_TIER_LIMITS } from "@timesheet/shared";

const sql = readFileSync(new URL("../../prisma/control/migrations/20261227100000_hrms_hiring_entitlements/migration.sql", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n")
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n");
const updates = sql.split(";").map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"));

describe("control migration 20261227100000_hrms_hiring_entitlements", () => {
  it("adds one column, 0 by default, and nothing else", () => {
    expect(sql.match(/ADD COLUMN/g)).toHaveLength(1);
    expect(sql).toContain("ADD COLUMN `maxOpenJobs` INTEGER NOT NULL DEFAULT 0");
    expect(sql).not.toMatch(/\b(DROP|INSERT|DELETE|MODIFY)\b/);
  });

  it("leaves every tier with what PLAN_TIER_LIMITS sells", () => {
    for (const tier of ["STARTER", "TEAM", "ENTERPRISE"] as const) {
      const update = updates.find((u) => u.includes(`'${tier}'`));
      expect(Number(/SET `maxOpenJobs` = (\d+)/.exec(update ?? "")?.[1] ?? 0), tier).toBe(PLAN_TIER_LIMITS[tier].maxOpenJobs);
    }
  });

  it("only where the module is on and the number still at its default", () => {
    expect(updates).toHaveLength(2);
    for (const update of updates) {
      expect(update).toContain("AND `hrmsHiringEnabled` = TRUE");
      expect(update).toContain("AND `maxOpenJobs` = 0");
    }
  });
});
