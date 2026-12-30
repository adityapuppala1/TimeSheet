// @vitest-environment jsdom
/** The screens around the messages: actions beside a message, group details, the server away, and drawing no more than needed. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendHealthGate } from "../../src/components/BackendHealthGate";
import { BuddyRuntime } from "../../src/components/buddy/BuddyRuntime";
import { DetailsPanel } from "../../src/components/buddy/DetailsPanel";
import { apply, learn, openChat, saveDraft, stop } from "../../src/lib/buddy/engine";
import { useOutage } from "../../src/lib/buddy/outage";
import { useBuddy } from "../../src/lib/buddy/store";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import * as safeHtml from "../../src/lib/safe-html";
import { useAuthStore } from "../../src/store/auth";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, openMenu, page, settle, show, showPage, signIn, text, tidy, type, upTo } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
const health = vi.hoisted(() => ({ level: "healthy" as string }));
vi.mock("../../src/hooks/use-backend-health", () => ({ useBackendHealth: () => ({ level: health.level, lastOkAt: null, newServerVersion: null, checkNow: () => {} }) }));
const shell = vi.hoisted(() => ({ status: null as unknown }));
vi.mock("../../src/lib/buddy-shell", async (original) => ({ ...(await original<object>()), useBuddyStatus: () => ({ data: shell.status, refetch: async () => ({ data: shell.status }) }) }));
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const group = (patch = {}) =>
  chatView(2, { kind: "GROUP", name: "Launch", otherId: null, myRole: "OWNER", memberCount: 130, can: { change: true, addPeople: true, changeRoles: true, archive: true, leave: true, mentionEveryone: true, deleteAny: true }, lastOwner: true, ...patch });
const member = (id: string, name: string, role = "MEMBER") => ({ role, joinedAt: "2026-01-01T00:00:00.000Z", person: { id, name, avatarUrl: null, designation: "Designer", active: true } });
const overlay = () => document.querySelector('[role="alertdialog"]');

beforeEach(() => {
  answers(api);
  health.level = "healthy";
  shell.status = status();
  signIn();
});
afterEach(() => {
  tidy();
  useAuthStore.setState({ user: null });
  useOutage.setState({ level: "healthy", chatPageOpen: false });
  useBuddyShell.setState({ dockOpen: false });
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("the actions of a message", () => {
  const row = (seq: number) => document.querySelector<HTMLElement>(`[data-seq="${seq}"]`)!;
  const bars = () => document.querySelectorAll('[aria-label="Message actions"]');
  const tap = async (el: Element) => {
    await act(async () => void el.dispatchEvent(Object.assign(new MouseEvent("click", { bubbles: true }), { pointerType: "touch" })));
    await settle(2);
  };

  it("open by tapping the message, for one message at a time, and close by tapping again", async () => {
    await showPage();
    expect(bars()).toHaveLength(0);
    await tap(row(1).querySelector(".buddy-text")!);
    expect(row(1).querySelector('[aria-label="Message actions"]')).not.toBeNull();
    await tap(row(2).querySelector(".buddy-text")!);
    expect(bars()).toHaveLength(1);
    expect(row(2).querySelector('[aria-label="Message actions"]')).not.toBeNull();
    await tap(row(2).querySelector(".buddy-text")!);
    expect(bars()).toHaveLength(0);
  });

  it("are all in the menu, and Reply takes the message to the message box", async () => {
    await showPage();
    await tap(row(1).querySelector(".buddy-text")!);
    await openMenu(button("More"));
    const items = [...document.querySelectorAll("[role=menuitem]")].map((i) => i.textContent?.trim());
    expect(items).toEqual(["Add a reaction", "Reply", "Reply in thread", "Forward", "Pin", "Report"]);
    await click(button("Reply in thread"));
    expect(document.querySelector('[aria-label="Thread"]')).not.toBeNull();
  });
});

describe("an incoming message", () => {
  it("makes safe only its own text, not that of every message on screen", async () => {
    api.messages.mockResolvedValue(page(upTo(50)));
    api.chat.mockResolvedValue(chatView(1, { lastSeq: 50, lastReadSeq: 50 }));
    const safe = vi.spyOn(safeHtml, "safeBuddyHtml");
    await showPage();
    safe.mockClear();
    const people = useBuddy.getState().people;
    act(() => {
      learn([{ ...chatView(1).people[0] }]);
      apply(1, [message(51)]);
    });
    await settle();
    expect(text()).toContain("message 51");
    expect(useBuddy.getState().people).toBe(people);
    expect(safe.mock.calls.filter(([html]) => /message/.test(html ?? ""))).toHaveLength(1);
  });
});

describe("group details", () => {
  const panel = async (view = group()) => {
    api.chat.mockResolvedValue(view);
    api.members.mockImplementation(async (_id: number, q: string) => {
      const all = [member("u1", "Asha Rao", "OWNER"), member("u2", "Meera Joshi", "ADMIN"), ...Array.from({ length: 128 }, (_, i) => member(`p${i}`, `Person ${i}`))];
      const found = all.filter((m) => m.person.name.toLowerCase().includes(q.toLowerCase()));
      return { members: found.slice(0, 100), more: found.length > 100 };
    });
    await openChat(2);
    await show(createElement(DetailsPanel, { chatId: 2, onClose: () => {} }));
  };

  it("have a small menu for each member, but not for you", async () => {
    await panel();
    expect(button("More for Asha Rao")).toBeUndefined();
    await openMenu(button("More for Meera Joshi"));
    expect([...document.querySelectorAll("[role=menuitem]")].map((i) => i.textContent?.trim())).toEqual(["Make owner", "Make member", "Remove from group"]);
    api.role.mockResolvedValue(group());
    await click(button("Make owner"));
    expect(api.role).toHaveBeenCalledWith(2, "u2", "OWNER");
  });

  it("ask before removing", async () => {
    await panel();
    await openMenu(button("More for Meera Joshi"));
    await click(button("Remove from group"));
    expect(overlay()?.textContent).toContain("Remove Meera Joshi?");
    expect(api.removeMember).not.toHaveBeenCalled();
  });

  it("let an admin remove members only", async () => {
    await panel(group({ myRole: "ADMIN", can: { ...group().can, changeRoles: false, archive: false }, lastOwner: false }));
    expect(button("More for Meera Joshi")).toBeUndefined();
    await openMenu(button("More for Person 1"));
    expect([...document.querySelectorAll("[role=menuitem]")].map((i) => i.textContent?.trim())).toEqual(["Remove from group"]);
  });

  it("mute and favourite are switches, with the length of a mute", async () => {
    await panel(group({ muted: true, mutedUntil: null }));
    expect(button("Mute")?.getAttribute("aria-checked")).toBe("true");
    const lengths = [...document.querySelectorAll<HTMLOptionElement>('[aria-label="Mute for how long"] option')].map((o) => o.value);
    expect(lengths).toEqual(["ALWAYS", "HOUR", "DAY", "WEEK"]);
    api.mine.mockResolvedValue(undefined);
    await click(button("Mute"));
    expect(api.mine).toHaveBeenCalledWith(2, { mute: "OFF" });
    await click(button("Favourite"));
    expect(api.mine).toHaveBeenCalledWith(2, { favourite: true });
  });

  it("the next owner is found among all members, also beyond the first page", async () => {
    await panel();
    await click(button("Leave group"));
    expect(overlay()?.textContent).not.toContain("Person 120");
    type(document.querySelector('[aria-label="Search all members"]'), "Person 120");
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))));
    await settle();
    const choice = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Person 120"))!.querySelector("input")!;
    await click(choice);
    api.leave.mockResolvedValue(group({ left: true }));
    await click([...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === "Leave group"));
    expect(api.leave).toHaveBeenCalledWith(2, "p120");
  });
});

describe("the server can't be reached", () => {
  it("covers every other page as before", async () => {
    health.level = "down";
    await show(createElement(BackendHealthGate));
    expect(overlay()?.textContent).toContain("Can't reach the server");
    expect(overlay()?.className).toContain("z-100");
    expect(overlay()?.getAttribute("aria-modal")).toBe("true");
    expect(useOutage.getState().level).toBe("down");
  });

  it("leaves the chat page usable", async () => {
    await showPage();
    health.level = "down";
    await show(createElement(BackendHealthGate));
    expect(overlay()).toBeNull();
    expect(text()).toContain("You're offline. Messages will be sent when you're back.");
    expect(document.querySelector('[role="textbox"]')).not.toBeNull();
  });

  it("lets the small chat window above the overlay", async () => {
    useBuddyShell.setState({ dockOpen: true });
    health.level = "down";
    await show(createElement(BackendHealthGate));
    expect(overlay()?.className).toContain("z-100");
    expect(overlay()?.getAttribute("aria-modal")).toBe("false");
  });
});

it("a contact event refreshes the contacts on any page", async () => {
  useAuthStore.setState({ user: { id: "u1" } as never });
  stop(); // so that BuddyRuntime opens the line below
  let hear!: (event: unknown) => void;
  const encoder = new TextEncoder();
  api.openStream.mockImplementation(async () => new Response(new ReadableStream({ start: (c) => { hear = (e) => c.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`)); } }), { headers: { "content-type": "text/event-stream" } }));
  const { client } = await show(createElement(BuddyRuntime), "/app/tickets");
  const refreshed = vi.spyOn(client, "invalidateQueries");
  await settle();
  act(() => hear({ kind: "contact" }));
  await settle();
  expect(refreshed.mock.calls.map(([f]) => JSON.stringify(f?.queryKey))).toContain('["buddy","contacts"]');
});

it("a refreshed chat keeps the draft typed here", async () => {
  await openChat(1);
  await saveDraft(1, "<p>Words</p>");
  expect(useBuddy.getState().views[1].hasDraft).toBe(true);
});

describe("a panel on a phone, opened by a link", () => {
  const phone = () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 639px"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  afterEach(() => vi.unstubAllGlobals());

  it("loads the chat itself, and can try again", async () => {
    phone();
    api.members.mockResolvedValue({ members: [], total: 0, page: 1, pageSize: 50 });
    api.chat.mockRejectedValueOnce({ response: { status: 500, data: {} } }).mockResolvedValue(group());
    await showPage("/app/chat/2?panel=details");
    await settle(4);
    expect(text()).toContain("The chat could not be loaded.");
    await click(button("Try again"));
    expect(text()).toContain("Launch");
    expect(button("Leave group")).toBeTruthy();
  });

  it("shows a thread too", async () => {
    phone();
    api.thread.mockResolvedValue({ root: message(1), messages: [message(3)], people: [], more: false });
    await showPage("/app/chat/1?thread=1");
    await settle(4);
    expect(document.querySelectorAll("[data-message]")).toHaveLength(2);
  });
});

describe("without a connection", () => {
  it("nothing on the chat page is loaded only when it is first opened", () => {
    // A part that loads late can't load offline, and a failed load takes the whole page down.
    const parts = import.meta.glob("../../src/components/buddy/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const late = Object.entries(parts).filter(([file, source]) => !file.endsWith("BuddyShell.tsx") && /\b(lazy|import)\(/.test(source)).map(([file]) => file);
    expect(Object.keys(parts).length).toBeGreaterThan(10);
    expect(late).toEqual([]);
  });
});
