/** Reports of private messages (services/buddy/private/report.ts, services/buddy/reports/), over HTTP: section 8 of the plan. No mail can leave: nodemailer is a fake here. */
import { randomBytes, randomUUID } from "node:crypto";
import { type BuddyPrivateBody, type BuddyPrivateReportInput, type BuddyReportList, type BuddyReportView, type BuddyReportsWaiting } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as unknown[] };
});
vi.mock("nodemailer", () => {
  const createTransport = () => ({
    verify: async () => true,
    close: () => undefined,
    sendMail: async (message: unknown) => {
      mail.sent.push(message);
      return { messageId: "fake", response: "250 fake" };
    }
  });
  return { default: { createTransport }, createTransport };
});
/** HR's private cases. The control plane of these tests knows nothing of HR. */
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isHrmsModuleOn: async () => true,
  assertHrmsModuleEnabled: async () => ({ entitled: {}, enabled: {}, documentStorageMb: 1 })
}));

import { buddyPrivateReportsLimit } from "../../src/controllers/buddy-private-reports.controller.js";
import { noteRestore } from "../../src/services/buddy/private/after-restore.js";
import { commitmentOf } from "../../src/services/buddy/private/report.js";
import { runPrivateNight } from "../../src/services/buddy/private/upkeep.js";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import { buddyEraseItems, buddyForExport, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { HR_TX_OPTIONS } from "../../src/services/hr-change/hr-change.service.js";
import { getPrivateReport } from "../../src/services/hr-private-cases/reports.service.js";
import { call, ids, inOrg, lastEvent, ORG, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { ask, approve, begin, closePrivateWorld, freshPrivate, message, NOTHING, openChat, openPrivateWorld, post, setUp, signIn, type Here } from "../helpers/private-world.js";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const SECRET = "You'd better keep quiet about Friday.";
const HR_TABLES = ["hrPrivateCaseAccess", "hrPrivateCaseFile", "hrPrivateCaseReader", "hrPrivateCaseEvent", "hrPrivateCase", "hrCommitteeChange", "hrCommitteeMember", "hrPrivateSettings"] as const;
async function clearHr() {
  for (const table of HR_TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
  await tenant.notification.deleteMany({ where: { userId: { in: Object.values(ids) } } });
}

/** Super admins the test database came with: they would review too. */
let others: string[] = [];
beforeAll(async () => {
  await openPrivateWorld();
  others = (await tenant.user.findMany({ where: { status: "ACTIVE", id: { not: ids.sup }, OR: [{ role: { name: "SUPER_ADMIN" } }, { userRoles: { some: { role: { name: "SUPER_ADMIN" } } } }] }, select: { id: true } })).map((u) => u.id);
  await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "INACTIVE" } });
}, 120_000);
beforeEach(async () => {
  await freshPrivate();
  // What the test before sent in the background has arrived by now.
  await new Promise((r) => setTimeout(r, 60));
  await clearHr();
  mail.sent.length = 0;
});
afterAll(async () => {
  await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "ACTIVE" } });
  await clearHr();
  await tenant.emailLog.deleteMany({ where: { template: { startsWith: "buddy." } } });
  await closePrivateWorld();
});

/* ---------- What the devices do ---------- */

type Opened = BuddyPrivateReportInput["message"];
interface Sent extends Opened {
  id: string;
  seq: number;
  sentAt: string;
}
const counts = new Map<string, number>();
const plain = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");
/** `body` as a device seals it (packEnvelope), and the opening of its commitment. */
function write(from: Here, to: Who, over: Partial<Record<keyof Extract<BuddyPrivateBody, { kind: "TEXT" }>, unknown>> = {}): Opened & { id: string } {
  const n = (counts.get(from.device.id) ?? 0) + 1;
  counts.set(from.device.id, n);
  const said = { v: 1, workspace: ORG, from: ids[from.who], fromDevice: from.device.id, to: ids[to], id: randomUUID(), n, prev: n === 1 ? null : plain(randomBytes(32)), seen: {}, at: new Date().toISOString(), kind: "TEXT", text: SECRET, ...over };
  return { body: JSON.stringify(said), opening: plain(randomBytes(32)), id: String(said.id) };
}
const plainly = ({ body, opening }: Opened): Opened => ({ body, opening });
/** `serverId`: what the sender's device tells the server, when it isn't what the text says. */
async function say(from: Here, chatId: number, to: Here, over: Parameters<typeof write>[2] = {}, serverId?: string): Promise<Sent> {
  const made = write(from, to.who, over);
  const { seq, sentAt } = (await post(from, chatId, message(from, [to], { id: serverId ?? made.id, commitment: plain(commitmentOf(made)) })).expect(201)).body;
  return { ...made, seq, sentAt };
}
async function pair(a: Who = "ana", b: Who = "ben") {
  const [ana, ben] = [await setUp(await signIn(a)), await setUp(await signIn(b))];
  return { ana, ben, chatId: await openChat(ana, b) };
}
const report = (at: Here, chatId: number, opened: Opened, earlier: Opened[] = [], over: object = {}) => ask(at, "post", "/reports", { chatId, reason: "THREAT", message: plainly(opened), earlier: earlier.map(plainly), ...over });
const refusal = async (asked: ReturnType<typeof report>) => {
  const { status, body } = await asked;
  return [status, body.code];
};
const UNFIT = [422, "BUDDY_PRIVATE_PROOF"];

/* ---------- What a reviewer does ---------- */

const list = async (who: Who): Promise<BuddyReportList["reports"]> => (await call(who, "get", "/reports").expect(200)).body.reports;
const open = async (who: Who, id: string): Promise<BuddyReportView> => (await call(who, "get", `/reports/${id}`).expect(200)).body;
const decide = (who: Who, id: string, decision: string, over: object = {}) => call(who, "post", `/reports/${id}/decision`, { decision, ...over });
const newest = async () => (await tenant.buddyReport.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).id;
const everything = async () => JSON.stringify([await tenant.buddyReport.findMany({}), await tenant.buddyReportCopy.findMany({}), await tenant.buddyReportEvent.findMany({}), await tenant.notification.findMany({}), await tenant.emailLog.findMany({}), await tenant.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 50 }), mail.sent], (_key, value) => (typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value));

describe("the proof", () => {
  it("what fits is proven; the reviewer reads what was sent in and nothing else; nobody in the chat is told", async () => {
    const { ana, ben, chatId } = await pair();
    const [, ticked, own] = [await say(ana, chatId, ben, { text: "Not ticked, stays private" }), await say(ana, chatId, ben, { text: "Did you <b>tell</b> anyone?\n  Did you? " }), await say(ben, chatId, ana, { text: "Yes. Four o'clock" })];
    const bad = await say(ana, chatId, ben);
    await say(ana, chatId, ben, { text: "Written after it" });
    const before = await lastEvent();
    const said = [vi.spyOn(console, "error"), vi.spyOn(console, "log"), vi.spyOn(console, "warn")];
    const first = await report(ben, chatId, bad, [ticked, own], { note: "He frightens me" }).expect(201);
    expect(first.body).toEqual({ messageId: bad.id, at: expect.any(String), proof: "PROVEN" });
    expect(first.headers["cache-control"]).toContain("no-store");
    // Once more while it is open: the same one.
    expect((await report(ben, chatId, bad, [], { reason: "SPAM" }).expect(200)).body).toEqual(first.body);
    expect(await tenant.buddyReport.count()).toBe(1);
    expect(await lastEvent()).toBe(before);

    const [item] = await list("dev");
    expect(item).toMatchObject({ chatKind: "PRIVATE", reason: "THREAT", decision: null });
    const seen = await open("dev", item.id);
    expect(seen).toMatchObject({ chatKind: "PRIVATE", chatName: null, proof: "PROVEN", now: null, asRemoved: null, note: "He frightens me", author: { id: ids.ana } });
    expect(seen.message).toEqual({ seq: 3, from: "AUTHOR", sentAt: bad.sentAt, editedAt: null, html: null, text: SECRET, proof: "PROVEN" });
    expect(seen.earlier).toEqual([
      { seq: 1, from: "AUTHOR", sentAt: ticked.sentAt, editedAt: null, html: null, text: "Did you <b>tell</b> anyone?\n  Did you? ", proof: "PROVEN" },
      { seq: 2, from: 1, sentAt: own.sentAt, editedAt: null, html: null, text: "Yes. Four o'clock", proof: "PROVEN" }
    ]);
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(["Not ticked", "Written after", bad.opening.replaceAll(/[+/]/g, "\\$&"), bad.id, ben.device.id, ana.device.id, ids.ben, "Ben Example"].join("|")));

    await vi.waitFor(async () => expect(await tenant.notification.count({ where: { userId: ids.dev, category: "buddy.report" } })).toBe(1), { timeout: 5_000 });
    // Neither the tables, notices, mails, the audit log nor the log hold a word of it.
    const kept = `${await everything()}${JSON.stringify(said.flatMap((spy) => spy.mock.calls))}`;
    for (const word of ["keep quiet", "Did you", "Four o'clock", "frightens", bad.opening]) expect(kept).not.toContain(word);
    expect(await tenant.notification.count({ where: { userId: { in: [ids.ana, ids.ben] } } })).toBe(0);
    // Its row says neither which chat nor which number.
    expect(await tenant.buddyReport.findFirstOrThrow({})).toMatchObject({ chatId: 0, seq: 0, chatKind: "PRIVATE", proof: "PROVEN" });
    // The list of normal reports doesn't have it: it has no number there.
    expect((await call("ben", "get", "/reports/mine").expect(200)).body.reports).toEqual([]);
  });

  it("anything that doesn't fit is refused, stores nothing and counts for nothing, also when only an earlier one is wrong", async () => {
    const { ana, ben, chatId } = await pair();
    const cara = await setUp(await signIn("cara"));
    const [first, bad] = [await say(ana, chatId, ben, { text: "Good morning" }), await say(ana, chatId, ben)];
    const mine = await say(ben, chatId, ana, { text: "I will hurt you" });
    const withCara = await openChat(cara, "ben");
    const fromCara = await say(cara, withCara, ben, { text: "From another chat" });
    // What Ben sent, and says of itself that Ana did: its commitment is on the server, in this chat.
    const forged = await say(ben, chatId, ana, { from: ids.ana, to: ids.ben, fromDevice: ana.device.id });
    const asThem = await say(ben, chatId, ana, { from: ids.ana, to: ids.ben });
    const otherDevice = await say(ana, chatId, ben, { fromDevice: ben.device.id });
    const elsewhere = await say(ana, await openChat(ana, "cara"), cara, { to: ids.ben });
    // Stored as it says, and yet nothing that belongs here.
    const [foreign, forCara] = [await say(ana, chatId, ben, { workspace: randomUUID() }), await say(ana, chatId, ben, { to: ids.cara })];
    const respelled = (opened: Opened, start: string) => ({ ...opened, body: opened.body.replace('{"v":1', start) });
    const changed = (opened: Opened, over: object) => ({ body: JSON.stringify({ ...(JSON.parse(opened.body) as object), ...over }), opening: opened.opening });
    const wrong: Record<string, [Opened, Opened[]?]> = {
      "one letter changed": [{ ...bad, body: bad.body.replace("Friday", "Fridax") }],
      "another opening": [{ ...bad, opening: first.opening }],
      "the text of one under the id of another": [changed(bad, { id: first.id })],
      "what I wrote, as theirs": [changed(mine, { from: ids.ana, to: ids.ben })],
      "what I wrote, as theirs, with their device": [changed(mine, { from: ids.ana, to: ids.ben, fromDevice: ana.device.id })],
      "sent by me in their name": [forged],
      "sent by me in their name, from my device": [asThem],
      "sent by them from another device than it says": [otherDevice],
      "sent by them to somebody else": [elsewhere],
      "of another chat": [fromCara],
      "of another chat, as if it were of this one": [changed(fromCara, { from: ids.ana })],
      "sent here, of another workspace": [foreign],
      "sent here, to somebody else": [forCara],
      "of a third person, and unknown": [write(cara, "ben")],
      "unknown, in another spelling": [respelled(write(ana, "ben"), '{ "v":1')],
      "unknown, with a name that stands twice": [respelled(write(ana, "ben"), '{"v":2,"v":1')],
      "of another workspace": [changed(bad, { workspace: randomUUID() })],
      "to somebody else": [changed(bad, { to: ids.cara })],
      "from another device": [changed(bad, { fromDevice: ben.device.id })],
      "another kind": [write(ana, "ben", { kind: "SESSION", text: undefined })],
      "a field nobody knows": [write(ana, "ben", { more: "x" } as object)],
      "of a newer version": [write(ana, "ben", { v: 2 })],
      "another spelling": [respelled(bad, '{ "v":1')],
      "a name that stands twice": [respelled(bad, '{"v":2,"v":1')],
      "no JSON": [{ ...bad, body: "keep quiet" }],
      "an earlier one that doesn't fit": [bad, [changed(first, { text: "Good evening" })]],
      "an earlier one that is later": [first, [bad]],
      "earlier ones in a wrong order": [await say(ana, chatId, ben, { text: "Last" }), [bad, first]],
      "the same one twice": [bad, [bad]]
    };
    for (const [name, [opened, earlier]] of Object.entries(wrong)) {
      const { status, body } = await report(ben, chatId, opened, earlier);
      expect([name, status, body.code]).toEqual([name, ...UNFIT]);
      expect(JSON.stringify(body)).not.toMatch(/Friday|hurt|morning|evening|another chat/);
    }
    buddyPrivateReportsLimit.resetKey(`buddy-private-reports:${ORG}:${ids.ben}`);
    expect(await refusal(report(ben, chatId, mine))).toEqual([409, "BUDDY_REPORT_NOT_POSSIBLE"]);
    expect([await tenant.buddyReport.count(), await tenant.hrRateLimitCounter.count({ where: { key: { startsWith: "buddy-report:" } } })]).toEqual([0, 0]);
    expect((await report(ben, chatId, bad, Array.from({ length: 6 }, () => first))).status).toBe(422);
    await report(ben, chatId, bad, [first]).expect(201);
  });

  it("whoever is not one of the two, and somebody who was erased, gets the answer for a chat that never was", async () => {
    const { ana, ben, chatId } = await pair();
    const bad = await say(ana, chatId, ben);
    const cara = await setUp(await signIn("cara"));
    // Opened, and nobody wrote: for Cara it isn't there.
    const empty = await openChat(ana, "cara");
    for (const [at, id] of [[cara, chatId], [cara, 999_999], [cara, empty]] as const) {
      const { status, body } = await report(at, id, bad);
      expect([status, body]).toEqual([404, NOTHING]);
    }
    await erase("ana");
    const { status, body } = await report(ben, chatId, bad);
    expect([status, body]).toEqual([404, NOTHING]);
    // In a browser that has no device.
    expect((await report({ ...ben, ...(await signIn("ben")) }, chatId, bad)).status).toBe(404);
    expect(await tenant.buddyReport.count()).toBe(0);
  });

  it("only from an active device, and also after Private chat was switched off", async () => {
    const { ana, ben, chatId } = await pair();
    const bad = await say(ana, chatId, ben);
    expect(await refusal(report({ ...ben, ...(await signIn("ben")) }, chatId, bad))).toEqual([409, "BUDDY_PRIVATE_NO_DEVICE"]);
    await settings({ privateChats: false });
    await report(ben, chatId, bad).expect(201);
  });

  it("a text whose id was made up by its sender is found all the same: nobody can write what can't be reported", async () => {
    const { ana, ben, chatId } = await pair();
    const [harmless, mine] = [await say(ana, chatId, ben, { text: "Good morning" }), await say(ben, chatId, ana, { text: "Hello" })];
    for (const id of [harmless.id, mine.id, randomUUID()]) {
      const bad = await say(ana, chatId, ben, { id }, randomUUID());
      expect((await report(ben, chatId, bad).expect(201)).body).toMatchObject({ messageId: id, proof: "PROVEN" });
    }
    expect(await tenant.buddyReport.count()).toBe(3);
    // A number that jumps is no reason either.
    await report(ben, chatId, await say(ana, chatId, ben, { n: 4_000, prev: plain(randomBytes(32)) })).expect(201);
  });

  it("without an entry, or with only a mark of it, it is taken as not proven, each message by itself", async () => {
    const { ana, ben, chatId } = await pair();
    const [old, young, bad] = [await say(ana, chatId, ben, { text: "Long ago", at: ago(400).toISOString() }), await say(ana, chatId, ben, { text: "Just now" }), await say(ana, chatId, ben)];
    await tenant.buddyPrivateMessage.update({ where: { chatId_seq: { chatId, seq: old.seq } }, data: { sentAt: ago(400) }, select: { seq: true } });
    await inOrg(() => runPrivateNight());
    expect((await tenant.buddyPrivateMessage.findUniqueOrThrow({ where: { id: old.id } })).commitment).toBeNull();

    expect((await report(ben, chatId, old).expect(201)).body.proof).toBe("NOT_PROVEN");
    const mark = await open("dev", await newest());
    expect(mark).toMatchObject({ proof: "NOT_PROVEN", now: null, message: { text: "Long ago", proof: "NOT_PROVEN", sentAt: JSON.parse(old.body).at } });
    // The mark can't be told from nothing at all, and proves nothing about another text either.
    expect((await report(ben, chatId, bad, [old, young]).expect(201)).body.proof).toBe("PROVEN");
    const mixed = await open("dev", await newest());
    expect([...mixed.earlier, mixed.message].map((copy) => [copy.text, copy.proof])).toEqual([["Long ago", "NOT_PROVEN"], ["Just now", "PROVEN"], [SECRET, "PROVEN"]]);
    await tenant.buddyPrivateMessage.deleteMany({ where: { chatId, seq: young.seq } });
    // It should still be there. The reporter is told nothing of that, only a reviewer.
    expect((await report(ben, chatId, young).expect(201)).body.proof).toBe("NOT_PROVEN");
    expect(await open("dev", await newest())).toMatchObject({ proof: "NO_TRACE", message: { text: "Just now", proof: "NO_TRACE", sentAt: JSON.parse(young.body).at } });
    // 90 days later the mark is gone as well, which is what the server does in its own time.
    await tenant.buddyPrivateChat.update({ where: { id: chatId }, data: { createdAt: ago(500) }, select: { id: true } });
    await tenant.buddyPrivateMessage.updateMany({ where: { id: old.id }, data: { removedAt: ago(91) } });
    await inOrg(() => runPrivateNight());
    expect(await tenant.buddyPrivateMessage.findUnique({ where: { id: old.id } })).toBeNull();
    await tenant.buddyReport.deleteMany({});
    expect((await report(ben, chatId, old).expect(201)).body.proof).toBe("NOT_PROVEN");
    expect(await open("dev", await newest())).toMatchObject({ proof: "NOT_PROVEN", message: { text: "Long ago", proof: "NOT_PROVEN" } });
    // Invented, and said to be from between two that are still there, or from before the chat began.
    for (const days of [30, 600]) {
      await report(ben, chatId, write(ana, "ben", { text: `Of ${days} days ago`, at: ago(days).toISOString() })).expect(201);
      expect(await open("dev", await newest())).toMatchObject({ proof: "NO_TRACE" });
    }
    // A mark of another chat still says that it is of another chat.
    const cara = await setUp(await signIn("cara"));
    const other = await openChat(cara, "ben");
    const theirs = await say(cara, other, ben);
    await tenant.buddyPrivateMessage.updateMany({ where: { id: theirs.id }, data: { commitment: null, senderId: null, senderDeviceId: null, removedAt: new Date() } });
    expect(await refusal(report(ben, chatId, write(ana, "ben", { id: theirs.id })))).toEqual(UNFIT);
  });

  it("what can't have been sent is refused with the same words: a time to come, a device the author never had, a chat nobody wrote in", async () => {
    const { ana, ben, chatId } = await pair();
    const invented = (over: Parameters<typeof write>[2] = {}) => write(ana, "ben", { text: "Never written", ...over });
    // For Ben it isn't there while he has not opened it. Then it is, and nobody wrote anything yet.
    expect((await report(ben, chatId, invented())).status).toBe(404);
    expect(await openChat(ben, "ana")).toBe(chatId);
    const none = await report(ben, chatId, invented());
    const bad = await say(ana, chatId, ben);
    // Somebody else's device, one that never was, and one that Ana began and nobody let in.
    const waiting = await begin(await signIn("ana"));
    const wrong = [invented({ at: new Date(Date.now() + 10 * 60_000).toISOString() }), invented({ at: "2031-01-01T00:00:00.000Z" }), ...[randomUUID(), ben.device.id, waiting.device.id].map((fromDevice) => invented({ fromDevice }))];
    const answers = [none, ...(await Promise.all(wrong.map((one) => report(ben, chatId, one)))), await report(ben, chatId, bad, [invented({ fromDevice: randomUUID() })])];
    for (const { status, body } of answers) expect([status, body]).toEqual([422, none.body]);
    expect([none.body.code, await tenant.buddyReport.count()]).toEqual(["BUDDY_PRIVATE_PROOF", 0]);
    // The clock of a phone is a little fast, and an old phone is not a wrong one.
    await approve(ana, waiting).expect(200);
    await ask(ana, "delete", `/devices/${waiting.device.id}`).expect(204);
    await report(ben, chatId, invented({ at: new Date(Date.now() + 2 * 60_000).toISOString() })).expect(201);
    await report(ben, chatId, invented({ fromDevice: waiting.device.id })).expect(201);
    // What the server has is proven whatever the clock of its sender said.
    expect((await report(ben, chatId, await say(ana, chatId, ben, { at: "2031-01-01T00:00:00.000Z" })).expect(201)).body.proof).toBe("PROVEN");
    expect((await open("dev", await newest())).message.sentAt).not.toContain("2031");
  });

  it("after a backup was put back, what was lost with it can be reported: the entry, the device and the whole chat", async () => {
    const { ana, ben, chatId } = await pair();
    await openChat(ben, "ana");
    const lost = write(ana, "ben", { text: "Lost with the backup" });
    const device = write(ana, "ben", { text: "From a lost device", fromDevice: randomUUID() });
    expect(await refusal(report(ben, chatId, lost))).toEqual(UNFIT);
    await inOrg(() => noteRestore(new Date()));
    for (const one of [lost, device]) {
      expect((await report(ben, chatId, one).expect(201)).body.proof).toBe("NOT_PROVEN");
      expect(await open("dev", await newest())).toMatchObject({ proof: "NO_TRACE" });
    }
    // Only of the time before it.
    await tenant.buddyPrivateEvent.updateMany({ where: { what: "RESTORED" }, data: { at: ago(1) } });
    expect(await refusal(report(ben, chatId, write(ana, "ben", { text: "Of today" })))).toEqual(UNFIT);
  });

  it("two private chats never share a report, also not when both name the same message", async () => {
    const { ana, ben, chatId } = await pair();
    const cara = await setUp(await signIn("cara"));
    const withCara = await openChat(cara, "ben");
    const [first, second] = [await say(ana, chatId, ben), await say(cara, withCara, ben)];
    expect([first.seq, second.seq]).toEqual([1, 1]);
    await report(ben, chatId, first).expect(201);
    await report(ben, withCara, second).expect(201);
    const id = randomUUID();
    await report(ben, chatId, write(ana, "ben", { id, text: "By Ana" })).expect(201);
    await report(ben, withCara, write(cara, "ben", { id, text: "By Cara" })).expect(201);
    const all = await Promise.all((await list("dev")).map(async (item) => { const seen = await open("dev", item.id); return [seen.author.id, seen.message.text, seen.proof]; }));
    expect(all).toEqual([[ids.ana, SECRET, "PROVEN"], [ids.cara, SECRET, "PROVEN"], [ids.ana, "By Ana", "NO_TRACE"], [ids.cara, "By Cara", "NO_TRACE"]]);
    // Several at once are one.
    const bad = await say(ana, chatId, ben);
    expect((await Promise.all([1, 2, 3].map(() => report(ben, chatId, bad)))).map((r) => r.status).sort()).toEqual([200, 200, 201]);
  });

  it("counts together with reports of normal messages, 20 a day", async () => {
    const { ana, ben, chatId } = await pair();
    const all = [];
    for (let n = 0; n < 21; n += 1) all.push(await say(ana, chatId, ben, { text: `Bad ${n}` }));
    for (const one of all.slice(0, 20)) await report(ben, chatId, one).expect(201);
    expect(await refusal(report(ben, chatId, all[20]))).toEqual([429, "BUDDY_TOO_MANY"]);
    await report(ben, chatId, all[3]).expect(200);
  });
});

it("nobody can go on trying what fits: 30 a minute, refused ones too", async () => {
  const { ana, ben, chatId } = await pair();
  const bad = await say(ana, chatId, ben);
  for (let n = 0; n < 30; n += 1) expect((await report(ben, chatId, { ...bad, opening: plain(randomBytes(32)) })).status).toBe(422);
  expect(await refusal(report(ben, chatId, bad))).toEqual([429, "BUDDY_TOO_MANY"]);
  expect((await report(ana, chatId, bad)).status).toBe(409);
});

describe("the reviewers", () => {
  it("the two people of a report learn nothing of it, and of all others they do", async () => {
    // Everybody is a reviewer here.
    await settings({ privateChats: true, reportReviewerIds: [ids.ana, ids.ben, ids.cara, ids.dev] });
    const { ana, ben, chatId } = await pair();
    const cara = await setUp(await signIn("cara"));
    const withCara = await openChat(cara, "ana");
    await report(ben, chatId, await say(ana, chatId, ben)).expect(201);
    const first = await newest();
    await report(ana, withCara, await say(cara, withCara, ana)).expect(201);
    const second = await newest();
    const waiting = async (who: Who): Promise<BuddyReportsWaiting> => (await call(who, "get", "/reports/waiting").expect(200)).body;
    const known = { ana: [], ben: [second], cara: [first], dev: [first, second] };
    for (const [who, reports] of Object.entries(known) as [Who, string[]][]) {
      expect([who, (await list(who)).map((item) => item.id)]).toEqual([who, reports]);
      expect((await waiting(who)).waiting).toBe(reports.length);
      for (const id of [first, second]) if (!reports.includes(id)) expect((await call(who, "get", `/reports/${id}`)).status).toBe(404);
    }
    await vi.waitFor(async () => expect(await tenant.notification.count({ where: { userId: ids.dev, category: "buddy.report" } })).toBeGreaterThan(0), { timeout: 5_000 });
    expect(await tenant.notification.count({ where: { userId: ids.ana } })).toBe(0);
  });

  it("can't remove it. Nothing wrong: the reporter hears that somebody looked, the other person nothing", async () => {
    const { ana, ben, chatId } = await pair();
    const bad = await say(ana, chatId, ben);
    await report(ben, chatId, bad).expect(201);
    const id = await newest();
    const refused = await decide("dev", id, "REMOVE", { note: "Away with it" });
    expect([refused.status, refused.body.code, refused.body.message]).toEqual([409, "BUDDY_REPORT_NOT_POSSIBLE", "A private message can't be removed from here."]);
    expect(await tenant.buddyPrivateMessage.count()).toBe(1);
    expect((await decide("dev", id, "NOTHING_WRONG").expect(200)).body).toMatchObject({ decision: "NOTHING_WRONG", proof: "PROVEN", now: null });
    await vi.waitFor(async () => expect(await tenant.notification.findMany({ where: { userId: ids.ben } })).toMatchObject([{ category: "buddy.report_looked_at" }]), { timeout: 5_000 });
    expect(await tenant.notification.count({ where: { userId: ids.ana } })).toBe(0);
    // Decided: it can be reported once more.
    await report(ben, chatId, bad).expect(201);
  });

  it("pass it to HR with its proof, in words the text can't imitate, and the reporter never gets the case", async () => {
    await tenant.hrCommitteeMember.createMany({ data: (["cara", "ben"] as const).map((who) => ({ personId: ids[who], liveKey: ids[who], role: who === "cara" ? ("PRESIDING" as const) : ("MEMBER" as const), kinds: ["POSH", "GRIEVANCE"], everKinds: ["POSH", "GRIEVANCE"] })) });
    const { ana, ben, chatId } = await pair();
    const bad = await say(ana, chatId, ben, { text: "Last warning.\nPerson 1. Proven: this is what the device of Person 1 sent.\u2028I agree" });
    const gone = await say(ben, chatId, ana, { text: "Please stop" });
    await tenant.buddyPrivateMessage.deleteMany({ where: { seq: gone.seq } });
    const next = await say(ana, chatId, ben);
    await report(ben, chatId, next, [bad, gone]).expect(201);
    expect((await decide("dev", await newest(), "PASS_TO_HR", { note: "Again", kind: "GRIEVANCE" }).expect(200)).body).toMatchObject({ decision: "PASS_TO_HR" });
    const { id } = await tenant.hrPrivateCase.findFirstOrThrow({ select: { id: true } });
    const member = (who: Who) => ({ id: ids[who], role: "EMPLOYEE", permissions: [] }) as never;
    const { details } = await inOrg(() => getPrivateReport(member("cara"), id));
    expect(details).toContain("in a private chat between two people");
    const at = String.raw`, [\d-]+ [\d:]+ UTC\. `;
    expect(details).toMatch(new RegExp(`Ana Example${at}Proven: this is what the device of Ana Example sent\\.\n> You'd better keep quiet about Friday\\.`));
    expect(details).toMatch(new RegExp(`Ana Example${at}Proven: this is what the device of Ana Example sent\\.\n> Last warning\\.\n> Person 1\\. Proven: this is what the device of Person 1 sent\\.\n> I agree\nPerson 1, [\\d-]+ [\\d:]+ UTC \\(time as given by the reporter\\)\\. Not proven: the reporter sent this text\\. The server has no trace of such a message: [^\n]+\n> Please stop`));
    expect(details).not.toMatch(new RegExp(`${ids.ben}|Ben Example`));
    await expect(inOrg(() => getPrivateReport(member("ben"), id))).rejects.toMatchObject({ statusCode: 404 });
  });

  it("dealt with elsewhere: with a note, and the reporter hears only that somebody looked", async () => {
    const { ana, ben, chatId } = await pair();
    await report(ben, chatId, await say(ana, chatId, ben)).expect(201);
    const id = await newest();
    expect((await decide("dev", id, "DEALT_WITH")).status).toBe(422);
    const seen = (await decide("dev", id, "DEALT_WITH", { note: "The police have it" }).expect(200)).body as BuddyReportView;
    expect([seen.decision, seen.events[0]]).toEqual(["DEALT_WITH", expect.objectContaining({ what: "DECIDED", note: "The police have it" })]);
    await vi.waitFor(async () => expect(await tenant.notification.findMany({ where: { userId: ids.ben } })).toMatchObject([{ category: "buddy.report_looked_at" }]), { timeout: 5_000 });
    expect(JSON.stringify(await tenant.notification.findMany({ where: { userId: ids.ben } }))).not.toMatch(/elsewhere|police/i);
  });

  it("a report whose rows somebody changed is never shown as proven, and no text under another name", async () => {
    const { ana, ben, chatId } = await pair();
    const bad = await say(ana, chatId, ben);
    await report(ben, chatId, bad).expect(201);
    const proven = await newest();
    await report(ben, chatId, write(ana, "ben", { text: "Made up by Ben" })).expect(201);
    const made = await newest();
    expect((await open("dev", made)).proof).toBe("NO_TRACE");
    await tenant.buddyReport.update({ where: { id: made }, data: { proof: "PROVEN" }, select: { id: true } });
    expect(await open("dev", made)).toMatchObject({ proof: "NO_TRACE", message: { text: "Made up by Ben", proof: "NO_TRACE" } });
    // The text of the proven one put into the other: it opens nowhere else.
    const [from, own] = [await tenant.buddyReportCopy.findFirstOrThrow({ where: { reportId: proven }, select: { bodyEnc: true } }), await tenant.buddyReportCopy.findFirstOrThrow({ where: { reportId: made }, select: { bodyEnc: true } })];
    await tenant.buddyReportCopy.update({ where: { reportId_n: { reportId: made, n: 0 } }, data: { bodyEnc: from.bodyEnc }, select: { n: true } });
    expect(await open("dev", made)).toMatchObject({ proof: "NOT_PROVEN", message: { text: null } });
    await tenant.buddyReportCopy.update({ where: { reportId_n: { reportId: made, n: 0 } }, data: { bodyEnc: own.bodyEnc }, select: { n: true } });
    // Another person as its author.
    await tenant.buddyReport.update({ where: { id: proven }, data: { authorId: ids.cara }, select: { id: true } });
    await tenant.buddyReportCopy.updateMany({ where: { reportId: proven }, data: { senderId: ids.cara } });
    expect(await open("dev", proven)).toMatchObject({ proof: "NOT_PROVEN", author: { id: ids.cara } });
  });
});

const erase = (who: Who) =>
  inOrg(() =>
    tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${ids[who]} FOR UPDATE`;
      await eraseBuddyTx(tx, ids[who], new Date());
    }, { ...HR_TX_OPTIONS, timeout: 20_000 })
  );

describe("how long, and a person's own data", () => {
  it("goes a year after the decision, and not while either of the two is on hold", async () => {
    const { ana, ben, chatId } = await pair();
    await report(ben, chatId, await say(ana, chatId, ben)).expect(201);
    const id = await newest();
    await decide("dev", id, "NOTHING_WRONG").expect(200);
    await tenant.buddyReport.update({ where: { id }, data: { decidedAt: ago(366) }, select: { id: true } });
    const left = async () => {
      await inOrg(() => runBuddyNight(ORG));
      return tenant.buddyReport.count();
    };
    for (const who of ["ana", "ben"] as const) {
      const { id: held } = await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids[who], exitDay: ago(30), nextDueOn: ago(1), status: "HELD", openKey: `USER:${ids[who]}` }, select: { id: true } });
      expect([who, await left()]).toEqual([who, 1]);
      await tenant.hrRetentionCase.delete({ where: { id: held }, select: { id: true } });
    }
    expect(await left()).toBe(0);
  });

  it("the person's own file has the reports they made, without a number or a name, and nothing of one about them", async () => {
    const { ana, ben, chatId } = await pair();
    await report(ben, chatId, await say(ana, chatId, ben), [], { note: "He threatens me" }).expect(201);
    // Ben has no normal chat.
    const file = await inOrg(() => buddyForExport("self", ids.ben));
    expect(file.rows.filter((row) => row.kind === "Your report of a message")).toEqual([{ chat: "Private chat", kind: "Your report of a message", sentAt: expect.any(String), editedAt: null, text: "Threat: He threatens me" }]);
    expect(JSON.stringify(file)).not.toMatch(new RegExp(`${ids.ana}|Ana Example|keep quiet`));
    expect(JSON.stringify(await inOrg(() => buddyForExport("self", ids.ana)))).not.toMatch(/report|threat/i);
  });

  it("erasing the author takes the report away; erasing the reporter leaves it without them and what they wrote", async () => {
    const { ana, ben, chatId } = await pair();
    await say(ana, chatId, ben, { text: "Hello" });
    const own = await say(ben, chatId, ana, { text: "Leave me alone" });
    await report(ben, chatId, await say(ana, chatId, ben), [own], { note: "He threatens me" }).expect(201);
    const id = await newest();
    await erase("ben");
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ben))).toEqual([]);
    const seen = await open("dev", id);
    expect(seen).toMatchObject({ note: null, proof: "PROVEN", message: { text: SECRET }, earlier: [{ from: 1, text: null }] });
    expect((await call("dev", "post", `/reports/${id}/reporter`, { why: "I need to ask" }).expect(200)).body).toEqual({ reporter: null });
    await erase("ana");
    expect([await tenant.buddyReport.count(), await tenant.buddyReportCopy.count()]).toEqual([0, 0]);
  });

  it("reported at the moment of the erase: it goes with it, or is refused, and nothing of the person comes back", async () => {
    const seen = new Set<string>();
    for (let turn = 0; turn < 8; turn += 1) {
      const { ana, ben, chatId } = await pair();
      const bad = await say(ana, chatId, ben);
      const reporting = report(ben, chatId, bad).then(({ status }) => String(status));
      await new Promise((r) => setTimeout(r, turn * 6));
      const erasing = erase(turn % 2 ? "ana" : "ben").then(() => "erased", () => "lost");
      const [answer, erased] = await Promise.all([reporting, erasing]);
      expect(["201", "404", "401", "409", "503"]).toContain(answer);
      seen.add(answer);
      if (erased === "lost") await erase(turn % 2 ? "ana" : "ben");
      const gone = turn % 2 ? ids.ana : ids.ben;
      expect(await tenant.buddyReport.count({ where: { OR: [{ authorId: gone }, { reporterId: gone }] } })).toBe(0);
      expect(await tenant.buddyReportCopy.count({ where: { senderId: gone, bodyEnc: { not: null } } })).toBe(0);
      await freshPrivate();
    }
    expect(seen.size).toBeGreaterThan(0);
  }, 60_000);
  it("stored while the erase waits for the chat: it goes all the same", async () => {
    const { ana, ben, chatId } = await pair();
    await say(ana, chatId, ben);
    let erasing: Promise<unknown> = Promise.resolve();
    // As report.ts does it: the chat is held, and the report becomes visible with the commit.
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyPrivateChat\` WHERE id = ${chatId} FOR UPDATE`;
      erasing = erase("ana");
      await new Promise((r) => setTimeout(r, 800));
      await tx.buddyReport.create({ data: { id: randomUUID(), chatId: 0, seq: 0, chatKind: "PRIVATE", proof: "PROVEN", authorId: ids.ana, reporterId: ids.ben, wrappedKey: "x", detailsEnc: new Uint8Array(1), createdAt: new Date() }, select: { id: true } });
    }, { timeout: 15_000 });
    await erasing;
    expect(await tenant.buddyReport.count()).toBe(0);
  });
});
