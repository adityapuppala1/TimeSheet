/**
 * The plan pills on the landing page's new sections are derived, never typed. This pins that every gate the
 * data names is a real boolean entitlement, resolves to a real tier that actually grants it, and prints a
 * pill that matches the tier; and that the chat sources' pills agree with `allowedChatPlatforms`.
 */
import { PLAN_TIER_LIMITS, chatPlatforms } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { AI_MODULES } from "../../src/components/marketing/landing/ai-modules-data";
import { FLEX_JOBS, TIMED_JOBS, clock } from "../../src/components/marketing/landing/automation-data";
import { TIER_LABEL, chatPillFor, lowestTierKeyFor, pillFor } from "../../src/components/marketing/landing/tier-gates";

const gates = [
  ...AI_MODULES.flatMap((area) => area.lines.flatMap((line) => (line.gate ? [line.gate] : []))),
  ...[...TIMED_JOBS, ...FLEX_JOBS].flatMap((job) => (job.gate ? [job.gate] : []))
];

describe("landing plan pills", () => {
  it("names six areas with three to five lines each", () => {
    expect(AI_MODULES.map((a) => a.area)).toEqual(["Timesheets", "Tickets", "Projects", "Attendance", "HR", "Platform"]);
    for (const area of AI_MODULES) {
      expect(area.lines.length).toBeGreaterThanOrEqual(3);
      expect(area.lines.length).toBeLessThanOrEqual(5);
    }
  });

  it("every gate is a boolean entitlement that some tier really grants", () => {
    expect(gates.length).toBeGreaterThan(0);
    for (const gate of gates) {
      expect(typeof PLAN_TIER_LIMITS.ENTERPRISE[gate], gate).toBe("boolean");
      expect(PLAN_TIER_LIMITS.ENTERPRISE[gate], `${gate} must be on for Enterprise`).toBe(true);
      const tier = lowestTierKeyFor(gate);
      expect(PLAN_TIER_LIMITS[tier][gate], gate).toBe(true);
    }
  });

  it("a pill is printed exactly when Starter does not have the capability, and names the right tier", () => {
    for (const gate of gates) {
      const tier = lowestTierKeyFor(gate);
      const pill = pillFor(gate);
      if (tier === "STARTER") expect(pill).toBeUndefined();
      else expect(pill, gate).toContain(TIER_LABEL[tier]);
    }
    expect(pillFor(undefined)).toBeUndefined();
  });

  it("chat source pills follow allowedChatPlatforms", () => {
    for (const platform of chatPlatforms) {
      const lowest = (["STARTER", "TEAM", "ENTERPRISE"] as const).find((t) => PLAN_TIER_LIMITS[t].allowedChatPlatforms.includes(platform));
      const pill = chatPillFor(platform);
      if (!lowest) expect(pill).toBeUndefined();
      else expect(pill).toContain(TIER_LABEL[lowest]);
    }
  });

  it("timed jobs are in time order, inside one day, and formatted as a clock", () => {
    const times = TIMED_JOBS.map((job) => job.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(times.every((t) => t >= 0 && t < 1440)).toBe(true);
    expect(clock(135)).toBe("02:15");
  });
});
