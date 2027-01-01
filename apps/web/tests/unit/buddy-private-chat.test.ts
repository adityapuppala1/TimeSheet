// @vitest-environment jsdom
/** The list, the picker and the private chat (components/buddy/private/, step 8 of the plan). The engine is a made-up one; its store is the real one. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../src/store/auth";

const door = vi.hoisted(() => ({
  showChat: vi.fn(async (_chatId: number | null) => undefined),
  keyChanges: vi.fn(async (): Promise<unknown> => ({ server: { events: [] }, here: null })),
  sendText: vi.fn((_chat: unknown, _text: string, _replyTo?: string) => "id"),
  deleteForBoth: vi.fn(() => "id"),
  retry: vi.fn(),
  discard: vi.fn(async () => undefined),
  repliedTo: vi.fn((): unknown => null),
  goOn: vi.fn(async (_chat: unknown, _key: string) => undefined),
  findPeople: vi.fn(async (): Promise<unknown> => ({ people: [], more: false })),
  openChatWith: vi.fn(async () => 7),
  reportable: vi.fn((): unknown => null),
  onArrived: vi.fn((_listener: (one: { chatId: number; person: string }) => void) => () => undefined)
}));
vi.mock("../../src/lib/buddy/private/engine", () => door);
vi.mock("../../src/components/buddy/private/CompareNumbers", () => ({ CompareNumbers: () => null, TrialLine: () => null }));
vi.mock("../../src/components/buddy/private/SecurityPanel", () => ({ SecurityPanel: () => null }));

import { PrivateArrivals } from "../../src/components/buddy/private/PrivateList";
import { PickPerson } from "../../src/components/buddy/private/PickPerson";
import { PrivateChat } from "../../src/components/buddy/private/PrivateChat";
import { ChatList } from "../../src/components/buddy/ChatList";
import { PrivateProblem } from "../../src/lib/buddy/private/problem";
import { emptyStore, usePrivate, type PrivateChat as Chat, type PrivateStore } from "../../src/lib/buddy/private/store";
import type { KeptMessage } from "../../src/lib/buddy/private/rows";
import { useBuddy } from "../../src/lib/buddy/store";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import { openMenu, settle } from "./buddy-harness";
import { status, summary } from "./buddy-fixtures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ASHA = { id: "u2", name: "Asha Rao", avatarUrl: null, designation: "Design", active: true };
let n = 0;
const message = (text: string, from = "u2", more: Partial<KeptMessage> = {}): KeptMessage => {
  n += 1;
  return { is: "TEXT", other: "u2", from, device: `d-${from}`, id: `m${n}`, n, text, replyTo: null, at: null, seq: n, sentAt: `2026-12-30T10:${String(n % 60).padStart(2, "0")}:00.000Z`, got: n, sealed: null, ...more };
};
const line = (one: KeptMessage) => ({ line: "MESSAGE" as const, message: one, moved: false, crossed: false, clocks: false });
/** Who every action says it is about. */
const REF = { chatId: 1, userId: "u2" };
const chat = (more: Partial<Chat> = {}, view: Partial<Chat["view"]> = {}): Chat => ({
  view: { id: 1, person: ASHA, lastMessageAt: "2026-12-30T10:31:00.000Z", createdAt: "2026-12-30T09:00:00.000Z", ready: true, sendBlock: null, ...view },
  unlisted: false,
  contact: { key: "k1", state: "SAME", pin: { identityKey: "k1", since: "2026-12-30T09:00:00.000Z" } },
  lines: [line(message("See you at four."))],
  outgoing: [],
  unread: 0,
  held: null,
  notReceived: 0,
  ...more
});
const server = { mode: "TRIAL", reason: null, trial: { until: "2027-01-31", peopleMax: 25 }, me: { id: "u1", workspaceId: "w1" } } as never;

let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((one) => one.textContent?.trim() === name || one.getAttribute("aria-label") === name);
const press = async (name: string) => {
  await act(async () => button(name)!.click());
  await settle(2);
};
const put = (change: Partial<PrivateStore>) => act(() => usePrivate.setState(change));
const store = (chats: Chat[], more: Partial<PrivateStore> = {}) => put({ ...emptyStore(), phase: "OPEN", server, chats, ...more });
const show = async (element: ReturnType<typeof createElement>, at = "/app/chat/private/1") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  router = createMemoryRouter([{ path: "*", element }], { initialEntries: [at] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle(3);
};
const open = (chats: Chat[] = [chat()], more: Partial<PrivateStore> = {}) => {
  store(chats, more);
  return show(createElement(PrivateChat, { chatId: 1 }));
};
const box = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const type = (words: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), words);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = () => act(() => void box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "u1" } as never });
  useBuddy.setState({ status: status(), meId: "" });
});
afterEach(() => {
  act(() => root.unmount());
  put(emptyStore());
  useBuddyShell.setState({ private: null });
  document.body.innerHTML = "";
});

describe("reporting", () => {
  const menuOf = async (words: string) => {
    const row = [...document.querySelectorAll<HTMLElement>("[data-message]")].find((one) => one.textContent?.includes(words))!;
    await act(async () => void row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    await openMenu(row.querySelector('[aria-label="More"]'));
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  };
  const both = () => [line(message("Theirs", "u2", { id: "theirs" })), line(message("Mine", "u1"))];

  it("is offered for the other person's messages only, and opens the dialog for that message", async () => {
    await open([chat({ lines: both() })]);
    expect((await menuOf("Mine")).map((one) => one.textContent?.trim())).not.toContain("Report");
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await settle(3);
    const item = (await menuOf("Theirs")).find((one) => one.textContent?.trim() === "Report")!;
    await act(async () => item.click());
    await settle(5);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Report this message");
    expect(door.reportable).toHaveBeenCalledWith(REF, expect.objectContaining({ from: "u2", device: "d-u2", id: "theirs" }));
  });

  it("two devices that gave the same id: the message that was chosen, and one stop for the Tab key", async () => {
    await open([chat({ lines: [line(message("Threat", "u2", { id: "same", device: "a" })), line(message("Good morning", "u2", { id: "same", device: "b" }))] })]);
    const item = (await menuOf("Threat")).find((one) => one.textContent?.trim() === "Report")!;
    await act(async () => item.click());
    await settle(5);
    expect(door.reportable).toHaveBeenCalledWith(REF, expect.objectContaining({ device: "a", id: "same" }));
    expect(document.querySelectorAll('[data-message][tabindex="0"]')).toHaveLength(1);
  });

  it("is still there where nothing can be sent", async () => {
    await open([chat({ lines: both() }, { sendBlock: "BLOCKED" as never })], { server: { ...(server as object), mode: "STOPPED" } as never });
    expect((await menuOf("Theirs")).map((one) => one.textContent?.trim())).toEqual(["Copy text", "Report"]);
  });
});

describe("the text box", () => {
  it("is a plain one that no browser sends to a spelling or translation service", async () => {
    await open();
    expect(box().getAttribute("spellcheck")).toBe("false");
    expect(box().getAttribute("autocomplete")).toBe("off");
    expect(box().getAttribute("translate")).toBe("no");
    expect(box().getAttribute("aria-label")).toBe("Message Asha");
    for (const one of document.querySelectorAll("[data-message] p[translate]")) expect(one.getAttribute("translate")).toBe("no");
    expect(document.querySelectorAll("[data-message] p[translate]")).toHaveLength(1);
    expect(document.querySelector("[contenteditable]")).toBeNull();
  });

  it("asks nobody while somebody types, and sends on Enter", async () => {
    await open();
    const calls = () => Object.values(door).reduce((sum, one) => sum + one.mock.calls.length, 0);
    const fetch = vi.spyOn(globalThis, "fetch");
    const xhr = vi.spyOn(XMLHttpRequest.prototype, "send");
    const before = calls();
    type("My review");
    type("My review is on Friday");
    await settle(3);
    expect([calls() - before, fetch.mock.calls.length, xhr.mock.calls.length]).toEqual([0, 0, 0]);
    enter();
    expect(door.sendText).toHaveBeenCalledWith(REF, "My review is on Friday", undefined);
    expect(box().value).toBe("");
  });

  it("takes no file, and says so", async () => {
    await open();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { types: ["Files"] } });
    act(() => void box().dispatchEvent(paste));
    expect(paste.defaultPrevented).toBe(true);
    expect(text()).toContain("Private chat can't send files. Use a normal chat.");
  });
});

describe("what is shown", () => {
  it("text as text, never HTML, and only https addresses can be pressed", async () => {
    await open([chat({ lines: [line(message('<img src=x onerror=alert(1)> <b>bold</b> see https://example.com/a?b=1. and http://plain.example javascript:alert(1)'))] })]);
    const row = document.querySelector("[data-message]")!;
    expect(row.querySelector("img, b, script")).toBeNull();
    expect(row.textContent).toContain("<img src=x onerror=alert(1)> <b>bold</b>");
    const links = [...row.querySelectorAll("a")].map((one) => [one.getAttribute("href"), one.getAttribute("rel"), one.textContent]);
    expect(links).toEqual([["https://example.com/a?b=1", "noopener noreferrer", "https://example.com/a?b=1"]]);
  });

  it("an address with signs that nobody sees, or that turn its letters, is only text; one after such a sign keeps its own direction", async () => {
    const [turned, hidden, filler] = ["https://example.com/\u202egnp.exe", "https://exa\u200bmple.com", "https://example.com/\u3164a"];
    await open([chat({ lines: [line(message(`${turned} ${hidden} ${filler} \u202e https://example.org/a`))] })]);
    const links = [...document.querySelectorAll("[data-message] a")];
    expect(links.map((a) => [a.getAttribute("href"), a.getAttribute("dir")])).toEqual([["https://example.org/a", "ltr"]]);
    for (const one of [turned, hidden, filler]) expect(document.querySelector("[data-message]")!.textContent).toContain(one);
  });

  it("the notes between the messages, in the plan's words", async () => {
    door.keyChanges.mockResolvedValue({
      server: { events: [{ id: "e1", what: "STARTED_AGAIN", deviceName: "x", at: "2026-12-27T08:00:00.000Z" }, { id: "e2", what: "APPROVED", deviceName: "y", at: "2026-12-30T23:00:00.000Z" }] },
      here: null
    });
    await open([
      chat({
        lines: [line(message("", "u1", { is: "DELETED" })), { line: "MISSING", from: "u2", key: "x" }, line(message("", "u2", { is: "LOST" })), line(message("", "u2", { is: "STRANGE" })), line(message("", "u2", { is: "NEWER" }))],
        held: "NO_KEYS",
        notReceived: 2
      })
    ]);
    for (const words of [
      "Built so that only your devices and Asha's can open these messages.",
      "You deleted a message.",
      "A message from Asha is missing here.",
      "This message couldn't be opened here. Ask for it again.",
      "A message didn't belong here.",
      "Update TimeSphere to see this message.",
      "A message from Asha is waiting. It can't be opened yet.",
      "Asha hasn't received your last 2 messages.",
      // In the way of writing dates of whoever reads it.
      `Asha started Private chat again on ${new Date("2026-12-27T08:00:00.000Z").toLocaleDateString(undefined, { day: "numeric", month: "long" })}.`,
      "Asha added a device.",
      "Trial. Not reviewed. Don't write anything secret."
    ])
      expect(text()).toContain(words);
    expect(text()).not.toMatch(/end.to.end|secure chat|nobody can read/i);
  });

  it("only the newest of 500 messages until more is asked for", async () => {
    await open([chat({ lines: Array.from({ length: 500 }, (_, i) => line(message(`number ${i}`))) })]);
    expect(document.querySelectorAll("[data-message]")).toHaveLength(100);
    expect(document.querySelectorAll('[data-message][tabindex="0"]')).toHaveLength(1);
    await press("Show earlier messages");
    expect(document.querySelectorAll("[data-message]")).toHaveLength(200);
  });

  const own = (more: Partial<Chat["outgoing"][number]> = {}): Chat["outgoing"][number] => ({ id: "o1", kind: "TEXT", text: "Running five minutes late.", replyTo: null, deletes: null, at: "2026-12-30T15:58:00.000Z", state: "STOPPED", why: "UNCONFIRMED_DEVICE", maybeSent: false, ...more });

  it("a message that was not sent, with what can be done", async () => {
    await open([chat({ outgoing: [own()] })]);
    expect(text()).toContain("Not sent.The server named a device for Asha that Asha has not confirmed.");
    expect(door.retry).not.toHaveBeenCalled();
    await press("Send again");
    expect(door.retry).toHaveBeenCalledWith(REF);
    await press("Discard");
    expect(door.discard).toHaveBeenCalledWith("o1");
  });

  it.each([
    ["NO_ROOM", "This browser has no space left to store it. Free some space on this device, then try again."],
    ["DAMAGED", "Something on this device couldn't be read or written. Reload the page, then try again."]
  ])("says why this browser itself could not go on: %s", async (why, words) => {
    await open([chat({ outgoing: [{ id: "o1", kind: "TEXT", state: "STOPPED", why, text: "Hello", replyTo: null, deletes: null, sentAt: "2026-12-30T10:31:00.000Z", maybeSent: false } as never] })]);
    expect(document.querySelector('[data-pending] [role="alert"]')!.textContent).toContain(words);
  });

  it("never says flatly \"Not sent\" while it may have arrived, and shows what waits behind it", async () => {
    await open([chat({ outgoing: [own({ maybeSent: true }), own({ id: "o2", state: "WAITING", why: null })] })]);
    expect(text()).toContain("It isn't certain that this was sent.");
    expect(document.querySelector("[data-pending=STOPPED]")!.textContent).not.toContain("Not sent");
    const waiting = document.querySelector("[data-pending=WAITING]")!;
    expect(waiting.textContent).toContain("Waiting for the one before");
    expect(waiting.textContent).not.toContain("Sending");
    await press("Try again");
    expect(door.retry).toHaveBeenCalledWith(REF);
    await press("Remove here");
    expect(door.discard).toHaveBeenCalledWith("o1");
  });

  it("earlier messages that aren't here, what the workspace removed, and a name that was another", async () => {
    await open([chat({ contact: { key: "k1", state: "SAME", nameBefore: "Ben Okoro" }, lines: [{ line: "EARLIER", from: "u2", key: "e" }, line(message("", "u2", { is: "REMOVED" }))] })]);
    expect(text()).toContain("There are earlier messages from Asha that this device doesn't have.");
    expect(text()).toContain("Removed by the workspace.");
    expect(document.querySelector("[data-name-before]")!.textContent).toBe("This person's name was Ben Okoro before.");
  });

  it("opens and closes the chat for the engine", async () => {
    await open();
    expect(door.showChat).toHaveBeenLastCalledWith(1);
    act(() => root.unmount());
    expect(door.showChat).toHaveBeenLastCalledWith(null);
  });
});

describe("a changed security number", () => {
  const changed = (comparedAt?: string, state: "CHANGED" | "DIFFERS" = "CHANGED") =>
    chat({ contact: { key: "k2", state, pin: { identityKey: "k1", since: "", comparedAt } } });

  it("closes the text box, and lets one go on who had not compared", async () => {
    await open([changed()]);
    expect(box()).toBeNull();
    expect(text()).toContain("Check before you write");
    expect(text()).toContain("Asha's security number changed. They may have set up Private chat again, or somebody else may be using their account. Ask them before you go on.");
    expect(text()).toContain("You can't write until you have dealt with this. New messages wait too.");
    // It takes room of its own under the messages, and lies over nothing.
    const warning = document.querySelector("[data-changed]")!;
    expect(warning.className).not.toMatch(/\b(absolute|fixed)\b/);
    expect(warning.closest("[role=log]")).toBeNull();
    await press("Go on without comparing");
    expect(door.goOn).toHaveBeenCalledWith(REF, "k2");
    expect(door.retry).toHaveBeenCalledWith(REF);
  });

  it("whoever had compared gets only Compare, and so does a number that didn't match", async () => {
    await open([changed("2026-12-29T00:00:00.000Z")]);
    expect([Boolean(button("Compare")), Boolean(button("Go on without comparing"))]).toEqual([true, false]);
    put({ chats: [changed(undefined, "DIFFERS")] });
    expect(button("Go on without comparing")).toBeUndefined();
    expect(text()).toContain("The numbers didn't match.");
    // Nothing says the number changed when it did not match.
    expect(text()).not.toContain("security number changed.");
  });

  it("offers no sending again under the warning, only discarding", async () => {
    const stopped = { id: "o", kind: "TEXT" as const, text: "Running late.", replyTo: null, deletes: null, at: new Date().toISOString(), state: "STOPPED" as const, why: "IDENTITY_CHANGED" as const, maybeSent: false };
    await open([{ ...changed(), outgoing: [stopped] }]);
    expect([Boolean(button("Send again")), Boolean(button("Discard"))]).toEqual([false, true]);
  });

  it("takes the offer away when the engine says it has to be compared, and retries nothing", async () => {
    door.goOn.mockRejectedValueOnce(new PrivateProblem("MUST_COMPARE"));
    await open([changed()]);
    await press("Go on without comparing");
    expect(button("Go on without comparing")).toBeUndefined();
    expect(door.retry).not.toHaveBeenCalled();
  });
});

describe("when nothing can be written", () => {
  it("the other person is not ready", async () => {
    await open([chat({ contact: null }, { ready: false })]);
    expect(text()).toContain("Asha hasn't set up Private chat yet. You can write once they have.");
    expect(box()).toBeNull();
  });
  it("switched off, or the trial is over", async () => {
    await open([chat()], { server: { ...(server as object), mode: "STOPPED", reason: "TRIAL_ENDED" } as never });
    expect(text()).toContain("The trial of Private chat has ended. You can still read what is on this device.");
    expect(text()).toContain("Messages can't be sent.");
    expect(box()).toBeNull();
  });
});

describe("the list", () => {
  it("a lock on private chats and never on a normal one, and no lock at all where Private chat isn't", async () => {
    useBuddy.setState({ list: [summary(3, { name: "Ravi Kumar" })], listState: "ready" });
    useBuddyShell.setState({ private: { waiting: false, unread: 0 } });
    store([chat({ unread: 2 })]);
    await show(createElement(ChatList, { onOpen: () => undefined }));
    const normal = document.querySelector('[data-chat-row="3"]')!;
    const private_ = document.querySelector('[data-private-row="1"]')!;
    expect(normal.querySelector(".lucide-lock")).toBeNull();
    expect(private_.querySelector(".lucide-lock")).toBeTruthy();
    expect(private_.textContent).toContain("See you at four.");
    await press("New private chat");
    expect([router.state.location.pathname, router.state.location.search, Boolean((router.state.location.state as { pick: number }).pick)]).toEqual(["/app/chat/private", "", true]);
    act(() => useBuddyShell.setState({ private: null }));
    expect(document.querySelector(".lucide-lock")).toBeNull();
    expect(text()).not.toContain("Asha");
  });

  it("before it is open here, one row leads there and names nobody", async () => {
    useBuddy.setState({ list: [], listState: "ready" });
    useBuddyShell.setState({ private: { waiting: true, unread: 0 } });
    put(emptyStore());
    await show(createElement(ChatList, { onOpen: () => undefined }), "/app/chat");
    expect(document.querySelector("[data-private-open]")?.textContent).toContain("Private chats");
    await act(async () => document.querySelector<HTMLButtonElement>("[data-private-open]")!.click());
    expect(router.state.location.pathname).toBe("/app/chat/private");
  });
});

describe("New private chat", () => {
  const people = {
    people: [
      { person: { ...ASHA, id: "u3", name: "Nisha Iyer", designation: "HR" }, ready: false },
      { person: { ...ASHA, id: "u4", name: "Kiran Shah", designation: "Support" }, ready: true },
      { person: ASHA, ready: true }
    ],
    more: false
  };
  const pick = async () => {
    door.findPeople.mockResolvedValue(people);
    store([chat()]);
    const opened = vi.fn();
    await show(createElement(PickPerson, { open: true, onClose: () => undefined, onOpened: opened }));
    return opened;
  };
  const choose = (name: string) => act(async () => [...document.querySelectorAll("label")].find((one) => one.textContent!.includes(name))!.querySelector("input")!.click());

  it("no chat with somebody who is not ready, with one sentence whatever the reason", async () => {
    await pick();
    await choose("Nisha");
    expect(text()).toContain("Nisha hasn't set up Private chat yet. You can write once they have. Ask them in a normal chat.");
    expect(button("Start chat")!.disabled).toBe(true);
    expect(text()).not.toMatch(/block/i);
  });

  it("starts one, or opens the one there is", async () => {
    const opened = await pick();
    await press("Start chat");
    expect(door.openChatWith).not.toHaveBeenCalled();
    await choose("Kiran");
    await press("Start chat");
    expect(door.openChatWith).toHaveBeenCalledWith("u4");
    expect(opened).toHaveBeenLastCalledWith(7);
    await act(async () => [...document.querySelectorAll("button")].find((one) => one.textContent!.includes("Asha"))!.click());
    expect(opened).toHaveBeenLastCalledWith(1);
  });
});

describe("a new message", () => {
  it("is said with the name, never with the text", async () => {
    store([chat()]);
    await show(createElement(PrivateArrivals), "/app/chat/private/1");
    const arrive = door.onArrived.mock.calls[0][0];
    const before = useBuddy.getState().announce.n;
    act(() => arrive({ chatId: 1, person: "u2" }));
    expect(useBuddy.getState().announce).toEqual({ n: before + 1, text: "New message from Asha" });
  });
});

/* ---------- What a private chat is not built from ---------- */

describe("imports", () => {
  const BUDDY = path.resolve(import.meta.dirname, "../../src/components/buddy");
  const walk = (folder: string): string[] => readdirSync(folder).flatMap((name) => (statSync(path.join(folder, name)).isDirectory() ? walk(path.join(folder, name)) : [path.join(folder, name)]));
  const all = new Set(walk(BUDDY));
  it("nothing from the text box of normal chats, AI, cards, files or stickers, not even through another part", () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, from] of readFileSync(file, "utf8").matchAll(/(?:from |import\()"(\.[^"]+)"/g)) {
        const to = path.resolve(path.dirname(file), from);
        const found = [`${to}.tsx`, `${to}.ts`].find((one) => all.has(one));
        if (found) visit(found);
      }
    };
    walk(path.join(BUDDY, "private")).forEach(visit);
    const names = [...seen].map((file) => path.relative(BUDDY, file).replaceAll("\\", "/"));
    expect(names.length).toBeGreaterThan(12);
    expect(names.filter((name) => /^(Composer\.tsx|ai\/|cards\/|files\/|stickers\/)/.test(name))).toEqual([]);
  });
  it("no private text in anything that is kept", () => {
    for (const file of walk(path.join(BUDDY, "private"))) {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      expect(code, path.basename(file)).not.toMatch(/localStorage|sessionStorage|document\.title|\bhistory\.(push|replace)|console\.|useQuery\b|dangerouslySetInnerHTML/);
    }
  });
});
