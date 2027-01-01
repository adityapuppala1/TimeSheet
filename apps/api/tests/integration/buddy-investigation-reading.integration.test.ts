/** Reading for an investigation (services/buddy/investigations/read.ts): exactly the approved chats and dates, written down first, over in the same moment for whoever may not any
 *  more, and nothing at all when a row is not as it was approved. No mail can leave: nodemailer is a fake here, without the limit of mails a minute that settled() would wait for. */
import type { BuddyInvestigationPage } from "@timesheet/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** `behindMs`: how far back the clock of the database is while something is approved, so that access ends soon. */
const steps = vi.hoisted(() => ({ afterCheck: null as null | (() => Promise<unknown>), behindMs: 0, noEntry: false, afterEntry: null as null | (() => Promise<unknown>), opened: 0, afterTexts: null as null | (() => Promise<unknown>) }));
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
vi.hoisted(() => Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" }));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async () => ({ messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});
vi.mock("../../src/services/buddy/investigations/log.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/investigations/log.js")>();
  return {
    ...real,
    dbNow: async (db: Parameters<typeof real.dbNow>[0]) => new Date((await real.dbNow(db)).getTime() - steps.behindMs),
    checkLog: async (...all: Parameters<typeof real.checkLog>) => {
      const checked = await real.checkLog(...all);
      await steps.afterCheck?.();
      return checked;
    },
    addEntry: async (...all: Parameters<typeof real.addEntry>) => {
      if (steps.noEntry) throw new Error("the disk is full");
      const written = await real.addEntry(...all);
      await steps.afterEntry?.();
      return written;
    }
  };
});
/** Counts texts that are opened. */
vi.mock("../../src/services/buddy/message-view.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/message-view.js")>();
  return { ...real, openMessage: (...all: Parameters<typeof real.openMessage>) => ((steps.opened += 1), real.openMessage(...all)) };
});
vi.mock("../../src/services/buddy/people.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/people.js")>();
  return {
    ...real,
    namePeople: async (...all: Parameters<typeof real.namePeople>) => {
      const work = steps.afterTexts;
      steps.afterTexts = null;
      await work?.();
      return real.namePeople(...all);
    }
  };
});

import { call, denyRole, direct, events, group, ids, inOrg, lastEvent, list, messages, ORG, send, sent, tenant, type Who } from "../helpers/buddy-world.js";
import { closeFilesWorld, freshFiles, openFilesWorld, sentFile } from "../helpers/buddy-files-world.js";
import { approved, ask, callBy, closeInvestigations, dayBefore, decision, extra, freshInvestigations, inSettings, logOf, notices, openInvestigations, page, read, row, see, settled, signInOf, theGroup, writtenAt } from "../helpers/investigation-world.js";
import { sealChatKey, BuddyKey } from "../../src/utils/buddy-crypto.js";
import { getWorkspaceKey } from "../../src/services/buddy/workspace-key.js";
import { signAccessToken } from "../../src/utils/security.js";
import { fetched } from "../helpers/buddy-files-world.js";

const DAY = 86_400_000;
beforeAll(async () => {
  await openFilesWorld();
  await openInvestigations();
}, 120_000);
beforeEach(async () => {
  Object.assign(steps, { afterCheck: null, behindMs: 0, noEntry: false, afterEntry: null, opened: 0, afterTexts: null });
  await freshFiles();
  await freshInvestigations();
});
afterEach(() => void vi.useRealTimers());
afterAll(async () => {
  await closeInvestigations();
  await closeFilesWorld();
});
const texts = (p: BuddyInvestigationPage) => p.messages.map((m) => m.html?.replace(/<[^>]+>/g, "") ?? null);
const refuses = async (sending: PromiseLike<{ status: number; body: { code?: string } }>, status: number, code: string) => {
  const { status: is, body } = await sending;
  expect([is, body.code]).toEqual([status, code]);
  expect(body).not.toHaveProperty("messages");
};
async function chat(who: Who[] = ["ana", "ben"], count = 3): Promise<number> {
  const chatId = await direct(who[0], who[1]);
  for (let n = 1; n <= count; n += 1) await sent(who[n % 2], chatId, `Line ${n}`);
  return chatId;
}

describe("what is shown", () => {
  it("the messages inside the dates, to the millisecond, and nothing before, after or of another chat", async () => {
    const chatId = await direct("ana", "ben");
    for (let n = 1; n <= 6; n += 1) await sent("ana", chatId, `Line ${n}`);
    await chat(["ana", "cara"]);
    const id = await ask({ from: dayBefore(3), to: dayBefore(2) });
    const { fromAt, toAt } = await row(id);
    await writtenAt(chatId, [new Date(fromAt.getTime() - 1), fromAt, new Date(fromAt.getTime() + 5), new Date(toAt.getTime() - 5), toAt, new Date(toAt.getTime() + 1)]);
    for (const who of ["via", "vic"] as const) await decision(who, id);
    const shown = await page(id);
    expect(texts(shown)).toEqual(["Line 2", "Line 3", "Line 4", "Line 5"]);
    expect(shown).toMatchObject({ position: 1, kind: "DIRECT", name: null, before: null });
    await refuses(read("sup", id, 2), 404, "BUDDY_INVESTIGATION_NO_CHAT");
    // A number that is older than the dates gives nothing.
    expect(texts(await page(id, 1, { before: 2 }))).toEqual([]);
    expect((await see("sup", id)).log.slice(0, 2).map((e) => [e.what, e.position, e.messages])).toEqual([["OPENED_CHAT", 1, 0], ["OPENED_CHAT", 1, 4]]);
  });

  it("messages written after asking are never covered", async () => {
    const chatId = await chat();
    const id = await approved();
    await new Promise((r) => setTimeout(r, 20));
    await sent("ana", chatId, "Written later");
    expect(texts(await page(id))).toEqual(["Line 1", "Line 2", "Line 3"]);
  });

  it("fifty at a time, the newest first, each page an entry of its own", async () => {
    const chatId = await direct("ana", "ben");
    const model = await sent("ana", chatId, "Line 1");
    const row = await tenant.buddyMessage.findUniqueOrThrow({ where: { id: model.id } });
    await tenant.buddyMessage.createMany({ data: Array.from({ length: 119 }, (_, n) => ({ ...row, seq: n + 2, id: `m-${n}-${chatId}`, clientId: `c-${n}`, bodyEnc: null, deletedAt: new Date() })) });
    const id = await approved();
    const seqs = [];
    let before: number | null = null;
    do {
      const p: BuddyInvestigationPage = await page(id, 1, before === null ? {} : { before });
      seqs.push(p.messages.map((m) => m.seq));
      before = p.before;
    } while (before !== null);
    expect(seqs.map((s) => [s[0], s.at(-1), s.length])).toEqual([[71, 120, 50], [21, 70, 50], [1, 20, 20]]);
    const entries = await tenant.buddyInvestigationEvent.findMany({ where: { investigationId: id, what: "OPENED_CHAT" }, orderBy: { no: "asc" } });
    expect(entries.map((e) => [e.byId, e.fromSeq, e.toSeq, e.messages])).toEqual([[ids.sup, 71, 120, 50], [ids.sup, 21, 70, 50], [ids.sup, 1, 20, 20]]);
  });

  it("edited and deleted messages, replies, reactions and who was there, as they are allowed to be seen", async () => {
    const chatId = await group("ana", ["ben", "cara"], { name: "Harbour" });
    const old = await sent("ben", chatId, "Before the dates");
    const first = await sent("ana", chatId, "First words");
    await call("ana", "patch", `/chats/${chatId}/messages/${first.seq}`, { html: "<p>Second words</p>" }).expect(200);
    await sent("ben", chatId, "To the old one", { replyToSeq: old.seq });
    await sent("ben", chatId, "To the first", { replyToSeq: first.seq });
    const gone = await sent("cara", chatId, "Taken back");
    await call("cara", "delete", `/chats/${chatId}/messages/${gone.seq}`).expect(200);
    await call("ben", "post", `/chats/${chatId}/messages/${first.seq}/reactions`, { emoji: "👍" });
    await tenant.buddyReaction.deleteMany({});
    await tenant.buddyReaction.createMany({ data: [{ chatId, seq: first.seq, userId: ids.ben, emoji: "👍", changeSeq: 1, createdAt: new Date() }] });
    await tenant.buddyMessage.update({ where: { chatId_seq: { chatId, seq: old.seq } }, data: { sentAt: new Date(Date.now() - 30 * DAY) } });
    const id = await approved({ chats: [theGroup("Harbour", "ben")] });
    await tenant.buddyReaction.create({ data: { chatId, seq: first.seq, userId: ids.cara, emoji: "👍", changeSeq: 2, createdAt: new Date() } });
    const { messages: shown, name, members } = await page(id);
    const of = (seq: number) => shown.find((m) => m.seq === seq)!;
    expect(name).toBe("Harbour");
    expect(of(first.seq)).toMatchObject({ html: "<p>Second words</p>", editedAt: expect.any(String), deleted: false, reactions: [{ emoji: "👍", count: 1 }] });
    expect(of(gone.seq)).toMatchObject({ html: null, deleted: true, files: [], unreadable: false });
    expect(of(first.seq + 1).reply).toEqual({ seq: old.seq, outside: true, senderId: null, text: null });
    expect(of(first.seq + 2).reply).toEqual({ seq: first.seq, outside: false, senderId: ids.ana, text: "Second words" });
    expect(JSON.stringify(shown)).not.toMatch(/First words|Before the dates|Taken back/);
    expect(members.map((m) => m.id).sort()).toEqual([ids.ana, ids.ben, ids.cara].sort());
  });

  it("leaves no trace that anybody in the chat could see", async () => {
    const chatId = await chat();
    const before = { event: await lastEvent(), chats: await list("ben"), page: await messages("ben", chatId), rows: await tenant.buddyChatMember.findMany({ where: { chatId } }), told: await tenant.notification.count({ where: { userId: { in: [ids.ana, ids.ben] } } }) };
    const id = await approved();
    await page(id);
    await callBy("sup", "post", `/${id}/stop`, {}).expect(200);
    await settled();
    expect({ event: await lastEvent(), chats: await list("ben"), page: await messages("ben", chatId), rows: await tenant.buddyChatMember.findMany({ where: { chatId } }), told: await tenant.notification.count({ where: { userId: { in: [ids.ana, ids.ben] } } }) }).toEqual(before);
    expect(await events(chatId, before.event)).toEqual([]);
    // It is no way into the chat itself either.
    for (const answer of [await call("sup", "get", `/chats/${chatId}/messages`), await send("sup", chatId, "Hello")]) expect([answer.status, answer.body.code]).toEqual([404, "BUDDY_NOT_FOUND"]);
  });

  it("is kept by no browser or proxy, and is only for the asker", async () => {
    await chat();
    const id = await approved();
    expect((await read("sup", id)).headers["cache-control"]).toBe("no-store");
    for (const who of ["via", "vet", "adm"] as const) await refuses(read(who, id), 403, "BUDDY_INVESTIGATION_NOT_ASKER");
    expect(steps.opened).toBeGreaterThan(0);
  });
});

describe("Private chats", () => {
  it("are never found, and never opened even if a request pointed at one, with or without a key", async () => {
    const chatId = await group("ana", ["ben"], { name: "Harbour" });
    await sent("ana", chatId, "Between us");
    const id = await approved({ chats: [theGroup("Harbour", "ana")] });
    for (const data of [{ kind: "PRIVATE" }, { kind: "PRIVATE", wrappedKey: null }, { kind: "GROUP", wrappedKey: null }]) {
      await tenant.buddyChat.update({ where: { id: chatId }, data, select: { id: true } });
      steps.opened = 0;
      await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_NO_CHAT");
      expect(steps.opened).toBe(0);
    }
    const key = sealChatKey(BuddyKey.random(), { orgId: ORG, chatId }, await inOrg(() => getWorkspaceKey(ORG)));
    await tenant.buddyChat.update({ where: { id: chatId }, data: { kind: "PRIVATE", wrappedKey: key }, select: { id: true } });
    const later = await approved({ chats: [theGroup("Harbour", "ana")] });
    expect((await see("sup", later)).chats[0].result).toBe("NONE");
    const one = await chat();
    await tenant.buddyChat.update({ where: { id: one }, data: { kind: "PRIVATE" }, select: { id: true } });
    expect((await see("sup", await approved())).chats[0].result).toBe("NONE");
  });
});

describe("written down first", () => {
  it("no entry, no text", async () => {
    await chat();
    const id = await approved();
    steps.noEntry = true;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await refuses(read("sup", id), 500, "BUDDY_FAILED");
    expect(steps.opened).toBe(0);
    expect(quiet.mock.calls.flat().join(" ")).not.toMatch(/Line/);
    steps.noEntry = false;
    await page(id);
    expect(await logOf(id)).toEqual(["ASKED", "APPROVED", "APPROVED", "OPENED_CHAT"]);
  });

  it("the entry is committed before any text is opened", async () => {
    await chat();
    const id = await approved();
    steps.opened = 0;
    steps.afterEntry = async () => expect(steps.opened).toBe(0);
    let seen: string[] = [];
    steps.afterTexts = async () => {
      seen = await logOf(id);
    };
    await page(id);
    expect(seen.at(-1)).toBe("OPENED_CHAT");
  });
});

describe("the end", () => {
  /** Access that ends in this many milliseconds. The seals are real. */
  async function endingIn(ms: number): Promise<string> {
    steps.behindMs = DAY - ms;
    // What is covered must reach until now.
    const id = await approved({ days: 1, from: dayBefore(5), to: dayBefore(1) });
    steps.behindMs = 0;
    return id;
  }
  const oldChat = async () => {
    const chatId = await chat();
    await writtenAt(chatId, [1, 2, 3].map((n) => new Date(Date.now() - 2 * DAY + n)));
  };
  it("comes between two pages, by the clock of the database, whatever the server's clock says", async () => {
    await oldChat();
    const id = await endingIn(1_500);
    expect(texts(await page(id))).toHaveLength(3);
    await new Promise((r) => setTimeout(r, 1_600));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 2 * DAY });
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_ENDED");
    vi.useRealTimers();
    expect(await see("sup", id)).toMatchObject({ state: "APPROVED", open: false, mayStop: false, mayClose: true });
    expect(await logOf(id)).toEqual(["ASKED", "APPROVED", "APPROVED", "OPENED_CHAT"]);
    await refuses(callBy("sup", "post", `/${id}/stop`, {}), 409, "BUDDY_INVESTIGATION_CLOSED");
  });
  it("is asked by the statement that writes the entry, too", async () => {
    await oldChat();
    const id = await endingIn(0);
    // As if everything before that statement had been told a wrong time.
    steps.behindMs = 60_000;
    steps.opened = 0;
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_ENDED");
    expect(steps.opened).toBe(0);
    expect(await logOf(id)).not.toContain("OPENED_CHAT");
  });
  it.each([
    ["it is stopped", () => async (id: string) => void (await callBy("vet", "post", `/${id}/stop`, {}).expect(200)), 409, "BUDDY_INVESTIGATION_ENDED"],
    ["the account is closed", () => async () => void (await tenant.user.update({ where: { id: ids.sup }, data: { status: "INACTIVE" } })), 404, "BUDDY_INVESTIGATION_NOT_FOUND"],
    ["the switch is turned off", () => async () => inSettings({ investigationsEnabled: false }), 403, "BUDDY_INVESTIGATIONS_OFF"],
    ["the sign-in is reset by somebody", () => async () => signInOf("sup", "adm"), 403, "BUDDY_INVESTIGATION_NOT_ASKER"]
  ])("a page that is being prepared is not sent when %s", async (_what, make, status, code) => {
    await chat();
    const id = await approved();
    steps.afterTexts = () => make()(id);
    await refuses(read("sup", id), status, code);
  });
  it("comes with a role or a place on the list that is taken away", async () => {
    await chat();
    const byApprover = await approvedBy("vet");
    await page(byApprover, 1, {}, "vet");
    await inSettings({ investigationApproverIds: [extra.via, extra.vic, extra.val] });
    await refuses(read("vet", byApprover), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    const id = await approved();
    await page(id);
    const employee = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
    const { roleId } = await tenant.user.findUniqueOrThrow({ where: { id: ids.sup } });
    await tenant.user.update({ where: { id: ids.sup }, data: { roleId: employee.id }, select: { id: true } });
    await refuses(read("sup", id), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    await tenant.user.update({ where: { id: ids.sup }, data: { roleId }, select: { id: true } });
    await page(id);
    // Buddy Chat taken from a whole role. (Nothing can be taken from super admins: module-access.service.ts.)
    await inSettings();
    await tenant.buddyInvestigationApprover.updateMany({ where: { userId: extra.vet }, data: { since: new Date(Date.now() - 10 * DAY) } });
    await page(byApprover, 1, {}, "vet");
    await denyRole("EMPLOYEE");
    steps.opened = 0;
    await refuses(read("vet", byApprover), 403, "MODULE_OFF_FOR_ROLE");
    expect(steps.opened).toBe(0);
  });
  const approvedBy = (who: "vet") => approved({}, who);
});

describe("rows that are not as they were approved", () => {
  const change = async (id: string, data: object) => tenant.buddyInvestigation.update({ where: { id }, data, select: { id: true } });
  it.each([
    ["a later last moment", async (id: string) => change(id, { toAt: new Date(Date.now() + DAY) })],
    ["an earlier first moment", async (id: string) => change(id, { fromAt: new Date(0) })],
    ["more days", async (id: string) => change(id, { days: 14, accessEndsAt: new Date((await row(id)).approvedAt!.getTime() + 14 * DAY) })],
    ["a later end", async (id: string) => change(id, { accessEndsAt: new Date(Date.now() + 13 * DAY) })],
    ["another chat", async (id: string) => tenant.buddyInvestigationChat.updateMany({ where: { investigationId: id }, data: { chatId: await direct("ana", "cara") } })],
    ["one more chat", async (id: string) => tenant.buddyInvestigationChat.create({ data: { investigationId: id, position: 2, kind: "DIRECT", result: "FOUND", chatId: await direct("ana", "cara") }, select: { position: true } })],
    ["a hash that fits something else", async (id: string) => change(id, { scopeHash: "a".repeat(64) })],
    ["an approval by somebody else", async (id: string) => tenant.buddyInvestigationApproval.updateMany({ where: { investigationId: id, approverId: extra.via }, data: { approverId: extra.val } })],
    ["an approval less", async (id: string) => tenant.buddyInvestigationApproval.deleteMany({ where: { investigationId: id, approverId: extra.via } })],
    ["an entry of the log less", async (id: string) => tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: id, no: 4 } })],
    ["the newest entry less", async (id: string) => (await tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: id, no: 5 } }), change(id, { entries: 4 }))],
    ["an entry changed", async (id: string) => tenant.buddyInvestigationEvent.updateMany({ where: { investigationId: id, no: 4 }, data: { messages: 0 } })]
  ])("%s: nothing is shown, it is written down, and the super admins are told", async (_what, tamper) => {
    await chat();
    const id = await approved({ days: 1 });
    await page(id);
    await page(id);
    await tamper(id);
    await settled();
    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    steps.opened = 0;
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
    expect(steps.opened).toBe(0);
    expect((await logOf(id)).slice(-2)).toEqual(["SCOPE_WRONG", "SCOPE_WRONG"]);
    await settled();
    for (const who of ["sup", "adm"] as const) expect((await notices(who)).map((n) => n.title)).toEqual(["An investigation was changed outside the app"]);
    expect(await notices("via")).toEqual([]);
    expect((await see("adm", id)).open).toBe(false);
  });
  it("a request that was refused or stopped can't be brought back by changing its state", async () => {
    await chat();
    const id = await approved();
    await callBy("sup", "post", `/${id}/stop`, {}).expect(200);
    await change(id, { state: "APPROVED", endedAt: null, endedById: null });
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
    const waiting = await ask();
    const at = new Date();
    await change(waiting, { state: "APPROVED", approvedAt: at, accessEndsAt: new Date(at.getTime() + 14 * DAY) });
    await refuses(read("sup", waiting), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
    // Refused although the row itself says it is approved.
    expect((await tenant.buddyInvestigation.findUniqueOrThrow({ where: { id: waiting } })).state).toBe("APPROVED");
  });
  it("an entry that is taken away between the check and the lock is seen, and pages at the same moment are not", async () => {
    await chat();
    const id = await approved();
    await page(id);
    const together = await Promise.all(Array.from({ length: 4 }, () => read("sup", id)));
    expect(together.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    steps.afterCheck = () => tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: id, no: 4 } });
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
  });
  it("shows the gap and the changed entry in the log", async () => {
    await chat();
    const id = await approved();
    for (let n = 0; n < 3; n += 1) await page(id);
    await tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: id, no: 4 } });
    await tenant.buddyInvestigationEvent.updateMany({ where: { investigationId: id, no: 6 }, data: { byId: extra.vic } });
    const view = await see("adm", id);
    expect(view).toMatchObject({ logMissing: [4], logDamaged: true });
    expect(view.log.filter((e) => e.changed).map((e) => e.no)).toEqual([6]);
  });
});

describe("files", () => {
  const body = Buffer.from("Numbers of the harbour\n");
  const openFile = (who: "sup" | "via" | "ana", id: string, fileId: string, headers: Record<string, string> = {}) => callBy(who, "post", `/${id}/files/${fileId}/open`, {}).set(headers).buffer(true);
  it("are named in the page, and each one that is opened is an entry of its own", async () => {
    const chatId = await direct("ana", "ben");
    const { file, message } = await sentFile("ana", chatId, "numbers.txt", body);
    const id = await approved();
    const shown = (await page(id)).messages[0];
    expect(shown.files).toEqual([expect.objectContaining({ id: file.id, name: "numbers.txt", bytes: body.length, preview: false, withdrawn: false })]);
    const got = await openFile("sup", id, file.id, { Range: "bytes=0-3", "If-None-Match": `"content-${file.id}"` });
    expect([got.status, got.text]).toEqual([200, body.toString()]);
    expect(got.headers).toMatchObject({ "cache-control": "no-store, no-transform", "x-content-type-options": "nosniff" });
    expect(got.headers["content-disposition"]).toMatch(/^attachment/);
    expect(await tenant.buddyInvestigationEvent.findFirst({ where: { investigationId: id }, orderBy: { no: "desc" } })).toMatchObject({ what: "OPENED_FILE", fileId: file.id, fromSeq: message.seq, position: 1, byId: ids.sup });
    expect((await see("via", id)).log[0]).toMatchObject({ what: "OPENED_FILE", fileId: file.id, fromSeq: message.seq, toSeq: message.seq, position: 1 });
    await refuses(openFile("via", id, file.id), 403, "BUDDY_INVESTIGATION_NOT_ASKER");
    await refuses(openFile("ana", id, file.id), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    steps.noEntry = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await refuses(openFile("sup", id, file.id), 500, "BUDDY_FAILED");
  });
  it("only of messages in the approved chats and dates, checked, and not of a deleted message", async () => {
    const chatId = await direct("ana", "ben");
    const [early, bad, gone, good] = [await sentFile("ana", chatId, "early.txt", body), await sentFile("ana", chatId, "bad.txt", body), await sentFile("ana", chatId, "gone.txt", body), await sentFile("ana", chatId, "good.txt", body)];
    const other = await sentFile("ana", await direct("ana", "cara"), "other.txt", body);
    await tenant.buddyMessage.update({ where: { id: early.message.id }, data: { sentAt: new Date(Date.now() - 30 * DAY) }, select: { id: true } });
    await tenant.buddyFile.update({ where: { id: bad.file.id }, data: { state: "WITHDRAWN" }, select: { id: true } });
    await tenant.buddyMessage.update({ where: { id: gone.message.id }, data: { deletedAt: new Date(), bodyEnc: null }, select: { id: true } });
    const id = await approved();
    for (const { file } of [early, bad, gone, other]) await refuses(openFile("sup", id, file.id), 404, "BUDDY_FILE_NOT_FOUND");
    expect(await logOf(id)).not.toContain("OPENED_FILE");
    expect((await openFile("sup", id, good.file.id)).status).toBe(200);
    // Its ordinary address stays closed to the asker.
    const own = await fetched(`/api/buddy/chats/${chatId}/files/${good.file.id}/content`, { Authorization: `Bearer ${signAccessToken(ids.sup, undefined as unknown as string, ORG)}` });
    expect(own.status).toBe(404);
  });
});
