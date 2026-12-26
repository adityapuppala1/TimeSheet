// @vitest-environment jsdom
/** One workspace's limits and features outside the Modules table: saved with the version they were read at. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FeatureOverridesCard } from "../../src/pages/platform-admin/OrgProfile";

const mocks = vi.hoisted(() => ({ featureOverrides: vi.fn(), saveFeatureOverrides: vi.fn() }));
vi.mock("../../src/services/platform-admin-api", async (actual) => ({ ...(await actual<object>()), platformAlertsApi: mocks }));

const view = (version: string, overrides: object) => ({
  organizationId: "o1", slug: "acme", effectiveTier: "TEAM", version, overrides, classified: [], grants: [],
  available: [{ key: "faceVerificationEnabled", kind: "boolean", tierValue: true }]
});
let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const press = async (name: string) => {
  const el = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  expect(el, name).toBeTruthy();
  act(() => el!.click());
  await settle();
};
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

it("says so when somebody else saved, keeps nothing half-saved, and starts again from the latest", async () => {
  mocks.featureOverrides.mockResolvedValue(view("v1", { faceVerificationEnabled: false }));
  mocks.saveFeatureOverrides.mockRejectedValueOnce(Object.assign(new Error("refused"), { response: { status: 409, data: { code: "FEATURE_OVERRIDES_CHANGED" } } })).mockResolvedValue(view("v3", {}));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(FeatureOverridesCard, { orgId: "o1" }))));
  await settle();
  await press("Edit overrides");
  await press("Save overrides");
  expect(mocks.saveFeatureOverrides).toHaveBeenLastCalledWith("o1", { faceVerificationEnabled: false }, "v1", false);
  expect(document.body.textContent).toContain("Somebody else saved while you were working");
  mocks.featureOverrides.mockResolvedValue(view("v2", {}));
  await press("Load the latest");
  await press("Save overrides");
  expect(mocks.saveFeatureOverrides).toHaveBeenLastCalledWith("o1", {}, "v2", false);
});
