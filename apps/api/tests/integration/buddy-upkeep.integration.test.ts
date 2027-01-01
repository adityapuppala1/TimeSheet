/** Old messages, legal hold, missing owners, and a person's own data (services/buddy/retention.ts, owners.ts, subject-record.ts). */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddyMessageView } from "@timesheet/shared";
import { holdDay } from "../../src/services/buddy/hold.js";
import { buddyHealth } from "../../src/services/buddy/live/health.js";
import { clearOldMessages, runBuddyNight } from "../../src/services/buddy/retention.js";
import { buddyEraseItems, buddyForExport, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { buddySearchPosition, buddySearchSeqs } from "../../src/utils/buddy-crypto.js";
import { appClient, call, closeWorld, contact, direct, events, freshChats, group, ids, inOrg, lastEvent, messages, openWorld, ORG, send, sent, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";

beforeAll(openWorld);
beforeEach(async () => {
  await freshChats();
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
  await closeWorld();
});

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
/** Makes everything up to this message that old. */
const age = (chatId: number, upTo: number, days: number) => tenant.buddyMessage.updateMany({ where: { chatId, seq: { lte: upTo } }, data: { sentAt: ago(days) } });
const night = () => inOrg(() => runBuddyNight(ORG));
const seqs = async (chatId: number) => (await tenant.buddyMessage.findMany({ where: { chatId }, orderBy: { seq: "asc" }, select: { seq: true } })).map((m) => m.seq);
const hold = (who: Who, holdUntil: Date | null = null) => tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids[who], status: "HELD", exitDay: ago(10), nextDueOn: ago(-300), holdUntil }, select: { id: true } });
const systemNotes = (list: BuddyMessageView[]) => list.flatMap((m) => (m.system ? [m.system] : []));

describe("old messages", () => {
  it("go with their reactions, saves, drafts and search entries; everything newer stays", async () => {
    await settings({ retentionDays: 30 });
    const chatId = await group("ana", ["ben"]);
    const old = await sent("ana", chatId, "Old");
    const young = await sent("ana", chatId, "Young");
    for (const { seq } of [old, young]) {
      await call("ben", "put", `/chats/${chatId}/messages/${seq}/reactions`, { emoji: "👍", on: true }).expect(200);
      await tenant.buddySaved.create({ data: { userId: ids.ben, chatId, seq }, select: { seq: true } });
    }
    await call("ana", "put", `/chats/${chatId}/draft`, { html: "<p>Forgotten</p>" }).expect(204);
    await call("ben", "put", `/chats/${chatId}/draft`, { html: "<p>Recent</p>" }).expect(204);
    await tenant.$executeRaw`UPDATE \`BuddyDraft\` SET updatedAt = ${ago(31)} WHERE userId = ${ids.ana}`;
    const [both, onlyOld] = [Buffer.from("bothboth"), Buffer.from("onlyold1")];
    await tenant.buddySearchWord.createMany({
      data: [
        { chatId, block: 0, code: both, positions: new Uint8Array(Buffer.concat([old.seq, young.seq].map((s) => buddySearchPosition(s).position))) },
        { chatId, block: 0, code: onlyOld, positions: new Uint8Array(buddySearchPosition(old.seq).position) }
      ]
    });
    await age(chatId, old.seq, 31);
    await tenant.buddyMessage.updateMany({ where: { chatId, seq: young.seq }, data: { sentAt: ago(29) } });

    expect(await night()).toMatchObject({ ok: true, unfinished: false, messagesDeleted: 2, chatsHeld: 0 });
    expect(await seqs(chatId)).toEqual([young.seq]);
    for (const table of ["buddyReaction", "buddySaved"] as const) expect((await (tenant[table] as typeof tenant.buddySaved).findMany({ where: { chatId } })).map((r) => r.seq)).toEqual([young.seq]);
    expect((await tenant.buddyDraft.findMany({ select: { userId: true } })).map((d) => d.userId)).toEqual([ids.ben]);
    const words = await tenant.buddySearchWord.findMany({ where: { chatId } });
    expect(words.map((w) => [Buffer.from(w.code).toString(), buddySearchSeqs(0, w.positions)])).toEqual([["bothboth", [young.seq]]]);
    // The chat goes on as before.
    expect((await messages("ben", chatId)).messages.map((m) => m.seq)).toEqual([young.seq]);
    expect((await view("ben", chatId)).lastMessage?.seq).toBe(young.seq);
    expect((await sent("ben", chatId, "Next")).seq).toBe(young.seq + 1);
    expect(buddyHealth(ORG).nightly).toMatchObject({ ok: true, messagesDeleted: 2 });
    expect(await night()).toMatchObject({ messagesDeleted: 0 });
  });

  it("whole blocks of the search table go, in more than one step", async () => {
    await settings({ retentionDays: 30 });
    const chatId = await group("ana", ["ben"]);
    // Numbers as in a chat that has been running for long.
    await tenant.buddyMessage.updateMany({ where: { chatId }, data: { seq: 2_100, sentAt: ago(1) } });
    await tenant.buddyChat.update({ where: { id: chatId }, data: { lastSeq: 2_100 }, select: { id: true } });
    await tenant.buddyMessage.create({ data: { chatId, seq: 2_060, id: randomUUID(), clientId: randomUUID(), sentAt: ago(40) }, select: { seq: true } });
    const code = (i: number) => Buffer.from(String(i).padStart(8, "0"));
    const rows = (block: number, n: number, places: number[]) => Array.from({ length: n }, (_, i) => ({ chatId, block, code: code(i), positions: new Uint8Array(Buffer.concat(places.map((p) => buddySearchPosition(p).position))) }));
    await tenant.buddySearchWord.createMany({ data: [...rows(0, 600, [3]), ...rows(1, 10, [3]), ...rows(2, 600, [2_060, 2_100])] });
    await night();
    const left = await tenant.buddySearchWord.findMany({ where: { chatId } });
    expect(left).toHaveLength(600);
    expect(left.every((w) => w.block === 2 && buddySearchSeqs(2, w.positions).join() === "2100")).toBe(true);
  });

  it("a reply whose first message is gone can still be read, and a quote says that it is gone", async () => {
    await settings({ retentionDays: 30 });
    const chatId = await group("ana", ["ben"]);
    const root = await sent("ana", chatId, "Root");
    const reply = await sent("ben", chatId, "Reply", { threadSeq: root.seq });
    const quote = await sent("ben", chatId, "Quote", { replyToSeq: root.seq });
    await age(chatId, root.seq, 31);
    await night();
    const { messages: list } = await messages("ana", chatId);
    expect(list.map((m) => [m.seq, m.threadSeq, m.reply?.gone ?? null])).toEqual([[reply.seq, null, null], [quote.seq, null, true]]);
  });

  it("stay when they are kept forever, and while Buddy Chat is off no message, draft or event is touched", async () => {
    const chatId = await group("ana", ["ben"]);
    await age(chatId, 1, 4_000);
    await settings({ retentionDays: null });
    expect(await night()).toMatchObject({ messagesDeleted: 0 });
    await settings({ retentionDays: 30, enabled: false });
    const client = await appClient();
    const before = await lastEvent();
    expect(await night()).toBeNull();
    expect(await seqs(chatId)).toEqual([1]);
    expect(await lastEvent()).toBe(before);
    // Where nobody ever had a chat, nothing is even looked for.
    await freshChats();
    await settings({ retentionDays: 30, enabled: false });
    const asked = [vi.spyOn(client, "$queryRaw"), vi.spyOn(client, "$executeRaw"), vi.spyOn(client, "$transaction")];
    expect(await night()).toBeNull();
    for (const spy of asked) expect(spy).not.toHaveBeenCalled();
  });

  it("are kept while somebody who is or was in the chat is on legal hold, and go when it ends", async () => {
    await settings({ retentionDays: 30 });
    const [held, former, free] = [await group("ana", ["ben"]), await group("ana", ["ben", "cara"]), await group("ana", ["cara"])];
    await call("ana", "delete", `/chats/${former}/members/${ids.ben}`).expect(200);
    for (const chatId of [held, former, free]) await age(chatId, 50, 31);
    await call("ana", "put", `/chats/${held}/draft`, { html: "<p>Kept too</p>" }).expect(204);
    await tenant.$executeRaw`UPDATE \`BuddyDraft\` SET updatedAt = ${ago(31)}`;
    const { id } = await hold("ben");
    expect(await night()).toMatchObject({ chatsHeld: 2 });
    expect([(await seqs(held)).length > 0, (await seqs(former)).length > 0, (await seqs(free)).length]).toEqual([true, true, 0]);
    expect(await tenant.buddyDraft.count()).toBe(1);
    // A hold with a last day counts on that day and not after it.
    await tenant.hrRetentionCase.update({ where: { id }, data: { holdUntil: new Date(`${holdDay()}T00:00:00Z`) } });
    expect(await night()).toMatchObject({ chatsHeld: 2, messagesDeleted: 0 });
    await tenant.hrRetentionCase.update({ where: { id }, data: { holdUntil: ago(2) } });
    expect(await night()).toMatchObject({ chatsHeld: 0 });
    expect([await seqs(held), await seqs(former), await tenant.buddyDraft.count()]).toEqual([[], [], 0]);
  });

  /** 700 old messages: three steps. */
  async function longChat(): Promise<number> {
    const chatId = await group("ana", ["ben"]);
    await tenant.buddyMessage.createMany({ data: Array.from({ length: 700 }, (_, i) => ({ chatId, seq: i + 2, id: randomUUID(), clientId: randomUUID(), senderId: ids.ana, sentAt: ago(40) })) });
    await tenant.buddyChat.update({ where: { id: chatId }, data: { lastSeq: 701, lastChangeSeq: 701 }, select: { id: true } });
    await age(chatId, 1, 40);
    return chatId;
  }

  it("a job that is interrupted goes on the next time, and one that is out of time says so", async () => {
    const chatId = await longChat();
    const client = await appClient();
    const real = client.$transaction.bind(client);
    let steps = 0;
    vi.spyOn(client, "$transaction").mockImplementation(((...args: Parameters<typeof real>) => {
      steps += 1;
      // Two for the search table, then the messages.
      return steps === 4 ? Promise.reject(new Error("The server stopped.")) : real(...args);
    }) as never);
    await expect(inOrg(() => clearOldMessages(30))).rejects.toThrow("The server stopped.");
    vi.restoreAllMocks();
    expect((await seqs(chatId))[0]).toBe(301);
    expect(await inOrg(() => clearOldMessages(30, new Date(), -1))).toMatchObject({ unfinished: true, messagesDeleted: 0 });
    expect(await inOrg(() => clearOldMessages(30))).toEqual({ messagesDeleted: 401, chatsHeld: 0, unfinished: false });
    expect(await seqs(chatId)).toEqual([]);
  });

  it("a hold that is set while the job works on a chat stops it there", async () => {
    const chatId = await longChat();
    const client = await appClient();
    const real = client.$transaction.bind(client);
    let steps = 0;
    vi.spyOn(client, "$transaction").mockImplementation((async (...args: Parameters<typeof real>) => {
      steps += 1;
      if (steps === 4) await hold("ben");
      return real(...args);
    }) as never);
    await inOrg(() => clearOldMessages(30));
    expect((await seqs(chatId))[0]).toBe(301);
  });

  it("two jobs at once, with people writing, do no harm", async () => {
    const chatId = await longChat();
    const [a, b, ...written] = await Promise.all([inOrg(() => clearOldMessages(30)), inOrg(() => clearOldMessages(30)), ...Array.from({ length: 5 }, (_, i) => sent("ben", chatId, `During ${i}`))]);
    expect(a.messagesDeleted + b.messagesDeleted).toBe(701);
    expect(await seqs(chatId)).toEqual(written.map((m) => m.seq).sort((x, y) => x - y));
  });
});

describe("a group without an owner who can use it", () => {
  const roles = async (chatId: number) => Object.fromEntries((await tenant.buddyChatMember.findMany({ where: { chatId, leftAt: null } })).map((m) => [Object.keys(ids).find((k) => ids[k as Who] === m.userId), m.role]));
  const joined = (chatId: number, who: Who, days: number) => tenant.buddyChatMember.update({ where: { chatId_userId: { chatId, userId: ids[who] } }, data: { joinedAt: ago(days) }, select: { userId: true } });

  it("gets the admin who has been in it longest, with a line that says so", async () => {
    const chatId = await group("ana", ["ben", "cara", "dev", "zed"]);
    for (const who of ["cara", "dev"] as const) await call("ana", "patch", `/chats/${chatId}/members/${ids[who]}`, { role: "ADMIN" }).expect(200);
    await joined(chatId, "ben", 90);
    await joined(chatId, "cara", 20);
    await joined(chatId, "dev", 50);
    const before = await lastEvent();
    await setStatus("ana", "INACTIVE");
    expect(await night()).toMatchObject({ ownersChosen: 1 });
    expect(await roles(chatId)).toEqual({ ana: "OWNER", ben: "MEMBER", cara: "ADMIN", dev: "OWNER", zed: "MEMBER" });
    const page = await messages("ben", chatId);
    expect(systemNotes(page.messages).at(-1)).toEqual({ event: "NEW_OWNER", userIds: [ids.dev] });
    expect(page.people.map((p) => p.id)).toContain(ids.dev);
    expect(await events(chatId, before)).toEqual([`message ${page.messages.at(-1)!.seq}`, "chat"]);
    expect(await night()).toMatchObject({ ownersChosen: 0 });
    // They can really run the group.
    await call("dev", "patch", `/chats/${chatId}`, { archived: true }).expect(200);
  });

  it("else the member who has, of those who can use Buddy Chat; with nobody left it stays as it is", async () => {
    const chatId = await group("ana", ["ben", "cara", "dev"]);
    await joined(chatId, "ben", 90);
    await joined(chatId, "cara", 50);
    await setAccount("ben", "EXTERNAL");
    await setAccount("ana", "EXTERNAL");
    await night();
    expect(await roles(chatId)).toMatchObject({ ben: "MEMBER", cara: "OWNER" });
    for (const who of ["cara", "dev"] as const) await setStatus(who, "INACTIVE");
    expect(await night()).toMatchObject({ ok: true, ownersChosen: 0 });
  });

  it.each([
    ["deactivated", { status: "INACTIVE" as const }],
    ["no longer an Employee", { accountType: "EXTERNAL" as const }]
  ])("is not left waiting for the night when the owner is %s on this server", async (_name, data) => {
    const [chatId, other] = [await group("ana", ["ben"]), await group("ben", ["ana"])];
    await (await appClient()).user.update({ where: { id: ids.ana }, data, select: { id: true } });
    await vi.waitFor(async () => expect(await roles(chatId)).toMatchObject({ ben: "OWNER" }), { timeout: 5_000, interval: 100 });
    expect(await roles(other)).toEqual({ ana: "MEMBER", ben: "OWNER" });
  });

  it("another change of an account chooses nobody", async () => {
    const chatId = await group("ana", ["ben"]);
    const client = await appClient();
    await client.user.update({ where: { id: ids.ana }, data: { status: "ACTIVE" }, select: { id: true } });
    const tx = vi.spyOn(client, "$transaction");
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(tx).not.toHaveBeenCalled();
    expect(await roles(chatId)).toMatchObject({ ana: "OWNER" });
  });
});

describe("a person's own data", () => {
  it("the file of the person holds what they wrote and nothing of anybody else; the one HR prepares holds none", async () => {
    const [team, pair] = [await group("ana", ["ben"], { name: "Secret name" }), await direct("ben", "ana")];
    await sent("ana", team, "Mine in the group");
    await sent("ben", team, "Not mine");
    const gone = await sent("ana", pair, "Taken back");
    await call("ana", "delete", `/chats/${pair}/messages/${gone.seq}`).expect(200);
    await call("ana", "put", `/chats/${pair}/draft`, { html: "<p>Half a thought</p>" }).expect(204);
    await call("ana", "post", `/chats/${team}/leave`, { newOwnerId: ids.ben }).expect(200);
    const file = await inOrg(() => buddyForExport("self", ids.ana));
    expect(file.note).toBeNull();
    expect(file.rows.map((r) => [r.chat, r.kind, r.text])).toEqual([[`Group ${team}`, "Message", "Mine in the group"], [`Chat with one person ${pair}`, "Draft, not sent", "Half a thought"], [null, "Rules accepted", "The rules of Buddy Chat, version 1"]]);
    expect(JSON.stringify(file)).not.toMatch(/Not mine|Secret name|Ben/);
    const hr = await inOrg(() => buddyForExport("hr", ids.ana));
    expect(hr.rows).toEqual([]);
    expect(hr.note).toContain("never included");
    await tenant.buddyRulesAccepted.deleteMany({ where: { userId: ids.zed } });
    expect(await inOrg(() => buddyForExport("self", ids.zed))).toEqual({ rows: [], note: null });
  });

  it("erasing empties their messages and leaves everybody else's", async () => {
    const [team, pair] = [await group("ana", ["ben"]), await direct("ana", "ben")];
    const [mine, theirs] = [await sent("ana", team, "Mine"), await sent("ben", team, "Theirs")];
    await sent("ana", pair, "Also mine");
    await call("ben", "put", `/chats/${team}/messages/${mine.seq}/reactions`, { emoji: "👍", on: true }).expect(200);
    await call("ana", "put", `/chats/${team}/messages/${theirs.seq}/reactions`, { emoji: "👍", on: true }).expect(200);
    await call("ben", "put", `/chats/${team}/messages/${theirs.seq}/reactions`, { emoji: "🎉", on: true }).expect(200);
    await call("ana", "put", `/chats/${team}/draft`, { html: "<p>Draft</p>" }).expect(204);
    await contact("ana", "ben", "INVITE", "Hello").expect(200);
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ana))).toEqual(["all"]);
    await tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ana, new Date()));
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ana))).toEqual([]);
    const page = (await messages("ben", team)).messages;
    expect(page.find((m) => m.seq === mine.seq)).toMatchObject({ html: null, reactions: [], deleted: { byId: null } });
    expect(page.find((m) => m.seq === theirs.seq)).toMatchObject({ html: "<p>Theirs</p>", reactions: [{ emoji: "🎉", count: 1, mine: true }] });
    expect(await tenant.buddyMessage.count({ where: { senderId: ids.ana, bodyEnc: { not: null } } })).toBe(0);
    expect([await tenant.buddyDraft.count(), await tenant.buddyContact.count()]).toEqual([0, 0]);
    expect((await send("ben", team, "Goes on")).status).toBe(201);
  });
});
