// @vitest-environment jsdom
/** "Entitlements by tier": a save goes out with the version it was made from, and a colleague's save in between is said so. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn(), error: vi.fn() }));
vi.mock("../../src/services/platform-admin-api", async (actual) => ({ ...(await actual<object>()), platformAdminPlanTierApi: { list: m.list, update: m.update } }));
vi.mock("../../src/pages/platform-admin/PlanModules", () => ({ PlanModules: () => null }));
vi.mock("../../src/components/ui/toaster", () => ({ toast: { success: vi.fn(), error: m.error } }));
const { PlatformAdminPlanTiers } = await import("../../src/pages/platform-admin/PlanTiers");

const row = (version: string, seatLimit: number) => ({ tier: "TEAM", version, seatLimit, aiMonthlyBudgetCeilingUsd: "50", allowedSsoProviders: [], allowedChatPlatforms: [], listPricePerSeatMinor: null });
let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
/** The first field with this value; the page draws a table for wide screens and cards for narrow ones. */
const field = (value: string) => [...document.querySelectorAll<HTMLInputElement>("input[type=number]")].find((i) => i.value === value);
const save = async () => {
  const button = [...document.querySelectorAll("button")].find((b) => /^save/i.test(b.textContent?.trim() ?? ""));
  expect(button).toBeTruthy();
  act(() => button!.click());
  await settle();
};
const type = (from: string, value: string) => {
  const input = field(from)!;
  expect(input, `a field with ${from}`).toBeTruthy();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

it("sends the version, and loads the latest when somebody else saved", async () => {
  m.list.mockResolvedValue([row("v1", 10)]);
  m.update.mockRejectedValueOnce(Object.assign(new Error("refused"), { response: { status: 409, data: { code: "PLAN_TIER_CHANGED" } } })).mockResolvedValue({});
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client }, createElement(PlatformAdminPlanTiers)))));
  await settle();
  type("10", "20");
  m.list.mockResolvedValue([row("v2", 15)]);
  await save();
  expect(m.update).toHaveBeenLastCalledWith("TEAM", { seatLimit: 20, version: "v1" });
  expect(m.error).toHaveBeenCalledWith("Somebody else saved while you were working", expect.anything());
  type("15", "20");
  await save();
  expect(m.update).toHaveBeenLastCalledWith("TEAM", { seatLimit: 20, version: "v2" });
});
