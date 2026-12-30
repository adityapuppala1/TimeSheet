/** Messages and groups over HTTP: numbers, repeats, groups, time limits, what the tables hold, and what is told to the live stream. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { BUDDY_DEFAULT_SETTINGS, type BuddyMessageView } from "@timesheet/shared";
import { appClient, call, closeWorld, contact, direct, events, freshChats, group, ids, lastEvent, list, messages, openWorld, ORG, send, sent, setStatus, settings, tenant, text, view } from "../helpers/buddy-world.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { openChat } from "../../src/services/buddy/access.js";
import type { BuddyCaller } from "../../src/services/buddy/gate.js";
import { MESSAGE_SELECT, viewMessages } from "../../src/services/buddy/message-view.js";
import { getWorkspaceKey } from "../../src/services/buddy/workspace-key.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";

beforeAll(openWorld);
beforeEach(freshChats);
afterAll(closeWorld);

const age = (chatId: number, seq: number, hours: number) => tenant.buddyMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { sentAt: new Date(Date.now() - hours * 3_600_000) }, select: { seq: true } });
const one = async (who: Parameters<typeof messages>[0], chatId: number, seq: number): Promise<BuddyMessageView> => (await messages(who, chatId)).messages.find((m) => m.seq === seq)!;

describe("at the same moment", () => {
  it("ten messages from two people get ten numbers, without a gap", async () => {
    const chatId = await direct("ana", "ben");
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => send(i % 2 ? "ana" : "ben", chatId, `Message ${i}`)));
    expect(answers.map((a) => a.status)).toEqual(Array(10).fill(201));
    expect(answers.map((a) => a.body.message.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const { messages: rows, changeSeq } = await messages("ana", chatId);
    expect(rows.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(changeSeq).toBe(10);
    expect(rows.map((m) => m.sentAt)).toEqual(rows.map((m) => m.sentAt).toSorted());
  });
  it("the same message sent five times is one, and every answer shows the first", async () => {
    const chatId = await direct("ana", "ben");
    const body = text("Once");
    const answers = await Promise.all(Array.from({ length: 5 }, () => call("ana", "post", `/chats/${chatId}/messages`, body)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(answers.map((a) => a.body.message.id)).size).toBe(1);
    const later = await call("ana", "post", `/chats/${chatId}/messages`, { clientId: body.clientId.toUpperCase(), html: "<p>Another text</p>" }).expect(200);
    expect(later.body.message.html).toBe("<p>Once</p>");
    // The same id from somebody else is their own message.
    await call("ben", "post", `/chats/${chatId}/messages`, body).expect(201);
    expect(await tenant.buddyMessage.count({ where: { chatId } })).toBe(2);
    expect((await events(chatId)).filter((e) => e.startsWith("message"))).toEqual(["message 1", "message 2"]);
  });
  it("two people opening a chat with each other get one", async () => {
    const answers = await Promise.all([call("ana", "post", "/chats/direct", { userId: ids.ben }), call("ben", "post", "/chats/direct", { userId: ids.ana })]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers[0].body.id).toBe(answers[1].body.id);
  });
  it("of two people added to the last free place one gets it", async () => {
    await settings({ maxGroupSize: 4 });
    const chatId = await group("ana", ["ben", "cara"]);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "ADMIN" }).expect(200);
    const answers = await Promise.all([call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.dev] }), call("ben", "post", `/chats/${chatId}/members`, { userIds: [ids.zed] })]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)!.body.code).toBe("BUDDY_GROUP_FULL");
    expect((await view("ana", chatId)).memberCount).toBe(4);
    expect((await call("ana", "post", "/groups", { name: "x", userIds: [ids.ben, ids.cara, ids.dev, ids.zed] })).body.code).toBe("BUDDY_GROUP_FULL");
  });
  it("two owners leaving at once do not leave the group without one", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "OWNER" }).expect(200);
    const answers = await Promise.all([call("ana", "post", `/chats/${chatId}/leave`, {}), call("ben", "post", `/chats/${chatId}/leave`, {})]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(await tenant.buddyChatMember.count({ where: { chatId, leftAt: null, role: "OWNER" } })).toBe(1);
  });
  it("sending, reading, drafts and taking somebody out do not trip over each other", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const work = Array.from({ length: 6 }, (_, i) => [send("ana", chatId, `A${i}`), send("cara", chatId, `C${i}`), call("cara", "put", `/chats/${chatId}/read`, { seq: i + 1 }), call("cara", "put", `/chats/${chatId}/draft`, { html: `<p>${i}</p>` })]).flat();
    const answers = await Promise.all([...work, call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`)]);
    expect(answers.filter((a) => a.status >= 300).map((a) => a.body)).toEqual([]);
    expect(await tenant.buddyMessage.count({ where: { chatId } })).toBe((await view("ana", chatId)).lastSeq);
  });
  it("who is taken out while sending has either sent before it, or not at all", async () => {
    const chatId = await group("ana", ["ben"]);
    const [answer] = await Promise.all([send("ben", chatId, "Last word"), call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`)]);
    const { toSeq } = await tenant.buddyChatMember.findFirstOrThrow({ where: { chatId, userId: ids.ben } });
    if (answer.status === 201) expect(answer.body.message.seq).toBeLessThanOrEqual(toSeq!);
    else expect(answer.body.code).toBe("BUDDY_LEFT");
    expect((await tenant.buddyMessage.findMany({ where: { chatId, senderId: ids.ben } })).every((m) => m.seq <= toSeq!)).toBe(true);
  });
});

describe("a group", () => {
  it("the last owner names the next one before leaving", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    expect((await view("ana", chatId)).lastOwner).toBe(true);
    expect((await call("ana", "post", `/chats/${chatId}/leave`, {}).expect(409)).body.code).toBe("BUDDY_LAST_OWNER");
    expect((await call("ana", "patch", `/chats/${chatId}/members/${ids.ana}`, { role: "MEMBER" }).expect(409)).body.code).toBe("BUDDY_LAST_OWNER");
    await call("ana", "post", `/chats/${chatId}/leave`, { newOwnerId: ids.zed }).expect(404);
    await setStatus("cara", "INACTIVE");
    await call("ana", "post", `/chats/${chatId}/leave`, { newOwnerId: ids.cara }).expect(422);
    await call("ana", "post", `/chats/${chatId}/leave`, { newOwnerId: ids.ben }).expect(200);
    expect(await view("ben", chatId)).toMatchObject({ myRole: "OWNER", lastOwner: true });
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the assertion is supertest's .expect(409)
  it("an owner who can't sign in any more does not count", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "OWNER" }).expect(200);
    await setStatus("ben", "INACTIVE");
    await call("ana", "post", `/chats/${chatId}/leave`, {}).expect(409);
  });
  it("the last person may simply leave", async () => {
    const chatId = await group("ana", ["ben"]);
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await call("ana", "post", `/chats/${chatId}/leave`, {}).expect(200);
    expect((await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId } })).archivedAt).not.toBeNull();
  });
  it("roles: a member changes nothing, an admin takes out members only, an owner everybody", async () => {
    const chatId = await group("ana", ["ben", "cara", "dev"]);
    const at = `/chats/${chatId}`;
    for (const [method, path, body] of [["patch", "", { name: "Mine" }], ["patch", "", { whoCanSend: "ADMINS" }], ["post", "/members", { userIds: [ids.zed] }], ["delete", `/members/${ids.cara}`], ["patch", `/members/${ids.cara}`, { role: "ADMIN" }], ["patch", "", { archived: true }], ["post", "/leave", { newOwnerId: ids.ben }]] as const) {
      expect((await call("ben", method, at + path, body)).body.code, `${method} ${path}`).toBe("BUDDY_NOT_ALLOWED");
    }
    for (const who of ["ben", "dev"] as const) await call("ana", "patch", `${at}/members/${ids[who]}`, { role: "ADMIN" }).expect(200);
    await call("ben", "patch", at, { description: "Food" }).expect(200);
    await call("ben", "patch", at, { archived: true }).expect(403);
    for (const who of ["ana", "dev"] as const) await call("ben", "delete", `${at}/members/${ids[who]}`).expect(403);
    await call("ben", "delete", `${at}/members/${ids.cara}`).expect(200);
    await call("ana", "delete", `${at}/members/${ids.dev}`).expect(200);
    const { members } = (await call("ben", "get", `${at}/members`).expect(200)).body;
    expect(members.map((m: { person: { name: string }; role: string }) => [m.person.name, m.role])).toEqual([["Ana Example", "OWNER"], ["Ben Example", "ADMIN"]]);
    expect((await call("ben", "get", `${at}/members?q=BEN`).expect(200)).body).toMatchObject({ total: 1, more: false });
  });
  it("only owners and admins send when the group says so; everybody can still react", async () => {
    const chatId = await group("ana", ["ben"], { whoCanSend: "ADMINS" });
    const note = await sent("ana", chatId, "News");
    expect((await send("ben", chatId, "Hm")).body.code).toBe("BUDDY_ADMINS_ONLY");
    expect((await view("ben", chatId)).sendBlock).toBe("ADMINS_ONLY");
    await call("ben", "put", `/chats/${chatId}/messages/${note.seq}/reactions`, { emoji: "👍", on: true }).expect(200);
  });
  it("an archived group is only read, until an owner opens it again", async () => {
    const chatId = await group("ana", ["ben"]);
    const mine = await sent("ana", chatId, "One");
    await call("ana", "patch", `/chats/${chatId}`, { archived: true }).expect(200);
    for (const [method, path, body] of [["post", "/messages", text("x")], ["patch", `/messages/${mine.seq}`, { html: "x" }], ["delete", `/messages/${mine.seq}`], ["put", `/messages/${mine.seq}/reactions`, { emoji: "👍", on: true }], ["patch", "", { name: "x" }], ["post", "/members", { userIds: [ids.zed] }]] as const) {
      expect((await call("ana", method, `/chats/${chatId}${path}`, body)).body.code, `${method} ${path}`).toBe("BUDDY_ARCHIVED");
    }
    await call("ana", "patch", `/chats/${chatId}`, { archived: false }).expect(200);
    await sent("ben", chatId, "Back");
  });
  it("what happened stands in the chat", async () => {
    const chatId = await group("ana", ["ben"]);
    await call("ana", "patch", `/chats/${chatId}`, { name: "Dinner club", description: "At seven", whoCanSend: "ADMINS" }).expect(200);
    await call("ana", "patch", `/chats/${chatId}`, { name: "Dinner club" }).expect(200);
    const page = await messages("ben", chatId);
    expect(page.messages.map((m) => m.system?.event)).toEqual(["CREATED", "RENAMED", "DESCRIBED", "SENDERS"]);
    expect(page.messages[1]).toMatchObject({ kind: "SYSTEM", senderId: null, html: null, system: { byId: ids.ana, name: "Dinner club" } });
    await call("ana", "delete", `/chats/${chatId}/messages/1`).expect(403);
    await call("ana", "patch", `/chats/${chatId}/messages/1`, { html: "x" }).expect(403);
    await call("ben", "put", `/chats/${chatId}/messages/1/reactions`, { emoji: "👍", on: true }).expect(409);
  });
  it("a direct chat has no name, roles or people to change", async () => {
    const chatId = await direct("ana", "ben");
    for (const [method, path, body] of [["patch", "", { name: "x" }], ["post", "/members", { userIds: [ids.cara] }], ["delete", `/members/${ids.ben}`], ["post", "/leave", {}]] as const) expect((await call("ana", method, `/chats/${chatId}${path}`, body)).body.code, path).toBe("BUDDY_NOT_A_GROUP");
  });
});

describe("editing and deleting", () => {
  it("own messages only, and within the time the workspace gives", async () => {
    await settings({ editWindow: "HOUR", deleteWindow: "DAY" });
    const chatId = await direct("ana", "ben");
    const { seq } = await sent("ana", chatId, "Frist");
    const at = `/chats/${chatId}/messages/${seq}`;
    for (const answer of [await call("ben", "patch", at, { html: "<p>x</p>" }), await call("ben", "delete", at)]) expect(answer.body.code).toBe("BUDDY_NOT_ALLOWED");
    expect((await call("ana", "patch", at, { html: "<p>First</p>" }).expect(200)).body.message).toMatchObject({ html: "<p>First</p>", editedAt: expect.any(String) });
    await age(chatId, seq, 1.1);
    expect((await call("ana", "patch", at, { html: "<p>x</p>" }).expect(403)).body.code).toBe("BUDDY_TOO_LATE");
    await age(chatId, seq, 24.1);
    expect((await call("ana", "delete", at).expect(403)).body.code).toBe("BUDDY_TOO_LATE");
    await age(chatId, seq, 23);
    await call("ana", "delete", at).expect(200);
    await settings({ deleteWindow: "NEVER" });
    const next = await sent("ana", chatId, "Stays");
    await call("ana", "delete", `/chats/${chatId}/messages/${next.seq}`).expect(403);
  });
  it("deleting removes the text, reactions and saves at once, and says who did it", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ben", chatId, "Oops");
    await sent("cara", chatId, "What?", { replyToSeq: seq });
    await call("cara", "put", `/chats/${chatId}/messages/${seq}/reactions`, { emoji: "😂", on: true }).expect(200);
    await tenant.buddySaved.create({ data: { userId: ids.cara, chatId, seq } });
    await age(chatId, seq, 9999);
    await call("cara", "delete", `/chats/${chatId}/messages/${seq}`).expect(403);
    await call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200);
    expect(await tenant.buddyMessage.findFirstOrThrow({ where: { chatId, seq }, select: { bodyEnc: true } })).toEqual({ bodyEnc: null });
    expect([await tenant.buddyReaction.count(), await tenant.buddySaved.count()]).toEqual([0, 0]);
    expect(await one("cara", chatId, seq)).toMatchObject({ html: null, deleted: { byId: ids.ana }, unreadable: false, reactions: [] });
    expect((await one("cara", chatId, seq + 1)).reply).toEqual({ seq, gone: true, senderId: null, text: null });
    expect((await call("ben", "patch", `/chats/${chatId}/messages/${seq}`, { html: "x" })).body.code).toBe("BUDDY_MESSAGE_DELETED");
  });
});

describe("what a message holds", () => {
  it("hostile HTML is cleaned before it is stored, on sending, editing and in a draft", async () => {
    const chatId = await direct("ana", "ben");
    const bad = '<p onclick="x()">Hi<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">me</a></p>';
    const { seq, html } = await sent("ana", chatId, "", { html: bad });
    expect(html).toBe("<p>Hime</p>");
    expect((await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: `${bad}<b>!</b>` })).body.message.html).toBe("<p>Hime</p><strong>!</strong>");
    await call("ana", "put", `/chats/${chatId}/draft`, { html: bad }).expect(204);
    expect((await view("ana", chatId)).draft!.html).toBe("<p>Hime</p>");
    expect((await send("ana", chatId, "", { html: "<script>x</script>" })).body.code).toBe("BUDDY_MESSAGE_EMPTY");
  });
  it("mentions people in the chat only; everyone is for owners and admins", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const of = (id: string) => ({ html: `<p><span data-mention-id="${id}">@The Boss</span></p>` });
    const { seq, html } = await sent("ana", chatId, "", of(ids.ben));
    expect(html).toContain(">@Ben Example</span>");
    expect([(await one("ben", chatId, seq)).mentionsMe, (await one("cara", chatId, seq)).mentionsMe]).toEqual([true, false]);
    for (const id of [ids.zed, ids.ben.toUpperCase()]) expect((await send("ana", chatId, "", of(id))).body.code).toBe("BUDDY_MENTION_INVALID");
    expect((await send("ben", chatId, "", of("everyone"))).body.code).toBe("BUDDY_NOT_ALLOWED");
    expect((await one("cara", chatId, (await sent("ana", chatId, "", of("everyone"))).seq)).mentionsMe).toBe(true);
    // Who was mentioned and left does not stop an edit.
    await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: `${of(ids.ben).html}<p>Edited</p>` }).expect(200);
    await call("ana", "put", `/chats/${chatId}/draft`, of(ids.zed)).expect(204);
    expect((await view("ana", chatId)).draft!.html).toBe("<p>@The Boss</p>");
  });
  it("a thread's first message says which reply is the newest one somebody may see, and whether it is their own", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const root = await sent("ana", chatId, "Where?");
    const quiet = await sent("ana", chatId, "No thread");
    const summary = async (who: Parameters<typeof one>[0], seq = root.seq) => (await one(who, chatId, seq)).thread;
    expect(await summary("ana")).toBeNull();
    const first = await sent("ben", chatId, "Here", { threadSeq: root.seq });
    const second = await sent("cara", chatId, "There", { threadSeq: root.seq });
    expect(await summary("cara")).toEqual({ count: 2, lastAt: second.sentAt, lastSeq: second.seq, lastMine: true });
    expect(await summary("ben")).toMatchObject({ lastSeq: second.seq, lastMine: false });
    expect(await summary("ben", quiet.seq)).toBeNull();
    // Ben leaves. What is answered afterwards he does not learn of.
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    const third = await sent("ana", chatId, "Everywhere", { threadSeq: root.seq });
    expect(await summary("ana")).toMatchObject({ count: 3, lastSeq: third.seq, lastMine: true });
    expect(await summary("ben")).toEqual({ count: 2, lastAt: second.sentAt, lastSeq: second.seq, lastMine: false });
    // A deleted reply is not the newest one, for either of them.
    for (const [who, reply] of [["ana", third], ["cara", second]] as const) await call(who, "delete", `/chats/${chatId}/messages/${reply.seq}`).expect(200);
    expect(await summary("cara")).toMatchObject({ count: 1, lastSeq: first.seq, lastMine: false });
    expect(await summary("ben")).toMatchObject({ count: 1, lastSeq: first.seq, lastMine: true });
  });
  it("the threads of a page take two questions, however many there are", async () => {
    const chatId = await group("ana", ["ben"]);
    const roots = [];
    for (let i = 0; i < 4; i++) roots.push(await sent("ana", chatId, `Question ${i}`));
    for (const { seq } of roots) await sent("ben", chatId, "Answer", { threadSeq: seq });
    const asked: string[] = [];
    const client = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] }) as unknown as PrismaClient;
    (client as unknown as { $on: (e: string, f: (q: { query: string }) => void) => void }).$on("query", (q) => asked.push(q.query));
    const seqs = roots.map((r) => r.seq);
    const rows = await tenant.buddyMessage.findMany({ where: { chatId, seq: { in: seqs } }, select: MESSAGE_SELECT, orderBy: { seq: "asc" } });
    const read = (some: typeof rows) => tenantContext.run({ orgId: ORG, orgSlug: ORG, client }, async () => {
      const caller = { id: ids.ana, orgId: ORG, settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, workspaceKey: await getWorkspaceKey(ORG) } as BuddyCaller;
      const access = await openChat(client, caller, chatId);
      asked.length = 0;
      const { messages: seen } = await viewMessages(caller, access, some);
      return { seen, questions: asked.filter((q) => q.includes("BuddyMessage`")).length };
    });
    const [alone, all] = [await read(rows.slice(0, 1)), await read(rows)];
    await client.$disconnect();
    expect(all.seen.map((m) => m.thread?.count)).toEqual([1, 1, 1, 1]);
    expect([alone.questions, all.questions]).toEqual([2, 2]);
  });
  it("threads are one level deep, and count on their first message", async () => {
    const chatId = await group("ana", ["ben"]);
    const root = await sent("ana", chatId, "Where?");
    const reply = await sent("ben", chatId, "Here", { threadSeq: root.seq });
    expect((await send("ana", chatId, "Deeper", { threadSeq: reply.seq })).body.code).toBe("BUDDY_THREAD_INVALID");
    expect((await send("ana", chatId, "On a note", { threadSeq: 1 })).body.code).toBe("BUDDY_THREAD_INVALID");
    expect((await messages("ana", chatId)).messages.map((m) => m.seq)).toEqual([1, root.seq]);
    expect((await one("ana", chatId, root.seq)).thread).toMatchObject({ count: 1 });
    const thread = (await call("ana", "get", `/chats/${chatId}/messages/${root.seq}/thread`).expect(200)).body;
    expect([thread.root.seq, thread.messages.map((m: BuddyMessageView) => m.html), thread.more]).toEqual([root.seq, ["<p>Here</p>"], false]);
    await call("ana", "get", `/chats/${chatId}/messages/${reply.seq}/thread`).expect(404);
    await call("ben", "delete", `/chats/${chatId}/messages/${reply.seq}`).expect(200);
    expect((await one("ana", chatId, root.seq)).thread).toBeNull();
  });
  it("reactions: once per person and emoji, known ones only, 20 kinds at most", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = await sent("ana", chatId, "Cake!");
    const react = (who: "ana" | "ben", emoji: string, on = true) => call(who, "put", `/chats/${chatId}/messages/${seq}/reactions`, { emoji, on });
    await Promise.all([react("ana", "🎂"), react("ana", "🎂"), react("ben", "🎂")]);
    expect((await one("ben", chatId, seq)).reactions).toEqual([{ emoji: "🎂", count: 2, mine: true }]);
    await react("ana", "nonsense").expect(422);
    const { BUDDY_REACTIONS } = await import("@timesheet/shared");
    const others = BUDDY_REACTIONS.flatMap((g) => g.emoji).filter((e) => e !== "🎂");
    for (const emoji of others.slice(0, 19)) await react("ana", emoji).expect(200);
    expect((await react("ben", others[19]).expect(409)).body.code).toBe("BUDDY_REACTIONS_FULL");
    await react("ben", others[0]).expect(200);
    await react("ben", "🎂", false).expect(200);
    expect((await call("ana", "get", `/chats/${chatId}/messages/${seq}/reactions`).expect(200)).body.reactions).toHaveLength(21);
  });
  it("blocked words and sites are refused in every text, and not repeated", async () => {
    await settings({ blockedWords: ["bluebird"], blockedSites: ["bad.example"] });
    const chatId = await group("ana", ["ben"]);
    for (const answer of [await send("ana", chatId, "A bluebird"), await send("ana", chatId, "https://www.bad.example/x"), await call("ana", "patch", `/chats/${chatId}`, { name: "Bluebird" }), await contact("ana", "cara", "INVITE", "bluebird")]) {
      expect(answer.status).toBe(422);
      expect(JSON.stringify(answer.body).toLowerCase()).not.toMatch(/bluebird|bad\.example/);
    }
  });
  it("a text that begins like a file's address opens no file", async () => {
    const chatId = await group("ana", ["ben"], { name: "/uploads/hr/payslip.pdf", description: "/uploads/hr/payslip.pdf" });
    await sent("ana", chatId, "", { html: "/uploads/hr/payslip.pdf" });
    const all = [await view("ana", chatId), await list("ana"), await messages("ana", chatId)];
    expect(JSON.stringify(all)).toContain('"/uploads/hr/payslip.pdf"');
    expect(JSON.stringify(all)).not.toMatch(/payslip\.pdf\?/);
  });
});

describe("limits", () => {
  it("messages a minute come from the settings; a repeat does not count", async () => {
    await settings({ messagesPerMinute: 10 });
    const chatId = await direct("ana", "ben");
    const first = text("0");
    await call("ana", "post", `/chats/${chatId}/messages`, first).expect(201);
    for (let i = 1; i < 10; i += 1) await sent("ana", chatId, String(i));
    const refused = await send("ana", chatId, "Too many").expect(429);
    expect(refused.body).toMatchObject({ code: "BUDDY_TOO_MANY", details: { retryAfterSeconds: expect.any(Number) } });
    await call("ana", "post", `/chats/${chatId}/messages`, first).expect(200);
    await sent("ben", chatId, "I can");
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the assertion is supertest's .expect(429)
  it("ten new groups a day", async () => {
    for (let i = 0; i < 10; i += 1) await group("ana", ["ben"]);
    await call("ana", "post", "/groups", { name: "One more", userIds: [ids.ben] }).expect(429);
  });
});

describe("the list, unread and what is only mine", () => {
  it("counts other people's messages after the read mark, and never goes back", async () => {
    const chatId = await direct("ana", "ben");
    expect((await list("ben")).chats).toEqual([]);
    expect((await list("ana")).chats).toHaveLength(1);
    for (const words of ["1", "2", "3"]) await sent("ana", chatId, words);
    expect((await list("ben")).chats[0]).toMatchObject({ unread: 3, name: "Ana Example", otherId: ids.ana, lastMessage: { text: "3" } });
    expect((await list("ana")).chats[0].unread).toBe(0);
    expect((await call("ben", "get", "/unread")).body).toEqual({ messages: 3, requests: 0 });
    expect((await call("ben", "put", `/chats/${chatId}/read`, { seq: 2 }).expect(200)).body).toEqual({ lastReadSeq: 2 });
    expect((await call("ben", "put", `/chats/${chatId}/read`, { seq: 1 }).expect(200)).body).toEqual({ lastReadSeq: 2 });
    expect((await list("ben")).chats[0].unread).toBe(1);
    expect((await messages("ana", chatId)).messages.map((m) => m.readCount)).toEqual([1, 1, 0]);
    expect((await call("ana", "get", `/chats/${chatId}/reads`)).body.reads).toContainEqual({ userId: ids.ben, lastReadSeq: 2, fromSeq: 0 });
    // Writing with unread messages leaves them unread.
    await sent("ben", chatId, "Mine");
    expect((await list("ben")).chats[0].unread).toBe(1);
    expect((await call("ben", "put", `/chats/${chatId}/read`, { seq: 999 }).expect(200)).body).toEqual({ lastReadSeq: 4 });
    await call("ben", "put", `/chats/${chatId}/mine`, { mute: "ALWAYS" }).expect(204);
    await sent("ana", chatId, "5");
    expect((await call("ben", "get", "/unread")).body.messages).toBe(0);
    expect((await list("ben")).chats[0]).toMatchObject({ unread: 1, muted: true });
  });
  it("with receipts off nobody learns who read what", async () => {
    await settings({ readReceipts: false });
    const chatId = await direct("ana", "ben");
    await sent("ana", chatId, "Read me");
    const from = await lastEvent();
    await call("ben", "put", `/chats/${chatId}/read`, { seq: 1 }).expect(200);
    expect(await events(chatId, from)).toEqual(["read ben 1"]);
    expect((await call("ana", "get", `/chats/${chatId}/reads`)).body.reads).toEqual([]);
    expect((await messages("ana", chatId)).messages[0].readCount).toBeNull();
    expect((await view("ana", chatId)).readNames).toBe(false);
  });
  it("pages through many chats, favourites first, each once", async () => {
    const people = await Promise.all(Array.from({ length: 24 }, async (_, i) => {
      const { id } = await tenant.buddyChat.create({ data: { kind: "GROUP" }, select: { id: true } });
      return [i, id] as const;
    }));
    const model = await tenant.buddyChat.findUniqueOrThrow({ where: { id: await group("ana", ["ben"]) }, select: { wrappedKey: true } });
    // Several share one time: the number decides then.
    for (const [i, id] of people) {
      await tenant.buddyChat.update({ where: { id }, data: { wrappedKey: model.wrappedKey, kind: "DIRECT", directKey: `${ids.ana}:x${i}`, createdById: ids.ana, lastMessageAt: new Date(Date.UTC(2027, 0, 1, 0, 0, Math.floor(i / 3), 123)) } });
      await tenant.buddyChatMember.create({ data: { chatId: id, userId: ids.ana, favourite: i === 0 } });
    }
    const seen: number[] = [];
    let cursor: string | null = "";
    for (let turn = 0; cursor !== null && turn < 9; turn += 1) {
      const page = await list("ana", `?limit=10${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.chats.map((c) => c.id));
      cursor = page.cursor;
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(seen[0]).toBe(people[0][1]);
    expect((await call("ana", "get", "/chats?limit=500")).status).toBe(422);
  });
  it("pages through messages in both directions, and gives the changes after a number", async () => {
    const chatId = await direct("ana", "ben");
    for (let i = 1; i <= 25; i += 1) await sent(i % 2 ? "ana" : "ben", chatId, String(i));
    const seqs = async (query: string) => {
      const p = await messages("ana", chatId, `${query}&limit=10`);
      return [p.messages[0]?.seq, p.messages.at(-1)?.seq, p.olderMore, p.newerMore];
    };
    expect([await seqs("?"), await seqs("?before=16"), await seqs("?before=6"), await seqs("?around=12"), await seqs("?after=20")]).toEqual([[16, 25, true, false], [6, 15, true, true], [1, 5, false, true], [8, 17, true, true], [21, 25, true, false]]);
    await call("ana", "patch", `/chats/${chatId}/messages/3`, { html: "<p>Three</p>" }).expect(200);
    const changes = (await call("ben", "get", `/chats/${chatId}/changes?after=24`).expect(200)).body;
    expect([changes.messages.map((m: BuddyMessageView) => m.seq), changes.changeSeq, changes.more]).toEqual([[25, 3], 26, false]);
    const some = (await call("ben", "get", `/chats/${chatId}/changes?limit=10`).expect(200)).body;
    expect([some.messages.length, some.more, some.changeSeq]).toEqual([10, true, 11]);
  });
  it("a draft is mine alone, and goes when the message is sent", async () => {
    const chatId = await direct("ana", "ben");
    await call("ana", "put", `/chats/${chatId}/draft`, { html: "<p>Maybe</p>" }).expect(204);
    expect([(await view("ana", chatId)).draft?.html, (await view("ben", chatId)).draft, (await list("ana")).chats[0].hasDraft]).toEqual(["<p>Maybe</p>", null, true]);
    await sent("ana", chatId, "Yes");
    expect((await view("ana", chatId)).draft).toBeNull();
  });
});

describe("what is kept", () => {
  it("no text, name, description, draft or note can be read in the database, in an audit row, an event or a log line", async () => {
    const logs: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args.map(String).join(" ")));
    const from = new Date();
    const chatId = await group("ana", ["ben"], { name: "Zebra name", description: "Zebra description" });
    await sent("ana", chatId, "Zebra message");
    await call("ana", "put", `/chats/${chatId}/draft`, { html: "<p>Zebra draft</p>" }).expect(204);
    await contact("ana", "cara", "INVITE", "Zebra note").expect(200);
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await call("ana", "post", `/chats/${chatId}/messages`, { clientId: "zebra", html: "Zebra" }).expect(422);
    vi.restoreAllMocks();
    const tables = await Promise.all(["BuddyChat", "BuddyChatMember", "BuddyMessage", "BuddyDraft", "BuddyContact", "BuddyEvent", "BuddyReaction", "AuditLog"].map((t) => tenant.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT * FROM \`${t}\``)));
    const raw = tables.flat().flatMap((row) => Object.values(row)).map((v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : typeof v === "object" ? JSON.stringify(v) : String(v)));
    expect(raw.length).toBeGreaterThan(50);
    expect([...raw, ...logs].filter((v) => /zebra/i.test(v))).toEqual([]);
    expect(await tenant.auditLog.count({ where: { createdAt: { gte: from }, actorId: { in: Object.values(ids) } } })).toBe(0);
  });
  it("a text moved to another message, changed, or put in another chat does not open, and the rest of the chat does", async () => {
    const [a, b] = [await direct("ana", "ben"), await direct("ana", "cara")];
    for (const words of ["One", "Two", "Three"]) await sent("ana", a, words);
    await sent("ana", b, "Elsewhere");
    const bodyOf = async (chatId: number, seq: number) => (await tenant.buddyMessage.findUniqueOrThrow({ where: { chatId_seq: { chatId, seq } }, select: { bodyEnc: true } })).bodyEnc!;
    const put = (chatId: number, seq: number, bodyEnc: Uint8Array) => tenant.buddyMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { bodyEnc: new Uint8Array(bodyEnc) }, select: { seq: true } });
    const changed = new Uint8Array(await bodyOf(a, 2));
    changed[changed.length - 1] ^= 1;
    await put(a, 1, await bodyOf(a, 3));
    await put(a, 2, changed);
    await put(b, 1, await bodyOf(a, 3));
    expect((await messages("ana", a)).messages.map((m) => [m.html, m.unreadable])).toEqual([[null, true], [null, true], ["<p>Three</p>", false]]);
    expect((await messages("cara", b)).messages[0]).toMatchObject({ html: null, unreadable: true });
  });
  it("a fault says nothing about the request", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = await sent("ana", chatId, "Hi");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // A failure whose message quotes what was being stored, as a database error does.
    vi.spyOn(await appClient(), "$transaction").mockRejectedValueOnce(new Error("Invalid value <p>Zebra</p>"));
    const answer = await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>Zebra</p>" }).expect(500);
    expect(answer.body).toEqual({ message: "Something went wrong in Buddy Chat. Try again.", code: "BUDDY_FAILED" });
    expect(errors.mock.calls.flat().map((v) => (v instanceof Error ? `${v.message} ${v.stack}` : String(v))).join(" ")).not.toContain("Zebra");
  });
});

it("tells the live stream what happened: numbers only, the time in UTC", async () => {
  const chatId = await group("ana", ["ben"]);
  const steps: [string, () => Promise<unknown>, string[]][] = [
    ["created", async () => undefined, ["added ana", "added ben", "message 1"]],
    ["draft", () => call("ana", "put", `/chats/${chatId}/draft`, { html: "x" }), ["draft ana"]],
    ["sent", () => sent("ana", chatId, "Hi"), ["message 2", "draft ana"]],
    ["edited", () => call("ana", "patch", `/chats/${chatId}/messages/2`, { html: "Hi!" }), ["change 2"]],
    ["edited to the same", () => call("ana", "patch", `/chats/${chatId}/messages/2`, { html: "Hi!" }), []],
    ["reacted", () => call("ben", "put", `/chats/${chatId}/messages/2/reactions`, { emoji: "👍", on: true }), ["change 2"]],
    ["reacted again", () => call("ben", "put", `/chats/${chatId}/messages/2/reactions`, { emoji: "👍", on: true }), []],
    ["in a thread", () => sent("ben", chatId, "Re", { threadSeq: 2 }), ["message 3", "change 2"]],
    ["read", () => call("ana", "put", `/chats/${chatId}/read`, { seq: 3 }), ["read ana 3", "receipt 3"]],
    ["muted", () => call("ana", "put", `/chats/${chatId}/mine`, { mute: "DAY" }), ["mine ana"]],
    ["renamed", () => call("ana", "patch", `/chats/${chatId}`, { name: "New" }), ["message 4", "chat"]],
    ["added", () => call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.cara] }), ["added cara", "message 5", "chat"]],
    ["role", () => call("ana", "patch", `/chats/${chatId}/members/${ids.cara}`, { role: "ADMIN" }), ["message 6", "chat"]],
    ["removed", () => call("ana", "delete", `/chats/${chatId}/members/${ids.cara}`), ["removed cara", "message 7", "chat"]],
    ["handed over", () => call("ana", "post", `/chats/${chatId}/leave`, { newOwnerId: ids.ben }), ["removed ana", "message 8", "message 9", "chat"]],
    ["deleted", () => call("ben", "delete", `/chats/${chatId}/messages/3`), ["change 3", "change 2"]]
  ];
  let from = 0n;
  for (const [name, work, expected] of steps) {
    await work();
    expect(await events(chatId, from), name).toEqual(expected);
    from = await lastEvent();
  }
  const [{ off }] = await tenant.$queryRaw<{ off: number }[]>`SELECT ABS(TIMESTAMPDIFF(SECOND, MAX(createdAt), UTC_TIMESTAMP(3))) AS off FROM \`BuddyEvent\``;
  expect(Number(off)).toBeLessThan(60);
});
