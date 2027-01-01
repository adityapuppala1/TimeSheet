/** Investigations when two things happen at the same moment (services/buddy/investigations/). No mail can leave: nodemailer is a fake here. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

/** `turn`: what every mail waits for before it goes, as it does when the mail server's limit for this minute is used up. */
const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { turn: null as null | Promise<void>, asked: 0, sent: 0 };
});
vi.mock("nodemailer", () => {
  const sendMail = async () => {
    mail.asked += 1;
    await mail.turn;
    mail.sent += 1;
    return { messageId: "fake", response: "250 fake" };
  };
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail });
  return { default: { createTransport }, createTransport };
});
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
/** Something that happens between two steps of the server. */
const pause = vi.hoisted(() => ({ beforeEntry: null as null | (() => Promise<void>) }));
vi.mock("../../src/services/buddy/investigations/log.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/investigations/log.js")>();
  const addEntry: typeof real.addEntry = async (...all) => {
    if (all[3].what !== "ASKED") await pause.beforeEntry?.();
    return real.addEntry(...all);
  };
  return { ...real, addEntry };
});

import { clearOldMessages } from "../../src/services/buddy/retention.js";
import { decideProposal } from "../../src/services/buddy/investigations/proposals.js";
import { getBuddySettings, readBuddyStored, saveBuddySettings } from "../../src/services/buddy/settings.js";
import { call, closeWorld, direct, freshChats, ids, inOrg, openWorld, sent, tenant } from "../helpers/buddy-world.js";
import { approved, ask, callBy, closeInvestigations, decision, extra, freshInvestigations, logOf, openInvestigations, passwordSession, read, row, settled, writtenAt } from "../helpers/investigation-world.js";

const DAY = 86_400_000;
beforeAll(async () => {
  await openWorld();
  await openInvestigations();
}, 120_000);
beforeEach(async () => {
  pause.beforeEntry = null;
  await freshChats();
  await freshInvestigations();
});
afterAll(async () => {
  await closeInvestigations();
  await closeWorld();
});
const slowly = (ms = 120) => {
  pause.beforeEntry = () => new Promise((r) => setTimeout(r, ms));
};

it("two approvals at the same moment: both count, and access begins once", async () => {
  await direct("ana", "ben");
  for (let turn = 0; turn < 3; turn += 1) {
    const id = await ask();
    slowly();
    const answers = await Promise.all([decision("via", id), decision("vic", id)]);
    pause.beforeEntry = null;
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(await logOf(id)).toEqual(["ASKED", "APPROVED", "APPROVED"]);
    const { state, approvedAt } = await row(id);
    const last = await tenant.buddyInvestigationApproval.findFirstOrThrow({ where: { investigationId: id }, orderBy: { at: "desc" } });
    expect([state, approvedAt]).toEqual(["APPROVED", last.at]);
    await read("sup", id).expect(200);
  }
});

it("the same approver twice at the same moment counts once", async () => {
  const id = await ask();
  slowly();
  const answers = await Promise.all([decision("via", id), decision("via", id), decision("via", id)]);
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
  expect(await row(id)).toMatchObject({ state: "WAITING", entries: 2 });
  // Whatever the code does, the table itself refuses it.
  const { investigationId, approverId, ...rest } = await tenant.buddyInvestigationApproval.findFirstOrThrow({ where: { investigationId: id }, omit: { sealEnc: false } });
  await expect(tenant.buddyInvestigationApproval.create({ data: { ...rest, investigationId, approverId, at: new Date(rest.at.getTime() + 1000) } })).rejects.toMatchObject({ code: "P2002" });
});

it("an approval and a refusal at the same moment never open anything", async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    const id = await ask({}, turn === 2 ? "vet" : "sup");
    await decision("via", id);
    slowly(60);
    const [yes, no] = await Promise.all([decision("vic", id), decision("val", id, { decision: "REFUSED", note: "No" })]);
    pause.beforeEntry = null;
    expect([yes.status, no.status].sort()).toEqual([200, 409]);
    expect((await row(id)).state).toBe(yes.status === 200 ? "APPROVED" : "REFUSED");
  }
});

it("whoever leaves the list while the second approval is given was still on it: the change of the list waits. Once it is made, their approval counts no more", async () => {
  await direct("ana", "ben");
  const [during, after] = [await ask(), await ask()];
  for (const id of [during, after]) await decision("via", id);
  const leave = async () => {
    const { settings, version } = await inOrg(() => readBuddyStored());
    await inOrg(() => saveBuddySettings({ id: ids.sup }, { version, settings: { ...settings, investigationApproverIds: [extra.vic, extra.val, extra.vet] } }));
  };
  let left = false;
  let leftDuring: boolean | null = null;
  let leaving: Promise<void> | null = null;
  pause.beforeEntry = async () => {
    pause.beforeEntry = null;
    leaving = leave().then(() => {
      left = true;
    });
    await new Promise((r) => setTimeout(r, 400));
    leftDuring = left;
  };
  expect((await decision("vic", during)).body.state).toBe("APPROVED");
  await leaving;
  expect([leftDuring, left]).toEqual([false, true]);
  expect(await tenant.buddyInvestigationApprover.count({ where: { userId: extra.via } })).toBe(0);
  expect((await decision("vic", after)).body).toMatchObject({ state: "WAITING", approvals: 2 });
  expect((await decision("val", after)).body.state).toBe("APPROVED");
});

it("a save of the settings and a decision about proposed approvers don't wait until the mail server takes the mails", async () => {
  let go = (): void => undefined;
  Object.assign(mail, { asked: 0, sent: 0, turn: new Promise<void>((r) => (go = r)) });
  const as = (id: string) => ({ id, sessionId: passwordSession(id) });
  try {
    const { settings, version } = await inOrg(() => readBuddyStored());
    await inOrg(() => saveBuddySettings(as(ids.sup), { version, settings: { ...settings, investigationApproverIds: [extra.vic, extra.val, extra.vet, ids.dev] } }));
    await vi.waitFor(() => expect(mail.asked).toBeGreaterThan(0), 10_000);
    const { hash } = (await inOrg(() => getBuddySettings(extra.adm))).approversProposal!;
    const before = mail.asked;
    await inOrg(() => decideProposal(as(extra.adm), { decision: "REFUSED", hash }));
    await vi.waitFor(() => expect(mail.asked).toBeGreaterThan(before), 10_000);
    expect(mail.sent).toBe(0);
  } finally {
    go();
    mail.turn = null;
  }
  await settled();
  expect(mail.sent).toBe(mail.asked);
});

it("opening against stopping: what is opened is in the log before the stop, and nothing is opened after it", async () => {
  await direct("ana", "ben");
  const id = await approved();
  slowly(40);
  const [stop, ...pages] = await Promise.all([callBy("adm", "post", `/${id}/stop`, {}), ...Array.from({ length: 4 }, () => read("sup", id))]);
  expect(stop.status).toBe(200);
  const log = await logOf(id);
  expect(log.at(-1)).toBe("STOPPED");
  expect(pages.filter((p) => p.status === 200).length).toBeLessThanOrEqual(log.filter((what) => what === "OPENED_CHAT").length);
  for (const p of pages) expect([200, 409]).toContain(p.status);
  expect((await read("sup", id)).status).toBe(409);
});

it("the nightly job deletes nothing in the chat from the second approval until the end, and nobody edits or deletes in it", async () => {
  const chatId = await direct("ana", "ben");
  const { seq } = await sent("ana", chatId, "An old one");
  await sent("ana", chatId, "A new one");
  await writtenAt(chatId, [new Date(Date.now() - 40 * DAY)]);
  const id = await ask();
  await decision("via", id);
  // One person alone, or one approval, freezes nothing.
  await call("ana", "patch", `/chats/${chatId}/messages/${seq + 1}`, { html: "<p>Changed</p>" }).expect(200);
  await decision("vic", id);
  const refused = await call("ana", "delete", `/chats/${chatId}/messages/${seq + 1}`);
  expect([refused.status, /investigat|hold/i.test(refused.body.message)]).toEqual([409, false]);
  expect(await inOrg(() => clearOldMessages(30))).toMatchObject({ messagesDeleted: 0, chatsHeld: 1 });
  await callBy("sup", "post", `/${id}/stop`, {}).expect(200);
  expect(await inOrg(() => clearOldMessages(30))).toMatchObject({ messagesDeleted: 1 });
  await call("ana", "delete", `/chats/${chatId}/messages/${seq + 1}`).expect(200);
});
