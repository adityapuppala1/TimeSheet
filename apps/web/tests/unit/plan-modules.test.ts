// @vitest-environment jsdom
/** Platform console: "Modules by plan" and one workspace's "Modules": staged, checked with the server, saved with the version it was made from. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planItemTitle } from "@timesheet/shared";
import { PlanModules } from "../../src/pages/platform-admin/PlanModules";
import { WorkspaceModules } from "../../src/pages/platform-admin/WorkspaceModules";

const mocks = vi.hoisted(() => ({ get: vi.fn(), preview: vi.fn(), save: vi.fn(), org: vi.fn(), previewOrg: vi.fn(), saveOrg: vi.fn() }));
vi.mock("../../src/services/platform-admin-api", () => ({ planAccessApi: mocks }));

type Denies = Partial<Record<"STARTER" | "TEAM" | "ENTERPRISE", string[]>>;
const tiers = (version: string, denies: Denies = {}) => ({
  tiers: (["STARTER", "TEAM", "ENTERPRISE"] as const).map((tier) => ({ tier, version: `${tier}-${version}`, capabilities: {}, denies: denies[tier] ?? [], limits: {}, workspaces: 2 }))
});
const orgView = (version: string, over: object = {}) => ({ organizationId: "o1", version, tier: "TEAM", onTrial: false, tierChoice: { capabilities: {}, denies: ["celebrations"] }, exceptions: { capabilities: {}, parts: {} }, limits: {}, ...over });
const refusal = (status: number, data: object) => Object.assign(new Error("refused"), { response: { status, data } });

let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(element: ReactElement) {
  const router = createMemoryRouter([{ path: "*", element }], { initialEntries: ["/platform-admin/plan-tiers"] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle();
}
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const press = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => (el as HTMLElement).click());
  await settle();
};
const cell = (id: string) => document.querySelector(`[data-access-cell="${id}"]`);
const checked = (id: string) => cell(id)?.getAttribute("aria-checked");
const text = () => document.body.textContent ?? "";
/** Radix opens a select on pointer down, which jsdom has no layout for; the keyboard works. */
async function choose(label: string, option: string) {
  const trigger = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  trigger.focus();
  act(() => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
  const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === option);
  expect(item).toBeTruthy();
  item!.focus();
  act(() => void item!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  Element.prototype.scrollIntoView = () => {};
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.get.mockResolvedValue(tiers("v1"));
  mocks.preview.mockResolvedValue({ version: "TEAM-v1", stops: [{ key: "celebrations", because: null }], starts: [], loses: [], unlisted: { stops: ["hrmsLeaveEncashmentEnabled"], starts: [] }, workspaces: { total: 2, affected: 1 } });
  mocks.org.mockResolvedValue(orgView("v1"));
  mocks.previewOrg.mockResolvedValue({ version: "v1", stops: [], starts: ["celebrations"], loses: [], unlisted: { stops: [], starts: [] }, beyondPlan: ["celebrations"] });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("Modules by plan", () => {
  const mountPlans = (canEdit = true) => mount(createElement(PlanModules, { canEdit }));

  it("stages a press for one plan, shows who it reaches, and saves only that plan", async () => {
    mocks.save.mockResolvedValue(tiers("v2", { TEAM: ["celebrations"] }));
    await mountPlans();
    await press(cell("TEAM:celebrations"));
    expect(checked("TEAM:celebrations")).toBe("false");
    expect(checked("STARTER:celebrations")).toBe("true");
    expect(text()).toContain("Unsaved changes for Team");
    expect(mocks.save).not.toHaveBeenCalled();

    await press(button("Review and save"));
    expect(text()).toContain("1 of 2 workspaces on this plan is affected. The others have an exception");
    expect(text()).toContain("Nothing is deleted");
    expect(text()).toContain(planItemTitle("hrmsLeaveEncashmentEnabled"));
    // The console's own colour, never the workspace's.
    for (const name of ["Review and save", "Save changes"]) expect(button(name)?.className, name).toContain("bg-accent");
    await press(button("Save changes"));
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith("TEAM", expect.objectContaining({ denies: ["celebrations"] }), "TEAM-v1");
    expect(checked("TEAM:celebrations")).toBe("false");
    expect(button("Review and save")).toBeUndefined();
  });

  it("asks before something else stops with it, and staging and undoing leaves nothing unsaved", async () => {
    await mountPlans();
    await press(cell("TEAM:leave"));
    expect(text()).toContain("Take Leave out of Team?");
    expect(text()).toContain("Also stops");
    await press(button("Switch off"));
    expect(checked("TEAM:leave")).toBe("false");
    await press(button("Discard"));
    expect(checked("TEAM:leave")).toBe("true");
    await press(cell("TEAM:celebrations"));
    await press(cell("TEAM:celebrations"));
    expect(button("Review and save")).toBeUndefined();
  });

  it("puts the staged choices on the latest when somebody else saved", async () => {
    mocks.save.mockRejectedValueOnce(refusal(409, { code: "PLAN_ACCESS_CHANGED" })).mockResolvedValue(tiers("v3"));
    await mountPlans();
    await press(cell("TEAM:celebrations"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(text()).toContain("Somebody else saved while you were working");
    mocks.get.mockResolvedValue(tiers("v2", { STARTER: ["celebrations"] }));
    await press(button("Load the latest"));
    expect(checked("STARTER:celebrations")).toBe("false");
    expect(checked("TEAM:celebrations")).toBe("false");
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(mocks.save).toHaveBeenLastCalledWith("TEAM", expect.anything(), "TEAM-v2");
  });

  it("never offers to leave out administration, and lets a reader only look", async () => {
    await mountPlans(false);
    expect(text()).toContain("You can look at this");
    await press(cell("TEAM:celebrations"));
    expect(checked("TEAM:celebrations")).toBe("true");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(document.querySelector('[data-access-cell="TEAM:admin"]')).toBeNull();
  });

  it("offers Try again when it cannot load", async () => {
    mocks.get.mockRejectedValueOnce(refusal(500, {}));
    await mountPlans();
    expect(text()).toContain("The modules could not be loaded");
    await press(button("Try again"));
    expect(cell("TEAM:celebrations")).toBeTruthy();
  });
});

describe("The modules of one workspace", () => {
  const mountOrg = (canEdit = true) => mount(createElement(WorkspaceModules, { orgId: "o1", canEdit }));

  it("gives a part its plan leaves out only after a yes, and saves it as an exception", async () => {
    mocks.saveOrg.mockResolvedValue(orgView("v2", { exceptions: { capabilities: {}, parts: { celebrations: true } } }));
    await mountOrg();
    expect(text()).toContain("No exceptions");
    await choose("Celebrations for this workspace", "On");
    expect(checked("workspace:celebrations")).toBe("true");
    expect(checked("plan:celebrations")).toBe("false");
    await press(button("Review and save"));
    expect((button("Save changes") as HTMLButtonElement).disabled).toBe(true);
    await press(document.querySelector("#beyond-plan"));
    await press(button("Save changes"));
    expect(mocks.saveOrg).toHaveBeenCalledWith("o1", { capabilities: {}, parts: { celebrations: true } }, "v1", true);
    expect(text()).toContain("1 part has its own setting.");
  });

  it("can only be read without the right", async () => {
    await mountOrg(false);
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Celebrations for this workspace"]');
    expect(trigger?.disabled).toBe(true);
  });
});
