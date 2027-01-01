/** Investigations (services/buddy/investigations/), over HTTP: who may ask, decide and look, what involved people see, ending, and what is kept. Reading is in
 *  buddy-investigation-reading, things that happen at the same moment in buddy-investigation-races. No mail can leave: nodemailer is a fake here. */
import type { BuddyInvestigationList, BuddyInvestigationsAccess } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { to: string; subject: string; html: string; bcc?: unknown }[] };
});
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async (message: (typeof mail.sent)[number]) => (mail.sent.push(message), { messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});

import { decideProposal } from "../../src/services/buddy/investigations/proposals.js";
import { getBuddySettings, saveBuddySettings } from "../../src/services/buddy/settings.js";
import { watchWorkspace } from "../../src/services/buddy/dashboard/watch.js";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import { buddyEraseItems, buddyForExport, BUDDY_EXPORT_HR_NOTE, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { keepInvestigations } from "../../src/services/buddy/investigations/upkeep.js";
import { call, closeWorld, denyRole, direct, freshChats, group, ids, inOrg, openWorld, ORG, sent, tenant } from "../helpers/buddy-world.js";
import { approved, APPROVERS, ask, between, callBy, closeInvestigations, dayBefore, decision, extra, freshInvestigations, idOf, inSettings, investigationsInPlan, logOf, notices, openInvestigations, page, read, row, see, settled, signInOf, theGroup, wanted, type Anyone, passwordSession } from "../helpers/investigation-world.js";

const DAY = 86_400_000;
const noHolds = () => tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: [...Object.values(ids), ...Object.values(extra)] } } });
beforeAll(async () => {
  await openWorld();
  await openInvestigations();
}, 120_000);
beforeEach(async () => {
  await freshChats();
  await freshInvestigations();
  await noHolds();
  mail.sent.length = 0;
});
afterAll(async () => {
  await noHolds();
  await tenant.emailLog.deleteMany({ where: { template: { startsWith: "buddy." } } });
  await closeInvestigations();
  await closeWorld();
});

const list = async (who: Anyone, query = ""): Promise<BuddyInvestigationList> => (await callBy(who, "get", query).expect(200)).body;
const access = async (who: Anyone): Promise<BuddyInvestigationsAccess> => (await callBy(who, "get", "/access").expect(200)).body;
const refuses = async (sending: PromiseLike<{ status: number; body: { code?: string } }>, status: number, code?: string) => {
  const { status: is, body } = await sending;
  expect([is, body.code]).toEqual([status, code]);
};
const member = (chatId: number, who: Anyone, over: object = {}) => tenant.buddyChatMember.create({ data: { chatId, userId: idOf(who), ...over }, select: { userId: true } });
const NOBODY = "00000000-0000-4000-8000-000000000000";

describe("asking", () => {
  it("keeps what was asked, shows it to approvers and super admins, and tells the approvers without a word about it", async () => {
    await direct("ana", "ben");
    const id = await ask();
    await settled();
    const view = await see("via", id);
    expect(view).toMatchObject({ title: "Case 7", reason: wanted().reason, state: "WAITING", days: 14, approvals: 0, open: false, mine: false, mayDecide: true, mayStop: true, mayClose: false, logDamaged: false, logMissing: [], accessEndsAt: null });
    expect(view.askedBy.id).toBe(ids.sup);
    expect(view.chats).toEqual([expect.objectContaining({ position: 1, kind: "DIRECT", name: null, result: null })]);
    expect(view.chats[0].people.map((p) => p.id).sort()).toEqual([ids.ana, ids.ben].sort());
    expect(view.log.map((e) => [e.no, e.what, e.by.id])).toEqual([[1, "ASKED", ids.sup]]);
    expect(await see("sup", id)).toMatchObject({ mine: true, mayDecide: false });
    expect(await see("adm", id)).toMatchObject({ mine: false, mayDecide: false });
    for (const who of APPROVERS) expect(await notices(who)).toEqual([{ title: "An investigation request waits for you", body: "An investigation request waits for your decision in Buddy Chat.", link: "/app/chat/safety?tab=investigations" }]);
    for (const who of ["adm", "ana", "ben", "zed"] as const) expect(await notices(who)).toEqual([]);
    // The asker, too: if it was somebody else with their account, this is how they learn of it.
    expect((await notices("sup")).map((n) => n.title)).toEqual(["You asked for an investigation"]);
    await vi.waitFor(() => expect(mail.sent).toHaveLength(5));
    for (const one of mail.sent) {
      expect(`${one.subject} ${one.html}`).not.toMatch(/Case 7|complaint|Ana|Ben |Lunch/);
      expect(one.bcc).toBeUndefined();
    }
  });

  it("seals title, reason and names, and the hash is a new one each time", async () => {
    await group("ana", ["ben"], { name: "Harbour" });
    const [a, b] = [await ask({ chats: [theGroup("Harbour", "ana")] }), await ask({ chats: [theGroup("Harbour", "ana")] })];
    expect((await row(a)).scopeHash).not.toBe((await row(b)).scopeHash);
    const raw = JSON.stringify([await tenant.$queryRaw`SELECT * FROM \`BuddyInvestigation\``, await tenant.$queryRaw`SELECT * FROM \`BuddyInvestigationChat\``], (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v));
    expect(raw).not.toMatch(/Harbour|Case 7|complaint/);
  });

  it("answers the same whether the chat exists, does not, or two groups have the name, until it is approved", async () => {
    await group("ana", ["ben"], { name: "Twin" });
    await group("ana", ["cara"], { name: "Twin" });
    const answers = [];
    for (const chats of [[between("ana", "cara")], [theGroup("Twin", "ana")], [theGroup("Nothing", "ana")], [theGroup("Twin", "cara")]]) {
      const res = await callBy("sup", "post", "", wanted({ chats }));
      expect([res.status, Object.keys(res.body)]).toEqual([201, ["id"]]);
      const seen = await see("via", res.body.id);
      answers.push({ ...seen.chats[0], people: 0, name: 0, kind: 0 });
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    const id = await approved({ chats: [between("ana", "cara"), theGroup("Twin", "ana"), theGroup("Twin", "cara")] });
    expect((await see("sup", id)).chats.map((c) => c.result)).toEqual(["NONE", "SEVERAL", "FOUND"]);
    for (const [position, message] of [[1, "No chat was found."], [2, "More than one group has this name."]] as const) expect((await read("sup", id, position).expect(409)).body).toMatchObject({ code: "BUDDY_INVESTIGATION_NO_CHAT", message });
    await page(id, 3);
  });

  it("finds a group by the name somebody left it with, exact to the letter", async () => {
    const chatId = await group("ana", ["ben", "cara"], { name: "Old name" });
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await call("ana", "patch", `/chats/${chatId}`, { name: "New name" });
    const found = async (name: string, who: Anyone) => (await tenant.buddyInvestigationChat.findFirstOrThrow({ where: { investigationId: await ask({ chats: [theGroup(name, who)] }) } })).chatId;
    expect(await found("Old name", "ben")).toBe(chatId);
    expect(await found("old name", "ben")).toBeNull();
    expect(await found("Old name", "zed")).toBeNull();
  });

  it("is only for super admins and approvers who count, with an Employee account", async () => {
    await refuses(callBy("zed", "post", "", wanted()), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    await refuses(callBy("ana", "post", "", wanted()), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    expect(await ask({}, "via")).toBeTruthy();
    await tenant.buddyInvestigationApprover.update({ where: { userId: extra.via }, data: { since: new Date(Date.now() - 3 * DAY + 60_000) } });
    await refuses(callBy("via", "post", "", wanted()), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    await tenant.user.update({ where: { id: ids.sup }, data: { accountType: "EXTERNAL" } });
    await refuses(callBy("sup", "post", "", wanted()), 403, "BUDDY_ACCOUNT");
    expect(await access("sup")).toEqual({ mayAsk: false, mayApprove: false, records: false, waiting: 0 });
    // Named in the settings, but without a record of since when; and the other way round.
    await tenant.buddyInvestigationApprover.delete({ where: { userId: extra.vic } });
    await refuses(callBy("vic", "post", "", wanted()), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    await inSettings({ investigationApproverIds: [extra.via, extra.vet] });
    await refuses(callBy("val", "post", "", wanted()), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
  });

  it("refuses a chat the asker is or was in, people who don't exist, a day to come, and too few approvers", async () => {
    await refuses(callBy("sup", "post", "", wanted({ chats: [between("sup", "ben")] })), 409, "BUDDY_INVESTIGATION_OWN_CHAT");
    const chatId = await group("ana", ["ben", "sup"], { name: "With sup" });
    const own = { chats: [theGroup("With sup", "ana")] };
    await refuses(callBy("sup", "post", "", wanted(own)), 409, "BUDDY_INVESTIGATION_OWN_CHAT");
    await call("sup", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await refuses(callBy("sup", "post", "", wanted(own)), 409, "BUDDY_INVESTIGATION_OWN_CHAT");
    await refuses(callBy("sup", "post", "", wanted({ chats: [{ kind: "DIRECT", personIds: [ids.ana, "nobody"] }] })), 422, "BUDDY_PERSON_INVALID");
    await refuses(callBy("sup", "post", "", wanted({ to: dayBefore(-1) })), 422, "BUDDY_INVESTIGATION_DATES");
    for (const over of [{ from: dayBefore(92), to: dayBefore(0) }, { reason: "Too short" }, { chats: [] }, { days: 15 }, { from: dayBefore(0), to: dayBefore(1) }]) expect((await callBy("sup", "post", "", wanted(over))).status).toBe(422);
    await tenant.buddyInvestigationApprover.updateMany({ where: { userId: { in: [extra.val, extra.vet] } }, data: { since: new Date() } });
    await refuses(callBy("via", "post", "", wanted()), 409, "BUDDY_INVESTIGATION_APPROVERS");
    expect(await tenant.buddyInvestigation.count()).toBe(0);
    await ask();
  });

  it("ends the covered time at the moment of asking when the last day is today", async () => {
    const before = Date.now();
    const { toAt, fromAt, createdAt } = await row(await ask());
    expect(toAt).toEqual(createdAt);
    expect(Math.abs(toAt.getTime() - before)).toBeLessThan(5_000);
    expect(fromAt.getTime()).toBeLessThan(toAt.getTime());
    const past = await row(await ask({ from: dayBefore(3), to: dayBefore(2) }));
    expect((past.toAt.getTime() + 1 - past.fromAt.getTime()) / DAY).toBe(2);
  });

  // eslint-disable-next-line sonarjs/assertions-in-tests -- refuses() has them
  it("five a day", async () => {
    for (let n = 0; n < 5; n += 1) await ask();
    await refuses(callBy("sup", "post", "", wanted()), 429, "BUDDY_TOO_MANY");
    expect(await tenant.buddyInvestigation.count()).toBe(5);
  });
});

describe("somebody involved", () => {
  /** via (an approver) and adm (a super admin) are in the group; vic was. */
  async function theirs() {
    const chatId = await group("ana", ["ben"], { name: "Quiet" });
    await member(chatId, "via");
    await member(chatId, "adm");
    await member(chatId, "vic", { leftAt: new Date(), toSeq: 1 });
    const id = await ask({ chats: [theGroup("Quiet", "ana")] });
    await settled();
    return { chatId, id };
  }
  it("gets the answer for a request that does not exist, everywhere, and is told nothing", async () => {
    const { id } = await theirs();
    const { scopeHash } = await row(id);
    for (const who of ["via", "adm", "vic", "ana", "ben", "zed"] as const) {
      for (const [method, path, body] of [["get", "", undefined], ["post", "/approval", { decision: "APPROVED", scopeHash }], ["post", "/stop", {}], ["post", "/closing", { text: "Done" }], ["post", "/chats/1/messages", {}], ["post", `/files/${NOBODY}/open`, {}]] as const) {
        const [mine, none] = [await callBy(who, method, `/${id}${path}`, body), await callBy(who, method, `/${NOBODY}${path}`, body)];
        expect([who, path, mine.status, mine.body.code, mine.body.message]).toEqual([who, path, 404, "BUDDY_INVESTIGATION_NOT_FOUND", none.body.message]);
      }
      expect((await list(who)).requests).toEqual([]);
      expect(await access(who)).toMatchObject({ records: false, waiting: 0 });
      expect(await notices(who)).toEqual([]);
    }
    expect((await list("val")).requests.map((r) => r.id)).toEqual([id]);
    expect(await access("val")).toEqual({ mayAsk: true, mayApprove: true, records: true, waiting: 1 });
    // Nobody is told that somebody was left out.
    expect(JSON.stringify(await see("sup", id))).not.toContain(extra.via);
  });
  it("is somebody who was only named, too; whoever joins later keeps the record and Stop, and can't decide", async () => {
    const named = await ask({ chats: [between("via", "ben")] });
    await refuses(callBy("via", "get", `/${named}`), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    const chatId = await group("ana", ["ben"], { name: "Quiet" });
    const id = await ask({ chats: [theGroup("Quiet", "ana")] });
    await see("val", id);
    await member(chatId, "val");
    expect(await see("val", id)).toMatchObject({ state: "WAITING", mayDecide: false, waitsUntil: null, mayStop: true });
    expect((await list("val")).requests.find((r) => r.id === id)?.mayDecide).toBe(false);
    await refuses(decision("val", id), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    // The other one still waits for them.
    expect(await access("val")).toMatchObject({ waiting: 1 });
    await callBy("val", "post", `/${id}/stop`, {}).expect(200);
  });
  it("is not told of a decision or of the end either, and nobody ends the reading by adding the asker to the chat", async () => {
    const { id, chatId } = await theirs();
    for (const who of ["val", "vet"] as const) expect((await decision(who, id)).status).toBe(200);
    await settled();
    expect((await notices("sup")).map((n) => n.title)).toEqual(["You asked for an investigation", "An investigation was approved"]);
    await page(id);
    await member(chatId, "sup");
    await page(id);
    expect(await see("sup", id)).toMatchObject({ mine: true, open: true, mayStop: true });
    await callBy("val", "post", `/${id}/stop`, {}).expect(200);
    await settled();
    for (const who of ["via", "adm", "vic", "ana", "ben"] as const) expect(await notices(who)).toEqual([]);
  });
});

describe("deciding", () => {
  it("takes two different approvers, and access begins with the second", async () => {
    await direct("ana", "ben");
    const id = await ask({ days: 3 });
    expect((await decision("via", id, { note: "Looks right" })).body).toMatchObject({ state: "WAITING", approvals: 1, mayDecide: false });
    await refuses(decision("via", id), 409, "BUDDY_INVESTIGATION_DECIDED");
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_WAITING");
    const view = (await decision("vic", id)).body;
    expect(view).toMatchObject({ state: "APPROVED", approvals: 2, open: true });
    expect(view.decisions[0]).toMatchObject({ by: { id: extra.via }, decision: "APPROVED", note: "Looks right", chosenBy: { id: ids.sup } });
    const { approvedAt, accessEndsAt } = await row(id);
    expect(accessEndsAt!.getTime() - approvedAt!.getTime()).toBe(3 * DAY);
    expect(await logOf(id)).toEqual(["ASKED", "APPROVED", "APPROVED"]);
    await refuses(decision("val", id), 409, "BUDDY_INVESTIGATION_CLOSED");
  });
  it("is never for the asker, not for a super admin alone, and not for others", async () => {
    const id = await ask({}, "via");
    await refuses(decision("via", id), 403, "BUDDY_INVESTIGATION_OWN");
    await refuses(decision("adm", id), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    await refuses(decision("zed", id), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    await refuses(decision("vic", id, { scopeHash: "0".repeat(64) }), 409, "BUDDY_INVESTIGATION_CHANGED");
    expect((await decision("vic", id, { decision: "REFUSED" })).status).toBe(422);
    expect((await row(id)).state).toBe("WAITING");
  });
  it("one refusal closes it, with its reason", async () => {
    const id = await ask();
    await decision("via", id);
    expect((await decision("vic", id, { decision: "REFUSED", note: "Too wide" })).body).toMatchObject({ state: "REFUSED", approvals: 1, mayStop: false, endedBy: { id: extra.vic } });
    expect((await see("sup", id)).decisions[1]).toMatchObject({ decision: "REFUSED", note: "Too wide" });
    for (const who of ["val", "vet"] as const) await refuses(decision(who, id), 409, "BUDDY_INVESTIGATION_CLOSED");
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_WAITING");
  });
  it("counts an approver after three full days, and never for a request from before that", async () => {
    const id = await ask();
    const { createdAt } = await row(id);
    const since = (ms: number) => tenant.buddyInvestigationApprover.update({ where: { userId: extra.via }, data: { since: new Date(createdAt.getTime() - 3 * DAY + ms) } });
    await since(1);
    // It can't be seen either: it is not their business.
    await refuses(callBy("via", "get", `/${id}`), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    await refuses(decision("via", id), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    expect(await access("via")).toMatchObject({ waiting: 0 });
    await since(0);
    expect((await decision("via", id)).status).toBe(200);
  });
  it("does not count somebody whose sign-in was changed by somebody else, and asks that again at the second approval", async () => {
    const id = await ask();
    await decision("via", id);
    await signInOf("vic", "adm");
    await refuses(decision("vic", id), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    await tenant.signInChange.updateMany({ data: { at: new Date(Date.now() - 20 * DAY) } });
    await signInOf("via", "adm");
    expect((await decision("vic", id)).body).toMatchObject({ state: "WAITING", approvals: 2, open: false });
    // A third one completes it with the second.
    expect((await decision("val", id)).body).toMatchObject({ state: "APPROVED", open: true });
    await signInOf("sup", "adm");
    await refuses(read("sup", id), 403, "BUDDY_INVESTIGATION_NOT_ASKER");
  });
  it("does not count an approver any more who left the list, joined the chat or lost the account before the second approval", async () => {
    const chatId = await group("ana", ["ben"], { name: "Quiet" });
    const chats = [theGroup("Quiet", "ana")];
    const steps: (() => Promise<unknown>)[] = [
      () => inSettings({ investigationApproverIds: [extra.vic, extra.val, extra.vet] }),
      () => tenant.user.update({ where: { id: extra.via }, data: { status: "INACTIVE" }, select: { id: true } }),
      () => member(chatId, "via")
    ];
    for (const step of steps) {
      const id = await ask({ chats });
      expect((await decision("via", id)).status).toBe(200);
      await step();
      expect((await decision("vic", id)).body.state).toBe("WAITING");
      await freshInvestigationsKeepingChats();
    }
  });
  const freshInvestigationsKeepingChats = async () => {
    await tenant.buddyInvestigation.deleteMany({});
    await tenant.buddyInvestigationApprover.deleteMany({});
    await freshInvestigations();
  };
  it("is over fourteen days after asking, whether or not the job ran", async () => {
    const id = await ask();
    await tenant.buddyInvestigation.update({ where: { id }, data: { lapsesAt: new Date(Date.now() - 1000) } });
    expect(await see("via", id)).toMatchObject({ state: "LAPSED", mayDecide: false, mayStop: false });
    expect(await access("via")).toMatchObject({ waiting: 0 });
    await refuses(decision("via", id), 409, "BUDDY_INVESTIGATION_CLOSED");
    await inOrg(() => keepInvestigations());
    expect(await row(id)).toMatchObject({ state: "LAPSED", endedById: null });
  });
});

describe("ending, switches and the closing note", () => {
  it("the asker, an approver and a super admin can stop it at once, others can't", async () => {
    await direct("ana", "ben");
    for (const who of ["sup", "vet", "adm"] as const) {
      const id = await approved();
      await page(id);
      expect((await callBy(who, "post", `/${id}/stop`, {}).expect(200)).body).toMatchObject({ state: "STOPPED", open: false, endedBy: { id: idOf(who) } });
      await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_ENDED");
      await refuses(callBy(who, "post", `/${id}/stop`, {}), 409, "BUDDY_INVESTIGATION_CLOSED");
      expect((await logOf(id)).at(-1)).toBe("STOPPED");
    }
    const waiting = await ask();
    await callBy("via", "post", `/${waiting}/stop`, {}).expect(200);
    await refuses(decision("vic", waiting), 409, "BUDDY_INVESTIGATION_CLOSED");
  });

  it.each([
    ["the switch", () => inSettings({ investigationsEnabled: false }), "BUDDY_INVESTIGATIONS_OFF"],
    ["Buddy Chat itself", () => inSettings({ enabled: false }), "BUDDY_OFF"],
    ["the plan", () => investigationsInPlan(false), "BUDDY_INVESTIGATIONS_NOT_IN_PLAN"]
  ])("without %s nothing is asked, decided, opened or closed; records stay readable, and stopping works", async (_what, turnOff, code) => {
    await direct("ana", "ben");
    const [open, waiting] = [await approved(), await ask()];
    await turnOff();
    await new Promise((r) => setTimeout(r, 20));
    await refuses(callBy("sup", "post", "", wanted()), 403, code);
    await refuses(decision("via", waiting), 403, code);
    await refuses(read("sup", open), 403, code);
    await refuses(callBy("sup", "post", `/${open}/closing`, { text: "Done" }), 403, code);
    expect(await access("sup")).toEqual({ mayAsk: false, mayApprove: false, records: true, waiting: 0 });
    expect((await list("sup")).requests.map((r) => [r.id, r.open, r.mayDecide])).toEqual(expect.arrayContaining([[open, false, false], [waiting, false, false]]));
    expect((await see("via", waiting)).mayDecide).toBe(false);
    // Paused, not over: the time goes on, and an approver who reviews no reports still finds the records.
    expect((await list("sup")).requests.map((r) => [r.id, r.paused])).toEqual(expect.arrayContaining([[open, "OFF"], [waiting, null]]));
    expect(await see("via", open)).toMatchObject({ state: "APPROVED", open: false, paused: "OFF", closedBecause: null });
    expect(await access("via")).toEqual({ mayAsk: false, mayApprove: false, records: true, waiting: 0 });
    await callBy("sup", "post", `/${open}/stop`, {}).expect(200);
    const { accessEndsAt } = await row(open);
    await investigationsInPlan(true);
    await inSettings();
    expect((await row(open)).accessEndsAt).toEqual(accessEndsAt);
    expect(await see("sup", open)).toMatchObject({ state: "STOPPED", paused: null });
  });

  // eslint-disable-next-line sonarjs/assertions-in-tests -- refuses() has them
  it("a role that lost Buddy Chat asks and decides nothing", async () => {
    await direct("ana", "ben");
    const [id, open] = [await ask(), await approved()];
    await denyRole("EMPLOYEE");
    await refuses(decision("via", id), 403, "MODULE_OFF_FOR_ROLE");
    expect((await row(id)).approvedAt).toBeNull();
    // The asker's role still has it, so their access runs on.
    expect(await see("sup", open)).toMatchObject({ open: true, paused: null });
  });

  it("everybody is told in general while the switch is on", async () => {
    expect((await call("zed", "get", "/status")).body.investigations).toBe(true);
    await inSettings({ investigationsEnabled: false });
    expect((await call("zed", "get", "/status")).body.investigations).toBeUndefined();
  });

  it("the asker writes one closing note after the approval, and nobody changes it", async () => {
    await direct("ana", "ben");
    const id = await ask();
    const close = (who: Anyone, text = "Nothing was found.") => callBy(who, "post", `/${id}/closing`, { text });
    await refuses(close("sup"), 409, "BUDDY_INVESTIGATION_WAITING");
    await decision("via", id);
    await decision("vic", id);
    await refuses(close("via"), 403, "BUDDY_INVESTIGATION_NOT_ASKER");
    expect((await close("sup")).body).toMatchObject({ closing: "Nothing was found.", mayClose: false, open: true });
    await refuses(close("sup", "Something else"), 409, "BUDDY_INVESTIGATION_HAS_CLOSING");
    expect((await see("adm", id)).closing).toBe("Nothing was found.");
    expect((await logOf(id)).at(-1)).toBe("CLOSED");
  });
});

describe("the approvers", () => {
  const save = async (over: object, by: Anyone = "sup") => {
    const { settings, version } = await inOrg(() => getBuddySettings(idOf(by)));
    return inOrg(() => saveBuddySettings({ id: idOf(by), sessionId: passwordSession(idOf(by)) }, { version, settings: { ...settings, ...over } }));
  };
  const proposal = async (who: Anyone) => (await inOrg(() => getBuddySettings(idOf(who)))).approversProposal!;
  const decide = async (who: Anyone, decision: "CONFIRMED" | "REFUSED", hash?: string) => inOrg(async () => decideProposal({ id: idOf(who), sessionId: passwordSession(idOf(who)) }, { decision, hash: hash ?? (await proposal(who)).hash }));
  const listed = async () => (await tenant.buddyInvestigationApprover.findMany()).map((r) => r.userId).sort();
  const newList = () => ({ investigationApproverIds: [extra.vic, extra.val, extra.vet, ids.dev] });
  const freshDev = () => tenant.user.update({ where: { id: ids.dev }, data: { status: "ACTIVE" }, select: { id: true } });

  it("somebody taken off is out at once; somebody added counts three days after another super admin confirmed it, and everybody is told of each step", async () => {
    await freshDev();
    const old = await tenant.buddyInvestigationApprover.findUniqueOrThrow({ where: { userId: extra.vic } });
    const saved = await save(newList());
    expect(saved.settings.investigationApproverIds).toEqual([extra.vic, extra.val, extra.vet]);
    expect(await listed()).toEqual([extra.vic, extra.val, extra.vet].sort());
    for (const who of ["sup", "adm", "via", "vic", "dev"] as const) expect((await notices(who)).map((n) => n.title).sort()).toEqual(["Approvers of investigations were proposed", "The approvers of investigations were changed"]);
    expect(await notices("zed")).toEqual([]);
    expect(mail.sent).toHaveLength(14);

    const { name, email, createdAt } = await tenant.user.findUniqueOrThrow({ where: { id: ids.dev } });
    await signInOf("dev", "sup", { what: "CREATED" });
    const shown = await proposal("adm");
    expect(shown).toMatchObject({ proposedBy: { id: ids.sup }, mayConfirm: true, whyNot: null, people: [{ id: ids.dev, name, email, active: true, accountMadeAt: createdAt.toISOString(), accountMadeBy: { id: ids.sup }, cantDecide: expect.stringMatching(/^Their account was made by whoever proposed them/) }] });
    expect(shown.signInChanges).toEqual([expect.stringMatching(/ made the account of /)]);
    // Whoever proposed it can't confirm it.
    expect(await proposal("sup")).toMatchObject({ hash: shown.hash, mayConfirm: false, whyNot: "You proposed it. Another super admin has to confirm it." });
    await expect(decide("sup", "CONFIRMED")).rejects.toMatchObject({ statusCode: 403, code: "BUDDY_INVESTIGATION_NOT_INDEPENDENT" });
    await expect(decide("via", "CONFIRMED")).rejects.toMatchObject({ statusCode: 403, code: "BUDDY_INVESTIGATION_NOT_INDEPENDENT" });

    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    await decide("adm", "CONFIRMED");
    const rows = await tenant.buddyInvestigationApprover.findMany();
    expect(rows.find((r) => r.userId === extra.vic)).toEqual(old);
    const added = rows.find((r) => r.userId === ids.dev)!;
    expect(added.chosenById).toBe(ids.sup);
    expect(Math.abs(added.since.getTime() - Date.now())).toBeLessThan(5_000);
    const after = await inOrg(() => getBuddySettings(ids.sup));
    expect([after.version, after.settings.investigationApproverIds, after.approversProposal]).toEqual([saved.version + 1, newList().investigationApproverIds, null]);
    for (const who of ["sup", "adm", "vic", "dev"] as const) expect((await notices(who)).map((n) => n.title)).toEqual(["The proposed approvers of investigations were confirmed"]);
    expect((await tenant.auditLog.findMany({ where: { action: { startsWith: "buddy.investigation_approvers" } } })).map((a) => [a.actorId, a.action])).toEqual([[extra.adm, "buddy.investigation_approvers_confirmed"]]);
    await expect(decide("adm", "CONFIRMED", shown.hash)).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_INVESTIGATION_PROPOSAL_CHANGED" });
  });
  it("what is confirmed is what was shown; a new proposal takes the place of the last, and any other save leaves it alone", async () => {
    await freshDev();
    await save(newList());
    const { hash } = await proposal("adm");
    await save({ polls: false, messagesPerMinute: 21 });
    expect((await proposal("adm")).hash).toBe(hash);
    await signInOf("dev", "sup");
    await expect(decide("adm", "CONFIRMED", hash)).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_INVESTIGATION_PROPOSAL_CHANGED" });
    await save({ investigationApproverIds: [extra.vic, extra.val, extra.vet, extra.via] }, "adm");
    expect(await proposal("sup")).toMatchObject({ proposedBy: { id: extra.adm }, people: [{ id: extra.via }], mayConfirm: true });
    await expect(decide("adm", "CONFIRMED")).rejects.toMatchObject({ statusCode: 403 });
  });
  it("any super admin can refuse, also whoever proposed it, and nothing else changes", async () => {
    await freshDev();
    for (const who of ["adm", "sup"] as const) {
      const { version } = await save(newList());
      await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
      await decide(who, "REFUSED");
      expect(await listed()).toEqual([extra.vic, extra.val, extra.vet].sort());
      expect(await inOrg(() => getBuddySettings(ids.sup))).toMatchObject({ version, approversProposal: null });
      expect((await notices("dev")).map((n) => n.title)).toEqual(["The proposed approvers of investigations were refused"]);
    }
  });
  it("whoever depends on the one who proposed can't confirm it, nor on the same third person, however it came about", async () => {
    await freshDev();
    const ways: [string, () => Promise<void>][] = [
      ["made the account", () => signInOf("adm", "sup", { what: "CREATED" })],
      ["made them a super admin", () => signInOf("adm", "sup", { what: "ROLE" })],
      ["set the password", () => signInOf("adm", "sup")],
      ["set the address", () => signInOf("adm", "sup", { what: "EMAIL" })],
      ["could have been the one who did", () => signInOf("adm", "vet", { what: "CREATED", behind: [ids.sup] })],
      ["the other way round", () => signInOf("sup", "adm", { what: "ROLE" })],
      ["through somebody they made up", async () => (await signInOf("zed", "sup", { what: "CREATED" }), signInOf("adm", "zed", { what: "CREATED" }))],
      ["both by the same person", async () => (await signInOf("sup", "vet", { what: "CREATED" }), signInOf("adm", "vet", { what: "CREATED" }))],
      ["the directory made it", () => signInOf("adm", null, { what: "CREATED" })]
    ];
    for (const [what, happens] of ways) {
      await save(newList());
      await happens();
      expect([what, (await proposal("adm")).mayConfirm]).toEqual([what, false]);
      await expect(decide("adm", "CONFIRMED"), what).rejects.toMatchObject({ code: "BUDDY_INVESTIGATION_NOT_INDEPENDENT" });
      // Nobody could confirm anything then, so nothing can be proposed or switched on, and the settings say why.
      await expect(save({ investigationApproverIds: [extra.vic, extra.val, extra.vet, extra.via] }), what).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_INVESTIGATION_TWO_ADMINS" });
      await save({ investigationsEnabled: false });
      expect((await inOrg(() => getBuddySettings(ids.sup))).locks.investigationsEnabled).toMatchObject({ by: "PEOPLE", reason: expect.stringMatching(/^Investigations need two super admins who don't depend on each other/) });
      await expect(save({ investigationsEnabled: true }), what).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_INVESTIGATION_TWO_ADMINS" });
      await tenant.signInChange.deleteMany({});
      await tenant.buddyInvestigationProposal.deleteMany({});
      await save({ investigationsEnabled: true });
    }
    // A later change by somebody else takes the place of the earlier, and a password from before all this was written down says nothing.
    await save(newList());
    await signInOf("adm", "sup", { at: new Date(Date.now() - 20 * DAY) });
    await signInOf("adm", "vet", { at: new Date(Date.now() - 10 * DAY) });
    await signInOf("sup", null, { what: "PASSWORD_BEFORE", at: new Date(Date.now() - 10 * DAY) });
    await decide("adm", "CONFIRMED");
  });
  it("whoever proposed themselves never decides with it, also as somebody they could have been", async () => {
    const id = await ask({}, "adm");
    await tenant.buddyInvestigationApprover.update({ where: { userId: extra.via }, data: { chosenById: extra.via } });
    await tenant.buddyInvestigationApprover.update({ where: { userId: extra.vic }, data: { chosenBehind: JSON.stringify([extra.vic]) } });
    for (const who of ["via", "vic"] as const) {
      expect((await see(who, id)).mayDecide).toBe(false);
      await refuses(decision(who, id), 403, "BUDDY_INVESTIGATION_NOT_ALLOWED");
    }
  });
  it("fewer than two can stay on the list, but not be switched on with", async () => {
    await save({ investigationApproverIds: [extra.vic] });
    await save({ polls: false, messagesPerMinute: 22 });
    await save({ investigationsEnabled: false });
    await expect(save({ investigationsEnabled: true })).rejects.toMatchObject({ statusCode: 422, code: "BUDDY_PERSON_INVALID" });
    // Those who are proposed count for that.
    await save({ investigationsEnabled: true, investigationApproverIds: [extra.vic, extra.val] });
  });
  it("switching it on or off is told as well, any other change is not", async () => {
    await save({ investigationsEnabled: false });
    expect((await notices("adm")).map((n) => n.title)).toEqual(["Investigations were switched off"]);
    await save({ polls: false, messagesPerMinute: 20 });
    expect(await notices("adm")).toHaveLength(1);
  });
  it("the choice and the notices stand or fall together", async () => {
    const before = await tenant.buddyChatSettings.findUniqueOrThrow({ where: { id: "global" } });
    await tenant.$executeRawUnsafe("ALTER TABLE `Notification` RENAME COLUMN `body` TO `bodyx`").catch(async () => tenant.$executeRawUnsafe("ALTER TABLE `Notification` CHANGE `body` `bodyx` TEXT NOT NULL"));
    try {
      await expect(save({ investigationApproverIds: [extra.vic, extra.val, ids.dev] })).rejects.toBeTruthy();
    } finally {
      await tenant.$executeRawUnsafe("ALTER TABLE `Notification` CHANGE `bodyx` `body` TEXT NOT NULL");
    }
    expect((await tenant.buddyChatSettings.findUniqueOrThrow({ where: { id: "global" } })).version).toBe(before.version);
    expect(await tenant.buddyInvestigationApprover.count({ where: { userId: ids.dev } })).toBe(0);
  });
  it("need an Employee account", async () => {
    await tenant.user.update({ where: { id: ids.dev }, data: { accountType: "EXTERNAL" }, select: { id: true } });
    await expect(save({ investigationApproverIds: [extra.vic, extra.val, ids.dev] })).rejects.toMatchObject({ statusCode: 422, code: "BUDDY_PERSON_INVALID" });
  });
});

describe("what is kept", () => {
  const auditRows = () => tenant.auditLog.findMany({ where: { action: { startsWith: "buddy.investigation_" } }, orderBy: { id: "asc" } });
  it("the general audit log learns of it when all is over, and gets only its id", async () => {
    await direct("ana", "ben");
    const id = await approved();
    await page(id);
    await inOrg(() => keepInvestigations());
    expect(await auditRows()).toEqual([]);
    await callBy("sup", "post", `/${id}/stop`, {}).expect(200);
    expect(await auditRows()).toEqual([]);
    // Also while Buddy Chat is off or not in the plan: the minute's look does it.
    await inOrg(() => keepInvestigations());
    await inOrg(() => keepInvestigations());
    const rows = await auditRows();
    expect(rows.map((r) => r.action).sort()).toEqual(["buddy.investigation_asked", "buddy.investigation_decided", "buddy.investigation_decided", "buddy.investigation_stopped"]);
    for (const r of rows) expect([r.entityId, r.actorId]).toEqual([id, null]);
    expect(JSON.stringify(rows)).not.toMatch(new RegExp([ids.ana, ids.ben, ids.sup, extra.via, "Case 7"].join("|")));
  });
  it("the minute's look does it, on and off", async () => {
    const id = await ask();
    await tenant.buddyInvestigation.update({ where: { id }, data: { lapsesAt: new Date(Date.now() - 1000) } });
    const later: (() => Promise<void>)[] = [];
    await tenant.buddyDashboardState.deleteMany({});
    await inOrg(() => watchWorkspace(ORG, new Date(), (work) => void later.push(work)));
    for (const work of later) await inOrg(work);
    expect(await row(id)).toMatchObject({ state: "LAPSED", auditedAt: expect.any(Date) });
  });
  it("the asker is reminded once, on the day access ends, unless the note is written", async () => {
    await direct("ana", "ben");
    const [id, closed] = [await approved({ days: 2 }), await approved({ days: 2 })];
    await callBy("sup", "post", `/${closed}/closing`, { text: "Done" }).expect(200);
    await settled();
    const { accessEndsAt } = await row(id);
    const reminders = async () => (await notices("sup")).filter((n) => /ends today/.test(n.title)).length;
    await inOrg(() => keepInvestigations(new Date(accessEndsAt!.getTime() - DAY)));
    expect(await reminders()).toBe(0);
    await inOrg(() => keepInvestigations(accessEndsAt!));
    await inOrg(() => keepInvestigations(accessEndsAt!));
    expect(await reminders()).toBe(1);
  });
  it("goes three years after access ended, one year when it was not approved, never while somebody in it is on hold", async () => {
    await direct("ana", "ben");
    const [open, stopped, refused] = [await approved(), await approved(), await ask()];
    await callBy("sup", "post", `/${stopped}/stop`, {}).expect(200);
    await decision("via", refused, { decision: "REFUSED", note: "No" });
    await inOrg(() => keepInvestigations());
    const night = async (days: number) => {
      await inOrg(() => runBuddyNight(ORG, new Date(Date.now() + days * DAY)));
      return (await tenant.buddyInvestigation.findMany({ select: { id: true } })).map((r) => r.id).sort();
    };
    expect(await night(364)).toEqual([open, stopped, refused].sort());
    const hold = (userId: string) => tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: userId, status: "HELD", exitDay: new Date(), nextDueOn: new Date() }, select: { id: true } });
    for (const who of ["sup", "via", "ana"] as const) {
      const { id } = await hold(idOf(who));
      expect(await night(366)).toEqual([open, stopped, refused].sort());
      await tenant.hrRetentionCase.delete({ where: { id } });
    }
    await inSettings({ enabled: false });
    expect(await night(366)).toEqual([open, stopped].sort());
    expect(await night(3 * 365 - 1)).toEqual([open, stopped].sort());
    expect(await night(3 * 365 + 1)).toEqual([open]);
    expect(await tenant.buddyInvestigationEvent.count({ where: { investigationId: { not: open } } })).toBe(0);
  });
});

describe("erasing, and Download my data", () => {
  const erase = (who: Anyone) => inOrg(async () => tenant.$transaction((tx) => eraseBuddyTx(tx, idOf(who), new Date())));
  it("nobody in a chat that is being read can be erased; afterwards their names go and the record stays", async () => {
    await direct("ana", "ben");
    await direct("ana", "cara");
    const id = await approved({ chats: [between("ana", "ben"), between("ben", "cara"), between("ana", "cara")] });
    await callBy("sup", "post", `/${id}/closing`, { text: "Done with it" }).expect(200);
    await expect(erase("ben")).rejects.toMatchObject({ code: "HR_RETENTION_BLOCKED", message: expect.not.stringMatching(/investigat/i) });
    await callBy("sup", "post", `/${id}/stop`, {}).expect(200);
    await erase("ben");
    expect((await see("sup", id)).chats.map((c) => c.people.map((p) => p.id).sort())).toEqual([[], [], [ids.ana, ids.cara].sort()]);
    expect(await tenant.buddyInvestigationPerson.count({ where: { userId: ids.ben } })).toBe(0);
    expect(await inOrg(() => buddyEraseItems(tenant, ids.ben))).toEqual([]);
    await erase("via");
    await erase("sup");
    const view = await see("adm", id);
    expect(view).toMatchObject({ closing: null, state: "STOPPED", logDamaged: false });
    expect(view.decisions.map((d) => [d.by.id, d.note])).toEqual([[extra.via, null], [extra.vic, null]]);
  });
  it("the asker gets their own words, an approver that they decided, and a person who was read nothing at all", async () => {
    await direct("ana", "ben");
    const id = await approved();
    const file = async (who: Anyone, edition: "self" | "hr" = "self") => {
      const own = await inOrg(() => buddyForExport(edition, idOf(who)));
      return { ...own, rows: own.rows.filter((row) => row.kind !== "Rules accepted") };
    };
    expect((await file("sup")).rows).toEqual([{ chat: null, kind: "Your request for an investigation", sentAt: expect.any(String), editedAt: null, text: `Case 7\n${wanted().reason}` }]);
    expect((await file("via")).rows).toEqual([{ chat: null, kind: "Your decision about an investigation", sentAt: expect.any(String), editedAt: null, text: "Approved" }]);
    expect(JSON.stringify(await file("sup"))).not.toMatch(/Ana|Ben/);
    for (const stopped of [false, true]) {
      if (stopped) await callBy("sup", "post", `/${id}/stop`, {}).expect(200);
      expect(await file("ana")).toEqual({ rows: [], note: null });
      expect((await file("ana", "hr")).note).toBe(stopped ? `${BUDDY_EXPORT_HR_NOTE} Named in 1 ended investigation.` : BUDDY_EXPORT_HR_NOTE);
    }
  });
});

describe("the list", () => {
  it("goes page by page, the newest first", async () => {
    const all = [];
    for (let n = 0; n < 5; n += 1) all.unshift(await ask({ title: `Case ${n}` }));
    for (let n = 0; n < 2; n += 1) all.unshift(await ask({ title: `More ${n}` }, "via"));
    const first = await list("adm", "?limit=5");
    const second = await list("adm", `?limit=5&cursor=${encodeURIComponent(first.cursor!)}`);
    expect([...first.requests, ...second.requests].map((r) => r.id)).toEqual(all);
    expect(second.cursor).toBeNull();
    expect(await sent("ana", await direct("ana", "ben"), "still works")).toBeTruthy();
  });
});
