/**
 * Storage phase B: the control migration that puts `storageLimitMb` on the plan-tier matrix and adds the
 * per-workspace meter table.
 *
 * WHY THE SQL IS PINNED AGAINST PLAN_TIER_LIMITS: the seed's `{ tier, ...limits }` spread writes the values
 * on a FRESH install, where these guarded UPDATEs match nothing; on every EXISTING install the seed never
 * re-runs, so these UPDATEs are the only thing that gives a tier its storage. Unlike the HRMS entitlements,
 * STARTER is updated too: its limit is 1 GB, not 0, and a 0 would refuse every upload on Starter.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PLAN_TIER_LIMITS, planTiers } from "@timesheet/shared";

const NAME = "20261217100000_workspace_storage_limit";
const CONTROL_DIR = path.resolve(fileURLToPath(new URL("../../prisma/control/migrations", import.meta.url)));

const raw = () => readFileSync(path.join(CONTROL_DIR, NAME, "migration.sql"), "utf8");

/** Lower-cased, `--` comments stripped. */
const code = () =>
  raw()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

type Update = { tier: string | null; value: number | null; where: string };

function updates(): Update[] {
  return code()
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.startsWith("update"))
    .map((statement) => {
      const [, setClause = "", where = ""] = /\sset\s([\s\S]*?)\swhere\s([\s\S]*)$/.exec(statement) ?? [];
      const value = /`storagelimitmb`\s*=\s*(\d+)/.exec(setClause)?.[1];
      return { tier: /`tier`\s*=\s*'(\w+)'/.exec(where)?.[1]?.toUpperCase() ?? null, value: value === undefined ? null : Number(value), where };
    });
}

describe(`control migration ${NAME}`, () => {
  it("is written in canonical casing", () => {
    expect(raw()).toMatch(/ALTER TABLE `PlanTierLimit`/);
    expect(raw()).toMatch(/UPDATE `PlanTierLimit`/);
    expect(raw()).toMatch(/CREATE TABLE `OrgStorageUsage`/);
  });

  it("adds storageLimitMb with the restrictive default 0", () => {
    expect(code()).toMatch(/add column `storagelimitmb` int(eger)? not null default 0/);
  });

  it("sets every tier to its PLAN_TIER_LIMITS value, each UPDATE guarded on the column still being 0", () => {
    const all = updates();
    for (const tier of planTiers) {
      const mine = all.filter((u) => u.tier === tier);
      expect(mine, tier).toHaveLength(1);
      expect(mine[0].value, tier).toBe(PLAN_TIER_LIMITS[tier].storageLimitMb);
      expect(mine[0].where, tier).toMatch(/`storagelimitmb`\s*=\s*0\b/);
    }
    for (const update of all) expect(update.tier).not.toBeNull();
  });

  it("agrees with the sold limits (1, 25 and 250 GB)", () => {
    expect(PLAN_TIER_LIMITS.STARTER.storageLimitMb).toBe(1024);
    expect(PLAN_TIER_LIMITS.TEAM.storageLimitMb).toBe(25 * 1024);
    expect(PLAN_TIER_LIMITS.ENTERPRISE.storageLimitMb).toBe(250 * 1024);
  });

  it("creates the meter keyed by organization, sizes as DOUBLE, removed with its organization", () => {
    const sql = code();
    expect(sql).toMatch(/`organizationid` varchar\(191\) not null/);
    expect(sql).toMatch(/`scannedbytes` double not null default 0/);
    expect(sql).toMatch(/`usedbytes` double not null default 0/);
    expect(sql).toMatch(/`warnedlevel` int(eger)? not null default 0/);
    expect(sql).toMatch(/primary key \(`organizationid`\)/);
    expect(sql).toMatch(/references `organization`\(`id`\) on delete cascade/);
  });
});
