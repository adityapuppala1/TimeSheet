/** What Buddy Chat reads with ONE query for many: that it says the same as the single reads, that people and workspaces stay apart when they ask
 *  in the same moment, and that nothing about membership or blocks is kept. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, closeWorld, contact, direct, events, freshChats, group, ids, inOrg, list, openWorld, putInPlan, send, sent, settings, tenant, text, view, type Who } from "../helpers/buddy-world.js";
import { ACCESS_COLUMNS, accessIn, CHAT_SELECT, lockChat, MEMBER_SELECT } from "../../src/services/buddy/access.js";
import { catchUp } from "../../src/services/buddy/catch-up.js";
import { buddyReader } from "../../src/services/buddy/gate.js";
import { markRead } from "../../src/services/buddy/mine.js";
import { buddyTx } from "../../src/services/buddy/tx.js";
import { countUnread } from "../../src/services/buddy/unread.js";

beforeAll(openWorld);
beforeEach(freshChats);
afterAll(closeWorld);

const callerOf = (who: Who) => buddyReader({ id: ids[who], role: "EMPLOYEE" });
const rowsOf = async (who: Who, chatId: number) => ({
  chat: await tenant.buddyChat.findUnique({ where: { id: chatId }, select: CHAT_SELECT }),
  member: await tenant.buddyChatMember.findUnique({ where: { chatId_userId: { chatId, userId: ids[who] } }, select: MEMBER_SELECT })
});
/** Read, unread and mentions as one person sees them now. */
const badge = async (who: Who) => (await call(who, "get", "/unread").expect(200)).body as { messages: number; mentions?: number };

describe("a chat and one's own row in it, with one locking query", () => {
  it("are the same rows as read one by one, type for type", async () => {
    const chatId = await group("ana", ["ben", "cara"], { description: "Where we eat" });
    await sent("ana", chatId, "Hello");
    await call("ben", "put", `/chats/${chatId}/mine`, { mute: "HOUR", favourite: true });
    await call("ana", "delete", `/chats/${chatId}/members/${ids.cara}`).expect(200);
    for (const who of ["ana", "ben", "cara"] as const) {
      const access = await inOrg(async () => {
        const caller = await callerOf(who);
        return buddyTx((tx) => lockChat(tx, caller, chatId));
      });
      expect({ chat: access.chat, member: access.member }).toStrictEqual(await rowsOf(who, chatId));
      expect(access.active).toBe(who !== "cara");
    }
    expect((await rowsOf("ben", chatId)).member).toMatchObject({ favourite: true, mutedUntil: expect.any(Date) });
  });
  it("are nothing for whoever is not in it, and for a chat that does not exist", async () => {
    const chatId = await group("ana", ["ben"]);
    for (const id of [chatId, 999_999_999]) await expect(inOrg(async () => buddyTx(async (tx) => lockChat(tx, await callerOf("zed"), id)))).rejects.toMatchObject({ statusCode: 404, code: "BUDDY_NOT_FOUND" });
  });
  it("hold everybody else who changes the chat until they are let go", async () => {
    const chatId = await direct("ana", "ben");
    const order: string[] = [];
    await inOrg(async () => {
      const [ana, ben] = [await callerOf("ana"), await callerOf("ben")];
      let second: Promise<unknown> = Promise.resolve();
      await buddyTx(async (tx) => {
        await lockChat(tx, ana, chatId);
        second = buddyTx((other) => lockChat(other, ben, chatId)).then(() => order.push("ben"));
        await new Promise((resolve) => setTimeout(resolve, 200));
        order.push("ana");
      });
      await second;
    });
    expect(order).toEqual(["ana", "ben"]);
  });
  it("name every column that the single reads name", () => {
    for (const [table, select] of [["c", CHAT_SELECT], ["m", MEMBER_SELECT]] as const) for (const column of Object.keys(select)) expect(ACCESS_COLUMNS.sql).toContain(`${table}.\`${column}\` AS ${table}_${column}`);
    expect(accessIn({ c_id: 1, c_wrappedKey: null, m_userId: null })).toBeNull();
  });
});

describe("the list, with one query", () => {
  it("shows of each chat what the chat itself shows", async () => {
    const [plain, left, blocked] = [await group("ana", ["ben"], { name: "One" }), await group("ana", ["ben"], { name: "Two" }), await group("ana", ["ben", "cara"], { name: "Three" })];
    const pair = await direct("ana", "ben");
    await sent("ana", plain, "For everyone here");
    await call("ben", "put", `/chats/${plain}/draft`, { html: "<p>Not yet</p>" }).expect(204);
    await call("ben", "put", `/chats/${plain}/mine`, { mute: "HOUR", favourite: true });
    await sent("ana", left, "Before");
    await call("ana", "delete", `/chats/${left}/members/${ids.ben}`).expect(200);
    await sent("ana", left, "After");
    await sent("cara", blocked, "From cara");
    await contact("ben", "cara", "BLOCK");
    await sent("ana", pair, "Hi");
    const { chats, people } = await list("ben");
    expect(chats.map((c) => c.id)).toHaveLength(4);
    expect(chats[0].id).toBe(plain);
    for (const line of chats) {
      expect(await view("ben", line.id)).toMatchObject(line);
    }
    const by = Object.fromEntries(chats.map((c) => [c.id, c]));
    expect(by[plain]).toMatchObject({ hasDraft: true, muted: true, favourite: true, unread: 1, left: false });
    expect(by[left]).toMatchObject({ left: true, unread: 0, hasDraft: false });
    expect(by[left].lastMessage?.text ?? "").not.toBe("After");
    expect(by[blocked]).toMatchObject({ unread: 0, lastMessage: { folded: true, text: null } });
    expect(people.map((p) => p.id)).toContain(ids.ana);
  });
});

describe("people who ask in the same moment", () => {
  it("get their own numbers, their own blocks and their own mentions", async () => {
    const chatId = await group("ana", ["ben", "cara", "dev"]);
    await sent("ana", chatId, "One");
    await call("ana", "post", `/chats/${chatId}/messages`, { ...text("x"), html: `<p><span data-mention-id="${ids.ben}" data-mention-label="x">@x</span> two</p>` }).expect(201);
    await contact("dev", "ana", "BLOCK");
    const at = { chatId, after: (await rowsOf("ben", chatId)).member!.lastReadSeq };
    const found = await inOrg(async () => {
      const callers = await Promise.all((["ben", "cara", "dev", "ana"] as const).map(callerOf));
      const answers = await Promise.all(callers.map((caller) => countUnread(caller, [at])));
      return answers.map((answer) => answer.get(chatId));
    });
    expect(found).toEqual([{ unread: 2, mentions: 1 }, { unread: 2, mentions: 0 }, { unread: 0, mentions: 0 }, { unread: 0, mentions: 0 }]);
    expect(await Promise.all((["ben", "cara", "dev"] as const).map(badge))).toMatchObject([{ messages: 2, mentions: 1 }, { messages: 2 }, { messages: 0 }]);
  });
  it("a member and a stranger: only the member reads, however closely they ask", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "Between us");
    for (const path of ["", "/messages", "/reads", "/changes?after=0"]) {
      const answers = await Promise.all((["ben", "zed", "ben", "sup", "ana"] as const).map((who) => call(who, "get", `/chats/${chatId}${path}`)));
      expect(answers.map((a) => a.status)).toEqual([200, 404, 200, 404, 200]);
      expect(JSON.stringify([answers[1].body, answers[3].body])).not.toContain("Between us");
    }
  });
  it("whoever is taken out gets nothing with the next question", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "Before");
    await Promise.all([call("ben", "get", `/chats/${chatId}/reads`).expect(200), call("ana", "get", `/chats/${chatId}/reads`).expect(200)]);
    await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    const [ben, ana] = await Promise.all([call("ben", "get", `/chats/${chatId}/reads`), call("ana", "get", `/chats/${chatId}/reads`)]);
    expect([ben.status, ana.status]).toEqual([403, 200]);
    expect(ana.body.reads.map((read: { userId: string }) => read.userId)).toEqual([ids.ana]);
    // Two chats counted in one moment, each its own, and without who left.
    const other = await group("ana", ["cara", "dev"]);
    expect((await Promise.all([view("ana", chatId), view("ana", other)])).map((chat) => chat.memberCount)).toEqual([1, 3]);
  });
});

describe("the read mark, moved by one statement", () => {
  it("two windows at once: the furthest counts, and each move is told once", async () => {
    const chatId = await direct("ana", "ben");
    for (const words of ["a", "b", "c"]) await sent("ana", chatId, words);
    const answers = await Promise.all([1, 3, 2, 3].map((seq) => call("ben", "put", `/chats/${chatId}/read`, { seq })));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200]);
    expect((await rowsOf("ben", chatId)).member!.lastReadSeq).toBe(3);
    const told = (await events(chatId)).filter((e) => e.startsWith("read ben"));
    expect(told.filter((e) => e === "read ben 3")).toHaveLength(1);
    expect(new Set(told).size).toBe(told.length);
    expect((await call("ben", "put", `/chats/${chatId}/read`, { seq: 1 }).expect(200)).body).toEqual({ lastReadSeq: 3 });
  });
  it("does not move for somebody who was taken out between the question and the write", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "New");
    const before = (await rowsOf("ben", chatId)).member!.lastReadSeq;
    const result = await inOrg(async () => {
      const caller = await callerOf("ben");
      let marking: Promise<unknown> = Promise.resolve();
      // As from another server: the row is held while the mark is on its way, and by the time it is free they are out.
      await tenant.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT chatId FROM \`BuddyChatMember\` WHERE chatId = ${chatId} AND userId = ${ids.ben} FOR UPDATE`;
        marking = markRead(caller, chatId, { seq: 1 }).catch((error: unknown) => error);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await tx.buddyChatMember.updateMany({ where: { chatId, userId: ids.ben }, data: { leftAt: new Date(), toSeq: 1 } });
      });
      return marking;
    });
    expect(result).toMatchObject({ code: "BUDDY_LEFT" });
    expect((await rowsOf("ben", chatId)).member!.lastReadSeq).toBe(before);
    expect((await events(chatId)).filter((e) => e.startsWith("read ben"))).toEqual([]);
  });
});

describe("a send whose statements go out together", () => {
  it("leaves nothing behind when one of them fails: a repeat takes no number, no draft and says nothing", async () => {
    const chatId = await direct("ana", "ben");
    const body = text("Once");
    const answers = await Promise.all(Array.from({ length: 6 }, () => call("ana", "post", `/chats/${chatId}/messages`, body)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    const { chat, member } = await rowsOf("ana", chatId);
    expect(chat).toMatchObject({ lastSeq: 1, lastChangeSeq: 1 });
    expect(member).toMatchObject({ lastReadSeq: 1 });
    expect((await events(chatId)).filter((e) => !e.startsWith("added"))).toEqual(["message 1"]);
    // The connection the failed ones used is clean: what comes next is stored as usual.
    await call("ana", "put", `/chats/${chatId}/draft`, { html: "<p>Later</p>" }).expect(204);
    await Promise.all(Array.from({ length: 6 }, () => call("ana", "post", `/chats/${chatId}/messages`, body).expect(200)));
    expect((await tenant.buddyDraft.count({ where: { chatId } }))).toBe(1);
    expect((await send("ben", chatId, "Two").expect(201)).body.message.seq).toBe(2);
  });
});

describe("kept for a few seconds, and not longer than a change on this server", () => {
  it("the plan: refused with the next request after it was changed here", async () => {
    await direct("ana", "ben");
    const open = async () => (await call("ana", "post", "/chats/direct", { userId: ids.cara })).status;
    expect(await open()).toBe(200);
    await putInPlan(false);
    expect(await open()).toBe(403);
    await putInPlan(true);
    expect(await open()).toBe(200);
  });
  it("the switch is never kept, also when it was turned on another server", async () => {
    await direct("ana", "ben");
    await settings({ enabled: false });
    expect((await call("ana", "post", "/chats/direct", { userId: ids.dev })).body.code).toBe("BUDDY_OFF");
  });
});

it("catching up for a window that is gone asks nothing", async () => {
  await direct("ana", "ben");
  const answer = await inOrg(async () => {
    const caller = await callerOf("ana");
    return Promise.all([catchUp(caller, { chats: [] }, () => true), catchUp(caller, { chats: [] })]);
  });
  expect(answer[0]).toBeNull();
  expect(answer[1]).toMatchObject({ closed: [] });
});
