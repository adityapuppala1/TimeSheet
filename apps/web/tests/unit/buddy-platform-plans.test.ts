// @vitest-environment jsdom
/** Platform console > Modules by plan and one workspace's Modules: Starter can never have Buddy Chat, and the screens say so. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BUDDY_NEVER_REASON, PLAN_ACCESS_COLUMNS } from "@timesheet/shared";
import { FeatureOverridesCard } from "../../src/pages/platform-admin/OrgProfile";
import { PlanModules } from "../../src/pages/platform-admin/PlanModules";
import { WorkspaceModules } from "../../src/pages/platform-admin/WorkspaceModules";

const mocks = vi.hoisted(() => ({ get: vi.fn(), org: vi.fn(), featureOverrides: vi.fn() }));
vi.mock("../../src/services/platform-admin-api", async (actual) => ({ ...(await actual<object>()), planAccessApi: mocks, platformAlertsApi: mocks }));

/** As if somebody had stored "on" for every column, Starter included. */
const all = Object.fromEntries(PLAN_ACCESS_COLUMNS.map((c) => [c, true]));
const row = (tier: string) => ({ tier, version: "v1", capabilities: all, denies: [], limits: {}, workspaces: 1 });

let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount<P extends object>(component: FunctionComponent<P>, props: P) {
  const router = createMemoryRouter([{ path: "*", element: createElement(component, props) }]);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle();
}
const cell = (id: string) => document.querySelector(`[data-access-cell="${id}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

it("shows Buddy Chat off and locked for Starter, with the reason, and open for Team", async () => {
  mocks.get.mockResolvedValue({ tiers: [row("STARTER"), row("TEAM"), row("ENTERPRISE")] });
  await mount(PlanModules, { canEdit: true });
  const starter = cell("STARTER:buddy");
  expect(starter?.getAttribute("aria-checked")).toBe("false");
  expect(starter?.getAttribute("aria-disabled")).toBe("true");
  expect(starter?.getAttribute("aria-description")).toContain(BUDDY_NEVER_REASON);
  expect(cell("TEAM:buddy")?.getAttribute("aria-checked")).toBe("true");
  expect(cell("TEAM:buddy")?.getAttribute("aria-disabled")).toBeNull();
});

it("shows a Starter workspace without Buddy Chat even when an older exception says on, and offers no way to add it", async () => {
  const exceptions = { capabilities: { buddyChatEnabled: true }, parts: { buddy: true } };
  mocks.org.mockResolvedValue({ version: "v1", tier: "STARTER", onTrial: false, tierChoice: { capabilities: { ...all, buddyChatEnabled: false }, denies: [] }, exceptions, limits: {} });
  await mount(WorkspaceModules, { orgId: "o1", canEdit: true });
  const rows = document.querySelector('[data-access-row="buddy"]');
  expect(rows?.textContent).toContain("Buddy Chat");
  const state = cell("workspace:buddy") ?? rows;
  expect(state?.textContent).not.toContain("Always");
  expect(rows?.querySelectorAll("td")[0]?.textContent).toBe("Off");
  expect(rows?.querySelectorAll("td")[1]?.textContent).toBe("Off");
});

it("shows a stored On on Starter as on with no effect", async () => {
  const exceptions = { capabilities: { buddyChatEnabled: true }, parts: { buddy: true } };
  mocks.org.mockResolvedValue({ version: "v1", tier: "STARTER", onTrial: false, tierChoice: { capabilities: { ...all, buddyChatEnabled: false }, denies: [] }, exceptions, limits: {} });
  await mount(WorkspaceModules, { orgId: "o1", canEdit: true });
  expect(document.querySelector('[data-access-row="buddy"]')?.textContent).toContain("On (no effect on this plan)");
});

it("says of no part of Buddy Chat that it is not built yet: files and AI help work", async () => {
  mocks.get.mockResolvedValue({ tiers: [row("STARTER"), row("TEAM"), row("ENTERPRISE")] });
  await mount(PlanModules, { canEdit: true });
  expect(document.body.textContent).not.toContain("available yet");
});

it("shows a Starter workspace's kept Buddy limit as without effect, never as a grant, and can clear it", async () => {
  mocks.featureOverrides.mockResolvedValue({ organizationId: "o1", slug: "acme", effectiveTier: "STARTER", version: "v1", overrides: { buddyStorageMb: 500 }, classified: [{ key: "buddyStorageMb", overrideValue: 500, tierValue: 0, effect: "grant" }], grants: [], available: [] });
  await mount(FeatureOverridesCard, { orgId: "o1" });
  expect(document.body.textContent).toContain("No effect on Starter");
  expect(document.body.textContent).not.toContain("grants beyond plan");
  act(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Edit overrides")!.click());
  await settle();
  expect(document.body.textContent).toContain("500, no effect on Starter");
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Clear Buddy Chat: chat storage (MB)"]')!.click());
  await settle();
  expect(document.body.textContent).not.toContain("no effect on Starter");
});

it("names the Buddy Chat limits in words among one workspace's overrides", async () => {
  mocks.featureOverrides.mockResolvedValue({ organizationId: "o1", slug: "acme", effectiveTier: "TEAM", version: "v1", overrides: {}, classified: [], grants: [], available: [{ key: "buddyStorageMb", kind: "quota", tierValue: 10240 }] });
  await mount(FeatureOverridesCard, { orgId: "o1" });
  act(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Edit overrides")!.click());
  await settle();
  expect(document.body.textContent).toContain("Buddy Chat: chat storage (MB)");
});
