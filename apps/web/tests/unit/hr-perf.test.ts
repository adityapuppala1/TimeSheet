/** Performance (phase 6) pure rules. Invented data only. */
import { describe, expect, it } from "vitest";
import type { HrPerfGoal } from "@timesheet/shared";
import { currentEntry, gapParts, isStale, periodLabel, perfMenus, serverProblems, weightMessage } from "../../src/lib/hr-perf";

const period = { start: "2027-01-01", end: "2027-06-30" };
const goal = (patch: Partial<HrPerfGoal>): HrPerfGoal => ({ id: "g1", title: "Ship", description: "", category: "", weight: 100, measure: "Live by March", dueOn: "2027-03-31", link: null, ...patch });

describe("hr-perf rules", () => {
  it("shows menus only from the server's access answer", () => {
    expect(perfMenus(undefined)).toEqual({ mine: false, reviews: false, cycles: false });
    expect(perfMenus({ performance: false, advanced: false, mine: true, reviews: false, cycles: false, configure: false, waiting: 0 }).mine).toBe(true);
  });
  it("says what the weight total needs", () => {
    expect(weightMessage([goal({ weight: 80 })], period)).toEqual({ ready: false, text: "Add 20% more" });
    expect(weightMessage([goal({ weight: 100 }), goal({ id: "g2", weight: 10 })], period).text).toBe("Remove 10%");
    expect(weightMessage([goal({ measure: "" })], period)).toEqual({ ready: false, text: "Some goals need more detail" });
    expect(weightMessage([goal({})], period)).toEqual({ ready: true, text: "Ready to send" });
  });
  it("writes a period, marks AI gaps and reads refusals", () => {
    expect(periodLabel("2027-01-01", "2027-06-30")).toBe("January to June 2027");
    expect(gapParts("Publish [how many] guides").filter((p) => p.gap).map((p) => p.text)).toEqual(["[how many]"]);
    expect(isStale({ response: { data: { code: "HR_PERF_CHANGED" } } })).toBe(true);
    expect(isStale({ response: { data: { code: "HR_PERF_INVALID" } } })).toBe(false);
    expect(serverProblems({ response: { data: { problems: [{ path: "strengths", message: "Write." }] } } })).toEqual({ strengths: "Write." });
  });
  it("opens the cycle still being worked on", () => {
    const row = (id: string, status: "OPEN" | "CLOSED") => ({ id, state: "ACTIVE", cycle: { status } }) as never;
    expect(currentEntry([row("a", "CLOSED"), row("b", "OPEN")])).toMatchObject({ id: "b" });
    expect(currentEntry([])).toBeNull();
  });
});
