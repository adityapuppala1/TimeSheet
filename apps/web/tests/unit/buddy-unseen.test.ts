// @vitest-environment jsdom
/** What must not pass by unnoticed: new replies in threads, replies not loaded yet, and messages that arrive while the tab is hidden. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendHealthGate } from "../../src/components/BackendHealthGate";
import { BuddyRuntime } from "../../src/components/buddy/BuddyRuntime";
import { loadThread, pullChanges, send } from "../../src/lib/buddy/engine";
import { useBuddy } from "../../src/lib/buddy/store";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import { useAuthStore } from "../../src/store/auth";
import { chatView, message } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, nothingNew, page, settle, show, showPage, signIn, text, tidy, upTo } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
const health = vi.hoisted(() => ({ level: "healthy" }));
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
vi.mock("../../src/hooks/use-backend-health", () => ({ useBackendHealth: () => ({ level: health.level, lastOkAt: null, newServerVersion: null, checkNow: () => {} }) }));
for (const name of API_NAMES) api[name] = vi.fn();

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const box = () => document.querySelector<HTMLElement>('[role="log"]')!;
const line = () => document.querySelector<HTMLElement>('[data-line="new"]');
const bar = () => document.querySelector<HTMLElement>("[data-thread-news]");
const fresh = () => document.querySelector("[data-new-replies]");
const thread = (lastSeq: number, lastMine = false) => ({ count: 1, lastAt: new Date().toISOString(), lastSeq, lastMine });
const changes = (messages: ReturnType<typeof message>[], changeSeq: number) => ({ ...nothingNew(changeSeq), messages });
const arrive = async (messages: ReturnType<typeof message>[], changeSeq: number) => {
  api.changes.mockResolvedValueOnce(changes(messages, changeSeq));
  await act(() => pullChanges(1));
  await settle();
};

beforeEach(() => {
  health.level = "healthy";
  answers(api);
  signIn();
});
afterEach(() => {
  tidy();
  useBuddyShell.setState({ dockOpen: false });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("new replies in a thread", () => {
  beforeEach(() => {
    api.thread.mockImplementation(async () => ({ root: message(1, { thread: thread(3) }), messages: [message(3, { threadSeq: 1 })], people: [], more: false }));
  });

  it("are marked on the reply button until the thread is opened", async () => {
    await showPage();
    expect(fresh()).toBeNull();
    await arrive([message(1, { thread: thread(3), changeSeq: 3 }), message(3, { threadSeq: 1 })], 3);
    expect(fresh()).not.toBeNull();
    await click(button(/1 reply/));
    expect(fresh()).toBeNull();
    // Another change to the first message does not bring the mark back.
    await arrive([message(1, { thread: thread(3), changeSeq: 4 })], 4);
    expect(fresh()).toBeNull();
  });

  it("that came before the chat was opened count from what had been read then", async () => {
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 4, lastReadSeq: 2 }));
    api.messages.mockResolvedValue(page([message(1, { thread: thread(4) }), message(2)]));
    await showPage();
    expect(fresh()).not.toBeNull();
  });

  it("are not new when you wrote the newest, or had read it", async () => {
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 4, lastReadSeq: 3 }));
    api.messages.mockResolvedValue(page([message(1, { thread: thread(3) }), message(2, { thread: thread(4, true) })]));
    await showPage();
    expect(fresh()).toBeNull();
  });

  it("whose first message is not loaded get a line with a way to the thread", async () => {
    api.messages.mockResolvedValue(page(upTo(20, 11), { olderMore: true }));
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 20, lastReadSeq: 20 }));
    api.changes.mockResolvedValue(nothingNew(20));
    const { router } = await showPage();
    expect(bar()).toBeNull();
    await arrive([message(1, { thread: thread(21), changeSeq: 21 }), message(21, { threadSeq: 1 })], 21);
    expect(bar()?.textContent).toContain("New replies in a thread");
    await click(button("Open"));
    expect(router.state.location.search).toBe("?thread=1");
    expect(bar()).toBeNull();
  });

  it("whose first message is scrolled away get the line, and lose it when it is on screen", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.seq ?? 0) * 40; });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
    api.messages.mockResolvedValue(page(upTo(20)));
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 20, lastReadSeq: 20 }));
    api.changes.mockResolvedValue(nothingNew(20));
    await showPage();
    await arrive([message(1, { thread: thread(21), changeSeq: 21 })], 21);
    expect(bar()).not.toBeNull();
    box().scrollTop = 0;
    act(() => void box().dispatchEvent(new Event("scroll", { bubbles: true })));
    await settle();
    expect(bar()).toBeNull();
  });
});

describe("a long thread", () => {
  const replies = (from: number, to: number) => upTo(to, from).map((m) => ({ ...m, threadSeq: 1 }));
  const held = () => useBuddy.getState().thread!.messages.map((m) => m.seq);

  beforeEach(async () => {
    api.thread.mockResolvedValue({ root: message(1, { thread: thread(3) }), messages: replies(3, 4), people: [], more: true });
    await showPage("/app/chat/1?thread=1");
  });

  it("takes no later reply while there are more pages, so the next page leaves no hole", async () => {
    await arrive(replies(9, 9), 9);
    expect(held()).toEqual([3, 4]);
    api.thread.mockClear();
    api.thread.mockResolvedValue({ root: message(1), messages: replies(5, 9), people: [], more: false });
    await act(() => loadThread());
    expect(api.thread).toHaveBeenCalledWith(1, 1, 4);
    expect(held()).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });

  it("shows your own reply at once, after the way to the others, and still asks from the last loaded one", async () => {
    api.send.mockResolvedValue({ message: message(30, { threadSeq: 1, senderId: "u1", html: "<p>my answer</p>" }), people: [] });
    act(() => void send(1, "<p>my answer</p>", { threadSeq: 1 }));
    await settle();
    expect(text()).toContain("my answer");
    expect(text().indexOf("Show more replies")).toBeLessThan(text().indexOf("my answer"));
    api.thread.mockClear();
    await act(() => loadThread());
    expect(api.thread).toHaveBeenCalledWith(1, 1, 4);
  });
});

describe("a hidden tab", () => {
  const visibility = async (value: string) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
  };
  beforeEach(() => {
    const rows = (el: HTMLElement) => [...(el.closest('[role="log"]')?.querySelectorAll<HTMLElement>("[data-seq], [data-line]") ?? [])];
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Math.max(0, rows(this).indexOf(this)) * 40; });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return Math.max(400, this.querySelectorAll("[data-seq], [data-line]").length * 40); });
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 20, lastReadSeq: 20 }));
    api.messages.mockResolvedValue(page(upTo(20)));
    api.changes.mockResolvedValue(nothingNew(20));
  });

  it("does not follow the end, and on return the line stands before what is new; only what was seen is read", async () => {
    await showPage();
    const at = box().scrollTop;
    await visibility("hidden");
    api.read.mockClear();
    await arrive(upTo(50, 21), 50);
    expect(box().scrollTop).toBe(at);
    await visibility("visible");
    expect(line()!.nextElementSibling!.getAttribute("data-seq")).toBe("21");
    expect(box().scrollTop).toBe(line()!.offsetTop - 40);
    expect(box().scrollTop).toBeLessThan(box().scrollHeight - 400);
    expect(api.read).not.toHaveBeenCalled();
  });

  it("reads what arrived when all of it is on screen after the return", async () => {
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 2, lastReadSeq: 2 }));
    api.messages.mockResolvedValue(page(upTo(2)));
    api.changes.mockResolvedValue(nothingNew(2));
    await showPage();
    await visibility("hidden");
    await arrive(upTo(4, 3), 4);
    expect(api.read).not.toHaveBeenCalled();
    await visibility("visible");
    expect(line()!.nextElementSibling!.getAttribute("data-seq")).toBe("3");
    expect(api.read).toHaveBeenLastCalledWith(1, 4);
  });
});

describe("the small window while the server can't be reached", () => {
  it("is lifted above the overlay, with what it opens, and nothing else is", async () => {
    useAuthStore.setState({ user: { id: "u1" } as never });
    useBuddyShell.setState({ dockOpen: true });
    health.level = "down";
    await show(createElement(BackendHealthGate), "/app/tickets");
    const overlay = document.querySelector('[aria-labelledby="backend-down-title"]')!;
    expect(overlay.className).toContain("z-100");
    expect(document.body.dataset.buddyRaised).toBe("");
    await show(createElement(BuddyRuntime), "/app/tickets");
    expect(document.querySelector('[aria-label="Buddy Chat window"]')!.hasAttribute("data-buddy-layer")).toBe(true);
    await click(button("New chat or group"));
    expect(document.querySelector('[role="dialog"].fixed:not([aria-label])')!.hasAttribute("data-buddy-layer")).toBe(true);
    act(() => useBuddyShell.setState({ dockOpen: false }));
    expect(document.body.dataset.buddyRaised).toBeUndefined();
  });
});
