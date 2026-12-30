// @vitest-environment jsdom
/** A password reset takes a person's private chat devices with it: the dialogs say so, and only where Private chat can have been used. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePrivateResetWarning } from "../../src/components/PrivateResetWarning";

const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("../../src/services/buddy-api", () => ({ BUDDY_STATUS_KEY: ["buddy", "status"], buddyApi: mocks }));
vi.mock("../../src/store/auth", () => ({ useAuthStore: (read: (s: { user: object }) => unknown) => read({ user: {} }) }));

let root: Root | undefined;
async function mount() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(WorkspacePrivateResetWarning))));
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  return document.body.textContent ?? "";
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("the warning before a password reset", () => {
  it("is there where Private chat is possible", async () => {
    mocks.status.mockResolvedValue({ privatePossible: true });
    expect(await mount()).toContain("Their private chat devices are removed, and they can't open their private messages any more.");
  });

  it("is not there anywhere else", async () => {
    mocks.status.mockResolvedValue({ reason: null });
    expect(await mount()).toBe("");
  });
});
