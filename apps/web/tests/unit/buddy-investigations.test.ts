// @vitest-environment jsdom
/**
 * The screens of investigations. The rules that matter: nothing read is kept, nothing is opened that nobody pressed for, one press is
 * one request, and a button follows the server's answer. Each call of `page` and `file` stands for a line in the log.
 */
import { act, createElement, StrictMode } from "react";
import { Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDDY_PLAN_LATER, BUDDY_INVESTIGATIONS_APPROVERS_HINT, BUDDY_INVESTIGATIONS_NOTICE, type BuddyInvestigationMessage, type BuddyInvestigationLogEntry, type BuddyInvestigationPage, type BuddyInvestigationView } from "@timesheet/shared";
import { ChatList } from "../../src/components/buddy/ChatList";
import { NotificationsBell } from "../../src/components/NotificationsBell";
import { DetailsPanel } from "../../src/components/buddy/DetailsPanel";
import { coveredText, dayRange, INVESTIGATIONS_KEY, whenText } from "../../src/lib/buddy/investigations";
import { formatDate } from "../../src/lib/format";
import { BuddyInvestigationReadPage } from "../../src/pages/BuddyInvestigationRead";
import { BuddySafetyPage } from "../../src/pages/BuddySafety";
import { notificationApi } from "../../src/services/api";
import { PLAN_CAPABILITIES } from "../../src/services/platform-admin-api";
import { useAuthStore } from "../../src/store/auth";
import { chatView, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, settle, show, signIn, text, tidy, type } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
const inv = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-investigations-api", () => ({ buddyInvestigationsApi: inv }));
const shell = vi.hoisted(() => ({ status: vi.fn(), settings: vi.fn() }));
vi.mock("../../src/services/buddy-api", async (original) => {
  const real = await original<{ buddyApi: object }>();
  return { ...real, buddyApi: { ...real.buddyApi, status: shell.status, settings: shell.settings } };
});
const ended = vi.hoisted(() => ({ listeners: new Set<(reason: string) => void>() }));
const saved = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/download", async (original) => ({ ...(await original<object>()), saveBlob: saved }));
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<object>()),
  onSessionEnded: (listener: (reason: string) => void) => {
    ended.listeners.add(listener);
    return () => ended.listeners.delete(listener);
  }
}));
for (const name of API_NAMES) api[name] = vi.fn();
for (const name of ["access", "list", "one", "log", "people", "ask", "decide", "stop", "close", "page", "file"]) inv[name] = vi.fn();
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SECRET = "the-secret-words-of-a-message";
// As the app writes a date: the month's short name is the runtime's.
const DATES = `1 to ${formatDate("2026-09-15")}`;
const soon = () => new Date(Date.now() + 86_400_000).toISOString();
const person = (id: string, name: string) => ({ id, name, avatarUrl: null, designation: null, active: true });
const nisha = person("u1", "Nisha Patel");
const chats: BuddyInvestigationView["chats"] = [
  { position: 1, kind: "GROUP", name: "Site crew", people: [person("u7", "Kiran Shah")], result: null },
  { position: 2, kind: "DIRECT", name: null, people: [person("u7", "Kiran Shah"), person("u8", "Sana Iqbal")], result: null }
];
const entry = (no: number, patch: Partial<BuddyInvestigationLogEntry> = {}): BuddyInvestigationLogEntry => ({ no, what: "ASKED", by: nisha, at: "2026-10-01T03:50:00.000Z", position: null, messages: null, fromSeq: null, toSeq: null, fileId: null, ...patch });
const view = (patch: Partial<BuddyInvestigationView> = {}): BuddyInvestigationView => ({
  id: "i1",
  title: "Complaint 2026-018",
  askedBy: nisha,
  at: "2026-10-01T03:50:00.000Z",
  state: "WAITING",
  chats,
  from: "2026-08-31T18:30:00.000Z",
  to: "2026-09-15T18:29:59.999Z",
  fromDay: "2026-09-01",
  toDay: "2026-09-15",
  days: 14,
  approvals: 0,
  lapsesAt: soon(),
  accessEndsAt: null,
  open: false,
  paused: null,
  mine: false,
  mayDecide: false,
  cantDecide: null,
  waitsUntil: null,
  youAsApprover: null,
  reason: "A written complaint about insulting messages.",
  scopeHash: "a".repeat(64),
  decisions: [],
  log: [entry(1)],
  logMore: false,
  logBefore: null,
  logMissing: [],
  logDamaged: false,
  endedAt: null,
  endedBy: null,
  closing: null,
  mayStop: false,
  mayClose: false,
  ...patch
});
const running = (patch: Partial<BuddyInvestigationView> = {}) =>
  view({ state: "APPROVED", open: true, mine: true, approvals: 2, lapsesAt: null, accessEndsAt: soon(), mayStop: true, chats: chats.map((c) => ({ ...c, result: "FOUND" as const })), ...patch });

const msg = (seq: number, patch: Partial<BuddyInvestigationMessage> = {}): BuddyInvestigationMessage => ({
  seq,
  kind: "TEXT",
  senderId: "u7",
  sentAt: "2026-09-02T08:00:00.000Z",
  html: `<p>${SECRET} ${seq}</p>`,
  system: null,
  editedAt: null,
  deleted: false,
  unreadable: false,
  files: [],
  reply: null,
  threadSeq: null,
  reactions: [],
  ...patch
});
const pageOf = (messages: BuddyInvestigationMessage[], before: number | null = null): BuddyInvestigationPage => ({ position: 1, kind: "GROUP", name: "Site crew", messages, people: [person("u7", "Kiran Shah")], members: [person("u7", "Kiran Shah"), person("u8", "Sana Iqbal")], before, accessEndsAt: soon() });
const file = (name: string, id = "f1") => ({ id, name, kind: "DOCUMENT", shown: "FILE", bytes: 2048, width: null, height: null, duration: null, preview: false, withdrawn: false }) as unknown as BuddyInvestigationMessage["files"][number];
const refusal = (status: number, message: string, code = "X") => ({ response: { status, data: { code, message } } });
const signedIn = (id = "u1", granted: string[] = []) => useAuthStore.setState({ user: { id, name: "Nisha Patel", permissions: granted } as never, hydrated: true });
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const later = <T,>() => {
  let done!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (done = resolve));
  return { promise, done };
};

beforeEach(() => {
  answers(api);
  signedIn();
  shell.status.mockResolvedValue(status({ investigations: true }));
  inv.access.mockResolvedValue({ mayAsk: true, mayApprove: true, records: true, waiting: 1 });
  inv.list.mockResolvedValue({ requests: [view()], cursor: null });
  inv.one.mockResolvedValue(running());
  inv.page.mockResolvedValue(pageOf([msg(5), msg(6)], 5));
  inv.file.mockResolvedValue(new Blob(["x"]));
});
afterEach(() => {
  tidy();
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.setState({ user: undefined });
  ended.listeners.clear();
  saved.mockReset();
  for (const fn of [...Object.values(api), ...Object.values(inv)]) fn.mockReset();
});

const readPage = () => createElement(Routes, null, createElement(Route, { path: "/app/chat/safety/investigations/:id", element: createElement(BuddyInvestigationReadPage) }));
const read = () => show(readPage(), "/app/chat/safety/investigations/i1");
const opened = async () => {
  const shown = await read();
  await click(button("Open 50 messages"));
  expect(text()).toContain(SECRET);
  return shown;
};
const gone = () => expect(text()).not.toContain(SECRET);
/** Every place a browser or this app could keep something. */
const kept = (client: { getQueryCache: () => { getAll: () => { state: { data: unknown } }[] }; getMutationCache: () => { getAll: () => unknown[] } }) =>
  JSON.stringify([client.getQueryCache().getAll().map((q) => q.state.data), client.getMutationCache().getAll(), { ...localStorage }, { ...sessionStorage }, document.title, window.location.href]);

describe("reading", () => {
  it("opens nothing by itself, also in strict mode, and one press is one page", async () => {
    await show(createElement(StrictMode, null, readPage()), "/app/chat/safety/investigations/i1");
    expect(text()).toContain("Nothing is open yet");
    expect(text()).toContain("Logged. Access ends");
    expect(inv.page).not.toHaveBeenCalled();
    const answer = later<BuddyInvestigationPage>();
    inv.page.mockReturnValue(answer.promise);
    const press = button("Open 50 messages")!;
    await act(async () => {
      press.click();
      press.click();
    });
    await act(async () => answer.done(pageOf([msg(5)])));
    await settle();
    expect(inv.page).toHaveBeenCalledTimes(1);
    expect(inv.page.mock.calls[0].slice(0, 3)).toEqual(["i1", 1, undefined]);
    expect(text()).toContain(SECRET);
  });

  it("loads older messages and another chat only on a press, and never by focus or coming back", async () => {
    const { client } = await opened();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("scroll"));
    });
    await click(document.querySelector('[data-chat="2"]'));
    expect(text()).toContain("Nothing is open yet");
    await click(document.querySelector('[data-chat="1"]'));
    expect(inv.page).toHaveBeenCalledTimes(1);
    inv.page.mockResolvedValue(pageOf([msg(3), msg(4)]));
    await click(button("Open 50 older messages"));
    expect(inv.page.mock.calls[1].slice(0, 3)).toEqual(["i1", 1, 5]);
    expect([...document.querySelectorAll<HTMLElement>("[data-seq]")].map((e) => e.dataset.seq)).toEqual(["3", "4", "5", "6"]);
    expect(button("Open 50 older messages")).toBeUndefined();
    expect(kept(client)).not.toContain(SECRET);
  });

  it("keeps nothing: not in the cache, storage, title or address, and no record of the request once it is left", async () => {
    const { client, router } = await opened();
    expect(kept(client)).not.toContain(SECRET);
    expect(router.state.location.pathname + router.state.location.search).toBe("/app/chat/safety/investigations/i1");
    expect(JSON.stringify(router.state.location.state)).not.toContain(SECRET);
    tidy();
    await settle(2);
    expect(client.getQueryCache().findAll({ queryKey: INVESTIGATIONS_KEY })).toEqual([]);
  });

  it("shows text safely and offers nothing to write, react or copy with", async () => {
    inv.page.mockResolvedValue(
      pageOf([
        msg(5, { html: `<p>${SECRET} <a href="https://example.test">link</a></p><img src=x onerror=alert(1)><script>alert(1)</script>`, reactions: [{ emoji: "👍", count: 2 }], editedAt: "2026-09-02T09:00:00.000Z" }),
        msg(6, { deleted: true, html: null }),
        msg(7, { unreadable: true, html: null, reply: { seq: 1, outside: true, senderId: null, text: null }, threadSeq: 5 })
      ])
    );
    await opened();
    expect(document.querySelector("script, img, [contenteditable], textarea")).toBeNull();
    expect(text()).toContain("👍 2");
    expect(document.querySelector("[aria-pressed]:not([data-chat])")).toBeNull();
    for (const said of ["Edited", "Deleted", "The text was deleted.", "This message can't be opened.", "Outside the dates", "In a thread", "2 people were in this chat"]) expect(text()).toContain(said);
    expect(button(/copy|export|reply|download/i)).toBeUndefined();
  });

  it("removes everything when access ends while reading, also an answer on its way", async () => {
    inv.one.mockResolvedValue(running({ accessEndsAt: new Date(Date.now() + 700).toISOString() }));
    await opened();
    const answer = later<BuddyInvestigationPage>();
    inv.page.mockReturnValue(answer.promise);
    await click(button("Open 50 older messages"));
    await wait(800);
    gone();
    expect(text()).toContain("Access has ended");
    await act(async () => answer.done(pageOf([msg(1)])));
    await settle();
    gone();
    expect(button(/^Open/)).toBeUndefined();
  });

  it("removes everything at sign-out and for somebody else, also an answer on its way", async () => {
    await opened();
    const answer = later<BuddyInvestigationPage>();
    inv.page.mockReturnValue(answer.promise);
    await click(button("Open 50 older messages"));
    await act(async () => useAuthStore.setState({ user: undefined }));
    gone();
    await act(async () => answer.done(pageOf([msg(1)])));
    await settle();
    gone();
    await act(async () => void signedIn("u2"));
    await settle();
    gone();
    expect(inv.page).toHaveBeenCalledTimes(2);
  });

  it("removes everything when the session ends, and when the browser puts the page away", async () => {
    await opened();
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    gone();
    await click(button("Open 50 messages"));
    await act(async () => ended.listeners.forEach((l) => l("revoked")));
    gone();
    expect(inv.page).toHaveBeenCalledTimes(2);
  });

  it.each([403, 404, 409])("clears the screen on a %s and shows the server's sentence", async (status) => {
    await opened();
    inv.page.mockRejectedValue(refusal(status, "Access has ended."));
    await click(button("Open 50 older messages"));
    gone();
    expect(text()).toContain("Access has ended.");
  });

  it("says nothing was opened when a page fails, and asks again only on a press", async () => {
    inv.page.mockRejectedValueOnce(refusal(500, "Something went wrong."));
    await read();
    await click(button("Open 50 messages"));
    expect(text()).toContain("Nothing was opened");
    await wait(30);
    expect(inv.page).toHaveBeenCalledTimes(1);
    await click(button("Try again"));
    expect(text()).toContain(SECRET);
  });

  it("is not there for somebody who did not ask, or before the approval", async () => {
    inv.one.mockResolvedValue(running({ mine: false }));
    await read();
    expect(text()).toContain("Only the person who asked can read the messages.");
    expect(button(/^Open/)).toBeUndefined();
    expect(inv.page).not.toHaveBeenCalled();
  });

  it("opens a file with one request for two presses, shows it without a download, and saves what can't be shown", async () => {
    inv.page.mockResolvedValue(pageOf([msg(5, { files: [file("note.txt"), file("rota.xlsx", "f2"), { ...file("gone.pdf", "f3"), withdrawn: true }] })]));
    await opened();
    expect(inv.file).not.toHaveBeenCalled();
    expect(text()).toContain("Removed. It can't be opened.");
    const answer = later<Blob>();
    inv.file.mockReturnValueOnce(answer.promise);
    const press = button("Open file: note.txt")!;
    await act(async () => {
      press.click();
      press.click();
    });
    await act(async () => answer.done(new Blob(["inside the file"])));
    await settle();
    expect(inv.file).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("inside the file");
    expect(button("Download")).toBeUndefined();
    await act(async () => ended.listeners.forEach((l) => l("revoked")));
    await settle();
    expect(text()).not.toContain("inside the file");
    tidy();
    signedIn();
    await opened();
    await click(button("Download file: rota.xlsx"));
    expect(saved).toHaveBeenCalledWith(expect.any(Blob), "rota.xlsx");
  });
});

const safety = (search = "") => show(createElement(BuddySafetyPage), `/app/chat/safety${search}`);
const request = () => safety("?tab=investigations&request=i1");
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const inDialog = (name: string) => [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === name);
const twice = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
    el.click();
  });
  await settle();
};

describe("the tab", () => {
  it("is not there for somebody the server gives nothing", async () => {
    inv.access.mockResolvedValue({ mayAsk: false, mayApprove: false, records: false, waiting: 0 });
    await safety();
    expect(document.querySelector('[role="tab"]')).toBeNull();
    expect(inv.list).not.toHaveBeenCalled();
  });

  it("lists the requests without saying that there could be others, and opens no chat", async () => {
    await safety("?tab=investigations");
    expect(text()).toContain("Complaint 2026-018");
    expect(text()).toContain("Site crew and 1 direct chat");
    expect(text()).toContain("0 of 2");
    expect(text()).not.toMatch(/hidden|some requests/i);
    expect(button("New request")).toBeDefined();
    expect(inv.page).not.toHaveBeenCalled();
    expect(inv.one).not.toHaveBeenCalled();
  });

  it("says that investigations are switched off, with the records still there", async () => {
    shell.status.mockResolvedValue(status());
    inv.access.mockResolvedValue({ mayAsk: false, mayApprove: false, records: true, waiting: 0 });
    await safety("?tab=investigations");
    expect(text()).toContain("Investigations are switched off.");
    expect(text()).toContain("Complaint 2026-018");
    expect(button("New request")).toBeUndefined();
  });
});

describe("one request", () => {
  it("has the buttons the answer allows, and no others", async () => {
    inv.one.mockResolvedValue(view());
    await request();
    expect(button("Approve") ?? button("Refuse") ?? button("Stop now") ?? button("Save closing note") ?? button(/Open chat/)).toBeUndefined();
    expect(document.querySelector('a[href="/app/chat/safety/investigations/i1"]')).toBeNull();
    expect(text()).toContain(DATES);
    expect(text()).toContain("The request lapses on");
  });

  it("repeats chats, dates and days before approving, and sends one decision for two presses", async () => {
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    const answer = later<BuddyInvestigationView>();
    inv.decide.mockReturnValue(answer.promise);
    await request();
    await click(button("Approve"));
    expect(inv.decide).not.toHaveBeenCalled();
    for (const said of ['The group "Site crew"', "The direct chat of Kiran Shah and Sana Iqbal", DATES, "14 days"]) expect(dialog()!.textContent).toContain(said);
    await twice(inDialog("Approve")!);
    expect(inv.decide).toHaveBeenCalledTimes(1);
    expect(inv.decide).toHaveBeenCalledWith("i1", { decision: "APPROVED", scopeHash: "a".repeat(64) });
    await act(async () => answer.done(view({ approvals: 1, decisions: [{ by: person("u2", "Vikram Menon"), decision: "APPROVED", at: "2026-10-01T04:00:00.000Z", note: null, approverSince: "2026-08-03T00:00:00.000Z", chosenBy: person("u3", "Anita Desai") }] })));
    await settle();
    expect(dialog()).toBeNull();
    expect(button("Approve")).toBeUndefined();
    expect(text()).toContain("chosen by Anita Desai");
  });

  it("never sends a changed request again by itself", async () => {
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    inv.decide.mockRejectedValue(refusal(409, "This request looks different now. Open it again.", "BUDDY_INVESTIGATION_CHANGED"));
    await request();
    await click(button("Approve"));
    await click(inDialog("Approve"));
    expect(text()).toContain("This request looks different now.");
    expect((button("Approve") as HTMLButtonElement).disabled).toBe(true);
    expect(inv.one).toHaveBeenCalledTimes(1);
    inv.one.mockResolvedValue(view({ mayDecide: true, scopeHash: "b".repeat(64) }));
    await click(button("Open it again"));
    expect(inv.decide).toHaveBeenCalledTimes(1);
    inv.decide.mockResolvedValue(view());
    await click(button("Approve"));
    await click(inDialog("Approve"));
    expect(inv.decide.mock.calls[1][1].scopeHash).toBe("b".repeat(64));
  });

  it("needs a reason to refuse", async () => {
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    inv.decide.mockResolvedValue(view({ state: "REFUSED", endedBy: person("u2", "Vikram Menon") }));
    await request();
    await click(button("Refuse"));
    await click(inDialog("Refuse request"));
    expect(inv.decide).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("Say why you refuse.");
  });

  it.each([["Refuse", "Reason"], ["Approve", "Note"]])("asks before a typed note is lost: %s", async (decision, label) => {
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    await request();
    await click(button(decision));
    // Nothing typed yet: it closes at once.
    await click(inDialog("Cancel"));
    expect(dialog()).toBeNull();
    await click(button(decision));
    const box = () => dialog()!.querySelector("textarea")!;
    expect(box().closest("label")?.textContent ?? "").toContain(label);
    typeNote(box(), "The dates are too wide.");
    await escape();
    expect(text()).toContain("Close without saving?");
    await click(asks("Cancel"));
    expect(box().value).toBe("The dates are too wide.");
    await click(inDialog("Cancel"));
    await click(asks("Close without saving"));
    expect(dialog()).toBeNull();
    expect(inv.decide).not.toHaveBeenCalled();
    await click(button(decision));
    expect(box().value).toBe("");
  });

  it("keeps the dialog and the reason when a refusal does not get through", async () => {
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    inv.decide.mockRejectedValueOnce(new Error("Network Error"));
    await request();
    await click(button("Refuse"));
    typeNote(dialog()!.querySelector("textarea")!, "The dates are too wide.");
    await click(inDialog("Refuse request"));
    expect(dialog()!.querySelector("textarea")!.value).toBe("The dates are too wide.");
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
    inv.decide.mockResolvedValue(view({ state: "REFUSED", endedBy: person("u2", "Vikram Menon") }));
    await click(inDialog("Refuse request"));
    expect(inv.decide.mock.calls.map((c) => c[1].note)).toEqual(["The dates are too wide.", "The dates are too wide."]);
    expect(dialog()).toBeNull();
  });

  it("says when access ended early, when it ran out, and when it is only paused", async () => {
    const days = () => [...document.querySelectorAll("dt")].find((t) => t.textContent === "Days of access")!.nextElementSibling!.textContent;
    const shown = async (patch: Partial<BuddyInvestigationView>) => {
      tidy();
      inv.one.mockResolvedValue(running({ accessEndsAt: "2099-01-20T06:00:00.000Z", ...patch }));
      await request();
      return days();
    };
    expect(await shown({})).toMatch(/^14, until 20 Jan/);
    expect(await shown({ state: "STOPPED", open: false, mayStop: false, endedAt: "2099-01-13T06:00:00.000Z", endedBy: nisha })).toMatch(/^14, ended early on 13 Jan/);
    expect(await shown({ open: false, mayStop: false, accessEndsAt: "2026-10-15T06:00:00.000Z" })).toMatch(/^14, ended 15 Oct/);
    expect(await shown({ open: false, closedBecause: "An approver is no longer separate from you." })).toMatch(/^14, closed early, before 20 Jan/);
    expect(await shown({ open: false, paused: "OFF" })).toMatch(/^14, until 20 Jan/);
    expect(text()).toContain("Investigations are switched off or not in the plan, so nobody can open the chats now. The time goes on");
    expect(text()).toContain("Paused");
    expect(text()).not.toContain("Ended");
    expect(document.querySelector('a[href="/app/chat/safety/investigations/i1"]')).toBeNull();
    expect(button("Stop now")).toBeDefined();
  });

  it("says who opens the pages: the asker, or the person who reads this", async () => {
    inv.one.mockResolvedValue(running());
    await request();
    expect(text()).toContain("Every page and file you open is logged.");
    tidy();
    inv.one.mockResolvedValue(running({ mine: false }));
    await request();
    expect(text()).toContain("Every page and file Nisha Patel opens is logged.");
  });

  it("has nothing to stop once access is closed for the asker", async () => {
    inv.one.mockResolvedValue(running({ open: false, closedBecause: "An approver is no longer separate from you." }));
    await request();
    expect(text()).toContain("Access is closed.");
    expect(button("Stop now")).toBeUndefined();
  });

  it("stops after a confirmation, once", async () => {
    inv.one.mockResolvedValue(running());
    inv.stop.mockReturnValue(new Promise(() => {}));
    await request();
    await click(button("Stop now"));
    expect(inv.stop).not.toHaveBeenCalled();
    await twice(inDialog("Stop now")!);
    expect(inv.stop).toHaveBeenCalledTimes(1);
  });

  it("links to the reading page only while access runs, for the asker", async () => {
    inv.one.mockResolvedValue(running());
    await request();
    expect(document.querySelectorAll('a[href="/app/chat/safety/investigations/i1"]')).toHaveLength(2);
    expect(inv.page).not.toHaveBeenCalled();
  });

  it("saves the closing note once, after a confirmation", async () => {
    inv.one.mockResolvedValue(running({ mayStop: false, mayClose: true }));
    inv.close.mockReturnValue(new Promise(() => {}));
    await request();
    await click(button("Save closing note"));
    expect(text()).toContain("Write what was found and what happens next.");
    typeIn("What was found", "Nothing was found.");
    await click(button("Save closing note"));
    expect(inv.close).not.toHaveBeenCalled();
    await twice(inDialog("Save note")!);
    expect(inv.close).toHaveBeenCalledTimes(1);
    expect(inv.close).toHaveBeenCalledWith("i1", { text: "Nothing was found." });
  });

  it("warns about a damaged log and an entry that was changed", async () => {
    inv.one.mockResolvedValue(view({ state: "APPROVED", logDamaged: true, logMissing: [2], log: [entry(3, { what: "OPENED_CHAT", position: 1, messages: 50, changed: true })] }));
    await request();
    expect(text()).toContain("no longer matches what was approved");
    expect(text()).toContain("Missing from the log: entry 2.");
    expect(text()).toContain("This entry was changed.");
    expect(text()).toContain("Opened 50 messages");
  });

  it("says why nothing opens any more when an approver is no longer separate", async () => {
    inv.one.mockResolvedValue(running({ open: false, closedBecause: "Somebody who approved this could be you." }));
    await request();
    expect(text()).toContain("Access is closed. Somebody who approved this could be you. A new request needs two new approvals.");
    expect(text()).not.toContain("Access has ended");
    expect(button(/Open chat/)).toBeUndefined();
  });

  it("is not found for somebody who may not see it", async () => {
    inv.one.mockRejectedValue(refusal(404, "This request was not found."));
    await request();
    expect(text()).toContain("This request was not found.");
    expect(button("Try again")).toBeUndefined();
  });
});

describe("waiting after a change of how people sign in", () => {
  const until = soon();
  const said = () => `Somebody changed how people sign in. You can go on from ${whenText(until)}.`;

  it("says until when, to the asker, without saying that access has ended", async () => {
    inv.one.mockResolvedValue(running({ open: false, waitsUntil: until }));
    await request();
    expect(text()).toContain(said());
    expect(text()).toContain("On hold");
    expect(text()).not.toMatch(/Access has ended|can't be opened again/);
    expect(button(/Open chat/)).toBeUndefined();
  });

  it("offers nothing to read on the reading page", async () => {
    inv.one.mockResolvedValue(running({ open: false, waitsUntil: until }));
    await read();
    expect(text()).toContain("You can't read here yet");
    expect(text()).toContain(said());
    expect(button(/^Open/)).toBeUndefined();
  });

  it("says beside Approve, Open chat and the first page that a password sign-in is needed", async () => {
    const sentence = "Sign in with your password for this. Single sign-on doesn't count here.";
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    await request();
    expect(text()).toContain(sentence);
    tidy();
    inv.one.mockResolvedValue(running());
    await request();
    expect(text()).toContain(sentence);
    tidy();
    await read();
    expect(text()).toContain(sentence);
  });

  it("tells an approver who has to wait since when they are one", async () => {
    inv.one.mockResolvedValue(view({ waitsUntil: until, youAsApprover: { approverSince: "2026-08-03T00:00:00.000Z", chosenBy: person("u3", "Anita Desai") } }));
    await request();
    expect(document.querySelector("[data-you-as-approver]")!.textContent).toContain("chosen by Anita Desai");
  });

  it("gives an approver who has to wait no buttons", async () => {
    inv.one.mockResolvedValue(view({ waitsUntil: until, youAsApprover: { approverSince: "2026-08-03T00:00:00.000Z", chosenBy: null } }));
    await request();
    expect(text()).toContain(said());
    expect(button("Approve") ?? button("Refuse")).toBeUndefined();
  });

  it.each([
    [403, "Somebody changed the way you signed in. Sign in with your password to go on.", "BUDDY_INVESTIGATION_SIGN_IN"],
    [403, "You can't decide about this request.", "BUDDY_INVESTIGATION_NOT_ALLOWED"]
  ])("shows the refusal of a decision (%s %s) and loads the request anew", async (status, message, code) => {
    inv.one.mockResolvedValue(view({ mayDecide: true }));
    inv.decide.mockRejectedValue(refusal(status, message, code));
    await request();
    await click(button("Approve"));
    await click(inDialog("Approve"));
    expect(text()).toContain(message);
    expect(inv.one).toHaveBeenCalledTimes(2);
    expect(inv.decide).toHaveBeenCalledTimes(1);
  });

  it("does not call a refusal for the way of signing in the end of access", async () => {
    inv.page.mockRejectedValue(refusal(403, "Somebody changed how people sign in.", "BUDDY_INVESTIGATION_SIGN_IN"));
    await read();
    await click(button("Open 50 messages"));
    expect(text()).toContain("You can't read here now");
    expect(text()).not.toContain("Access has ended");
  });

  it("says that a request was opened too often today, and opens again only on a press", async () => {
    inv.page.mockRejectedValue(refusal(429, "This request was opened too often today. Try again tomorrow.", "BUDDY_TOO_MANY"));
    await read();
    await click(button("Open 50 messages"));
    expect(text()).toContain("This request was opened too often today.");
    await wait(30);
    expect(inv.page).toHaveBeenCalledTimes(1);
  });
});

describe("who may do what", () => {
  it("tells an approver beside Approve since when they are one, and who chose them", async () => {
    inv.one.mockResolvedValue(view({ mayDecide: true, youAsApprover: { approverSince: "2026-08-03T00:00:00.000Z", chosenBy: person("u3", "Anita Desai") } }));
    await request();
    expect(document.querySelector("[data-you-as-approver]")!.textContent).toMatch(/approver since .+, chosen by Anita Desai\./);
  });

  it("never offers the asker a decision about their own request", async () => {
    inv.one.mockResolvedValue(view({ mine: true, mayStop: true }));
    await request();
    expect(button("Approve") ?? button("Refuse")).toBeUndefined();
    expect(text()).not.toContain("Your decision");
    expect(button("Stop now")).toBeDefined();
  });

  it("lets somebody who joined a chat later see and stop the request, but not decide", async () => {
    inv.one.mockResolvedValue(view({ mayDecide: false, mayStop: true }));
    inv.stop.mockResolvedValue(view({ state: "STOPPED" }));
    await request();
    expect(text()).toContain("A written complaint");
    expect(button("Approve") ?? button("Refuse")).toBeUndefined();
    expect(text()).not.toMatch(/hidden|joined/i);
    await click(button("Stop now"));
    await click(inDialog("Stop now"));
    expect(inv.stop).toHaveBeenCalledTimes(1);
  });
});

describe("the viewing log", () => {
  const paged = () => view({ log: [entry(503, { what: "OPENED_CHAT", position: 1, messages: 50, fromSeq: 21, toSeq: 70 }), entry(502, { what: "OPENED_FILE", position: 1, fromSeq: 30, toSeq: 30, fileId: "file-9" })], logMore: true, logBefore: 502 });

  it("says which messages and which file were opened", async () => {
    inv.one.mockResolvedValue(paged());
    await request();
    expect(text()).toContain("Opened messages 21 to 70");
    expect(text()).toContain("Opened a file of message 30");
    expect(text()).toContain("File file-9");
    expect(inv.log).not.toHaveBeenCalled();
  });

  it("loads older entries a page for a press, once, to the first one", async () => {
    inv.one.mockResolvedValue(paged());
    const answer = later<{ log: BuddyInvestigationLogEntry[]; before: number | null }>();
    inv.log.mockReturnValueOnce(answer.promise);
    await request();
    const more = button("Show older entries") as HTMLButtonElement;
    more.focus();
    await twice(more);
    expect(inv.log).toHaveBeenCalledTimes(1);
    expect(inv.log).toHaveBeenCalledWith("i1", 502);
    expect(text()).toContain("Loading…");
    expect(more.disabled).toBe(false);
    await act(async () => answer.done({ log: [entry(2, { what: "APPROVED" })], before: 2 }));
    await settle();
    inv.log.mockRejectedValueOnce(refusal(500, "Something went wrong."));
    await click(button("Show older entries"));
    expect(text()).toContain("Something went wrong.");
    inv.log.mockResolvedValue({ log: [entry(1)], before: null });
    await click(button("Show older entries"));
    expect(inv.log.mock.calls.slice(1)).toEqual([["i1", 2], ["i1", 2]]);
    expect([...document.querySelectorAll<HTMLElement>("[data-entry]")].map((e) => e.dataset.entry)).toEqual(["503", "502", "2", "1"]);
    expect(button("Show older entries")).toBeUndefined();
    expect(document.activeElement?.textContent).toBe("That was the first entry.");
  });
});

const field = (label: string) => [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))!.querySelector("input, textarea") as HTMLInputElement;
const typeIn = (label: string, value: string) => {
  const el = field(label);
  if (el.tagName === "INPUT") return type(el, value);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const choose = async (label: string, id: string) => {
  await click([...document.querySelectorAll('[role="combobox"]')].find((b) => b.getAttribute("aria-labelledby") && document.getElementById(b.getAttribute("aria-labelledby")!.split(" ")[0])?.textContent === label));
  type(document.querySelector("[cmdk-input]") as HTMLInputElement, "an");
  await wait(300);
  await settle();
  await click(document.querySelector(`[data-person="${id}"]`));
};

const escape = async () => {
  act(() => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  await settle();
};
const typeNote = (el: HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** A button of "Close without saving?", which lies over the rest. */
const asks = (name: string) => {
  const over = [...document.querySelectorAll('[role="alertdialog"]')].find((d) => d.textContent?.includes("Close without saving?"));
  return [...(over?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === name);
};

describe("a new request", () => {
  const start = async () => {
    inv.people.mockResolvedValue({ people: [{ id: "u7", name: "Kiran Shah", hasLeft: false }, { id: "u8", name: "Sana Iqbal", hasLeft: true }] });
    await safety("?tab=investigations");
    await click(button("New request"));
  };

  it("says what is wrong before the second step", async () => {
    await start();
    expect(text()).toContain(BUDDY_INVESTIGATIONS_APPROVERS_HINT);
    expect(text()).not.toContain("Put on hold");
    typeIn("Reason", "Complaint");
    await click(button("Check the request"));
    expect(text()).toContain("things to fix");
    expect(text()).toContain("Write at least 20 characters. You have 9.");
    expect(inv.ask).not.toHaveBeenCalled();
  });

  it.each([
    ["Escape", escape],
    ["Cancel", async () => click(button("Cancel"))],
    ["a press beside it", async () => {
      await wait(20);
      const beside = document.querySelector('[role="dialog"]')!.previousElementSibling!;
      act(() => ["pointerdown", "pointerup", "click"].forEach((what) => beside.dispatchEvent(new MouseEvent(what, { bubbles: true, cancelable: true, button: 0 }))));
      await wait(20);
    }]
  ])("asks before typed text is lost: %s", async (_how, leave) => {
    const sheet = () => [...document.querySelectorAll('[role="dialog"]')].find((d) => d.textContent?.includes("Check the request"));
    await start();
    typeIn("Reason", "Complaint");
    await leave();
    expect(text()).toContain("Close without saving?");
    await click(asks("Cancel"));
    expect((field("Reason") as HTMLTextAreaElement).value).toBe("Complaint");
    await leave();
    await click(asks("Close without saving"));
    expect(sheet()).toBeUndefined();
    // Nothing typed: nothing to ask.
    await click(button("New request"));
    await leave();
    expect(sheet()).toBeUndefined();
    expect(text()).not.toContain("Close without saving?");
  });

  it("finds people by two letters or more, also people who have left, and asks nobody else", async () => {
    await start();
    await click(document.querySelector('[role="combobox"]'));
    const box = document.querySelector("[cmdk-input]") as HTMLInputElement;
    type(box, "s");
    await wait(300);
    expect(inv.people).not.toHaveBeenCalled();
    expect(text()).toContain("Type at least 2 letters.");
    type(box, "sa");
    await wait(300);
    await settle();
    expect(inv.people).toHaveBeenCalledTimes(1);
    expect(inv.people).toHaveBeenCalledWith("sa");
    expect(document.querySelector('[data-person="u8"]')!.textContent).toContain("Has left");
    expect(api.people).not.toHaveBeenCalled();
    await click(document.querySelector('[data-person="u8"]'));
    expect(document.querySelector('[role="combobox"]')!.textContent).toContain("Sana Iqbal (has left)");
  });

  it("repeats the request in words, sends it once, and says only that it was sent", async () => {
    await start();
    typeIn("Title or reference", "Complaint 2026-019");
    typeIn("Reason", "A written complaint about insulting messages.");
    await choose("First person", "u7");
    await choose("Second person", "u8");
    typeIn("First day", "2026-09-01");
    typeIn("Last day", "2026-09-15");
    await click(button("Check the request"));
    for (const said of ["1 chat", "the direct chat of Kiran Shah and Sana Iqbal (has left)", DATES, "14 days", "Only you"]) expect(text()).toContain(said);
    inv.ask.mockRejectedValueOnce(refusal(409, "You can't ask for a chat you take part in."));
    await click(button("Send for approval"));
    expect(text()).toContain("You can't ask for a chat you take part in.");
    inv.ask.mockReturnValue(new Promise(() => {}));
    await twice(button("Send for approval")!);
    expect(inv.ask).toHaveBeenCalledTimes(2);
    expect(inv.ask.mock.calls[1][0]).toEqual({ title: "Complaint 2026-019", reason: "A written complaint about insulting messages.", chats: [{ kind: "DIRECT", personIds: ["u7", "u8"] }], from: "2026-09-01", to: "2026-09-15", days: 14 });
  });
});

describe("elsewhere", () => {
  it("shows a notice of investigations whole, however long, and cuts other notices short", async () => {
    const notice = (id: string, link: string) => ({ id, title: `Notice ${id}`, body: "What was changed about signing in.", link, readAt: null, createdAt: new Date().toISOString() });
    vi.spyOn(notificationApi, "list").mockResolvedValue({ unread: 2, items: [notice("n1", "/app/chat/safety?tab=investigations"), notice("n2", "/app/history")] } as never);
    await show(createElement(NotificationsBell));
    await click(button(/^Notifications/));
    const bodies = [...document.querySelectorAll("p")].filter((p) => p.textContent === "What was changed about signing in.");
    expect(bodies.map((p) => p.className.includes("line-clamp"))).toEqual([false, true]);
  });

  it("tells everybody who can read a chat, only while investigations are on", async () => {
    api.chat.mockResolvedValue(chatView(1));
    signIn();
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => {} }));
    expect(text()).not.toContain(BUDDY_INVESTIGATIONS_NOTICE);
    tidy();
    signIn({ investigations: true });
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => {} }));
    expect(text()).toContain(BUDDY_INVESTIGATIONS_NOTICE);
  });

  it("gives an approver who reviews nothing a way to the requests from the chat list", async () => {
    signIn({ investigations: true });
    await show(createElement(ChatList, { onOpen: () => {}, onSearch: () => {} }));
    expect(document.querySelector('a[href="/app/chat/safety?tab=investigations"]')?.getAttribute("aria-label")).toBe("Investigations, 1 waiting for you");
    // Switched off: the records are still there, and so is the way to them.
    tidy();
    inv.access.mockResolvedValue({ mayAsk: false, mayApprove: false, records: true, waiting: 0 });
    signIn();
    await show(createElement(ChatList, { onOpen: () => {}, onSearch: () => {} }));
    expect(document.querySelector('a[href="/app/chat/safety?tab=investigations"]')).not.toBeNull();
    // Nobody else gets one.
    tidy();
    inv.access.mockResolvedValue({ mayAsk: false, mayApprove: false, records: false, waiting: 0 });
    signIn();
    await show(createElement(ChatList, { onOpen: () => {}, onSearch: () => {} }));
    expect(document.querySelector('a[href="/app/chat/safety?tab=investigations"]')).toBeNull();
  });

  it("shows the server's sentence instead of Approve and Refuse to an approver who can't decide, and Stop now stays", async () => {
    const why = "Your password was set by somebody who may have a part in this request.";
    inv.one.mockResolvedValue(view({ mayDecide: true, mayStop: true, cantDecide: why }));
    await request();
    expect(text()).toContain(why);
    expect(button("Approve")).toBeUndefined();
    expect(button("Refuse")).toBeUndefined();
    expect(button("Stop now")).toBeDefined();
    expect(text()).toContain("Waiting for two approvals.");
  });

  it("clears the chat on the screen when this person is not separate any more", async () => {
    await opened();
    const why = "Since the approval, somebody who may have approved this could have become the one who is signed in as you, or it can't be said for certain who could. Nothing more is shown.";
    inv.page.mockRejectedValue(refusal(403, why, "BUDDY_INVESTIGATION_NOT_SEPARATE"));
    await click(button("Open 50 older messages"));
    gone();
    expect(text()).toContain("You can't read here now");
    expect(text()).toContain(why);
  });

  it("says before New request that a password sign-in is needed", async () => {
    await show(createElement(BuddySafetyPage), "/app/chat/safety?tab=investigations");
    expect(button("New request")).toBeDefined();
    expect(text()).toContain("Sign in with your password for this. Single sign-on doesn't count here.");
  });

  it("leads a super admin, and nobody else, to the settings where proposed approvers wait", async () => {
    shell.settings.mockResolvedValue({ approversProposal: { people: [{ id: "u8" }, { id: "u9" }] } });
    const page = () => show(createElement(BuddySafetyPage), "/app/chat/safety?tab=investigations");
    await page();
    expect(document.querySelector("[data-approvers-link]")).toBeNull();
    expect(shell.settings).not.toHaveBeenCalled();
    tidy();
    useAuthStore.setState({ user: { id: "u1", name: "Nisha Patel", role: "SUPER_ADMIN", permissions: [] } as never, hydrated: true });
    await page();
    await settle();
    expect(document.querySelector("[data-approvers-link] a")?.getAttribute("href")).toBe("/app/settings?tab=buddy&section=privacy");
    expect(text()).toContain("2 waiting for confirmation");
  });

  it("says in the platform's plan table that a part is not there yet only for as long as that is so", () => {
    const row = PLAN_CAPABILITIES.find((c) => c.key === "buddyInvestigationsEnabled")!;
    expect(row.hint.includes("Not available yet")).toBe(BUDDY_PLAN_LATER.some((p) => p.key === "investigations"));
  });

  it("shows the days that were asked for, whatever the moments say", () => {
    expect(coveredText(view({ from: "2026-08-31T11:00:00.000Z", to: "2026-09-16T11:00:00.000Z" }))).toBe(DATES);
    expect(dayRange("2026-08-30", "2026-09-02")).toBe(`30 Aug to ${formatDate("2026-09-02")}`);
  });
});
