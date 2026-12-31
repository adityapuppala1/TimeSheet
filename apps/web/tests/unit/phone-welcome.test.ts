// @vitest-environment jsdom
/** The welcome: once a day per person, only on Home, only when nothing else has to be done first, and closed by one tap. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
// Loaded here so that the parts the screens fetch on their own are ready at once.
import "../../src/components/phone/welcome/WelcomeScene";
import "../../src/components/phone/globe/GlobeCanvas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneWelcome } from "../../src/components/phone/welcome/PhoneWelcome";
import { greetingFor, markWelcome, opensHome, welcomeDue } from "../../src/components/phone/welcome/welcome";
import { usePunchInGate } from "../../src/lib/punch-in-gate";
import { authApi } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

let host: HTMLElement;
let root: Root;
// A new person each test: the page remembers who it has welcomed.
let person = 0;
const user = (more: object = {}) => ({ id: `u${person}`, name: "Asha Rao", role: "EMPLOYEE", permissions: [], phoneDesign: { enabled: true, look: "professional", fixed: false }, ...more });
const show = async (path = "/app") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(PhoneWelcome)))));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 450));
  });
};
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => {
  person += 1;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as typeof window.matchMedia;
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  vi.spyOn(authApi, "onboardingStatus").mockResolvedValue({ blocked: false, completedAt: "2020-01-01T00:00:00Z" } as never);
  useAuthStore.setState({ user: user() as never });
  usePunchInGate.setState({ holdsOthers: false });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  useAuthStore.setState({ user: null as never });
});

describe("when it is due", () => {
  it("is once a day for each person, and first only once", () => {
    expect(welcomeDue("a", "2026-12-31")).toEqual({ due: true, first: true });
    markWelcome("a", "2026-12-31");
    expect(welcomeDue("a", "2026-12-31")).toEqual({ due: false, first: false });
    expect(welcomeDue("a", "2027-01-01")).toEqual({ due: true, first: false });
    expect(welcomeDue("b", "2026-12-31").due).toBe(true);
  });

  it("survives closed storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("closed");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("closed");
    });
    expect(welcomeDue("c", "2026-12-31").due).toBe(true);
    markWelcome("c", "2026-12-31");
    expect(welcomeDue("c", "2026-12-31").due).toBe(false);
  });

  it("is for Home only, not for a link elsewhere", () => {
    expect(opensHome("/app", "", "")).toBe(true);
    expect(opensHome("/app/tickets", "", "")).toBe(false);
    expect(opensHome("/app", "?view=figures", "")).toBe(false);
  });

  it("greets by the hour", () => {
    expect([8, 13, 20].map(greetingFor)).toEqual(["Good morning", "Good afternoon", "Good evening"]);
  });
});

describe("the welcome", () => {
  it("greets by first name, offers the looks the first time, and one tap closes it", async () => {
    await show();
    expect(dialog()?.textContent).toContain("Asha");
    expect(dialog()?.textContent).not.toContain("Rao");
    expect(document.querySelector('[role="radiogroup"]')).not.toBeNull();
    act(() => document.querySelector<HTMLButtonElement>(".pw-go")!.click());
    expect(dialog()).toBeNull();
  });

  it("closes on Escape and does not come back that day", async () => {
    await show();
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(dialog()).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await show();
    expect(dialog()).toBeNull();
  });

  it("has no look to choose where the workspace fixed one", async () => {
    useAuthStore.setState({ user: user({ phoneDesign: { enabled: true, look: "classic", fixed: true } }) as never });
    await show();
    expect(dialog()).not.toBeNull();
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it.each([
    ["the punch-in prompt is asking", () => usePunchInGate.setState({ holdsOthers: true }), "/app"],
    ["a password has to be changed", () => useAuthStore.setState({ user: user({ passwordChangeRequired: true }) as never }), "/app"],
    ["account setup is owed", () => vi.mocked(authApi.onboardingStatus).mockResolvedValue({ blocked: true } as never), "/app"],
    ["a link opens another page", () => {}, "/app/tickets"],
    ["the design is off", () => useAuthStore.setState({ user: user({ phoneDesign: undefined }) as never }), "/app"]
  ])("stays away while %s", async (_why, set, path) => {
    set();
    await show(path);
    expect(dialog()).toBeNull();
  });
});
