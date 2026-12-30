// @vitest-environment jsdom
/** AI help on the screens: who sees a button, what is asked only after a press, what an answer looks like, and what becomes of it. */
import type { Editor } from "@tiptap/react";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buddyReceiverText, NO_BUDDY_AI, permissions, type BuddyAiCan, type BuddyAiReceiver } from "@timesheet/shared";
import { BuddyRuntime } from "../../src/components/buddy/BuddyRuntime";
import { Composer } from "../../src/components/buddy/Composer";
import { aiProblem, hasStyles, markedText, suggestionDoc } from "../../src/lib/buddy/ai";
import { apply, jumpNewest } from "../../src/lib/buddy/engine";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import { useBuddy } from "../../src/lib/buddy/store";
import { useAuthStore } from "../../src/store/auth";
import { chatView, message } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, nothingNew, openMenu, page, settle, show, showPage, signIn, text, tidy, tokenOf, type } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
const work = vi.hoisted(() => ({}) as Record<"create" | "projects" | "members" | "face", ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
vi.mock("../../src/services/api", async (original) => {
  const real = await original<Record<string, object>>();
  return {
    ...real,
    ticketApi: { ...real.ticketApi, create: (...a: unknown[]) => work.create(...a) },
    projectApi: { ...real.projectApi, list: () => work.projects(), assignments: (id: string) => work.members(id) },
    faceApi: { ...real.faceApi, status: () => work.face() }
  };
});
for (const name of API_NAMES) api[name] = vi.fn();
for (const name of ["create", "projects", "members", "face"] as const) work[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no layout; the editor scrolls to the cursor.
Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const ALL: BuddyAiCan = { catchUp: true, improveText: true, translate: true, draftTicket: true };
const may = (useAi: BuddyAiCan) => ({ can: { createGroups: true, sendFiles: false, useAi, linkCards: true } });
const refused = (status: number, code: string, said: string, details?: object) => ({ response: { status, data: { code, message: said, details } } });
const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const source = (seq: number, over: object = {}) => ({ seq, threadSeq: null, sender: "Meera Joshi", sentAt: at(seq), ...over });
const HERE: BuddyAiReceiver = { place: "OUTSIDE", names: ["Anthropic"], near: [] };
const ELSEWHERE: BuddyAiReceiver = { place: "OUTSIDE", names: ["OpenAI"], near: [] };
const moved = () => refused(409, "BUDDY_AI_RECEIVER", "The AI service was changed, so nothing was sent.", { receiver: ELSEWHERE });
const SUMMARY = { state: "DONE", messages: 9, fromAt: at(2), newestOnly: false, points: [{ text: "The launch moved to Monday. <b>x</b>", from: [source(3), source(4)] }, { text: "Asha sends banners.", from: [source(5)] }], used: [3, 4, 5, 6, 7, 8].map((seq) => ({ seq, editChangeSeq: 0 })) };
/** Read up to 2, and six new ones after it. */
const missed = () => {
  api.chat.mockImplementation(async (id: number) => chatView(id, { lastReadSeq: 2, unread: 6 }));
  api.messages.mockResolvedValue(page(Array.from({ length: 8 }, (_, i) => message(i + 1))));
};
const problem = () => document.querySelector("[data-ai-problem]")?.textContent ?? "";
const panel = () => document.querySelector<HTMLElement>("[data-summary]");
const later = <T,>() => {
  let done: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => (done = resolve));
  return { promise, done };
};

beforeEach(() => {
  localStorage.clear();
  answers(api);
  missed();
  api.summarise.mockResolvedValue(SUMMARY);
  work.projects.mockResolvedValue([{ id: "p1", name: "Website" }]);
  work.members.mockResolvedValue([]);
  work.face.mockResolvedValue({ requiredForTicket: false });
  signIn(may(ALL));
  useAuthStore.setState({ accessToken: tokenOf("u1"), user: { id: "u1", role: "EMPLOYEE", permissions: [permissions.TICKETS_WRITE], deniedModules: [] } as never });
});
afterEach(() => {
  tidy();
  for (const fn of [...Object.values(api), ...Object.values(work)]) fn.mockReset();
  useAuthStore.setState({ user: null });
});

describe("what I missed", () => {
  const press = () => click(button("Summarise what I missed"));

  it("is asked only after a press, says before it where the text goes, and starts at the line", async () => {
    await showPage();
    expect(text()).toContain("The text goes to Anthropic, an AI service outside your workspace.");
    expect(api.summarise).not.toHaveBeenCalled();
    await press();
    expect(api.summarise).toHaveBeenCalledTimes(1);
    expect(api.summarise.mock.calls[0][0]).toEqual({ chatId: 1, afterSeq: 2, receiver: HERE });
  });
  it("shows the points as plain text, each with the way to its messages", async () => {
    await showPage();
    await press();
    expect(panel()!.textContent).toContain("The launch moved to Monday. <b>x</b>");
    expect(panel()!.querySelector("b, a")).toBeNull();
    for (const words of ["9 messages from", "AI can be wrong. Open the messages to check.", "Only you see this. It is not saved."]) expect(panel()!.textContent).toContain(words);
    Element.prototype.scrollIntoView = vi.fn();
    const chips = [...panel()!.querySelectorAll("li button")];
    expect(chips).toHaveLength(3);
    await click(chips[2]);
    await act(async () => void (await new Promise((r) => setTimeout(r, 60))));
    expect((document.activeElement as HTMLElement).dataset.seq).toBe("5");
    expect(panel()).not.toBeNull();
  });
  it("too few messages: no panel, one sentence in place of the button", async () => {
    api.summarise.mockResolvedValue({ state: "TOO_FEW" });
    await showPage();
    await press();
    expect(panel()).toBeNull();
    expect(text()).toContain("You can read these faster");
    expect(button("Summarise what I missed")).toBeUndefined();
    expect(document.activeElement?.textContent).toContain("You can read these faster");
  });
  it("Cancel ends the request, and an answer that comes later is not shown", async () => {
    const wait = later<typeof SUMMARY>();
    api.summarise.mockReturnValue(wait.promise);
    await showPage();
    await press();
    expect(text()).toContain("Summarising the new messages");
    const signal = api.summarise.mock.calls[0][1] as AbortSignal;
    await click(button("Cancel"));
    expect(signal.aborted).toBe(true);
    wait.done(SUMMARY);
    await settle();
    expect(panel()).toBeNull();
    expect(text()).not.toContain("launch moved");
  });
  const gone = { byId: "u2", at: at(30) };
  it.each([
    ["deleted", message(4, { deleted: gone, html: null, changeSeq: 20 })],
    ["edited", message(4, { editChangeSeq: 20, changeSeq: 20 })],
    ["deleted, and no point names it", message(8, { deleted: gone, html: null, changeSeq: 20 })],
    ["edited, a reply that is not loaded", message(6, { threadSeq: 3, editChangeSeq: 20, changeSeq: 20 })]
  ])("goes away when a message it was made of is %s, and does not come back", async (_what, changed) => {
    await showPage();
    await press();
    act(() => apply(1, [changed]));
    expect(text()).not.toContain("launch moved");
    expect(problem()).toContain("The summary was removed.");
    act(() => apply(1, [message(changed.seq, { changeSeq: 21 })]));
    expect(text()).not.toContain("launch moved");
    api.summarise.mockResolvedValue({ ...SUMMARY, used: SUMMARY.used.map((one) => ({ ...one, editChangeSeq: 20 })).filter((one) => !changed.deleted || one.seq !== changed.seq) });
    await click(button("Summarise again"));
    expect(api.summarise).toHaveBeenCalledTimes(2);
    expect(text()).toContain("launch moved");
  });
  it("stays for a reaction, for an edit it already knows, and for a message it does not use", async () => {
    api.summarise.mockResolvedValue({ ...SUMMARY, used: [{ seq: 3, editChangeSeq: 15 }, { seq: 4, editChangeSeq: 0 }] });
    await showPage();
    await press();
    act(() => apply(1, [message(3, { editChangeSeq: 15, changeSeq: 30 }), message(4, { changeSeq: 31 }), message(5, { deleted: gone, html: null, changeSeq: 32 }), message(40, { editChangeSeq: 33, changeSeq: 33 })]));
    expect(text()).toContain("launch moved");
  });
  it("asks for what changed when the chat is loaded anew, and goes when that can't be told", async () => {
    await showPage();
    await press();
    // The newest page, without message 4: only the list of changes tells of it.
    api.messages.mockResolvedValue(page([message(90), message(91)], { olderMore: true, changeSeq: 95 }));
    api.changes.mockImplementation(async (_id: number, after: number) => (after < 50 ? { ...nothingNew(95), messages: [message(60, { changeSeq: 60 })] } : nothingNew(95)));
    await act(async () => void (await jumpNewest(1)));
    await settle();
    expect(text()).toContain("launch moved");
    api.messages.mockResolvedValue(page([message(98), message(99)], { olderMore: true, changeSeq: 120 }));
    api.changes.mockImplementation(async (_id: number, after: number) => (after < 100 ? { ...nothingNew(120), messages: [message(4, { editChangeSeq: 100, changeSeq: 100 })] } : nothingNew(120)));
    await act(async () => void (await jumpNewest(1)));
    await settle();
    expect(problem()).toContain("The summary was removed.");
    api.summarise.mockResolvedValue({ ...SUMMARY, used: [{ seq: 4, editChangeSeq: 100 }] });
    await click(button("Summarise again"));
    expect(text()).toContain("launch moved");
    api.messages.mockResolvedValue(page([message(98), message(99)], { olderMore: true, changeSeq: 140 }));
    api.changes.mockRejectedValue(new Error("no line"));
    await act(async () => void (await jumpNewest(1)));
    await settle();
    expect(problem()).toContain("The summary was removed.");
  });
  it("a failure, a limit and a lost message each say what happened", async () => {
    await showPage();
    api.summarise.mockRejectedValue(refused(502, "BUDDY_AI_FAILED", "The AI gave no answer. Try again."));
    await press();
    expect(problem()).toContain("The summary didn't work.");
    api.summarise.mockRejectedValue(refused(429, "BUDDY_TOO_MANY", "You have reached 20 AI requests this hour.", { retryAfterSeconds: 600 }));
    await click(button("Try again"));
    expect(problem()).toMatch(/^You have reached 20 AI requests this hour\. Try again after \d/);
    expect(button("Try again")).toBeUndefined();
    await click(button("Close"));
    expect(panel()).toBeNull();
    expect((document.activeElement as HTMLElement).textContent).toContain("Summarise what I missed");
  });
  it("says so when only the newest were read", async () => {
    api.summarise.mockResolvedValue({ ...SUMMARY, messages: 300, newestOnly: true });
    await showPage();
    await press();
    expect(text()).toContain("Only the newest 300 messages were used.");
  });
});

it("without the right to a helper there is no trace of it, and nothing is looked up", async () => {
  signIn(may(NO_BUDDY_AI));
  await showPage();
  await openMenu(document.querySelector('[data-seq="3"] [aria-label="More"]') ?? (await reveal(3)));
  expect(button("Make a ticket")).toBeTruthy();
  expect(button("Translate")).toBeUndefined();
  for (const name of ["Summarise what I missed", "Improve my text with AI"]) expect(button(name)).toBeUndefined();
  await click(button("Make a ticket"));
  expect(button("Suggest from the discussion")).toBeUndefined();
  expect(api.aiReceiver).not.toHaveBeenCalled();
});

/** The bar of one message is there while it is pointed at. */
async function reveal(seq: number) {
  const row = document.querySelector<HTMLElement>(`[data-seq="${seq}"]`)!;
  act(() => void row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
  await settle();
  return row.querySelector('[aria-label="More"]');
}

describe("the receiver", () => {
  it("no button that sends anything until it is known where the text goes, and a way to look again", async () => {
    const wait = later<BuddyAiReceiver>();
    api.aiReceiver.mockReturnValueOnce(wait.promise);
    await showPage();
    expect(text()).toContain("Looking up where the text goes");
    expect(button("Summarise what I missed")).toBeUndefined();
    wait.done(HERE);
    await settle();
    expect(button("Summarise what I missed")).toBeTruthy();
  });
  it("none either when the lookup failed", async () => {
    api.aiReceiver.mockRejectedValueOnce(refused(500, "X", "Not now."));
    await showPage();
    expect(text()).toContain("It could not be found out where the text goes. Not now.");
    expect(button("Summarise what I missed")).toBeUndefined();
    await click(button("Look again"));
    expect(button("Look again")).toBeUndefined();
    await click(button("Summarise what I missed"));
    expect(api.summarise.mock.calls[0][0].receiver).toEqual(HERE);
  });
  it("another one by now: the screen names it, and only the next press sends the text there", async () => {
    api.summarise.mockRejectedValueOnce(moved());
    await showPage();
    await click(button("Summarise what I missed"));
    expect(problem()).toContain("The AI service was changed, so nothing was sent.");
    expect(panel()!.querySelector("[data-receiver]")!.textContent).toContain("goes to OpenAI");
    expect(text()).not.toContain("goes to Anthropic");
    expect(api.summarise).toHaveBeenCalledTimes(1);
    await click(button("Try again"));
    expect(api.summarise.mock.calls[1][0].receiver).toEqual(ELSEWHERE);
    expect(text()).toContain("launch moved");
  });
});

it("in the small window the summary is still there after a thread was opened", async () => {
  api.chat.mockImplementation(async (id: number) => chatView(id, { lastReadSeq: 2, unread: 6 }));
  api.thread.mockResolvedValue({ root: message(3), messages: [message(4, { threadSeq: 3 })], people: [], more: false });
  api.summarise.mockResolvedValue({ ...SUMMARY, points: [{ text: "The launch moved.", from: [source(4, { threadSeq: 3 })] }] });
  useBuddyShell.setState({ dockOpen: true });
  await show(createElement(BuddyRuntime));
  await click([...document.querySelectorAll('[data-buddy-layer] button')].find((b) => b.textContent?.includes("Meera Joshi")));
  await click(button("Summarise what I missed"));
  await click(panel()!.querySelector("li button"));
  expect(document.querySelector("[data-covered]")).not.toBeNull();
  await click(button("Close the thread") ?? button(/^Back/));
  expect(document.querySelector("[data-covered]")).toBeNull();
  expect(panel()!.textContent).toContain("The launch moved.");
  expect(api.summarise).toHaveBeenCalledTimes(1);
  useBuddyShell.setState({ dockOpen: false });
});

describe("translating a message", () => {
  const choose = async (seq = 3) => {
    await openMenu(await reveal(seq));
    await click(button("Translate"));
  };
  const translate = () => click([...document.querySelectorAll('[aria-label="Translation"] button')].find((b) => b.textContent === "Translate"));

  it("asks for the language once, names the message and not its text, and keeps only the language", async () => {
    api.translate.mockResolvedValue({ text: "Power cut on <i>Sunday</i>.", language: "English" });
    await showPage();
    await choose();
    expect(api.translate).not.toHaveBeenCalled();
    expect(text()).toContain("Your choice is kept in this browser.");
    await translate();
    expect(api.translate.mock.calls[0][0]).toEqual({ chatId: 1, seq: 3, language: "English", receiver: HERE });
    expect(document.querySelector("[data-translation]")!.textContent).toBe("Power cut on <i>Sunday</i>.");
    expect(text()).toContain("Translated by AI. It can be wrong.");
    expect(JSON.stringify({ ...localStorage })).toContain("English");
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("Power cut");
    await click(button("Show less"));
    expect(document.querySelector("[data-translation]")).toBeNull();
  });
  it("a kept language is chosen already, but nothing goes out before the receiver was shown and the button pressed", async () => {
    localStorage.setItem("timesheet.buddy.language", "Hindi");
    api.translate.mockResolvedValue({ text: "x", language: "Hindi" });
    await showPage();
    await choose(4);
    expect(api.translate).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Translation"] [data-receiver]')!.textContent).toContain("goes to Anthropic");
    await translate();
    expect(api.translate.mock.calls[0][0]).toEqual({ chatId: 1, seq: 4, language: "Hindi", receiver: HERE });
  });
  it("an edited message no longer shows the old translation, and a deleted one shows none", async () => {
    api.translate.mockResolvedValue({ text: "Old words", language: "English" });
    await showPage();
    await choose();
    await translate();
    const set = (patch: object) => act(() => useBuddy.setState((s) => ({ windows: { ...s.windows, 1: { ...s.windows[1], messages: s.windows[1].messages.map((m) => (m.seq === 3 ? { ...m, ...patch } : m)) } } }) as never));
    set({ html: "<p>New</p>", editedAt: at(40) });
    expect(text()).not.toContain("Old words");
    expect(button("Translate again")).toBeTruthy();
    expect(document.querySelector('[aria-label="Translation"] [data-receiver]')).not.toBeNull();
    set({ html: null, deleted: { byId: "u2", at: at(41) } });
    expect(document.querySelector('[aria-label="Translation"]')).toBeNull();
  });
  it("keeps the focus when a button goes away with what it was part of", async () => {
    api.translate.mockResolvedValue({ text: "x", language: "English" });
    await showPage();
    await choose();
    const box = () => document.querySelector<HTMLElement>('[aria-label="Translation"]')!;
    const pressByKey = async (name: string) => {
      const el = [...box().querySelectorAll("button")].find((b) => b.textContent === name)!;
      act(() => el.focus());
      await click(el);
      expect(document.activeElement).toBe(box());
    };
    await pressByKey("Translate");
    await pressByKey("Change language");
  });
  it("says what went wrong", async () => {
    api.translate.mockRejectedValue(refused(403, "BUDDY_AI_OFF", "Translating messages is switched off for this workspace."));
    await showPage();
    await choose();
    await translate();
    expect(problem()).toBe("The translation didn't work. Translating messages is switched off for this workspace.");
    expect(button("Try again")).toBeUndefined();
  });
});

describe("improving my text", () => {
  const DRAFT = '<p>Hi <span data-mention-id="u2" data-mention-label="Meera Joshi">@Meera Joshi</span>, the <strong>thing</strong> is late</p>';
  const box = () => document.querySelector<HTMLElement>(".tiptap")!;
  const open = async (html = DRAFT) => {
    useBuddy.setState({ views: { 1: chatView(1, { draft: { html, updatedAt: at(1) } }) } } as never);
    await show(createElement(Composer, { chatId: 1, placeholder: "Message" }));
    await click(button("Improve my text with AI"));
  };

  it("sends only the text, puts plain text in its place, and Undo brings the old one back. Nothing is sent to the chat", async () => {
    api.improve.mockResolvedValue({ text: "@[#1], it is late.\n<img src=x onerror=alert(1)>" });
    await open();
    expect(text()).toContain("Bold text, lists and links become plain text.");
    expect(api.improve).not.toHaveBeenCalled();
    await click(button("Shorter"));
    expect(api.improve.mock.calls[0][0]).toEqual({ text: "Hi @[#1], the thing is late", how: "SHORTER", receiver: HERE });
    expect(box().textContent).toContain("<img src=x onerror=alert(1)>");
    expect(box().querySelector("img[src=x]")).toBeNull();
    // Still somebody who gets a notice, not only the name.
    expect(box().querySelector('[data-mention-id="u2"]')).not.toBeNull();
    expect(text()).toContain("AI suggestion added. Check it before you send.");
    expect(api.send).not.toHaveBeenCalled();
    await click(button("Undo"));
    expect(box().querySelector("strong")?.textContent).toBe("thing");
    expect(button("Undo")).toBeUndefined();
  });
  it("cannot be sent or typed over while the AI works, and Cancel gives the text back", async () => {
    api.improve.mockImplementation((_body: unknown, signal: AbortSignal) => new Promise((_ok, no) => signal.addEventListener("abort", () => no(new Error("canceled")))));
    await open();
    await click(button("Clearer"));
    expect(box().getAttribute("contenteditable")).toBe("false");
    expect((button("Send") as HTMLButtonElement).disabled).toBe(true);
    await click(button("Cancel"));
    expect(box().getAttribute("contenteditable")).toBe("true");
    expect(box().textContent).toContain("thing");
    expect(problem()).toBe("");
  });
  const editorOf = () => (box() as unknown as { editor: Editor }).editor;
  const working = async () => {
    const wait = later<{ text: string }>();
    api.improve.mockReturnValue(wait.promise);
    await open();
    await click(button("Shorter"));
    return async (words: string) => {
      wait.done({ text: words });
      await settle();
    };
  };
  it("a text that changed while the AI worked is not replaced; the suggestion waits, and Undo gives back the newer text", async () => {
    const arrives = await working();
    // A draft from another device, or an emoji from a menu that was open.
    act(() => void editorOf().commands.setContent("<p>Newer <em>words</em></p>", { emitUpdate: false }));
    await arrives("@[#1], short");
    expect(box().textContent).toBe("Newer words");
    expect(text()).toContain("Your text changed in the meantime");
    expect(button("Undo")).toBeUndefined();
    await click(button("Use the suggestion"));
    expect(box().textContent).toBe("@Meera Joshi, short");
    await click(button("Undo"));
    expect(box().innerHTML).toContain("Newer <em>words</em>");
  });
  it("the waiting suggestion can be left", async () => {
    const arrives = await working();
    act(() => void editorOf().commands.insertContent("!"));
    await arrives("short");
    await click(button("Keep my text"));
    expect(button("Use the suggestion")).toBeUndefined();
    expect(box().textContent).toContain("thing");
  });
  it("Undo is gone as soon as the text is another one, also from another device", async () => {
    api.improve.mockResolvedValue({ text: "short" });
    await open();
    await click(button("Shorter"));
    expect(button("Undo")).toBeTruthy();
    act(() => void editorOf().commands.setContent("<p>From my phone</p>", { emitUpdate: false }));
    expect(button("Undo")).toBeUndefined();
    expect(box().textContent).toBe("From my phone");
  });
  it("an empty box is told to write first", async () => {
    await open("");
    expect(text()).toContain("Write something first.");
    expect(button("Shorter")).toBeUndefined();
  });
});

describe("a ticket from the discussion", () => {
  const field = (selector: string) => (document.querySelector(selector) as HTMLInputElement).value;
  it("fills the two boxes and creates nothing; Undo brings back what was typed", async () => {
    api.draftTicket.mockResolvedValue({ title: "Login fails", description: "Since Monday.", messages: 3, fromAt: at(31), toAt: at(46) });
    await showPage();
    await openMenu(await reveal(3));
    await click(button("Make a ticket"));
    type(document.querySelector("form input"), "Mine");
    expect(api.draftTicket).not.toHaveBeenCalled();
    await click(button("Suggest from the discussion"));
    expect(api.draftTicket.mock.calls[0][0]).toEqual({ chatId: 1, seq: 3, receiver: HERE });
    expect([field("form input"), field("form textarea")]).toEqual(["Login fails", "Since Monday."]);
    expect(text()).toMatch(/From 3 messages, .+ to /);
    expect(text()).toContain("Nothing is created yet.");
    expect(work.create).not.toHaveBeenCalled();
    await click(button("Undo"));
    expect(field("form input")).toBe("Mine");
  });
  it("what was typed while it was made, or after it, is not lost", async () => {
    const wait = later<object>();
    api.draftTicket.mockReturnValue(wait.promise);
    await showPage();
    await openMenu(await reveal(3));
    await click(button("Make a ticket"));
    type(document.querySelector("form input"), "Mine");
    await click(button("Suggest from the discussion"));
    type(document.querySelector("form input"), "Mine, longer");
    wait.done({ title: "Login fails", description: "Since Monday.", messages: 3, fromAt: at(31), toAt: at(46) });
    await settle();
    expect(field("form input")).toBe("Mine, longer");
    expect(text()).toContain("You changed the text in the meantime");
    await click(button("Use the suggestion"));
    expect(field("form input")).toBe("Login fails");
    type(document.querySelector("form input"), "Login fails on phones");
    expect(button("Undo")).toBeUndefined();
    type(document.querySelector("form input"), "Login fails");
    await click(button("Undo"));
    expect(field("form input")).toBe("Mine, longer");
  });
});

describe("the words", () => {
  it("say where the text goes", () => {
    const say = (place: BuddyAiReceiver["place"], ...names: string[]) => buddyReceiverText({ place, names, near: [] });
    expect(say("SERVER", "llama.cpp")).toBe("The text goes to the AI model on this server. It does not leave it.");
    expect(say("OWN_NETWORK", "Ollama")).toContain("inside your own network");
    expect(say("OUTSIDE", "Anthropic", "OpenAI")).toContain("goes to Anthropic or OpenAI, an AI service outside");
  });
  it("the time of a limit is after it ends, tomorrow when it is", () => {
    const now = new Date(2026, 11, 28, 10, 50, 30);
    const limit = (seconds: number) => aiProblem(refused(429, "BUDDY_TOO_MANY", "Too many.", { retryAfterSeconds: seconds }), "f", "r", now).text;
    expect(limit(60)).toMatch(/52/);
    expect(limit(20 * 3600)).toMatch(/tomorrow\.$/);
  });
  it("a suggestion holds text and the people already mentioned, by who they are and not by their name", () => {
    const [ana, one, two] = [{ id: "n", label: "Ana" }, { id: "a", label: "Asha Rao" }, { id: "b", label: "Asha Rao" }];
    // An editor with three people mentioned, one of them twice, and a text that has a mark of its own.
    const people = [ana, one, two, one];
    const editor = { getText: ({ textSerializers }: { textSerializers?: Record<string, (props: { node: { attrs: Record<string, unknown> } }) => string> }) => `[#2] ${people.map((attrs) => textSerializers?.mention({ node: { attrs } }) ?? `@${attrs.label}`).join(" ")} @Anand` };
    const { text: marked, mentions } = markedText(editor);
    expect(marked).toBe("[#2] @[#1] @[#3] @[#4] @[#3] @Anand");
    const { content } = suggestionDoc("Hi @[#4], @[#1]and @Anand, [#2]\n\n[x](http://evil.test) @[#9]", mentions);
    expect(content.map((p) => p.content)).toEqual([
      [{ type: "text", text: "Hi " }, { type: "mention", attrs: two }, { type: "text", text: ", " }, { type: "mention", attrs: ana }, { type: "text", text: "and @Anand, [#2]" }],
      [{ type: "text", text: "[x](http://evil.test) @[#9]" }]
    ]);
    const before = { type: "doc", content: [{ type: "paragraph", content: [{ type: "mention", attrs: ana }] }] };
    expect([hasStyles(before), hasStyles({ type: "doc", content: [{ type: "bulletList" }] })]).toEqual([false, true]);
  });
});
