/**
 * The landing pricing cards print lists computed from PricingDialog's rows (one source). These tests
 * pin the two ways that could go quietly wrong: a short-list label that no longer matches a row (the
 * card would just print fewer lines), and the Enterprise list repeating what Team already has.
 */
import { PLAN_TIER_LIMITS } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { PLAN_COMPARISON_GROUPS } from "../../src/components/marketing/PricingDialog";
import { ENTERPRISE_LEAD, fullGroups, lineFor, PLAN_KEYS, SHORT_LABELS, shortLines } from "../../src/components/marketing/landing/plan-lists";

const labels = new Set(PLAN_COMPARISON_GROUPS.flatMap((group) => group.rows.map((row) => row.label)));

describe("landing plan lists", () => {
  it("every short-list label is a real PricingDialog row", () => {
    for (const plan of PLAN_KEYS) {
      for (const label of SHORT_LABELS[plan]) expect(labels.has(label), `${plan}: "${label}"`).toBe(true);
    }
  });

  it("each plan's short list has five or six lines, all on for that plan", () => {
    for (const plan of PLAN_KEYS) {
      const lines = shortLines(plan);
      expect(lines.length).toBeGreaterThanOrEqual(5);
      expect(lines.length).toBeLessThanOrEqual(6);
      const rows = PLAN_COMPARISON_GROUPS.flatMap((group) => group.rows);
      for (const line of lines.filter((l) => l !== ENTERPRISE_LEAD)) {
        const row = rows.find((r) => line === lineFor(r, plan) || line.endsWith(`: ${lineFor(r, plan)}`));
        expect(row, `${plan}: "${line}" maps to a row`).toBeDefined();
        expect(Boolean(row![plan]), `${plan}: "${line}" is on`).toBe(true);
      }
    }
  });

  it("prints limits from the shared constant", () => {
    expect(shortLines("starter")[0]).toBe(`Active users: Up to ${PLAN_TIER_LIMITS.STARTER.seatLimit}`);
    expect(shortLines("team")[0]).toBe("Active users: Unlimited");
  });

  it("a row that needs its group is printed with it, and Enterprise leads with Team", () => {
    expect(shortLines("team")).toContain("AI: Your provider, your key");
    expect(shortLines("team")).not.toContain("Your provider, your key");
    expect(shortLines("enterprise")[0]).toBe(ENTERPRISE_LEAD);
    expect(ENTERPRISE_LEAD).toBe("Everything in Team");
  });

  it("Enterprise lists only what it adds over Team", () => {
    const team = new Set(fullGroups("team").flatMap((group) => group.lines));
    const enterprise = fullGroups("enterprise").flatMap((group) => group.lines);
    expect(enterprise.length).toBeGreaterThan(0);
    for (const line of enterprise) expect(team.has(line), line).toBe(false);
  });

  it("a plan never lists a row it does not include", () => {
    const starter = fullGroups("starter").flatMap((group) => group.lines).join("\n");
    expect(starter).not.toMatch(/Leave management|Payroll hand-off|Your provider, your key/);
  });
});
