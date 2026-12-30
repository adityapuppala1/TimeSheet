// @vitest-environment jsdom
/** Which screen Private chat shows in which state (components/buddy/private/PrivateGate.tsx). The engine is a made-up one. */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "../../src/store/auth";

const door = vi.hoisted(() => ({ openPrivate: vi.fn(async () => undefined), useHere: vi.fn(async () => undefined), removeDevice: vi.fn(async () => undefined), joining: vi.fn(async () => null), showChat: vi.fn(async () => undefined), onArrived: vi.fn(() => () => undefined) }));
vi.mock("../../src/lib/buddy/private/engine", () => door);
import { PrivateGate } from "../../src/components/buddy/private/PrivateGate";
import { emptyStore, usePrivate, type PrivateStore } from "../../src/lib/buddy/private/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
const is = (change: Partial<PrivateStore>) => {
  act(() => usePrivate.setState({ ...emptyStore(), ...change }, true));
  return document.body.textContent;
};
const press = (name: string) => act(async () => [...document.querySelectorAll("button")].find((one) => one.textContent === name)!.click());
const server = { mode: "TRIAL", trial: { until: "2027-01-31", peopleMax: 25 }, hereId: "d1", devices: [] } as never;
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "u1" } as never });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const router = createMemoryRouter([{ path: "/app/chat/private/:chatId", element: createElement(PrivateGate) }], { initialEntries: ["/app/chat/private/1"] });
  // Once it is open, the list of chats stands beside the private chat.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

it("opens once, and signing out doesn't open it again", () => {
  expect(door.openPrivate).toHaveBeenCalledTimes(1);
  is({ phase: "OPEN" });
  is({ phase: "CLOSED" });
  expect(door.openPrivate).toHaveBeenCalledTimes(1);
});

it("one sentence for each state, and the trial line on all of them", () => {
  const says: Partial<Record<PrivateStore["phase"], string>> = {
    OFF: "not available for your account",
    NOT_SECURE: "This needs a secure (https) address. Normal chats work as before.",
    NOT_SUPPORTED: "This browser can't open Private chat.",
    NOT_REMEMBERED: "Sign in with Remember me on your own computer to use Private chat.",
    OTHER_TAB: "Private chat is open in another tab.",
    LOST: "are gone from this browser",
    DAMAGED: "Reload the page first.",
    FAILED: "could not be opened",
    SET_UP: "Set up Private chat",
    WAITING: "Join Private chat"
  };
  for (const [phase, words] of Object.entries(says)) {
    const text = is({ phase: phase as never, server });
    expect(text).toContain(words);
    expect(text).toContain("Trial. Not reviewed. Don't write anything secret.");
    expect(text).not.toMatch(/end.to.end|secure chat|nobody can read/i);
  }
  expect(is({ phase: "OPEN", server: { mode: "STOPPED", trial: null, devices: [] } as never, stopped: true })).toMatch(/switched off.*isn't yours. Your messages are still here/);
});

it("a fault: a reload comes first, and removing asks once more", async () => {
  is({ phase: "DAMAGED", server });
  expect([...document.querySelectorAll("button")].map((one) => one.textContent)).toEqual(["Reload the page", "Remove this device"]);
  await press("Remove this device");
  expect(door.removeDevice).not.toHaveBeenCalled();
  await press("Delete them and remove this device");
  expect(door.removeDevice).toHaveBeenCalledWith("d1");
});

it("another tab, and trying again", async () => {
  is({ phase: "OTHER_TAB" });
  await press("Use it here");
  expect(door.useHere).toHaveBeenCalledTimes(1);
  is({ phase: "FAILED", problem: "NO_ANSWER" });
  await press("Try again");
  expect(door.openPrivate).toHaveBeenCalledTimes(2);
});
