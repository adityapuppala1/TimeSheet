/**
 * V28 Celebrations page: the pure rules it renders from (lib/celebrations.ts), the confetti's rest
 * state (it must END — an idle page draws nothing), and the nav entry hidden while the setting is off.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { CONFETTI_MS, confettiFrame, makeConfetti } from "../../src/components/attendance/CelebrationConfetti";
import { filterByTab, groupByWeek, heroLine, inDaysLabel, mondayOf, nextUp, occasionLine, weekdayLabel, wishLength } from "../../src/lib/celebrations";

const item = (date: string, kind: "BIRTHDAY" | "ANNIVERSARY" = "BIRTHDAY", years?: number) => ({ date, kind, years, isMe: false });

describe("celebration page rules", () => {
  it("labels a day without a year", () => {
    expect(weekdayLabel("2026-12-11")).toBe("Fri 11 Dec");
    expect(weekdayLabel("2027-01-05")).not.toMatch(/\d{4}/);
  });

  it("counts days across the new year", () => {
    expect(inDaysLabel("2026-12-09", "2026-12-09")).toBe("today");
    expect(inDaysLabel("2026-12-10", "2026-12-09")).toBe("tomorrow");
    expect(inDaysLabel("2027-01-05", "2026-12-28")).toBe("in 8 days");
  });

  it("groups coming up by week, Monday first, across the year end", () => {
    expect(mondayOf("2027-01-03")).toBe("2026-12-28"); // a Sunday belongs to the week before
    const groups = groupByWeek([item("2027-01-05"), item("2026-12-30"), item("2027-01-03"), item("2026-12-15")]);
    expect(groups.map((g) => g.label)).toEqual(["Week of 14 Dec", "Week of 28 Dec", "Week of 4 Jan"]);
    expect(groups[1].items.map((i) => i.date)).toEqual(["2026-12-30", "2027-01-03"]);
  });

  it("filters by tab and finds the next occasion after today", () => {
    const list = [item("2026-12-12", "ANNIVERSARY", 3), item("2026-12-10"), item("2026-12-09")];
    expect(filterByTab(list, "ANNIVERSARY").map((i) => i.date)).toEqual(["2026-12-12"]);
    expect(filterByTab(list, "ALL")).toHaveLength(3);
    expect(nextUp(list, "2026-12-09")?.date).toBe("2026-12-10");
  });

  it("never states an age: birthdays say happy birthday, anniversaries their years of service", () => {
    expect(heroLine(item("2026-12-09"))).toBe("Happy birthday");
    expect(heroLine(item("2026-12-09", "ANNIVERSARY", 1))).toBe("1 year with us today");
    expect(heroLine(item("2026-12-09", "ANNIVERSARY", 10))).toBe("10 years with us today");
    expect(occasionLine(item("2026-12-09", "ANNIVERSARY", 5))).toBe("Work anniversary · 5 years");
    expect(occasionLine(item("2026-12-09"))).toBe("Birthday");
  });

  it("counts wish length in characters, as the server does", () => {
    expect(wishLength("  🎉🎉 ")).toBe(2);
  });
});

describe("confetti", () => {
  it("falls, then ends: done by the time limit, so the render loop rests", () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const pieces = makeConfetti(400, ["red"], 40, random);
    expect(confettiFrame(pieces, 0, 300).done).toBe(false);
    expect(confettiFrame(pieces, 500, 300).positions[0].y).toBeGreaterThan(pieces[0].y);
    expect(confettiFrame(pieces, CONFETTI_MS, 300).done).toBe(true);
    expect(confettiFrame(pieces, CONFETTI_MS * 4, 300).done).toBe(true);
  });
});

describe("the nav entry", () => {
  // Loading the sidebar pulls in most of the app, which can pass the test time limit on a busy machine.
  let sidebar: typeof import("../../src/components/Sidebar");
  beforeAll(async () => {
    sidebar = await import("../../src/components/Sidebar");
  }, 60_000);

  it("is in the People section and hidden while celebrations are off", () => {
    const { nav, isVisible } = sidebar;
    const entry = nav.find((n) => n.to === "/app/celebrations");
    expect(entry).toMatchObject({ label: "Celebrations", section: "People", celebrations: true });
    const user = { role: "EMPLOYEE", permissions: [] };
    expect(isVisible(entry!, user, undefined, true, false, false)).toBe(false);
    expect(isVisible(entry!, user, undefined, true, false, true)).toBe(true);
  });
});
