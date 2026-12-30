// @vitest-environment jsdom
/** Buddy Chat: stickers, a person's status beside their name, hiding what one has read, and checklists. */
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDDY_LIVE, BUDDY_STICKERS, type BuddyChoicesView } from "@timesheet/shared";
import { MemberList } from "../../src/components/buddy/details/MemberList";
import { NotificationChoices } from "../../src/components/buddy/NotificationChoices";
import { StickerPicture } from "../../src/components/buddy/stickers/pictures";
import { StickerPicker } from "../../src/components/buddy/stickers/StickerPicker";
import { openChat, start, stop } from "../../src/lib/buddy/engine";
import { unionView } from "../../src/lib/buddy/share";
import { presenceOf, presenceWords } from "../../src/lib/buddy/status";
import { useBuddy } from "../../src/lib/buddy/store";
import { chatView, message, status, summary } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, failure, openMenu, page, settle, show, showPage, signIn, text, tidy } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has neither, and the editor asks when it takes the focus.
Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

beforeEach(() => {
  answers(api);
  signIn();
});
afterEach(() => {
  tidy();
  for (const fn of Object.values(api)) fn.mockReset();
});

const NO_STICKERS = { can: { ...status().can, stickers: false } };
const box = () => document.querySelector<HTMLElement>('[role="textbox"]')!;
const editor = () => (box() as unknown as { editor: { commands: Record<string, (...args: unknown[]) => boolean>; getHTML: () => string } }).editor;
const press = (key: string, on: Element = document.activeElement!) => act(() => void on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const sticker = (seq: number, patch = {}) => message(seq, { sticker: "well-done", html: "<p>Sticker: Well done</p>", ...patch });
/** A second and a bit: the engine looks once a second. */
const aSecond = () => act(async () => void (await new Promise((r) => setTimeout(r, 1200))));

describe("the pictures", () => {
  it("every sticker has one of its own, drawn here with nothing from outside", () => {
    const drawn = BUDDY_STICKERS.map(({ id }) => renderToStaticMarkup(createElement(StickerPicture, { id })));
    expect(new Set(drawn).size).toBe(BUDDY_STICKERS.length);
    for (const svg of drawn) {
      expect(svg).toMatch(/^<svg/);
      expect(svg).not.toMatch(/href|url\(|<image|<script|http/);
    }
  });

  it("carries its name where it stands alone, and is silent beside its name", () => {
    expect(renderToStaticMarkup(createElement(StickerPicture, { id: "well-done", named: true }))).toContain('aria-label="Sticker: Well done"');
    expect(renderToStaticMarkup(createElement(StickerPicture, { id: "well-done" }))).toContain('aria-hidden="true"');
  });
});

describe("choosing a sticker", () => {
  it("is one Tab stop, moved through with the arrow keys, Home and End", async () => {
    await show(createElement(StickerPicker, { onPick: () => {} }));
    const all = [...document.querySelectorAll<HTMLElement>('[aria-label="Stickers"] button')];
    expect(all.map((b) => b.textContent)).toEqual(BUDDY_STICKERS.map((s) => s.name));
    const stops = () => all.filter((b) => b.tabIndex === 0);
    act(() => all[0].focus());
    for (const [key, at] of [["ArrowRight", 1], ["ArrowDown", 4], ["ArrowLeft", 3], ["ArrowUp", 0], ["ArrowUp", 0], ["End", all.length - 1], ["ArrowRight", all.length - 1], ["Home", 0]] as const) {
      press(key);
      expect(document.activeElement, key).toBe(all[at]);
      expect(stops(), key).toEqual([all[at]]);
    }
  });

  it("sends it at once and keeps what is written in the box", async () => {
    api.send.mockResolvedValue({ message: sticker(3, { senderId: "u1" }), changeSeq: 3, people: [] });
    await showPage();
    act(() => void editor().commands.setContent("<p>Half a sentence</p>", { emitUpdate: true }));
    await click(button("Stickers"));
    await click(button("Well done"));
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(api.send.mock.calls[0][1]).toMatchObject({ sticker: "well-done", html: "" });
    expect(box().textContent).toBe("Half a sentence");
    expect(document.querySelector('[aria-label="Stickers"][role="group"]')).toBeNull();
  });

  it("isn't offered where the workspace has switched stickers off", async () => {
    stop();
    signIn(NO_STICKERS);
    await showPage();
    expect(button("Emoji")).toBeTruthy();
    expect(button("Stickers")).toBeUndefined();
  });
});

describe("a sticker in a chat", () => {
  it("shows as a picture with its name, also after the switch went off, and can be deleted but not edited", async () => {
    stop();
    signIn(NO_STICKERS);
    api.messages.mockResolvedValue(page([message(1, { senderId: "u1" }), sticker(2, { senderId: "u1" })]));
    await showPage();
    const [words, picture] = [...document.querySelectorAll<HTMLElement>("[data-message]")];
    expect(picture.querySelector('svg[role="img"]')?.getAttribute("aria-label")).toBe("Sticker: Well done");
    const actions = async (row: HTMLElement) => {
      await act(async () => void row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
      await openMenu([...row.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "More"));
      const names = [...document.querySelectorAll("button, [role=menuitem]")].map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim());
      await act(async () => void row.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })));
      await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      return names;
    };
    const onPicture = await actions(picture);
    expect(onPicture).toEqual(expect.arrayContaining(["Reply", "Delete"]));
    expect(onPicture).not.toContain("Edit");
    expect(await actions(words)).toContain("Edit");
  });

  it("one this version doesn't know shows its words", async () => {
    api.messages.mockResolvedValue(page([message(1), message(2, { sticker: "from-the-future" as never, html: "<p>Sticker: Later</p>" })]));
    await showPage();
    expect(text()).toContain("Sticker: Later");
  });

  it("only one that has just come moves", async () => {
    const old = new Date(Date.now() - 60_000).toISOString();
    api.messages.mockResolvedValue(page([sticker(1, { sentAt: old }), sticker(2)]));
    await showPage();
    expect([...document.querySelectorAll('svg[role="img"]')].map((s) => s.classList.contains("buddy-pop"))).toEqual([false, true]);
  });
});

describe("a checklist", () => {
  it("is made with its button, goes on with Enter instead of sending, and is ticked in the box", async () => {
    await showPage();
    await click(button("Text style"));
    await click(button("Checklist"));
    act(() => void editor().commands.insertContent("Book the room"));
    press("Enter", box());
    expect(api.send).not.toHaveBeenCalled();
    act(() => void editor().commands.insertContent("Send the list"));
    const boxes = [...box().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => b.getAttribute("aria-label"))).toEqual(["Not done", "Not done"]);
    await click(boxes[0]);
    expect(editor().getHTML()).toMatch(/data-checked="true".*Book the room.*data-checked="false".*Send the list/s);
  });
});

describe("what is said beside a name", () => {
  const now = new Date(2027, 0, 13, 15); // a Wednesday
  const state = (patch: object) => ({ online: new Set<string>(), away: new Set<string>(), standing: {}, ...patch });

  it("one thing: leave, then the end of the shift, then away, then online; nothing when nothing is known", () => {
    const here = { online: new Set(["a"]), away: new Set(["a"]) };
    expect(presenceOf(state({ ...here, standing: { a: { userId: "a", state: "LEAVE", until: null } } }), "a")).toBe("LEAVE");
    expect(presenceOf(state({ ...here, standing: { a: { userId: "a", state: "SHIFT_ENDED" } } }), "a")).toBe("SHIFT_ENDED");
    expect(presenceOf(state(here), "a")).toBe("AWAY");
    expect(presenceOf(state({ online: here.online }), "a")).toBe("ONLINE");
    expect(presenceOf(state(here), "b")).toBeNull();
    expect(presenceOf(state(here), null)).toBeNull();
  });

  it("names the day within a week, the date after that, and no day when none is told", () => {
    const leave = (until: string | null) => presenceWords("LEAVE", { userId: "a", state: "LEAVE", until }, now);
    const monday = new Date(2027, 0, 18).toLocaleDateString(undefined, { weekday: "long" });
    expect(leave("2027-01-18")).toBe(`On leave until ${monday}`);
    // The same day a week on would read as today.
    expect(leave("2027-01-20")).toBe(`On leave until ${new Date(2027, 0, 20).toLocaleDateString(undefined, { day: "numeric", month: "long" })}`);
    expect(leave(null)).toBe("On leave");
    expect(leave("2027-01-13")).toBe("On leave");
  });
});

describe("a live connection", () => {
  let hear!: (event: unknown) => void;
  const online = (userIds: string[], away: string[] = []) => act(async () => { hear({ kind: "online", userIds, away }); await new Promise((r) => setTimeout(r, 20)); });
  const connect = async (presence = true) => {
    stop();
    const encoder = new TextEncoder();
    api.openStream.mockImplementation(async () => new Response(new ReadableStream({ start: (c) => { hear = (e) => c.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`)); } }), { headers: { "content-type": "text/event-stream" } }));
    start({ meId: "u1", status: status(), recheck: async () => undefined });
    await settle();
    await act(async () => { hear({ kind: "ready", streamId: "s1", presence }); await new Promise((r) => setTimeout(r, 20)); });
  };
  const lastView = () => api.view.mock.calls.at(-1)?.[0];

  it("asks for the people of the chat list, and shows who is there, away or on leave", async () => {
    api.chats.mockResolvedValue({ chats: [summary(1, { name: "Meera Joshi", otherId: "u2" }), summary(3, { name: "Ravi Menon", otherId: "u3" }), summary(4, { name: "Kiran Bose", otherId: "u4" })], people: chatView(1).people, cursor: null });
    api.peopleStatus.mockResolvedValue({ people: [{ userId: "u3", state: "LEAVE", until: null }] });
    await connect();
    await showPage("/app/chat");
    await aSecond();
    expect(lastView().userIds).toEqual(expect.arrayContaining(["u2", "u3", "u4"]));
    expect(api.peopleStatus.mock.calls[0][0]).toEqual(expect.arrayContaining(["u2", "u3", "u4"]));
    await online(["u2", "u4"], ["u4"]);
    await settle();
    expect([...document.querySelectorAll("[data-presence]")].map((m) => m.getAttribute("data-presence"))).toEqual(["ONLINE", "LEAVE", "AWAY"]);
    expect(text()).toContain("On leave");
  });

  it("asks for the members of a group on screen, never for oneself", async () => {
    api.members.mockResolvedValue({ members: ["u1", "u2", "u5"].map((id) => ({ role: "MEMBER", joinedAt: "2026-01-01T00:00:00.000Z", person: { id, name: id, avatarUrl: null, designation: null, active: true } })), people: [], page: 1, more: false });
    await connect();
    await show(createElement(MemberList, { view: chatView(2, { kind: "GROUP", otherId: null, memberCount: 3 }) }));
    await aSecond();
    expect(lastView().userIds).toEqual(["u2", "u5"]);
  });

  it("of a list with more people than can be asked about, the open group's come first, and the number online is right", async () => {
    const group = Array.from({ length: 60 }, (_, i) => `g${i}`);
    api.chats.mockResolvedValue({ chats: Array.from({ length: 90 }, (_, i) => summary(i + 1, { otherId: `p${i}` })), people: [], cursor: null });
    api.chat.mockImplementation(async (id: number) => chatView(id, { kind: "GROUP", otherId: null, name: "Launch", memberCount: 61, memberIds: ["u1", ...group] }));
    await connect();
    await showPage("/app/chat/1");
    await aSecond();
    const { userIds, ...rest } = lastView();
    expect(userIds).toHaveLength(BUDDY_LIVE.viewPeopleMax);
    expect(userIds.slice(0, 60)).toEqual(group);
    expect(rest).toEqual({ chatIds: [1], streamId: expect.any(String) });
    await online(["g0", "g59", "p3"]);
    await settle();
    expect(text()).toContain("61 members, 2 online");
  });

  it("no number where not everybody in the group is known", async () => {
    api.chat.mockImplementation(async (id: number) => chatView(id, { kind: "GROUP", otherId: null, name: "Launch", memberCount: 150, memberIds: [], people: [{ id: "u2", name: "Meera Joshi", avatarUrl: null, designation: null, active: true }] }));
    await connect();
    await showPage("/app/chat/1");
    await online(["u2"]);
    await settle();
    expect(text()).toContain("150 members");
    expect(text()).not.toContain("online");
  });

  it("an answer that doesn't come leaves nothing old standing", async () => {
    api.chats.mockResolvedValue({ chats: [summary(1, { otherId: "u2" })], people: [], cursor: null });
    api.peopleStatus.mockResolvedValue({ people: [{ userId: "u2", state: "SHIFT_ENDED" }] });
    await connect();
    await showPage("/app/chat");
    await aSecond();
    expect(useBuddy.getState().standing.u2).toBeTruthy();
    api.peopleStatus.mockRejectedValue(failure(500));
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + 4 * 60_000 + 1);
    await aSecond();
    expect(useBuddy.getState().standing).toEqual({});
  });

  it("asks nothing where the workspace has switched the status off", async () => {
    await connect(false);
    await showPage("/app/chat");
    await aSecond();
    expect(api.peopleStatus).not.toHaveBeenCalled();
  });

  it("asks again about somebody who came or went, and not about the others", async () => {
    api.chats.mockResolvedValue({ chats: [summary(1, { otherId: "u2" }), summary(3, { otherId: "u3" })], people: [], cursor: null });
    await connect();
    await showPage("/app/chat");
    await online(["u2", "u3"]);
    await aSecond();
    api.peopleStatus.mockClear();
    await aSecond();
    expect(api.peopleStatus).not.toHaveBeenCalled();
    await online(["u2"]);
    await aSecond();
    expect(api.peopleStatus.mock.calls).toEqual([[["u3"]]]);
  });

  it("says away after ten minutes without use, and back at the first touch", async () => {
    await connect();
    await showPage();
    await settle();
    expect(lastView().idle).toBeUndefined();
    const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + BUDDY_LIVE.awayAfterMinutes * 60_000);
    await aSecond();
    await settle();
    expect(lastView().idle).toBe(true);
    act(() => void window.dispatchEvent(new Event("pointerdown")));
    await aSecond();
    expect(lastView().idle).toBeUndefined();
    clock.mockRestore();
  });

  it("is away only when no tab is used", () => {
    const view = { chatIds: [], userIds: [] };
    expect(unionView([{ ...view, idle: true }, { ...view, idle: true }]).idle).toBe(true);
    expect(unionView([{ ...view, idle: true }, view]).idle).toBeUndefined();
    // An open group of another tab goes before the list of this one.
    const list = { chatIds: [], userIds: Array.from({ length: 100 }, (_, i) => `p${i}`), open: 0 };
    expect(unionView([list, { chatIds: [2], userIds: ["g1", "p200"], open: 1 }]).userIds.slice(0, 2)).toEqual(["g1", "p0"]);
  });

  it("what is known of others goes when the line is lost", async () => {
    await connect();
    await online(["u2"], ["u2"]);
    useBuddy.setState({ standing: { u3: { userId: "u3", state: "SHIFT_ENDED" } } });
    await act(async () => { hear({ kind: "ready", streamId: "s2", presence: true }); await new Promise((r) => setTimeout(r, 20)); });
    const { online: here, away, standing } = useBuddy.getState();
    expect([here.size, away.size, Object.keys(standing).length]).toEqual([0, 0, 0]);
  });
});

describe("what others see of me", () => {
  const view = (workspace = {}, choices = {}): BuddyChoicesView => ({
    choices: { notices: true, showText: true, outsideHours: "WORKSPACE", emailMentions: true, hideReads: false, hideStatus: false, ...choices },
    workspace: { showText: true, outsideHours: "HOLD", emailMentions: true, readReceipts: true, onlineStatus: true, ...workspace }
  });
  const open = async (v: BuddyChoicesView) => {
    api.choices.mockResolvedValue(v);
    api.saveChoices.mockImplementation(async (body: object) => ({ ...v, choices: { ...v.choices, ...body } }));
    await show(createElement(NotificationChoices, { open: true, onOpenChange: () => {} } as never));
  };

  it("each choice is there only while the workspace shows that at all", async () => {
    await open(view({ readReceipts: false }));
    expect(button("Hide what I have read")).toBeUndefined();
    expect(button("Hide my status")).toBeTruthy();
    tidy();
    await open(view({ readReceipts: false, onlineStatus: false }));
    expect(text()).toContain("Short notices");
    expect(text()).not.toContain("What others see of you");
  });

  it("saves one choice, and loads the open chat anew when what I see of others changes with it", async () => {
    await openChat(1);
    useBuddy.setState({ reads: { 1: { u2: 2 } } as never });
    await open(view());
    await click(button("Hide my status"));
    expect(api.saveChoices.mock.calls).toEqual([[{ hideStatus: true }]]);
    expect(Object.keys(useBuddy.getState().reads)).toEqual(["1"]);
    await click(button("Hide what I have read"));
    expect(api.saveChoices.mock.calls[1]).toEqual([{ hideReads: true }]);
    expect(useBuddy.getState().reads).toEqual({});
    expect(button("Hide what I have read")?.getAttribute("aria-checked")).toBe("true");
  });
});
