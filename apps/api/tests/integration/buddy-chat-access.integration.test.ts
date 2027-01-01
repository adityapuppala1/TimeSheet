/** Who gets into a chat, over HTTP and on every route (services/buddy/access.ts, gate.ts, direct.ts). Invented people only. */
import { BUDDY_RULES_VERSION } from "@timesheet/shared";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buddyRouter } from "../../src/controllers/buddy.controller.js";
import { buddyPrivateRouter } from "../../src/controllers/buddy-private.controller.js";
import { anonymously, call, callAs, closeWorld, contact, denyRole, direct, events, freshChats, fromOtherWorkspace, group, ids, lastEvent, list, messages, openWorld, putInPlan, send, sent, setAccount, setStatus, settings, tenant, text, view, type Method } from "../helpers/buddy-world.js";

beforeAll(openWorld);
beforeEach(freshChats);
afterAll(closeWorld);

type Row = [Method, string, object?];
const FILE_ID = "22222222-3333-4444-8555-666666666666";
/** Every route of one chat, each with a body it would accept. */
const inChat = (): Row[] => [
  ["get", ""],
  ["patch", "", { name: "Taken over" }],
  ["get", "/members"],
  ["post", "/members", { userIds: [ids.zed], shareHistory: true }],
  ["patch", `/members/${ids.ben}`, { role: "ADMIN" }],
  ["delete", `/members/${ids.ben}`],
  ["post", "/leave", {}],
  ["get", "/messages"],
  ["get", "/messages?around=2"],
  ["get", "/changes"],
  ["post", "/messages", text("Let me in")],
  ["patch", "/messages/2", { html: "<p>Changed</p>" }],
  ["delete", "/messages/2"],
  ["get", "/messages/2/thread"],
  ["get", "/messages/2/reactions"],
  ["put", "/messages/2/reactions", { emoji: "👍", on: true }],
  ["post", "/messages/2/report", { reason: "RUDE" }],
  ["get", "/messages/2/notice"],
  ["get", "/reads"],
  ["put", "/read", { seq: 2 }],
  ["put", "/draft", { html: "<p>Draft</p>" }],
  ["put", "/mine", { favourite: true }],
  ["post", "/files", { name: "Plan.pdf", bytes: 100 }],
  ["get", `/files/${FILE_ID}`],
  ["put", `/files/${FILE_ID}/parts/1`],
  ["post", `/files/${FILE_ID}/finish`],
  ["delete", `/files/${FILE_ID}`],
  ["get", `/files/${FILE_ID}/content`],
  ["get", `/files/${FILE_ID}/preview`],
  ["post", `/files/${FILE_ID}/play`],
  ["post", "/picture", { name: "Team.jpg", bytes: 100 }],
  ["get", "/picture"],
  ["delete", "/picture"],
  ["get", `/picture/${FILE_ID}/content`],
  ["get", `/picture/${FILE_ID}/preview`],
  ["get", "/pending"],
  ["post", `/pending/${FILE_ID}/rest`],
  ["delete", `/pending/${FILE_ID}`],
  ["get", "/library?kind=MEDIA"],
  ["post", "/messages/2/forward", { clientId: FILE_ID, toChatId: 2_147_483_000 }],
  ["put", "/messages/2/pin", { on: true }]
];
const REPORT_ID = "11111111-2222-4333-8444-555555555555";
/** Also open to somebody who only reads: what they read can still be reported (buddy-reports.integration.test.ts), and a video played. */
const isReport = ([, path]: Row) => path.endsWith("/report") || path.endsWith("/play");
const elsewhere: Row[] = [["get", "/ai/receiver"], ...["catch-up", "improve", "translate", "ticket-draft"].map((helper): Row => ["post", `/ai/${helper}`]), ["get", "/unread"], ["get", "/chats"], ["post", "/chats/direct"], ["post", "/groups"], ["get", "/groups/sources"], ["post", "/groups/people", { from: "DEPARTMENT", department: "Kitchen" }], ["get", "/people?q=exa"], ["post", "/people/status", { userIds: [FILE_ID] }], ["get", "/contacts"], ["post", "/contacts/x"], ["get", "/stream"], ["post", "/stream/view"], ["post", "/stream/typing"], ["post", "/catch-up"], ["post", "/search", { text: "pasta" }], ["post", "/cards", { items: [{ kind: "ticket", id: FILE_ID }] }], ["get", "/choices"], ["put", "/rules", { version: BUDDY_RULES_VERSION }], ["put", "/choices", { notices: false }], ["get", "/reports/mine"], ["get", "/reports/waiting"], ["get", "/reports"], ["get", `/reports/${REPORT_ID}`], ["post", `/reports/${REPORT_ID}/reporter`, { why: "To ask them" }], ["post", `/reports/${REPORT_ID}/decision`, { decision: "NOTHING_WRONG" }], ["get", `/reports/${REPORT_ID}/files/0/content`], ["get", `/reports/${REPORT_ID}/files/0/preview`]];
/** What an account that is no Employee gets. Looking and stopping work without Buddy Chat, so they say that there is nothing (services/buddy/investigations/people.ts). */
const NOT_THERE = "BUDDY_INVESTIGATION_NOT_FOUND";
const investigations: [...Row, answer: unknown][] = [
  ["get", "/investigations/access", undefined, { mayAsk: false, mayApprove: false, records: false, waiting: 0 }],
  ["get", "/investigations", undefined, { requests: [], cursor: null }],
  ["post", "/investigations", {}, "BUDDY_ACCOUNT"],
  ["get", `/investigations/${REPORT_ID}`, undefined, NOT_THERE],
  ["get", "/investigations/people", undefined, NOT_THERE],
  ["get", `/investigations/${REPORT_ID}/log`, undefined, NOT_THERE],
  ["post", `/investigations/${REPORT_ID}/approval`, {}, "BUDDY_ACCOUNT"],
  ["post", `/investigations/${REPORT_ID}/stop`, undefined, NOT_THERE],
  ["post", `/investigations/${REPORT_ID}/closing`, {}, "BUDDY_ACCOUNT"],
  ["post", `/investigations/${REPORT_ID}/chats/1/messages`, {}, "BUDDY_ACCOUNT"],
  ["post", `/investigations/${REPORT_ID}/files/${FILE_ID}/open`, undefined, "BUDDY_ACCOUNT"]
];
const snapshot = async () => JSON.stringify([await tenant.buddyChat.findMany(), await tenant.buddyChatMember.findMany(), await tenant.buddyMessage.findMany(), await tenant.buddyReaction.findMany(), await tenant.buddyDraft.findMany(), await tenant.buddyEvent.count(), await tenant.buddyReport.count(), await tenant.buddyMention.count()], (_k, v) => (typeof v === "bigint" ? String(v) : v));

it("the lists above hold every route there is", () => {
  type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };
  // Private chat has a door of its own (buddy-private.integration.test.ts).
  const walk = (stack: Layer[]): string[] => stack.filter((l) => (l.handle as unknown) !== buddyPrivateRouter).flatMap((l) => (l.route ? Object.keys(l.route.methods).map((m) => `${m} ${l.route!.path}`) : walk(l.handle?.stack ?? [])));
  const known = walk((buddyRouter as unknown as { stack: Layer[] }).stack).filter((r) => !/ \/(status|settings|settings\/approvers|dashboard)$/.test(r));
  const tested = [...inChat().map(([m, p]) => `${m} /chats/:chatId${p.split("?")[0].replace(/\/messages\/2/, "/messages/:seq").replace(/\/members\/.+/, "/members/:userId").replace(`files/${FILE_ID}`, "files/:fileId").replace(`picture/${FILE_ID}`, "picture/:fileId").replace("parts/1", "parts/:part").replace(`pending/${FILE_ID}`, "pending/:pendingId")}`), ...elsewhere.map(([m, p]) => `${m} ${p.split("?")[0].replace("/x", "/:userId").replace(REPORT_ID, ":reportId").replace("files/0", "files/:place")}`), ...investigations.map(([m, p]) => `${m} ${p.replace(REPORT_ID, ":id").replace("chats/1", "chats/:position").replace(FILE_ID, ":fileId")}`)];
  expect([...new Set(tested)].sort()).toEqual([...new Set(known)].sort());
});

describe("somebody who is not in the chat", () => {
  it.each(["zed", "sup"] as const)("%s gets the same 404 on every route as for a chat that does not exist, and nothing changes", async (who) => {
    const chatId = await group("ana", ["ben", "cara"]);
    await sent("ana", chatId, "Pasta today");
    const before = await snapshot();
    for (const [method, path, body] of inChat()) {
      const real = await call(who, method, `/chats/${chatId}${path}`, body);
      const none = await call(who, method, `/chats/2147483000${path}`, body);
      expect([real.status, real.body], `${method} ${path}`).toEqual([404, { message: "This chat was not found.", code: "BUDDY_NOT_FOUND" }]);
      expect([none.status, none.body], `${method} ${path}`).toEqual([real.status, real.body]);
    }
    expect(await snapshot()).toBe(before);
    expect((await list(who)).chats).toEqual([]);
    expect((await call(who, "get", "/unread").expect(200)).body).toEqual({ messages: 0, requests: 0 });
  });
  it("nor in a direct chat of two others", async () => {
    const chatId = await direct("ana", "ben");
    await sent("ana", chatId, "Between us");
    for (const [method, path, body] of inChat()) expect((await call("sup", method, `/chats/${chatId}${path}`, body)).body.code, `${method} ${path}`).toBe("BUDDY_NOT_FOUND");
  });
  it("a strange chat number is no chat, and never a fault", async () => {
    for (const id of ["0", "-1", "1.5", "abc", "99999999999999999999", "1%27%20OR%201=1", "%E0%A4%A"]) expect((await call("ana", "get", `/chats/${id}/messages`)).status, id).toBe(404);
  });
  it("nobody from another workspace, and nobody without a session, on any route", async () => {
    const chatId = await group("ana", ["ben"]);
    for (const [method, path] of [...inChat().map(([m, p]): Row => [m, `/chats/${chatId}${p}`]), ...elsewhere, ...investigations.map(([m, p]): Row => [m, p])]) {
      expect((await fromOtherWorkspace(method, path)).status, `${method} ${path}`).toBe(401);
      expect((await anonymously(method, path)).status, `${method} ${path}`).toBe(401);
    }
  });
});

describe("somebody who was in the chat", () => {
  async function left(how: "removed" | "leaves") {
    const chatId = await group("ana", ["ben", "cara"], { description: "Every Friday" });
    await sent("ana", chatId, "Before");
    if (how === "removed") await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    else await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await call("ana", "patch", `/chats/${chatId}`, { name: "Secret dinner" }).expect(200);
    await sent("ana", chatId, "Afterwards");
    return chatId;
  }
  it.each(["removed", "leaves"] as const)("reads up to then and nothing later (%s)", async (how) => {
    const chatId = await left(how);
    const page = await messages("ben", chatId);
    expect(page.messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(page).toMatchObject({ newerMore: false, changeSeq: 0 });
    expect((await messages("ben", chatId, "?after=2")).messages).toEqual([]);
    expect((await messages("ben", chatId, "?around=5")).messages.map((m) => m.seq)).toEqual([1, 2]);
    expect((await call("ben", "get", `/chats/${chatId}/changes`).expect(200)).body.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2]);
    for (const path of ["/messages/5/thread", "/messages/5/reactions"]) await call("ben", "get", `/chats/${chatId}${path}`).expect(404);
    const chat = await view("ben", chatId);
    expect(chat).toMatchObject({ name: "Lunch club", left: true, description: null, memberCount: null, lastSeq: 2, changeSeq: 0, sendBlock: "LEFT", unread: 0, can: { change: false, addPeople: false, leave: false } });
    const row = (await list("ben")).chats[0];
    expect(row).toMatchObject({ name: "Lunch club", left: true, lastMessage: { seq: 2, text: "Before" }, unread: 0 });
    expect(JSON.stringify([chat, row, page])).not.toMatch(/Secret|Afterwards|Friday/);
  });
  it("changes nothing", async () => {
    const chatId = await left("removed");
    const before = await snapshot();
    for (const [method, path, body] of inChat().filter((row) => !isReport(row) && (row[0] !== "get" || row[1] === "/members" || row[1] === "/reads"))) {
      const { status } = await call("ben", method, `/chats/${chatId}${path.replace(ids.ben, ids.cara)}`, body);
      expect([403, 404], `${method} ${path}: ${status}`).toContain(status);
    }
    expect(await snapshot()).toBe(before);
  });
  it("comes back without what was written in between, unless the history is shared", async () => {
    const chatId = await left("removed");
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.ben] }).expect(200);
    const { lastSeq } = await view("ana", chatId);
    expect((await messages("ben", chatId)).messages.map((m) => m.seq)).toEqual([lastSeq]);
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.ben], shareHistory: true }).expect(200);
    expect((await messages("ben", chatId)).messages[0].seq).toBe(1);
    expect(await view("ben", chatId)).toMatchObject({ name: "Secret dinner", left: false, myRole: "MEMBER" });
  });
});

describe("somebody who joined later", () => {
  it("sees what came after, and a quote of something older says only that it is older", async () => {
    const chatId = await group("ana", ["ben"]);
    const old = await sent("ana", chatId, "The old plan");
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.cara] }).expect(200);
    await sent("ana", chatId, "As I said", { replyToSeq: old.seq });
    const inThread = await sent("ben", chatId, "In the thread", { threadSeq: old.seq });
    const page = await messages("cara", chatId);
    expect(page.messages.map((m) => m.seq)).toEqual([3, 4, inThread.seq]);
    expect(page.messages[1].reply).toEqual({ seq: old.seq, gone: true, senderId: null, text: null });
    expect(JSON.stringify(page)).not.toContain("old plan");
    for (const body of [{ replyToSeq: old.seq }, { threadSeq: old.seq }]) expect((await send("cara", chatId, "Hm", body)).status).toBe(404);
    await call("cara", "put", `/chats/${chatId}/messages/${old.seq}/reactions`, { emoji: "👍", on: true }).expect(404);
    // Adding somebody else can't open more than she sees herself.
    await call("ana", "patch", `/chats/${chatId}/members/${ids.cara}`, { role: "ADMIN" }).expect(200);
    await call("cara", "post", `/chats/${chatId}/members`, { userIds: [ids.dev], shareHistory: true }).expect(200);
    expect((await messages("dev", chatId)).messages[0].seq).toBe(3);
  });
});

describe("a block", () => {
  it("stops both ways, on every way to write, and the blocked person is not told", async () => {
    const chatId = await direct("ana", "ben");
    const mine = await sent("ben", chatId, "Hello");
    const before = { chat: await view("ben", chatId), contacts: (await call("ben", "get", "/contacts")).body, list: await list("ben") };
    const from = await lastEvent();
    await contact("ana", "ben", "BLOCK").expect(200);
    expect(await events(0, from)).toEqual(["contact ana"]);
    expect({ chat: await view("ben", chatId), contacts: (await call("ben", "get", "/contacts")).body, list: await list("ben") }).toEqual(before);
    expect((await call("ben", "get", "/people?q=ana")).body.people[0].relation).toBe("NONE");

    const tries = [await send("ben", chatId, "Are you there?"), await call("ben", "patch", `/chats/${chatId}/messages/${mine.seq}`, { html: "<p>x</p>" }), await call("ben", "put", `/chats/${chatId}/messages/${mine.seq}/reactions`, { emoji: "👍", on: true })];
    // The same words as for an account that can't be reached.
    for (const answer of tries) expect([answer.status, answer.body]).toEqual([403, { message: "This person can't be reached at the moment.", code: "BUDDY_PERSON_UNAVAILABLE" }]);
    expect((await send("ana", chatId, "Go away")).body.code).toBe("BUDDY_YOU_BLOCKED");
    expect((await view("ana", chatId)).sendBlock).toBe("YOU_BLOCKED");
    expect((await contact("ben", "ana", "INVITE", "Please").expect(200)).body.outgoing).toHaveLength(1);
    expect((await call("ana", "get", "/contacts")).body.incoming).toEqual([]);
    expect((await call("ana", "get", "/unread")).body.requests).toBe(0);
    expect(await tenant.buddyMessage.count({ where: { chatId } })).toBe(1);

    await contact("ana", "ben", "UNBLOCK").expect(200);
    await sent("ben", chatId, "Hello again");
  });
  it("in a shared group the messages stay, folded for the person who blocked, and do not count as unread", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await contact("ana", "ben", "BLOCK").expect(200);
    await sent("ben", chatId, "Still here");
    expect((await messages("ana", chatId)).messages.at(-1)).toMatchObject({ folded: true });
    expect((await list("ana")).chats[0]).toMatchObject({ unread: 0, lastMessage: { folded: true, text: null } });
    expect((await messages("cara", chatId)).messages.at(-1)).toMatchObject({ folded: false, html: "<p>Still here</p>" });
  });
});

describe("when Buddy Chat is closed", () => {
  const writes = () => inChat().filter((row) => row[0] !== "get" && !isReport(row));
  it.each([["switched off", () => settings({ enabled: false })], ["out of the plan", () => putInPlan(false)]])("%s: people read what they have and change nothing", async (_, close) => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "Kept");
    await close();
    expect((await call("ben", "get", "/status")).body).toMatchObject({ available: false, readOnly: true });
    expect((await messages("ben", chatId)).messages.at(-1)!.html).toBe("<p>Kept</p>");
    expect(await view("ben", chatId)).toMatchObject({ sendBlock: "READ_ONLY", unread: 0, can: { change: false, leave: false } });
    expect(await view("ana", chatId)).toMatchObject({ can: { change: false, addPeople: false, changeRoles: false, archive: false, leave: false, deleteAny: false } });
    const before = await snapshot();
    for (const [method, path, body] of writes()) expect((await call("ana", method, `/chats/${chatId}${path}`, body)).status, `${method} ${path}`).toBe(403);
    for (const [method, path, body] of [["post", "/chats/direct", { userId: ids.ben }], ["post", "/groups", { name: "x", userIds: [ids.ben] }], ["post", `/contacts/${ids.ben}`, { action: "INVITE" }], ["get", "/people?q=ben"]] as Row[]) expect((await call("ana", method, path, body)).status, path).toBe(403);
    expect(await snapshot()).toBe(before);
    // Who has no chats has nothing to read.
    await call("zed", "get", "/chats").expect(403);
  });
  it("a refused role closes everything, also while it is switched off", async () => {
    const chatId = await group("ana", ["ben"]);
    await denyRole("EMPLOYEE");
    expect((await call("ana", "get", `/chats/${chatId}`)).body.code).toBe("BUDDY_ROLE");
    await settings({ enabled: false });
    await call("ana", "get", `/chats/${chatId}/messages`).expect(403);
  });
  it("a deactivated account gets nothing, and its name stays on what it wrote", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ben", chatId, "Bye");
    await setStatus("ben", "INACTIVE");
    await call("ben", "get", `/chats/${chatId}/messages`).expect(401);
    expect((await messages("ana", chatId)).people.find((p) => p.id === ids.ben)).toMatchObject({ name: "Ben Example", active: false });
  });
});

describe("employees only", () => {
  it.each(["EXTERNAL", "SYSTEM"] as const)("an account that becomes %s loses everything at once, on every route, old chats too", async (type) => {
    const [chatId, one] = [await group("ana", ["ben", "cara"]), await direct("ana", "ben")];
    await sent("ben", chatId, "From before");
    await sent("ben", one, "Just us");
    await setAccount("ben", type);
    const before = await snapshot();
    expect((await call("ben", "get", "/status")).body).toMatchObject({ available: false, readOnly: false, reason: "ACCOUNT", limits: null });
    for (const [method, path, body] of [...inChat().map(([m, p, b]): Row => [m, `/chats/${chatId}${p}`, b]), ...elsewhere]) {
      const answer = await call("ben", method, path, body);
      // Reports ask first whether somebody is a reviewer. Everybody may ask whether there is work for them; there is none.
      if (path === "/reports/waiting") expect(answer.body).toEqual({ mayReview: false, waiting: null, needsReviewer: false });
      else expect([answer.status, answer.body.code], `${method} ${path}`).toEqual([403, path.startsWith("/reports") && path !== "/reports/mine" ? "BUDDY_NOT_REVIEWER" : "BUDDY_ACCOUNT"]);
    }
    for (const [method, path, body, wanted] of investigations) {
      const answer = await call("ben", method, path, body);
      expect(typeof wanted === "string" ? answer.body.code : answer.body, `${method} ${path}`).toEqual(wanted);
    }
    // Nor while it is switched off, when others still read.
    await settings({ enabled: false });
    await call("ben", "get", `/chats/${one}/messages`).expect(403);
    await call("ana", "get", `/chats/${one}/messages`).expect(200);
    await settings();
    expect(await snapshot()).toBe(before);

    // For the other person the direct chat can only be read, with the name still there.
    expect(await view("ana", one)).toMatchObject({ name: "Ben Example", sendBlock: "PERSON_UNAVAILABLE" });
    expect((await messages("ana", one)).messages.map((m) => m.html)).toEqual(["<p>Just us</p>"]);
    expect((await send("ana", one, "Hello?")).body.code).toBe("BUDDY_PERSON_UNAVAILABLE");
    expect((await messages("ana", chatId)).people.find((p) => p.id === ids.ben)?.name).toBe("Ben Example");
    await setAccount("ben", "EMPLOYEE");
    await call("ben", "get", `/chats/${chatId}/messages`).expect(200);
  });
  it("nobody else can be found, written to, invited or added, or be made the next owner", async () => {
    const chatId = await group("ana", ["ben"]);
    for (const type of ["EXTERNAL", "SYSTEM"] as const) {
      await setAccount("cara", type);
      expect((await call("ana", "get", "/people?q=cara")).body.people).toEqual([]);
      for (const [path, body, status] of [["/chats/direct", { userId: ids.cara }, 403], ["/groups", { name: "x", userIds: [ids.cara] }, 422], [`/chats/${chatId}/members`, { userIds: [ids.cara] }, 422], [`/contacts/${ids.cara}`, { action: "INVITE" }, 422]] as const) expect((await call("ana", "post", path, body)).status, `${type} ${path}`).toBe(status);
    }
    await setAccount("ben", "EXTERNAL");
    await call("ana", "post", `/chats/${chatId}/leave`, { newOwnerId: ids.ben }).expect(422);
    expect((await call("ana", "post", `/chats/${chatId}/leave`, {}).expect(409)).body.code).toBe("BUDDY_LAST_OWNER");
  });
  it("a stored row with the earlier choice loads, saves, and lets nobody else in", async () => {
    await settings({ audience: "EVERYONE" } as object);
    await setAccount("ben", "EXTERNAL");
    expect((await call("ben", "get", "/status")).body.reason).toBe("ACCOUNT");
    const read = (await call("sup", "get", "/settings").expect(200)).body;
    expect(read.unreadable).toEqual([]);
    expect(read.settings).not.toHaveProperty("audience");
    expect((await call("sup", "put", "/settings", { version: read.version, settings: { ...read.settings, stickers: false } }).expect(200)).body).toMatchObject({ unreadable: [], settings: { enabled: true, stickers: false } });
    await call("sup", "put", "/settings", { version: read.version + 1, settings: { ...read.settings, audience: "EVERYONE" } }).expect(422);
  });
});

describe("buddies only", () => {
  it("needs an accepted request before the first message, and still afterwards", async () => {
    await settings({ whoCanMessage: "BUDDIES" });
    expect((await call("ana", "post", "/chats/direct", { userId: ids.ben })).body.code).toBe("BUDDY_REQUEST_NEEDED");
    await contact("ana", "ben", "INVITE", "Same floor").expect(200);
    expect((await call("ana", "post", "/chats/direct", { userId: ids.ben })).status).toBe(403);
    expect((await call("ben", "get", "/contacts")).body.incoming[0]).toMatchObject({ person: { id: ids.ana }, note: "Same floor" });
    await contact("ben", "ana", "ACCEPT").expect(200);
    const chatId = await direct("ana", "ben");
    await sent("ana", chatId, "Hi");
    await contact("ben", "ana", "REMOVE").expect(200);
    for (const who of ["ana", "ben"] as const) expect((await send(who, chatId, "Hm")).body.code).toBe("BUDDY_REQUEST_NEEDED");
  });
  it("a declined request looks like a waiting one", async () => {
    await contact("ana", "ben", "INVITE").expect(200);
    const before = (await call("ana", "get", "/contacts")).body;
    const from = await lastEvent();
    await contact("ben", "ana", "DECLINE").expect(200);
    expect(await events(0, from)).toEqual(["contact ben"]);
    expect((await call("ana", "get", "/contacts")).body).toEqual(before);
    expect((await contact("cara", "ana", "ACCEPT")).body.code).toBe("BUDDY_REQUEST_GONE");
  });
  it("two requests at once make buddies once", async () => {
    const answers = await Promise.all([contact("ana", "ben", "INVITE"), contact("ben", "ana", "INVITE")]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    for (const who of ["ana", "ben"] as const) expect((await call(who, "get", "/contacts")).body).toMatchObject({ buddies: [{}], incoming: [], outgoing: [] });
  });
});

describe("who can be written to or added", () => {
  it("nobody who left, whose id is spelt another way, or who does not exist", async () => {
    await setStatus("cara", "INACTIVE");
    const chatId = await group("ana", ["ben"]);
    for (const id of [ids.cara, ids.dev.toUpperCase(), randomUUID()]) {
      expect((await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.zed, id] })).status, id).toBe(422);
      expect((await call("ana", "post", "/groups", { name: "x", userIds: [id] })).status, id).toBe(422);
      expect((await call("ana", "post", "/chats/direct", { userId: id })).status, id).toBe(403);
    }
    expect((await view("ana", chatId)).memberCount).toBe(2);
    await call("ana", "post", "/chats/direct", { userId: ids.ana }).expect(403);
  });
  it("nobody whose role can't use Buddy Chat", async () => {
    await denyRole("MANAGER");
    expect((await call("ana", "post", "/groups", { name: "x", userIds: [ids.dev] })).body.code).toBe("BUDDY_PERSON_INVALID");
    expect((await call("ana", "get", "/people?q=dev")).body.people).toEqual([]);
  });
  it("and creating a group follows the workspace's rule", async () => {
    await settings({ groupCreators: "MANAGERS" });
    expect((await call("ana", "post", "/groups", { name: "x", userIds: [ids.ben] })).body.code).toBe("BUDDY_NOT_ALLOWED");
    await group("dev", ["ana"]);
  });
});

it("an id spelt another way is another person", async () => {
  const chatId = await group("ana", ["ben"]);
  await call("ana", "delete", `/chats/${chatId}/members/${ids.ben.toUpperCase()}`).expect(404);
  expect((await callAs(randomUUID(), "get", `/chats/${chatId}`)).status).toBe(401);
});
