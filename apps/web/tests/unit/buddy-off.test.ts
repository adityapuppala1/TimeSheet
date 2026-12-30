// @vitest-environment jsdom
/** With the module off, a page asks for the status and nothing else, and no Buddy Chat code is loaded. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuddyHost, BuddyRoute, BuddyTopButton } from "../../src/components/buddy/BuddyShell";
import { useAuthStore } from "../../src/store/auth";
import { status } from "./buddy-fixtures";

const mocks = vi.hoisted(() => ({ status: vi.fn(), loaded: [] as string[], fetch: vi.fn() }));
vi.mock("../../src/services/buddy-api", () => ({ BUDDY_STATUS_KEY: ["buddy", "status"], buddyApi: { status: mocks.status } }));
vi.mock("../../src/components/buddy/BuddyRuntime", () => (mocks.loaded.push("runtime"), { BuddyRuntime: () => null }));
vi.mock("../../src/pages/BuddyChat", () => (mocks.loaded.push("chat"), { BuddyChatPage: () => null }));
vi.mock("../../src/pages/BuddyPeople", () => (mocks.loaded.push("people"), { BuddyPeoplePage: () => null }));

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("module off", () => {
  it("shows nothing and loads nothing", async () => {
    mocks.status.mockResolvedValue(status({ available: false, readOnly: false, reason: "OFF" }));
    vi.stubGlobal("fetch", mocks.fetch);
    useAuthStore.setState({ user: { id: "u1" } as never });
    const router = createMemoryRouter(
      [{ path: "*", element: createElement(Fragment, null, createElement(BuddyTopButton), createElement(BuddyHost), createElement(BuddyRoute, { page: "chat" })) }],
      { initialEntries: ["/app/chat"] }
    );
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router }))));
    for (let i = 0; i < 3; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect(document.body.textContent).toContain("not available for your account");
    expect(document.querySelector("button")).toBeNull();
    expect(mocks.status).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.loaded).toEqual([]);
  });
});
