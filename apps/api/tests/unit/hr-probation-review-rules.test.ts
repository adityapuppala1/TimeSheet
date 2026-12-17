/**
 * HRMS phase 5, Task 4: the probation review schedule and its states (services/hr-probation/review-rules.ts;
 * plan 5 D2, D15; Review Focus 3). Pure: no database, no clock.
 */
import { describe, expect, it } from "vitest";
import {
  hrProbationCheckpointState,
  hrProbationDayLabel,
  hrProbationDaysToDue,
  hrProbationSchedule
} from "../../src/services/hr-probation/review-rules.js";

const CHECKPOINTS = [30, 60, 90] as const;
const on = (joinDate: string | null, endDate: string | null, over: { confirmed?: boolean; settled?: boolean } = {}) => ({
  joinDate,
  endDate,
  confirmed: over.confirmed ?? false,
  settled: over.settled ?? false
});

describe("hrProbationSchedule (D2)", () => {
  it("31 Jan + 3 months with [30, 60, 90]: 2 Mar, 1 Apr and the final on 30 Apr (Review Focus 3)", () => {
    expect(hrProbationSchedule(on("2027-01-31", "2027-04-30"), CHECKPOINTS)).toEqual([
      { checkpointDays: 30, dueOn: "2027-03-02", final: false },
      { checkpointDays: 60, dueOn: "2027-04-01", final: false },
      { checkpointDays: 89, dueOn: "2027-04-30", final: true }
    ]);
  });

  it("6 months with [30, 60, 90]: days 30 and 60, and the final at the end", () => {
    const schedule = hrProbationSchedule(on("2027-01-01", "2027-06-30"), CHECKPOINTS);
    expect(schedule.map((r) => [r.checkpointDays, r.dueOn, r.final])).toEqual([
      [30, "2027-01-31", false],
      [60, "2027-03-02", false],
      [180, "2027-06-30", true]
    ]);
  });

  it("an interim within 7 days of the end merges into the final review", () => {
    // Day 60 is 2027-03-02; an end on 2027-03-09 puts it exactly 7 days before: merged.
    expect(hrProbationSchedule(on("2027-01-01", "2027-03-09"), CHECKPOINTS).map((r) => r.checkpointDays)).toEqual([30, 67]);
    // One day later it is 8 days before the end: kept.
    expect(hrProbationSchedule(on("2027-01-01", "2027-03-10"), CHECKPOINTS).map((r) => r.checkpointDays)).toEqual([30, 60, 68]);
    // A very short probation: only the final review.
    expect(hrProbationSchedule(on("2027-01-01", "2027-01-20"), CHECKPOINTS)).toEqual([{ checkpointDays: 19, dueOn: "2027-01-20", final: true }]);
  });

  it("after an extension the final review moves to the new end and the interims stay", () => {
    const before = hrProbationSchedule(on("2027-01-31", "2027-04-30"), CHECKPOINTS);
    const after = hrProbationSchedule(on("2027-01-31", "2027-06-30"), CHECKPOINTS);
    expect(after.filter((r) => !r.final)).toEqual(before.filter((r) => !r.final));
    expect(after.at(-1)).toEqual({ checkpointDays: 150, dueOn: "2027-06-30", final: true });
    expect(before.at(-1)!.checkpointDays).not.toBe(after.at(-1)!.checkpointDays);
  });

  it("no join date, an end on or before the join date, confirmed or settled: no schedule", () => {
    expect(hrProbationSchedule(on(null, "2027-04-30"), CHECKPOINTS)).toEqual([]);
    expect(hrProbationSchedule(on("2027-01-31", null), CHECKPOINTS)).toEqual([]);
    expect(hrProbationSchedule(on("2027-01-31", "2027-01-31"), CHECKPOINTS)).toEqual([]);
    expect(hrProbationSchedule(on("2027-01-31", "2027-01-01"), CHECKPOINTS)).toEqual([]);
    expect(hrProbationSchedule(on("2027-01-31", "2027-04-30", { confirmed: true }), CHECKPOINTS)).toEqual([]);
    expect(hrProbationSchedule(on("2027-01-31", "2027-04-30", { settled: true }), CHECKPOINTS)).toEqual([]);
  });

  it("a final review past the 3650-day checkpoint limit is not scheduled (an explicit end long after an old join date)", () => {
    // 2017-01-01 to 2027-01-02 is 3653 days: the final is dropped, the interims stay.
    expect(hrProbationSchedule(on("2017-01-01", "2027-01-02"), CHECKPOINTS).map((r) => r.checkpointDays)).toEqual([30, 60]);
    // Exactly 3650 days is still a checkpoint.
    expect(hrProbationSchedule(on("2017-01-01", "2026-12-30"), CHECKPOINTS).at(-1)).toEqual({ checkpointDays: 3650, dueOn: "2026-12-30", final: true });
  });

  it("one configured checkpoint is the final review alone; unsorted or repeated checkpoints are read in order", () => {
    expect(hrProbationSchedule(on("2027-01-31", "2027-04-30"), [90])).toEqual([{ checkpointDays: 89, dueOn: "2027-04-30", final: true }]);
    expect(hrProbationSchedule(on("2027-01-31", "2027-04-30"), [60, 30, 60, 90]).map((r) => r.checkpointDays)).toEqual([30, 60, 89]);
  });
});

describe("hrProbationCheckpointState (D2)", () => {
  it("states: upcoming, open from 7 days before, overdue after, missed only for an interim more than 30 days past; the final never goes missed", () => {
    const interim = { dueOn: "2027-04-01", final: false };
    const final = { dueOn: "2027-04-01", final: true };
    expect(hrProbationCheckpointState(interim, "2027-03-24", false)).toBe("upcoming");
    expect(hrProbationCheckpointState(interim, "2027-03-25", false)).toBe("open");
    expect(hrProbationCheckpointState(interim, "2027-04-01", false)).toBe("open");
    expect(hrProbationCheckpointState(interim, "2027-04-02", false)).toBe("overdue");
    expect(hrProbationCheckpointState(interim, "2027-05-01", false)).toBe("overdue"); // 30 days past
    expect(hrProbationCheckpointState(interim, "2027-05-02", false)).toBe("missed"); // 31 days past
    expect(hrProbationCheckpointState(final, "2027-05-02", false)).toBe("overdue");
    expect(hrProbationCheckpointState(final, "2028-05-02", false)).toBe("overdue");
    for (const today of ["2027-01-01", "2027-04-01", "2027-09-01"]) {
      expect(hrProbationCheckpointState(interim, today, true)).toBe("submitted");
    }
  });

  it("85 days into probation: the 30-day review is missed, the 60-day overdue, the final open (Review Focus 3)", () => {
    const schedule = hrProbationSchedule(on("2027-01-31", "2027-04-30"), CHECKPOINTS);
    const today = "2027-04-26"; // day 85
    expect(schedule.map((r) => hrProbationCheckpointState(r, today, false))).toEqual(["missed", "overdue", "open"]);
  });
});

describe("hrProbationDaysToDue and the day label", () => {
  it("hrProbationDaysToDue across a month end and a year end", () => {
    expect(hrProbationDaysToDue("2027-03-01", "2027-02-27")).toBe(2);
    expect(hrProbationDaysToDue("2028-03-01", "2028-02-27")).toBe(3); // a leap year
    expect(hrProbationDaysToDue("2027-01-02", "2026-12-30")).toBe(3);
    expect(hrProbationDaysToDue("2026-12-30", "2027-01-02")).toBe(-3);
    expect(hrProbationDaysToDue("2027-04-01", "2027-04-01")).toBe(0);
  });

  it("hrProbationDayLabel is d MMM yyyy", () => {
    expect(hrProbationDayLabel("2027-04-01")).toBe("1 Apr 2027");
    expect(hrProbationDayLabel("2026-12-31")).toBe("31 Dec 2026");
  });
});
