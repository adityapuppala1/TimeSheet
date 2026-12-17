import { describe, expect, it } from "vitest";
import { inFixedOrder, sortRanked, topNWithOther } from "../../src/lib/ranked-bars";

const items = (...pairs: Array<[string, number]>) => pairs.map(([label, value]) => ({ label, value }));

describe("ranked-bars", () => {
  it("sorts biggest first and breaks ties alphabetically", () => {
    expect(sortRanked(items(["b", 2], ["a", 2], ["c", 5])).map((i) => i.label)).toEqual(["c", "a", "b"]);
  });

  it("drops non-finite values", () => {
    expect(sortRanked(items(["a", Number.NaN], ["b", 1]))).toEqual(items(["b", 1]));
  });

  it("keeps the top N then folds the rest into one Other bar", () => {
    const data = items(...Array.from({ length: 14 }, (_, i): [string, number] => [`P${i}`, 14 - i]));
    const r = topNWithOther(data, 10, "project");
    expect(r.bars).toHaveLength(11);
    expect(r.bars[10]).toEqual({ label: "Other (4 projects)", value: 4 + 3 + 2 + 1 });
    expect(r.otherCount).toBe(4);
    expect(r.all).toHaveLength(14);
    expect(r.total).toBe(105 - 0);
  });

  it("does not create an Other bucket that would hide a single item", () => {
    const r = topNWithOther(items(["a", 3], ["b", 2], ["c", 1]), 2);
    expect(r.bars.map((b) => b.label)).toEqual(["a", "b", "c"]);
    expect(r.otherCount).toBe(0);
  });

  it("handles empty input", () => {
    expect(topNWithOther([], 10)).toEqual({ bars: [], all: [], otherCount: 0, total: 0 });
  });

  it("forces a fixed order and keeps zero rows", () => {
    const r = inFixedOrder(items(["LOW", 4], ["CRITICAL", 1]), ["CRITICAL", "HIGH", "MEDIUM", "LOW"]);
    expect(r).toEqual(items(["CRITICAL", 1], ["HIGH", 0], ["MEDIUM", 0], ["LOW", 4]));
  });
});

import { teamStatusTotals } from "../../src/components/AttendanceLeaveSummary";

describe("teamStatusTotals", () => {
  it("sums present, leave, absent and holiday days across people", () => {
    const people = [
      { summary: { presentDays: 5, absentDays: 1, holidays: 2, leaveDays: { AL: 1, SL: 0.5 } } },
      { summary: { presentDays: 4, absentDays: 0, holidays: 2, leaveDays: {} } }
    ] as never;
    expect(teamStatusTotals(people)).toEqual({ present: 9, leave: 1.5, absent: 1, holiday: 4 });
  });
});

import { downloadText } from "../../src/lib/csv-export";

describe("downloadText bom option", () => {
  it("prefixes a UTF-8 BOM only when asked", async () => {
    const blobs: Blob[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => (blobs.push(b), "blob:x");
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    downloadText("a.csv", "Zoë", undefined, { bom: true });
    downloadText("b.csv", "Zoë");
    const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
    expect((await bytes(blobs[0])).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    expect((await bytes(blobs[1])).slice(0, 3)).not.toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
  });
});
