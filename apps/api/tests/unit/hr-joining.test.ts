/**
 * Programme phase 5 D5 to D13, D32, D33: the joining page behind its link (which links work, what is shown back, what is taken), HR's side
 * of it, conversion and withdrawal, the hourly part, and what erasing and exporting leave. In-memory workspace, no email, no files on disk.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { HR_DEFAULT_JOINING_SETTINGS, hrJoinerDetailsSchema, type HrJoinerRules } from "@timesheet/shared";
import { as, code, ctx, gate, refused, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { leftOutOfPlan } from "../helpers/open-modules.js";

vi.mock("../../src/services/module-access.service.js", async (actual) => (await import("../helpers/open-modules.js")).openModules(await actual<object>()));
vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
const mail = vi.hoisted(() => ({ transactional: vi.fn(), inApp: vi.fn(), notice: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchInAppToMany: mail.inApp, dispatchNotification: mail.notice }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
vi.mock("../../src/services/planning.service.js", async (original) => ({ ...(await original<object>()), getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5] }) }));
const ai = vi.hoisted(() => ({ check: vi.fn(), ask: vi.fn(), state: vi.fn() }));
vi.mock("../../src/services/hr-joining-ai/index.js", () => ({ checkHrPhoto: ai.check, askHrJoiningGuides: ai.ask, hrPhotoCheckState: ai.state }));
const change = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../../src/services/hr-change/hr-change.service.js", async (original) => ({ ...(await original<object>()), createHrChangeRequest: change.create }));
const photo = vi.hoisted(() => ({ hints: vi.fn() }));
vi.mock("../../src/services/hr-joining/photo.js", () => ({ hrPhotoHints: photo.hints }));
vi.mock("../../src/services/virus-scan.service.js", async (original) => ({ ...(await original<object>()), assertUploadIsClean: async () => ({ scanned: false, clean: true }) }));
const bytes = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/hr-documents/document-store.js", async (original) => ({ ...(await original<object>()), readHrDocumentFile: bytes }));

const waiting = await import("../../src/services/hr-joining/details-waiting.js");
const portal = await import("../../src/services/hr-joining/portal.js");
const documents = await import("../../src/services/hr-joining/documents.js");
const hr = await import("../../src/services/hr-joining/hr-portal.js");
const links = await import("../../src/services/hr-joining/links.js");
const conversion = await import("../../src/services/hr-joining/conversion.js");
const steps = await import("../../src/services/hr-joining/steps.js");
const record = await import("../../src/services/hr-joining/subject-record.js");
const reminders = await import("../../src/services/hr-joining/reminders.js");
const counter = await import("../../src/services/hr-rate-limit-counter.js");

const PAN = "ABCDE1234F";
const ACCOUNT = "123456789012";
const DETAILS = { legalName: "Priya Marie Nair", dateOfBirth: "1998-04-02", pan: PAN, nationality: "Indian", bank: { accountNumber: ACCOUNT, ifsc: "HDFC0001234", accountHolderName: "Priya Nair", bankName: "A bank" } };
// The four digits inside a random id are no year of birth.
const SECRET = new RegExp(`${PAN}|${ACCOUNT}|Priya Marie|(?<![\\w-])1998`);
const DEAD = [404, "HR_JOINING_LINK"];
const admin = () => ({ ...as("omar"), role: "ADMIN", permissions: ["users:manage", "audit:view", "settings:manage"] });
const joiner = () => ctx.world.hrPreJoiner[0];
const token = (call = -1) => (mail.transactional.mock.calls.at(call)![0] as { vars: { joiningLink: string } }).vars.joiningLink.split("#")[1];
const sendLink = (endOthers = true) => run(() => hr.sendHrJoinerLink(as("hana"), "pj-1", { endOthers }));
const page = (t: unknown) => run(() => portal.getHrPublicJoining(t));
const save = (t: string, over: object = DETAILS) => run(() => portal.saveHrPublicDetails(t, over));
async function settings(over: object = {}) {
  const { getHrJoiningSettings } = await import("../../src/services/hr-joining/settings.js");
  ctx.world.hrJoiningSettings.length = 0;
  ctx.world.hrJoiningSettings.push({ id: "default", ...(await run(() => getHrJoiningSettings())), version: 1, portalEnabled: true, askPolicies: false, ...over });
}

beforeEach(async () => {
  setUpHiringWorld();
  gate.onboarding = true;
  ctx.client.holiday = { findMany: async () => [] };
  counter.setHrRateLimitCounterBackend("memory");
  for (const mock of [...Object.values(mail), ...Object.values(ai), change.create, photo.hints, bytes]) mock.mockReset();
  mail.transactional.mockResolvedValue({ ok: true });
  ai.state.mockResolvedValue("ON");
  bytes.mockImplementation(async () => Buffer.from("photo"));
  ctx.world.hrPreJoiner.push({ id: "pj-1", name: "Priya Nair", personalEmail: "priya@test.example", phone: "+919876543210", status: "ACCEPTED", acceptedAt: new Date(), erasedAt: null, userId: null, designation: "Engineer", department: "Engineering", managerId: "ravi", siteId: null, employmentType: "FULL_TIME", plannedJoinDate: new Date("2027-01-04T00:00:00Z") });
  await settings();
});

describe("the link", () => {
  it("is stored as a hash, goes out as sensitive mail, and stands in no audit row", async () => {
    await sendLink();
    const t = token();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mail.transactional.mock.calls[0][0]).toMatchObject({ to: "priya@test.example", sensitive: true, skipBcc: true });
    expect(JSON.stringify([ctx.world.hrJoinerLink, ctx.world.auditLog])).not.toMatch(new RegExp(`${t}|priya@test`));
    expect((await page(t)).firstName).toBe("Priya");
  });

  it("every way for it not to work is one and the same answer", async () => {
    await sendLink();
    const t = token();
    const first = await refused(() => portal.getHrPublicJoining("x".repeat(43)));
    expect(first.slice(0, 2)).toEqual(DEAD);
    const link = ctx.world.hrJoinerLink[0];
    const cases: [string, () => void, () => void][] = [
      ["malformed", () => {}, () => {}],
      ["ended", () => (link.endedAt = new Date()), () => (link.endedAt = null)],
      ["past its day", () => (link.expiresOn = new Date("2026-12-24T00:00:00Z")), () => (link.expiresOn = new Date("2027-01-20T00:00:00Z"))],
      ["withdrawn", () => (joiner().status = "WITHDRAWN"), () => (joiner().status = "ACCEPTED")],
      ["joined", () => (joiner().status = "JOINED"), () => (joiner().status = "ACCEPTED")],
      ["erased", () => (joiner().erasedAt = new Date()), () => (joiner().erasedAt = null)],
      ["module off", () => (gate.onboarding = false), () => (gate.onboarding = true)],
      ["left out of the plan", () => void leftOutOfPlan.add("onboarding.joiners"), () => leftOutOfPlan.clear()],
      ["page off", () => (ctx.world.hrJoiningSettings[0].portalEnabled = false), () => (ctx.world.hrJoiningSettings[0].portalEnabled = true)]
    ];
    for (const [what, spoil, mend] of cases) {
      spoil();
      const tried = what === "malformed" ? [undefined, "", 5, ["a"], "short", `${t}x`] : [t];
      for (const one of tried) {
        expect(await refused(() => portal.getHrPublicJoining(one)), what).toEqual(first);
        expect(await refused(() => portal.saveHrPublicDetails(one, DETAILS)), what).toEqual(first);
      }
      mend();
    }
    expect((await page(t)).firstName).toBe("Priya");
  });

  it("the present one is as good as the older ones, until HR ends the others; a mail that did not leave changes nothing", async () => {
    await sendLink();
    const first = token();
    await sendLink(false);
    expect((await page(first)).firstName).toBe("Priya");
    mail.transactional.mockResolvedValueOnce({ ok: false });
    expect(await code(() => hr.sendHrJoinerLink(as("hana"), "pj-1", { endOthers: true }))).toEqual([502, "HR_JOINING_MAIL_FAILED"]);
    expect((await page(first)).firstName).toBe("Priya");
    await sendLink(true);
    expect(await code(() => portal.getHrPublicJoining(first))).toEqual(DEAD);
    expect((await page(token())).firstName).toBe("Priya");
  });

  it("is refused with a reason HR can act on", async () => {
    const send = () => hr.sendHrJoinerLink(as("hana"), "pj-1", { endOthers: true });
    joiner().personalEmail = null;
    expect(await code(send)).toEqual([409, "HR_JOINING_NO_EMAIL"]);
    joiner().personalEmail = "priya@test.example";
    joiner().status = "OFFERED";
    expect(await code(send)).toEqual([409, "HR_JOINING_NOT_ACCEPTED"]);
    joiner().status = "ACCEPTED";
    ctx.world.hrJoiningSettings[0].portalEnabled = false;
    expect(await code(send)).toEqual([409, "HR_JOINING_PORTAL_OFF"]);
    expect(mail.transactional).not.toHaveBeenCalled();
  });
});

describe("what the joiner gives", () => {
  it("comes back masked to them and to HR, is sealed in the row, and is only named in the audit", async () => {
    await sendLink();
    const after = await save(token());
    const forHr = await run(() => hr.getHrJoinerPortal(as("hana"), "pj-1"));
    for (const view of [after.details, forHr.details!]) {
      expect(view.masked.pan).toMatch(/234F$/);
      expect(view.open.nationality).toBe("Indian");
    }
    expect(JSON.stringify([after, forHr])).not.toMatch(SECRET);
    expect(JSON.stringify([ctx.world.hrJoinerDetails, ctx.world.auditLog])).not.toMatch(new RegExp(`${SECRET.source}|Indian`));
    const { metadata } = ctx.world.auditLog.find((a) => a.action === "hr.joining_details_saved")!;
    expect([metadata.preJoinerId, new Set(metadata.fields)]).toEqual(["pj-1", new Set(Object.keys(DETAILS))]);
  });

  it("a field left out stays, null clears it, and a changed bank account is told to them by mail without a link", async () => {
    await sendLink();
    const t = token();
    await save(t);
    await save(t, { pan: null });
    const { masked } = (await page(t)).details;
    expect([masked.pan, masked.bank === null]).toEqual([null, false]);
    mail.transactional.mockClear();
    await save(t, { bank: { ...DETAILS.bank, accountNumber: "999999999999" } });
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledTimes(1));
    const [sent] = mail.transactional.mock.calls[0] as [{ templateKey: string; vars: object }];
    expect(sent.templateKey).toBe("hr.joiner_bank_changed");
    expect(JSON.stringify(sent)).not.toMatch(/joiningLink|999999999999/);
  });

  it("a field that is not asked for, or a value the profile would refuse, is not taken, and the message does not repeat it", async () => {
    await sendLink();
    const t = token();
    const [status, name, message] = await refused(() => portal.saveHrPublicDetails(t, { bloodGroup: "O+" }));
    expect([status, name, message.includes("O+")]).toEqual([422, "HR_JOINING_FORM", false]);
    const bad = hrJoinerDetailsSchema.safeParse({ pan: "NOTAPAN" });
    expect(JSON.stringify(bad.error?.issues)).not.toContain("NOTAPAN");
    await expect(save(t, { pan: "NOTAPAN" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(save(t, { status: "JOINED", userId: "hana" })).rejects.toMatchObject({ name: "ZodError" });
    expect(await code(() => portal.saveHrPublicDetails(t, { dateOfBirth: "2027-01-01" }))).toEqual([422, "HR_JOINING_FORM"]);
    expect(ctx.world.hrJoinerDetails).toHaveLength(0);
  });

  it("the page names the manager and the buddy, and holds no id, address or number of anybody", async () => {
    ctx.world.hrJoiningPlan.push({ id: "pl-1", preJoinerId: "pj-1", userId: null, version: 1, buddyId: "tara", firstWeek: [{ id: "w1", day: 1, title: "Welcome", withPersonId: "ravi" }], goals: [{ id: "g1", dueDay: 30, title: "A PRIVATE GOAL", doneAt: null, doneById: null }] });
    await sendLink();
    const text = JSON.stringify(await page(token()));
    expect(text).toContain('"buddyName"');
    expect(text).not.toMatch(/withPersonId|"ravi"|"tara"|@test|98765|PRIVATE GOAL|pj-1/);
  });
});

describe("a photo for the AI's look (D21)", () => {
  const type = (over: object) => ({ id: "t-1", code: null, name: "Degree", category: "EDUCATION", sensitive: false, employeeCanUpload: true, hiddenFromPerson: false, archivedAt: null, uploadNotice: null, hasExpiry: false, maskedCopyOnly: false, sortOrder: 1, ...over });
  const file = (mime: string) => ({ id: "d-1", typeId: "t-1", preJoinerId: "pj-1", userId: null, mime, status: "PENDING", isCurrent: true, deletedAt: null, purgedAt: null, storageKey: "k", dataKeyEnc: "e", sha256: "s", uploadedById: "pj-1", createdAt: new Date() });
  async function withFile(over: object, mime = "image/jpeg") {
    gate.documents = true;
    ctx.world.hrDocumentType.length = 0;
    ctx.world.hrDocumentType.push(type(over));
    ctx.world.hrDocument.push(file(mime));
    const rules = Object.fromEntries(Object.entries(HR_DEFAULT_JOINING_SETTINGS.rules).map(([k, r]) => [k, { ...r, documents: [{ typeId: "t-1", required: true }] }]));
    await settings({ rules });
    await sendLink();
    return token();
  }

  it("education photos only: an ID, an address, a bank, a restricted or a health document, and a PDF, never reach a model", async () => {
    const t = await withFile({});
    for (const [over, mime] of [[{ category: "IDENTITY" }], [{ category: "ADDRESS" }], [{ category: "BANK" }], [{ category: "MEDICAL" }], [{ sensitive: true }], [{}, "application/pdf"]] as [object, string?][]) {
      Object.assign(ctx.world.hrDocumentType[0], type(over));
      ctx.world.hrDocument[0].mime = mime ?? "image/jpeg";
      expect((await page(t)).documents.every((d) => !d.canCheck), JSON.stringify(over)).toBe(true);
      expect(await code(() => documents.checkHrPublicDocument(t, "d-1"))).toEqual([409, "HR_JOINING_DOCUMENT_GONE"]);
    }
    expect([ai.check.mock.calls.length, bytes.mock.calls.length]).toEqual([0, 0]);
  });

  it("one look for a file, whose hints are the fixed ones; another joiner's file is not theirs", async () => {
    ai.check.mockResolvedValue(["NAME_DIFFERS"]);
    const t = await withFile({});
    ctx.world.hrDocument.push({ ...file("image/jpeg"), id: "d-2", preJoinerId: "pj-2" });
    expect(await code(() => documents.checkHrPublicDocument(t, "d-2"))).toEqual([409, "HR_JOINING_DOCUMENT_GONE"]);
    const seen = await run(() => documents.checkHrPublicDocument(t, "d-1"));
    expect(seen.documents[0].file!.hints).toEqual(["NAME_DIFFERS"]);
    await run(() => documents.checkHrPublicDocument(t, "d-1"));
    expect(ai.check).toHaveBeenCalledTimes(1);
    expect(ai.check.mock.calls[0][1]).toEqual(["Priya Nair"]);
  });
});

describe("a photo over the pixel limit", () => {
  it("is refused from its header: the hints never decode it", async () => {
    gate.documents = true;
    ctx.world.hrDocumentType.length = 0;
    ctx.world.hrDocumentType.push({ id: "t-1", code: null, name: "Degree", category: "EDUCATION", sensitive: false, employeeCanUpload: true, hiddenFromPerson: false, archivedAt: null, uploadNotice: null, hasExpiry: false, maskedCopyOnly: false, sortOrder: 1 });
    await settings({ rules: Object.fromEntries(Object.entries(HR_DEFAULT_JOINING_SETTINGS.rules).map(([k, r]) => [k, { ...r, documents: [{ typeId: "t-1", required: true }] }])) });
    await sendLink();
    const buffer = await sharp({ create: { width: 10_000, height: 5_000, channels: 3, background: "white" } }).png().toBuffer();
    const form = JSON.stringify({ typeId: "t-1", expiresOn: null, maskedCopyConfirmed: false });
    expect(await code(() => documents.addHrPublicDocument(token(), "pj-1", form, { buffer, originalName: "degree.png" }))).toEqual([422, "HR_DOCUMENT_IMAGE_TOO_BIG"]);
    expect(photo.hints).not.toHaveBeenCalled();
    expect(ctx.world.hrDocument).toHaveLength(0);
  });
});

describe("HR's side", () => {
  it("does not exist without hr:view, and shows a reader which details are given but not what they are", async () => {
    await sendLink();
    await save(token());
    for (const viewer of [admin(), as("ravi"), as("omar")]) expect(await refused(() => hr.getHrJoinerPortal(viewer, "pj-1"))).toEqual(await refused(() => hr.getHrJoinerPortal(viewer, "nobody")));
    const reader = { ...as("tara"), permissions: ["hr:view"] };
    const view = await run(() => hr.getHrJoinerPortal(reader, "pj-1"));
    expect([view.details, view.given.includes("pan"), Object.values(view.can).some(Boolean)]).toEqual([null, true, false]);
    for (const write of [() => hr.sendHrJoinerLink(reader, "pj-1", { endOthers: true }), () => hr.endHrJoinerAccess(reader, "pj-1", {}), () => hr.sendBackHrJoinerDetails(reader, "pj-1", { fields: ["pan"], reason: "x" })]) expect(await code(write)).toEqual([403, "HR_JOINING_FORBIDDEN"]);
  });

  it("sending a detail back empties it and shows the reason on the page, not in the mail", async () => {
    await sendLink();
    const t = token();
    await save(t);
    mail.transactional.mockClear();
    await run(() => hr.sendBackHrJoinerDetails(as("hana"), "pj-1", { fields: ["pan"], reason: "MARKER not readable" }));
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledTimes(1));
    expect(JSON.stringify([mail.transactional.mock.calls, ctx.world.auditLog])).not.toContain("MARKER");
    const again = await page(t);
    expect([again.details.masked.pan, again.steps.find((s) => s.kind === "PERSONAL")]).toEqual([null, expect.objectContaining({ state: "AGAIN", reason: "MARKER not readable" })]);
  });

  it("a question is sealed, answered once, and the answer stays out of the mail", async () => {
    await sendLink();
    const t = token();
    await run(() => portal.askHrPublicQuestion(t, { text: "MARKER may I start later?" }));
    expect(JSON.stringify([ctx.world.hrJoinerQuestion, ctx.world.auditLog, mail.inApp.mock.calls])).not.toContain("MARKER");
    const [{ id }] = ctx.world.hrJoinerQuestion;
    mail.transactional.mockClear();
    await run(() => hr.answerHrJoinerQuestion(as("hana"), id, { answer: "REPLY yes" }));
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(mail.transactional.mock.calls)).not.toContain("REPLY");
    expect(await code(() => hr.answerHrJoinerQuestion(as("hana"), id, { answer: "no" }))).toEqual([409, "HR_JOINING_ANSWERED"]);
    expect((await page(t)).questions[0].answer).toBe("REPLY yes");
  });

  it("'I cannot join' tells HR and ends nothing", async () => {
    await sendLink();
    const t = token();
    await run(() => portal.sayHrCannotJoin(t, { note: "MARKER another job", confirm: true }));
    expect([joiner().status, (await page(t)).cannotJoinAt !== null]).toEqual(["ACCEPTED", true]);
    expect((await run(() => hr.getHrJoinerPortal(as("hana"), "pj-1"))).cannotJoin!.note).toBe("MARKER another job");
    expect(JSON.stringify([ctx.world.hrJoinerPortal, ctx.world.auditLog, mail.inApp.mock.calls])).not.toContain("MARKER");
  });
});

describe("access that HR ended", () => {
  const end = () => run(() => hr.endHrJoinerAccess(as("hana"), "pj-1", {}));
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 30));

  it("stays ended: no reminder, answer or request to send again makes a new link, and HR's own work goes on", async () => {
    await sendLink();
    const t = token();
    await save(t);
    await run(() => portal.askHrPublicQuestion(t, { text: "When?" }));
    joiner().plannedJoinDate = new Date("2026-12-28T00:00:00Z");
    // One reminder was queued already.
    await run(() => links.queueHrJoinerMailTx(ctx.client as never, "pj-1", "REMINDER"));
    mail.transactional.mockClear();
    expect((await end()).link.accessEndedAt).toEqual(expect.any(String));

    expect(await run(() => reminders.queueHrJoinerReminders(new Date()))).toBe(0);
    const sentBack = await run(() => hr.sendBackHrJoinerDetails(as("hana"), "pj-1", { fields: ["pan"], reason: "Not readable" }));
    expect(sentBack.details!.masked.pan).toBeNull();
    await run(() => hr.answerHrJoinerQuestion(as("hana"), ctx.world.hrJoinerQuestion[0].id, { answer: "At nine" }));
    // One that slipped in is dropped, not sent.
    Object.assign(ctx.world.hrJoinerPortal[0], { mailsDue: ["AGAIN"], mailDueAt: new Date(0) });
    expect(await run(() => reminders.sendWaitingHrJoinerMails(new Date()))).toBe(0);
    await quiet();
    expect(mail.transactional).not.toHaveBeenCalled();
    expect(ctx.world.hrJoinerPortal[0]).toMatchObject({ mailsDue: [], mailDueAt: null });
    expect(ctx.world.hrJoinerLink.map((l) => l.endedAt !== null)).toEqual([true]);
    expect(await code(() => portal.getHrPublicJoining(t))).toEqual(DEAD);
  });

  it("comes back by HR's own new link only: not by a new address, nor by a link whose mail did not leave", async () => {
    await sendLink();
    await end();
    await run(() => conversion.followHrPreJoinerEditTx(ctx.client as never, "pj-1", ["personalEmail", "employmentType"]));
    mail.transactional.mockResolvedValueOnce({ ok: false });
    expect(await code(() => hr.sendHrJoinerLink(as("hana"), "pj-1", { endOthers: true }))).toEqual([502, "HR_JOINING_MAIL_FAILED"]);
    expect(ctx.world.hrJoinerPortal[0].accessEndedAt).toBeInstanceOf(Date);
    const view = await sendLink();
    expect(view.link.accessEndedAt).toBeNull();
    expect((await page(token())).firstName).toBe("Priya");
  });
});

describe("details that cannot be sent for approval", () => {
  it("are tried a limited number of times, then HR is told once without a value, and the erasure still takes them", async () => {
    await sendLink();
    await save(token());
    vi.spyOn(console, "error").mockImplementation(() => {});
    change.create.mockRejectedValue(new Error("the handler refuses"));
    joiner().userId = "asha";
    await run(() => conversion.moveHrJoiningToUserTx(ctx.client as never, "pj-1", "asha"));
    mail.inApp.mockClear();
    const details = () => ctx.world.hrJoinerDetails[0];
    for (let i = 1; i <= conversion.HR_JOINING_DETAILS_ATTEMPTS; i++) {
      expect([details().state, await run(() => waiting.hrJoiningFieldsWaiting("asha"))]).toEqual(["DUE", expect.arrayContaining(["pan"])]);
      expect(mail.inApp).not.toHaveBeenCalled();
      details().tryAt = new Date(0);
      await run(() => conversion.settleHrJoiningDetails());
      // Later each time.
      if (i < conversion.HR_JOINING_DETAILS_ATTEMPTS) expect(details().tryAt.getTime() - Date.now()).toBe(i * 3_600_000);
    }
    expect(details()).toMatchObject({ state: "FAILED", tryAt: null });
    for (let i = 0; i < 3; i++) await run(() => conversion.settleHrJoiningDetails());
    expect(change.create).toHaveBeenCalledTimes(conversion.HR_JOINING_DETAILS_ATTEMPTS);
    expect(mail.inApp).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mail.inApp.mock.calls)).not.toMatch(SECRET);
    // They can enter them themselves again.
    expect(await run(() => waiting.hrJoiningFieldsWaiting("asha"))).toEqual([]);
    const items = await run(() => record.joiningEraseItems(ctx.client as never, { userId: "asha", preJoinerIds: ["pj-1"] }));
    await run(() => record.eraseJoiningTx(ctx.client as never, items, "Erased", new Date()));
    expect(ctx.world.hrJoinerDetails).toHaveLength(0);
  });
});

describe("when it ends", () => {
  it("a withdrawal deletes what they typed, ends the link and leaves no mail waiting", async () => {
    await sendLink();
    const t = token();
    await save(t);
    await run(() => conversion.closeHrJoiningTx(ctx.client as never, "pj-1", "hana"));
    expect(ctx.world.hrJoinerDetails).toHaveLength(0);
    expect(await code(() => portal.getHrPublicJoining(t))).toEqual(DEAD);
  });

  it("a new address ends the links that went to the old one; another change does not", async () => {
    await sendLink();
    const t = token();
    await run(() => conversion.followHrPreJoinerEditTx(ctx.client as never, "pj-1", ["name"]));
    expect((await page(t)).firstName).toBe("Priya");
    await run(() => conversion.followHrPreJoinerEditTx(ctx.client as never, "pj-1", ["personalEmail"]));
    expect(await code(() => portal.getHrPublicJoining(t))).toEqual(DEAD);
  });

  it("the open details go to the profile by themselves; the sealed ones wait for a second person", async () => {
    await sendLink();
    await save(token());
    const profile = await run(() => conversion.hrJoinerProfileTx(ctx.client as never, "pj-1"));
    expect(profile).toEqual({ nationality: "Indian" });
  });
});

describe("the hourly part", () => {
  it("reminds once, only who starts soon and has something left to do", async () => {
    await sendLink();
    const queue = () => run(() => reminders.queueHrJoinerReminders(new Date()));
    // Ten days ahead, with a reminder five days before.
    expect(await queue()).toBe(0);
    joiner().plannedJoinDate = new Date("2026-12-28T00:00:00Z");
    ctx.world.hrJoinerPortal[0].cannotJoinAt = new Date();
    expect(await queue()).toBe(0);
    ctx.world.hrJoinerPortal[0].cannotJoinAt = null;
    expect([await queue(), await queue()]).toEqual([1, 0]);
    mail.transactional.mockClear();
    expect(await run(() => reminders.sendWaitingHrJoinerMails(new Date()))).toBe(1);
    expect(mail.transactional.mock.calls[0][0]).toMatchObject({ templateKey: "hr.joiner_reminder" });
  });

  it("gives up on a mail after its tries, and leaves no link behind that nobody has", async () => {
    await sendLink();
    await run(() => links.queueHrJoinerMailTx(ctx.client as never, "pj-1", "REMINDER"));
    mail.transactional.mockResolvedValue({ ok: false });
    for (let i = 0; i < links.HR_JOINER_MAIL_ATTEMPTS + 3; i++) {
      ctx.world.hrJoinerPortal[0].mailDueAt &&= new Date(0);
      await run(() => reminders.sendWaitingHrJoinerMails(new Date()));
    }
    expect(mail.transactional).toHaveBeenCalledTimes(1 + links.HR_JOINER_MAIL_ATTEMPTS);
    expect([ctx.world.hrJoinerLink.length, ctx.world.hrJoinerPortal[0].mailDueAt]).toEqual([1, null]);
  });
});

describe("the steps", () => {
  const rules: HrJoinerRules = { ...HR_DEFAULT_JOINING_SETTINGS.rules.FULL_TIME, documents: [] };
  const facts = (over: object) => ({ acceptedAt: new Date(), rules, data: {}, again: {}, savedAt: null, documents: [], policies: { asked: 0, accepted: 0, lastAt: null }, ...over });
  const of = (over: object, kind: string) => steps.hrPortalStepsOf(facts(over)).find((s) => s.kind === kind)!;

  it("are done by the required fields; what HR sent back is asked again until it is given", () => {
    const bank = { bank: DETAILS.bank };
    expect(of({}, "BANK").state).toBe("TODO");
    expect(of({ data: bank }, "BANK").state).toBe("DONE");
    expect(of({ again: { bank: { reason: "Wrong", at: "x" } } }, "BANK")).toMatchObject({ state: "AGAIN", reason: "Wrong" });
    expect(of({ data: bank, again: { bank: { reason: "Wrong", at: "x" } } }, "BANK").state).toBe("DONE");
  });

  it("a document waits for HR as checking, and one that was sent back says why", () => {
    const doc = (status: string, rejectReason: string | null = null) => ({ documents: [{ typeId: "t", title: "Degree", required: true, file: { status, rejectReason, sentAt: new Date() } }] });
    expect([of(doc("PENDING"), "DOCUMENT").state, of(doc("VERIFIED"), "DOCUMENT").state]).toEqual(["CHECKING", "DONE"]);
    expect(of(doc("REJECTED", "Cut off"), "DOCUMENT")).toMatchObject({ state: "AGAIN", reason: "Cut off" });
  });
});

describe("erasing and exporting (D33)", () => {
  const subject = { userId: null, preJoinerIds: ["pj-1"] };

  it("the export masks sealed details and never gives a background check to the person", async () => {
    await sendLink();
    await save(token());
    ctx.world.hrBackgroundCheck.push({ id: "c-1", preJoinerId: "pj-1", userId: null, status: "CONCERN", provider: "MARKER", agreedAt: null, noteEnc: null, reportDocumentId: null, version: 1, updatedById: "hana", updatedAt: new Date() });
    const own = await run(() => record.joiningForExport("self", as("asha"), subject));
    expect(JSON.stringify(own)).not.toMatch(new RegExp(`${SECRET.source}|MARKER`));
    expect(own.backgroundCheck).toEqual({ rows: [], note: record.HR_EXPORT_BACKGROUND_NOTE });
    // The same sentence when there is none, so it gives nothing away.
    ctx.world.hrBackgroundCheck.length = 0;
    expect((await run(() => record.joiningForExport("self", as("asha"), subject))).backgroundCheck).toEqual(own.backgroundCheck);
  });

  it("every mail to them carries their id and no address, by which the mail log is emptied", async () => {
    await sendLink();
    expect(mail.transactional.mock.calls[0][0].metadata).toEqual({ hrPersonId: "pj-1" });
    const deleteMany = vi.fn(async (_args: unknown) => ({ count: 0 }));
    const tx = { emailLog: { deleteMany } } as never;
    await record.forgetHrJoinerEmailsTx(tx, [], [null]);
    expect(deleteMany).not.toHaveBeenCalled();
    await record.forgetHrJoinerEmailsTx(tx, ["pj-1"], [null, "new@test.example"]);
    expect(deleteMany).toHaveBeenCalledWith({ where: { template: { in: record.HR_JOINER_EMAIL_KEYS }, OR: [{ to: { in: ["new@test.example"] } }, { metadata: { path: "$.hrPersonId", equals: "pj-1" } }] } });
  });

  it("an erase takes everything but the shell of an issued letter", async () => {
    await sendLink();
    await save(token());
    const letter = { preJoinerId: "pj-1", userId: null, personName: "Priya Nair", letterEnc: "x", payEnc: "y", kind: "APPOINTMENT", version: 1, seen: 1, erasedAt: null };
    ctx.world.hrLetter.push({ ...letter, id: "l-1", code: "LTR-1", status: "ISSUED" }, { ...letter, id: "l-2", code: "LTR-2", status: "DRAFT" });
    const items = await run(() => record.joiningEraseItems(ctx.client as never, subject));
    await run(() => record.eraseJoiningTx(ctx.client as never, items, "Erased", new Date()));
    for (const table of ["hrJoinerLink", "hrJoinerPortal", "hrJoinerDetails", "hrJoinerQuestion", "hrBackgroundCheck"] as const) expect(ctx.world[table], table).toHaveLength(0);
    expect(ctx.world.hrLetter).toEqual([expect.objectContaining({ id: "l-1", code: "LTR-1", personName: "Erased", letterEnc: null, payEnc: null })]);
  });
});
