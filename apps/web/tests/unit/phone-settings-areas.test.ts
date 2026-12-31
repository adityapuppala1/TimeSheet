// @vitest-environment jsdom
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeaveGuard } from "../../src/components/access/LeaveGuard";
import { SETTINGS_GROUPS, areaName } from "../../src/components/phone/settings/areas";
import { closeLayers } from "../../src/components/phone/settings/leave-area";
import { PhoneAskHost, askOnPhone } from "../../src/components/phone/settings/phone-ask";
import { useSettingsPlace } from "../../src/components/phone/settings/SettingsPlace";
import { SettingsArea } from "../../src/components/settings/settings-area";
import { SETTINGS_TABS } from "../../src/utils/settings-tabs";

const frame = vi.hoisted(() => ({ phone: true }));
vi.mock("../../src/lib/phone-look", () => ({ usePhoneFrame: () => frame.phone }));

let root: Root;
const text = () => document.body.textContent ?? "";
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
function show(node: ReactNode) {
  act(() => root.render(node));
}
function route(element: ReactNode, at: string) {
  const router = createMemoryRouter([{ path: "*", element }], { initialEntries: [at] });
  show(createElement(RouterProvider, { router }));
  return router;
}

beforeEach(() => {
  frame.phone = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  document.documentElement.dataset.look = "professional";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the phone's list of settings areas", () => {
  it("has every tab of the page once, so none is out of reach", () => {
    const listed = SETTINGS_GROUPS.flatMap((g) => g.areas.map((a) => a.value));
    expect([...listed].sort((a, b) => a.localeCompare(b))).toEqual([...SETTINGS_TABS].sort((a, b) => a.localeCompare(b)));
    expect(areaName("mail-server")).toBe("Mail server");
  });
});

describe("a question asked on the phone", () => {
  it("goes with the page that asked it", () => {
    const retire = vi.fn();
    show(createElement(PhoneAskHost, { key: "agents" }));
    act(() => askOnPhone("Retire Ada?", retire, { yes: "Retire" }));
    expect(text()).toContain("Retire Ada?");
    show(null);
    show(createElement(PhoneAskHost, { key: "studio" }));
    expect(text()).not.toContain("Retire Ada?");
    expect(retire).not.toHaveBeenCalled();
  });
});

describe("the question about an unsaved draft", () => {
  const guard = createElement(LeaveGuard, { what: "role access" });
  const asks = () => text().includes("Leave without saving?");
  it("is not asked between the areas of the settings page, and is asked when the page is left", async () => {
    const router = route(createElement(SettingsArea, { shown: true, children: guard }), "/app/settings?tab=access");
    await act(() => router.navigate({ search: "?tab=billing" }));
    expect(router.state.location.search).toBe("?tab=billing");
    expect(asks()).toBe(false);
    await act(() => router.navigate("/app/tickets"));
    expect(router.state.location.pathname).toBe("/app/settings");
    expect(asks()).toBe(true);
  });
  it("is asked for every move everywhere else", async () => {
    const router = route(guard, "/platform-admin/plans");
    await act(() => router.navigate({ search: "?tier=TEAM" }));
    expect(router.state.location.search).toBe("");
    expect(asks()).toBe(true);
  });
});

describe("where the settings page stands", () => {
  let place: ReturnType<typeof useSettingsPlace>;
  let redraw: () => void;
  function Page() {
    const [tab, setTab] = useState("reminders");
    const [, setCount] = useState(0);
    redraw = () => setCount((n) => n + 1);
    place = useSettingsPlace("SUPER_ADMIN", tab, setTab);
    return createElement("p", null, `at ${place.shown}`);
  }
  const turn = (phone: boolean) => {
    frame.phone = phone;
    act(() => redraw());
    return settle();
  };
  it("shows the list again after the desktop width", async () => {
    route(createElement(Page), "/app/settings");
    expect(place.shown).toBe("");
    await turn(false);
    expect(place.shown).toBe("reminders");
    await turn(true);
    expect(place.shown).toBe("");
  });
  it("shows the area that was chosen at the desktop width", async () => {
    const router = route(createElement(Page), "/app/settings");
    await turn(false);
    act(() => place.open("ticketing"));
    await turn(true);
    expect(place.shown).toBe("ticketing");
    expect(router.state.location.search).toBe("?tab=ticketing");
  });
});

describe("the sheets of an area that is left", () => {
  const sheet = () => {
    const el = document.body.appendChild(document.createElement("div"));
    el.setAttribute("role", "dialog");
    el.dataset.state = "open";
    el.addEventListener("keydown", (e) => e.key === "Escape" && el.remove());
    return el;
  };
  it("close from the top, and what the app opened stays", async () => {
    const mine = [sheet(), sheet()];
    const after = vi.fn();
    closeLayers(new Set(mine), after);
    await vi.waitFor(() => expect(after).toHaveBeenCalledOnce());
    expect(mine.some((el) => el.isConnected)).toBe(false);

    const app = sheet();
    closeLayers(new Set(), after);
    expect(after).toHaveBeenCalledTimes(2);
    expect(app.isConnected).toBe(true);
  });
});
