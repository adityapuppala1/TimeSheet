// @vitest-environment jsdom
/** Message search, reporting, the reports page and the notices: what could break without anybody seeing it. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddyNotice, BuddySearchAnswer } from "@timesheet/shared";
import { saveProblem } from "../../src/lib/buddy-settings";
import { BuddyRuntime } from "../../src/components/buddy/BuddyRuntime";
import { apply, closeThread, forget, goToMessage, handleEvent, openChat, openThread, setSurface, stop } from "../../src/lib/buddy/engine";
import { considerNotice, noticeTitle, type NoticeLocks } from "../../src/lib/buddy/notices";
import { BAD_DAY, runSearch, searchBody, searchOlder, setForm, useSearch, EMPTY_FORM } from "../../src/lib/buddy/search";
import { useBuddy } from "../../src/lib/buddy/store";
import { BuddySafetyPage } from "../../src/pages/BuddySafety";
import { useAuthStore } from "../../src/store/auth";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, nothingNew, page, settle, show, showPage, signIn, text, tidy, type, upTo } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
const shell = vi.hoisted(() => ({ status: null as unknown }));
vi.mock("../../src/lib/buddy-shell", async (original) => ({ ...(await original<object>()), useBuddyStatus: () => ({ data: shell.status, refetch: async () => ({ data: shell.status }) }) }));
const toasts = vi.hoisted(() => [] as { title: string; description?: string }[]);
const dismissed = vi.hoisted(() => [] as unknown[]);
vi.mock("../../src/components/ui/toaster", () => {
  const toast = (title: string, options?: { description?: string }) => toasts.push({ title, description: options?.description });
  toast.success = toast.error = (title: string) => toasts.push({ title });
  toast.dismiss = (id: unknown) => dismissed.push(id);
  return { toast, Toaster: () => null };
});
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hit = (seq: number, parts = [{ text: "the ", found: false }, { text: "plan", found: true }], patch = {}) => ({ chatId: 1, seq, senderId: "u2", sentAt: new Date().toISOString(), editedAt: null, threadSeq: null, hasLink: false, parts, ...patch });
const found = (seqs: number[], patch: Partial<BuddySearchAnswer> = {}): BuddySearchAnswer => ({ hits: seqs.map((s) => hit(s)), chats: [{ id: 1, kind: "DIRECT", name: "Meera Joshi", otherId: "u2", left: false }], people: chatView(1).people, cursor: null, incomplete: false, ...patch });
const later = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
beforeEach(() => {
  answers(api);
  toasts.length = 0;
  dismissed.length = 0;
  shell.status = status();
  signIn();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => {
  tidy();
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null });
  for (const fn of Object.values(api)) fn.mockReset();
});

const openSearch = async () => {
  const shown = await showPage("/app/chat/1");
  await click(button("Search in this chat"));
  return shown;
};
const searchFor = async (words: string) => {
  type(document.querySelector('[aria-label="Words to find"]'), words);
  await click(document.querySelector('[role="search"] button[type="submit"]'));
};

describe("searching", () => {
  it("draws what was found as text, marked, and keeps the words out of the address and the storage", async () => {
    api.search.mockResolvedValue({ ...found([]), hits: [hit(1, [{ text: '<img src=x onerror="alert(1)"> ', found: false }, { text: "<b>secretword</b>", found: true }])] });
    const { router } = await openSearch();
    await searchFor("secretword");
    const panel = document.querySelector('[aria-label="Search messages"]')!;
    expect(panel.querySelector("img, b")).toBeNull();
    expect(panel.querySelector("mark")!.textContent).toBe("<b>secretword</b>");
    expect(panel.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(router.state.location.search).toBe("?panel=search");
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("secretword");
    // In the chat it was opened from.
    expect(api.search).toHaveBeenCalledWith({ text: "secretword", chatId: 1 });
  });

  it("drops the answer of an earlier search that arrives late, and of an earlier page", async () => {
    const slow = later<BuddySearchAnswer>();
    api.search.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(found([2]));
    setForm({ text: "old" });
    const first = runSearch();
    setForm({ text: "new" });
    await runSearch();
    slow.resolve(found([1], { cursor: "c" }));
    await first;
    expect(useSearch.getState().hits.map((h) => h.seq)).toEqual([2]);
    expect(useSearch.getState().cursor).toBeNull();

    api.search.mockReset();
    const page2 = later<BuddySearchAnswer>();
    api.search.mockResolvedValueOnce(found([5], { cursor: "c" })).mockReturnValueOnce(page2.promise).mockResolvedValueOnce(found([9]));
    await runSearch();
    const older = searchOlder();
    await runSearch();
    page2.resolve(found([4]));
    await older;
    expect(useSearch.getState().hits.map((h) => h.seq)).toEqual([9]);
    stop();
    expect(useSearch.getState()).toMatchObject({ hits: [], asked: null, form: EMPTY_FORM });
  });

  it("offers older messages when a page has no hits, and says when some may be missing", async () => {
    api.search.mockResolvedValueOnce(found([], { cursor: "next", incomplete: true })).mockResolvedValueOnce(found([1]));
    await openSearch();
    await searchFor("plan");
    expect(text()).toContain("Nothing found in the newest messages.");
    expect(text()).toContain("Some messages may be missing.");
    await click(button("Search older messages"));
    expect(api.search).toHaveBeenLastCalledWith({ text: "plan", chatId: 1, cursor: "next" });
    expect(document.querySelectorAll("[data-hit]")).toHaveLength(1);
    expect(button("Search older messages")).toBeUndefined();
  });

  it("sends whole days in the person's own time zone, and refuses days in the wrong order", () => {
    const made = searchBody({ ...EMPTY_FORM, text: " a ", when: "RANGE", from: "2026-03-02", to: "2026-03-02" });
    expect(made).toEqual({ body: { text: "a", from: new Date("2026-03-02T00:00:00").toISOString(), to: new Date("2026-03-03T00:00:00").toISOString() } });
    expect(searchBody({ ...EMPTY_FORM, text: "a", when: "RANGE", from: "2026-03-03", to: "2026-03-02" })).toHaveProperty("problem");
  });

  it("opens a chat at a message that is far back, and does not mark what is newer as read", async () => {
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 500, lastReadSeq: 2, unread: 0 }));
    api.messages.mockImplementation(async (_id: number, params: { around?: number }) => (params.around === 7 ? page(upTo(9, 5), { olderMore: true, newerMore: true }) : page(upTo(500, 480))));
    goToMessage({ chatId: 1, seq: 7, threadSeq: null });
    await showPage("/app/chat/1");
    expect(api.messages).toHaveBeenCalledWith(1, { around: 7 });
    const row = document.querySelector('[data-seq="7"]')!;
    expect(document.activeElement).toBe(row);
    expect(row.className).toContain("bg-warning/20");
    expect(document.querySelectorAll('[data-message].bg-warning\\/20')).toHaveLength(1);
    expect(useBuddy.getState().jump).toBeNull();
    expect(api.read).not.toHaveBeenCalled();
  });

  /** Rows of 40px in a box of 400px, which jsdom doesn't work out by itself. */
  const layout = () => {
    const rows = (el: Element) => [...(el.closest('[role="log"]')?.querySelectorAll<HTMLElement>("[data-seq], [data-line]") ?? [])];
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Math.max(0, rows(this).indexOf(this)) * 40; });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return Math.max(400, this.querySelectorAll("[data-seq], [data-line]").length * 40); });
  };
  const box = () => document.querySelector<HTMLElement>('[role="log"]')!;

  it("a chat opened at a message that fits without scrolling is read, and followed", async () => {
    layout();
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 5, lastReadSeq: 2, unread: 3 }));
    api.messages.mockResolvedValue(page(upTo(5)));
    api.changes.mockResolvedValue(nothingNew(5));
    goToMessage({ chatId: 1, seq: 4, threadSeq: null });
    await showPage("/app/chat/1");
    expect(document.activeElement?.getAttribute("data-seq")).toBe("4");
    expect(api.read).toHaveBeenLastCalledWith(1, 5);
    expect(button(/Jump to newest/)).toBeUndefined();
    act(() => apply(1, upTo(30, 6)));
    expect(box().scrollTop).toBe(box().scrollHeight);
  });

  it("a chat opened far back in what is loaded stays unread and is not followed", async () => {
    layout();
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 40, lastReadSeq: 2, unread: 38 }));
    api.messages.mockResolvedValue(page(upTo(40)));
    api.changes.mockResolvedValue(nothingNew(40));
    goToMessage({ chatId: 1, seq: 4, threadSeq: null });
    await showPage("/app/chat/1");
    expect(document.activeElement?.getAttribute("data-seq")).toBe("4");
    expect(api.read).not.toHaveBeenCalled();
    expect(button(/Jump to newest/)).toBeDefined();
  });

  it("loads a thread until the reply that was found is there", async () => {
    const root = message(1, { thread: { count: 2, lastAt: new Date().toISOString(), lastSeq: 4, lastMine: false } });
    api.messages.mockResolvedValue(page([root, message(2)]));
    api.thread.mockImplementation(async (_c: number, _r: number, after: number) => ({ root, messages: [message(after ? 4 : 3, { threadSeq: 1 })], people: chatView(1).people, more: !after }));
    goToMessage({ chatId: 1, seq: 4, threadSeq: 1 });
    await showPage("/app/chat/1?thread=1");
    await settle(8);
    expect(document.querySelector('[aria-label="Thread"] [data-seq="4"]')).not.toBeNull();
    expect(useBuddy.getState().jump).toBeNull();
  });

  it("keeps the replies of two threads with the same number apart", async () => {
    const answerOf = (chatId: number, seq: number) => ({ root: message(12, { chatId }), messages: [message(seq, { chatId, threadSeq: 12 })], people: [], more: false });
    let answers: Record<number, ReturnType<typeof later<unknown>>> = { 1: later(), 2: later() };
    api.thread.mockImplementation((chatId: number) => answers[chatId].promise);
    const first = openThread(1, 12);
    const other = openThread(2, 12);
    answers[1].resolve(answerOf(1, 99));
    await first;
    expect(useBuddy.getState().thread).toMatchObject({ chatId: 2, root: null, messages: [] });
    answers[2].resolve(answerOf(2, 20));
    await other;
    expect(useBuddy.getState().thread).toMatchObject({ chatId: 2, root: { chatId: 2 }, messages: [{ seq: 20 }] });
    // Nor a failure of the first, nor anything after it was closed and opened again.
    answers = { 1: later(), 2: later() };
    const failing = openThread(1, 12);
    closeThread();
    void openThread(2, 12);
    answers[1].resolve(Promise.reject(new Error("late")));
    await failing;
    expect(useBuddy.getState().thread).toMatchObject({ chatId: 2, root: null, error: null });
  });

  it("gives up a message somebody was on the way to when they leave its chat", async () => {
    useAuthStore.setState({ user: { id: "u1" } as never });
    api.chat.mockImplementation((id: number) => (id === 1 ? new Promise(() => {}) : Promise.resolve(chatView(id))));
    const { router } = await show(createElement("div", null, createElement(BuddyRuntime)), "/app/tickets");
    act(() => goToMessage({ chatId: 1, seq: 7, threadSeq: null }));
    await settle();
    // Not there yet.
    expect(useBuddy.getState().jump).not.toBeNull();
    await act(() => router.navigate("/app/chat/1?panel=search"));
    expect(useBuddy.getState().jump).not.toBeNull();
    await act(() => router.navigate("/app/chat/2"));
    expect(useBuddy.getState().jump).toBeNull();
  });

  it("forgets the hits of a chat that is gone, and of messages deleted or edited since", async () => {
    api.search.mockResolvedValue({ ...found([1, 2, 3, 4]), hits: [...[1, 2, 3, 4].map((s) => hit(s)), hit(2, undefined, { chatId: 2 })] });
    setForm({ text: "plan" });
    await runSearch();
    const at = new Date(Date.now() + 1000).toISOString();
    apply(1, [message(1, { deleted: { byId: "u2", at }, html: null }), message(2, { editedAt: at }), message(3, { reactions: [] })]);
    const seqs = () => useSearch.getState().hits.map((h) => `${h.chatId}:${h.seq}`);
    expect(seqs()).toEqual(["1:3", "1:4", "2:2"]);
    forget(1);
    expect(seqs()).toEqual(["2:2"]);
    // Also when the answer was on its way.
    const slow = later<BuddySearchAnswer>();
    api.search.mockReturnValueOnce(slow.promise);
    const searching = runSearch();
    apply(1, [message(1, { deleted: { byId: "u2", at }, html: null })]);
    slow.resolve(found([1, 3]));
    await searching;
    expect(seqs()).toEqual(["1:3"]);
  });

  it("waits for a whole year, never throws, and says what is wrong", async () => {
    for (const from of ["0002-03-01", "0202-03-01", "12026-03-01", "275760-09-13", "9999-12-31", "2026-02-31", "x"]) {
      expect(searchBody({ ...EMPTY_FORM, text: "a", when: "RANGE", from, to: from })).toEqual({ problem: BAD_DAY });
    }
    api.search.mockResolvedValue(found([1]));
    await openSearch();
    await searchFor("plan");
    act(() => setForm({ when: "RANGE" }));
    api.search.mockClear();
    const day = document.querySelector('input[type="date"]')!;
    for (const value of ["0002-03-01", "0020-03-01", "0202-03-01"]) type(day, value);
    await settle();
    expect(api.search).not.toHaveBeenCalled();
    expect(text()).not.toContain(BAD_DAY);
    act(() => void day.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(text()).toContain(BAD_DAY);
    type(day, "2026-03-01");
    await settle();
    expect(text()).not.toContain(BAD_DAY);
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.search.mock.calls[0][0]).toMatchObject({ text: "plan", from: new Date("2026-03-01T00:00:00").toISOString() });
  });

  it("says results in a region that was there before them", async () => {
    api.search.mockResolvedValue(found([1], { incomplete: true }));
    await openSearch();
    const region = document.querySelector("[data-search-said]")!;
    expect(region.getAttribute("role")).toBe("status");
    await searchFor("plan");
    expect(document.querySelector("[data-search-said]")).toBe(region);
    expect(region.textContent).toContain("1 message found");
    expect(region.textContent).toContain("Some messages may be missing.");
  });

  it("finds a person by typing, beyond the first page of members", async () => {
    const zoe = { id: "u150", name: "Zoe Last", avatarUrl: null, designation: null, active: true };
    api.chat.mockResolvedValue(chatView(1, { kind: "GROUP", otherId: null, memberCount: 150 }));
    api.members.mockImplementation(async (_id: number, q: string) => ({ members: q ? [{ person: zoe, role: "MEMBER", joinedAt: "" }] : [], total: 150, more: !q }));
    api.search.mockResolvedValue(found([1]));
    await openSearch();
    await searchFor("plan");
    await click(document.querySelector('[role="combobox"][aria-expanded="false"][id][aria-haspopup="dialog"]'));
    expect(text()).toContain("Type a name to find more people.");
    type(document.querySelector('[placeholder="Find a person by name"]'), "zoe");
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))));
    await settle();
    expect(api.members).toHaveBeenLastCalledWith(1, "zoe");
    await click(document.querySelector('[data-person="u150"]'));
    expect(api.search).toHaveBeenLastCalledWith({ text: "plan", chatId: 1, personId: "u150" });
    expect(text()).toContain("Zoe Last");
  });

  it("gives the focus back to the button in the list, when it was opened there", async () => {
    await showPage("/app/chat");
    const opener = button("Search messages")!;
    await click(opener);
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Words to find");
    await click(button("Close search"));
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(document.activeElement).toBe(opener);
  });

  it("on a phone keeps the reply in progress while searching, and reads nothing meanwhile", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 639px"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    await showPage("/app/chat/1");
    await act(async () => void document.querySelector('[data-seq="2"]')!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })));
    await click(button("Reply"));
    expect(text()).toContain("Replying to Meera Joshi");
    const kept = document.querySelector('[role="log"]');
    await click(button("Search in this chat"));
    expect(document.querySelector("[data-covered]")?.className).toContain("invisible");
    api.read.mockClear();
    act(() => apply(1, [message(3)]));
    act(() => useBuddy.setState((s) => ({ windows: { ...s.windows, 1: { ...s.windows[1], coveredSeq: 3 } } })));
    await settle();
    expect(api.read).not.toHaveBeenCalled();
    await click(button("Close search"));
    expect(document.querySelector('[role="log"]')).toBe(kept);
    expect(text()).toContain("Replying to Meera Joshi");
    expect(api.read).toHaveBeenLastCalledWith(1, 3);
  });

  it("asks once whether somebody may review, and again with another role", async () => {
    const as = (role: string) => act(() => useAuthStore.setState({ user: { id: "u1", role, heldRoles: [role] } as never }));
    as("EMPLOYEE");
    const { go } = await showPage("/app/chat");
    expect(api.reportsWaiting).toHaveBeenCalledTimes(1);
    await go("/app/chat/1");
    await go("/app/chat");
    expect(api.reportsWaiting).toHaveBeenCalledTimes(1);
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 2, needsReviewer: false });
    as("SUPER_ADMIN");
    await settle();
    expect(api.reportsWaiting).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[aria-label="Reported messages, 2 waiting"]')).not.toBeNull();
  });

  it("marks the threads the server says are new, also when their first message is not loaded", async () => {
    api.chat.mockResolvedValue(chatView(1, { newThreads: [{ rootSeq: 900, lastSeq: 950 }], newThreadsMore: true }));
    await showPage("/app/chat/1");
    expect(useBuddy.getState().threadNews[1]).toEqual({ 900: 950 });
    expect(text()).toContain("New replies in threads, some further back");
  });
});

const notice: BuddyNotice = { chatId: 1, seq: 9, threadSeq: null, why: "MENTION", sender: chatView(1).people[0], chatName: "Launch", text: null };
/** One shared set of locks, as the windows of one browser have. */
function fakeLocks(): NoticeLocks {
  const held = new Set<string>();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        await callback({});
      } finally {
        held.delete(name);
      }
    }
  };
}

describe("notices", () => {
  const base = () => ({ meId: "u1", chatId: 1, seq: 9, holdMs: 400, fetch: vi.fn(async () => ({ notice })), show: vi.fn() });

  it("are shown by one window only", async () => {
    const locks = fakeLocks();
    const one = base();
    const two = base();
    const front = vi.mocked(document.hasFocus);
    front.mockReturnValueOnce(false);
    const behind = considerNotice({ ...two, locks, reading: () => false });
    const inUse = considerNotice({ ...one, locks, reading: () => false });
    await Promise.all([behind, inUse]);
    expect(one.show).toHaveBeenCalledTimes(1);
    expect(two.show).not.toHaveBeenCalled();
    expect(two.fetch).not.toHaveBeenCalled();
  });

  it("are not shown for the chat being read, by any window", async () => {
    const locks = fakeLocks();
    const reader = base();
    const other = base();
    vi.mocked(document.hasFocus).mockReturnValueOnce(true).mockReturnValueOnce(false);
    await Promise.all([considerNotice({ ...reader, locks, reading: () => true }), considerNotice({ ...other, locks, reading: () => false })]);
    expect(reader.show).not.toHaveBeenCalled();
    expect(other.show).not.toHaveBeenCalled();
  });

  it("are not shown when the server says null, or by a window that is not in use where windows can't agree", async () => {
    const none = { ...base(), fetch: vi.fn(async () => ({ notice: null })) };
    await considerNotice({ ...none, reading: () => false });
    expect(none.show).not.toHaveBeenCalled();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const behind = base();
    await considerNotice({ ...behind, reading: () => false });
    expect(behind.fetch).not.toHaveBeenCalled();
  });

  it("come from a live event with notify, for a chat that is not on screen", async () => {
    useAuthStore.setState({ user: { id: "u1" } as never });
    api.notice.mockResolvedValue({ notice });
    await show(createElement(BuddyRuntime), "/app/tickets");
    act(() => handleEvent({ kind: "message", chatId: 1, seq: 8 }));
    await settle();
    expect(api.notice).not.toHaveBeenCalled();
    act(() => handleEvent({ kind: "message", chatId: 1, seq: 9, notify: true }));
    await settle();
    expect(api.notice).toHaveBeenCalledWith(1, 9);
    expect(toasts).toEqual([{ title: noticeTitle(notice), description: undefined }]);
    act(() => stop());
    expect(dismissed).toHaveLength(1);
    act(() => signIn());
    api.notice.mockClear();
    setSurface("test", { chatIds: [1], userIds: [] });
    act(() => handleEvent({ kind: "message", chatId: 1, seq: 10, notify: true }));
    await settle();
    expect(api.notice).not.toHaveBeenCalled();
  });
});

const copy = (seq: number, from: "AUTHOR" | number, html: string) => ({ seq, from, sentAt: new Date().toISOString(), editedAt: null, html });
const report = (patch = {}) => ({
  id: "r1", at: new Date().toISOString(), reason: "RUDE", decision: null, decidedAt: null, chatKind: "DIRECT", note: null, chatName: null,
  author: chatView(1).people[0], message: copy(3, "AUTHOR", '<p>bad <img src=x onerror="alert(1)"></p>'), earlier: [copy(2, 1, "<p>before</p>")], asRemoved: null, now: "THERE", hrKinds: [], events: [], ...patch
});
const inDialog = () => document.querySelector('[role="alertdialog"]')?.textContent ?? "";

describe("reviewing reports", () => {
  const listed = () => api.reports.mockResolvedValue({ reports: [{ id: "r1", at: new Date().toISOString(), reason: "RUDE", decision: null, decidedAt: null, chatKind: "DIRECT" }], cursor: null });

  it("opens with chat switched off, and shows somebody who may not review nothing but the number", async () => {
    stop();
    api.reportsWaiting.mockResolvedValue({ mayReview: false, waiting: 2, needsReviewer: false });
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    expect(text()).toContain("2 reports are waiting.");
    expect(api.reports).not.toHaveBeenCalled();
  });

  it("says to add a reviewer, without saying why", async () => {
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 0, needsReviewer: true });
    api.reports.mockResolvedValue({ reports: [], cursor: null });
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    expect(text()).toContain("Add another reviewer in the settings");
    expect(text()).toContain("No report is waiting.");
  });

  it("asks for a report only when it is chosen, has no HR button without kinds, and warns before removing in a direct chat", async () => {
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 1, needsReviewer: false });
    listed();
    api.openReport.mockResolvedValue(report());
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    expect(api.openReport).not.toHaveBeenCalled();
    await click(document.querySelector('[data-report="r1"]'));
    expect(api.openReport).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-copy="3"] img')).toBeNull();
    expect(text()).toContain("In a direct chat the reporter is always the other person.");
    expect(button("Pass to HR as a case")).toBeUndefined();
    await click(button("Remove the message"));
    expect(text()).toContain("Write a short note.");
    expect(inDialog()).toBe("");
    const note = document.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "rude");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    api.decide.mockResolvedValue(report({ decision: "REMOVE", decidedAt: new Date().toISOString() }));
    await click(button("Remove the message"));
    expect(inDialog()).toContain("the author can work out who reported it");
    await click(button("Cancel"));
    expect(document.activeElement).toBe(button("Remove the message"));
    await click(button("Remove the message"));
    await click(button("Remove for everybody"));
    expect(api.decide).toHaveBeenCalledWith("r1", { decision: "REMOVE", note: "rude" });
    expect(text()).toContain("Decided: Message removed");
    expect(document.querySelector("[data-decided]")?.textContent).toContain("Decided: Message removed");
    expect(document.activeElement?.textContent).toBe("What was decided");
  });

  it("a private report shows exactly what was sent in, as text, says of each message whether it is proven, and can't be answered with a removal", async () => {
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 1, needsReviewer: false });
    api.reports.mockResolvedValue({ reports: [{ id: "r1", at: new Date().toISOString(), reason: "THREAT", decision: null, decidedAt: null, chatKind: "PRIVATE" }], cursor: null });
    const sent = '<img src=x onerror="alert(1)"> <b>Friday</b>\n  or else ';
    const of = (seq: number, from: "AUTHOR" | number, words: string | null, proof: string) => ({ ...copy(seq, from, ""), html: null, text: words, proof });
    const opened = (proof: string) => report({ chatKind: "PRIVATE", now: null, proof, hrKinds: ["GRIEVANCE"], author: { ...chatView(1).people[0], name: "Asha Rao" }, message: of(4, "AUTHOR", sent, proof), earlier: [of(1, "AUTHOR", "Hello", "PROVEN"), of(2, 1, "Stop", "NOT_PROVEN"), of(3, 1, null, "NOT_PROVEN")] });
    api.openReport.mockResolvedValue(opened("PROVEN"));
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    expect(document.querySelector('[data-report="r1"]')?.textContent).toContain("Private chat");
    await click(document.querySelector('[data-report="r1"]'));
    const at = (seq: number) => document.querySelector(`[data-copy="${seq}"]`)!;
    expect(at(4).querySelector("[data-private-text]")?.textContent).toBe(sent);
    expect(at(4).querySelector("img, b")).toBeNull();
    expect(at(4).textContent).toContain("Proven: this is what Asha's device sent.");
    expect(at(4).textContent).toContain("A database administrator could forge it.");
    expect(at(1).textContent).toContain("Proven: this is what Asha's device sent.");
    expect(at(2).textContent).toContain("Not proven. The reporter sent this text, and it can't be checked.");
    expect(at(3).textContent).toContain("This message can't be shown any more.");
    expect(text()).toContain("In a private chat the reporter is always the other person.");
    expect(text()).not.toContain("The message now");
    expect(button("Remove the message")).toBeUndefined();
    expect(text()).toContain("Private messages can't be removed from here.");
    expect(button("Pass to HR as a case")).toBeDefined();
    expect(text()).not.toContain("HR takes no such cases");
    api.decide.mockResolvedValue({ ...opened("NOT_PROVEN"), decision: "NOTHING_WRONG", decidedAt: new Date().toISOString() });
    await click(button("Nothing wrong"));
    expect(api.decide).toHaveBeenCalledWith("r1", { decision: "NOTHING_WRONG" });
    expect(at(4).textContent).toContain("Not proven. The reporter sent this text, and it can't be checked.");
    expect(at(4).textContent).not.toContain("Proven:");
  });

  it("a private message nobody can check has a time \"as given by the reporter\", and one the server knows nothing of is called that", async () => {
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 1, needsReviewer: false });
    api.reports.mockResolvedValue({ reports: [{ id: "r1", at: new Date().toISOString(), reason: "THREAT", decision: null, decidedAt: null, chatKind: "PRIVATE" }], cursor: null });
    const of = (seq: number, proof: string) => ({ ...copy(seq, "AUTHOR", ""), html: null, text: `words ${seq}`, proof });
    api.openReport.mockResolvedValue(report({ chatKind: "PRIVATE", now: null, proof: "NO_TRACE", hrKinds: [], message: of(4, "NO_TRACE"), earlier: [of(1, "PROVEN"), of(2, "NOT_PROVEN"), of(3, "NO_TRACE")] }));
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    await click(document.querySelector('[data-report="r1"]'));
    const at = (seq: number) => document.querySelector(`[data-copy="${seq}"]`)!.textContent;
    const [given, trace] = ["(time as given by the reporter)", "Not proven. The reporter sent this text. The server has no trace of such a message."];
    expect([1, 2, 3, 4].map((seq) => at(seq)!.includes(given))).toEqual([false, true, true, true]);
    expect([1, 2, 3, 4].map((seq) => at(seq)!.includes(trace))).toEqual([false, false, true, true]);
    expect(at(4)).toContain("It may never have been sent, or the server lost its entry when a backup was put back.");
    // Without a committee it says who can choose one, and nothing about a note for HR.
    expect(text()).not.toMatch(/pass (it|the report) to HR/);
    expect(text()).toContain("HR takes no such cases here at the moment. A super admin can choose the committee for them, at least 2 people, in Workspace settings → People (HR) → Private reports.");
    // A threat is not "nothing wrong" because HR has no committee.
    await click(button("Dealt with elsewhere"));
    expect(text()).toContain("Write a short note.");
    expect(api.decide).not.toHaveBeenCalled();
    const note = document.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "The police have it");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    api.decide.mockResolvedValue(report({ chatKind: "PRIVATE", decision: "DEALT_WITH", decidedAt: new Date().toISOString() }));
    await click(button("Dealt with elsewhere"));
    expect(api.decide).toHaveBeenCalledWith("r1", { decision: "DEALT_WITH", note: "The police have it" });
    expect(text()).toContain("Decided: Looked at, dealt with elsewhere");
  });

  const reviewer = () => {
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 2, needsReviewer: false });
    const item = (id: string) => ({ id, at: new Date().toISOString(), reason: "RUDE", decision: null, decidedAt: null, chatKind: "GROUP" });
    api.reports.mockResolvedValue({ reports: [item("r1"), item("r2")], cursor: null });
    api.openReport.mockImplementation(async (id: string) => report({ id, note: `note of ${id}` }));
  };
  const opens = () => api.openReport.mock.calls.map(([id]) => id);

  it("every request for a report follows one press: not a return to the tab, a role switch, Back, Forward or a reload", async () => {
    reviewer();
    const { router, client } = await show(createElement(BuddySafetyPage), "/app/chat/safety");
    await click(document.querySelector('[data-report="r1"]'));
    expect(text()).toContain("note of r1");
    // Pressed again while it is open.
    await click(document.querySelector('[data-report="r1"]'));
    for (const value of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      await settle();
    }
    // What AccountMenu does after a role switch.
    await act(async () => void (await client.invalidateQueries()));
    act(() => useAuthStore.setState({ user: { id: "u1", role: "MANAGER", heldRoles: ["MANAGER"] } as never }));
    await settle();
    expect(opens()).toEqual(["r1"]);
    expect(text()).toContain("note of r1");

    await click(document.querySelector('[data-report="r2"]'));
    expect(opens()).toEqual(["r1", "r2"]);
    await act(async () => void (await router.navigate(-1)));
    await settle();
    expect(router.state.location.search).toBe("?report=r1");
    expect(text()).not.toContain("note of");
    expect(button("Open this report")).toBeDefined();
    await act(async () => void (await router.navigate(1)));
    await settle();
    expect(button("Open this report")).toBeDefined();
    expect(opens()).toEqual(["r1", "r2"]);
    await click(button("Open this report"));
    expect(text()).toContain("note of r2");
    expect(opens()).toEqual(["r1", "r2", "r2"]);
  });

  it("an address with a report, as after a reload or from an email, asks first", async () => {
    reviewer();
    await show(createElement(BuddySafetyPage), "/app/chat/safety?report=r1");
    expect(api.openReport).not.toHaveBeenCalled();
    const press = button("Open this report")!;
    act(() => {
      for (let i = 0; i < 2; i++) press.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    expect(opens()).toEqual(["r1"]);
    expect(text()).toContain("note of r1");
  });

  it("asks again after a failure only when it is pressed", async () => {
    reviewer();
    api.openReport.mockRejectedValueOnce({ response: { status: 500, data: {} } });
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    await click(document.querySelector('[data-report="r1"]'));
    expect(text()).toContain("The report could not be loaded.");
    expect(opens()).toHaveLength(1);
    await click(button("Try again"));
    expect(opens()).toHaveLength(2);
    expect(text()).toContain("note of r1");
  });

  it("puts the focus on the name, on 'Ask for the name' after Cancel, and on the report in the list after 'All reports'", async () => {
    reviewer();
    api.reporter.mockResolvedValue({ reporter: { id: "u5", name: "Harsh Rao" } });
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    await click(document.querySelector('[data-report="r1"]'));
    expect(document.activeElement?.textContent).toContain("Report from");
    await click(button("Ask for the name"));
    await click(button("Cancel"));
    expect(document.activeElement).toBe(button("Ask for the name"));
    await click(button("Ask for the name"));
    const why = document.querySelector("form textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(why, "to talk to them");
      why.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void why.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Reported by: Harsh Rao");
    button("All reports")!.focus();
    await click(button("All reports"));
    expect(document.activeElement?.getAttribute("data-report")).toBe("r1");
  });

  it("'Show more' asks once, and a page of the other list that comes late is dropped", async () => {
    api.reportsWaiting.mockResolvedValue({ mayReview: true, waiting: 9, needsReviewer: false });
    const item = (id: string) => ({ id, at: new Date().toISOString(), reason: "RUDE", decision: null, decidedAt: null, chatKind: "GROUP" });
    const slow = later<unknown>();
    api.reports.mockImplementation((state: string, cursor?: string) => (cursor ? slow.promise : Promise.resolve({ reports: [item(`${state}-1`)], cursor: "c" })));
    await show(createElement(BuddySafetyPage), "/app/chat/safety");
    const more = button("Show more reports")!;
    act(() => {
      for (let i = 0; i < 2; i++) more.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(api.reports.mock.calls.filter(([, cursor]) => cursor)).toHaveLength(1);
    await click(button("Decided"));
    slow.resolve({ reports: [item("OPEN-2")], cursor: null });
    await settle();
    const listed = () => [...document.querySelectorAll<HTMLElement>("[data-report]")].map((el) => el.dataset.report);
    expect(listed()).toEqual(["DECIDED-1"]);
    expect(button("Show more reports")).toBeDefined();
    await click(button("Show more reports"));
    expect(listed()).toEqual(["DECIDED-1", "OPEN-2"]);
  });
});

describe("the settings", () => {
  it("says what to do when nobody could review a report", () => {
    const problem = saveProblem({ response: { data: { code: "BUDDY_REVIEWER_NEEDED", message: "x" } } });
    expect(problem).toMatchObject({ setting: "reportReviewerIds", conflict: false });
    expect(problem.message).toContain("Add one under Safety");
  });
});

describe("reporting", () => {
  it("sends the reason, for somebody else's message only", async () => {
    api.report.mockResolvedValue({ again: false });
    await showPage();
    act(() => apply(1, [message(3, { senderId: "u1" })]));
    await act(() => openChat(1));
    await settle();
    const tap = async (seq: number) => {
      await act(async () => void document.querySelector(`[data-seq="${seq}"] .buddy-text`)!.dispatchEvent(Object.assign(new MouseEvent("click", { bubbles: true }), { pointerType: "touch" })));
      await settle(2);
      await act(async () => void button("More")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      await settle();
    };
    // The menu of one's own message is there, without "Report".
    await tap(3);
    expect(button("Delete") ?? button("Edit")).toBeDefined();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(button("Report")).toBeUndefined();
    await act(async () => void document.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await settle();
    await tap(1);
    await click(button("Report"));
    await click(button("Send report"));
    expect(text()).toContain("Choose a reason.");
    await click(document.querySelector('input[type="radio"]'));
    await click(button("Send report"));
    expect(api.report).toHaveBeenCalledWith(1, 1, { reason: "RUDE" });
    expect(toasts.at(-1)?.title).toBe("Report sent.");
  });
});
