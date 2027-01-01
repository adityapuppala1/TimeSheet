// @vitest-environment jsdom
/** Welcome moments: every design is drawn, the one thing to touch, the still picture, and the states of Settings. */
import { BUILT_IN_HOLIDAYS, checkHolidayRecipe, GENERIC_HOLIDAY, WELCOME_MOTIFS, WELCOME_SCENES, type HolidayWelcomeCard, type WelcomeMomentsAdmin } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HolidayMoment, HolidayStill, safeRecipe, STAYS_MS, WAITS_MS } from "../../src/components/phone/home/welcome-moments";
import { FILE_OF } from "../../src/components/phone/home/welcome-moments/parts";
import { WelcomeMomentsSettings } from "../../src/pages/settings/WelcomeMomentsSettings";

const mocks = vi.hoisted(() => ({ list: vi.fn(), change: vi.fn(), putBack: vi.fn(), createWithAi: vi.fn(), createMissing: vi.fn(), useDraft: vi.fn(), dropDraft: vi.fn() }));
vi.mock("../../src/lib/welcome-moments-api", () => ({ WELCOME_MOMENTS_KEY: ["welcome"], welcomeMomentsApi: mocks }));

const find = (key: string) => BUILT_IN_HOLIDAYS.find((h) => h.key === key)!.recipe;

let root: Root;
let reduced = false;
beforeEach(() => {
  reduced = false;
  window.matchMedia = ((query: string) => ({ matches: reduced && query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const render = (el: ReactElement) => act(() => root.render(el));
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(name) || b.getAttribute("aria-label") === name);
const press = (name: string) => act(async () => button(name)!.click());
/** A menu opens from the keyboard here: the test page has no real pointer. */
const more = (title: string) => act(async () => void button(`More for ${title}`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
const item = (name: string) => [...document.querySelectorAll("[role=menuitem]")].find((i) => i.textContent?.trim() === name);
const drawn = () => vi.waitFor(() => expect(document.querySelectorAll("svg.wm-picture:not([data-drawn])")).toHaveLength(0), { timeout: 8000 });

describe("the drawings", () => {
  it("has a file for every motif and a scene for every scene id", async () => {
    for (const id of WELCOME_MOTIFS) {
      const set = (await import(`../../src/components/phone/home/welcome-moments/motifs/${FILE_OF[id]}.tsx`)).default;
      expect(set[id], id).toBeTruthy();
    }
    for (const id of WELCOME_SCENES) expect((await import(`../../src/components/phone/home/welcome-moments/scenes/${id}.tsx`)).default, id).toBeTypeOf("function");
  });

  it("draws every design that comes with the app, hidden from screen readers", async () => {
    const all = [...BUILT_IN_HOLIDAYS, GENERIC_HOLIDAY];
    render(createElement("div", null, all.map((h) => createElement(HolidayStill, { key: h.key, recipe: h.recipe, year: 2027 }))));
    await drawn();
    const pictures = [...document.querySelectorAll("svg.wm-picture")];
    expect(pictures).toHaveLength(all.length);
    expect(pictures.every((p) => p.getAttribute("aria-hidden") === "true" && !p.hasAttribute("data-live"))).toBe(true);
  });

  it("takes only a design the checker accepts, and fills in the year", () => {
    expect(safeRecipe(find("new-year"), 2027).greeting).toBe("Happy New Year 2027");
    expect(safeRecipe({ ...find("diwali"), scene: "volcano" }, 2027).scene).toBe(GENERIC_HOLIDAY.recipe.scene);
    expect(safeRecipe({ ...find("diwali"), greeting: "<img src=x>" }, 2027).greeting).toBe(GENERIC_HOLIDAY.recipe.greeting);
  });
});

describe("signs that belong to one faith", () => {
  const eid = () => find("eid-al-fitr");

  it("keeps the crescent with a star, and the mosque lamp, to Islamic holidays", () => {
    expect(checkHolidayRecipe(eid(), "Eid al-Fitr").ok).toBe(true);
    expect(checkHolidayRecipe(eid(), "Shab-e-Barat").ok).toBe(true);
    for (const name of ["Maha Shivaratri", "Mahavir Jayanti", "Guru Nanak Jayanti", "Buddha Purnima", "Christmas", "Some new festival"]) {
      expect(checkHolidayRecipe({ ...find("diwali"), motifs: ["crescent", "star"] }, name).ok, name).toBe(false);
      expect(checkHolidayRecipe({ ...find("diwali"), motifs: ["mosque-lamp"] }, name).ok, name).toBe(false);
    }
  });

  it("has every design that comes with the app pass the check under its own names", () => {
    for (const h of BUILT_IN_HOLIDAYS) for (const name of h.names) expect(checkHolidayRecipe(h.recipe, name).ok, name).toBe(true);
  });
});

describe("the moment", () => {
  const moment = (key: string, more: Record<string, unknown> = {}) => createElement(HolidayMoment, { recipe: find(key), name: "The day", year: 2027, still: false, ...more });

  it("says one polite sentence and counts the touches, then goes to Home by itself", async () => {
    const onDone = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(moment("diwali", { onDone }));
    await drawn();
    expect(document.querySelector("[role=status]")!.textContent).toBe("The day. Happy Diwali. May your home be full of light, sweets and the people you love.");
    for (let i = 0; i < 5; i++) await press("Light a diya");
    expect(button("Light a diya")).toBeUndefined();
    expect(button("Go to Home")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(STAYS_MS - 100));
    expect(onDone).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(200));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("waits longer while there is something to touch", async () => {
    const onDone = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(moment("christmas", { onDone }));
    await drawn();
    act(() => void vi.advanceTimersByTime(WAITS_MS - 2000));
    expect(onDone).not.toHaveBeenCalled();
  });

  it("has nothing to touch and no button when still", async () => {
    render(moment("diwali", { still: true }));
    await drawn();
    expect(document.querySelector("button")).toBeNull();
    expect(document.querySelector("svg[data-live]")).toBeNull();
    expect(text()).toContain("Happy Diwali");
  });

  it("does not move for a person who asked for less motion", async () => {
    reduced = true;
    render(moment("holi"));
    await drawn();
    expect(document.querySelector("svg[data-live]")).toBeNull();
    expect(button("Throw colour")).toBeUndefined();
  });

  it("keeps a solemn day still, with nothing to touch", async () => {
    render(moment("good-friday"));
    await drawn();
    expect(document.querySelector("svg[data-live]")).toBeNull();
    expect(button("Light the candles")).toBeUndefined();
  });
});

const card = (key: string, more: Partial<HolidayWelcomeCard> = {}): HolidayWelcomeCard => ({
  key,
  title: key,
  dates: [{ date: "2027-10-29", optional: false, calendars: ["India"] }],
  enabled: true,
  source: "BUILT_IN",
  recipe: find("diwali"),
  generic: false,
  draft: null,
  creating: false,
  problem: null,
  hasBuiltIn: true,
  solemn: false,
  updatedAt: "2027-01-01T00:00:00.000Z",
  ...more
});
const admin = (more: Partial<WelcomeMomentsAdmin> = {}): WelcomeMomentsAdmin => ({ ownDayWelcomeEnabled: true, holidayWelcomeEnabled: true, celebrationsEnabled: true, aiOff: null, holidays: [card("diwali")], ...more });

async function settings(readOnly = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(WelcomeMomentsSettings, { readOnly }))));
  await act(async () => new Promise((r) => setTimeout(r, 20)));
}

describe("Settings", () => {
  it("shows an empty calendar with a link to it", async () => {
    mocks.list.mockResolvedValue(admin({ holidays: [] }));
    await settings();
    expect(text()).toContain("No holidays in your calendar yet");
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/app/settings?tab=attendance&section=holidays");
  });

  it("offers another try when loading fails, and says who may when refused", async () => {
    mocks.list.mockRejectedValue({ response: { status: 500 } });
    await settings();
    expect(button("Try again")).toBeTruthy();
    act(() => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    mocks.list.mockRejectedValue({ response: { status: 403 } });
    await settings();
    expect(text()).toContain("Only a super admin, or an HR Admin");
  });

  it("says where AI is switched on, and does not offer it while off", async () => {
    mocks.list.mockResolvedValue(admin({ aiOff: "AI is switched off for this workspace." }));
    await settings();
    expect(text()).toContain("AI is switched off for this workspace.");
    expect(document.querySelector("a")!.getAttribute("href")).toContain("tab=ai");
    await more("diwali");
    expect(item("Create with AI")!.getAttribute("aria-disabled")).toBe("true");
  });

  it("switches one holiday off at once, and offers designs for those without one", async () => {
    mocks.list.mockResolvedValue(admin({ holidays: [card("diwali"), card("x-founders", { generic: true, hasBuiltIn: false })] }));
    mocks.change.mockResolvedValue(card("diwali", { enabled: false }));
    mocks.createMissing.mockResolvedValue({ started: 1, left: 0 });
    await settings();
    await press("Show a welcome on diwali");
    expect(mocks.change).toHaveBeenCalledWith("diwali", { enabled: false });
    expect(text()).toContain("No design of its own yet");
    await press("Create 1 with AI");
    expect(mocks.createMissing).toHaveBeenCalled();
  });

  it("compares a draft with the design in use and accepts the one that was seen", async () => {
    mocks.list.mockResolvedValue(admin({ holidays: [card("diwali", { draft: find("holi") })] }));
    mocks.useDraft.mockResolvedValue(card("diwali", { source: "AI", recipe: find("holi") }));
    await settings();
    await press("Review draft");
    expect(document.querySelectorAll('[data-testid="welcome-phone"]')).toHaveLength(2);
    await press("Use this design");
    expect(mocks.useDraft).toHaveBeenCalledWith("diwali", "2027-01-01T00:00:00.000Z");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("changes nothing for somebody who may only look", async () => {
    mocks.list.mockResolvedValue(admin());
    await settings(true);
    expect((document.querySelector("[role=switch]") as HTMLButtonElement).disabled).toBe(true);
    await more("diwali");
    expect(item("Edit")!.getAttribute("aria-disabled")).toBe("true");
    expect(item("Create with AI")!.getAttribute("aria-disabled")).toBe("true");
  });
});
