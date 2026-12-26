// @vitest-environment jsdom
/** A module taken from a role closes its menu entries, pages and requests; with nothing switched off nothing changes. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ACCESS_CATALOGUE } from "@timesheet/shared";
import { describe, expect, it, vi } from "vitest";
import { useMyToday } from "../../src/components/PunchIn";
import { isVisible, nav } from "../../src/components/Sidebar";
import { IfModule } from "../../src/components/access/IfModule";
import { PartClosed } from "../../src/components/access/PartClosed";
import { homeModules } from "../../src/lib/home-modules";
import { moduleAllowed, moduleOpen, pageAllowed, pageClosedBy } from "../../src/lib/module-access";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn(async () => ({ data: {} }));
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...(a as [])), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: { baseURL: "/api" } }
}));

const viewer = (deniedModules: string[], role = "MANAGER") => ({ role, permissions: ["tickets:view", "timesheets:approve"], deniedModules });
const signIn = (deniedModules: string[]) => useAuthStore.setState({ user: { id: "u1", name: "Meera Test", ...viewer(deniedModules) } as never, hydrated: true } as never);

async function mount(node: ReturnType<typeof createElement>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: new QueryClient() }, node));
  });
  return { host, done: () => act(() => root.unmount()) };
}

describe("menus and pages", () => {
  it("an empty list changes nothing", () => {
    for (const item of nav) expect(pageAllowed(viewer([]), item.to), item.to).toBe(true);
    expect(Object.values(homeModules({ id: "u1", permissions: ["reports:view"], deniedModules: [] })).every(Boolean)).toBe(true);
  });

  it("closes the menu entry and the direct address of a lost module", () => {
    const user = viewer(["tickets", "tickets.items", "tickets.my_work"]);
    const item = nav.find((n) => n.to === "/app/tickets")!;
    expect(isVisible(item, viewer([]))).toBe(true);
    expect(isVisible(item, user)).toBe(false);
    expect(pageAllowed(user, "/app/tickets?open=abc")).toBe(false);
    expect(pageAllowed(user, "/app/timesheet")).toBe(true);
  });

  it("drops Change Management once the workspace is known to have it off", () => {
    const item = nav.find((n) => n.to === "/app/changes")!;
    const menu = (changesOff?: boolean) => isVisible(item, viewer([]), undefined, false, false, false, { entitled: false, enabled: false, changesOff });
    expect(menu()).toBe(true);
    expect(menu(true)).toBe(false);
  });

  it("closes what the workspace has switched off, for everybody but super admins", () => {
    const closed = { ...viewer([]), closedModules: ["ai.ask", "ai.helpers", "ai.agents"] };
    const menu = (user: ReturnType<typeof viewer>, to: string) => isVisible(nav.find((n) => n.to === to)!, user);
    for (const to of ["/app/ask-ai", "/app/agents"]) {
      expect(menu(viewer([]), to), to).toBe(true);
      expect(menu(closed, to), to).toBe(false);
      expect(menu({ ...closed, role: "SUPER_ADMIN" }, to), to).toBe(true);
    }
    // Workflows run without AI, and what AI did before stays readable.
    for (const to of ["/app/studio", "/app/ai-activity", "/app/proposals"]) expect(menu(closed, to), to).toBe(menu(viewer([]), to));
    expect(menu(closed, "/app/studio")).toBe(true);
    expect(pageAllowed(closed, "/app/ai-activity?source=AI")).toBe(true);
    // Losing the module itself is another matter.
    expect(pageAllowed(viewer(["ai.agents"]), "/app/ai-activity")).toBe(false);
    expect(moduleOpen(closed, "ai.ask")).toBe(false);
    expect(moduleAllowed(closed, "ai.ask")).toBe(true);
    expect(pageAllowed(closed, "/app/tickets")).toBe(true);
  });

  it("leaves modules whose old records stay readable to their own menu rule", () => {
    expect(pageAllowed({ ...viewer([]), closedModules: ["probation", "exits.manage", "hiring.jobs"] }, "/app/people/exits")).toBe(true);
    expect(pageAllowed({ ...viewer([]), closedModules: ["probation"] }, "/app/people/probation")).toBe(true);
  });

  it("says why a page is closed: the plan, the workspace or the role", () => {
    const lost = viewer(["ai.ask"]);
    expect(pageClosedBy(lost, "/app/ask-ai")).toBe("role");
    expect(pageClosedBy({ ...lost, planModules: ["ai.ask"] }, "/app/ask-ai")).toBe("plan");
    expect(pageClosedBy({ ...viewer([]), closedModules: ["ai.ask"] }, "/app/ask-ai")).toBe("workspace");
  });

  it("keeps the roster tab when only punch-in is off", () => {
    const user = viewer(["attendance.punch"]);
    expect(pageAllowed(user, "/app/attendance?tab=roster")).toBe(true);
    expect(moduleAllowed(user, "attendance.punch")).toBe(false);
  });

  it("keeps Home's cards in step with the modules", () => {
    const home = homeModules(viewer(["timesheets.log", "tickets.items"]));
    expect(home).toMatchObject({ log: false, dailyStatus: false, tickets: false, hours: true });
  });

  it("asks for no hours when the role neither logs, approves nor reports them", () => {
    const hr = { id: "u1", role: "HR_ADMIN", permissions: ["hr:view"], deniedModules: ["timesheets.log"] };
    expect(homeModules(hr)).toMatchObject({ hours: false, mine: false });
    expect(homeModules({ ...hr, permissions: ["reports:view"] }).hours).toBe(true);
    expect(homeModules({ ...hr, deniedModules: [] }).hours).toBe(true);
  });

  it("says that a settings tab is not for this role, or not in the plan", () => {
    signIn(["attendance.setup"]);
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(createElement(PartClosed, { part: "attendance.setup" })));
    expect(host.textContent).toContain("is not available for your role");
    act(() => useAuthStore.setState((s) => ({ user: { ...s.user, planModules: ["attendance.setup"] } as never })));
    expect(host.textContent).toContain("is not in your plan");
    act(() => root.unmount());
  });

  it("every module the web app asks about exists in the catalogue", () => {
    const known = new Set<string>(ACCESS_CATALOGUE.map((entry) => entry.key));
    const src = join(__dirname, "../../src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
    const asked = files.flatMap((f) =>
      [...readFileSync(join(src, f), "utf8").matchAll(/(?:module(?:Allowed|Open)\([^,()]+,\s*|useModule(?:Allowed|Open)\(|IfModule module=)"([^"]+)"/g)].map((m) => `${f}: ${m[1]}`)
    );
    expect(asked.length).toBeGreaterThan(10);
    expect(asked.filter((line) => !known.has(line.split(": ")[1]))).toEqual([]);
  });
});

describe("what is not drawn is not asked for", () => {
  function Today() {
    useMyToday();
    return null;
  }

  it("does not read today's punch status without punch-in", async () => {
    signIn(["attendance.punch"]);
    get.mockClear();
    const off = await mount(createElement(Today));
    expect(get).not.toHaveBeenCalled();
    off.done();
    signIn([]);
    const on = await mount(createElement(Today));
    expect(get).toHaveBeenCalledWith("/attendance/me/today");
    on.done();
  });

  it("IfModule draws its children only while the module is there", async () => {
    signIn(["probation"]);
    const view = await mount(createElement("div", null, createElement(IfModule, { module: "probation", children: "Probation reviews" }), createElement(IfModule, { module: "celebrations", children: "Birthdays" })));
    expect(view.host.textContent).toBe("Birthdays");
    view.done();
  });
});
