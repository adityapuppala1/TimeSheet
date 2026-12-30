// @vitest-environment jsdom
/** Opening a chat: where it opens, what is fetched, and what counts as read. */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatsToCatchUp } from "../../src/lib/buddy/catch-up";
import { apply, goToMessage, jumpNewest, loadOlder, openChat, pullChanges } from "../../src/lib/buddy/engine";
import { toast } from "../../src/components/ui/toaster";
import { useBuddy, type ChatWindow } from "../../src/lib/buddy/store";
import { chatView, message } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, failure, nothingNew, page, settle, showPage, signIn, text, tidy, upTo } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
for (const name of API_NAMES) api[name] = vi.fn();

const held = (chatId = 1) => useBuddy.getState().windows[chatId]?.messages.map((m) => m.seq);
const box = () => document.querySelector<HTMLElement>('[role="log"]')!;
const line = () => document.querySelector<HTMLElement>('[data-line="new"]');
const later = <T,>() => {
  let done!: (value: T) => void;
  return { promise: new Promise<T>((resolve) => { done = resolve; }), done: (value: T) => done(value) };
};

/** Every row 40px high in a box of 400px, which jsdom doesn't work out by itself. */
function layout() {
  const rows = (el: HTMLElement) => [...(el.closest('[role="log"]')?.querySelectorAll<HTMLElement>("[data-seq], [data-line]") ?? [])];
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Math.max(0, rows(this).indexOf(this)) * 40; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return this.querySelectorAll("[data-seq], [data-line]").length * 40; });
}
const scrollTo = async (top: number) => {
  box().scrollTop = top;
  act(() => void box().dispatchEvent(new Event("scroll", { bubbles: true })));
  await settle();
};

beforeEach(() => {
  answers(api);
  signIn();
});
afterEach(() => {
  tidy();
  for (const fn of Object.values(api)) fn.mockReset();
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("a message that arrives while the chat loads", () => {
  for (const [how, load] of [["opening it", () => openChat(1)], ["jumping to the newest", () => jumpNewest(1)]] as const) {
    it(`is fetched after ${how}`, async () => {
      if (how !== "opening it") await openChat(1);
      const slow = later<unknown>();
      api.messages.mockReturnValueOnce(slow.promise);
      const loading = load();
      await settle(2);
      api.changes.mockResolvedValue({ ...nothingNew(3), messages: [message(3)] });
      await pullChanges(1); // the event, too early
      slow.done(page(upTo(2)));
      await loading;
      await settle();
      expect(held()).toEqual([1, 2, 3]);
    });
  }
});

describe("read", () => {
  it("goes no further than what has arrived here", async () => {
    api.chat.mockResolvedValue(chatView(1, { lastReadSeq: 0, unread: 2 }));
    await showPage();
    expect(api.read).toHaveBeenLastCalledWith(1, 2);
    const slow = later<unknown>();
    api.changes.mockReturnValueOnce(slow.promise);
    const pulling = pullChanges(1);
    // The list says there are three more before they are here.
    act(() => useBuddy.setState((s) => ({ views: { ...s.views, 1: { ...s.views[1], lastSeq: 5, unread: 3 } } })));
    await settle();
    expect(api.read.mock.calls.every(([, seq]) => seq <= 2)).toBe(true);
    expect(useBuddy.getState().views[1].unread).toBe(3);
    slow.done({ ...nothingNew(5), messages: upTo(5, 3) });
    await pulling;
    await settle();
    expect(api.read).toHaveBeenLastCalledWith(1, 5);
    expect(useBuddy.getState().views[1].unread).toBe(0);
  });

  it("a message that is known but not here yet stays unread", async () => {
    await showPage();
    api.changes.mockReturnValue(new Promise(() => {}));
    act(() => useBuddy.setState((s) => ({ views: { ...s.views, 1: { ...s.views[1], lastSeq: 9, unread: 1 } } })));
    await settle();
    expect(api.read.mock.calls.filter(([, seq]) => seq > 2)).toEqual([]);
  });

  it("waits until the last message has been scrolled to", async () => {
    layout();
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 32, lastReadSeq: 2, unread: 30 }));
    api.messages.mockResolvedValue(page(upTo(32)));
    api.changes.mockResolvedValue(nothingNew(32));
    await showPage();
    expect(api.read).not.toHaveBeenCalled();
    // Near the end, with the last message still cut off.
    await scrollTo(box().scrollHeight - 400 - 30);
    expect(api.read).not.toHaveBeenCalled();
    await scrollTo(box().scrollHeight - 400);
    expect(api.read).toHaveBeenLastCalledWith(1, 32);
  });
});

describe("where a chat opens", () => {
  it("at the first unread message, with its line", async () => {
    layout();
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 32, lastReadSeq: 2, unread: 30 }));
    api.messages.mockResolvedValue(page(upTo(32)));
    api.changes.mockResolvedValue(nothingNew(32));
    // The line has to be there at the first moment the messages are: later is too late, the place has been chosen.
    const lines: boolean[] = [];
    const watch = new MutationObserver(() => document.querySelector("[data-seq]") && lines.push(Boolean(line())));
    watch.observe(document.body, { childList: true, subtree: true });
    await showPage();
    watch.disconnect();
    expect(lines[0]).toBe(true);
    expect(line()!.nextElementSibling!.getAttribute("data-seq")).toBe("3");
    expect(box().scrollTop).toBe(2 * 40 - 0);
  });

  it("with more than one page unread, asks for the messages around the first unread one", async () => {
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 82, lastReadSeq: 2, unread: 80 }));
    api.messages.mockResolvedValue(page(upTo(50), { newerMore: true }));
    await showPage();
    expect(api.messages).toHaveBeenCalledWith(1, { around: 3 });
    expect(line()).not.toBeNull();
    expect(api.read).not.toHaveBeenCalled();
  });

  it("opened again after everything was read: at the end, without the old line", async () => {
    layout();
    api.chat.mockResolvedValueOnce(chatView(1, { lastSeq: 32, lastReadSeq: 2, unread: 30 }));
    api.messages.mockResolvedValue(page(upTo(32)));
    api.changes.mockResolvedValue(nothingNew(32));
    const { go } = await showPage();
    await scrollTo(box().scrollHeight - 400);
    api.chat.mockImplementation(async (id: number) => chatView(id, { lastSeq: 32, lastReadSeq: 32 }));
    await go("/app/chat/2");
    await go("/app/chat/1");
    expect(line()).toBeNull();
    expect(box().scrollTop).toBe(box().scrollHeight);
  });
});

describe("a jump to a message that is not there", () => {
  let said: ReturnType<typeof vi.spyOn>;
  const many = (last = 32) => {
    layout();
    api.chat.mockResolvedValue(chatView(1, { lastSeq: last, lastReadSeq: last }));
    api.messages.mockImplementation(async (_: number, { around }: { around?: number } = {}) => (around === undefined ? page(upTo(last, last - 31), { olderMore: true }) : page(upTo(40), { newerMore: true })));
    api.changes.mockResolvedValue(nothingNew(last));
    said = vi.spyOn(toast, "info");
  };
  const jump = async (seq: number) => {
    act(() => goToMessage({ chatId: 1, seq, threadSeq: null }));
    await settle(12);
  };
  const arrives = async (seq: number) => {
    act(() => apply(1, [message(seq)]));
    await settle();
  };
  const top = (seq: number) => document.querySelector<HTMLElement>(`[data-seq="${seq}"]`)!.offsetTop - box().scrollTop;

  it("at the end: says so, stays at the end, and goes on following it", async () => {
    many(132);
    await showPage();
    await jump(77);
    expect(said.mock.calls).toEqual([["This message was not found."]]);
    expect(held()).toEqual(upTo(132, 101).map((m) => m.seq));
    expect(box().scrollTop).toBe(box().scrollHeight);
    expect(button(/^Jump to newest/)).toBeUndefined();
    await arrives(133);
    expect(box().scrollTop).toBe(box().scrollHeight);
  });
  it("further up: the same message in the same place, and what arrives does not move it", async () => {
    many(132);
    await showPage();
    await scrollTo(500);
    const was = top(115);
    await jump(77);
    expect(said).toHaveBeenCalledTimes(1);
    expect(top(115)).toBe(was);
    await arrives(133);
    expect(top(115)).toBe(was);
    expect(button(/^Jump to newest/)).toBeDefined();
  });
  it("two in a row: back to the place before the first", async () => {
    many(132);
    await showPage();
    act(() => goToMessage({ chatId: 1, seq: 77, threadSeq: null }));
    await act(async () => undefined);
    await jump(78);
    expect(said).toHaveBeenCalledTimes(1);
    await arrives(133);
    expect(box().scrollTop).toBe(box().scrollHeight);
  });
  it("from a link that opens the chat: where the chat opens without it", async () => {
    many(132);
    await showPage("/app/chat/1?message=77");
    await settle(12);
    expect(said).toHaveBeenCalledTimes(1);
    expect(held()).toEqual(upTo(132, 101).map((m) => m.seq));
    expect(box().scrollTop).toBe(box().scrollHeight);
    await arrives(133);
    expect(box().scrollTop).toBe(box().scrollHeight);
  });
  it("one that is there is still gone to", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    many(132);
    await showPage();
    await jump(20);
    expect(said).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("data-seq")).toBe("20");
    await arrives(133);
    expect(box().scrollTop).not.toBe(box().scrollHeight);
  });
});

describe("loading that fails or crosses", () => {
  it("a chat that could not be loaded says so and can be tried again", async () => {
    api.chat.mockRejectedValue(failure(500));
    await showPage();
    expect(button("Try again")).toBeDefined();
    api.chat.mockImplementation(async (id: number) => chatView(id));
    await click(button("Try again"));
    expect(text()).toContain("message 2");
  });

  it("an older page that comes back after a jump to the newest is dropped", async () => {
    api.messages.mockResolvedValueOnce(page(upTo(50, 31), { olderMore: true, newerMore: true }));
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 100, lastReadSeq: 100 }));
    api.changes.mockResolvedValue(nothingNew(100));
    await openChat(1);
    const old = later<unknown>();
    api.messages.mockReturnValueOnce(old.promise);
    const paging = loadOlder(1);
    api.messages.mockResolvedValueOnce(page(upTo(100, 81), { olderMore: true }));
    await jumpNewest(1);
    old.done(page(upTo(30, 11), { olderMore: true }));
    await paging;
    expect(held()).toEqual(upTo(100, 81).map((m) => m.seq));
  });

  it("a change that arrives while an older page is on its way is not lost", async () => {
    api.messages.mockResolvedValueOnce(page(upTo(50, 31), { olderMore: true }));
    await openChat(1);
    const old = later<unknown>();
    api.messages.mockReturnValueOnce(old.promise);
    const paging = loadOlder(1);
    apply(1, [message(20, { html: "<p>edited</p>", changeSeq: 60 })]);
    old.done(page(upTo(30, 11)));
    await paging;
    expect(useBuddy.getState().windows[1].messages.find((m) => m.seq === 20)?.html).toBe("<p>edited</p>");
  });
});

it("catches up the chats on screen and those opened last, and lets go of the rest", () => {
  const win = (openId: number) => ({ messages: [message(1)], loading: false, error: null, changeSeq: 1, openId }) as unknown as ChatWindow;
  // The ids run against the order of opening.
  const windows = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 1, win(60 - i)]));
  const { ask, drop } = chatsToCatchUp(windows, [60]);
  expect(ask).toHaveLength(50);
  expect(ask[0].chatId).toBe(60);
  expect(ask[1].chatId).toBe(1);
  expect(drop.sort((a, b) => a - b)).toEqual([50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
});
