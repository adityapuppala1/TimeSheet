// @vitest-environment jsdom
/** The day for the widget on the phone's home screen: what is handed over, to whom, and when it is taken back. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MyToday } from "../../src/services/attendance-api";
import type { LeaveBalance } from "../../src/services/leave-api";

const server = vi.hoisted(() => ({ today: {} as object, balances: [] as object[], leaveOn: true, todayCalls: 0 }));
vi.mock("../../src/services/attendance-api", async (original) => {
  const real = await original<typeof import("../../src/services/attendance-api")>();
  return { ...real, attendanceApi: { ...real.attendanceApi, myToday: async () => ((server.todayCalls += 1), server.today) } };
});
vi.mock("../../src/services/leave-api", async (original) => {
  const real = await original<typeof import("../../src/services/leave-api")>();
  return { ...real, leaveApi: { ...real.leaveApi, status: async () => ({ enabled: server.leaveOn }), balances: async () => ({ balances: server.balances }) } };
});
const { chooseHomeWidget, endHomeWidget, hasHomeWidget, homeWidget, widgetDay } = await import("../../src/lib/home-widget");
const { dropAtOnce } = await import("../../src/lib/sign-out");
const { HomeWidgetSync } = await import("../../src/components/phone/widget/HomeWidgetSync");
const { HomeWidgetRow } = await import("../../src/components/phone/widget/HomeWidgetRow");
const { useAuthStore } = await import("../../src/store/auth");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ZONE = "Asia/Kolkata";
const SHIFT = { id: "s1", name: "Ward 7 nights", startMinute: 540, endMinute: 1080, breakMinutes: 0, workingDays: [1], crossesMidnight: false, expectedMinutes: 540 };
const RECORD = { punchInAt: "2027-01-04T03:26:00.000Z", punchOutAt: null, source: "WEB", sourceLabel: "Web", siteLabel: "Head office" };
const workday = (more: object = {}) => ({ enabled: true, punchInMode: "OPTIONAL", dateKey: "2027-01-04", status: "PENDING", isWorkingDay: true, shift: SHIFT, record: null, ...more }) as unknown as MyToday;
const balance = (name: string, available: number) => ({ leaveType: { id: name, name }, available }) as unknown as LeaveBalance;

describe("what the widget gets", () => {
  it("has the shift, the punch and the first three kinds of leave", () => {
    expect(widgetDay(workday(), ["Annual", "Casual", "Sick", "Comp-off"].map((name, i) => balance(name, i + 0.5)), ZONE)).toEqual({
      v: 1,
      day: "2027-01-04",
      zone: ZONE,
      shift: { start: 540, end: 1080 },
      off: false,
      punch: { act: "in", in: null, out: null },
      leave: [{ name: "Annual", left: 0.5 }, { name: "Casual", left: 1.5 }, { name: "Sick", left: 2.5 }]
    });
  });
  it("offers the punch the app would offer", () => {
    const act = (today: MyToday) => widgetDay(today, [], ZONE)?.punch?.act;
    expect(act(workday({ record: RECORD }))).toBe("out");
    expect(act(workday({ record: { ...RECORD, source: "DEVICE" } }))).toBe("none");
    expect(act(workday({ record: { ...RECORD, punchOutAt: "2027-01-04T12:33:00.000Z" } }))).toBe("none");
    expect(act(workday({ punchInMode: "OFF" }))).toBe("none");
  });
  it("says that somebody is off and never why, and nothing of the place, the shift's name or the person", () => {
    const off = workday({ isWorkingDay: false, status: "LEAVE", holidayName: "Pongal", leaveToday: { leaveTypeName: "Bereavement" } });
    expect(widgetDay(off, [], ZONE)).toMatchObject({ off: true, punch: { act: "none" } });
    const text = JSON.stringify([widgetDay(off, [], ZONE), widgetDay(workday({ record: RECORD }), [], ZONE)]);
    for (const secret of ["Pongal", "Bereavement", "LEAVE", "Ward 7", "Head office", "Web"]) expect(text).not.toContain(secret);
  });
  it("works for a workspace with leave only, and is nothing where there is neither", () => {
    const late = new Date("2027-01-04T20:00:00Z");
    expect(widgetDay({ enabled: false } as MyToday, [balance("Annual", 3)], ZONE, late)).toMatchObject({ day: "2027-01-05", punch: null, shift: null, off: false });
    expect(widgetDay(undefined, [], ZONE)).toBeNull();
    expect(widgetDay({ enabled: false } as MyToday, [], ZONE)).toBeNull();
  });
  it("has only the parts the apps know", () => {
    const cases = JSON.parse(readFileSync(resolve(__dirname, "../../../../mobile/rules/widget-cases.json"), "utf8")) as { good: { record: object }[] };
    expect(Object.keys(widgetDay(workday(), [], ZONE)!).sort()).toEqual(Object.keys(cases.good[0]!.record).sort());
  });
});

type Sent = { kind: string; day?: { leave: unknown[]; punch: { act: string } } };
const w = window as unknown as { TimeSphereWidget?: unknown };
/** The app. */
function app(state = { placed: true, canAdd: true }) {
  const sent: Sent[] = [];
  const it = {
    state,
    sent,
    kinds: () => sent.map((m) => m.kind),
    onmessage: null as ((event: { data: string }) => void) | null,
    postMessage(text: string) {
      const message = JSON.parse(text) as Sent & { id: number };
      sent.push(message);
      queueMicrotask(() => it.onmessage?.({ data: JSON.stringify({ id: message.id, ok: true, ...it.state }) }));
    }
  };
  w.TimeSphereWidget = it;
  return it;
}

describe("in the phone app", () => {
  let root: Root | undefined;
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 100))));
  async function open(what: typeof HomeWidgetSync | typeof HomeWidgetRow = HomeWidgetSync) {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(what)))));
    await settle();
    return host;
  }
  beforeEach(() => {
    Object.assign(server, { today: workday(), balances: [balance("Annual", 12)], leaveOn: true, todayCalls: 0 });
    localStorage.clear();
    useAuthStore.setState({ user: undefined });
    useAuthStore.setState({ user: { id: "u1", role: "EMPLOYEE", timezone: ZONE, permissions: [] } as never });
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    delete w.TimeSphereWidget;
  });

  it("hands nothing over before somebody switched it on", async () => {
    const phone = app();
    await open();
    expect(phone.kinds()).not.toContain("show");
    expect(phone.kinds()).toContain("clear");
    await act(async () => chooseHomeWidget("u1", true));
    await settle();
    expect(phone.sent.at(-1)).toMatchObject({ kind: "show", day: { leave: [{ name: "Annual", left: 12 }], punch: { act: "in" } } });
    await act(async () => chooseHomeWidget("u1", false));
    await settle();
    expect(phone.kinds().at(-1)).toBe("clear");
  });
  it("hands nothing over and asks the server for nothing while there is no widget", async () => {
    chooseHomeWidget("u1", true);
    const phone = app({ placed: false, canAdd: true });
    await open();
    expect(phone.kinds()).toEqual(["state"]);
    expect(server.todayCalls).toBe(0);
    // The person added it and came back.
    phone.state.placed = true;
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(phone.kinds().at(-1)).toBe("show");
  });
  it("is one person's choice, not the phone's", async () => {
    chooseHomeWidget("u1", true);
    const phone = app();
    await open();
    expect(phone.kinds().at(-1)).toBe("show");
    await act(async () => useAuthStore.setState({ user: { id: "u2", role: "EMPLOYEE", permissions: [] } as never }));
    await settle();
    expect(phone.kinds().at(-1)).toBe("clear");
  });
  it("takes it back at every sign-out, and nothing late puts it there again", async () => {
    chooseHomeWidget("u1", true);
    const phone = app();
    await open();
    // The account menu, the server and the dialog "You've been signed out" all come here.
    dropAtOnce();
    expect(phone.kinds().at(-1)).toBe("clear");
    expect(await homeWidget.show(widgetDay(workday(), [], ZONE)!)).toBe(false);
    expect(phone.kinds().at(-1)).toBe("clear");
    useAuthStore.setState({ user: undefined });
    useAuthStore.setState({ user: { id: "u1", permissions: [] } as never });
    expect(await homeWidget.show(widgetDay(workday(), [], ZONE)!)).toBe(true);
  });
  it("has a switch that says what is shown, and a button that asks the phone", async () => {
    const phone = app({ placed: false, canAdd: true });
    const page = await open(HomeWidgetRow);
    const toggle = page.querySelector<HTMLButtonElement>("[role=switch]")!;
    expect(toggle.getAttribute("aria-label")).toBe("Show my day on the home screen");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-describedby")!)!.textContent).toContain("Everybody who sees your home screen can read it");
    expect(page.textContent).not.toContain("Add the widget");
    await act(async () => toggle.click());
    const add = [...page.querySelectorAll("button")].find((b) => b.textContent === "Add the widget")!;
    await act(async () => add.click());
    expect(phone.kinds()).toContain("add");
  });
  it("is not there in a browser or on an iPhone", async () => {
    expect(hasHomeWidget()).toBe(false);
    chooseHomeWidget("u1", true);
    expect((await open(HomeWidgetRow)).textContent).toBe("");
    endHomeWidget();
    expect(await homeWidget.state()).toEqual({ placed: false, canAdd: false });
  });
});
