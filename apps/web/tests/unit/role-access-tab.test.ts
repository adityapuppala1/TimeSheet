// @vitest-environment jsdom
/** Workspace settings > Roles & access: choices are staged, checked, then saved as one; another person's save loses nothing. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoleAccessCard } from "../../src/pages/settings/RoleAccessCard";

const get = vi.fn();
const preview = vi.fn();
const save = vi.fn();
vi.mock("../../src/services/role-access-api", () => ({
  ROLE_ACCESS_KEY: ["settings", "role-access"],
  roleAccessApi: { get: () => get(), preview: (...a: unknown[]) => preview(...a), save: (...a: unknown[]) => save(...a) }
}));

const roles = ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "HR", "MANAGER", "TEAM_LEAD", "RECRUITER", "EMPLOYEE"];
const view = (version: string, denies: object = {}) => ({
  version,
  denies,
  unreadable: false,
  states: {},
  plan: { capabilities: {}, denied: [] },
  switches: {},
  people: Object.fromEntries(roles.map((r) => [r, { active: 3, held: 1 }]))
});
const refusal = (status: number, data: object) => Object.assign(new Error("refused"), { response: { status, data } });

let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount() {
  const router = createMemoryRouter([{ path: "*", element: createElement(RoleAccessCard) }], { initialEntries: ["/app/settings?tab=access"] });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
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
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset().mockResolvedValue(view("v1"));
  preview.mockReset().mockResolvedValue({
    version: "v1",
    denies: {},
    roles: [{ role: "MANAGER", people: 3, stops: [{ key: "celebrations", because: null }], starts: [], mustAlsoSwitchOn: [], loses: [], openApprovals: [], newRequests: [{ key: "leave.approvals", title: "Leave approvals", goesTo: "NOBODY", who: "Nobody can decide them." }], notCounted: [{ key: "hiring.interviews", title: "Interviews", what: "Scorecards for interviews" }], ownUndecided: [{ key: "timesheets.approvals", title: "Hours", people: [{ id: "u1", name: "Asha Sample" }] }], menu: [], states: {} }]
  });
  save.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("Roles & access", () => {
  it("stages a press, shows its effect, and saves it with the version it was made from", async () => {
    save.mockResolvedValue(view("v2", { celebrations: ["MANAGER"] }));
    await mount();
    expect(cell("MANAGER:celebrations")?.getAttribute("aria-checked")).toBe("true");
    expect(button("Review and save")).toBeUndefined();

    await press(cell("MANAGER:celebrations"));
    expect(cell("MANAGER:celebrations")?.getAttribute("aria-checked")).toBe("false");
    expect(text()).toContain("Unsaved changes for Manager");
    expect(save).not.toHaveBeenCalled();

    await press(button("Review and save"));
    expect(text()).toContain("3 people work in this role");
    expect(text()).toContain("Leave approvals: Nobody can decide them.");
    expect(text()).toContain("Hours: Asha Sample");
    expect(text()).toContain("Interviews: Scorecards for interviews");
    await press(button("Save changes"));
    expect(save).toHaveBeenCalledWith({ celebrations: ["MANAGER"] }, "v1");
    expect(button("Review and save")).toBeUndefined();
  });

  it("keeps the staged choices when somebody else saved, and puts them on the latest", async () => {
    save.mockRejectedValueOnce(refusal(409, { code: "ROLE_ACCESS_CHANGED" })).mockResolvedValue(view("v3"));
    await mount();
    await press(cell("MANAGER:celebrations"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(text()).toContain("Somebody else saved while you were working");
    expect(cell("MANAGER:celebrations")?.getAttribute("aria-checked")).toBe("false");

    get.mockResolvedValue(view("v2", { celebrations: ["EMPLOYEE"] }));
    await press(button("Load the latest"));
    expect(cell("EMPLOYEE:celebrations")?.getAttribute("aria-checked")).toBe("false");
    expect(cell("MANAGER:celebrations")?.getAttribute("aria-checked")).toBe("false");
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(save).toHaveBeenLastCalledWith({ celebrations: expect.arrayContaining(["EMPLOYEE", "MANAGER"]) }, "v2");
  });

  it("shows the server's problems and leaves the choices staged", async () => {
    save.mockRejectedValue(refusal(400, { code: "ROLE_ACCESS_INVALID", details: { problems: ["Celebrations cannot be switched off for that role."] } }));
    await mount();
    await press(cell("MANAGER:celebrations"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(text()).toContain("Celebrations cannot be switched off for that role.");
    expect(cell("MANAGER:celebrations")?.getAttribute("aria-checked")).toBe("false");
  });

  it("offers Try again when it cannot load", async () => {
    get.mockRejectedValueOnce(refusal(500, {}));
    await mount();
    expect(text()).toContain("could not be loaded");
    await press(button("Try again"));
    expect(cell("MANAGER:celebrations")).toBeTruthy();
  });
});
