/** Reported messages (services/buddy/reports/), over HTTP: who sees what, the decisions, and what is kept. No mail can leave: nodemailer is a fake here. */
import { randomUUID } from "node:crypto";
import type { BuddyReportList, BuddyReportView, BuddyReportsWaiting } from "@timesheet/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { to: string; subject: string; html: string; bcc?: unknown }[] };
});
vi.mock("nodemailer", () => {
  const createTransport = () => ({
    verify: async () => true,
    close: () => undefined,
    sendMail: async (message: (typeof mail.sent)[number]) => {
      mail.sent.push(message);
      return { messageId: "fake", response: "250 fake" };
    }
  });
  return { default: { createTransport }, createTransport };
});
/** Whose notices can't be written, and what happens between the case for HR and the decision. */
const fault = vi.hoisted(() => ({ notices: new Set<string>(), deciding: null as null | ((tx: unknown) => Promise<void>) }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  const dispatchNotification: typeof real.dispatchNotification = async (notice) => {
    if (fault.notices.has(notice.userId)) throw new Error("database down");
    return real.dispatchNotification(notice);
  };
  return { ...real, dispatchNotification };
});
vi.mock("../../src/services/buddy/reports/read.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/reports/read.js")>();
  const note: typeof real.note = async (...all) => {
    if (all[4] === "DECIDED") await fault.deciding?.(all[0]);
    return real.note(...all);
  };
  return { ...real, note };
});
/** HR's private cases, on or off. The control plane of these tests knows nothing of HR. */
const hr = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isHrmsModuleOn: async () => hr.on,
  assertHrmsModuleEnabled: async () => ({ entitled: {}, enabled: {}, documentStorageMb: 1 })
}));

import { countsFinished, watchAll, watchWorkspace } from "../../src/services/buddy/dashboard/watch.js";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import { tellReviewers } from "../../src/services/buddy/reports/tell.js";
import { buddyEraseItems, buddyForExport, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { getPrivateReport, letIntoPrivateReport } from "../../src/services/hr-private-cases/reports.service.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../../src/services/workspace-metrics.js";
import { appClient, call, callAs, closeWorld, contact, denyRole, direct, events, freshChats, group, ids, inOrg, lastEvent, messages, openWorld, ORG, putInPlan, send, sent, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";

const committee: string[] = [];
const everybody = () => [...Object.values(ids), ...committee];
const DAY = 86_400_000;
const HR_TABLES = ["hrPrivateCaseAccess", "hrPrivateCaseFile", "hrPrivateCaseReader", "hrPrivateCaseEvent", "hrPrivateCase", "hrCommitteeChange", "hrCommitteeMember", "hrPrivateSettings"] as const;
async function clearHr() {
  for (const table of HR_TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
}
const noHolds = () => tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
/** As the Users screen does: the role they work in, and all they hold. */
async function setRole(who: Who, role: string, held: string[] = [role]) {
  const rows = await tenant.role.findMany({ where: { name: { in: [role, ...held] } } });
  const idOf = (name: string) => rows.find((r) => r.name === name)!.id;
  await tenant.user.update({ where: { id: ids[who] }, data: { roleId: idOf(role), userRoles: { deleteMany: {}, create: held.map((name) => ({ roleId: idOf(name) })) } }, select: { id: true } });
}
const noNotices = () => tenant.notification.deleteMany({ where: { userId: { in: everybody() } } });

/** Super admins the test database came with. They would review too, so they are switched off meanwhile. */
let others: string[] = [];
beforeAll(async () => {
  await openWorld();
  others = (await tenant.user.findMany({ where: { status: "ACTIVE", id: { not: ids.sup }, OR: [{ role: { name: "SUPER_ADMIN" } }, { userRoles: { some: { role: { name: "SUPER_ADMIN" } } } }] }, select: { id: true } })).map((u) => u.id);
  await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "INACTIVE" } });
  const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
  for (let i = 0; i < 3; i++) committee.push((await tenant.user.create({ data: { name: `Committee ${i} Example`, email: `committee-${i}-${ORG}@integration.test`, passwordHash: "x", status: "ACTIVE", accountType: "EMPLOYEE", roleId }, select: { id: true } })).id);
}, 120_000);
beforeEach(async () => {
  hr.on = false;
  fault.notices.clear();
  fault.deciding = null;
  await setRole("zed", "EMPLOYEE");
  await setRole("sup", "SUPER_ADMIN");
  await freshChats();
  await noHolds();
  // What the test before sent in the background has arrived by now.
  await new Promise((r) => setTimeout(r, 60));
  await noNotices();
  mail.sent.length = 0;
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "ACTIVE" } });
  await clearHr();
  await noHolds();
  await noNotices();
  await tenant.emailLog.deleteMany({ where: { template: { startsWith: "buddy." } } });
  await tenant.user.deleteMany({ where: { id: { in: committee } } });
  await closeWorld();
});

const report = (who: Who, chatId: number, seq: number, over: object = {}) => call(who, "post", `/chats/${chatId}/messages/${seq}/report`, { reason: "HARASSMENT", note: "Please look at this", ...over });
const list = async (who: Who, query = ""): Promise<BuddyReportList> => (await call(who, "get", `/reports${query}`).expect(200)).body;
const open = async (who: Who, id: string): Promise<BuddyReportView> => (await call(who, "get", `/reports/${id}`).expect(200)).body;
const decide = (who: Who, id: string, decision: string, over: object = { note: "Because of the rules" }) => call(who, "post", `/reports/${id}/decision`, { decision, ...over });
const waiting = async (who: Who): Promise<BuddyReportsWaiting> => (await call(who, "get", "/reports/waiting").expect(200)).body;
const newest = async () => (await tenant.buddyReport.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).id;
const notices = (who: Who, category = "buddy.report") => tenant.notification.findMany({ where: { category, userId: ids[who] }, orderBy: { createdAt: "asc" } });
const told = (who: Who, n: number, category?: string) => vi.waitFor(async () => expect(await notices(who, category)).toHaveLength(n), { timeout: 5_000, interval: 50 });
/** A group of Ana, Ben and Cara in which Ana wrote something Ben reports. */
async function reported(over: object = {}) {
  const chatId = await group("ana", ["ben", "cara"]);
  await sent("cara", chatId, "Good morning");
  await sent("ben", chatId, "Morning");
  const { seq } = await sent("ana", chatId, "You are useless");
  await report("ben", chatId, seq, over).expect(201);
  return { chatId, seq, id: await newest() };
}

describe("reporting", () => {
  it("is answered with the person's own report; once more while it is open is the same one; nobody in the chat is told", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ana", chatId, "You are useless");
    const before = await lastEvent();
    const first = await report("ben", chatId, seq).expect(201);
    expect(first.body).toEqual({ chatId, seq, reason: "HARASSMENT", at: expect.any(String), lookedAt: null });
    expect((await report("ben", chatId, seq, { reason: "SPAM" }).expect(200)).body).toEqual(first.body);
    expect((await Promise.all([report("cara", chatId, seq), report("cara", chatId, seq), report("cara", chatId, seq)])).map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(await tenant.buddyReport.count()).toBe(2);
    expect(await events(chatId, before)).toEqual([]);
    expect((await call("ben", "get", "/reports/mine").expect(200)).body.reports).toEqual([first.body]);
    expect((await call("ana", "get", "/reports/mine").expect(200)).body.reports).toEqual([]);
  });
  it("needs a message they can read, of somebody else, and is counted", async () => {
    const chatId = await group("ana", ["ben"]);
    const own = await sent("ben", chatId, "Mine");
    const gone = await sent("ana", chatId, "Gone");
    await call("ana", "delete", `/chats/${chatId}/messages/${gone.seq}`).expect(200);
    expect((await report("ben", chatId, own.seq)).status).toBe(409);
    expect((await report("ben", chatId, gone.seq)).body.code).toBe("BUDDY_MESSAGE_DELETED");
    // The line "Ana made the group".
    expect((await report("ben", chatId, 1)).body.code).toBe("BUDDY_REPORT_NOT_POSSIBLE");
    expect((await report("ben", chatId, 999)).status).toBe(404);
    expect((await report("zed", chatId, gone.seq)).body.code).toBe("BUDDY_NOT_FOUND");
    expect((await report("ben", chatId, own.seq, { reason: "BORING" })).status).toBe(422);
    const seqs: number[] = [];
    for (let i = 0; i < 21; i++) seqs.push((await sent("ana", chatId, `Rude ${i}`)).seq);
    for (const seq of seqs.slice(0, 20)) await report("ben", chatId, seq).expect(201);
    expect((await report("ben", chatId, seqs[20])).status).toBe(429);
  });
  it("somebody who left reports what they still see, and not what was written or edited later; somebody who joined copies nothing older", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const [seen, edited] = [await sent("ana", chatId, "Seen before"), await sent("ana", chatId, "First words")];
    await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    await call("ana", "patch", `/chats/${chatId}/messages/${edited.seq}`, { html: "<p>Later words</p>" }).expect(200);
    const later = await sent("ana", chatId, "After that");
    await report("ben", chatId, seen.seq).expect(201);
    expect((await report("ben", chatId, edited.seq)).status).toBe(409);
    expect((await report("ben", chatId, later.seq)).status).toBe(404);
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.zed] }).expect(200);
    const fresh = await sent("ana", chatId, "For the new one");
    await report("zed", chatId, fresh.seq).expect(201);
    const shown = await open("dev", await newest());
    expect(shown.earlier).toEqual([]);
    expect(JSON.stringify(shown)).not.toMatch(/Seen before|Later words|After that/);
  });
  it("up to five messages before it are copied, of the same thread", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    for (let i = 0; i < 7; i++) await sent("cara", chatId, `Line ${i}`);
    const root = await sent("cara", chatId, "The root");
    await sent("ana", chatId, "Outside");
    await sent("cara", chatId, "In the thread", { threadSeq: root.seq });
    const inThread = await sent("ana", chatId, "Rude in the thread", { threadSeq: root.seq });
    await report("ben", chatId, inThread.seq).expect(201);
    expect((await open("dev", await newest())).earlier.map((m) => m.html)).toEqual(["<p>The root</p>", "<p>In the thread</p>"]);
    const outside = await sent("ana", chatId, "Rude outside");
    await report("ben", chatId, outside.seq).expect(201);
    expect((await open("dev", await newest())).earlier.map((m) => m.html)).toEqual(["<p>Line 4</p>", "<p>Line 5</p>", "<p>Line 6</p>", "<p>The root</p>", "<p>Outside</p>"]);
  });
  it("still works where Buddy Chat was switched off, and not for an outside account", async () => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "Rude");
    await settings({ enabled: false });
    await report("ben", chatId, seq).expect(201);
    await setAccount("ben", "EXTERNAL");
    expect((await report("ben", chatId, seq)).status).toBe(403);
  });
  it("nothing of it is readable in the tables", async () => {
    await reported({ note: "My private note" });
    const rows = await tenant.$queryRaw<Record<string, unknown>[]>`SELECT * FROM \`BuddyReport\` r JOIN \`BuddyReportCopy\` c ON c.reportId = r.id`;
    const text = rows.map((row) => Object.values(row).map((v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : String(v))).join(" ")).join(" ");
    for (const word of ["HARASSMENT", "private note", "useless", "morning", "Lunch club"]) expect(text).not.toContain(word);
  });
});

describe("who may see reports", () => {
  it("only the reviewers: not the reporter, the reported person, others, or an ordinary admin", async () => {
    const { id } = await reported();
    await setRole("zed", "ADMIN");
    for (const who of ["ana", "ben", "cara", "zed"] as const) {
      const refused = [await call(who, "get", "/reports"), await call(who, "get", `/reports/${id}`), await call(who, "post", `/reports/${id}/reporter`, { why: "I want to know" }), await decide(who, id, "REMOVE")];
      expect(refused.map((r) => [r.status, r.body.code]), who).toEqual(Array(4).fill([403, "BUDDY_NOT_REVIEWER"]));
    }
    expect((await list("dev")).reports.map((r) => r.id)).toEqual([id]);
    expect(await tenant.buddyReportEvent.count()).toBe(0);
    await call("dev", "get", `/reports/${randomUUID()}`).expect(404);
    expect((await callAs(ids.dev, "get", `/reports/${id}`, undefined, `${ORG}-other`)).status).toBe(401);
  });
  it("a super admin reviews without being chosen, also while working in another role, and it opens no chat", async () => {
    await settings({ reportReviewerIds: [] });
    const { id, chatId } = await reported();
    expect(await waiting("sup")).toEqual({ mayReview: true, waiting: 1, needsReviewer: false });
    await told("sup", 1);
    expect((await list("sup")).reports.map((r) => r.id)).toEqual([id]);
    expect((await open("sup", id)).events.map((e) => [e.what, e.by.id])).toEqual([["OPENED", ids.sup]]);
    expect((await call("sup", "post", `/reports/${id}/reporter`, { why: "I want to know" }).expect(200)).body.reporter.id).toBe(ids.ben);
    for (const path of [`/chats/${chatId}`, `/chats/${chatId}/messages`]) expect((await call("sup", "get", path)).status).toBe(404);
    await setRole("sup", "EMPLOYEE", ["EMPLOYEE", "SUPER_ADMIN"]);
    expect((await open("sup", id)).id).toBe(id);
    await decide("sup", id, "NOTHING_WRONG").expect(200);
    // Nobody who was not chosen comes in with them.
    expect((await call("dev", "get", "/reports")).body.code).toBe("BUDDY_NOT_REVIEWER");
  });
  it("a super admin who lost the role, was switched off or has an outside account is refused at once", async () => {
    await settings({ reportReviewerIds: [] });
    const { id } = await reported();
    await open("sup", id);
    const tries = async () => [await call("sup", "get", "/reports"), await call("sup", "get", `/reports/${id}`), await call("sup", "post", `/reports/${id}/reporter`, { why: "I want to know" }), await decide("sup", id, "REMOVE")];
    await setRole("sup", "ADMIN");
    expect((await tries()).map((r) => r.body.code)).toEqual(Array(4).fill("BUDDY_NOT_REVIEWER"));
    expect(await waiting("sup")).toEqual({ mayReview: false, waiting: null, needsReviewer: false });
    await setRole("sup", "SUPER_ADMIN");
    await setAccount("sup", "EXTERNAL");
    expect((await tries()).map((r) => r.body.code)).toEqual(Array(4).fill("BUDDY_NOT_REVIEWER"));
    expect(await waiting("sup")).toEqual({ mayReview: false, waiting: 1, needsReviewer: true });
    await setAccount("sup", "EMPLOYEE");
    await setStatus("sup", "INACTIVE");
    for (const answer of await tries()) expect(answer.status).toBeGreaterThanOrEqual(401);
    expect(await tenant.buddyReportEvent.count()).toBe(1);
  });
  it("the only super admin sees and decides nothing about their own message or report, and is told to add somebody", async () => {
    await settings({ reportReviewerIds: [] });
    const chatId = await group("sup", ["ben"]);
    const { seq } = await sent("sup", chatId, "Work faster");
    const other = await sent("ben", chatId, "No");
    await report("ben", chatId, seq).expect(201);
    await report("sup", chatId, other.seq).expect(201);
    expect(await waiting("sup")).toEqual({ mayReview: true, waiting: 0, needsReviewer: true });
    expect((await list("sup")).reports).toEqual([]);
    for (const { id } of await tenant.buddyReport.findMany()) for (const answer of [await call("sup", "get", `/reports/${id}`), await call("sup", "post", `/reports/${id}/reporter`, { why: "I want to know" }), await decide("sup", id, "NOTHING_WRONG")]) expect(answer.body.code).toBe("BUDDY_REPORT_NOT_FOUND");
    expect(await notices("sup")).toEqual([]);
    await settings({ reportReviewerIds: [ids.dev] });
    expect((await list("dev")).reports).toHaveLength(2);
    expect((await waiting("sup")).needsReviewer).toBe(false);
  });
  it("whoever is chosen sees them as well; others learn nothing", async () => {
    const { id } = await reported();
    expect(await waiting("dev")).toEqual({ mayReview: true, waiting: 1, needsReviewer: false });
    for (const who of ["ana", "ben", "zed"] as const) expect(await waiting(who)).toEqual({ mayReview: false, waiting: null, needsReviewer: false });
    expect((await open("dev", id)).id).toBe(id);
  });
  it("a reviewer can work without the switch, the plan or the role's module, and no longer once they left or have an outside account", async () => {
    const { id } = await reported();
    await settings({ enabled: false });
    await open("dev", id);
    await settings();
    await putInPlan(false);
    await denyRole("MANAGER");
    await open("dev", id);
    expect((await waiting("dev")).mayReview).toBe(true);
    await setAccount("dev", "EXTERNAL");
    expect((await call("dev", "get", "/reports")).status).toBe(403);
    await setAccount("dev", "EMPLOYEE");
    await setStatus("dev", "INACTIVE");
    expect((await call("dev", "get", "/reports")).status).toBeGreaterThanOrEqual(401);
  });
  it("for the author and for the reporter the report does not exist, whatever they try; another reviewer decides", async () => {
    await settings({ reportReviewerIds: [ids.ana, ids.ben, ids.dev] });
    const { id, chatId } = await reported();
    for (const who of ["ana", "ben"] as const) {
      expect((await list(who)).reports).toEqual([]);
      expect(await waiting(who)).toEqual({ mayReview: true, waiting: 0, needsReviewer: false });
      const none = await call(who, "get", `/reports/${randomUUID()}`);
      for (const answer of [await call(who, "get", `/reports/${id}`), await call(who, "post", `/reports/${id}/reporter`, { why: "I want to know" }), await decide(who, id, "NOTHING_WRONG")]) expect([answer.status, answer.body]).toEqual([404, none.body]);
      expect(await notices(who)).toEqual([]);
    }
    await told("dev", 1);
    expect(await tenant.buddyReportEvent.count()).toBe(0);
    await decide("dev", id, "NOTHING_WRONG").expect(200);
    // Decided, it is still not theirs to see.
    expect((await list("ana", "?state=DECIDED")).reports).toEqual([]);
    expect((await call("ben", "get", `/reports/${id}`)).status).toBe(404);
    expect((await messages("ana", chatId)).messages.at(-1)!.deleted).toBeNull();
  });
  it("whoever reported a message sees no other report of it and decides none", async () => {
    await settings({ reportReviewerIds: [ids.dev, ids.zed] });
    const chatId = await group("ana", ["ben", "dev"]);
    const { seq } = await sent("ana", chatId, "You are useless");
    const other = await sent("ana", chatId, "And slow");
    await report("ben", chatId, seq).expect(201);
    const bens = await newest();
    await report("ben", chatId, other.seq).expect(201);
    const second = await newest();
    expect((await list("dev")).reports).toHaveLength(2);
    await report("dev", chatId, seq).expect(201);
    expect((await list("dev")).reports.map((r) => r.id)).toEqual([second]);
    expect(await waiting("dev")).toMatchObject({ mayReview: true, waiting: 1 });
    for (const answer of [await call("dev", "get", `/reports/${bens}`), await call("dev", "post", `/reports/${bens}/reporter`, { why: "I want to know" }), await decide("dev", bens, "REMOVE")]) expect([answer.status, answer.body.code]).toEqual([404, "BUDDY_REPORT_NOT_FOUND"]);
    await decide("zed", bens, "NOTHING_WRONG").expect(200);
    expect((await list("dev", "?state=DECIDED")).reports).toEqual([]);
  });
  it("an account the app made for itself reviews nothing, chosen or not", async () => {
    const { email } = await tenant.user.findUniqueOrThrow({ where: { id: ids.dev }, select: { email: true } });
    await tenant.user.update({ where: { id: ids.dev }, data: { email: `robot-${ORG}${SYSTEM_ACCOUNT_DOMAIN}` }, select: { id: true } });
    try {
      await reported();
      expect((await call("dev", "get", "/reports")).body.code).toBe("BUDDY_NOT_REVIEWER");
      await told("sup", 1);
      expect(await notices("dev")).toEqual([]);
    } finally {
      await tenant.user.update({ where: { id: ids.dev }, data: { email }, select: { id: true } });
    }
  });
  it("with nobody left to decide it, super admins learn that somebody else has to be chosen, and the new one is told", async () => {
    await setAccount("sup", "EXTERNAL");
    await settings({ reportReviewerIds: [ids.ana] });
    const { id } = await reported();
    expect(await waiting("sup")).toEqual({ mayReview: false, waiting: 1, needsReviewer: true });
    expect(await waiting("ana")).toEqual({ mayReview: true, waiting: 0, needsReviewer: false });
    await inOrg(() => tellReviewers());
    expect((await tenant.buddyReport.findUniqueOrThrow({ where: { id } })).toldAt).toBeNull();
    await settings({ reportReviewerIds: [ids.ana, ids.dev] });
    await inOrg(() => tellReviewers());
    await told("dev", 1);
    expect(await notices("ana")).toEqual([]);
  });
});

describe("what a reviewer sees", () => {
  it("the author by name, others by number, the text and what happened to it; every opening is written down first", async () => {
    const { id, chatId, seq } = await reported();
    const seen = await open("dev", id);
    expect(seen).toMatchObject({ id, reason: "HARASSMENT", note: "Please look at this", author: { id: ids.ana, name: "Ana Example" }, chatName: "Lunch club", chatKind: "GROUP", now: "THERE", decision: null, hrKinds: [], asRemoved: null });
    expect(seen.message).toMatchObject({ seq, from: "AUTHOR", html: "<p>You are useless</p>" });
    expect(seen.earlier.map((m) => [m.from, m.html])).toEqual([[1, "<p>Good morning</p>"], [2, "<p>Morning</p>"]]);
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(`${ids.ben}|${ids.cara}|Ben Example|Cara Example`));
    expect(seen.events.map((e) => [e.what, e.by.id])).toEqual([["OPENED", ids.dev]]);
    await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>You are great</p>" }).expect(200);
    const again = await open("dev", id);
    expect([again.now, again.message.html, again.events.length]).toEqual(["EDITED", "<p>You are useless</p>", 2]);
    await call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200);
    expect(await open("dev", id)).toMatchObject({ now: "GONE", message: { html: "<p>You are useless</p>" } });
  });
  it("when the opening can't be written down, there is no answer", async () => {
    const { id } = await reported();
    const client = await appClient();
    vi.spyOn(client.buddyReportEvent, "create").mockRejectedValue(new Error("database down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = await call("dev", "get", `/reports/${id}`);
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain("useless");
  });
  it("in a chat of two a mention does not name the reporter", async () => {
    const chatId = await direct("ana", "ben");
    const said = await call("ana", "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: `<p>Listen <span data-mention-id="${ids.ben}" data-mention-label="x">@x</span> you fool</p>` }).expect(201);
    expect(said.body.message.html).toContain("Ben Example");
    await report("ben", chatId, said.body.message.seq).expect(201);
    const seen = await open("dev", await newest());
    expect(seen).toMatchObject({ chatKind: "DIRECT", chatName: null });
    expect(seen.message.html).toContain("@someone");
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(`${ids.ben}|Ben Example`));
  });
  it("the reporter's name only with a reason, which is written down for other reviewers", async () => {
    await settings({ reportReviewerIds: [ids.dev, ids.zed] });
    const { id } = await reported();
    expect((await call("dev", "post", `/reports/${id}/reporter`, { why: " " })).status).toBe(422);
    expect((await call("dev", "post", `/reports/${id}/reporter`, { why: "To ask what happened" }).expect(200)).body).toMatchObject({ reporter: { id: ids.ben, name: "Ben Example" } });
    const seen = await open("zed", id);
    expect(seen.events.map((e) => [e.what, e.by.id, e.note])).toEqual([["OPENED", ids.zed, null], ["NAME_ASKED", ids.dev, "To ask what happened"]]);
    expect(JSON.stringify(seen)).not.toContain(ids.ben);
  });
  it("the list by pages, the oldest open one first", async () => {
    const chatId = await group("ana", ["ben"]);
    for (let i = 0; i < 12; i++) await report("ben", chatId, (await sent("ana", chatId, `Rude ${i}`)).seq).expect(201);
    const first = await list("dev", "?limit=10");
    const second = await list("dev", `?limit=10&cursor=${first.cursor}`);
    expect([first.reports.length, second.reports.length, second.cursor]).toEqual([10, 2, null]);
    const all = [...first.reports, ...second.reports];
    expect(new Set(all.map((r) => r.id)).size).toBe(12);
    expect(all.map((r) => r.at)).toEqual(all.map((r) => r.at).sort());
    await decide("dev", all[3].id, "NOTHING_WRONG", {}).expect(200);
    expect((await list("dev", "?state=DECIDED")).reports).toMatchObject([{ id: all[3].id, decision: "NOTHING_WRONG", decidedAt: expect.any(String) }]);
  });
});

describe("the decisions", () => {
  it("nothing wrong: the reporter learns that somebody looked, never what was decided; the author learns nothing", async () => {
    const { id, chatId } = await reported();
    await told("dev", 1);
    await decide("dev", id, "NOTHING_WRONG", { note: "A joke between friends" }).expect(200);
    await told("ben", 1, "buddy.report_looked_at");
    const [notice] = await notices("ben", "buddy.report_looked_at");
    expect(JSON.stringify([notice.title, notice.body])).not.toMatch(/joke|wrong|Ana/i);
    const mine = (await call("ben", "get", "/reports/mine").expect(200)).body.reports[0];
    expect(Object.keys(mine).sort()).toEqual(["at", "chatId", "lookedAt", "reason", "seq"]);
    expect(mine.lookedAt).not.toBeNull();
    expect(await tenant.notification.count({ where: { userId: ids.ana } })).toBe(0);
    expect((await decide("dev", id, "REMOVE")).body.code).toBe("BUDDY_REPORT_DECIDED");
    // The person can report it again now.
    await report("ben", chatId, (await messages("ben", chatId)).messages.at(-1)!.seq).expect(201);
  });
  it("dealt with elsewhere: the message stays, and the note says where", async () => {
    const { id } = await reported();
    expect((await decide("dev", id, "DEALT_WITH", {})).status).toBe(422);
    expect((await decide("dev", id, "DEALT_WITH", { note: "Her manager talks to both" }).expect(200)).body).toMatchObject({ decision: "DEALT_WITH", now: "THERE" });
    expect((await list("dev", "?state=DECIDED")).reports).toMatchObject([{ id, decision: "DEALT_WITH" }]);
    await told("ben", 1, "buddy.report_looked_at");
    expect(JSON.stringify(await notices("ben", "buddy.report_looked_at"))).not.toMatch(/elsewhere|manager/i);
  });
  it("remove: gone for everybody at once and nobody is told by whom, the copy stays, also of a text that was edited since", async () => {
    const { id, chatId, seq } = await reported();
    await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>You are worse</p>" }).expect(200);
    const before = await lastEvent();
    expect((await decide("dev", id, "REMOVE", {})).status).toBe(422);
    const seen: BuddyReportView = (await decide("dev", id, "REMOVE").expect(200)).body;
    expect(seen).toMatchObject({ now: "GONE", decision: "REMOVE", message: { html: "<p>You are useless</p>" }, asRemoved: { html: "<p>You are worse</p>" } });
    expect(await events(chatId, before)).not.toEqual([]);
    for (const who of ["ana", "ben", "cara"] as const) expect((await messages(who, chatId)).messages.at(-1)).toMatchObject({ seq, html: null, deleted: { byId: null } });
    expect(await tenant.auditLog.count({ where: { actorId: ids.dev } })).toBe(0);
  });
  it("remove works in a chat on legal hold, where nobody else can delete, and on a message that is gone already", async () => {
    const { id, chatId, seq } = await reported();
    await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.ana, status: "HELD", exitDay: new Date(), nextDueOn: new Date() }, select: { id: true } });
    const own = await call("ana", "delete", `/chats/${chatId}/messages/${seq}`);
    expect([own.status, own.body.code]).toEqual([409, "BUDDY_NOT_CHANGEABLE"]);
    expect((await messages("ben", chatId)).messages.at(-1)).toMatchObject({ seq, html: "<p>You are useless</p>" });
    await decide("dev", id, "REMOVE").expect(200);
    expect(await tenant.buddyMessage.findUniqueOrThrow({ where: { chatId_seq: { chatId, seq } }, select: { bodyEnc: true } })).toEqual({ bodyEnc: null });
    expect((await open("dev", id)).message.html).toBe("<p>You are useless</p>");
  });
  it("of two reviewers at the same moment one decides, and the other is told so", async () => {
    await settings({ reportReviewerIds: [ids.dev, ids.zed] });
    const { id } = await reported();
    const answers = await Promise.all([decide("dev", id, "REMOVE"), decide("zed", id, "NOTHING_WRONG"), decide("dev", id, "NOTHING_WRONG")]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
    expect(await tenant.buddyReportEvent.count({ where: { what: "DECIDED" } })).toBe(1);
  });
  describe("pass to HR", () => {
    beforeEach(async () => {
      await clearHr();
      hr.on = true;
      await tenant.hrCommitteeMember.createMany({ data: committee.map((personId, i) => ({ personId, liveKey: personId, role: i === 0 ? "PRESIDING" : "MEMBER", kinds: ["POSH", "GRIEVANCE"], everKinds: ["POSH", "GRIEVANCE"] })) });
    });
    it("makes a private case about the author, raised by the reviewer, without the reporter's name", async () => {
      const { id, chatId, seq } = await reported();
      expect((await open("dev", id)).hrKinds).toEqual(["POSH", "GRIEVANCE"]);
      const seen: BuddyReportView = (await decide("dev", id, "PASS_TO_HR", { note: "This keeps happening", kind: "GRIEVANCE" }).expect(200)).body;
      expect(seen).toMatchObject({ decision: "PASS_TO_HR", now: "THERE" });
      const made = await tenant.hrPrivateCase.findMany({ select: { id: true } });
      expect(made).toHaveLength(1);
      const read = await inOrg(() => getPrivateReport({ id: committee[0], role: "EMPLOYEE", permissions: [] } as never, made[0].id));
      expect(read.about?.people.map((p) => JSON.stringify(p)).join()).toContain(ids.ana);
      expect(read.details).toContain("You are useless");
      expect(read.details).toContain("This keeps happening");
      expect(JSON.stringify(read)).not.toMatch(new RegExp(`${ids.ben}|Ben Example`));
      expect((await messages("ana", chatId)).messages.at(-1)).toMatchObject({ seq, deleted: null });
    });
    const asMember = (personId: string) => ({ id: personId, role: "EMPLOYEE", permissions: [] }) as never;
    const joinCommittee = (who: Who) => tenant.hrCommitteeMember.create({ data: { personId: ids[who], liveKey: ids[who], role: "MEMBER", kinds: ["POSH", "GRIEVANCE"], everKinds: ["POSH", "GRIEVANCE"] }, select: { id: true } });
    it("whoever reported it and is on the committee never gets the case, and nothing in it says why", async () => {
      const { id: benOnIt } = await joinCommittee("ben");
      const { id, chatId, seq } = await reported();
      // Cara reported the same message, and joins the committee later.
      await report("cara", chatId, seq).expect(201);
      await decide("dev", id, "PASS_TO_HR", { note: "This keeps happening", kind: "GRIEVANCE" }).expect(200);
      const { id: caseId } = await tenant.hrPrivateCase.findFirstOrThrow({ select: { id: true } });
      await expect(inOrg(() => getPrivateReport(asMember(ids.ben), caseId))).rejects.toMatchObject({ statusCode: 404 });
      const { id: caraOnIt } = await joinCommittee("cara");
      const seen = await inOrg(() => getPrivateReport(asMember(committee[0]), caseId));
      expect(JSON.stringify(seen)).not.toMatch(new RegExp(`${ids.ben}|${ids.cara}|Ben Example|Cara Example|${benOnIt}|${caraOnIt}|keptOut`));
      for (const memberId of [benOnIt, caraOnIt]) await expect(inOrg(() => letIntoPrivateReport(asMember(committee[0]), caseId, { version: seen.version, memberId }))).rejects.toMatchObject({ message: "This member cannot be let in." });
      // Somebody who has nothing to do with it can be let in.
      const { id: zedOnIt } = await joinCommittee("zed");
      await inOrg(() => letIntoPrivateReport(asMember(committee[0]), caseId, { version: seen.version, memberId: zedOnIt }));
      expect((await inOrg(() => getPrivateReport(asMember(ids.zed), caseId))).id).toBe(caseId);
    });
    it("when only the reporter could read the case, none is made, and the reviewer is not told the reason", async () => {
      await tenant.hrCommitteeMember.deleteMany({});
      await tenant.hrCommitteeMember.create({ data: { personId: ids.ben, liveKey: ids.ben, role: "PRESIDING", kinds: ["POSH", "GRIEVANCE"], everKinds: ["POSH", "GRIEVANCE"] } });
      const { id } = await reported();
      const refused = await decide("dev", id, "PASS_TO_HR", { note: "Please look", kind: "GRIEVANCE" });
      expect([refused.status, refused.body.code]).toEqual([409, "BUDDY_REPORT_HR_CLOSED"]);
      expect(await tenant.hrPrivateCase.count()).toBe(0);
      expect((await tenant.buddyReport.findUniqueOrThrow({ where: { id } })).state).toBe("OPEN");
    });
    it.each<[string, (tx: unknown) => Promise<void>]>([
      ["a fault", async () => {
        throw new Error("database down");
      }],
      // What the database sees when the server stops: the connection is gone, and nobody says commit.
      ["a server that stops", async (tx) => {
        const [{ id }] = await (tx as typeof tenant).$queryRaw<{ id: bigint }[]>`SELECT CONNECTION_ID() AS id`;
        await tenant.$executeRawUnsafe(`KILL ${id}`).catch(() => undefined);
      }]
    ])("%s between the case and the decision leaves neither, and the next try makes one case", async (_name, happens) => {
      const { id } = await reported();
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      fault.deciding = happens;
      expect((await decide("dev", id, "PASS_TO_HR", { note: "Please look", kind: "POSH" })).status).toBeGreaterThanOrEqual(500);
      expect([await tenant.hrPrivateCase.count(), (await tenant.buddyReport.findUniqueOrThrow({ where: { id } })).state]).toEqual([0, "OPEN"]);
      fault.deciding = null;
      await decide("dev", id, "PASS_TO_HR", { note: "Please look", kind: "POSH" }).expect(200);
      expect(await tenant.hrPrivateCase.count()).toBe(1);
      expect(await tenant.buddyReportEvent.count({ where: { what: "DECIDED" } })).toBe(1);
    });
    it("twice at once makes one case; and when HR can't take it, the report stays open", async () => {
      await settings({ reportReviewerIds: [ids.dev, ids.zed] });
      const { id } = await reported();
      const both = await Promise.all((["dev", "zed"] as const).map((who) => decide(who, id, "PASS_TO_HR", { note: "Please look", kind: "POSH" })));
      expect(both.map((a) => a.status).sort()).toEqual([200, 409]);
      expect(await tenant.hrPrivateCase.count()).toBe(1);
      const second = await reported();
      hr.on = false;
      expect((await decide("dev", second.id, "PASS_TO_HR", { note: "Please look", kind: "POSH" })).body.code).toBe("BUDDY_REPORT_HR_CLOSED");
      expect(await tenant.buddyReport.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ state: "OPEN", passingTo: null });
      await decide("dev", second.id, "NOTHING_WRONG").expect(200);
    });
  });
});

describe("telling the reviewers", () => {
  it("at once when a report comes in, without a word of it, and once more after two days, whichever server looks", async () => {
    await settings({ reportReviewerIds: [ids.dev, ids.zed] });
    const { id } = await reported();
    await told("dev", 1);
    await told("zed", 1);
    await vi.waitFor(() => expect(mail.sent.filter((m) => /chat-(dev|zed)-/.test(m.to))).toHaveLength(2), { timeout: 10_000 });
    const all = JSON.stringify([await notices("dev"), mail.sent]);
    expect(all).not.toMatch(/useless|Ana Example|Ben Example|Lunch club|HARASSMENT|look at this/);
    expect(all).toContain("/app/chat/safety");
    await Promise.all([inOrg(() => tellReviewers()), inOrg(() => tellReviewers())]);
    expect(await notices("dev")).toHaveLength(1);
    const later = new Date(Date.now() + 2 * DAY + 60_000);
    await Promise.all([inOrg(() => tellReviewers(later)), inOrg(() => tellReviewers(later)), inOrg(() => tellReviewers(later))]);
    expect(await notices("dev")).toHaveLength(2);
    await inOrg(() => tellReviewers(new Date(later.getTime() + 9 * DAY)));
    expect(await notices("dev")).toHaveLength(2);
    await decide("zed", id, "NOTHING_WRONG").expect(200);
  });
  it("somebody who could not be told is told the next minute, and nobody else a second time", async () => {
    await settings({ reportReviewerIds: [ids.dev, ids.zed] });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fault.notices.add(ids.zed);
    const { id } = await reported();
    await told("dev", 1);
    await vi.waitFor(async () => expect((await tenant.buddyReport.findUniqueOrThrow({ where: { id } })).toldAt).toBeNull(), { timeout: 5_000, interval: 50 });
    await inOrg(() => tellReviewers());
    expect([(await notices("dev")).length, (await notices("sup")).length, (await notices("zed")).length]).toEqual([1, 1, 0]);
    fault.notices.clear();
    await inOrg(() => tellReviewers());
    await inOrg(() => tellReviewers());
    expect([(await notices("dev")).length, (await notices("sup")).length, (await notices("zed")).length]).toEqual([1, 1, 1]);
    // The log of the report shows none of it.
    expect((await open("dev", id)).events.map((e) => e.what)).toEqual(["OPENED"]);
  });
  it("goes on while Buddy Chat is off: at once, and again after two days", async () => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "You are useless");
    await settings({ enabled: false });
    await report("ben", chatId, seq).expect(201);
    const id = await newest();
    await told("dev", 1);
    const later = Date.now() + 2 * DAY + 60_000;
    await watchAll(new Date(later));
    await countsFinished();
    await told("dev", 2);
    // Nobody counts anything there, and the super admin gets no alert.
    expect(await notices("sup", "buddy.alert")).toEqual([]);
    await decide("dev", id, "NOTHING_WRONG").expect(200);
    await watchAll(new Date(later + DAY));
    expect(await notices("dev")).toHaveLength(2);
  });
  it("a super admin learns nothing of a report about their own message, or of one they made, as long as somebody else can act", async () => {
    await setRole("zed", "SUPER_ADMIN");
    await settings({ reportReviewerIds: [] });
    const look = async (ms: number) => {
      await inOrg(() => watchWorkspace(ORG, new Date(Date.now() + ms)));
    };
    const problems = async (who: Who) => ((await call(who, "get", "/dashboard?days=7").expect(200)).body.problems as { code: string }[]).map((p) => p.code).filter((code) => code === "REVIEWERS" || code === "REPORTS");
    const chatId = await group("sup", ["ben"]);
    const { seq } = await sent("sup", chatId, "Work faster");
    await report("ben", chatId, seq).expect(201);
    const about = await newest();
    await told("zed", 1);
    await look(2 * DAY + 60_000);
    await vi.waitFor(async () => expect(await notices("zed", "buddy.alert")).toHaveLength(1), { timeout: 5_000 });
    expect(await problems("zed")).toEqual(["REPORTS"]);
    expect(await problems("sup")).toEqual([]);
    expect(await waiting("sup")).toEqual({ mayReview: true, waiting: 0, needsReviewer: false });
    // The other one is still a super admin, and may not review any more: they are the one who can choose somebody.
    await setAccount("zed", "EXTERNAL");
    await look(2 * DAY + 2 * 60_000);
    await vi.waitFor(async () => expect((await notices("zed", "buddy.alert")).length).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
    expect(await waiting("sup")).toEqual({ mayReview: true, waiting: 0, needsReviewer: false });
    expect(await problems("sup")).toEqual([]);
    for (const category of ["buddy.alert", "buddy.report"]) expect(await notices("sup", category)).toEqual([]);
    expect(mail.sent.filter((m) => /chat-sup-/.test(JSON.stringify([m.to, m.bcc ?? ""])))).toEqual([]);
    // Solved: nobody who knew nothing of it is told that it is over.
    await setAccount("zed", "EMPLOYEE");
    await decide("zed", about, "NOTHING_WRONG").expect(200);
    await look(2 * DAY + 10 * 60_000);
    await look(2 * DAY + 60 * 60_000);
    expect(await notices("sup", "buddy.alert")).toEqual([]);
    // With nobody else, the only super admin has to be told: somebody must be chosen.
    await setRole("zed", "EMPLOYEE");
    await report("ben", chatId, (await sent("sup", chatId, "Even faster")).seq).expect(201);
    expect((await waiting("sup")).needsReviewer).toBe(true);
    // Of the same kind of problem the last alert, to the other one, is a day old by then.
    await look(3 * DAY + 120 * 60_000);
    await vi.waitFor(async () => expect(await notices("sup", "buddy.alert")).toHaveLength(1), { timeout: 5_000 });
    expect(await problems("sup")).toEqual(["REVIEWERS"]);
  });
  it("super admins get alerts: nobody reviews, a report waits too long, and both are solved again", async () => {
    const look = (ms: number) => inOrg(() => watchWorkspace(ORG, new Date(Date.now() + ms)));
    const problems = async () => ((await call("sup", "get", "/dashboard?days=7").expect(200)).body.problems as { code: string; alertOn: boolean }[]).filter((p) => p.code === "REVIEWERS" || p.code === "REPORTS");
    const { id } = await reported();
    await look(0);
    expect(await problems()).toEqual([]);
    await settings({ reportReviewerIds: [] });
    await look(30_000);
    // The super admin reviews.
    expect(await problems()).toEqual([]);
    await setAccount("sup", "EXTERNAL");
    await look(60_000);
    expect(await problems()).toMatchObject([{ code: "REVIEWERS" }]);
    await vi.waitFor(async () => expect((await notices("sup", "buddy.alert")).map((n) => n.title)).toHaveLength(1), { timeout: 5_000 });
    expect(JSON.stringify(await notices("sup", "buddy.alert"))).not.toMatch(/useless|Ana Example|Ben Example/);
    await settings();
    // Solved after a quiet time.
    await look(2 * DAY + 60 * 60_000);
    await look(2 * DAY + 95 * 60_000);
    expect((await problems()).map((p) => p.code)).toEqual(["REPORTS"]);
    await decide("dev", id, "NOTHING_WRONG").expect(200);
    await look(2 * DAY + 100 * 60_000);
    await look(2 * DAY + 135 * 60_000);
    expect(await problems()).toEqual([]);
  });
});

describe("how long, and a person's own data", () => {
  const night = (days: number) => inOrg(() => runBuddyNight(ORG, new Date(Date.now() + days * DAY)));
  it("go a year after the decision, with everything in them; an open one stays, and so does one of a chat on legal hold", async () => {
    await settings({ retentionDays: null });
    const [decided, stillOpen, held] = [await reported(), await reported(), await reported()];
    for (const { id } of [decided, held]) await decide("dev", id, "NOTHING_WRONG").expect(200);
    // Only the third chat is held: Zed was in it.
    await call("ana", "post", `/chats/${held.chatId}/members`, { userIds: [ids.zed] }).expect(200);
    await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.zed, status: "HELD", exitDay: new Date(), nextDueOn: new Date() }, select: { id: true } });
    const left = async () => (await tenant.buddyReport.findMany({ select: { id: true } })).map((r) => r.id).sort();
    await night(364);
    expect(await left()).toHaveLength(3);
    await night(366);
    expect(await left()).toEqual([stillOpen.id, held.id].sort());
    expect(await tenant.buddyReportCopy.count({ where: { reportId: decided.id } })).toBe(0);
    await noHolds();
    await night(366);
    expect(await left()).toEqual([stillOpen.id]);
  });
  it("the year counts also while Buddy Chat is off, and there a chat on legal hold keeps its reports too", async () => {
    const [decided, stillOpen, held] = [await reported(), await reported(), await reported()];
    for (const { id } of [decided, held]) await decide("dev", id, "NOTHING_WRONG").expect(200);
    await call("ana", "post", `/chats/${held.chatId}/members`, { userIds: [ids.zed] }).expect(200);
    await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.zed, status: "HELD", exitDay: new Date(), nextDueOn: new Date() }, select: { id: true } });
    const messagesBefore = await tenant.buddyMessage.count();
    await settings({ enabled: false, retentionDays: 30 });
    await night(366);
    expect((await tenant.buddyReport.findMany({ select: { id: true } })).map((r) => r.id).sort()).toEqual([stillOpen.id, held.id].sort());
    expect(await tenant.buddyMessage.count()).toBe(messagesBefore);
    await noHolds();
    await night(366);
    expect((await tenant.buddyReport.findMany({ select: { id: true } })).map((r) => r.id)).toEqual([stillOpen.id]);
  });
  it("the copy outlives the message", async () => {
    await settings({ retentionDays: 30 });
    const { id, chatId } = await reported();
    await tenant.buddyMessage.updateMany({ where: { chatId }, data: { sentAt: new Date(Date.now() - 40 * DAY) } });
    await night(0);
    expect(await tenant.buddyMessage.count({ where: { chatId } })).toBe(0);
    expect(await open("dev", id)).toMatchObject({ now: "GONE", message: { html: "<p>You are useless</p>" } });
    await decide("dev", id, "REMOVE").expect(200);
  });
  const erase = (who: Who) => inOrg(() => tenant.$transaction((tx) => eraseBuddyTx(tx, ids[who], new Date())));
  it("erasing the author takes the report away; erasing somebody else empties their copies; erasing the reporter leaves the report without them", async () => {
    const { id } = await reported();
    await erase("cara");
    expect((await open("dev", id)).earlier.map((m) => m.html)).toEqual([null, "<p>Morning</p>"]);
    await erase("ben");
    const seen = await open("dev", id);
    expect([seen.note, seen.earlier.map((m) => m.html), seen.message.html]).toEqual([null, [null, null], "<p>You are useless</p>"]);
    expect((await call("dev", "post", `/reports/${id}/reporter`, { why: "To ask them" }).expect(200)).body).toEqual({ reporter: null });
    await decide("dev", id, "NOTHING_WRONG").expect(200);
    await erase("ana");
    expect(await tenant.buddyReport.count()).toBe(0);
    for (const who of ["ana", "ben", "cara"] as const) expect(await inOrg(() => buddyEraseItems(tenant, ids[who])), who).toEqual([]);
  });
  it("the file of a person's own data has the reports they made and says nothing of one about them", async () => {
    const { chatId } = await reported({ note: "My own words" });
    const ben = await inOrg(() => buddyForExport("self", ids.ben));
    expect(ben.rows.filter((r) => r.kind === "Your report of a message")).toEqual([expect.objectContaining({ chat: `Group ${chatId}`, text: "Harassment: My own words" })]);
    expect(JSON.stringify(ben)).not.toMatch(/useless|Ana/);
    const ana = await inOrg(() => buddyForExport("self", ids.ana));
    expect(JSON.stringify(ana)).not.toMatch(/report|Harassment|own words/i);
  });
  it("blocking somebody changes nothing about reporting them", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = await sent("ana", chatId, "Rude words");
    await contact("ben", "ana", "BLOCK").expect(200);
    expect((await send("ana", chatId, "More")).status).toBeGreaterThanOrEqual(201);
    await report("ben", chatId, seq).expect(201);
    expect((await view("ben", chatId)).sendBlock).toBe("YOU_BLOCKED");
  });
});
