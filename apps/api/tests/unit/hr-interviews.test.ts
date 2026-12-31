/**
 * Programme phase 4 D3 to D12, D31: the interview plan, who may do and see what of an interview, hidden feedback, and what the two AI
 * helpers are given. In-memory workspace, no email. Races on real rows are in tests/integration/hr-interviews-offers.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DEFAULT_INTERVIEW_OFFER_SETTINGS } from "@timesheet/shared";
import { addRecruiters, as, code, ctx, gate, leave, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { applicationRow, appOf, eventsOf, jobRow } from "../helpers/hr-hiring-jobs.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
const ai = vi.hoisted(() => ({ on: true, questions: vi.fn(), notes: vi.fn() }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({
  hrHiringAiOn: async () => ({ resumeFill: false, evidence: false, update: false, questions: ai.on, notes: ai.on, wording: ai.on }),
  suggestHrInterviewQuestions: ai.questions,
  tidyHrInterviewNotes: ai.notes
}));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
const mail = vi.hoisted(() => ({ transactional: vi.fn(), notice: vi.fn(), inApp: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchNotification: mail.notice, dispatchInAppToMany: mail.inApp }));

const svc = await import("../../src/services/hr-interviews/interviews.service.js");
const feedback = await import("../../src/services/hr-interviews/feedback.service.js");
const plan = await import("../../src/services/hr-interviews/plan.js");
const settings = await import("../../src/services/hr-interviews/settings.js");
const assist = await import("../../src/services/hr-interviews/assist.js");
const { owesHrFeedback } = await import("../../src/services/hr-interviews/access.js");
const { hrInterviewOfferNumbers } = await import("../../src/services/hr-offers/numbers.js");
const { hrCardSteps } = await import("../../src/services/hr-offers/card-steps.js");
const { prisma } = await import("../../src/config/prisma.js");
const { sendHrFeedbackReminders } = await import("../../src/services/hr-interviews/reminders.js");

const HOUR = 3_600_000;
const clock = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * HOUR).toISOString().slice(0, 16);
const MEETING = { interviewerIds: ["omar"], startsAt: "", timeZone: "UTC", minutes: 60, mode: "PHONE", link: "", place: "", note: "Bring a pen", tellCandidate: false, allowClash: false };
const arrange = (applicationId: string, over: object = {}, who = "rhea") => run(() => svc.createHrInterview(as(who), applicationId, { roundId: "skills", ...MEETING, startsAt: clock(48), ...over }));
const HELD = { startsAt: "" };
const held = (applicationId: string, over: object = {}) => arrange(applicationId, { ...HELD, startsAt: clock(-24), ...over });
const card = (over: object = {}) => ({
  skills: [
    { skill: "TypeScript", notCovered: false, rating: 4, evidence: "Explained generics with an example." },
    { skill: "SQL", notCovered: true, rating: null, evidence: "" }
  ],
  strengths: "Calm",
  concerns: "",
  recommendation: "YES",
  ...over
});
const DRAFT = { ...card(), recommendation: null, notes: "My private words" };
const submit = (id: string, who: string, over: object = {}) => run(() => feedback.submitHrScorecard(as(who), id, card(over)));
const pack = (id: string, who: string) => run(() => feedback.getHrInterviewPack(as(who), id));
const page = (applicationId: string, who = "rhea") => run(() => feedback.getHrApplicationInterviews(as(who), applicationId));
const row = (id: string) => ctx.world.hrInterview.find((i) => i.id === id)!;
/** Notices leave after the answer. */
const after = () => new Promise((resolve) => setTimeout(resolve, 20));

let job = "";
let app = { id: "", candidateId: "" };
beforeEach(() => {
  vi.resetAllMocks();
  setUpHiringWorld();
  addRecruiters();
  ai.on = true;
  mail.transactional.mockResolvedValue({ ok: true, status: "SENT" });
  job = jobRow();
  app = applicationRow(job, "Priya Nair", { currentTitle: "Engineer, call +91 98765 43210" }, { phone: "+91 98765 43210", phoneKey: "9876543210" });
});

describe("the plan (D3, D4)", () => {
  it("starts from the settings with the job's own skills; a job that is saved keeps its own", async () => {
    const read = () => run(() => plan.getHrJobInterviewPlan(as("rhea"), job));
    const first = await read();
    expect(first.rounds.map((r) => [r.id, r.skills])).toEqual([["skills", ["TypeScript", "SQL"]], ["team", ["Communication", "Working with others"]]]);
    await run(() => plan.saveHrJobInterviewPlan(as("rhea"), job, { seen: first.seen, rounds: [first.rounds[0]] }));
    await run(() => settings.saveHrInterviewOfferSettings(as("hana"), { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, defaultRounds: [{ id: "only", name: "Only", mode: "PHONE", minutes: 30, guidance: "", skills: ["Talking"], useJobSkills: false }] }));
    expect((await read()).rounds.map((r) => r.id)).toEqual(["skills"]);
    expect(await code(() => plan.saveHrJobInterviewPlan(as("rhea"), job, { seen: first.seen, rounds: [] }))).toEqual([409, expect.any(String)]);
  });

  it("a job opened before there were plans keeps the plan its first interview was arranged from", async () => {
    ctx.world.hrJob[0].interviewPlan = null;
    await arrange(app.id);
    await run(() => settings.saveHrInterviewOfferSettings(as("hana"), { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, defaultRounds: [{ id: "only", name: "Only", mode: "PHONE", minutes: 30, guidance: "", skills: ["Talking"], useJobSkills: false }] }));
    const { seen, rounds } = await run(() => plan.getHrJobInterviewPlan(as("rhea"), job));
    expect([seen, rounds.map((r) => r.id)]).toEqual([1, ["skills", "team"]]);
    await arrange(app.id, { roundId: "team", allowClash: true });
    expect((ctx.world.hrJob[0].interviewPlan as { version: number }).version).toBe(1);
  });

  it("a round with an interview stays, and only those who work on the job change the plan", async () => {
    await arrange(app.id);
    const { seen, rounds, used } = await run(() => plan.getHrJobInterviewPlan(as("rhea"), job));
    expect(used).toEqual(["skills"]);
    expect((await code(() => plan.saveHrJobInterviewPlan(as("rhea"), job, { seen, rounds: [rounds[1]] })))[0]).toBe(422);
    expect((await run(() => plan.getHrJobInterviewPlan(as("tara"), job))).can.edit).toBe(false);
    expect((await code(() => plan.saveHrJobInterviewPlan(as("tara"), job, { seen, rounds })))[0]).toBe(403);
    expect((await code(() => plan.getHrJobInterviewPlan(as("ruth"), job)))[0]).toBe(404);
  });

  it("settings saved over somebody else's are refused", async () => {
    const save = (version: number, feedbackDueHours: number) => settings.saveHrInterviewOfferSettings(as("hana"), { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, version, feedbackDueHours });
    await run(() => save(0, 5));
    expect(await code(() => save(0, 6))).toEqual([409, "HR_HIRING_SETTINGS_CHANGED"]);
    expect((await run(() => save(1, 6))).feedbackDueHours).toBe(6);
  });
});

describe("arranging (D5 to D9)", () => {
  it("only those who work on the job; readers are refused, strangers get the 404 of an unknown application", async () => {
    const as403 = await code(() => svc.createHrInterview(as("tara"), app.id, { roundId: "skills", ...MEETING, startsAt: clock(48) }));
    expect(as403[0]).toBe(403);
    const unknown = await code(() => svc.createHrInterview(as("ruth"), "nothing", { roundId: "skills", ...MEETING, startsAt: clock(48) }));
    for (const who of ["ruth", "omar"]) expect(await code(() => svc.createHrInterview(as(who), app.id, { roundId: "skills", ...MEETING, startsAt: clock(48) }))).toEqual(unknown);
    expect(unknown[0]).toBe(404);
  });

  it("interviewers are active people, never an agent account; ended applications and closed jobs take none", async () => {
    leave("asha");
    for (const id of ["asha", "bot", "nobody"]) expect((await code(() => arrange(app.id, { interviewerIds: [id] })))[0], id).toBe(422);
    appOf(app.id).status = "REJECTED";
    expect(await code(() => arrange(app.id))).toEqual([409, "HR_INTERVIEW_STATE"]);
    appOf(app.id).status = "ACTIVE";
    ctx.world.hrJob[0].status = "CLOSED";
    expect(await code(() => arrange(app.id))).toEqual([409, "HR_INTERVIEW_STATE"]);
    gate.hiring = false;
    expect(await code(() => arrange(app.id))).toEqual([403, "HRMS_MODULE_OFF"]);
  });

  it("a clash is said once and may be overruled; it does not tell that the person applied somewhere else", async () => {
    await arrange(app.id);
    const [status, reason] = await code(() => arrange(app.id, { roundId: "team" }));
    expect([status, reason]).toEqual([409, "HR_INTERVIEW_CLASH"]);
    await arrange(app.id, { roundId: "team", allowClash: true });
    // Priya's interview for ruth's job at the same time, with another interviewer: ruth is not told that Priya is busy at rhea's.
    const theirs = jobRow({ recruiterId: "ruth" });
    const other = applicationRow(theirs, "Priya Nair", { candidateId: app.candidateId });
    expect((await arrange(other.id, { interviewerIds: ["asha"] }, "ruth")).state).toBe("UPCOMING");
  });

  it("the candidate gets one invitation with a calendar file and nobody else's address; the interviewers get theirs", async () => {
    const view = await arrange(app.id, { tellCandidate: true, interviewerIds: ["omar", "asha"] });
    await after();
    expect(view.candidateTold).toBe(true);
    const sent = mail.transactional.mock.calls.map(([m]) => m as { to: string; attachments: Array<{ content: string; contentType: string }> });
    expect(sent.map((m) => m.to).sort()).toEqual(["asha@x.io", "omar@x.io", "priya@mail.test"].map((e) => expect.stringContaining(e.split("@")[0])));
    const toPriya = JSON.stringify(sent.find((m) => m.to.startsWith("priya")));
    expect(toPriya).toContain("METHOD:REQUEST");
    // Whom they will meet, by name; no address of a colleague.
    expect(toPriya).toContain("Person omar");
    expect(toPriya).not.toMatch(/(omar|asha)@/i);
    for (const m of sent.filter((x) => !x.to.startsWith("priya"))) expect(JSON.stringify(m)).not.toMatch(/priya@|98765/);
  });

  it("an invitation that did not leave is not said to have left", async () => {
    mail.transactional.mockResolvedValue({ ok: false, status: "FAILED" });
    expect((await arrange(app.id, { tellCandidate: true })).candidateTold).toBe(false);
  });

  it("a change needs the version it was made from; an interviewer who is taken off loses the page", async () => {
    const interview = await arrange(app.id, { interviewerIds: ["omar", "asha"] });
    const update = (seen: number, over: object = {}) => run(() => svc.updateHrInterview(as("rhea"), interview.id, { seen, ...MEETING, startsAt: clock(72), ...over }));
    expect((await update(interview.seen)).seen).toBeGreaterThan(interview.seen);
    expect(await code(() => update(interview.seen))).toEqual([409, "HR_INTERVIEW_CHANGED"]);
    await pack(interview.id, "omar");
    expect((await code(() => pack(interview.id, "asha")))[0]).toBe(404);
  });

  it("the timeline names the round and the time, never the link; the audits hold no name, link or note", async () => {
    await arrange(app.id, { mode: "VIDEO", link: "https://meet.example/secret-room" });
    const told = JSON.stringify([eventsOf(app.id), ctx.world.auditLog]);
    expect(told).toContain("Skills");
    expect(told).not.toMatch(/secret-room|Bring a pen|Priya|98765/);
  });
});

describe("feedback (D8, D10, D11)", () => {
  it("tells the recruiter that it is in, in the app only and without a name, and not about their own", async () => {
    const { id } = await held(app.id, { interviewerIds: ["omar", "rhea"] });
    await after();
    mail.inApp.mockClear();
    mail.transactional.mockClear();
    await submit(id, "rhea");
    await after();
    expect(mail.inApp).not.toHaveBeenCalled();
    await submit(id, "omar");
    await after();
    expect(mail.inApp).toHaveBeenCalledTimes(1);
    const [notice] = mail.inApp.mock.calls[0] as [{ title: string }];
    expect(notice).toMatchObject({ userIds: ["rhea"], category: "hr.hiring_update", link: `/app/hiring/candidates/${app.id}` });
    expect(notice.title).toMatch(/^Interview feedback for .+ is in$/);
    expect(JSON.stringify(notice)).not.toMatch(/Priya|Omar/i);
    expect(mail.transactional).not.toHaveBeenCalled();
  });

  it("each interviewer writes alone: nobody sees a draft or notes, and others' feedback appears with one's own", async () => {
    const { id } = await held(app.id, { interviewerIds: ["omar", "asha"] });
    await run(() => feedback.saveHrScorecardDraft(as("omar"), id, DRAFT));
    for (const answer of [await pack(id, "asha"), await page(app.id), await page(app.id, "tara")]) expect(JSON.stringify(answer)).not.toMatch(/My private words|Explained generics/);
    expect((await pack(id, "omar")).mine.notes).toBe("My private words");
    await submit(id, "omar");
    expect(ctx.world.hrScorecard[0].notes).toBeNull();
    expect((await pack(id, "asha")).others).toBeNull();
    expect((await page(app.id)).feedback).toHaveLength(1);
    expect((await submit(id, "asha", { concerns: "Quiet" })).others).toHaveLength(1);
  });

  it("a recruiter who interviewed too sees nothing on the person's page before their own is in, in any round", async () => {
    const mine = await held(app.id, { interviewerIds: ["rhea"] });
    const other = await held(app.id, { roundId: "team", interviewerIds: ["omar"], startsAt: clock(-20) });
    await run(() => feedback.submitHrScorecard(as("omar"), other.id, { ...card(), skills: [{ skill: "Communication", notCovered: false, rating: 2, evidence: "Hard to follow today." }, { skill: "Working with others", notCovered: true, rating: null, evidence: "" }] }));
    expect((await page(app.id)).feedback).toBeNull();
    expect((await page(app.id, "tara")).feedback).toHaveLength(1);
    await submit(mine.id, "rhea");
    expect((await page(app.id)).feedback).toHaveLength(2);
  });

  it("holds no total or average, and what is read is written down without a word of it", async () => {
    const { id } = await held(app.id);
    await submit(id, "omar");
    const view = await page(app.id);
    expect(JSON.stringify(view)).not.toMatch(/average|score|total|rank/i);
    const reads = ctx.world.auditLog.filter((a) => a.action === "hr.feedback_read");
    expect(reads.length).toBeGreaterThan(0);
    expect(JSON.stringify(ctx.world.auditLog)).not.toMatch(/Explained generics|Calm|"YES"|rating/);
  });

  it("not before the start, not twice, not about other skills, and not for an interview that did not happen", async () => {
    const early = await arrange(app.id);
    expect(await code(() => submit(early.id, "omar"))).toEqual([422, "HR_SCORECARD_EARLY"]);
    const { id, seen } = await held(app.id, { roundId: "team", startsAt: clock(-24) });
    expect((await code(() => submit(id, "omar")))[1]).toBe("HR_SCORECARD_INVALID");
    await run(() => svc.noShowHrInterview(as("rhea"), id, { seen, who: "CANDIDATE" }));
    expect((await code(() => submit(id, "omar")))[1]).toBe("HR_INTERVIEW_STATE");
    row(early.id).startsAt = new Date(Date.now() - HOUR);
    await submit(early.id, "omar");
    expect(await code(() => submit(early.id, "omar"))).toEqual([409, "HR_SCORECARD_LOCKED"]);
  });

  it("is opened again by hr:config only, never one's own; the version that was sent stays readable with the reason", async () => {
    const { id } = await held(app.id, { interviewerIds: ["omar", "hana"] });
    await submit(id, "omar");
    await submit(id, "hana");
    const reopen = (who: string, interviewerId: string) => run(() => feedback.reopenHrScorecard(as(who), id, { interviewerId, reason: "Wrong person" }));
    expect((await code(() => reopen("rhea", "omar")))[0]).toBe(403);
    expect(await code(() => reopen("hana", "hana"))).toEqual([403, "HR_SCORECARD_OWN"]);
    await reopen("hana", "omar");
    const shown = (await page(app.id)).feedback!;
    expect(shown.map((f) => f.beingCorrected).sort()).toEqual([false, true]);
    await submit(id, "omar", { recommendation: "NO" });
    const corrected = (await page(app.id)).feedback!.find((f) => f.earlier.length > 0)!;
    expect([corrected.recommendation, corrected.earlier[0].recommendation, corrected.earlier[0].reopenedReason]).toEqual(["NO", "YES", "Wrong person"]);
  });
});

describe("the interviewer's page (D8)", () => {
  it("is for its interviewers only, HR and the recruiter included in the 404", async () => {
    const { id } = await arrange(app.id);
    const unknown = await code(() => pack("nothing", "omar"));
    for (const who of ["hana", "rhea", "tara", "asha"]) expect(await code(() => pack(id, who)), who).toEqual(unknown);
  });

  it("names the candidate without contact details, and offers the résumé only until their feedback is in", async () => {
    ctx.world.hrCandidateFile.push({ id: "f-1", applicationId: app.id, candidateId: app.candidateId, currentKey: app.id, mime: "application/pdf", sizeBytes: 10, createdAt: new Date() });
    const { id } = await held(app.id);
    const before = await pack(id, "omar");
    expect(before.candidate.name).toBe("Priya Nair");
    expect(before.resume).toMatchObject({ mime: "application/pdf" });
    expect(JSON.stringify(before)).not.toMatch(/98765|priya@/);
    expect((await submit(id, "omar")).resume).toBeNull();
    expect((await code(() => feedback.downloadHrInterviewResume(as("omar"), id)))[0]).toBe(404);
  });
});

describe("feedback that is missing, in counts and lists (D12)", () => {
  const counts = async () => {
    const [numbers, list, mine, cards] = await run(async () => [
      await hrInterviewOfferNumbers(as("rhea"), {}, "UTC", new Date()),
      await svc.listHrInterviews(as("rhea"), { state: "FEEDBACK" }),
      await svc.listMyHrInterviews(as("omar")),
      await hrCardSteps([app.id], new Date())
    ] as const);
    return [numbers.feedbackOverdue, list.total, mine.toGive.length, cards.get(app.id)?.kind === "FEEDBACK_DUE" ? 1 : 0];
  };

  it("is about people in progress; whoever owes it still sees nobody else's", async () => {
    await held(app.id, { interviewerIds: ["omar", "asha"], startsAt: clock(-72) });
    expect(await counts()).toEqual([2, 1, 1, 1]);
    for (const status of ["REJECTED", "WITHDRAWN"]) {
      appOf(app.id).status = status;
      expect(await counts(), status).toEqual([0, 0, 0, 0]);
    }
    expect((await run(() => svc.listMyHrInterviews(as("omar")))).past).toHaveLength(1);
    expect(await run(() => owesHrFeedback(prisma, app.id, "omar"))).toBe(true);
  });

  it("is not expected from an interviewer who left", async () => {
    await held(app.id, { interviewerIds: ["asha"], startsAt: clock(-72) });
    leave("asha");
    expect(await counts()).toEqual([0, 0, 0, 0]);
  });

  it("is looked for among the interviews of people in progress only, not among all of the past", async () => {
    for (let i = 0; i < 5; i++) await held(applicationRow(job, `Old ${i}`).id, { allowClash: true });
    for (const a of ctx.world.hrApplication) if (a.id !== app.id) a.status = "REJECTED";
    await held(app.id, { allowClash: true, startsAt: clock(-72) });
    const read = vi.spyOn(ctx.client.hrInterviewer, "findMany");
    await run(() => hrInterviewOfferNumbers(as("rhea"), {}, "UTC", new Date()));
    const ids = read.mock.calls.map(([q]) => (q as { where: { interviewId: { in: string[] } } }).where.interviewId.in);
    expect(ids).toEqual([[ctx.world.hrInterview.at(-1)!.id]]);
  });
});

describe("reminders (D12)", () => {
  it("go to who still owes feedback, once a day and three times, only while the person is in progress", async () => {
    const { id } = await held(app.id, { interviewerIds: ["omar", "asha"], startsAt: clock(-72) });
    await submit(id, "omar");
    mail.notice.mockClear();
    const day = (n: number) => run(() => sendHrFeedbackReminders(new Date(Date.now() + n * 25 * HOUR)));
    await day(0);
    await day(0);
    expect(mail.notice.mock.calls.map(([n]) => (n as { userId: string }).userId)).toEqual(["asha"]);
    for (const n of [1, 2, 3, 4]) await day(n);
    expect(mail.notice).toHaveBeenCalledTimes(3);
    ctx.world.hrInterviewer.find((s) => s.userId === "asha")!.reminders = 0;
    appOf(app.id).status = "WITHDRAWN";
    await day(6);
    expect(mail.notice).toHaveBeenCalledTimes(3);
  });
});

describe("the AI helpers (D31)", () => {
  it("questions are asked about the job and the skills without evidence; the person is not in it", async () => {
    appOf(app.id).evidence = { readAt: "x", rows: [{ skill: "TypeScript", quote: "TypeScript since 2019", page: 1, line: 1 }, { skill: "SQL", quote: null, page: null, line: null }] };
    const { id } = await arrange(app.id);
    ai.questions.mockResolvedValue({ items: [] });
    await run(() => assist.askHrInterviewQuestions(as("omar"), id));
    expect(ai.questions).toHaveBeenCalledWith({ jobTitle: "Backend engineer", experienceMin: 2, experienceMax: 5, skills: ["SQL"] }, "omar");
    expect(await code(() => assist.askHrInterviewQuestions(as("asha"), id))).toEqual([404, "HR_INTERVIEW_NOT_FOUND"]);
  });

  it("another interviewer's rating does not change the questions while one's own feedback is missing", async () => {
    const { id } = await held(app.id, { interviewerIds: ["omar", "asha"] });
    await submit(id, "omar");
    ai.questions.mockResolvedValue({ items: [] });
    await run(() => assist.askHrInterviewQuestions(as("asha"), id));
    expect(ai.questions.mock.calls[0][0].skills).toEqual(["TypeScript", "SQL"]);
  });

  it("notes are tidied for their interviewer only, and nothing is stored", async () => {
    const { id } = await held(app.id);
    ai.notes.mockResolvedValue({ text: "Tidy" });
    expect(await run(() => assist.tidyHrNotes(as("omar"), id, { notes: "rough" }))).toEqual({ text: "Tidy" });
    expect(ctx.world.hrScorecard).toEqual([]);
    expect((await code(() => assist.tidyHrNotes(as("rhea"), id, { notes: "rough" })))[0]).toBe(404);
  });
});
