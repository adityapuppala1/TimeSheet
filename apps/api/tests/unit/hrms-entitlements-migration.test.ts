/**
 * HRMS phase 1a, Task 2: the control migration that puts the six HRMS entitlements on the plan-tier
 * matrix.
 *
 * WHY THE SQL IS PINNED AGAINST PLAN_TIER_LIMITS: the two cover different installs (memory note
 * "plan entitlements"). The control seed's `{ tier, ...limits }` spread writes the values on a FRESH
 * install, where this migration's guarded UPDATEs match nothing; on every EXISTING install the seed
 * never re-runs, so these UPDATEs are the only thing that turns HRMS on for Team and Enterprise. If
 * the two disagree, a workspace's plan depends on the day it was installed.
 *
 * The UPDATEs are guarded on "still at the default", so re-running an interrupted deploy cannot stomp
 * a tier a platform admin has since hand-tuned; and payroll is only turned on where attendance is,
 * because payroll hand-off reads attendance and has nothing to export without it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PLAN_TIER_LIMITS } from "@timesheet/shared";

const NAME = "20261214100000_hrms_entitlements";
const CONTROL_DIR = path.resolve(fileURLToPath(new URL("../../prisma/control/migrations", import.meta.url)));

const BOOLEANS = ["hrmsCoreEnabled", "hrmsDocumentsEnabled", "hrmsOnboardingEnabled", "hrmsOffboardingEnabled", "hrmsPayrollEnabled"] as const;

/** The raw file, read lazily so a missing file fails these tests by name rather than at collection. */
const raw = () => readFileSync(path.join(CONTROL_DIR, NAME, "migration.sql"), "utf8");

/** Lower-cased, `--` comments stripped (they describe the very SQL being matched). */
const code = () =>
  raw()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

type Update = { tier: string | null; set: Map<string, string>; where: string };

/** Every UPDATE statement, as the tier it targets, its SET assignments and its WHERE clause. */
function updates(): Update[] {
  return code()
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.startsWith("update"))
    .map((statement) => {
      const [, setClause = "", where = ""] = statement.match(/\sset\s([\s\S]*?)\swhere\s([\s\S]*)$/) ?? [];
      const set = new Map<string, string>();
      for (const match of setClause.matchAll(/`(\w+)`\s*=\s*(true|false|\d+)/g)) set.set(match[1], match[2]);
      return { tier: where.match(/`tier`\s*=\s*'(\w+)'/)?.[1]?.toUpperCase() ?? null, set, where };
    });
}

/** What the migration leaves a tier with, starting from the column defaults (false / 0). */
function resultingValues(tier: string): Record<string, boolean | number> {
  const values: Record<string, boolean | number> = Object.fromEntries([...BOOLEANS.map((key) => [key.toLowerCase(), false]), ["hrdocumentstoragemb", 0]]);
  for (const update of updates().filter((u) => u.tier === tier)) {
    for (const [key, value] of update.set) values[key] = value === "true" ? true : value === "false" ? false : Number(value);
  }
  return values;
}

describe(`control migration ${NAME}`, () => {
  it("is written in canonical PlanTierLimit casing", () => {
    expect(raw()).toMatch(/ALTER TABLE `PlanTierLimit`/);
    expect(raw()).toMatch(/UPDATE `PlanTierLimit`/);
  });

  it("adds all six columns with restrictive defaults (false / 0)", () => {
    for (const key of BOOLEANS) {
      expect(code(), key).toMatch(new RegExp(`add column \`${key.toLowerCase()}\` boolean not null default false`));
    }
    expect(code()).toMatch(/add column `hrdocumentstoragemb` int(eger)? not null default 0/);
  });

  it("sets TEAM to core, documents and onboarding with 2048 MB, and never offboarding or payroll", () => {
    expect(resultingValues("TEAM")).toEqual({
      hrmscoreenabled: true,
      hrmsdocumentsenabled: true,
      hrmsonboardingenabled: true,
      hrmsoffboardingenabled: false,
      hrmspayrollenabled: false,
      hrdocumentstoragemb: 2048
    });
    for (const update of updates().filter((u) => u.tier === "TEAM")) {
      expect(update.set.has("hrmsoffboardingenabled")).toBe(false);
      expect(update.set.has("hrmspayrollenabled")).toBe(false);
    }
  });

  it("sets ENTERPRISE to all five with 20480 MB", () => {
    expect(resultingValues("ENTERPRISE")).toEqual({
      hrmscoreenabled: true,
      hrmsdocumentsenabled: true,
      hrmsonboardingenabled: true,
      hrmsoffboardingenabled: true,
      hrmspayrollenabled: true,
      hrdocumentstoragemb: 20480
    });
  });

  it("never touches STARTER, and targets a tier in every UPDATE", () => {
    for (const update of updates()) expect(update.tier).not.toBeNull();
    expect(updates().some((u) => u.tier === "STARTER")).toBe(false);
  });

  it("turns payroll on only where attendanceEnabled is TRUE", () => {
    const payroll = updates().filter((u) => u.set.get("hrmspayrollenabled") === "true");
    expect(payroll.length).toBeGreaterThan(0);
    for (const update of payroll) expect(update.where).toMatch(/`attendanceenabled`\s*=\s*true/);
  });

  it("guards every UPDATE on the column still being at its default", () => {
    const all = updates();
    expect(all.length).toBeGreaterThan(0);
    for (const update of all) {
      expect(update.where).toMatch(/=\s*(false|0)\b/);
      // Every column the statement SETs is guarded on itself being at its default, so a re-run
      // cannot overwrite a tier a platform admin has since tuned by hand.
      for (const key of update.set.keys()) {
        expect(update.where, `${update.tier} ${key}`).toMatch(new RegExp(`\`${key}\`\\s*=\\s*(false|0)\\b`));
      }
    }
  });

  it("agrees with PLAN_TIER_LIMITS", () => {
    expect(PLAN_TIER_LIMITS.TEAM.hrDocumentStorageMb).toBe(2048);
    expect(PLAN_TIER_LIMITS.ENTERPRISE.hrDocumentStorageMb).toBe(20480);
    expect(PLAN_TIER_LIMITS.STARTER.hrDocumentStorageMb).toBe(0);
    for (const tier of ["STARTER", "TEAM", "ENTERPRISE"] as const) {
      const limits = PLAN_TIER_LIMITS[tier];
      const expected: Record<string, boolean | number> = Object.fromEntries([
        ...BOOLEANS.map((key) => [key.toLowerCase(), limits[key]]),
        ["hrdocumentstoragemb", limits.hrDocumentStorageMb]
      ]);
      expect(resultingValues(tier), tier).toEqual(expected);
    }
  });
});
