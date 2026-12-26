/** Programme phase 9, insights without a database: periods, mail slots, small groups under subtraction, CSV, and who reads ReportSubscription. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hrHalfYearMonths, hrLastFullHalf, hrPerfSpread, hrReportFiltersSchema, hrReportKeys, hrReportPeriodOf, hrReportUnknownFilters, HR_REPORTS, type HrReportView } from "@timesheet/shared";
import { hourUtcOf, isSlot, localHourOf, localMomentOf, momentsOf, sentLately } from "../../src/services/hr-insights/delivery-rows.js";
import { headcountAt, joinedIn, leftIn, monthsOf, type InsightPerson } from "../../src/services/hr-insights/people.js";
import { reportCsv } from "../../src/services/hr-insights/reports/reports.service.js";
import { inTurns, rangeText } from "../../src/services/hr-insights/viewer.js";
import { groupsOf, groupsOfHalves } from "../../src/services/hr-exit-work/numbers-rules.js";

describe("periods", () => {
  it("are whole months, quarters and years at every edge", () => {
    expect(hrReportPeriodOf("LAST_MONTH", "2027-01-31")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(hrReportPeriodOf("LAST_QUARTER", "2027-01-01")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(hrReportPeriodOf("THIS_MONTH", "2028-02-29")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(hrReportPeriodOf("LAST_12_MONTHS", "2026-12-26")).toEqual({ from: "2026-01-01", to: "2026-12-26" });
    expect(hrReportPeriodOf("LAST_90_DAYS", "2026-03-01").from).toBe("2025-12-02");
  });
  it("offer a half year only once it is over", () => {
    expect([hrLastFullHalf("2026-06-30"), hrLastFullHalf("2026-07-01"), hrLastFullHalf("2026-12-31"), hrLastFullHalf("2027-01-01")]).toEqual(["2025-H2", "2026-H1", "2026-H1", "2026-H2"]);
    expect(hrHalfYearMonths("2026-H1")).toEqual({ from: "2025-07", to: "2026-06" });
  });
  it("read in words, and stop at today month by month", () => {
    expect(rangeText("2026-01-01", "2026-12-31")).toBe("1 January to 31 December 2026");
    expect(rangeText("2025-07-01", "2026-06-30")).toBe("1 July 2025 to 30 June 2026");
    expect(monthsOf("2026-11-15", "2027-01-31", "2026-12-26").map((m) => [m.from, m.to])).toEqual([["2026-11-15", "2026-11-30"], ["2026-12-01", "2026-12-31"]]);
  });
});

describe("who worked here", () => {
  const person = (over: Partial<InsightPerson>): InsightPerson => ({ active: true, joined: "2026-01-10", left: null, leaving: null, department: null, siteId: null, employmentType: null, ...over });
  const people = [person({}), person({ joined: null }), person({ active: false, left: "2026-06-30", leaving: "2026-06-30" }), person({ active: false, left: "UNKNOWN" })];
  it("counts the last day as a day of work, and nobody without a date on a past day", () => {
    expect(["2026-01-09", "2026-01-10", "2026-06-30", "2026-07-01", "2026-12-26"].map((d) => headcountAt(people, d, "2026-12-26"))).toEqual([0, 2, 2, 1, 2]);
    expect([joinedIn(people, "2026-01-01", "2026-01-31", "2026-12-26"), leftIn(people, "2026-06-30", "2026-06-30")]).toEqual([3, 1]);
  });
});

describe("filters", () => {
  it("refuse every filter and grouping that a report does not take", () => {
    for (const key of hrReportKeys) {
      const all = hrReportFiltersSchema.parse({ period: "LAST_YEAR", departmentId: "d", siteId: "s", employmentType: "INTERN", jobId: "j", cycleId: "c", half: "2025-H2" });
      const refused = hrReportUnknownFilters(key, all);
      expect(Object.keys(all).filter((name) => !refused.includes(name)).sort(), key).toEqual([...HR_REPORTS[key].filters].sort());
    }
    expect(hrReportUnknownFilters("ATTRITION", { by: "MONTH" })).toEqual(["by"]);
    expect(hrReportUnknownFilters("RATINGS", { departmentId: "d" })).toEqual(["departmentId"]);
  });
  it("refuse a repeated value, half a period and three years", () => {
    for (const bad of [{ departmentId: ["a", "b"] }, { period: "CUSTOM", from: "2026-01-01" }, { period: "CUSTOM", from: "2024-01-01", to: "2026-12-31" }, { period: "CUSTOM", from: "2026-02-30", to: "2026-03-01" }]) expect(hrReportFiltersSchema.safeParse(bad).success).toBe(false);
  });
});

describe("the time of a mail", () => {
  const at = (iso: string) => new Date(iso);
  it("is the workspace's own hour and day", () => {
    // 08:35 on Monday 28 December in Kolkata.
    expect(localMomentOf(at("2026-12-28T03:05:00Z"), "Asia/Kolkata")).toEqual({ hour: 8, weekday: 1, day: 28 });
    // Still Sunday in UTC, Monday there.
    expect(localMomentOf(at("2026-12-27T20:05:00Z"), "Asia/Kolkata")).toEqual({ hour: 1, weekday: 1, day: 28 });
    expect(localMomentOf(at("2026-12-28T00:05:00Z"), "UTC").hour).toBe(0);
  });
  it("goes from local to UTC and back for every hour, also half an hour off", () => {
    const now = at("2026-12-26T12:00:00Z");
    for (const zone of ["UTC", "Asia/Kolkata", "Asia/Kathmandu", "America/New_York"]) for (let hour = 0; hour < 24; hour += 1) expect(localHourOf(hourUtcOf(hour, now, zone), now, zone), `${zone} ${hour}`).toBe(hour);
  });
  it("stands for the hour a clock change skips too, on its own day, and never for more", () => {
    const [ny, chile] = ["America/New_York", "America/Santiago"];
    const hours = (when: string, zone: string) => momentsOf(at(when), zone).map((m) => m.hour);
    // 14 March 2027: from 1:59 to 3:00.
    expect([hours("2027-03-14T06:05:00Z", ny), hours("2027-03-14T07:05:00Z", ny), hours("2027-03-14T08:05:00Z", ny)]).toEqual([[1], [2, 3], [4]]);
    // 1 November 2026: 1:00 comes twice, and sentLately keeps it at one mail.
    expect([hours("2026-11-01T05:05:00Z", ny), hours("2026-11-01T06:05:00Z", ny)]).toEqual([[1], [1]]);
    // 6 September 2026: midnight itself is skipped, and belongs to the new day.
    expect(momentsOf(at("2026-09-06T04:05:00Z"), chile)).toEqual([{ hour: 0, weekday: 0, day: 6 }, { hour: 1, weekday: 0, day: 6 }]);
  });
  it("is due once: this hour, this weekday, this day of the month", () => {
    const monday8 = { hour: 8, weekday: 1, day: 28 };
    expect(isSlot({ cadence: "DAILY", dayOfWeek: null, dayOfMonth: null, hour: 8 }, monday8)).toBe(true);
    expect(isSlot({ cadence: "DAILY", dayOfWeek: null, dayOfMonth: null, hour: 9 }, monday8)).toBe(false);
    expect(isSlot({ cadence: "WEEKLY", dayOfWeek: 2, dayOfMonth: null, hour: 8 }, monday8)).toBe(false);
    expect(isSlot({ cadence: "MONTHLY", dayOfWeek: null, dayOfMonth: 28, hour: 8 }, monday8)).toBe(true);
    const now = at("2026-12-28T03:05:00Z");
    expect([sentLately("DAILY", at("2026-12-28T03:05:00Z"), now), sentLately("DAILY", at("2026-12-27T03:05:00Z"), now), sentLately("WEEKLY", at("2026-12-21T03:05:00Z"), now)]).toEqual([true, false, false]);
  });
});

describe("the cards of the dashboard", () => {
  it("load two at a time, and one that fails gives its place back", async () => {
    const turn = inTurns(2);
    let [now, most] = [0, 0];
    const work = (fails: boolean) => async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 1));
      now -= 1;
      if (fails) throw new Error("no");
      return "done";
    };
    const results = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => turn(work(i % 3 === 0))));
    expect(most).toBe(2);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(6);
  });
});

describe("the file", () => {
  it("cannot start a formula, and holds what the page shows", () => {
    const view = { columns: [{ key: "a", label: "Department", kind: "TEXT" }, { key: "b", label: "People", kind: "NUMBER" }], rows: [{ kind: "ROW", cells: ['=HYPERLINK("http://x")', 5], link: null }, { kind: "ROW", cells: ["@cmd, one", null], link: null }] } as unknown as HrReportView;
    const lines = reportCsv(view).split("\r\n");
    expect(lines[0]).toBe("\uFEFFDepartment,People");
    expect(lines[1]).toMatch(/^"?'=HYPERLINK/);
    expect(lines[2]).toBe("\"'@cmd, one\",");
  });
});

/**
 * Every figure somebody can see, as the set of answers it counts (reason and half year). Any sum or difference of up to four of them that
 * is itself a set of answers must not be one to four people of some, but not all, reasons.
 */
describe("small groups cannot be worked out", () => {
  const REASONS = ["PAY", "MANAGER", "MOVE", "STUDY"];
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  type Seen = { cells: number[] };
  function windowFigures(halves: string[][], first: number): Seen[] {
    const pair = [halves[first], halves[first + 1]];
    const shown = groupsOfHalves(pair);
    if (shown.hidden) return [];
    const cell = (reason: string, half: number) => half * REASONS.length + REASONS.indexOf(reason);
    const count = (reason: string, half: number) => halves[half].filter((r) => r === reason).length;
    const empty = () => new Array<number>(halves.length * REASONS.length).fill(0);
    const total = empty();
    for (const half of [first, first + 1]) for (const r of REASONS) total[cell(r, half)] = count(r, half);
    const rest = [...total];
    const out: Seen[] = [{ cells: total }];
    for (const item of shown.items) {
      const cells = empty();
      for (const half of [first, first + 1]) if (groupsOf(halves[half]).items.some((i) => i.name === item.name)) cells[cell(item.name, half)] = count(item.name, half);
      expect(cells.reduce((a, b) => a + b, 0)).toBe(item.count);
      cells.forEach((n, i) => (rest[i] -= n));
      out.push({ cells });
    }
    expect(rest.reduce((a, b) => a + b, 0)).toBe(shown.others ?? 0);
    if (shown.others !== null) out.push({ cells: rest });
    return out;
  }
  function smallGroupOf(cells: readonly number[], truth: readonly number[]): boolean {
    if (cells.some((n, i) => n !== 0 && n !== truth[i])) return false;
    const people = cells.reduce((a, b) => a + b, 0);
    const reasons = new Set(cells.flatMap((n, i) => (n > 0 ? [i % REASONS.length] : [])));
    const everyone = truth.every((n, i) => n === 0 || cells[i] === n || !cells.some((c, j) => c > 0 && Math.floor(j / REASONS.length) === Math.floor(i / REASONS.length)));
    return people > 0 && people < 5 && reasons.size > 0 && !everyone;
  }
  function derivable(figures: readonly Seen[], truth: readonly number[]): boolean {
    const step = (from: number, left: number, sum: number[]): boolean => {
      if (smallGroupOf(sum, truth)) return true;
      if (left === 0) return false;
      for (let i = from; i < figures.length; i += 1) for (const sign of [1, -1]) if (step(i + 1, left - 1, sum.map((n, c) => n + sign * figures[i].cells[c]))) return true;
      return false;
    };
    return step(0, 4, truth.map(() => 0));
  }
  it("from any two windows of leavers that share a half year", () => {
    for (let run = 0; run < 120; run += 1) {
      const halves = [0, 1, 2, 3].map(() => REASONS.flatMap((r) => new Array<string>([0, 1, 3, 5, 6, 9][random(6)]).fill(r)));
      const truth = halves.flatMap((h) => REASONS.map((r) => h.filter((x) => x === r).length));
      const figures = [0, 1, 2].flatMap((first) => windowFigures(halves, first));
      expect(derivable(figures, truth), JSON.stringify(truth)).toBe(false);
    }
  });
  it("and would be, if each window were hidden only as a whole (the test can fail)", () => {
    // Three moved in the first half and three in the second: six together, three when the next window is taken away.
    const both = groupsOf([...new Array<string>(3).fill("MOVE"), ...new Array<string>(3).fill("MOVE"), ...new Array<string>(9).fill("PAY")]);
    expect(both.items).toContainEqual({ name: "MOVE", count: 6 });
    expect(groupsOfHalves([[...new Array<string>(3).fill("MOVE"), ...new Array<string>(9).fill("PAY")], new Array<string>(3).fill("MOVE")]).items).not.toContainEqual(expect.objectContaining({ name: "MOVE" }));
  });
  it("from the rating spread of a cycle", () => {
    for (let run = 0; run < 300; run += 1) {
      const groups = Array.from({ length: 2 + random(4) }, (_, i) => ({ name: `D${i}`, counts: [random(4), random(4), random(3)] }));
      const people = (counts: readonly number[]) => counts.reduce((a, b) => a + b, 0);
      const spread = hrPerfSpread(["a", "b", "c"], groups);
      const small = groups.filter((g) => people(g.counts) > 0 && people(g.counts) < 5);
      const pooled = small.reduce((n, g) => n + people(g.counts), 0);
      expect(spread.groups.every((g) => people(g.counts) >= 5)).toBe(true);
      if (spread.total !== null) {
        const rest = people(spread.total) - spread.groups.reduce((n, g) => n + people(g.counts), 0);
        expect(rest).toBe(pooled);
        expect(rest === 0 || rest >= 5).toBe(true);
      }
      expect(spread.others === null || people(spread.others) >= 5).toBe(true);
    }
  });
});

describe("the files that read ReportSubscription", () => {
  const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
  const walk = (dir: string): string[] => readdirSync(dir).filter((name) => name !== "generated").flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]));
  const read = (path: string) => readFileSync(join(SRC, path), "utf8");
  it("are these, and those of the dashboards leave HR rows out", () => {
    const readers = walk(SRC).filter((f) => /\.reportSubscription\s*\./.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f).split(sep).join("/")).sort();
    expect(readers).toEqual(["controllers/dashboard.controller.ts", "services/ai-chat-admin-tools.ts", "services/hr-insights/deliveries.service.ts", "services/hr-insights/delivery-sender.ts", "workers/report-subscription.worker.ts"]);
    for (const path of ["controllers/dashboard.controller.ts", "services/ai-chat-admin-tools.ts", "workers/report-subscription.worker.ts"]) {
      const finds = read(path).match(/\.reportSubscription\s*\.\s*find\w+\(\{[\s\S]{0,700}?\n?\s*\}\);/g) ?? [];
      expect(finds.length, path).toBeGreaterThan(0);
      for (const find of finds) expect(find, path).toContain("dashboardId: { not: null }");
    }
  });
});
