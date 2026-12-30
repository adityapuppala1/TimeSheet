/**
 * What the security review of Buddy Chat found, each closed and kept closed: legal hold, what a former member still sees, one busy chat,
 * hostile text, limits, and who is told what. Over HTTP against the throwaway test databases. Invented people only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buddyHealth } from "../../src/services/buddy/live/health.js";
import { linesOpen } from "../../src/services/buddy/line.js";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import { eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { HR_TX_OPTIONS } from "../../src/services/hr-change/hr-change.service.js";
import { eraseHrSubjectTx, planHrErase } from "../../src/services/hr-retention/anonymiser.js";
import { appClient, call, closeWorld, contact, denyRole, direct, events, freshChats, group, ids, inOrg, lastEvent, list, messages, openWorld, ORG, send, sent, setStatus, tenant, text, view, type Who } from "../helpers/buddy-world.js";

const cases = { subjectUserId: { in: [] as string[] } };
beforeAll(async () => {
  await openWorld();
  cases.subjectUserId.in = Object.values(ids);
});
beforeEach(async () => {
  await freshChats();
  await tenant.hrRetentionCase.deleteMany({ where: cases });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await tenant.hrRetentionCase.deleteMany({ where: cases });
  await closeWorld();
});

const DAY = 86_400_000;
const hold = (who: Who) => tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids[who], status: "HELD", exitDay: new Date(Date.now() - 10 * DAY), nextDueOn: new Date(Date.now() + 300 * DAY) }, select: { id: true } });
const endHold = (id: string) => tenant.hrRetentionCase.update({ where: { id }, data: { status: "OPEN" }, select: { id: true } });
const react = (who: Who, chatId: number, seq: number, emoji: string, on = true) => call(who, "put", `/chats/${chatId}/messages/${seq}/reactions`, { emoji, on });
const edit = (who: Who, chatId: number, seq: number, words: string) => call(who, "patch", `/chats/${chatId}/messages/${seq}`, { html: `<p>${words}</p>` });
const changes = async (who: Who, chatId: number, after: number, limit = 50) => (await call(who, "get", `/chats/${chatId}/changes?after=${after}&limit=${limit}`).expect(200)).body as { messages: { seq: number; html: string | null; changeSeq: number }[]; more: boolean; changeSeq: number };

describe("a chat on legal hold", () => {
  /** Ana wrote with Ben. Ben is on hold. */
  async function held() {
    const chatId = await group("ana", ["ben", "cara"]);
    const mine = await sent("ana", chatId, "Evidence");
    const free = await direct("ana", "dev");
    await sent("ana", free, "Elsewhere");
    await tenant.user.update({ where: { id: ids.ana }, data: { status: "INACTIVE", lastWorkingDate: new Date("2000-01-31") }, select: { id: true } });
    return { chatId, mine, free, holdId: (await hold("ben")).id };
  }
  const subject = () => ({ kind: "USER", userId: ids.ana }) as const;
  const day = new Date().toISOString().slice(0, 10);
  async function hrCase() {
    const { id: caseId, ...caseRow } = await tenant.hrRetentionCase.create({ data: { openKey: `USER:${ids.ana}`, subjectKind: "USER", subjectUserId: ids.ana, exitDay: new Date("2000-01-31"), nextDueOn: new Date("2000-01-31") }, select: { id: true, status: true, holdUntil: true } });
    const plan = async () => (await inOrg(() => planHrErase(tenant as never, subject(), day, { caseRow })))!;
    const erase = (hash: string) => inOrg(async () => tenant.$transaction((tx) => eraseHrSubjectTx(tx, subject(), hash, ids.sup, day, { caseId }), { ...HR_TX_OPTIONS, timeout: 20_000 }));
    return { plan, erase };
  }
  const textsOf = (who: Who) => tenant.buddyMessage.count({ where: { senderId: ids[who], bodyEnc: { not: null } } });

  it("nobody who was in it can be erased, HR sees why, and nothing is touched; once the hold ends it works", async () => {
    const { holdId } = await held();
    const { plan, erase } = await hrCase();
    const waiting = await plan();
    expect(waiting.blockers).toEqual(["CHAT_HELD"]);
    await expect(erase(waiting.previewHash)).rejects.toMatchObject({ statusCode: 409, code: "HR_RETENTION_BLOCKED" });
    expect(await textsOf("ana")).toBe(2);
    await endHold(holdId);
    const free = await plan();
    expect(free.blockers).toEqual([]);
    expect((await erase(free.previewHash)).counts.buddy_chat).toBe(1);
    expect(await textsOf("ana")).toBe(0);
  });

  it("the plan says how many open reports go with the chats, and one more changes it", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const seqs = [(await sent("ana", chatId, "Rude")).seq, (await sent("ana", chatId, "Ruder")).seq];
    await tenant.user.update({ where: { id: ids.ana }, data: { status: "INACTIVE", lastWorkingDate: new Date("2000-01-31") }, select: { id: true } });
    const { plan, erase } = await hrCase();
    const openReports = (p: Awaited<ReturnType<typeof plan>>) => p.plan.due.filter((item) => item.category === "chat_reports").length;
    const none = await plan();
    expect(openReports(none)).toBe(0);
    for (const seq of seqs) await call("ben", "post", `/chats/${chatId}/messages/${seq}/report`, { reason: "HARASSMENT" }).expect(201);
    const two = await plan();
    expect(openReports(two)).toBe(2);
    await expect(erase(none.previewHash)).rejects.toMatchObject({ code: "HR_RETENTION_CHANGED" });
    expect((await erase(two.previewHash)).counts.chat_reports).toBe(2);
    expect(await tenant.buddyReport.count()).toBe(0);
  });

  it("a hold set after HR's last look stops the erase, and nothing of it stays", async () => {
    const { free } = await held();
    await call("dev", "put", `/chats/${free}/draft`, { html: "<p>x</p>" }).expect(204);
    const before = await tenant.buddyChat.findMany({ select: { id: true, lastChangeSeq: true } });
    await expect(inOrg(async () => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ana, new Date()), HR_TX_OPTIONS))).rejects.toMatchObject({ code: "HR_RETENTION_BLOCKED" });
    expect(await textsOf("ana")).toBe(2);
    expect(await tenant.buddyChat.findMany({ select: { id: true, lastChangeSeq: true } })).toEqual(before);
  });

  it("nobody edits or deletes a message in it, in words that say nothing of a hold; everything else goes on", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const mine = await sent("ana", chatId, "As it was");
    const before = { chat: await view("ana", chatId), page: await messages("ana", chatId) };
    const { id } = await hold("ben");
    // Not shown in advance either: that would tell it.
    expect({ chat: await view("ana", chatId), page: await messages("ana", chatId) }).toEqual(before);
    for (const answer of [await edit("ana", chatId, mine.seq, "Never said"), await call("ana", "delete", `/chats/${chatId}/messages/${mine.seq}`)]) expect([answer.status, answer.body]).toEqual([409, { message: "This message can't be changed at the moment.", code: "BUDDY_NOT_CHANGEABLE" }]);
    // Whoever may not do it anyway hears the usual reason.
    expect((await edit("cara", chatId, mine.seq, "x")).body.code).toBe("BUDDY_NOT_ALLOWED");
    expect((await messages("cara", chatId)).messages.at(-1)).toMatchObject({ html: "<p>As it was</p>", editedAt: null, deleted: null });
    await sent("cara", chatId, "Goes on");
    await react("cara", chatId, mine.seq, "👍").expect(200);
    // Also when the person on hold has left the group.
    await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${mine.seq}`).expect(409);
    await endHold(id);
    await edit("ana", chatId, mine.seq, "Now").expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${mine.seq}`).expect(200);
  });
});

it("erasing a person raises the change numbers, so that other devices drop the text, page by page", async () => {
  const chatId = await group("ana", ["ben"]);
  const root = await sent("ben", chatId, "Root");
  for (let i = 0; i < 21; i += 1) await sent("ana", chatId, `Mine ${i}`);
  await sent("ana", chatId, "In the thread", { threadSeq: root.seq });
  const liked = await sent("ben", chatId, "Liked");
  await react("ana", chatId, liked.seq, "👍").expect(200);
  const untouched = await sent("ben", chatId, "Untouched");
  const known = (await view("ben", chatId)).changeSeq;
  const from = await lastEvent();
  await inOrg(async () => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ana, new Date()), HR_TX_OPTIONS));

  expect(await events(chatId, from)).toEqual([`change ${liked.seq}`]);
  const told: number[] = [];
  let at = known;
  for (let page = await changes("ben", chatId, at, 10); ; page = await changes("ben", chatId, at, 10)) {
    told.push(...page.messages.map((m) => m.seq));
    expect(page.messages.filter((m) => m.seq !== root.seq && m.seq !== liked.seq).every((m) => m.html === null)).toBe(true);
    expect(page.changeSeq).toBeGreaterThan(at);
    at = page.changeSeq;
    if (!page.more) break;
  }
  // The first message of the thread counts its replies, and the reaction is gone.
  expect(told).toEqual([root.seq, ...Array.from({ length: 22 }, (_, i) => root.seq + 1 + i), liked.seq]);
  expect(told).not.toContain(untouched.seq);
  expect(at).toBe((await view("ben", chatId)).changeSeq);
  // The next number is still a new one.
  await sent("ben", chatId, "Next");
  expect((await changes("ben", chatId, at)).messages.map((m) => m.html)).toEqual(["<p>Next</p>"]);
});

describe("somebody who left", () => {
  /** Ben leaves after three messages; then the first is edited, the second gets a reaction, the third is deleted. */
  async function afterwards() {
    const chatId = await group("ana", ["ben", "cara"]);
    const [edited, liked, gone] = [await sent("ana", chatId, "First words"), await sent("ana", chatId, "Second"), await sent("ana", chatId, "Third")];
    await react("cara", chatId, liked.seq, "👍").expect(200);
    await edit("ana", chatId, liked.seq, "Second, better").expect(200);
    const quote = await sent("cara", chatId, "About the first", { replyToSeq: edited.seq });
    await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    await edit("ana", chatId, edited.seq, "Secret words").expect(200);
    await react("ana", chatId, liked.seq, "🎉").expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${gone.seq}`).expect(200);
    await edit("cara", chatId, quote.seq, "Secret quote").expect(200);
    return { chatId, edited, liked, gone, quote };
  }

  it("sees no text that was edited after that and no later reaction, but that a message was deleted", async () => {
    const { chatId, edited, liked, gone, quote } = await afterwards();
    const last = (await tenant.buddyChatMember.findUniqueOrThrow({ where: { chatId_userId: { chatId, userId: ids.ben } } })).toChangeSeq!;
    const page = await messages("ben", chatId);
    const of = (seq: number) => page.messages.find((m) => m.seq === seq);
    expect(of(edited.seq)).toMatchObject({ html: null, unreadable: true, editedLater: true, editedAt: null, changeSeq: last });
    expect(of(liked.seq)).toMatchObject({ html: "<p>Second, better</p>", unreadable: false, reactions: [{ emoji: "👍", count: 1, mine: false }] });
    expect(of(liked.seq)).not.toHaveProperty("editedLater");
    expect(of(gone.seq)).toMatchObject({ html: null, unreadable: false, deleted: { byId: ids.ana } });
    expect(of(quote.seq)).toMatchObject({ html: null, reply: { seq: edited.seq, gone: true, text: null } });
    expect(page.messages.every((m) => m.changeSeq <= last)).toBe(true);
    // In every other place where the text could be.
    const thread = (await call("ben", "get", `/chats/${chatId}/messages/${edited.seq}/thread`).expect(200)).body;
    const chats = await list("ben");
    expect(chats.chats[0].lastMessage).toMatchObject({ seq: quote.seq, text: null });
    const what = await changes("ben", chatId, 0);
    expect(what.more).toBe(false);
    const people = (await call("ben", "get", `/chats/${chatId}/messages/${liked.seq}/reactions`).expect(200)).body;
    expect(people.reactions).toEqual([{ emoji: "👍", userId: ids.cara }]);
    expect(JSON.stringify([page, thread, chats, what, people, await view("ben", chatId)])).not.toMatch(/Secret|🎉/);
    // Everybody else sees it as it is.
    expect(JSON.stringify(await messages("cara", chatId))).toMatch(/Secret words/);
  });

  it("asks with a former member who loads the same page at the same moment", async () => {
    const { chatId } = await afterwards();
    await call("ana", "delete", `/chats/${chatId}/members/${ids.cara}`).expect(200);
    const [ben, cara] = await Promise.all([messages("ben", chatId), messages("cara", chatId)]);
    expect(JSON.stringify(ben)).not.toContain("Secret");
    expect(JSON.stringify(cara)).toContain("Secret words");
  });

  it("whoever left before this was stored sees nothing that was ever edited, and coming back opens everything again", async () => {
    const { chatId, liked } = await afterwards();
    await tenant.buddyChatMember.update({ where: { chatId_userId: { chatId, userId: ids.ben } }, data: { toChangeSeq: null }, select: { userId: true } });
    expect((await messages("ben", chatId)).messages.find((m) => m.seq === liked.seq)).toMatchObject({ html: null, reactions: [] });
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.ben], shareHistory: true }).expect(200);
    expect(JSON.stringify(await messages("ben", chatId))).toMatch(/Secret words.*🎉/);
  });
});

describe("one busy chat", () => {
  it("does not take the database from the others, and keeps the order in which people sent", async () => {
    const [busy, other] = [await group("ana", ["ben", "cara"]), await direct("dev", "zed")];
    let release = () => undefined as void;
    const kept = new Promise<void>((resolve) => (release = resolve));
    let locked = () => undefined as void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // Another server that takes long, over its own connection.
    const elsewhere = tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyChat\` WHERE id = ${busy} FOR UPDATE`;
      locked();
      await kept;
    }, { timeout: 20_000 });
    await isLocked;
    const waiting = Array.from({ length: 12 }, (_, i) => send(i % 2 ? "ana" : "ben", busy, `Waiting ${i}`).then((r) => r));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const began = Date.now();
    await sent("dev", other, "Not held up");
    expect(Date.now() - began).toBeLessThan(2_000);
    release();
    await elsewhere;
    expect((await Promise.all(waiting)).map((a) => a.status)).toEqual(Array(12).fill(201));
    expect(linesOpen()).toBe(0);
  });
});

describe("hostile text", () => {
  const MARKS = ["&#xE000;0&#xE001;", "&#57344;7&#57345;", "&#xe000;99999999999999999999&#xe001;", "\uE0000\uE001"];
  it.each(MARKS)("%s is no fault on sending, editing or in a draft, and mentions nobody", async (mark) => {
    const chatId = await group("ana", ["ben"]);
    const failed = () => buddyHealth(ORG).minutes.reduce((sum, m) => sum + m.failedSends, 0);
    const before = failed();
    const { seq } = await sent("ana", chatId, `a${mark}b`);
    const mentioning = `<p>${mark}<span data-mention-id="${ids.ben}">x</span>${mark}</p>`;
    await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: mentioning }).expect(200);
    await call("ana", "put", `/chats/${chatId}/draft`, { html: mentioning }).expect(204);
    const html = (await messages("ben", chatId)).messages.at(-1)!.html!;
    expect(html.match(/@Ben Example/g)).toHaveLength(1);
    expect(html).not.toMatch(/[\uE000\uE001]/);
    expect(failed()).toBe(before);
  });
});

describe("read counts", () => {
  it("leave out whoever came later and can't see the message", async () => {
    const chatId = await group("ana", ["ben"]);
    const early = await sent("ana", chatId, "Before Cara");
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.cara] }).expect(200);
    const late = await sent("ana", chatId, "After Cara");
    for (const who of ["ben", "cara"] as const) await call(who, "put", `/chats/${chatId}/read`, { seq: late.seq }).expect(200);
    const counts = Object.fromEntries((await messages("ana", chatId)).messages.map((m) => [m.seq, m.readCount]));
    expect([counts[early.seq], counts[late.seq]]).toEqual([1, 2]);
    const { reads } = (await call("ana", "get", `/chats/${chatId}/reads`).expect(200)).body as { reads: { userId: string; fromSeq: number; lastReadSeq: number }[] };
    expect(reads.filter((r) => r.userId !== ids.ana && r.fromSeq < early.seq && r.lastReadSeq >= early.seq).map((r) => r.userId)).toEqual([ids.ben]);
  });
});

describe("a direct chat that was only opened", () => {
  it("is told to nobody else, also not to somebody who blocked the person; the first message tells them", async () => {
    await contact("ben", "ana", "BLOCK").expect(200);
    const chatId = await direct("ana", "ben");
    expect(await events(chatId)).toEqual(["added ana"]);
    expect((await list("ben")).chats).toEqual([]);
    expect((await send("ana", chatId, "Hello?")).status).toBe(403);
    expect(await events(chatId)).toEqual(["added ana"]);
    await contact("ben", "ana", "UNBLOCK").expect(200);
    const from = await lastEvent();
    await sent("ana", chatId, "Hello");
    await sent("ana", chatId, "Again");
    expect(await events(chatId, from)).toEqual(["added ben", "message 1", "message 2"]);
  });
});

describe("limits for one person", () => {
  it("edits and reactions have their own, and say when to come back", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = await sent("ana", chatId, "Hi");
    for (let i = 0; i < 30; i += 1) await edit("ana", chatId, seq, `v${i}`).expect(200);
    expect((await edit("ana", chatId, seq, "too many").expect(429)).body).toMatchObject({ code: "BUDDY_TOO_MANY", details: { retryAfterSeconds: expect.any(Number) } });
    for (let i = 0; i < 60; i += 1) await react("ana", chatId, seq, "👍", i % 2 === 0).expect(200);
    expect((await react("ana", chatId, seq, "👍").expect(429)).body.code).toBe("BUDDY_TOO_MANY");
    // Neither stops writing, nor another person.
    await sent("ana", chatId, "Still here");
    await react("ben", chatId, seq, "👍").expect(200);
  });
  it("asking for changes has one, for each person", async () => {
    const chatId = await direct("ana", "ben");
    const ask = (who: Who) => call(who, "get", `/chats/${chatId}/changes?after=0`);
    for (let i = 0; i < 12; i += 1) await Promise.all(Array.from({ length: 25 }, () => ask("ana").expect(200)));
    const refused = await ask("ana").expect(429);
    expect(refused.body).toMatchObject({ code: "BUDDY_TOO_MANY", details: { retryAfterSeconds: expect.any(Number) } });
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    await ask("ben").expect(200);
  });
});

describe("an owner whose role lost Buddy Chat", () => {
  it("does not count: the last other owner stays, and the night chooses a new one", async () => {
    const chatId = await group("ana", ["ben", "dev"]);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.dev}`, { role: "OWNER" }).expect(200);
    await denyRole("MANAGER");
    expect((await view("ana", chatId)).lastOwner).toBe(true);
    expect((await call("ana", "post", `/chats/${chatId}/leave`, {}).expect(409)).body.code).toBe("BUDDY_LAST_OWNER");
    expect((await call("ana", "patch", `/chats/${chatId}/members/${ids.ana}`, { role: "MEMBER" }).expect(409)).body.code).toBe("BUDDY_LAST_OWNER");
    expect((await call("ana", "post", `/chats/${chatId}/leave`, { newOwnerId: ids.dev }).expect(422)).body.code).toBe("BUDDY_PERSON_INVALID");
    await setStatus("ana", "INACTIVE");
    expect(await inOrg(() => runBuddyNight(ORG))).toMatchObject({ ownersChosen: 1 });
    expect(await tenant.buddyChatMember.findUniqueOrThrow({ where: { chatId_userId: { chatId, userId: ids.ben } }, select: { role: true } })).toEqual({ role: "OWNER" });
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the assertion is supertest's .expect(200)
  it("one more role that still has it is enough", async () => {
    const chatId = await group("ana", ["ben", "dev"]);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.dev}`, { role: "OWNER" }).expect(200);
    const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
    await tenant.userRole.create({ data: { userId: ids.dev, roleId } });
    await denyRole("MANAGER");
    try {
      await call("ana", "post", `/chats/${chatId}/leave`, {}).expect(200);
    } finally {
      await tenant.userRole.deleteMany({ where: { userId: ids.dev } });
    }
  });
});

it("an ordinary request asks for the workspace's key once a minute, not every time", async () => {
  const chatId = await direct("ana", "ben");
  await sent("ana", chatId, "Warm");
  const read = vi.spyOn((await appClient()).buddyWorkspaceKey, "findFirst");
  await call("ana", "post", `/chats/${chatId}/messages`, text("Again")).expect(201);
  await messages("ben", chatId);
  expect(read).not.toHaveBeenCalled();
});
