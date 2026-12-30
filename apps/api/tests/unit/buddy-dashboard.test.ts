/** Where a problem begins and where it does not (services/buddy/dashboard/verdicts.ts), and what is asked and answered (packages/shared/src/buddy-dashboard.ts). */
import { buddyDashboardQuery, buddyProblemCodes } from "@timesheet/shared";
import { describe, expect, it, vi } from "vitest";
import type { HealthRow } from "../../src/services/buddy/dashboard/health-rows.js";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
const { problemWords } = await import("../../src/services/buddy/dashboard/problem-words.js");
const { cleanUpVerdict, keysVerdict, liveVerdict, sendingVerdict, sendsVerdict, storagePercent, storageVerdicts } = await import("../../src/services/buddy/dashboard/verdicts.js");

const NOW = new Date("2027-01-20T10:00:30Z");
const MINUTE = Math.floor(NOW.getTime() / 60_000);
const EMPTY = { sent: 0, failedSends: 0, opened: 0, openFailed: 0, reconnects: 0, slowClosed: 0, fastPeople: 0, connections: 0, people: 0, stalled: false, keysWrong: false, under100: 0, under300: 0, under1000: 0, under1500: 0, under5000: 0, under10000: 0, over10000: 0 };
const row = (ago: number, over: Partial<HealthRow>, server = "a"): HealthRow => ({ ...EMPTY, minute: MINUTE - ago, server, ...over });
const SLOW = { over10000: 2, under100: 20 };
const FAST = { under100: 20 };

describe("messages fail to save", () => {
  it.each([
    ["5 of 5", 0, 5, "DOUBT"],
    ["5 of 8: most fail, so they are not saved again", 3, 5, "DOUBT"],
    ["1 of 100", 99, 1, "GOOD"],
    ["none of none", 0, 0, "UNKNOWN"],
    ["6 of 6", 0, 6, "BAD"],
    ["6 of 120 is 5%", 114, 6, "GOOD"],
    ["6 of 119 is more", 113, 6, "BAD"]
  ] as const)("%s", (_, sent, failedSends, is) => expect(sendsVerdict([row(1, { sent }), row(2, { failedSends }, "b")], NOW).is).toBe(is));
  it("not of an earlier time", () => expect(sendsVerdict([row(6, { failedSends: 50 })], NOW).is).toBe("UNKNOWN"));
});

describe("live updates", () => {
  const over = (...minutes: (Partial<HealthRow> | null)[]) => liveVerdict(minutes.flatMap((m, i) => (m ? [row(5 - i, m)] : [])), NOW).is;
  it("slow from the beginning to the end of five minutes", () => {
    expect(over(SLOW, SLOW, SLOW, SLOW, SLOW)).toBe("BAD");
    // With few messages not every minute says something.
    expect(over(SLOW, null, SLOW, null, SLOW)).toBe("BAD");
    expect(over(null, null, SLOW, SLOW, SLOW)).toBe("DOUBT");
    expect(over(SLOW, SLOW, FAST, SLOW, SLOW)).toBe("DOUBT");
  });
  it("stopped: nothing is read, or nothing can be opened", () => {
    const [stalled, shut] = [{ stalled: true }, { openFailed: 3 }];
    expect(over(stalled, stalled, stalled, stalled, stalled)).toBe("BAD");
    expect(over(shut, shut, shut, shut, shut)).toBe("BAD");
    expect(over({ ...shut, opened: 9, connections: 2 }, null, null, null, null)).toBe("GOOD");
  });
  it("says whether deliveries were slow, and whether good only means quiet", () => {
    const all = (...minutes: (Partial<HealthRow> | null)[]) => liveVerdict(minutes.flatMap((m, i) => (m ? [row(5 - i, m)] : [])), NOW);
    const [stalled, idle] = [{ stalled: true }, { connections: 2, people: 2 }];
    expect(all(SLOW, SLOW, SLOW, SLOW, SLOW)).toEqual({ is: "BAD", slow: true });
    expect(all(stalled, stalled, { ...stalled, ...SLOW }, stalled, stalled)).toEqual({ is: "BAD", slow: true });
    expect(all(stalled, stalled, stalled, stalled, stalled)).toEqual({ is: "BAD", slow: false });
    expect(all(idle, idle, idle, idle, idle)).toEqual({ is: "GOOD", quiet: true });
    expect(all(idle, idle, FAST, idle, idle)).toEqual({ is: "GOOD" });
  });
  it("works, or nobody is there", () => {
    expect(over(FAST, null, null, null, null)).toBe("GOOD");
    expect(over(null, null, null, { connections: 2 }, null)).toBe("GOOD");
    expect(over(null, null, null, null, null)).toBe("UNKNOWN");
    // The running minute is not whole yet.
    expect(liveVerdict([row(0, SLOW)], NOW).is).toBe("UNKNOWN");
  });
});

describe("the others", () => {
  it("keys: here, or on any other server in the last minutes", () => {
    for (const state of ["WRONG", "MISSING", "NOT_MADE"] as const) expect(keysVerdict(state, [], NOW).is).toBe("BAD");
    expect(keysVerdict("OPEN", [row(3, { keysWrong: true })], NOW).is).toBe("BAD");
    expect(keysVerdict("OPEN", [row(4, { keysWrong: true })], NOW).is).toBe("GOOD");
  });
  it("the night: twice failed, or missing for more than two nights", () => {
    const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
    const state = (over: object) => ({ nightsFailed: 0, nightOk: null, nightAt: null, onSince: ago(1), ...over }) as Parameters<typeof cleanUpVerdict>[0];
    expect(cleanUpVerdict(state({ nightsFailed: 1, nightOk: false, nightAt: ago(5) }), NOW).is).toBe("UNKNOWN");
    expect(cleanUpVerdict(state({ nightsFailed: 2, nightOk: false, nightAt: ago(5) }), NOW).is).toBe("BAD");
    expect(cleanUpVerdict(state({ nightOk: true, nightAt: ago(50), onSince: ago(500) }), NOW).is).toBe("GOOD");
    expect(cleanUpVerdict(state({ nightOk: true, nightAt: ago(52), onSince: ago(500) }), NOW).is).toBe("BAD");
    // Switched on again an hour ago after a long time off.
    expect(cleanUpVerdict(state({ nightOk: true, nightAt: ago(900) }), NOW).is).not.toBe("BAD");
  });
  it("storage: at the limit, a little below nothing changes, and full is not high as well", () => {
    const of = (percent: number | null) => Object.values(storageVerdicts(percent, 80)).map((v) => v.is);
    expect([77, 78, 79, 80, 99, 100, null].map(of)).toEqual([["GOOD", "GOOD"], ["UNKNOWN", "GOOD"], ["UNKNOWN", "GOOD"], ["BAD", "GOOD"], ["BAD", "UNKNOWN"], ["UNKNOWN", "BAD"], ["UNKNOWN", "UNKNOWN"]]);
    expect(storagePercent(null, 10)).toBeNull();
    expect(storagePercent(5, 0)).toBeNull();
    expect(storagePercent(8 * 1024 * 1024 - 1, 10)).toBe(79);
  });
  it("sending: people of one hour, and words that name fewer than 5 as such", () => {
    expect(sendingVerdict([row(59, { fastPeople: 1 }), row(3, { fastPeople: 5 }, "b")], NOW)).toEqual({ is: "BAD", amount: 6 });
    expect(sendingVerdict([row(60, { fastPeople: 1 })], NOW).is).toBe("GOOD");
    for (const amount of [null, 1, 4]) expect(problemWords("SENDING", amount).text).toMatch(/^Fewer than 5 people/);
    expect(problemWords("SENDING", 5).text).toMatch(/^5 people/);
  });
  it("every problem has its words, in whole sentences", () => {
    for (const code of buddyProblemCodes) for (const words of [problemWords(code, 85).text, problemWords(code, 85).todo, problemWords(code, 85).solved]) expect(words).toMatch(/^[A-Z0-9].+\.$/);
  });
  it("the range", () => {
    expect(buddyDashboardQuery.parse({}).days).toBe(30);
    for (const days of ["1", "7 ", "", "365"]) expect(buddyDashboardQuery.safeParse({ days }).success).toBe(false);
  });
});
