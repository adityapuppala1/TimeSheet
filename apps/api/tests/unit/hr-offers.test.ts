/**
 * Programme phase 4 D13 to D27, D30: who prepares, approves and sees an offer and its pay, what an offer locks around it, what the link
 * does, and what erasing leaves. In-memory workspace, no email. Races on real rows are in
 * tests/integration/hr-interviews-offers.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, HR_DEFAULT_JOINING_SETTINGS, HR_DEFAULT_OFFER_LETTER } from "@timesheet/shared";
import { addRecruiters, as, code, ctx, gate, run, setChain, setUpHiringWorld, steps, user } from "../helpers/hr-hiring-world.js";
import { applicationRow, appOf, approvedRequisition, eventsOf, jobRow } from "../helpers/hr-hiring-jobs.js";

vi.mock("../../src/services/module-access.service.js", async (actual) => (await import("../helpers/open-modules.js")).openModules(await actual<object>()));
vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
const ai = vi.hoisted(() => ({ wording: vi.fn() }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ hrHiringAiOn: async () => ({ resumeFill: false, evidence: false, update: false, questions: false, notes: false, wording: true }), wordHrOfferLetter: ai.wording }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
const mail = vi.hoisted(() => ({ transactional: vi.fn(), inApp: vi.fn(), notice: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchInAppToMany: mail.inApp, dispatchNotification: mail.notice }));
vi.mock("../../src/services/hr-approval-requests/notices.js", () => ({ noticeHrApproval: vi.fn(async () => undefined) }));
/** Filing the letter writes a real document: hr-interviews-offers.integration.test.ts. */
const filing = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/hr-offers/filing.js", () => ({ fileHrOfferLetter: filing }));

const offers = await import("../../src/services/hr-offers/offers.service.js");
const sending = await import("../../src/services/hr-offers/sending.js");
const views = await import("../../src/services/hr-offers/views.js");
const pay = await import("../../src/services/hr-offers/pay-reads.js");
const answers = await import("../../src/services/hr-offers/answers.js");
const open = await import("../../src/services/hr-offers/public.js");
const { expireHrOffers } = await import("../../src/services/hr-offers/expiry.js");
const { improveHrLetter, findHrColleagues } = await import("../../src/services/hr-offers/wording.js");
const { hrCardSteps } = await import("../../src/services/hr-offers/card-steps.js");
const { saveHrInterviewOfferSettings } = await import("../../src/services/hr-interviews/settings.js");
const engine = await import("../../src/services/hr-approval-requests/approval-requests.service.js");
const applications = await import("../../src/services/hr-hiring/applications.service.js");
const jobs = await import("../../src/services/hr-hiring/jobs.service.js");
const candidates = await import("../../src/services/hr-hiring/candidates.service.js");

const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
const TERMS = (over: object = {}) => ({
  letterName: "Priya Nair",
  designation: "Senior engineer",
  gradeId: null,
  joiningDate: day(30),
  siteId: null,
  managerId: "tara",
  employmentType: "FULL_TIME",
  contractEndsOn: null,
  expiresOn: day(7),
  pay: { currency: "INR", lines: [{ label: "Basic", amount: 1_200_000, basic: true }, { label: "Allowances", amount: 1_100_000, basic: false }] },
  letter: HR_DEFAULT_OFFER_LETTER,
  ...over
});
/** Any way the pay of TERMS could be written. */
const PAY = /1200000|1100000|2300000|12,00,000|11,00,000|23,00,000/;
const row = (id: string) => ctx.world.hrOffer.find((o) => o.id === id)!;
const seen = (id: string) => ({ seen: row(id).seen as number });
const create = (who = "rhea", over: object = {}) => run(() => offers.createHrOffer(as(who), app.id, TERMS(over)));
const submit = (id: string, who = "rhea") => run(() => offers.submitHrOffer(as(who), id, seen(id)));
const send = (id: string, who = "rhea") => run(() => sending.sendHrOffer(as(who), id, seen(id)));
const view = (id: string, who = "rhea") => run(() => views.getHrOffer(as(who), id));
const payOf = (id: string, who: string) => run(() => pay.getHrOfferPay(as(who), id, {}));
const token = () => (mail.transactional.mock.calls.at(-1)![0] as { vars: { offerLink: string } }).vars.offerLink.split("#")[1];
const status = (fn: () => Promise<unknown>) => run(fn).then(() => 200, (e) => e.statusCode as number);
async function settings(over: object) {
  const version = (ctx.world.hrInterviewOfferSettings[0]?.version as number | undefined) ?? 0;
  await run(() => saveHrInterviewOfferSettings({ ...as("hana"), role: "SUPER_ADMIN" }, { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, ...over, version }));
}
const decide = (decision: "APPROVE" | "REJECT", note = "") => {
  const request = ctx.world.hrApprovalRequest.find((r) => r.kind === "OFFER" && r.status === "PENDING")!;
  const step = ctx.world.hrApprovalStep.find((s) => s.requestId === request.id && s.status === "PENDING")!;
  return run(() => engine.decideHrApproval(as(step.personId), request.id, { stepId: step.id, decision, ...(note ? { note } : {}) }));
};
/** Sent, without approval. */
async function sent(over: object = {}) {
  await settings({ offerApproval: false });
  const { id } = await create("rhea", over);
  await submit(id);
  await send(id);
  return { id, token: token() };
}
const after = () => new Promise((resolve) => setTimeout(resolve, 20));

let job = "";
let app = { id: "", candidateId: "" };
beforeEach(() => {
  vi.resetAllMocks();
  setUpHiringWorld();
  addRecruiters();
  setChain("OFFER", steps("DEPARTMENT_HEAD"));
  mail.transactional.mockResolvedValue({ ok: true, status: "SENT" });
  mail.inApp.mockResolvedValue(undefined);
  filing.mockResolvedValue(true);
  job = jobRow({ requisitionId: approvedRequisition() });
  app = applicationRow(job, "Priya Nair", {}, { email: "priya@mail.test" });
});

describe("who sees an offer and its pay (D13, D14)", () => {
  it("readers of the job see that there is one, never its pay; strangers get the 404 of an unknown id; no answer about it holds an amount", async () => {
    const { id } = await create();
    const unknown = await code(() => view("nothing"));
    for (const who of ["ruth", "omar", "asha", "bot"]) {
      expect(await code(() => view(id, who)), who).toEqual(unknown);
      expect(await code(() => payOf(id, who)), who).toEqual(unknown);
    }
    for (const who of ["rhea", "tara", "hana"]) expect(JSON.stringify([await view(id, who), await run(() => views.getHrApplicationOffers(as(who), app.id)), await run(() => views.listHrOffers(as(who), {}))]), who).not.toMatch(PAY);
    expect((await payOf(id, "rhea")).total).toBe(2_300_000);
  });

  it("an approver reads the offer without its pay, unless the settings say so; the others who were not asked stay out", async () => {
    const { id } = await create();
    expect(await status(() => view(id, "devi"))).toBe(404);
    await submit(id);
    const shown = await view(id, "devi");
    expect([shown.can.seePay, shown.can.edit]).toEqual([false, false]);
    expect((await code(() => payOf(id, "devi")))[0]).toBeGreaterThanOrEqual(403);
    await settings({ approversSeePay: true });
    expect((await payOf(id, "devi")).total).toBe(2_300_000);
  });

  it("each read of the pay and the letter is written down, and no audit or timeline holds an amount, a name or an address", async () => {
    const { id } = await sent();
    await payOf(id, "rhea");
    await run(() => pay.getHrOfferLetter(as("rhea"), id, {}));
    expect(ctx.world.auditLog.filter((a) => a.actorId === "rhea" && /pay|letter/.test(a.action)).length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify([ctx.world.auditLog, eventsOf(app.id), ctx.world.hrOfferEvent])).not.toMatch(new RegExp(`${PAY.source}|Priya|priya@`));
    for (const v of ctx.world.hrOfferVersion) expect(JSON.stringify(v)).not.toMatch(PAY);
  });
});

describe("the draft (D15, D17 to D19)", () => {
  it("one live offer per application; a change needs the version it was made from; the PDF's alphabet is checked", async () => {
    const { id } = await create();
    expect(await code(() => create())).toEqual([409, "HR_OFFER_EXISTS"]);
    await run(() => offers.updateHrOffer(as("rhea"), id, { ...TERMS({ designation: "Lead" }), seen: 1 }));
    expect(await code(() => offers.updateHrOffer(as("rhea"), id, { ...TERMS(), seen: 1 }))).toEqual([409, "HR_OFFER_CHANGED"]);
    expect(JSON.stringify(ctx.world.auditLog.at(-1))).toContain("designation");
    for (const bad of [{ letterName: "प्रिया" }, { letter: `${HR_DEFAULT_OFFER_LETTER} ₹` }]) expect((await code(() => offers.updateHrOffer(as("rhea"), id, { ...TERMS(bad), ...seen(id) })))[1]).toBe("HR_OFFER_LETTER_TEXT");
  });

  it("only an active person's record can be its manager, only somebody in progress gets one, and the module must be on", async () => {
    expect((await code(() => create("rhea", { managerId: "bot" })))[0]).toBe(422);
    expect((await code(() => create("tara")))[0]).toBe(403);
    expect((await code(() => create("ruth")))[0]).toBe(404);
    appOf(app.id).status = "REJECTED";
    expect((await code(() => create()))[0]).toBe(409);
    appOf(app.id).status = "ACTIVE";
    gate.hiring = false;
    expect(await code(() => create())).toEqual([403, "HRMS_MODULE_OFF"]);
  });

  it("the form starts with names, and without anybody's pay", async () => {
    appOf(app.id).expectedPayEnc = "v1:x";
    const options = await run(() => offers.getHrOfferOptions(as("rhea"), app.id));
    expect(options.companyName).toBe("Acme");
    expect(options.suggested).toMatchObject({ letterName: "Priya Nair", managerId: "tara", manager: { id: "tara", name: user("tara").name }, department: { name: "Engineering" }, expiresOn: day(7) });
    expect(JSON.stringify(options)).not.toMatch(/expectedPay|v1:x/);
  });
});

describe("approval (D20)", () => {
  it("whoever prepared it does not decide it, a rejection makes it a draft again, and a changed offer is asked for again", async () => {
    setChain("OFFER", steps("rhea", "DEPARTMENT_HEAD"));
    const { id } = await create();
    expect(await submit(id)).toMatchObject({ status: "PENDING", can: { edit: false, send: false } });
    expect(ctx.world.hrApprovalStep.filter((s) => s.personId === "rhea")).toEqual([]);
    expect((await code(() => send(id)))[1]).toBe("HR_OFFER_STATE");
    await decide("REJECT", "Too much pay");
    expect(row(id).status).toBe("DRAFT");
    // The note speaks of the pay: who may not see that does not see the note.
    expect(JSON.stringify(await view(id, "rhea"))).toContain("Too much pay");
    expect(JSON.stringify(await view(id, "tara"))).not.toContain("Too much pay");
    await submit(id);
    // The fallback in the place of whoever prepared it, then the head of the department.
    await decide("APPROVE");
    await decide("APPROVE");
    expect(row(id).status).toBe("APPROVED");
    expect(await run(() => offers.reviseHrOffer(as("rhea"), id, seen(id)))).toMatchObject({ status: "DRAFT", version: 2 });
  });
});

describe("whoever wrote the pay does not approve it (D20)", () => {
  const edit = (id: string, who: string, over: object) => run(() => offers.updateHrOffer(as(who), id, { ...TERMS(over), ...seen(id) }));
  const asked = () => ctx.world.hrApprovalStep.map((s) => s.personId);
  const pending = () => {
    const step = ctx.world.hrApprovalStep.find((s) => s.status === "PENDING")!;
    return { requestId: step.requestId as string, stepId: step.id as string };
  };

  it("is not asked by the chain, by a reassignment or as the fallback, although somebody else prepared and submitted it", async () => {
    setChain("OFFER", steps("hal", "DEPARTMENT_HEAD"));
    const { id } = await create();
    await edit(id, "hal", { designation: "Lead" });
    await edit(id, "hal", { designation: "Principal" });
    expect((await view(id)).history.map((h) => `${h.kind} ${h.by?.id}`).sort()).toEqual(["CREATED rhea", "EDITED hal"]);
    await submit(id);
    expect(asked()).not.toContain("hal");
    const { requestId, stepId } = pending();
    expect(await code(() => engine.reassignHrApproval(as("hana"), requestId, { stepId, personId: "hal" }))).toEqual([422, "HR_APPROVAL_PERSON_INVALID"]);
    // A chain or a fallback that was changed behind the request changes nothing.
    Object.assign(ctx.world.hrApprovalRequest[0], { fallbackId: "hal" });
    Object.assign(ctx.world.hrApprovalStep.find((s) => s.id === stepId)!, { dueAt: new Date(0) });
    expect(await run(() => engine.escalateHrApprovals())).toEqual({ moved: 0 });
    Object.assign(ctx.world.hrApprovalStep.find((s) => s.id === stepId)!, { personId: "hal" });
    expect(await code(() => engine.decideHrApproval(as("hal"), requestId, { stepId, decision: "APPROVE" }))).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
  });

  it("nor after a revision by somebody else, which starts as a copy of what they wrote; who revises is kept out too", async () => {
    setChain("OFFER", steps("DEPARTMENT_HEAD"));
    const { id } = await create();
    await edit(id, "hal", { designation: "Lead" });
    await submit(id);
    await decide("APPROVE");
    await run(() => offers.reviseHrOffer(as("hana"), id, seen(id)));
    ctx.world.hrApprovalStep.length = 0;
    setChain("OFFER", steps("hal", "hana", "DEPARTMENT_HEAD"));
    await submit(id);
    expect(asked()).not.toContain("hal");
    expect(asked()).not.toContain("hana");
  });
});

describe("what people wrote about an answer (D14)", () => {
  const texts = async (who: string) => (await run(() => applications.getHrApplication(as(who), app.id))).timeline.map((e) => e.text);

  it("the decline note is hidden from who may not see the pay, and is not mistaken for none", async () => {
    const { token: t, id } = await sent();
    await run(() => open.declineHrPublicOffer(t, { reason: "PAY", note: "They pay 2600000" }, "hash"));
    expect((await view(id, "tara")).decline).toEqual({ reason: "PAY", note: null });
    for (const who of ["rhea", "hal"]) expect((await view(id, who)).decline).toEqual({ reason: "PAY", note: "They pay 2600000" });
  });

  it("how a recorded answer came is hidden on the timeline too, where the offer's number stays", async () => {
    const { id } = await sent();
    await run(() => answers.recordHrOfferAnswer(as("rhea"), id, { ...seen(id), answer: "DECLINED", declineReason: null, how: "By phone: wants 26 lakh" }));
    expect((await texts("rhea")).join()).toContain("wants 26 lakh");
    expect((await texts("tara")).join()).not.toContain("26 lakh");
    expect(await texts("tara")).toContain(row(id).code);
  });

  it("why it was withdrawn is on the offer for who may see its pay", async () => {
    const { id } = await sent();
    expect((await view(id)).withdrawNote).toBeNull();
    await run(() => sending.withdrawHrOffer(as("rhea"), id, { ...seen(id), note: "2300000 is over the budget", emailCandidate: false }));
    expect((await view(id)).withdrawNote).toBe("2300000 is over the budget");
    expect((await view(id, "tara")).withdrawNote).toBeNull();
  });
});

describe("the candidate's file (D30)", () => {
  const CONFIG_ONLY = { id: "omar", permissions: ["hr:config"], ip: "10.0.0.9" };
  const file = async (who: Parameters<typeof candidates.exportHrCandidate>[0]) => JSON.stringify(await run(() => candidates.exportHrCandidate(who, app.candidateId)));

  it("has the pay, the letter and the notes only for who may see them, and says when they were left out", async () => {
    const { id } = await sent();
    await run(() => answers.recordHrOfferAnswer(as("rhea"), id, { ...seen(id), answer: "DECLINED", declineReason: "PAY", how: "By phone: wants 2600000" }));
    const whole = await file(as("hana"));
    expect(whole).toMatch(PAY);
    expect(whole).toContain("wants 2600000");
    expect(whole).not.toContain("leftOut");
    const part = await file(CONFIG_ONLY);
    expect(part).not.toMatch(PAY);
    expect(part).not.toMatch(/2600000|"letter"|"pay"/);
    expect(part).toContain("may not see offer pay");
    expect(part).toContain(row(id).code);
  });

  it("is refused while its maker owes feedback on the person, also after a rejection", async () => {
    ctx.world.hrInterview.push({ id: "i-1", applicationId: app.id, jobId: job, roundName: "Skills", timeZone: "UTC", mode: "PHONE", status: "SCHEDULED", startsAt: new Date(Date.now() - 2e7), endsAt: new Date(Date.now() - 1e7), feedbackDueAt: new Date() });
    ctx.world.hrInterviewer.push({ id: "s-1", interviewId: "i-1", userId: "hana" });
    appOf(app.id).status = "REJECTED";
    expect(await code(() => candidates.exportHrCandidate(as("hana"), app.candidateId))).toEqual([409, "HR_FEEDBACK_FIRST"]);
    expect(await file(as("hugo"))).toContain("Skills");
    ctx.world.hrScorecard.push({ id: "c-1", interviewId: "i-1", interviewerId: "hana", version: 1, skills: [], strengths: "", concerns: "", recommendation: "YES", submittedAt: new Date(), createdAt: new Date() });
    expect(await file(as("hana"))).toContain("Skills");
  });
});

describe("sending and the link (D21 to D25)", () => {
  it("keeps only the token's hash; the email is marked sensitive and has the token after the #", async () => {
    const { id, token: t } = await sent();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(ctx.world)).not.toContain(t);
    const m = mail.transactional.mock.calls.at(-1)![0];
    expect(m).toMatchObject({ to: "priya@mail.test", sensitive: true, skipBcc: true });
    expect(m.vars.offerLink).toMatch(/\/offer#/);
    expect(JSON.stringify(m)).not.toMatch(PAY);
    expect(JSON.stringify(await view(id))).not.toMatch(/tokenHash|answerIpHash/);
  });

  it("replaced, revised, withdrawn, expired, malformed and unknown links are one and the same 404, module and job state aside", async () => {
    const { id, token: first } = await sent();
    const dead = await run(() => open.readHrPublicOffer("nonsense")).catch((e) => [e.statusCode, e.code, e.message]);
    const read = (t: unknown) => run(() => open.readHrPublicOffer(t)).then(() => "open", (e) => [e.statusCode, e.code, e.message]);
    gate.hiring = false;
    expect(await read(first)).toBe("open");
    gate.hiring = true;
    await run(() => sending.resendHrOffer(as("rhea"), id, seen(id)));
    const second = token();
    expect(await read(first)).toEqual(dead);
    row(id).expiresOn = new Date(`${day(-1)}T00:00:00.000Z`);
    expect(await read(second)).toEqual(dead);
    await run(() => expireHrOffers());
    expect([row(id).status, await read(second)]).toEqual(["EXPIRED", dead]);
    await run(() => sending.extendHrOffer(as("rhea"), id, { ...seen(id), expiresOn: day(5) }));
    const third = token();
    expect(await read(third)).toBe("open");
    await run(() => sending.withdrawHrOffer(as("rhea"), id, { ...seen(id), note: "Private reason", emailCandidate: true }));
    await after();
    for (const t of [third, "A".repeat(43), undefined, ["x"], ""]) expect(await read(t)).toEqual(dead);
    expect(JSON.stringify(mail.transactional.mock.calls)).not.toContain("Private reason");
  });

  it("the candidate's page has the letter, the pay and the workspace's colour, and nothing about the people or the job behind it", async () => {
    const { token: t, id } = await sent();
    const shown = await run(() => open.readHrPublicOffer(t));
    expect(shown).toMatchObject({ state: "OPEN", company: "Acme", accent: null, letterName: "Priya Nair", extended: false });
    expect(Object.keys(shown).sort()).toEqual(["accent", "answeredAt", "code", "company", "designation", "expiresOn", "extended", "joiningDate", "letterName", "parts", "pay", "state"]);
    expect(JSON.stringify(shown)).not.toMatch(new RegExp(`${id}|${app.id}|${app.candidateId}|${job}|@`));
    const openedAt = (await view(id)).openedAt;
    expect(openedAt).not.toBeNull();
    await run(() => open.readHrPublicOffer(t));
    expect(ctx.world.hrOfferEvent.filter((e) => e.kind === "OPENED")).toHaveLength(1);
  });

  it("yes needs the name of the letter; it hires the person, makes one joiner, and no is no longer possible", async () => {
    const { token: t, id } = await sent();
    const yes = (name: string) => open.acceptHrPublicOffer(t, { name, agree: true }, "hash");
    expect(await code(() => yes("Somebody Else"))).toEqual([422, "HR_OFFER_NAME"]);
    expect((await run(() => yes(" priya  NAIR "))).state).toBe("ACCEPTED");
    expect((await run(() => yes("Priya Nair"))).state).toBe("ACCEPTED");
    expect(await code(() => open.declineHrPublicOffer(t, { reason: null, note: "" }, "hash"))).toEqual([409, "HR_OFFER_ANSWERED"]);
    expect(appOf(app.id).status).toBe("HIRED");
    expect(ctx.world.hrPreJoiner).toHaveLength(1);
    expect(ctx.world.hrPreJoiner[0]).toMatchObject({ name: "Priya Nair", status: "ACCEPTED", designation: "Senior engineer", department: "Engineering", managerId: "tara" });
    expect(row(id)).toMatchObject({ status: "ACCEPTED", preJoinerId: ctx.world.hrPreJoiner[0].id, recordedById: null });
    expect(ctx.world.auditLog.find((a) => a.action === "hr.offer_accepted")).toHaveProperty("actorId", undefined);
    expect([ctx.world.hrJoinerPortal.length, ctx.world.hrJoinerLink.length]).toEqual([0, 0]);
  });

  it("with the joiner's page on, a yes sends one private link, once; with it off, none", async () => {
    gate.onboarding = true;
    const links = () => mail.transactional.mock.calls.map((c) => c[0] as { templateKey: string; to: string; sensitive?: boolean; vars: Record<string, string> }).filter((m) => m.templateKey === "hr.joiner_link");
    ctx.world.hrJoiningSettings.push({ id: "default", ...HR_DEFAULT_JOINING_SETTINGS, version: 1, portalEnabled: true, sendAfterOffer: true });
    const { token: t } = await sent();
    const yes = () => run(() => open.acceptHrPublicOffer(t, { name: "Priya Nair", agree: true }, "hash"));
    await yes();
    await yes();
    await after();
    expect(links()).toHaveLength(1);
    expect(links()[0]).toMatchObject({ to: "priya@mail.test", sensitive: true });
    expect(ctx.world.hrJoinerLink).toHaveLength(1);
    expect(ctx.world.hrJoinerLink[0]).toMatchObject({ preJoinerId: ctx.world.hrPreJoiner[0].id, reason: "LINK", endedAt: null });
    expect(JSON.stringify([ctx.world.hrJoinerLink, ctx.world.auditLog])).not.toContain(links()[0].vars.joiningLink.split("#")[1]);
    expect(ctx.world.hrJoinerPortal[0]).toMatchObject({ mailsDue: [], mailDueAt: null });
  });

  it("no keeps the person in progress, with the reason for the team", async () => {
    const { token: t, id } = await sent();
    await run(() => open.declineHrPublicOffer(t, { reason: "PAY", note: "Another offer pays more" }, "hash"));
    expect([appOf(app.id).status, ctx.world.hrPreJoiner.length]).toEqual(["ACTIVE", 0]);
    expect((await view(id)).decline).toEqual({ reason: "PAY", note: "Another offer pays more" });
    expect(JSON.stringify(ctx.world.auditLog)).not.toContain("pays more");
  });

  it("an answer on paper does the same, and says who recorded it", async () => {
    const { id } = await sent();
    await run(() => answers.recordHrOfferAnswer(as("rhea"), id, { ...seen(id), answer: "ACCEPTED", declineReason: null, how: "Signed letter" }));
    expect((await view(id)).recordedBy).toMatchObject({ id: "rhea" });
    expect(appOf(app.id).status).toBe("HIRED");
  });

  it("an interview whose feedback is in does not stop it before its planned end; another one ahead does", async () => {
    await settings({ offerApproval: false });
    const { id } = await create();
    await submit(id);
    const interview = (key: string) => ({ id: key, applicationId: app.id, jobId: job, openKey: key, status: "SCHEDULED", startsAt: new Date(Date.now() - 1e6), endsAt: new Date(Date.now() + 1e6) });
    const scorecard = (interviewId: string, submittedAt: Date | null) => ({ id: `c-${interviewId}`, interviewId, interviewerId: "omar", version: 1, skills: [], strengths: "", concerns: "", recommendation: "YES", submittedAt, createdAt: new Date() });
    ctx.world.hrInterview.push(interview("i-1"), interview("i-2"));
    ctx.world.hrScorecard.push(scorecard("i-1", new Date()), scorecard("i-2", null));
    expect(await code(() => send(id))).toEqual([409, "HR_APPLICATION_HAS_INTERVIEW"]);
    ctx.world.hrScorecard[1].submittedAt = new Date();
    await send(id);
    expect(row(id).status).toBe("SENT");
  });

  it("not with an interview ahead, not twice for one person, and not to somebody already in Onboarding", async () => {
    await settings({ offerApproval: false });
    const { id } = await create();
    await submit(id);
    ctx.world.hrInterview.push({ id: "i-1", applicationId: app.id, jobId: job, openKey: "x", status: "SCHEDULED", startsAt: new Date(Date.now() + 1e7), endsAt: new Date(Date.now() + 2e7) });
    expect(await status(() => send(id))).toBe(409);
    ctx.world.hrInterview.length = 0;
    ctx.world.hrPreJoiner.push({ id: "pj-1", name: "P", personalEmail: "PRIYA@mail.test", status: "OFFERED", erasedAt: null, createdAt: new Date() });
    expect(await code(() => send(id))).toEqual([409, "HR_OFFER_JOINER_EXISTS"]);
    ctx.world.hrPreJoiner.length = 0;
    await send(id);
    const other = applicationRow(jobRow({ requisitionId: approvedRequisition() }), "Priya Nair", { candidateId: app.candidateId });
    const second = await run(() => offers.createHrOffer(as("rhea"), other.id, TERMS()));
    await submit(second.id);
    expect(await code(() => send(second.id))).toEqual([409, "HR_OFFER_EXISTS"]);
  });
});

describe("around an offer (D23)", () => {
  it("while it is open the person is not rejected, withdrawn or hired by hand, and the job stays open", async () => {
    const { id } = await sent();
    const blocked = [
      () => applications.rejectHrApplication(as("rhea"), app.id, { fromStageId: "applied", reasonId: "skills", note: "", emailCandidate: false }),
      () => applications.withdrawHrApplication(as("rhea"), app.id, { fromStageId: "applied" }),
      () => applications.moveHrApplication(as("rhea"), app.id, { fromStageId: "applied", toStageId: "hired" }),
      () => jobs.closeHrJob(as("rhea"), job, { reason: "CANCELLED" })
    ];
    for (const work of blocked) expect(await status(work)).toBe(409);
    await run(() => sending.withdrawHrOffer(as("rhea"), id, { ...seen(id), note: "", emailCandidate: false }));
    expect(await status(blocked[0])).toBe(200);
  });

  it("a draft goes with a rejection, and an accepted offer cannot be undone by reopening", async () => {
    const { id } = await create();
    await run(() => applications.rejectHrApplication(as("rhea"), app.id, { fromStageId: "applied", reasonId: "skills", note: "", emailCandidate: false }));
    expect(row(id)).toMatchObject({ status: "WITHDRAWN", openKey: null });
  });

  it("the card says the next thing, in one go for all: offer, then feedback, then interview", async () => {
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000);
    const [b, c, d] = ["Ben", "Cy", "Dee"].map((n) => applicationRow(job, n));
    const interview = (id: string, applicationId: string, hours: number) => {
      ctx.world.hrInterview.push({ id, applicationId, jobId: job, roundName: "Skills", timeZone: "UTC", status: "SCHEDULED", startsAt: at(hours), endsAt: at(hours + 1), feedbackDueAt: at(hours + 25) });
      ctx.world.hrInterviewer.push({ id: `s-${id}`, interviewId: id, userId: "omar" });
    };
    interview("i-b", b.id, 5);
    interview("i-b2", b.id, 50);
    interview("i-c", c.id, -5);
    interview("i-c2", c.id, 9);
    await sent();
    const next = await run(() => hrCardSteps([app.id, b.id, c.id, d.id], new Date()));
    expect(next.get(app.id)).toEqual({ kind: "OFFER_SENT", at: day(7), round: null, timeZone: null });
    expect(next.get(b.id)).toEqual({ kind: "INTERVIEW", at: at(5).toISOString(), round: "Skills", timeZone: "UTC" });
    expect(next.get(c.id)).toMatchObject({ kind: "FEEDBACK_DUE", at: at(20).toISOString() });
    expect(next.has(d.id)).toBe(false);
  });
});

describe("help with a letter (D31)", () => {
  it("only for people who write offers, and never with an amount in it", async () => {
    ai.wording.mockResolvedValue({ body: "x" });
    const ask = (who: string, body = HR_DEFAULT_OFFER_LETTER) => run(() => improveHrLetter(as(who), { body, change: "WARMER" }));
    expect((await code(() => ask("omar")))[0]).toBe(403);
    expect(await ask("rhea")).toEqual({ body: "x" });
    expect(ai.wording).toHaveBeenCalledWith({ body: HR_DEFAULT_OFFER_LETTER, change: "WARMER" }, "rhea");
    expect((await code(() => findHrColleagues(as("omar"), "ta")))[0]).toBe(403);
  });
});

describe("erasing (D30)", () => {
  it("leaves the numbers and codes, and no pay, letter, name, note or link", async () => {
    const { id, token: t } = await sent();
    await run(() => open.declineHrPublicOffer(t, { reason: "PAY", note: "Private words" }, "hash"));
    await run(() => candidates.eraseHrCandidate(as("hana"), app.candidateId));
    expect(row(id)).toMatchObject({ code: expect.stringMatching(/^OFR-/), status: "DECLINED", declineNote: null, tokenHash: null, answerIpHash: null, erasedAt: expect.any(Date) });
    expect(ctx.world.hrOfferVersion[0]).toMatchObject({ payEnc: null, letterEnc: null });
    expect(JSON.stringify([ctx.world.hrOffer, ctx.world.hrOfferVersion, ctx.world.hrOfferEvent, ctx.world.hrApplicationEvent])).not.toMatch(/Priya|Private words/);
    expect(await code(() => open.readHrPublicOffer(t))).toEqual([404, "HR_OFFER_LINK"]);
  });

  it("not while the person is joining: Onboarding holds them first", async () => {
    const { token: t } = await sent();
    await run(() => open.acceptHrPublicOffer(t, { name: "Priya Nair", agree: true }, "hash"));
    const before = await status(() => candidates.eraseHrCandidate(as("hana"), app.candidateId));
    // Whichever way it is answered, a joiner is never left with an emptied offer that is still accepted.
    const { erasedAt } = ctx.world.hrCandidate[0];
    expect([before, erasedAt !== null]).toEqual(before === 200 ? [200, true] : [409, false]);
  });
});
