/** The search table (services/buddy/search/fill.ts, clean.ts, lease.ts): after any run, cut off, repeated or two at once, it holds exactly the messages. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import * as keys from "../../src/services/buddy/keys.js";
import { oldWordsGone } from "../../src/services/buddy/search/forget.js";
import { fillChat } from "../../src/services/buddy/search/fill.js";
import { rememberSwitch } from "../../src/services/buddy/switched-on.js";
import { usualWorkspaceKey } from "../../src/services/buddy/workspace-key.js";
import { buddySearchTick } from "../../src/workers/buddy-search.worker.js";
import { atFullSpeed, fill, found, tableByMessages, tableOf, withOldWordsLeft, writeMany } from "../helpers/buddy-search-world.js";
import { appClient, call, closeWorld, direct, freshChats, group, ids, inOrg, openWorld, ORG, putInPlan, sent, settings, tenant } from "../helpers/buddy-world.js";

const noHolds = () => tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
beforeAll(openWorld);
beforeEach(async () => {
  await freshChats();
  await noHolds();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await noHolds();
  await closeWorld();
});

const WORDS = ["apple", "berry", "cherry", "date", "elder", "fig", "grape", "hazel", "iris", "juniper"];
const texts = (n: number) => Array.from({ length: n }, (_, i) => `${WORDS[i % 10]} ${WORDS[(i * 7) % 10]} number${i}`);
const exact = async (chatId: number) => {
  const table = await tableOf(chatId);
  expect(table).toEqual(await tableByMessages(chatId));
  expect(Object.keys(table).length).toBeGreaterThan(0);
};
const marks = (chatId: number) => tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId }, select: { lastSeq: true, lastChangeSeq: true, indexedSeq: true, indexedChangeSeq: true, cleanedChangeSeq: true, indexingUntil: true } });
const night = () => inOrg(() => runBuddyNight(ORG));

describe("filling", () => {
  it("holds every message once, over blocks and chats, and a repeated run changes nothing", async () => {
    const [team, pair] = [await group("ana", ["ben"]), await direct("ana", "ben")];
    await writeMany(team, ids.ana, texts(1_300));
    await sent("ana", pair, "apple pie");
    expect(await fill()).toEqual({ indexed: 1_301, finished: true });
    for (const chatId of [team, pair]) await exact(chatId);
    expect(await marks(team)).toMatchObject({ indexedSeq: 1_301, indexingUntil: null });
    expect(await fill()).toEqual({ indexed: 0, finished: true });
    // From the beginning once more, over the table that is there.
    await tenant.buddyChat.updateMany({ data: { indexedSeq: 0 } });
    expect((await fill()).indexed).toBe(1_301);
    await exact(team);
  });
  it("cut off anywhere, the next run goes on and nothing is missing or twice", async () => {
    const chatId = await group("ana", ["ben"]);
    await writeMany(chatId, ids.ana, texts(700));
    const client = await appClient();
    const real = client.$transaction.bind(client);
    // Before a transaction, and once after it was stored.
    for (const { at, stored } of [{ at: 2, stored: false }, { at: 1, stored: false }, { at: 3, stored: true }]) {
      let steps = 0;
      const stopped = () => Promise.reject(new Error("The server stopped."));
      vi.spyOn(client, "$transaction").mockImplementation(((...args: Parameters<typeof real>) => {
        steps += 1;
        if (steps !== at) return real(...args);
        return stored ? real(...args).then(stopped) : stopped();
      }) as never);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect((await fill()).finished).toBe(false);
      vi.restoreAllMocks();
    }
    expect((await marks(chatId)).indexedSeq).toBeLessThan(701);
    expect((await fill()).finished).toBe(true);
    await exact(chatId);
  });
  it("out of time it stops, and the next run goes on", async () => {
    const chatId = await group("ana", ["ben"]);
    await writeMany(chatId, ids.ana, texts(600));
    let asked = 0;
    expect(await fill({ rest: atFullSpeed.rest, over: () => ++asked > 2 })).toMatchObject({ finished: false });
    const { indexedSeq } = await marks(chatId);
    expect(indexedSeq).toBeGreaterThan(0);
    expect(indexedSeq).toBeLessThan(601);
    await fill();
    await exact(chatId);
  });
  it("several servers at once, with people writing and editing, share the chats and leave the same table", async () => {
    const chats = [await group("ana", ["ben"]), await group("ana", ["ben"]), await group("ana", ["ben"])];
    for (const chatId of chats) await writeMany(chatId, ids.ana, texts(500));
    const writing = (async () => {
      for (let i = 0; i < 12; i++) {
        const { seq } = await sent("ben", chats[i % 3], `during ${i}`);
        await call("ben", "patch", `/chats/${chats[i % 3]}/messages/${seq}`, { html: `<p>changed ${i}</p>` }).expect(200);
      }
    })();
    const runs = await Promise.all([fill(), fill(), fill(), fill()]);
    await writing;
    // Two are never at the same chat: nothing is read twice, but for the texts that were edited.
    expect(runs.reduce((sum, r) => sum + r.indexed, 0)).toBeLessThan(1_500 + 50);
    // An edit takes its old words out after the answer and has the chat's turn meanwhile; the filling leaves that chat to the next run.
    await oldWordsGone();
    expect(await fill()).toMatchObject({ finished: true });
    for (const chatId of chats) {
      const [table, wanted] = [await tableOf(chatId), await tableByMessages(chatId)];
      for (const [code, seqs] of Object.entries(wanted)) expect(table[code]).toEqual(expect.arrayContaining(seqs));
    }
    // Old words of the edited ones go at night.
    await night();
    for (const chatId of chats) await exact(chatId);
  });
  it("a turn that nobody ended is over after a while; before that the chat is left alone", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "apple");
    await tenant.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = UTC_TIMESTAMP(3) + INTERVAL 30 SECOND WHERE id = ${chatId}`;
    expect(await fill()).toEqual({ indexed: 0, finished: true });
    expect(await tenant.buddySearchWord.count()).toBe(0);
    // The search reads it meanwhile.
    expect(await found("ben", "apple")).toEqual(["apple"]);
    await tenant.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ${chatId}`;
    await fill();
    await exact(chatId);
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the assertions are in exact()
  it("two servers that both think it is their turn do no harm", async () => {
    const chatId = await group("ana", ["ben"]);
    await writeMany(chatId, ids.ana, texts(400));
    // The turn is taken away again and again while the others work.
    const steal = async () => void (await tenant.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = NULL WHERE id = ${chatId}`);
    await Promise.all(Array.from({ length: 3 }, () => fill({ rest: steal, over: () => false })));
    await fill();
    await exact(chatId);
  });
  it("one damaged message is left out and stops nothing", async () => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "broken");
    await sent("ana", chatId, "whole");
    await tenant.buddyMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { bodyEnc: new Uint8Array(Buffer.from("rubbish")) }, select: { seq: true } });
    expect(await fill()).toMatchObject({ finished: true });
    expect(await found("ana", "whole")).toEqual(["whole"]);
  });
});

describe("taking out", () => {
  it("old words of an edited and of a deleted message go at once, without the night, and nothing else goes", async () => {
    const chatId = await group("ana", ["ben"]);
    const [edited, deleted] = [await sent("ana", chatId, "apple before"), await sent("ana", chatId, "apple gone")];
    await sent("ana", chatId, "apple stays");
    await fill();
    const { cleanedChangeSeq } = await marks(chatId);
    await call("ana", "patch", `/chats/${chatId}/messages/${edited.seq}`, { html: "<p>apple after</p>" }).expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${deleted.seq}`).expect(200);
    await oldWordsGone();
    const [table, wanted] = [await tableOf(chatId), await tableByMessages(chatId)];
    // The new words come with the next filling. Nothing of the old ones is left.
    for (const [code, seqs] of Object.entries(table)) expect(wanted[code]).toEqual(expect.arrayContaining(seqs));
    // The night has not looked yet, and still will.
    expect((await marks(chatId)).cleanedChangeSeq).toBe(cleanedChangeSeq);
    await fill();
    await exact(chatId);
  });
  it("while another server fills the chat they wait for the night", async () => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "apple gone");
    await sent("ana", chatId, "apple stays");
    await fill();
    const before = await tableOf(chatId);
    await tenant.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = UTC_TIMESTAMP(3) + INTERVAL 60 SECOND WHERE id = ${chatId}`;
    await call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200);
    await oldWordsGone();
    expect(await tableOf(chatId)).toEqual(before);
    await tenant.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = NULL WHERE id = ${chatId}`;
    await night();
    await exact(chatId);
  });
  it("old words of edited texts and deleted messages go at night, and only those", async () => {
    const chatId = await group("ana", ["ben"]);
    const [edited, deleted] = [await sent("ana", chatId, "apple before"), await sent("ana", chatId, "apple gone")];
    await sent("ana", chatId, "apple stays");
    await fill();
    await withOldWordsLeft(chatId, async () => {
      await call("ana", "patch", `/chats/${chatId}/messages/${edited.seq}`, { html: "<p>apple after</p>" }).expect(200);
      await call("ana", "delete", `/chats/${chatId}/messages/${deleted.seq}`).expect(200);
    });
    expect(await tableOf(chatId)).not.toEqual(await tableByMessages(chatId));
    // Also when the night comes before the new words were added.
    await night();
    await fill();
    await exact(chatId);
    expect((await marks(chatId)).cleanedChangeSeq).toBeGreaterThan(0);
  });
  it("what retention deletes goes with it, while filling goes on at the same time", async () => {
    await settings({ retentionDays: 30 });
    const chatId = await group("ana", ["ben"]);
    const first = await writeMany(chatId, ids.ana, texts(900));
    await tenant.buddyMessage.updateMany({ where: { chatId, seq: { lt: first + 500 } }, data: { sentAt: new Date(Date.now() - 40 * 86_400_000) } });
    await Promise.all([fill(), night(), fill()]);
    await fill();
    await night();
    await exact(chatId);
    expect(await tenant.buddyMessage.count({ where: { chatId } })).toBe(400);
  });
  it("they go at night also while Buddy Chat is off or not in the plan, but not where a chat is held", async () => {
    const [off, held] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    for (const chatId of [off, held]) {
      const { seq } = await sent("ana", chatId, "apple gone");
      await sent("ana", chatId, "apple stays");
      await fill();
      await withOldWordsLeft(chatId, () => call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200));
    }
    await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.cara, status: "HELD", exitDay: new Date(), nextDueOn: new Date() }, select: { id: true } });
    const before = await tableOf(held);
    await settings({ enabled: false });
    await night();
    await exact(off);
    expect(await tableOf(held)).toEqual(before);
    await noHolds();
    await settings();
    await putInPlan(false);
    await night();
    await exact(held);
  });
  it("a chat on legal hold keeps its table until the hold is over", async () => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "apple before");
    await fill();
    await withOldWordsLeft(chatId, () => call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>pear</p>" }).expect(200));
    await fill();
    await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.ben, status: "HELD", exitDay: new Date(), nextDueOn: new Date() }, select: { id: true } });
    const before = await tableOf(chatId);
    await night();
    expect(await tableOf(chatId)).toEqual(before);
    await noHolds();
    await night();
    await exact(chatId);
  });
});

describe("a kind of chat the server may not read", () => {
  it("is not filled, with a key and without, and the other chats are", async () => {
    const [closed, team] = [await group("ana", ["ben"]), await group("ana", ["ben"])];
    for (const chatId of [closed, team]) await sent("ana", chatId, "apple pie");
    await tenant.buddyChat.update({ where: { id: closed }, data: { kind: "PRIVATE" }, select: { id: true } });
    expect(await fill()).toEqual({ indexed: 1, finished: true });
    expect(await tenant.buddySearchWord.count({ where: { chatId: closed } })).toBe(0);
    await exact(team);
    // Asked for this one chat, past the list of chats with something new.
    const before = await marks(closed);
    expect(await inOrg(async () => fillChat({ orgId: ORG, workspaceKey: (await usualWorkspaceKey(ORG))! }, closed, atFullSpeed))).toEqual({ indexed: 0, finished: true });
    await tenant.buddyChat.update({ where: { id: closed }, data: { wrappedKey: null }, select: { id: true } });
    await sent("ana", team, "berry pie");
    expect(await fill()).toEqual({ indexed: 1, finished: true });
    expect(await tenant.buddySearchWord.count({ where: { chatId: closed } })).toBe(0);
    expect(await marks(closed)).toEqual(before);
  });
  it("is cleaned at night without opening a text: every word of what was deleted or edited goes, and the mark moves", async () => {
    const [closed, team] = [await group("ana", ["ben"]), await group("ana", ["ben"])];
    for (const chatId of [closed, team]) await writeMany(chatId, ids.ana, ["apple pie", "berry pie", "cherry pie"]);
    await fill();
    const { lastSeq } = await marks(closed);
    await tenant.buddyChat.update({ where: { id: closed }, data: { kind: "PRIVATE" }, select: { id: true } });
    const opened = vi.spyOn(keys, "chatSearchCipher");
    for (const chatId of [closed, team]) {
      await call("ana", "delete", `/chats/${chatId}/messages/${lastSeq}`).expect(200);
      await call("ana", "patch", `/chats/${chatId}/messages/${lastSeq - 1}`, { html: "<p>date pie</p>" }).expect(200);
    }
    await oldWordsGone();
    const leads = async () => [...new Set(Object.values(await tableOf(closed)).flat())];
    expect(await leads()).toContain(lastSeq);
    await night();
    expect(await leads()).toEqual([lastSeq - 2]);
    expect(opened.mock.calls.map(([, chat]) => chat.id)).not.toContain(closed);
    expect(opened.mock.calls.map(([, chat]) => chat.id)).toContain(team);
    expect((await marks(closed)).cleanedChangeSeq).toBe((await marks(closed)).lastChangeSeq);
    // The other chat keeps the words that are still there.
    await fill();
    await exact(team);
  });
});

describe("where Buddy Chat is off", () => {
  it("the worker asks nothing of any database, and a workspace that was switched off is not filled", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "apple");
    const client = await appClient();
    rememberSwitch(ORG, false);
    const asked = [vi.spyOn(client, "$queryRaw"), vi.spyOn(client, "$executeRaw"), vi.spyOn(client.buddyChatSettings, "findUnique")];
    await buddySearchTick();
    for (const spy of asked) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    await settings({ enabled: false });
    expect(await fill()).toEqual({ indexed: 0, finished: true });
    expect(await tenant.buddySearchWord.count()).toBe(0);
    await settings();
    rememberSwitch(ORG, true);
    await buddySearchTick();
    expect(await tenant.buddySearchWord.count()).toBeGreaterThan(0);
  });
});
