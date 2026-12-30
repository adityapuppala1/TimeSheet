// @vitest-environment jsdom
/** What was written is never lost silently, never sent as somebody else, and never replaced by something older. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatList } from "../../src/components/buddy/ChatList";
import { StatusLines } from "../../src/components/buddy/StatusLines";
import { useOutage } from "../../src/lib/buddy/outage";
import { ThreadPanel } from "../../src/components/buddy/ThreadPanel";
import { openChat, refreshView, saveDraft, send, start, stop } from "../../src/lib/buddy/engine";
import { useBuddy } from "../../src/lib/buddy/store";
import { keepThreadDraft, threadDraft } from "../../src/lib/buddy/thread-drafts";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, failure, leave, nothingNew, page, settle, show, showPage, signIn, text, tidy, tokenOf, upTo } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sent = (html = "<p>Hi</p>") => ({ message: message(3, { senderId: "u1", html }), changeSeq: 3, people: [] });
const outbox = () => useBuddy.getState().outbox;
const editors = () => [...document.querySelectorAll<HTMLElement>('[role="textbox"]')];

beforeEach(() => {
  answers(api);
  signIn();
});
afterEach(() => {
  tidy();
  useOutage.setState({ level: "healthy", chatPageOpen: false });
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("another person signs in on this browser", () => {
  it("nothing waiting is sent as them", async () => {
    api.token.mockReturnValue(tokenOf("u1"));
    api.send.mockRejectedValueOnce({ message: "Network Error" });
    send(1, "<p>Mine</p>");
    await settle();
    expect(outbox()).toHaveLength(1);
    api.token.mockReturnValue(tokenOf("u2"));
    api.send.mockClear();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(api.send).not.toHaveBeenCalled();
    expect(outbox()).toEqual([]);
  });

  it("not even when the token turns out to be theirs only after it is renewed", async () => {
    api.token.mockReturnValue(tokenOf("u1"));
    api.send.mockRejectedValue(failure(401));
    api.renew.mockImplementation(async () => void api.token.mockReturnValue(tokenOf("u2")));
    send(1, "<p>Mine</p>");
    await settle();
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(outbox()).toEqual([]);
  });

  it("the same person's renewed token sends it", async () => {
    api.token.mockReturnValue(tokenOf("u1"));
    api.send.mockRejectedValueOnce(failure(401)).mockResolvedValue(sent());
    send(1, "<p>Mine</p>");
    await settle();
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(outbox()).toEqual([]);
  });
});

describe("drafts", () => {
  it("one that could not be saved is not overwritten by the server's older one", async () => {
    await openChat(1);
    api.draft.mockRejectedValue({ message: "Network Error" });
    await saveDraft(1, "<p>New words</p>");
    api.chat.mockResolvedValue(chatView(1, { draft: { html: "<p>Old words</p>", updatedAt: "2026-01-01T00:00:00.000Z" }, hasDraft: true }));
    await refreshView(1);
    expect(useBuddy.getState().views[1].draft?.html).toBe("<p>New words</p>");
  });

  it("sent text does not come back with an answer that was already on its way", async () => {
    await openChat(1);
    await saveDraft(1, "<p>Hello</p>");
    let answer!: (view: unknown) => void;
    api.chat.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const refreshing = refreshView(1);
    await saveDraft(1, ""); // sent
    answer(chatView(1, { draft: { html: "<p>Hello</p>", updatedAt: "2026-01-01T00:00:00.000Z" }, hasDraft: true }));
    await refreshing;
    expect(useBuddy.getState().views[1].draft).toBeNull();
  });
});

describe("a reply in a thread", () => {
  const thread = () => createElement(ThreadPanel, { chatId: 1, rootSeq: 1, onClose: () => {} });
  beforeEach(() => api.thread.mockResolvedValue({ root: message(1), messages: [message(2, { threadSeq: 1, senderId: "u1" })], people: [], more: false, changeSeq: 2 }));

  it("is still there when the thread is opened again, and gone after sign-out", async () => {
    await openChat(1);
    await show(thread());
    const editor = (editors()[0] as unknown as { editor: { commands: { setContent: (html: string, o: object) => void } } }).editor;
    act(() => editor.commands.setContent("<p>Half a reply</p>", { emitUpdate: true }));
    leave();
    await show(thread());
    expect(editors()[0].textContent).toBe("Half a reply");
    leave();
    stop();
    expect(threadDraft(1, 1)).toBeUndefined();
  });

  it("is kept while a message in the thread is edited", async () => {
    await openChat(1);
    keepThreadDraft(1, 1, "<p>Half a reply</p>");
    await show(thread());
    const mine = document.querySelector<HTMLElement>('[data-seq="2"]')!;
    act(() => void mine.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    expect(threadDraft(1, 1)).toBe("<p>Half a reply</p>");
    expect(editors()[0].textContent).toBe("Half a reply");
  });

  it("that was not sent is named in the chat, with the way to it", async () => {
    api.send.mockRejectedValue(failure(400));
    api.messages.mockResolvedValue(page(upTo(2)));
    await showPage();
    act(() => send(1, "<p>Reply</p>", { threadSeq: 1 }));
    await settle();
    expect(text()).toContain("A reply in a thread was not sent.");
    await click(button("Open the thread"));
    expect(document.querySelector('[aria-label="Thread"]')?.textContent).toContain("Reply");
  });
});

describe("messages that can't go", () => {
  it("stay, and say why, when chat becomes read-only", async () => {
    api.send.mockImplementation(() => new Promise(() => {}));
    await showPage();
    act(() => send(1, "<p>On my way</p>"));
    act(() => start({ meId: "u1", status: status({ available: false, readOnly: true, reason: "OFF" }), recheck: async () => undefined }));
    await settle();
    expect(outbox()).toMatchObject([{ state: "failed", html: "<p>On my way</p>" }]);
    expect(text()).toContain("On my way");
    expect(text()).toContain("Not sent.");
    expect(button("Try again")).toBeUndefined();
    expect(button("Discard")).toBeDefined();
  });

  it("show in the list of chats", async () => {
    api.send.mockRejectedValue(failure(400));
    await show(createElement(ChatList, { onOpen: () => {} }));
    act(() => send(2, "<p>Hi</p>"));
    await settle();
    expect(document.querySelector('[data-chat-row="2"]')?.textContent).toContain("Message not sent");
    expect(document.querySelector('[data-chat-row="1"]')?.textContent).not.toContain("Message not sent");
  });
});

describe("what the line above a chat says", () => {
  const line = () => document.querySelector("[data-connection]");
  it("offline: messages wait", async () => {
    act(() => useOutage.setState({ level: "down" }));
    await show(createElement(StatusLines));
    expect(line()?.textContent?.trim()).toBe("You're offline. Messages will be sent when you're back.");
  });

  it("only the live line down: nothing about messages waiting, because they are sent", async () => {
    act(() => useBuddy.setState({ connection: "reconnecting" }));
    api.send.mockImplementation(() => new Promise(() => {}));
    await showPage();
    act(() => send(1, "<p>Hi</p>"));
    await settle();
    expect(line()?.textContent).toContain("reconnecting");
    expect(line()?.textContent).not.toMatch(/when you're back|will be sent/);
    expect(text()).not.toContain("Waiting to send");
  });

  it("running in another window: a real button, which works in a window that has the focus already", async () => {
    act(() => useBuddy.setState({ connection: "paused" }));
    const used = vi.fn();
    window.addEventListener("buddy-used", used);
    await show(createElement(StatusLines));
    await click(button(/Click here to use this one/));
    window.removeEventListener("buddy-used", used);
    expect(used).toHaveBeenCalled();
  });
});

it("saves what is waiting as soon as the server is back", async () => {
  await openChat(1);
  api.draft.mockRejectedValueOnce({ message: "Network Error" });
  await saveDraft(1, "<p>New words</p>");
  api.draft.mockClear();
  api.changes.mockResolvedValue(nothingNew());
  window.dispatchEvent(new Event("online"));
  await settle();
  expect(api.draft).toHaveBeenCalledWith(1, "<p>New words</p>");
});
