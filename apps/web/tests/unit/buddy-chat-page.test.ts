// @vitest-environment jsdom
/** The chat page with the engine behind it: what is shown, the reasons nothing can be written, and clearing at sign-out. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apply, send, start, stop } from "../../src/lib/buddy/engine";
import { useBuddy } from "../../src/lib/buddy/store";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import { BuddyChatPage } from "../../src/pages/BuddyChat";
import { chatView, message, status, summary } from "./buddy-fixtures";

const api = vi.hoisted(() => {
  const names = ["unread", "chats", "chat", "messages", "changes", "send", "reads", "read", "draft", "members", "contacts", "catchUp", "view", "typing", "openStream", "renew", "token", "people", "thread"];
  return Object.fromEntries(names.map((n) => [n, vi.fn()])) as Record<string, ReturnType<typeof vi.fn>>;
});
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));

let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
async function mount(path = "/app/chat/1", available = true) {
  start({ meId: "u1", status: status(available ? {} : { available: false, readOnly: true, reason: "OFF" }), recheck: async () => undefined });
  const router = createMemoryRouter(
    [
      { path: "/app/chat", element: createElement(BuddyChatPage) },
      { path: "/app/chat/:chatId", element: createElement(BuddyChatPage) }
    ],
    { initialEntries: [path] }
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle();
}
const text = () => document.body.textContent ?? "";
const meera = chatView(1).people;

beforeEach(() => {
  api.unread.mockResolvedValue({ messages: 2, requests: 0 });
  api.chats.mockResolvedValue({ chats: [summary(1, { name: "Meera Joshi" })], people: meera, cursor: null });
  api.chat.mockResolvedValue(chatView(1));
  api.messages.mockResolvedValue({ messages: [message(1, { html: "<p>Hello there</p>" }), message(2, { deleted: { byId: "u2", at: new Date().toISOString() }, html: null })], people: meera, olderMore: false, newerMore: false, changeSeq: 2 });
  api.changes.mockResolvedValue({ messages: [], people: [], changeSeq: 2, more: false });
  api.contacts.mockResolvedValue({ buddies: [], incoming: [], outgoing: [], blocked: [] });
  api.openStream.mockImplementation(() => new Promise(() => {}));
  api.draft.mockResolvedValue(undefined);
  api.view.mockResolvedValue(undefined);
  api.token.mockReturnValue(null);
});
afterEach(() => {
  act(() => root?.unmount());
  stop();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("a half-finished upload", () => {
  it("outlives a page that is built anew, and not a sign-out or another person", () => {
    const begin = (meId: string) => start({ meId, status: status({ available: false, readOnly: true, reason: "OFF" }), recheck: async () => undefined });
    const put = () => sessionStorage.setItem("buddy-uploads:u1", "[{}]");
    const there = () => sessionStorage.getItem("buddy-uploads:u1") !== null;
    begin("u1");
    put();
    stop(false, false);
    begin("u1");
    expect(there()).toBe(true);
    begin("u2");
    expect(there()).toBe(false);
    begin("u1");
    put();
    stop();
    expect(there()).toBe(false);
  });
});

describe("the chat page", () => {
  it("shows the list, the messages, a deleted one, and a message box", async () => {
    await mount();
    expect(text()).toContain("Meera Joshi");
    expect(text()).toContain("Hello there");
    expect(text()).toContain("Message deleted");
    expect(document.querySelector('[role="textbox"]')?.getAttribute("aria-label")).toBe("Message Meera Joshi");
    expect(document.querySelector('[role="log"]')).not.toBeNull();
  });

  it("explains a block in place of the message box", async () => {
    api.chat.mockResolvedValue(chatView(1, { sendBlock: "YOU_BLOCKED" }));
    await mount();
    expect(document.querySelector('[role="textbox"]')).toBeNull();
    expect(text()).toContain("You blocked this person");
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Unblock")).toBe(true);
  });

  it("when read-only says why and offers nothing to write with", async () => {
    await mount("/app/chat/1", false);
    expect(text()).toContain("switched off for your workspace");
    expect(document.querySelector('[role="textbox"]')).toBeNull();
    expect(api.openStream).not.toHaveBeenCalled();
  });

  it("says a chat that is not yours was not found", async () => {
    api.chat.mockRejectedValue({ response: { status: 404, data: { code: "BUDDY_NOT_FOUND" } } });
    api.messages.mockRejectedValue({ response: { status: 404, data: { code: "BUDDY_NOT_FOUND" } } });
    await mount();
    expect(text()).toContain("This chat was not found.");
  });

  it("shows a message on its way at once, and once only when it comes back", async () => {
    api.send.mockImplementation(() => new Promise(() => {}));
    await mount();
    act(() => send(1, "<p>On my way</p>"));
    await settle();
    expect(text()).toContain("On my way");
    const { clientId } = useBuddy.getState().outbox[0];
    act(() => apply(1, [message(3, { senderId: "u1", clientId, html: "<p>On my way</p>" })]));
    await settle();
    expect(text().split("On my way")).toHaveLength(2);
    expect(useBuddy.getState().outbox).toEqual([]);
  });

  it("does not put what arrives while you watch under 'New messages'", async () => {
    await mount();
    act(() => apply(1, [message(3, { html: "<p>Live one</p>" })]));
    await settle();
    expect(text()).toContain("Live one");
    expect(document.querySelector('[data-line="new"]')).toBeNull();
  });

  it("forgets everything at sign-out, and keeps no message text in the browser's storage", async () => {
    api.send.mockImplementation(() => new Promise(() => {}));
    await mount();
    act(() => send(1, "<p>Secret words</p>"));
    await settle();
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/Secret words|Hello there/);
    act(() => root!.unmount());
    root = undefined;
    stop();
    expect(useBuddy.getState()).toMatchObject({ meId: "", list: [], windows: {}, views: {}, outbox: [] });
    expect(useBuddyShell.getState()).toEqual({ private: null, rulesLater: false, unread: 0, mentions: 0, requests: 0, dockOpen: false });
  });

  it("starts from nothing when another person signs in", async () => {
    await mount();
    act(() => start({ meId: "u9", status: status(), recheck: async () => undefined }));
    expect(useBuddy.getState()).toMatchObject({ meId: "u9", windows: {}, views: {} });
  });
});
