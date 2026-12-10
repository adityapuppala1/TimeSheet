/** The Celebrations calendar's month grid, day split, agenda and keyboard moves (lib/celebration-calendar.ts). */
import { describe, expect, it } from "vitest";
import { buildAgenda, buildCelebrationMonth, dayCounts, filterPeople, firstName, groupDay, splitStack, monthInWindow, moveDay, sortDay, stepMonth } from "../../src/lib/celebration-calendar";

const bday = (date: string, name: string) => ({ date, kind: "BIRTHDAY" as const, name });
const ann = (date: string, name: string, years: number) => ({ date, kind: "ANNIVERSARY" as const, name, years });

describe("buildCelebrationMonth", () => {
  it("builds Monday-first weeks of seven, padding with neighbouring days that carry nobody", () => {
    // December 2026 starts on a Tuesday and ends on a Thursday.
    const weeks = buildCelebrationMonth("2026-12", "2026-12-10", [bday("2026-12-01", "A"), bday("2026-12-31", "Z"), bday("2026-11-30", "Pad")]);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0][0]).toMatchObject({ date: "2026-11-30", inMonth: false, items: [] });
    expect(weeks[0][1]).toMatchObject({ date: "2026-12-01", inMonth: true });
    expect(weeks[0][1].items.map((i) => i.name)).toEqual(["A"]);
    const last = weeks[weeks.length - 1];
    expect(last[3]).toMatchObject({ date: "2026-12-31", inMonth: true });
    expect(last[3].items.map((i) => i.name)).toEqual(["Z"]);
    expect(last[4]).toMatchObject({ date: "2027-01-01", inMonth: false, items: [] });
    expect(weeks.flat().filter((c) => c.isToday).map((c) => c.date)).toEqual(["2026-12-10"]);
  });

  it("covers a month starting on Monday (no leading pad) and a February of 28 days in exactly four weeks", () => {
    const weeks = buildCelebrationMonth("2027-02", "2027-01-01", []);
    expect(weeks).toHaveLength(4);
    expect(weeks[0][0].date).toBe("2027-02-01");
    expect(weeks[3][6].date).toBe("2027-02-28");
  });

  it("handles a 29 February in a leap year and January after December", () => {
    const leap = buildCelebrationMonth("2028-02", "2028-02-01", [bday("2028-02-29", "Leap")]);
    expect(leap.flat().find((c) => c.date === "2028-02-29")?.items).toHaveLength(1);
    const jan = buildCelebrationMonth("2027-01", "2026-12-10", [bday("2027-01-01", "NY")]);
    expect(jan.flat().find((c) => c.date === "2027-01-01")?.items).toHaveLength(1);
    expect(jan.flat().some((c) => c.isToday)).toBe(false);
  });

  it("orders a day: birthdays, then longest service, then name", () => {
    const day = sortDay([ann("d", "Zed", 2), bday("d", "Bo"), ann("d", "Amy", 5), bday("d", "Al"), ann("d", "Cy", 5)]);
    expect(day.map((i) => i.name)).toEqual(["Al", "Bo", "Amy", "Cy", "Zed"]);
  });
});

describe("the avatar stack", () => {
  const nums = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  it("shows up to five avatars, then four and a +N bubble that takes the last slot", () => {
    expect(splitStack(nums(2))).toEqual({ shown: [1, 2], hidden: [] });
    expect(splitStack(nums(5)).hidden).toEqual([]);
    expect(splitStack(nums(6))).toEqual({ shown: [1, 2, 3, 4], hidden: [5, 6] });
    const big = splitStack(nums(23));
    expect(big.shown).toHaveLength(4);
    expect(big.hidden).toHaveLength(19);
  });
  it("groups a day into birthdays and anniversaries and words the counts", () => {
    const day = [bday("d", "A"), ann("d", "B", 5), bday("d", "C"), bday("d", "D")];
    const g = groupDay(day);
    expect(g.birthdays.map((i) => i.name)).toEqual(["A", "C", "D"]);
    expect(g.anniversaries.map((i) => i.name)).toEqual(["B"]);
    expect(dayCounts(day)).toBe("3 birthdays · 1 anniversary");
    expect(dayCounts([ann("d", "B", 1)])).toBe("1 anniversary");
    expect(dayCounts([bday("d", "A")])).toBe("1 birthday");
  });
  it("filters a long list by name or job title", () => {
    const people = [
      { name: "Asha Rao", designation: "QA Engineer" },
      { name: "Ben Cole", designation: "Designer" },
      { name: "Chen Wu", designation: null }
    ];
    expect(filterPeople(people, "  ")).toHaveLength(3);
    expect(filterPeople(people, "ASHA").map((p) => p.name)).toEqual(["Asha Rao"]);
    expect(filterPeople(people, "engineer").map((p) => p.name)).toEqual(["Asha Rao"]);
    expect(filterPeople(people, "zzz")).toEqual([]);
  });
});

describe("buildAgenda", () => {
  it("lists only days of the month that have someone, in date order", () => {
    const agenda = buildAgenda("2026-12", [bday("2026-12-20", "B"), bday("2026-12-03", "A"), ann("2026-12-20", "C", 3), bday("2027-01-01", "Outside")]);
    expect(agenda.map((d) => d.date)).toEqual(["2026-12-03", "2026-12-20"]);
    expect(agenda[1].items.map((i) => i.name)).toEqual(["B", "C"]);
    expect(buildAgenda("2026-12", [])).toEqual([]);
  });
});

describe("the browsing window", () => {
  it("allows 12 months either way and stops there", () => {
    expect(monthInWindow("2027-12", "2026-12-10")).toBe(true);
    expect(monthInWindow("2028-01", "2026-12-10")).toBe(false);
    expect(monthInWindow("2025-12", "2026-12-10")).toBe(true);
    expect(monthInWindow("2025-11", "2026-12-10")).toBe(false);
    expect(stepMonth("2026-12", 1, "2026-12-10")).toBe("2027-01");
    expect(stepMonth("2027-12", 1, "2026-12-10")).toBe("2027-12");
    expect(stepMonth("2025-12", -1, "2026-12-10")).toBe("2025-12");
  });
});

describe("keyboard and names", () => {
  it("moves a focused day by arrow keys inside the month only", () => {
    expect(moveDay("2026-12-10", "ArrowRight", "2026-12")).toBe("2026-12-11");
    expect(moveDay("2026-12-10", "ArrowUp", "2026-12")).toBe("2026-12-03");
    expect(moveDay("2026-12-31", "ArrowRight", "2026-12")).toBeNull();
    expect(moveDay("2026-12-03", "ArrowUp", "2026-12")).toBeNull();
    expect(moveDay("2026-12-10", "Home", "2026-12")).toBe("2026-12-07");
    expect(moveDay("2026-12-10", "End", "2026-12")).toBe("2026-12-13");
    expect(moveDay("2026-12-10", "x", "2026-12")).toBeNull();
  });
  it("shows a first name", () => {
    expect(firstName("Asha Rao")).toBe("Asha");
    expect(firstName("  Cher ")).toBe("Cher");
  });
});
