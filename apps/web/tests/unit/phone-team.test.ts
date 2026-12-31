import { describe, expect, it } from "vitest";
import { groupOf } from "../../src/components/phone/team/PhoneTeam";
import { bookingsWithoutRow, loadBar, overLine } from "../../src/components/phone/team/PhoneWorkload";
import { BULK_LIMIT, NOT_CHECKED, choices, markLabels, nothingFlagged, reviewMarks, stillShown } from "../../src/lib/review-marks";

const signal = { label: "No linked ticket" };

describe("reviewMarks", () => {
  it("is clean only when the checks answered with nothing", () => {
    expect(nothingFlagged(reviewMarks({ reviewSignals: [] }))).toBe(true);
    expect(nothingFlagged(reviewMarks({ reviewSignals: [signal] }))).toBe(false);
    expect(nothingFlagged(reviewMarks({ reviewSignals: null }))).toBe(false);
    expect(nothingFlagged(reviewMarks({}))).toBe(false);
  });
  it("says in words that the checks did not answer", () => {
    expect(markLabels(reviewMarks({ reviewSignals: null }))).toEqual([NOT_CHECKED]);
    expect(markLabels(reviewMarks({ reviewSignals: [] }))).toEqual([]);
  });
  it("flags a missing face check only for a person it applies to", () => {
    expect(reviewMarks({ reviewSignals: [], identityVerificationApplies: true, identityVerified: false }).flags).toEqual(["Unverified"]);
    expect(reviewMarks({ reviewSignals: [], identityVerificationApplies: true, identityVerified: true }).flags).toEqual([]);
    expect(reviewMarks({ reviewSignals: [], identityVerificationApplies: false, identityVerified: false }).flags).toEqual([]);
    expect(markLabels(reviewMarks({ reviewSignals: null, identityVerificationApplies: true }))).toEqual(["Unverified", NOT_CHECKED]);
  });
});

describe("choices", () => {
  const entry = (id: string, reviewSignals: { label: string }[] | null) => ({ id, marks: reviewMarks({ reviewSignals }) });
  it("offers the unknown and the flagged only under all", () => {
    expect(choices([entry("a", []), entry("b", null), entry("c", [signal]), entry("d", [])])).toEqual({ all: ["a", "b", "c", "d"], unflagged: ["a", "d"] });
  });
  it("never takes more than one bulk decision accepts", () => {
    const many = Array.from({ length: BULK_LIMIT + 20 }, (_, i) => entry(`t${i}`, []));
    expect(choices(many).all).toHaveLength(BULK_LIMIT);
    expect(choices(many).unflagged).toHaveLength(BULK_LIMIT);
  });
  it("drops from the choice what left the list", () => {
    expect([...stillShown(new Set(["a", "gone"]), ["a", "b"])]).toEqual(["a"]);
  });
});

describe("groupOf", () => {
  const row = (over: object) => ({ status: "PRESENT", late: false, punch: { punchInAt: "2026-12-31T04:00:00Z" }, ...over }) as never;
  it("keeps apart who works and who punched out", () => {
    expect(groupOf(row({}))).toBe("working");
    expect(groupOf(row({ punch: { punchInAt: "2026-12-31T04:00:00Z", punchOutAt: "2026-12-31T12:00:00Z" } }))).toBe("done");
    expect(groupOf(row({ late: true }))).toBe("late");
    expect(groupOf(row({ status: "LEAVE", punch: null }))).toBe("away");
  });
});

describe("workload words and leftovers", () => {
  it("names the week when it is not this one", () => {
    expect(overLine(["Dev Patel"], "in the week of 12 Jan")).toBe("Dev Patel is over capacity in the week of 12 Jan.");
    expect(overLine(["A", "B"], "this week")).toBe("2 people are over capacity this week.");
  });
  it("finds the bookings no row of the board leads to", () => {
    const bookings = [{ id: "1", userId: "in" }, { id: "2", userId: "out" }] as never;
    const board = { rows: [{ person: { id: "in" } }] } as never;
    expect(bookingsWithoutRow(bookings, board).map((b) => b.id)).toEqual(["2"]);
    expect(bookingsWithoutRow(bookings, undefined)).toHaveLength(2);
  });
});

describe("loadBar", () => {
  it("fills up to capacity and marks it at the end", () => {
    expect(loadBar(20, 40)).toEqual({ planned: 50, over: 0, mark: 100 });
  });
  it("draws what is over capacity after the mark", () => {
    expect(loadBar(50, 40)).toEqual({ planned: 80, over: 20, mark: 80 });
  });
  it("stands for a week with no capacity and nothing booked", () => {
    expect(loadBar(0, 0)).toEqual({ planned: 0, over: 0, mark: 0 });
  });
});
