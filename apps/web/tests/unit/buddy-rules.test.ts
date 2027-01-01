// @vitest-environment jsdom
/** The rules stand in front of the chats until they are accepted. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BuddyRoute } from "../../src/components/buddy/BuddyShell";
import { RulesNotice } from "../../src/components/buddy/ChatRules";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import { useAuthStore } from "../../src/store/auth";
import { status } from "./buddy-fixtures";

const mocks = vi.hoisted(() => ({ status: vi.fn(), accept: vi.fn() }));
vi.mock("../../src/services/buddy-api", () => ({ BUDDY_STATUS_KEY: ["buddy", "status"], buddyApi: { status: mocks.status } }));
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: { acceptRules: mocks.accept } }));
vi.mock("../../src/pages/BuddyChat", () => ({ BuddyChatPage: () => createElement("div", null, "The chats", createElement(RulesNotice)) }));

let root: Root;
const settle = async () => {
  for (let i = 0; i < 40 && !/Before you|The chats/.test(document.body.textContent ?? ""); i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
};
const press = async (n = 0) => {
  await act(async () => document.querySelectorAll("button")[n].click());
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
};
beforeEach(async () => {
  mocks.accept.mockReset();
  useBuddyShell.setState({ rulesLater: false });
  mocks.status.mockResolvedValue({ ...status(), askRules: true });
  useAuthStore.setState({ user: { id: "u1" } as never });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(BuddyRoute, { page: "chat" })))));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

it("shows the rules, and the chats once they are accepted", async () => {
  expect(document.querySelectorAll("li")).toHaveLength(4);
  expect(document.body.textContent).not.toContain("The chats");
  mocks.accept.mockResolvedValue(undefined);
  await press();
  await settle();
  expect(mocks.accept).toHaveBeenCalledWith({ version: 1 });
  expect(document.body.textContent).toContain("The chats");
});

it("stays, and says so, when it was not saved", async () => {
  mocks.accept.mockRejectedValue(new Error("offline"));
  await press();
  expect(document.querySelector("[role=alert]")?.textContent).toBeTruthy();
  expect(document.querySelector("button")!.disabled).toBe(false);
  expect(document.body.textContent).not.toContain("The chats");
});

it("lets them read without accepting, and come back to the rules", async () => {
  await press(1);
  await settle();
  expect(mocks.accept).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("The chats");
  await press();
  expect(document.body.textContent).toContain("Before you start chatting");
});
