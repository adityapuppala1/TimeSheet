// @vitest-environment jsdom
/** The short menu has the project tree while somebody is on Tickets, and only then. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { api } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

let Sidebar: typeof import("../../src/components/Sidebar").Sidebar;
// Loading the sidebar pulls in most of the app, which can pass the test time limit on a busy machine.
beforeAll(async () => {
  Sidebar = (await import("../../src/components/Sidebar")).Sidebar;
}, 60_000);

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  vi.stubGlobal("matchMedia", (query: string) => ({ media: query, matches: query.includes("min-width"), addEventListener: () => undefined, removeEventListener: () => undefined }));
  localStorage.clear();
  api.defaults.adapter = async (config) => {
    if (config.url !== "/projects") throw Object.assign(new Error("refused"), { response: { status: 403, data: {} } });
    return { data: [{ id: "p1", name: "Orion billing", modules: [] }], status: 200, statusText: "OK", headers: {}, config };
  };
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

async function tree(path: string, permissions: string[]) {
  useAuthStore.setState({ user: { id: "me", name: "Asha Test", role: "EMPLOYEE", permissions, deniedModules: [], heldRoles: [] } as never, hydrated: true } as never);
  const router = createMemoryRouter([{ path: "*", element: createElement(Sidebar) }], { initialEntries: [path] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, createElement(TooltipProvider, null, createElement(RouterProvider, { router })))));
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const found = document.querySelector('[data-tour="project-tree"]');
  act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";
  return found?.textContent ?? "";
}

it("shows it on Tickets, to somebody who may open Tickets", async () => {
  expect(await tree("/app/tickets", ["tickets:view"])).toContain("Orion billing");
  expect(await tree("/app/history", ["tickets:view"])).toBe("");
  expect(await tree("/app/tickets", [])).toBe("");
});
