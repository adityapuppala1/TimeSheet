// @vitest-environment jsdom
/** "Usage and health": every state, and the rules of the contract (null, FEW, days left out, no time zone shift). */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddyDashboard, BuddyDashboardDay } from "@timesheet/shared";
import { UsageAndHealth } from "../../src/components/buddy/dashboard/UsageAndHealth";
import * as words from "../../src/lib/buddy-dashboard";

const mocks = vi.hoisted(() => ({ dashboard: vi.fn() }));
vi.mock("../../src/services/buddy-api", () => ({ BUDDY_DASHBOARD_KEY: ["buddy", "dashboard"], buddyApi: mocks }));

const total = (n: number | null, hiddenDays = 0, unknownDays = 0) => ({ total: n, hiddenDays, unknownDays });
const day = (n: number, patch: Partial<BuddyDashboardDay> = {}): BuddyDashboardDay => ({ day: `2026-12-${String(n).padStart(2, "0")}`, active: 40 + n, messages: 100 * n, failedSends: 0, reconnects: 7, delivery: { half: { underMs: 300 }, most: { underMs: 1000 } }, storageBytes: 1024 ** 3, ...patch });
const data = (patch: Partial<BuddyDashboard> = {}): BuddyDashboard => ({
  days: 30,
  off: null,
  status: "WORKING",
  problems: [],
  checkedAt: new Date().toISOString(),
  countedAt: new Date().toISOString(),
  use: {
    people: 120,
    today: { count: "FEW", percent: "FEW", before: 41 },
    week: { count: 80, percent: 67, before: 64 },
    month: { count: 96, percent: 80, before: null },
    messages: { now: total(4210, 2, 3), before: total(3900) },
    directChats: 64,
    groups: 12,
    quietGroups: "FEW"
  },
  health: {
    connections: null,
    deliveryNow: { half: { underMs: 300 }, most: { overMs: 10000 } },
    delivery: { now: null, before: null },
    failedSends: { now: total(0), before: total(4) },
    reconnects: { now: total(null, 0, 30), before: total(12) },
    cleanUp: { finishedAt: "2026-12-26T21:10:00.000Z", ok: true, unfinished: false },
    keys: "OPEN"
  },
  storage: { usedBytes: 3.2 * 1024 ** 3, planBytes: 10 * 1024 ** 3, percent: 32, warnPercent: 80, measuredAt: "2026-12-27T08:00:00.000Z" },
  series: [day(1), day(2, { messages: "FEW" }), day(3, { messages: null }), day(4)],
  ...patch
});

let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
async function show() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(UsageAndHealth))));
  await settle();
}
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const press = async (el: Element) => {
  act(() => (el as HTMLElement).click());
  await settle();
};
const tile = (label: string) => [...document.querySelectorAll("p")].find((p) => p.textContent === label)!.closest(".rounded-lg")!.textContent!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mocks.dashboard.mockReset().mockResolvedValue(data());
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("figures", () => {
  it("say Not known for null and Fewer than 5 for FEW, never 0", async () => {
    await show();
    expect(tile("Active today")).toContain("Fewer than 5");
    expect(tile("Active today")).toContain("All of yesterday: 41.");
    expect(tile("Live now")).toContain("Not known");
    expect(tile("Reconnects")).toContain("Not known");
    expect(tile("Reconnects")).toContain("30 days not known.");
    expect(tile("Groups")).toContain("Nothing new for 30 days: fewer than 5.");
    expect(tile("Failed sends")).toMatch(/Failed sends0/);
  });

  it("a total says which days it leaves out, and is then not compared as a percentage", async () => {
    await show();
    expect(tile("Messages")).toContain("4,210");
    expect(tile("Messages")).toContain("2 days hidden for fewer than 5 people; 3 days not known.");
    expect(tile("Messages")).toContain("Period before: 3,900.");
    expect(tile("Messages")).not.toMatch(/[+-]\d+%/);
    expect(tile("Active, 7 days")).toContain("+25%");
  });

  it("says one day in one, and what the period before leaves out", () => {
    expect(words.leftOut(total(1, 0, 1))).toBe("1 day not known");
    expect(words.leftOut(total(1, 8, 0))).toBe("8 days hidden for fewer than 5 people");
    expect(words.comparedHint({ now: total(5), before: total(3, 0, 1) })).toBe("Period before: 3 (1 day not known).");
  });

  it("today stands by itself: so far, never a change, and totals end yesterday", async () => {
    await show();
    expect(tile("Active today")).toContain("So far.");
    expect(tile("Active today")).not.toMatch(/[+-]\d+%/);
    expect(text()).toContain("Totals end yesterday.");
    expect(document.querySelector('[aria-label="Marks in the chart"]')!.textContent).toContain("Today, so far (in no total)");
    await press(button("Show as a table"));
    const heads = [...document.querySelectorAll("tbody th")].map((h) => h.textContent);
    expect(heads[0]).toContain("(today, so far)");
    expect(heads.slice(1).join()).not.toContain("so far");
  });

  it("before one full day, the 7 and 30 days say why nothing is there", async () => {
    const none = { count: null, percent: null, before: null };
    mocks.dashboard.mockResolvedValue(data({ use: { ...data().use, week: none, month: none } }));
    await show();
    for (const label of ["Active, 7 days", "Active, 30 days"]) {
      expect(tile(label)).toContain("Not known");
      expect(tile(label)).toContain("Counted after one full day.");
    }
  });

  it("times are steps and storage is an estimate", async () => {
    await show();
    expect(tile("Delivery")).toContain("over 10 seconds");
    expect(tile("Delivery")).toContain("Half: under 300 ms.");
    expect(text()).toContain("About 3.2 GB of 10 GB (32%)");
    expect(text()).toContain("An estimate");
    expect(words.storageText({ usedBytes: null, planBytes: 5, percent: null, warnPercent: 80, measuredAt: null })).toBe("Not known");
    expect(words.durationText({ underMs: 1000 })).toBe("under 1 second");
  });

  it("a day is the server's day in every time zone", () => {
    expect(words.dayText("2026-12-01")).toBe(new Date(Date.UTC(2026, 11, 1)).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }));
    expect(words.dayText("2026-12-01")).toContain("1 Dec");
  });
});

describe("states", () => {
  it("working", async () => {
    await show();
    expect(document.querySelector("[data-status]")?.getAttribute("data-status")).toBe("WORKING");
    expect(text()).toContain("Working");
    expect(document.querySelector('[aria-label="Open problems"]')).toBeNull();
  });

  it("problems in the server's order, with what to do, since when, and an alert that is off", async () => {
    mocks.dashboard.mockResolvedValue(data({ status: "NOT_WORKING", problems: [
      { code: "KEYS", text: "The keys do not open the chats.", todo: "Put the earlier keys back.", since: null, alertOn: true },
      { code: "STORAGE_HIGH", text: "The space is nearly full.", todo: "Keep messages for a shorter time.", since: "2026-12-20T10:00:00.000Z", alertOn: false }
    ] }));
    await show();
    const [first, second] = [...document.querySelectorAll("[data-problem]")].map((p) => p.textContent);
    expect(first).toContain("What to do: Put the earlier keys back.");
    expect(first).toContain("Just found");
    expect(first).not.toContain("Alert is off");
    expect(second).toMatch(/Since 20 Dec/);
    expect(second).toContain("Alert is off");
    // Before the figures.
    expect(text().indexOf("Put the earlier keys back.")).toBeLessThan(text().indexOf("Active today"));
  });

  it("not checked for a while", async () => {
    mocks.dashboard.mockResolvedValue(data({ status: "UNKNOWN", checkedAt: null }));
    await show();
    expect(text()).toContain("Not known: nobody has checked in the last minutes");
    expect(text()).toContain("Not checked yet");
  });

  it("off or out of the plan: the reason, and the history", async () => {
    mocks.dashboard.mockResolvedValue(data({ status: "OFF", off: { reason: "NOT_IN_PLAN", message: "Buddy Chat is not in your plan." } }));
    await show();
    expect(text()).toContain("Buddy Chat is not in your plan. What was counted before is still shown.");
    expect(tile("Messages")).toContain("4,210");
  });

  it("nothing counted yet", async () => {
    mocks.dashboard.mockResolvedValue(data({ countedAt: null, series: [day(1, { active: null, messages: null, storageBytes: null })] }));
    await show();
    expect(text()).toContain("Nothing has been counted yet.");
    expect(text()).not.toContain("Active today");
  });

  it("loading, then an error that can be tried again", async () => {
    let fail!: (error: unknown) => void;
    mocks.dashboard.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await show();
    expect(document.querySelector('[aria-label="Loading usage and health"]')).not.toBeNull();
    await act(async () => fail(new Error("no")));
    await settle();
    expect(text()).toContain("Usage and health could not be loaded");
    await press(button("Try again"));
    expect(text()).toContain("Active today");
  });
});

describe("the period and the days", () => {
  it("asks for 30 days first, then for what is chosen", async () => {
    await show();
    expect(mocks.dashboard).toHaveBeenLastCalledWith(30);
    await press(button("90 days"));
    expect(mocks.dashboard).toHaveBeenLastCalledWith(90);
    expect(button("90 days").getAttribute("aria-pressed")).toBe("true");
  });

  it("the chart is read with the arrow keys, and hidden and unknown days say so", async () => {
    await show();
    const chart = document.querySelector<HTMLElement>('[aria-roledescription="chart"]')!;
    expect(chart.tabIndex).toBe(0);
    expect(chart.getAttribute("aria-label")).toContain("2 days not shown");
    const said = () => document.querySelector("[data-chart-day]")!.textContent;
    const key = (name: string) => act(() => void chart.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));
    key("ArrowLeft");
    expect(said()).toContain("400");
    key("ArrowLeft");
    expect(said()).toContain("Not known");
    key("ArrowLeft");
    expect(said()).toContain("Fewer than 5 people");
    key("Home");
    expect(said()).toContain("100");
  });

  it("the same days as a table, the newest first; delivery times only as a table", async () => {
    await show();
    await press(button("Show as a table"));
    const rows = () => [...document.querySelectorAll("tbody tr")].map((r) => r.lastElementChild?.textContent);
    expect(rows()).toEqual(["400", "Not known", "Fewer than 5 people", "100"]);
    const choice = document.querySelector<HTMLSelectElement>('[aria-label="What to show"]')!;
    act(() => {
      choice.value = "delivery";
      choice.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(rows()[0]).toBe("95 of 100 under 1 second, half under 300 ms");
    expect(document.querySelector('[aria-roledescription="chart"]')).toBeNull();
  });
});

it("the axis has four even, round steps, also for sizes", () => {
  expect(words.axisTicks(636, false)).toEqual([0, 200, 400, 600, 800]);
  expect(words.axisTicks(1, false)).toEqual([0, 1, 2, 3, 4]);
  expect(words.axisTicks(3.1 * 1024 ** 3, true).map((n) => n / 1024 ** 3)).toEqual([0, 1, 2, 3, 4]);
});
