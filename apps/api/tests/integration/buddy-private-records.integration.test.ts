/**
 * Private chat, records (services/buddy/private/records.ts, after-restore.ts, services/buddy/hold.ts): how long entries are kept, legal hold, "Download my data", erasing a person, and
 * the command for after a restore. Section 9 of the plan.
 */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAfterRestore, noteRestore, restoredUntil } from "../../src/services/buddy/private/after-restore.js";
import { clearOldEntries } from "../../src/services/buddy/private/records.js";
import { runPrivateNight } from "../../src/services/buddy/private/upkeep.js";
import { buddyEraseItems, buddyForExport, BUDDY_EXPORT_HR_NOTE, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { HR_TX_OPTIONS } from "../../src/services/hr-change/hr-change.service.js";
import { eraseHrSubjectTx, planHrErase } from "../../src/services/hr-retention/anonymiser.js";
import { appClient, contact, ids, inOrg, lastEvent, ORG, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { ask, begin, claim, closePrivateWorld, freshPrivate, inbox, join, message, openChat, openPrivateWorld, post, said, sendTo, setUp, signIn, type Here } from "../helpers/private-world.js";

const API = path.resolve(import.meta.dirname, "..", "..");
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const cases = () => ({ subjectUserId: { in: Object.values(ids) } });

beforeAll(openPrivateWorld, 120_000);
beforeEach(async () => {
  await freshPrivate();
  await tenant.hrRetentionCase.deleteMany({ where: cases() });
});
afterAll(async () => {
  await tenant.hrRetentionCase.deleteMany({ where: cases() });
  await closePrivateWorld();
});

const night = (now?: Date) => inOrg(() => runPrivateNight(now));
const hold = (who: Who, holdUntil: Date | null = null) =>
  tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids[who], status: "HELD", holdUntil, exitDay: ago(10), nextDueOn: ago(-300) }, select: { id: true } });
const endHold = (id: string) => tenant.hrRetentionCase.update({ where: { id }, data: { status: "OPEN" }, select: { id: true } });
const entries = (chatId: number) => tenant.buddyPrivateMessage.findMany({ where: { chatId }, orderBy: { seq: "asc" } });
const aged = (chatId: number, seq: number, days: number) => tenant.buddyPrivateMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { sentAt: ago(days) }, select: { seq: true } });
/** Entries of the past, without going through the server for each. */
async function past(chatId: number, who: Who, count: number, days: number, from = 1) {
  const rows = Array.from({ length: count }, (_, n) => ({ chatId, seq: from + n, id: randomUUID(), senderId: ids[who], senderDeviceId: randomUUID(), commitment: new Uint8Array(randomBytes(32)), sentAt: ago(days) }));
  for (let n = 0; n < rows.length; n += 2000) await tenant.buddyPrivateMessage.createMany({ data: rows.slice(n, n + 2000) });
  await tenant.buddyPrivateChat.update({ where: { id: chatId }, data: { lastSeq: from + count - 1 }, select: { id: true } });
}
/** ana and ben, one device each, and their chat. */
async function pair() {
  const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
  return { ana, ben, chatId: await openChat(ana, "ben") };
}
const kept = async (chatId: number) => (await entries(chatId)).filter((row) => row.removedAt === null).map((row) => row.seq);

describe("keeping", () => {
  it("an entry older than the workspace keeps messages becomes a mark, its copies go, and every device hears of it", async () => {
    const { ana, ben, chatId } = await pair();
    const [old, young] = [await sendTo(ana, chatId, [ben]), await sendTo(ben, chatId, [ana])];
    await aged(chatId, old.seq, 365.01);
    await aged(chatId, young.seq, 364.9);
    expect(await night()).toEqual({ copies: 0, devices: 0, keyNames: 0, entries: 1 });
    const [mark, whole] = await entries(chatId);
    expect(mark).toEqual({ chatId, seq: 1, id: old.id, senderId: null, senderDeviceId: null, commitment: null, sentAt: mark.removedAt, removedAt: expect.any(Date) });
    expect(Date.now() - mark.removedAt!.getTime()).toBeLessThan(60_000);
    expect(whole).toMatchObject({ senderId: ids.ben, removedAt: null });
    expect(await tenant.buddyPrivateItem.findMany({ select: { seq: true } })).toEqual([{ seq: 2 }]);
    for (const at of [ana, ben]) expect((await inbox(at)).removed).toEqual([{ chatId, messageId: old.id }]);
    expect(await night()).toMatchObject({ entries: 0 });
    // Nobody else hears of anything.
    expect((await inbox(await setUp(await signIn("cara")))).removed).toEqual([]);
  });
  it("the time in the list is never that of an entry that went: the newest that is left, or none", async () => {
    const { ana, ben, chatId } = await pair();
    const last = async () => (await tenant.buddyPrivateChat.findUniqueOrThrow({ where: { id: chatId } })).lastMessageAt;
    await past(chatId, "ana", 250, 400);
    await tenant.buddyPrivateChat.update({ where: { id: chatId }, data: { lastMessageAt: ago(400), joinedAt: ago(400) }, select: { id: true } });
    await night();
    expect(await last()).toBeNull();
    expect((await ask(ben, "get", "/chats").expect(200)).body.chats[0].lastMessageAt).toBeNull();
    // Something young with text, and then something without: the time stays that of the text.
    const text = await sendTo(ana, chatId, [ben]);
    const silent = await sendTo(ana, chatId, [ben], { silent: true });
    await past(chatId, "ana", 1, 400, 900);
    await night();
    expect((await last())?.toISOString()).toBe(text.sentAt);
    // The text goes, what had none stays.
    await aged(chatId, text.seq, 400);
    await tenant.buddyPrivateChat.update({ where: { id: chatId }, data: { lastMessageAt: ago(400) }, select: { id: true } });
    await tenant.buddyPrivateMessage.deleteMany({ where: { chatId, seq: 900 } });
    await night();
    expect((await last())?.toISOString()).toBe(silent.sentAt);
  });
  it("the mark goes after 90 days, and the chat of two people stays", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 2, 400);
    await night();
    await tenant.buddyPrivateMessage.updateMany({ where: { seq: 1 }, data: { removedAt: ago(90.01) } });
    await tenant.buddyPrivateMessage.updateMany({ where: { seq: 2 }, data: { removedAt: ago(89.9) } });
    await night();
    expect((await entries(chatId)).map((row) => row.seq)).toEqual([2]);
    await tenant.buddyPrivateMessage.updateMany({ data: { removedAt: ago(91) } });
    await night();
    expect([await tenant.buddyPrivateMessage.count(), await tenant.buddyPrivateChat.count()]).toEqual([0, 1]);
  });
  it("goes by the setting: 30 days, or for ever", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 1, 4_000);
    await settings({ privateChats: true, retentionDays: null });
    expect(await night()).toMatchObject({ entries: 0 });
    expect(await kept(chatId)).toEqual([1]);
    await aged(chatId, 1, 31);
    await settings({ privateChats: true, retentionDays: 30 });
    expect(await night()).toMatchObject({ entries: 1 });
  });
  it("goes on where Buddy Chat is switched off, and writes down numbers only", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 3, 400);
    await settings({ enabled: false });
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect(await night()).toMatchObject({ entries: 3 });
    expect(info.mock.calls).toEqual([["[buddy-nightly] private chat: removed 3 old entries."]]);
    info.mockRestore();
  });
  it("many, by two servers at once while somebody writes: each entry once, and nothing that is young", async () => {
    const { ana, ben, chatId } = await pair();
    await past(chatId, "ana", 450, 400);
    await past(chatId, "ben", 5, 1, 451);
    const [one, two, sent] = await Promise.all([night(), night(), post(ana, chatId, message(ana, [ben]))]);
    expect(sent.status).toBe(201);
    expect(one.entries + two.entries).toBe(450);
    expect(await kept(chatId)).toEqual([451, 452, 453, 454, 455, 456]);
    expect(await tenant.buddyPrivateItem.count()).toBe(1);
  });
  it("stopped half way it is whole, and the next night does the rest", async () => {
    const { chatId, ben } = await pair();
    await past(chatId, "ana", 350, 400);
    await tenant.buddyPrivateItem.createMany({ data: Array.from({ length: 350 }, (_, n) => ({ deviceId: ben.device.id, chatId, seq: n + 1, copyEnc: new Uint8Array(3) })) });
    expect(await inOrg(() => clearOldEntries(new Date(), Date.now() - 1))).toBe(0);
    // The third transaction fails.
    const client = await appClient();
    const real = client.$transaction.bind(client) as (...args: unknown[]) => Promise<unknown>;
    let turn = 0;
    const broken = vi.spyOn(client, "$transaction").mockImplementation(((...args: unknown[]) => ((turn += 1) === 3 ? Promise.reject(new Error("The server stops")) : real(...args))) as never);
    await expect(inOrg(() => clearOldEntries(new Date(), Date.now() + 60_000))).rejects.toThrow("The server stops");
    broken.mockRestore();
    expect((await kept(chatId)).length).toBe(150);
    expect(await tenant.buddyPrivateItem.count()).toBe(150);
    expect(await night()).toMatchObject({ entries: 150 });
    expect(await tenant.buddyPrivateItem.count()).toBe(0);
  });
});

describe("legal hold", () => {
  it("on either of the two keeps the entries and the marks; when it ends they go", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 2, 400);
    await tenant.buddyPrivateMessage.updateMany({ where: { seq: 1 }, data: { removedAt: ago(100) } });
    const before = await entries(chatId);
    for (const who of ["ana", "ben"] as const) {
      const { id } = await hold(who);
      expect(await night(), who).toMatchObject({ entries: 0 });
      expect(await entries(chatId), who).toEqual(before);
      await endHold(id);
    }
    expect(await night()).toMatchObject({ entries: 1 });
    expect((await entries(chatId)).map((row) => [row.seq, row.senderId])).toEqual([[2, null]]);
  });
  it("keeps no other chat, and one whose last day has passed keeps nothing", async () => {
    const { ana, chatId } = await pair();
    await setUp(await signIn("cara"));
    const other = await openChat(ana, "cara");
    await past(chatId, "ana", 1, 400);
    await past(other, "ana", 1, 400);
    await hold("ben");
    await hold("cara", ago(3));
    expect(await night()).toMatchObject({ entries: 1 });
    expect([await kept(chatId), await kept(other)]).toEqual([[1], []]);
  });
  it("still counts when the other person was erased", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 1, 400);
    const [firstId] = [ids.ana, ids.ben].sort();
    await tenant.buddyPrivateChat.update({ where: { id: chatId }, data: { pairKey: null, ...(firstId === ids.ben ? { firstId: null } : { secondId: null }) }, select: { id: true } });
    await hold("ana");
    expect(await night()).toMatchObject({ entries: 0 });
    expect(await kept(chatId)).toEqual([1]);
  });
  it("set while the job is at it counts at once", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 1, 400);
    let running: ReturnType<typeof night> | undefined;
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyPrivateChat\` WHERE id = ${chatId} FOR UPDATE`;
      running = night();
      // It has seen that the chat has something old, and waits for it.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await hold("ben");
    }, { timeout: 15_000 });
    expect(await running).toMatchObject({ entries: 0 });
    expect(await kept(chatId)).toEqual([1]);
  });
  it("does not reach the text: copies go after 30 days, and devices that are not opened end", async () => {
    const { ana, ben, chatId } = await pair();
    await sendTo(ana, chatId, [ben]);
    await hold("ana");
    await tenant.buddyPrivateItem.updateMany({ data: { createdAt: ago(31) } });
    await tenant.buddyPrivateDevice.update({ where: { id: ben.device.id }, data: { lastSeenAt: ago(91) }, select: { id: true } });
    expect(await night()).toEqual({ copies: 0, devices: 1, keyNames: 0, entries: 0 });
    expect([await tenant.buddyPrivateItem.count(), await kept(chatId)]).toEqual([0, [1]]);
  });
});

describe("Download my data", () => {
  const file = (who: Who, edition: "self" | "hr" = "self") => inOrg(() => buddyForExport(edition, ids[who]));
  it("holds the devices and when something was sent, and says where the text is; nobody else's name, id or messages", async () => {
    const { ana, ben, chatId } = await pair();
    const mine = await sendTo(ana, chatId, [ben]);
    const theirs = await sendTo(ben, chatId, [ana]);
    const { rows, note } = await file("ana");
    expect(note).toBe("The text of your private messages is only on your devices. A time can also stand for something without text, such as a deletion.");
    expect(rows).toEqual([
      { chat: `Private chat ${chatId}`, kind: "Private message", sentAt: mine.sentAt, editedAt: null, text: "(only on your devices)" },
      { chat: null, kind: "Your device for Private chat", sentAt: null, editedAt: null, text: expect.stringMatching(/^Chrome on Windows; added \S+Z; approved \S+Z; last open \S+Z$/) },
      { chat: null, kind: "Rules accepted", sentAt: expect.any(String), editedAt: null, text: expect.stringContaining("The rules of Buddy Chat") }
    ]);
    const all = JSON.stringify(rows);
    for (const secret of ["Ben", ids.ben, ids.ana, ben.device.id, ana.device.id, ana.browser, mine.id, theirs.id, theirs.sentAt]) expect(all).not.toContain(secret);
  });
  it("does not change when the other person blocks them, and names removed devices with their day", async () => {
    const { ana, ben, chatId } = await pair();
    await sendTo(ana, chatId, [ben]);
    const before = await file("ana");
    await contact("ben", "ana", "BLOCK").expect(200);
    expect(await file("ana")).toEqual(before);
    await contact("ana", "ben", "BLOCK").expect(200);
    expect(await file("ana")).toEqual(before);
    await ask(ana, "delete", `/devices/${ana.device.id}`).expect(204);
    expect((await file("ana")).rows.find((row) => row.kind.startsWith("Your device"))!.text).toMatch(/; removed \S+Z$/);
  });
  it("HR's file says nothing of it, and nothing changes for somebody who never used it", async () => {
    await pair();
    expect(await file("ana", "hr")).toEqual({ rows: [], note: BUDDY_EXPORT_HR_NOTE });
    expect(BUDDY_EXPORT_HR_NOTE).not.toMatch(/private/i);
    expect(await file("zed")).toEqual({ rows: [{ chat: null, kind: "Rules accepted", sentAt: expect.any(String), editedAt: null, text: expect.stringContaining("The rules of Buddy Chat") }], note: null });
  });
});

/** Every table of Private chat, from the schema: one that is added has to be decided about here, and in records.ts. */
const TABLES = [...readFileSync(path.join(API, "prisma", "schema.prisma"), "utf8").matchAll(/^model (BuddyPrivate\w+) \{/gm)].map((m) => m[1]);
const everything = async () => {
  const held: Record<string, Record<string, unknown>[]> = {};
  for (const table of TABLES) held[table] = await tenant.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT * FROM \`${table}\``);
  return held;
};
const asText = (held: object) => JSON.stringify(held, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value));

describe("erasing a person", () => {
  const eraseOnly = (who: Who) => inOrg(() => tenant.$transaction((tx) => eraseBuddyTx(tx, ids[who], new Date()), HR_TX_OPTIONS));
  /** As HR does it: a case, a plan, and the erase. */
  async function hrCase(who: Who) {
    const [day, subject] = [new Date().toISOString().slice(0, 10), { kind: "USER", userId: ids[who] } as const];
    await tenant.user.update({ where: { id: ids[who] }, data: { status: "INACTIVE", lastWorkingDate: new Date("2000-01-31") }, select: { id: true } });
    const { id: caseId, ...caseRow } = await tenant.hrRetentionCase.create({ data: { openKey: `USER:${ids[who]}`, subjectKind: "USER", subjectUserId: ids[who], exitDay: new Date("2000-01-31"), nextDueOn: new Date("2000-01-31") }, select: { id: true, status: true, holdUntil: true } });
    const plan = async (row = caseRow) => (await inOrg(() => planHrErase(tenant as never, subject, day, { caseRow: row })))!;
    const erase = (hash: string) => inOrg(() => tenant.$transaction((tx) => eraseHrSubjectTx(tx, subject, hash, ids.sup, day, { caseId }), { ...HR_TX_OPTIONS, timeout: 20_000 }));
    return { caseId, plan, erase };
  }
  const due = (plan: { plan: { due: { category: string }[] } }) => plan.plan.due.filter((item) => item.category === "buddy_chat").length;

  it("takes everything of them out of every table but the ids of their messages, and the other devices are told", async () => {
    expect([...TABLES].sort()).toEqual(["BuddyPrivateChat", "BuddyPrivateDevice", "BuddyPrivateEvent", "BuddyPrivateItem", "BuddyPrivateKey", "BuddyPrivateMessage", "BuddyPrivatePerson"]);
    const { ana, ben, chatId } = await pair();
    const cara = await setUp(await signIn("cara"));
    const [old, phone] = [await join(ana, await signIn("ana")), await join(ana, await signIn("ana"))];
    await ask(ana, "delete", `/devices/${old.device.id}`).expect(204);
    const waiting = await begin(await signIn("ana"));
    const [withCara, empty] = [await openChat(ana, "cara"), await openChat(ben, "cara")];
    await claim(ben, ana.device).expect(200);
    const first = await sendTo(ana, chatId, [phone, ben]);
    const answer = await sendTo(ben, chatId, [ana, phone]);
    const last = await sendTo(ana, chatId, [phone, ben], { silent: true });
    const toCara = await sendTo(ana, withCara, [phone, cara]);
    // Cara blocked: she is told all the same, or her device would keep the messages.
    await contact("ana", "cara", "BLOCK").expect(200);

    const { plan, erase } = await hrCase("ana");
    const waitingPlan = await plan();
    expect([waitingPlan.blockers, due(waitingPlan)]).toEqual([[], 1]);
    const after = await lastEvent();
    await erase(waitingPlan.previewHash);

    const held = await everything();
    const text = asText(held);
    for (const trace of [ids.ana, ...[ana, old, phone, waiting].flatMap((here) => [here.device.id, here.browser]), ana.identity.keys.master_key.keys && Object.values(ana.identity.keys.master_key.keys)[0]]) expect(text).not.toContain(trace);
    // Counted, so that a row without a name in it is missed neither.
    expect(Object.fromEntries(TABLES.map((table) => [table, held[table].length]))).toEqual({ BuddyPrivatePerson: 2, BuddyPrivateDevice: 2, BuddyPrivateKey: 8, BuddyPrivateChat: 3, BuddyPrivateMessage: 4, BuddyPrivateItem: 0, BuddyPrivateEvent: 2 });
    const rows = await tenant.buddyPrivateMessage.findMany({ orderBy: [{ chatId: "asc" }, { seq: "asc" }] });
    for (const row of rows.filter((one) => one.id !== answer.id)) expect(row).toEqual({ chatId: row.chatId, seq: row.seq, id: row.id, senderId: null, senderDeviceId: null, commitment: null, sentAt: row.removedAt, removedAt: expect.any(Date) });
    // What Ben wrote is his.
    expect(rows.find((row) => row.id === answer.id)).toMatchObject({ senderId: ids.ben, senderDeviceId: ben.device.id, removedAt: null });
    expect(await tenant.buddyPrivateChat.findUnique({ where: { id: chatId } })).toMatchObject({ pairKey: null, createdById: null, lastMessageAt: new Date(answer.sentAt) });
    expect(await tenant.buddyPrivateChat.findUnique({ where: { id: withCara } })).toMatchObject({ pairKey: null, createdById: null, lastMessageAt: null });
    expect(await tenant.buddyPrivateChat.findUnique({ where: { id: empty } })).toMatchObject({ createdById: ids.ben });

    const told = await tenant.buddyEvent.findMany({ where: { id: { gt: after }, kind: "private" } });
    expect(told.map((event) => event.userId).sort()).toEqual([ids.ben, ids.cara].sort());
    expect((await inbox(ben)).removed.map((one) => one.messageId).sort()).toEqual([first.id, last.id].sort());
    expect((await inbox(cara)).removed).toEqual([{ chatId: withCara, messageId: toCara.id }]);
    expect((await ask(ben, "get", "/chats").expect(200)).body.chats).toContainEqual(expect.objectContaining({ id: chatId, person: expect.objectContaining({ id: "", name: "Former user" }), sendBlock: "PERSON_UNAVAILABLE" }));
    expect(await said(post(ben, chatId, message(ben, [])))).toMatch(/^4/);

    // Nothing is left to erase, and a second time changes nothing.
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ana))).toEqual([]);
    await eraseOnly("ana");
    expect(asText(await everything())).toBe(text);
  });
  it("when both are erased, the marks go after 90 days and the chat with them", async () => {
    const { ana, ben, chatId } = await pair();
    await sendTo(ana, chatId, [ben]);
    await sendTo(ben, chatId, [ana]);
    await eraseOnly("ana");
    await eraseOnly("ben");
    await night();
    expect([await tenant.buddyPrivateMessage.count(), await tenant.buddyPrivateChat.count()]).toEqual([2, 1]);
    await tenant.buddyPrivateMessage.updateMany({ data: { removedAt: ago(91) } });
    await night();
    expect((await everything())).toEqual(Object.fromEntries(TABLES.map((table) => [table, []])));
  });
  it("a chat nobody wrote in goes at once, and somebody who only set it up is seen by the plan", async () => {
    await pair();
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ana))).toEqual(["all"]);
    await tenant.buddyRulesAccepted.deleteMany({ where: { userId: ids.zed } });
    expect(await inOrg(() => buddyEraseItems(tenant, ids.zed))).toEqual([]);
    await eraseOnly("ana");
    expect(await tenant.buddyPrivateChat.count()).toBe(0);
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ana))).toEqual([]);
  });
  it("both at the same moment: neither id comes back, neither is told anything, and a chat nobody wrote in goes once", async () => {
    for (const written of [true, false, true]) {
      const { ana, ben, chatId } = await pair();
      if (written) await sendTo(ana, chatId, [ben]);
      if (written) await sendTo(ben, chatId, [ana]);
      const before = await lastEvent();
      let both: Promise<unknown>[] = [];
      // Both have read which chats there are, and wait for this one.
      await tenant.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`BuddyPrivateChat\` WHERE id = ${chatId} FOR UPDATE`;
        both = [eraseOnly("ana"), eraseOnly("ben")].map((one) => one.then(() => "erased", (error: unknown) => error));
        await new Promise((r) => setTimeout(r, 800));
      }, { timeout: 15_000 });
      expect(await Promise.all(both)).toEqual(["erased", "erased"]);
      const text = asText(await everything());
      for (const id of [ids.ana, ids.ben]) expect(text).not.toContain(id);
      expect(await tenant.buddyPrivateChat.count()).toBe(written ? 1 : 0);
      for (const who of ["ana", "ben"] as const) expect(await inOrg(() => buddyEraseItems(tenant, ids[who]))).toEqual([]);
      // Whoever was erased first may have told the other one, who was still there then. Nobody tells somebody who is gone.
      expect(await tenant.buddyEvent.count({ where: { id: { gt: before }, userId: { in: [ids.ana, ids.ben] } } })).toBeLessThanOrEqual(1);
      await freshPrivate();
    }
  }, 60_000);
  it("is refused while either of the two is on hold: HR sees why, and nothing is touched", async () => {
    const { ana, ben, chatId } = await pair();
    await sendTo(ana, chatId, [ben]);
    const { caseId, plan, erase } = await hrCase("ana");
    const { id } = await hold("ben");
    const before = asText(await everything());
    const blocked = await plan();
    expect(blocked.blockers).toEqual(["CHAT_HELD"]);
    await expect(erase(blocked.previewHash)).rejects.toMatchObject({ statusCode: 409, code: "HR_RETENTION_BLOCKED" });
    // Set after HR's last look: asked again with the chat locked.
    await expect(eraseOnly("ana")).rejects.toMatchObject({ statusCode: 409, code: "HR_RETENTION_BLOCKED" });
    expect(asText(await everything())).toBe(before);
    await endHold(id);
    const own = await tenant.hrRetentionCase.update({ where: { id: caseId }, data: { status: "HELD" }, select: { status: true, holdUntil: true } });
    const held = await plan(own);
    expect(held.blockers).toContain("HELD");
    await expect(erase(held.previewHash)).rejects.toMatchObject({ statusCode: 409, code: "HR_RETENTION_BLOCKED" });
    expect(asText(await everything())).toBe(before);
    await tenant.hrRetentionCase.update({ where: { id: caseId }, data: { status: "OPEN" }, select: { id: true } });
    await erase((await plan()).previewHash);
    expect(asText(await everything())).not.toContain(ids.ana);
  });
  it("is all or nothing", async () => {
    const { ana, ben, chatId } = await pair();
    await sendTo(ana, chatId, [ben]);
    const before = asText(await everything());
    const stopped = inOrg(() =>
      tenant.$transaction(async (tx) => {
        await eraseBuddyTx(tx, ids.ana, new Date());
        throw new Error("The server stops");
      }, HR_TX_OPTIONS)
    );
    await expect(stopped).rejects.toThrow("The server stops");
    expect(asText(await everything())).toBe(before);
  });
  it("while somebody writes to them, their devices fetch, and the nightly job runs: no row of them is left behind", async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      const { ana, ben, chatId } = await pair();
      await sendTo(ana, chatId, [ben]);
      await past(chatId, "ana", 150, 400, 2);
      const erase = () =>
        inOrg(() =>
          tenant.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${ids.ana} FOR UPDATE`;
            await eraseBuddyTx(tx, ids.ana, new Date());
          }, { ...HR_TX_OPTIONS, timeout: 20_000 })
        );
      const [answer, erased] = await Promise.all([said(post(ben, chatId, message(ben, [ana]))), erase().then(() => "erased", () => "lost"), night(), said(ask(ben, "get", "/inbox"))]);
      expect(answer).toMatch(/^(201|403 BUDDY_PRIVATE_BLOCKED)$/);
      // It may lose against the others, and is asked for again then.
      if (erased === "lost") await erase();
      const text = asText(await everything());
      for (const trace of [ids.ana, ana.device.id]) expect(text).not.toContain(trace);
      await freshPrivate();
    }
  }, 120_000);
  it("of somebody who wrote 20,000 messages it fits into the time an approval has", async () => {
    const { chatId } = await pair();
    await past(chatId, "ana", 20_000, 10);
    const started = Date.now();
    await eraseOnly("ana");
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(await kept(chatId)).toEqual([]);
  }, 120_000);
});

describe("after a restore", () => {
  /** The command as it is typed. */
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; said: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", "scripts/buddy-private-after-restore.ts", ...args], { cwd: API, env: process.env });
      let words = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (part: Buffer) => (words += part.toString()));
      child.on("close", (code) => resolve({ code, said: words }));
    });
  const one = `--workspace=${ORG}`;

  it("says first what would go, then deletes keys and waiting copies and nothing else, and the devices go on with new keys", async () => {
    const { ana, ben, chatId } = await pair();
    await claim(ana, ben.device).expect(200);
    await sendTo(ana, chatId, [ben]);
    const before = await everything();
    const dry = await run(one);
    expect([dry.code, dry.said]).toEqual([3, expect.stringContaining(`${ORG} would delete 5 one-time keys, 2 fallback keys, 1 waiting copies (the newest of `)]);
    expect(asText(await everything())).toBe(asText(before));

    const real = await run(one, "--apply");
    expect([real.code, real.said]).toEqual([0, expect.stringContaining(`${ORG} deleted 7 keys and 1 copies`)]);
    expect(real.said.indexOf("deleting 5 one-time keys")).toBeLessThan(real.said.indexOf("deleted 7 keys"));
    const after = await everything();
    // That a backup was put back is written down, once, and is nobody's event.
    expect(after.BuddyPrivateEvent.filter((event) => event.userId === "")).toEqual([expect.objectContaining({ what: "RESTORED", deviceName: "" })]);
    after.BuddyPrivateEvent = after.BuddyPrivateEvent.filter((event) => event.userId !== "");
    for (const table of TABLES.filter((name) => !["BuddyPrivateKey", "BuddyPrivateItem"].includes(name))) expect(asText(after[table]), table).toBe(asText(before[table]));
    // The name of the one that was given out stays, so that it can't come back.
    expect(after.BuddyPrivateKey.map((key) => key.value)).toEqual([""]);
    expect(after.BuddyPrivateItem).toEqual([]);

    expect((await inbox(ben)).keys).toEqual({ oneTime: 0, fallbackUnused: false });
    await ask(ben, "post", "/keys/upload", { one_time_keys: ben.device.oneTime(4), fallback_keys: ben.device.fallback() }).expect(200);
    const restored = new Date();
    await sendTo(ana, chatId, [ben]);
    // Again, once people write: what came after the restore stays.
    const noted = (await inOrg(() => restoredUntil(tenant)))!;
    const again = await run(one, `--until=${restored.toISOString()}`, "--apply");
    expect(again.code).toBe(0);
    // The latest time stays: an earlier one takes nothing back, and there is still one row.
    await inOrg(() => noteRestore(ago(5)));
    expect((await inOrg(() => restoredUntil(tenant)))!.getTime()).toBe(Math.max(noted.getTime(), restored.getTime()));
    expect(await tenant.buddyPrivateEvent.count({ where: { userId: "" } })).toBe(1);
    expect(await tenant.buddyPrivateItem.count()).toBe(1);
    expect((await run(one, `--until=${restored.toISOString()}`)).said).toContain(`${ORG} nothing to delete`);
  }, 120_000);
  it("does nothing when it doesn't understand, and says so", async () => {
    const { ana, ben, chatId } = await pair();
    await sendTo(ana, chatId, [ben]);
    const before = asText(await everything());
    for (const args of [["--aply"], ["--workspace=no-such-place", "--apply"]]) {
      const { code, said: words } = await run(...args);
      expect([code, words]).toEqual([2, expect.stringContaining("Usage: npm run buddy:private-after-restore")]);
    }
    expect(asText(await everything())).toBe(before);
  }, 60_000);
  it("many, a few at a time", async () => {
    const ana: Here = await setUp(await signIn("ana"));
    await tenant.buddyPrivateKey.createMany({ data: Array.from({ length: 1_200 }, (_, n) => ({ deviceId: ana.device.id, keyId: `made-up-${n}`, value: "{}" })) });
    await tenant.buddyPrivateItem.createMany({ data: Array.from({ length: 450 }, () => ({ deviceId: ana.device.id, chatId: 1, seq: 1, copyEnc: new Uint8Array(3), createdAt: ago(1) })) });
    expect(await inOrg(() => clearAfterRestore(new Date()))).toEqual({ keys: 1_204, copies: 450 });
    expect(await inOrg(() => clearAfterRestore(new Date()))).toEqual({ keys: 0, copies: 0 });
  });
});
