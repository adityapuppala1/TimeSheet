// @vitest-environment jsdom
/** Cards for linked items, and "Make a ticket": what is asked, how long it is kept, who sees it, and what happens when a step fails. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_BUDDY_AI, permissions, type BuddyCard, type BuddyCardItem } from "@timesheet/shared";
import { ItemCards } from "../../src/components/buddy/cards/ItemCards";
import { stop } from "../../src/lib/buddy/engine";
import { cardKey, forgetAsked } from "../../src/lib/buddy/item-cards";
import { useBuddy } from "../../src/lib/buddy/store";
import { useAuthStore } from "../../src/store/auth";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, failure, openMenu, page, settle, show, showPage, signIn, text, tidy, tokenOf, type } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
const work = vi.hoisted(() => ({}) as Record<"create" | "projects" | "members" | "face" | "types", ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
vi.mock("../../src/services/api", async (original) => {
  const real = await original<Record<string, object>>();
  return {
    ...real,
    ticketApi: { ...real.ticketApi, create: (...a: unknown[]) => work.create(...a) },
    projectApi: { ...real.projectApi, list: () => work.projects(), assignments: (id: string) => work.members(id) },
    ticketTypeApi: { ...real.ticketTypeApi, list: () => work.types() },
    faceApi: { ...real.faceApi, status: () => work.face() }
  };
});
for (const name of API_NAMES) api[name] = vi.fn();
for (const name of ["create", "projects", "members", "face", "types"] as const) work[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const idOf = (n: number) => `9d1c2b3a-1111-4222-8333-0000000000${String(n).padStart(2, "0")}`;
const link = (n: number) => `${window.location.origin}/app/tickets?open=${idOf(n)}`;
const html = (...ns: number[]) => `<p>${ns.map(link).join(" ")}</p>`;
const CARD: BuddyCard = { state: "OPEN", kind: "ticket", key: "WEB-12", title: "Blank page after sign-in", status: "IN_PROGRESS", assignee: "Asha Rao", dueAt: null };
const on = { can: { createGroups: true, sendFiles: false, useAi: NO_BUDDY_AI, linkCards: true } };
const shown = () => [...document.querySelectorAll<HTMLElement>("[data-card]")].map((c) => c.dataset.card);
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const cards = (...ns: number[]) => show(createElement(ItemCards, { html: html(...ns) }));
let roots: Root[] = [];
/** With made-up time: `show` waits by the clock. */
function draw(element: ReactElement) {
  const client = new QueryClient();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element))));
  return client;
}
const drawCards = (...ns: number[]) => draw(createElement(ItemCards, { html: html(...ns) }));
const types = (...names: string[]) => names.map((name) => ({ id: name, name, color: null, isActive: true }));
const user = (over: object = {}) => useAuthStore.setState({ user: { id: "u1", role: "EMPLOYEE", permissions: [permissions.TICKETS_WRITE], deniedModules: [], ...over } as never });

beforeEach(() => {
  answers(api);
  api.cards.mockImplementation(async (items: BuddyCardItem[]) => ({ cards: items.map(() => CARD) }));
  work.create.mockResolvedValue({ id: idOf(50), key: "WEB-50" });
  work.projects.mockResolvedValue([{ id: "p1", name: "Website" }, { id: "p2", name: "App" }]);
  work.members.mockResolvedValue([{ userId: "u2", projectId: "p1", user: { id: "u2", name: "Meera Joshi" } }]);
  work.face.mockResolvedValue({ requiredForTicket: false });
  work.types.mockResolvedValue(types("BUG", "TASK", "CHANGE"));
  api.send.mockResolvedValue({ message: message(3, { senderId: "u1" }), people: [] });
  signIn(on);
  user();
});
afterEach(() => {
  act(() => roots.forEach((root) => root.unmount()));
  roots = [];
  vi.useRealTimers();
  tidy();
  forgetAsked();
  for (const fn of [...Object.values(api), ...Object.values(work)]) fn.mockReset();
  useAuthStore.setState({ user: null });
});

describe("a card", () => {
  it("shows the key, status, title and who has it, and leads to the ticket", async () => {
    await cards(1);
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    const card = document.querySelector("a[data-card=open]")!;
    expect(card.getAttribute("href")).toBe(`/app/tickets?open=${idOf(1)}`);
    for (const word of ["Ticket", "WEB-12", "IN PROGRESS", "Blank page after sign-in", "Asha Rao"]) expect(card.textContent).toContain(word);
  });
  it("without access is one line, no link, and as high as any other state", async () => {
    vi.useFakeTimers();
    api.cards.mockImplementation(async (items: BuddyCardItem[]) => ({ cards: items.map((_, i) => (i ? CARD : { state: "NONE" })) }));
    drawCards(1, 2);
    await wait(40);
    expect(shown()).toEqual(["loading", "loading"]);
    const height = (el: Element) => [...el.classList].find((c) => c.startsWith("h-["));
    const before = [...document.querySelectorAll("[data-card]")].map(height);
    await wait(60);
    expect(shown()).toEqual(["none", "open"]);
    expect([...document.querySelectorAll("[data-card]")].map(height)).toEqual(before);
    const none = document.querySelector("[data-card=none]")!;
    expect(none.textContent).toBe("You can't open this item, or it no longer exists.");
    expect(none.closest("a")).toBeNull();
  });
  it("is asked with the others that come into view, each item once, 20 at a time and a second apart", async () => {
    vi.useFakeTimers();
    const many = Array.from({ length: 9 }, (_, i) => html(3 * i + 1, 3 * i + 2, 1));
    draw(createElement("div", null, ...many.map((h, key) => createElement(ItemCards, { key, html: h }))));
    await wait(100);
    expect(api.cards.mock.calls.map(([items]) => items.length)).toEqual([18]);
    for (const n of [30, 31, 32, 33, 34, 35, 36]) drawCards(n, n + 10, n + 20);
    await wait(60);
    expect(api.cards).toHaveBeenCalledTimes(1);
    await wait(1_000);
    expect(api.cards.mock.calls.at(-1)![0]).toHaveLength(20);
    await wait(1_000);
    expect(api.cards.mock.calls.map(([items]) => items.length)).toEqual([18, 20, 1]);
  });
  it("is nothing at all while the switch is off: no card, no question", async () => {
    useBuddy.setState({ status: status() });
    await cards(1);
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(document.querySelector("[data-item-cards], [data-card]")).toBeNull();
    expect(api.cards).not.toHaveBeenCalled();
  });
});

describe("how long an answer is kept", () => {
  const held = (client: QueryClient, meId = "u1") => client.getQueryData(cardKey(meId, { kind: "ticket", id: idOf(1) }));
  const open = async () => {
    vi.useFakeTimers();
    const client = drawCards(1);
    await wait(100);
    expect(shown()).toEqual(["open"]);
    return client;
  };
  it("asked again within the minute while it is on screen, so a lost right shows", async () => {
    await open();
    api.cards.mockResolvedValue({ cards: [{ state: "NONE" }] });
    await wait(51_000);
    expect(api.cards).toHaveBeenCalledTimes(2);
    expect(shown()).toEqual(["none"]);
  });
  it("gone after 60 seconds when the server can't be asked", async () => {
    const client = await open();
    api.cards.mockRejectedValue(new Error("no connection"));
    await wait(55_000);
    expect(shown()).toEqual(["open"]);
    await wait(6_000);
    expect(shown()).toEqual(["failed"]);
    expect(text()).not.toContain("Blank page");
    expect(held(client)).toBeUndefined();
  });
  it("gone at once when the server refuses, as after the switch went off", async () => {
    await open();
    api.cards.mockRejectedValue(failure(403));
    await wait(51_000);
    expect(text()).not.toContain("Blank page");
  });
  it("gone 60 seconds after the answer when its message is no longer drawn", async () => {
    const client = await open();
    await wait(20_000);
    useBuddy.setState({ status: status() });
    await wait(39_000);
    expect(held(client)).toEqual(CARD);
    await wait(2_000);
    expect(held(client)).toBeUndefined();
  });
  it("asked again when the window comes back", async () => {
    await open();
    await act(async () => void window.dispatchEvent(new Event("visibilitychange")));
    await wait(1_100);
    expect(api.cards).toHaveBeenCalledTimes(2);
  });
  it("gone after 60 seconds also when the clock of the computer was set back meanwhile", async () => {
    const client = await open();
    api.cards.mockRejectedValue(new Error("no connection"));
    vi.setSystemTime(Date.now() - 3_600_000);
    await wait(61_000);
    expect(held(client)).toBeUndefined();
    expect(text()).not.toContain("Blank page");
  });
  it("looks again when its timer fired a little early", async () => {
    const client = await open();
    api.cards.mockRejectedValue(new Error("no connection"));
    // Both clocks say half a second less than the timer.
    vi.setSystemTime(Date.now() - 500);
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() - 500);
    await wait(59_950);
    expect(held(client)).toEqual(CARD);
    await wait(600);
    expect(held(client)).toBeUndefined();
  });
  it("never kept outside memory", async () => {
    const written = vi.spyOn(Storage.prototype, "setItem");
    await open();
    expect(JSON.stringify(written.mock.calls)).not.toContain("WEB-12");
  });
});

describe("another person on this browser", () => {
  it("a question of the one who left is not sent, and an answer on its way is thrown away", async () => {
    vi.useFakeTimers();
    let answer!: (value: unknown) => void;
    api.cards.mockReturnValue(new Promise((done) => (answer = done)));
    const client = drawCards(1);
    await wait(100);
    stop();
    signIn(on, "u9");
    await act(async () => answer({ cards: [CARD] }));
    await wait(10);
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data))).not.toContain("WEB-12");
  });
  it("with the sign-in of another person nothing is asked", async () => {
    api.token.mockReturnValue(tokenOf("u9"));
    await cards(1);
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(api.cards).not.toHaveBeenCalled();
  });
});

describe("Make a ticket", () => {
  const more = async () => {
    const row = document.querySelector<HTMLElement>('[data-seq="1"][data-message]')!;
    await act(async () => void row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    await settle();
    await openMenu(row.querySelector('[aria-label="More"]'));
  };
  const field = (name: string) => [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(name))!.querySelector<HTMLInputElement>("input, select, textarea")!;
  const choose = (name: string, value: string) =>
    act(async () => {
      const select = field(name) as unknown as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const start = async (patch: object = {}) => {
    api.messages.mockResolvedValue(page([message(1, { html: "<p>The page is blank</p><p>after sign-in</p>", ...patch }), message(2)]));
    const shownPage = await showPage();
    await more();
    return shownPage;
  };
  const fill = async () => {
    await click(button("Make a ticket"));
    type(field("Title"), "Blank page after sign-in");
    await choose("Project", "p1");
    await settle();
  };

  it("opens with the text of that one message and says who will read it", async () => {
    await start();
    await fill();
    expect(field("Description").value).toBe("The page is blank\nafter sign-in");
    expect(text()).toContain("From a message by Meera Joshi");
    expect(text()).toContain("People who can open this project will read this text.");
    expect([...field("Assign to").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Nobody yet", "Meera Joshi"]);
  });
  it("makes one ticket with a double click, then posts its link as a message", async () => {
    await start();
    await fill();
    let made!: (value: unknown) => void;
    work.create.mockReturnValue(new Promise((done) => (made = done)));
    const go = button("Create ticket")!;
    act(() => {
      go.click();
      go.click();
      go.closest("form")!.requestSubmit();
    });
    await act(async () => made({ id: idOf(50), key: "WEB-50" }));
    await settle();
    expect(document.activeElement?.getAttribute("data-seq")).toBe("1");
    expect(work.create).toHaveBeenCalledTimes(1);
    const [body] = work.create.mock.calls[0];
    expect(body).toMatchObject({ projectId: "p1", title: "Blank page after sign-in" });
    expect(body.description).toMatch(/^<p>The page is blank<\/p><p>after sign-in<\/p><p>From a chat: <a href="[^"]*\/app\/chat\/1\?message=1">/);
    // Neither who wrote the message nor what the chat is called.
    expect(JSON.stringify(body)).not.toContain("Meera");
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(api.send.mock.calls[0]).toEqual([1, { clientId: expect.any(String), html: `<p><a href="${link(50)}">${link(50)}</a></p>` }]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
  it("keeps the ticket when the link can't be posted, and tries again with the link alone", async () => {
    await start();
    await fill();
    api.send.mockRejectedValueOnce(failure(503));
    await click(button("Create ticket"));
    expect(text()).toContain("Ticket WEB-50 was created.");
    expect(text()).toContain("The link could not be posted in the chat.");
    await click(button("Try again"));
    expect(work.create).toHaveBeenCalledTimes(1);
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(api.send.mock.calls[0][1].clientId).toBe(api.send.mock.calls[1][1].clientId);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
  it("posts nothing without the tick, and nothing when there is no ticket", async () => {
    await start();
    await fill();
    work.create.mockRejectedValueOnce({ response: { status: 403, data: { message: "You are not assigned to this project" } } });
    await click(button("Create ticket"));
    expect(text()).toContain("You are not assigned to this project");
    await click(field("Post a link"));
    await click(button("Create ticket"));
    expect(work.create).toHaveBeenCalledTimes(2);
    expect(api.send).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
  it("without a clear answer looks at the tickets again, and asks before it makes a second one", async () => {
    for (const lost of [new Error("lost"), failure(502)]) {
      work.create.mockReset().mockResolvedValue({ id: idOf(50), key: "WEB-50" }).mockRejectedValueOnce(lost);
      const { client } = await start();
      const again = vi.spyOn(client, "invalidateQueries");
      await fill();
      await click(button("Create ticket"));
      expect(text()).toContain("Look in Tickets");
      expect(again).toHaveBeenCalledWith({ queryKey: ["tickets"] });
      const question = () => document.querySelector("[role=alertdialog]");
      await click(button("Create ticket"));
      expect(question()!.textContent).toContain("The ticket may already exist");
      expect(work.create).toHaveBeenCalledTimes(1);
      await click([...question()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel"));
      expect(question()).toBeNull();
      expect(work.create).toHaveBeenCalledTimes(1);
      await click(button("Create ticket"));
      await click(button("Create again"));
      expect(work.create).toHaveBeenCalledTimes(2);
      expect(document.querySelector("[role=dialog], [role=alertdialog]")).toBeNull();
      tidy();
      signIn(on);
      user();
    }
  }, 30_000);
  it("offers the workspace's types, a task first, and sends the chosen one", async () => {
    await start();
    await fill();
    expect([...field("Type").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["BUG", "TASK"]);
    expect(field("Type").value).toBe("TASK");
    await click(button("Create ticket"));
    expect(work.create.mock.calls[0][0].type).toBe("TASK");
    tidy();
    signIn(on);
    user();
    await start();
    await fill();
    await choose("Type", "BUG");
    await click(button("Create ticket"));
    expect(work.create.mock.calls[1][0].type).toBe("BUG");
  });
  it("without a type for tasks takes the first one, and without the types makes no ticket", async () => {
    work.types.mockResolvedValue(types("QUESTION", "BUG"));
    await start();
    await fill();
    expect(field("Type").value).toBe("QUESTION");
    tidy();
    signIn(on);
    user();
    work.types.mockRejectedValue(new Error("lost"));
    await start();
    await fill();
    expect(text()).toContain("The ticket types could not be loaded.");
    expect((button("Create ticket") as HTMLButtonElement).disabled).toBe(true);
  });
  it("where nobody can write, makes the ticket without a link", async () => {
    api.chat.mockImplementation(async (id: number) => chatView(id, { sendBlock: "ADMINS_ONLY" }));
    await start();
    await fill();
    expect(text()).toContain("no link is posted");
    await click(button("Create ticket"));
    expect(work.create).toHaveBeenCalledTimes(1);
    expect(api.send).not.toHaveBeenCalled();
  });
  it("is offered only with the switch, the right to create tickets and the module, and not for a deleted message", async () => {
    const offered = async (change: () => void, patch: object = {}) => {
      change();
      await start(patch);
      const there = Boolean(button("Make a ticket"));
      tidy();
      forgetAsked();
      signIn(on);
      user();
      return there;
    };
    expect(await offered(() => undefined)).toBe(true);
    expect(await offered(() => useBuddy.setState({ status: status() }))).toBe(false);
    expect(await offered(() => user({ permissions: [permissions.TICKETS_VIEW] }))).toBe(false);
    expect(await offered(() => user({ deniedModules: ["tickets.items"] }))).toBe(false);
    expect(await offered(() => undefined, { html: null, unreadable: true })).toBe(false);
  });
});

describe("the link to a message", () => {
  const box = () => document.querySelector('[role="log"]');
  it("opens the chat at the message, once, and leaves the address clean", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { router } = await showPage("/app/chat/1?message=1");
    await settle(12);
    expect(router.state.location.search).toBe("");
    expect(document.activeElement?.getAttribute("data-seq")).toBe("1");
    expect(box()).not.toBeNull();
  });
  it('says "not found" to anybody who is not in the chat, as without the message', async () => {
    api.chat.mockRejectedValue(failure(404));
    await showPage("/app/chat/1");
    const plain = text();
    tidy();
    signIn(on);
    await showPage("/app/chat/1?message=1");
    expect(plain).toContain("This chat was not found.");
    expect(text()).toBe(plain);
    expect(api.messages).not.toHaveBeenCalled();
  });
  it("ignores what is no number of a message", async () => {
    for (const wrong of ["0", "-1", "1e3", "x", "99999999999"]) {
      await showPage(`/app/chat/1?message=${wrong}`);
      expect(useBuddy.getState().jump, wrong).toBeNull();
    }
  });
});
