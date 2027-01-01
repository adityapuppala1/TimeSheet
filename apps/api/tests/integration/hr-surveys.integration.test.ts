/**
 * Surveys against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only. What this proves is the promise of
 * an anonymous survey: what is stored after an answer, what HR can read and when, and that nothing small is ever shown.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { HrSurveyAnswerItem, HrSurveyInput } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string }> }));
const ai = vi.hoisted(() => ({ asked: [] as string[][] }));
/** `before`: what happens just before a message goes out; it may throw. */
const hook = vi.hoisted(() => ({ before: null as null | ((n: { userId: string; title: string }) => Promise<void>) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async (n: (typeof sent.list)[number]) => { await hook.before?.(n); sent.list.push(n); } }));
vi.mock("../../src/services/hr-organisation/ai-features.js", () => ({ hrSurveyThemesOn: async () => true, hrAnnouncementWordingOn: async () => false }));
vi.mock("../../src/services/ai.service.js", () => ({
  wordHrAnnouncement: async () => null,
  findHrSurveyThemes: async (_q: string, texts: string[]) => {
    ai.asked.push(texts);
    return [{ title: "Meetings", detail: "Too many of them.", quote: "", count: 5 }];
  }
}));
/** What runs after an answer is collected, and waited for here. */
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const write = await import("../../src/services/hr-surveys/write.js");
const views = await import("../../src/services/hr-surveys/views.js");
const answering = await import("../../src/services/hr-surveys/answering.js");
const results = await import("../../src/services/hr-surveys/results.js");
const { runHrSurveys, tellSurvey } = await import("../../src/services/hr-surveys/sending.js");
const { settleClosedHrSurveys, settleHrSurvey } = await import("../../src/services/hr-surveys/settle.js");
const subject = await import("../../src/services/hr-surveys/subject-record.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const DAY = 86_400_000;
const NONE = "00000000-0000-0000-0000-000000000000";
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
let hrId = "";
/** Seven in Sales, two in Support, and HR without a department: ten employees. */
const sales: string[] = [];
const support: string[] = [];
let outsider = "";
const dep = { sales: `dep-ssales-${RUN}`, support: `dep-ssupport-${RUN}` };
const actor = (id = hrId, permissions = ["hr:view", "hr:manage"]) => ({ id, permissions, ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await runInTenant(tenant, fn, ORG, "hr-surveys-integration");
  await Promise.all(later.list.splice(0));
  return answer;
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code);

const QUESTIONS: HrSurveyInput["questions"] = [
  { id: "q1", kind: "RATING", text: "How is your week?", required: true, options: [] },
  { id: "q2", kind: "CHOICE", text: "Where do you work best?", required: false, options: [{ id: "home", text: "At home" }, { id: "office", text: "In the office" }] },
  { id: "q3", kind: "TEXT", text: "What would you change?", required: false, options: [] }
];
const input = (over: Partial<HrSurveyInput> = {}): HrSurveyInput => ({ title: "Pulse", intro: "", questions: QUESTIONS, anonymous: true, breakdown: "DEPARTMENT", audience: { kind: "ALL", ids: [] }, opensAt: null, closesAt: new Date(Date.now() + 10 * DAY).toISOString(), ...over });
const publish = async (over: Partial<HrSurveyInput> = {}) => {
  const draft = await run(() => write.createHrSurvey(actor(), input(over)));
  return run(() => write.publishHrSurvey(actor(), draft.id, { version: draft.version }));
};
const given = (rating: number, choice: string | null = null, text = ""): HrSurveyAnswerItem[] => [{ questionId: "q1", value: String(rating), text: "" }, { questionId: "q2", value: choice, text: "" }, { questionId: "q3", value: null, text }];
const answer = (userId: string, id: string, answers = given(4), anonymous = true) => run(() => answering.answerHrSurvey(userId, id, { anonymous, answers }));
const close = async (id: string) => {
  const { version } = await run(() => views.getHrSurvey(actor(), id));
  return run(() => write.closeHrSurvey(actor(), id, { version }));
};
const read = (id: string) => run(() => results.getHrSurveyResults(actor(), id));

const clear = async () => {
  await tenant.hrSurveyAnswer.deleteMany({});
  await tenant.hrSurveyNamedAnswer.deleteMany({});
  await tenant.hrSurveyInvite.deleteMany({});
  await tenant.hrSurvey.deleteMany({});
};
beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  const person = async (name: string, over: object = {}) =>
    (await tenant.user.create({ data: { name: `Survey ${name} Test`, email: `hr-survey-${name}-${RUN}@integration.test`.toLowerCase(), passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get("EMPLOYEE")!, ...over }, select: { id: true } })).id;
  hrId = await person("Hr", { roleId: roles.get("HR")! });
  for (let i = 0; i < 7; i += 1) sales.push(await person(`Sales${i}`, { department: `Sales ${RUN}` }));
  for (let i = 0; i < 2; i += 1) support.push(await person(`Support${i}`, { department: `Support ${RUN}` }));
  outsider = await person("Auditor", { accountType: "EXTERNAL" });
  for (const [id, name] of [[dep.sales, "Sales"], [dep.support, "Support"]] as const) {
    await tenant.hrDepartment.create({ data: { id, name: `${name} ${RUN}`, code: `S${name.slice(0, 2)}${RUN.slice(-5)}`.toUpperCase(), createdById: hrId } });
    await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", text: `${name} ${RUN}`, textKey: `${name} ${RUN}`.toLowerCase(), targetId: id, isName: true, createdById: hrId } });
  }
});
beforeEach(async () => {
  hook.before = null;
  sent.list.length = 0;
  ai.asked.length = 0;
  await clear();
});
afterAll(async () => {
  const ids = [hrId, outsider, ...sales, ...support];
  await clear();
  await tenant.hrOrgText.deleteMany({ where: { createdById: hrId } });
  await tenant.hrDepartment.deleteMany({ where: { createdById: hrId } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: ids } } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await putBack();
  await tenant.$disconnect();
});

describe("what is stored after an anonymous answer", () => {
  it("holds no person, no time, no order and nothing that joins the answers of one person", async () => {
    const survey = await publish();
    const auditsBefore = await tenant.auditLog.count();
    const surveyBefore = await tenant.hrSurvey.findUniqueOrThrow({ where: { id: survey.id } });
    for (const [i, id] of sales.entries()) await answer(id, survey.id, given((i % 5) + 1, "home", i === 0 ? "Fewer meetings please" : ""));

    const raw = await tenant.$queryRawUnsafe<Record<string, unknown>[]>("SELECT * FROM `HrSurveyAnswer`");
    // One row for each question from everybody, also for a question they left out, and all of one shape: none says which question or what.
    expect(raw).toHaveLength(7 * 3);
    const lengths = new Set(raw.map((r) => String(r.textEnc).length));
    expect(lengths.size).toBe(1);
    for (const { id, ...row } of raw) {
      expect(row).toEqual({ surveyId: survey.id, questionId: "", value: null, textEnc: expect.stringMatching(/^v\d+:[\w-]+:[\w-]+:[\w-]+$/), groupEnc: null });
      const said = JSON.stringify({ id, ...row });
      for (const other of [...sales, ...support, hrId, dep.sales, "Fewer meetings"]) expect(said).not.toContain(other);
    }
    // The ids are random, so the order they are stored in is not the order they came in.
    expect(raw.every((r) => /^[0-9a-f]{8}-[0-9a-f]{4}-4/.test(String(r.id)))).toBe(true);
    const invites = await tenant.$queryRawUnsafe<Record<string, unknown>[]>("SELECT * FROM `HrSurveyInvite` WHERE answered = 1");
    expect(invites).toHaveLength(7);
    expect(Object.keys(invites[0]!).sort()).toEqual(["answered", "surveyId", "told", "userId"]);
    expect(await tenant.hrSurveyNamedAnswer.count()).toBe(0);
    // No audit row and no change to the survey: either would have a time.
    expect(await tenant.auditLog.count()).toBe(auditsBefore);
    expect(await tenant.hrSurvey.findUniqueOrThrow({ where: { id: survey.id } })).toEqual(surveyBefore);
  });

  it("takes one answer from each person, also when they send it twice at once", async () => {
    const survey = await publish();
    const both = await Promise.all([refusal(answer(sales[0]!, survey.id)), refusal(answer(sales[0]!, survey.id))]);
    expect(both.filter((r) => r === "allowed")).toHaveLength(1);
    expect(await tenant.hrSurveyAnswer.count()).toBe(QUESTIONS.length);
    expect(await refusal(answer(sales[0]!, survey.id))).toBe("HR_SURVEY_STATE");
    expect(await refusal(answer(outsider, survey.id))).toBe("HR_SURVEY_NOT_FOUND");
    expect(await refusal(answer(sales[1]!, survey.id, given(4), false))).toBe("HR_SURVEY_STATE");
    expect(await refusal(answer(sales[1]!, survey.id, given(9)))).toBe("HR_SURVEY_ANSWER_INVALID");
  });
});

describe("what HR reads", () => {
  it("shows nothing while it is open, and nothing for fewer than five, for good", async () => {
    const survey = await publish();
    for (const id of sales.slice(0, 4)) await answer(id, survey.id, given(2, "home", "Something private"));
    expect(await read(survey.id)).toMatchObject({ state: "NOT_CLOSED", questions: [], counts: { people: 10, answered: null } });
    await close(survey.id);
    const closed = await read(survey.id);
    expect(closed.state).toBe("TOO_FEW");
    expect(closed.questions.every((q) => q.answers === null && q.counts === null && q.texts === null && q.split === null)).toBe(true);
    // Four answers that nobody may ever read are not kept either.
    expect(await tenant.hrSurveyAnswer.count()).toBe(0);
  });

  it("puts a small department with the others until nobody can be worked out", async () => {
    const survey = await publish();
    for (const id of sales) await answer(id, survey.id, given(5, "home", "Fewer meetings"));
    for (const id of support) await answer(id, survey.id, given(1, "office"));
    const before = new Set((await tenant.hrSurveyAnswer.findMany({ select: { id: true } })).map((r) => r.id));
    await close(survey.id);
    const { state, questions, counts } = await read(survey.id);
    expect(state).toBe("SHOWN");
    expect(counts).toEqual({ people: 10, answered: 9 });
    const [rating, , text] = questions;
    expect(rating).toMatchObject({ answers: 9, counts: [2, 0, 0, 0, 7], named: null });
    // Two answers from Support alone would follow from 9 less 7, so Sales is not shown on its own.
    expect(rating!.split).toBeNull();
    expect(JSON.stringify(questions)).not.toContain(`Support ${RUN}`);
    expect(text).toMatchObject({ answers: 7, split: null, named: null });
    expect(text!.texts).toHaveLength(7);
    // Written anew when it closed: no row is the one that was stored when somebody answered, and no small department is left in them.
    const after = await tenant.hrSurveyAnswer.findMany({});
    expect(after.some((r) => before.has(r.id))).toBe(false);
    expect((await tenant.hrSurveyAnswer.findMany({ omit: { groupEnc: false } })).every((r) => r.groupEnc === null)).toBe(true);
    expect(await refusal(close(survey.id))).toBe("HR_SURVEY_STATE");
  });

  it("shows a department of five and more next to enough others", async () => {
    await tenant.user.updateMany({ where: { id: { in: sales.slice(5) } }, data: { department: `Support ${RUN}` } });
    const survey = await publish();
    for (const id of [...sales, ...support]) await answer(id, survey.id);
    await answer(hrId, survey.id);
    await close(survey.id);
    const [rating] = (await read(survey.id)).questions;
    // Sales has five; Support four and HR alone make up the others.
    expect(rating!.split).toMatchObject({ groups: [{ name: `Sales ${RUN}`, counts: [0, 0, 0, 5, 0] }], others: [0, 0, 0, 5, 0] });
    await tenant.user.updateMany({ where: { id: { in: sales.slice(5) } }, data: { department: `Sales ${RUN}` } });
  });

  it("gives AI the words only once it has closed and five or more may be sent", async () => {
    const survey = await publish();
    for (const id of sales) await answer(id, survey.id, given(4, null, "Fewer meetings, ask Survey Sales1 Test"));
    const themes = () => run(() => results.getHrSurveyThemes(actor(), survey.id, { questionId: "q3" }));
    expect(await refusal(themes())).toBe("HR_SURVEY_STATE");
    await close(survey.id);
    expect((await read(survey.id)).aiQuestions).toEqual(["q3"]);
    expect(await themes()).toEqual({ themes: [{ title: "Meetings", detail: "Too many of them." }] });
    expect(JSON.stringify(ai.asked)).not.toContain("Sales1");
    expect(await refusal(run(() => results.getHrSurveyThemes(actor(sales[0], []), survey.id, { questionId: "q3" })))).toBe("HR_FORBIDDEN");
  });
});

describe("settling", () => {
  it("still settles answers that were stored before they were sealed", async () => {
    const survey = await publish({ breakdown: "NONE" });
    await answer(sales[0]!, survey.id, given(5, "home"));
    for (const userId of sales.slice(1, 5)) {
      await tenant.hrSurveyInvite.upsert({ where: { surveyId_userId: { surveyId: survey.id, userId } }, create: { surveyId: survey.id, userId, answered: true }, update: { answered: true } });
      await tenant.hrSurveyAnswer.create({ data: { id: randomUUID(), surveyId: survey.id, questionId: "q1", value: "2" } });
    }
    await close(survey.id);
    expect((await read(survey.id)).questions[0]).toMatchObject({ answers: 5, counts: [0, 4, 0, 0, 1] });
    // From here on the plain values stand there, under ids nobody has seen.
    const rows = await tenant.hrSurveyAnswer.findMany({});
    expect(rows.map((r) => [r.questionId, r.value]).sort()).toEqual([["q1", "2"], ["q1", "2"], ["q1", "2"], ["q1", "2"], ["q1", "5"]]);
  });

  it("does not show one more answer while it is open, only every fifth", async () => {
    const survey = await publish();
    for (const id of sales.slice(0, 5)) await answer(id, survey.id);
    const five = (await run(() => views.getHrSurvey(actor(), survey.id))).counts;
    await answer(sales[5]!, survey.id);
    expect((await run(() => views.getHrSurvey(actor(), survey.id))).counts).toEqual(five);
    await close(survey.id);
    expect((await read(survey.id)).counts).toEqual({ people: 10, answered: 6 });
  });

  it("settles the others when one can't be settled", async () => {
    const [broken, fine] = [await publish(), await publish()];
    await answer(sales[0]!, broken.id);
    for (const id of sales) await answer(id, fine.id);
    await tenant.hrSurveyAnswer.updateMany({ where: { surveyId: broken.id }, data: { textEnc: "not readable" } });
    await tenant.hrSurvey.update({ where: { id: broken.id }, data: { closesAt: new Date(Date.now() - 2 * DAY), opensAt: new Date(Date.now() - 3 * DAY) } });
    await tenant.hrSurvey.update({ where: { id: fine.id }, data: { closesAt: new Date(Date.now() - DAY), opensAt: new Date(Date.now() - 3 * DAY) } });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run(() => settleClosedHrSurveys());
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
    const settled = async (id: string) => (await tenant.hrSurvey.findUniqueOrThrow({ where: { id } })).settledAt !== null;
    expect([await settled(broken.id), await settled(fine.id)]).toEqual([false, true]);
  });

  it("counts an answer that arrives after the answers were first read", async () => {
    const survey = await publish({ breakdown: "NONE" });
    for (const id of sales.slice(0, 5)) await answer(id, survey.id, given(4));
    await tenant.hrSurvey.update({ where: { id: survey.id }, data: { closesAt: new Date(Date.now() - DAY), opensAt: new Date(Date.now() - 3 * DAY) } });
    const row = await tenant.hrSurvey.findUniqueOrThrow({ where: { id: survey.id } });
    // The transaction waits for this lock, as it does for an answer that is still being written.
    let settling: Promise<unknown> = Promise.resolve();
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrSurvey\` WHERE id = ${survey.id} LOCK IN SHARE MODE`;
      settling = run(() => settleHrSurvey(row));
      await new Promise((done) => setTimeout(done, 1500));
      await tx.hrSurveyAnswer.create({ data: { id: randomUUID(), surveyId: survey.id, questionId: "q1", value: "2" } });
    });
    await settling;
    expect((await read(survey.id)).questions[0]).toMatchObject({ answers: 6, counts: [0, 1, 0, 5, 0] });
  });

  it("forgets who answered, fixes both numbers, and takes the notices back", async () => {
    const survey = await publish();
    for (const id of sales) await answer(id, survey.id);
    const link = `/app/surveys?open=${survey.id}`;
    await tenant.notification.createMany({ data: [{ userId: support[0]!, title: "Still open: Pulse", body: "", category: "hr.survey", link }, { userId: support[0]!, title: "Another one", body: "", category: "hr.survey", link: "/app/surveys?open=other" }] });
    await close(survey.id);
    const before = (await read(survey.id)).counts;
    expect(before).toEqual({ people: 10, answered: 7 });
    const left = (await tenant.hrSurveyInvite.findMany({})).map((i) => i.userId);
    expect(left).toHaveLength(10);
    expect(left.filter((id) => [...sales, ...support, hrId].includes(id))).toEqual([]);
    expect((await tenant.notification.findMany({ where: { userId: support[0]! } })).map((n) => n.title)).toEqual(["Another one"]);
    await tenant.user.update({ where: { id: sales[0]! }, data: { status: "INACTIVE" } });
    await run(async () => tenant.$transaction(async (tx) => subject.eraseSurveysTx(tx, await subject.surveyEraseItems(tx, sales[0]!))));
    expect((await read(survey.id)).counts).toEqual(before);
    await tenant.user.update({ where: { id: sales[0]! }, data: { status: "ACTIVE" } });
    await tenant.notification.deleteMany({ where: { userId: support[0]! } });
  });

  it("while it is open, leaving and erasing look the same whether or not they answered", async () => {
    const survey = await publish();
    for (const id of sales.slice(0, 5)) await answer(id, survey.id);
    const counts = async () => (await run(() => views.getHrSurvey(actor(), survey.id))).counts;
    expect(await counts()).toEqual({ people: 10, answered: 5, atLeast: true });
    // One who has answered, then one who has not: the same step each time.
    for (const [i, id] of [sales[0]!, support[0]!].entries()) {
      await tenant.user.update({ where: { id }, data: { status: "INACTIVE" } });
      await run(async () => tenant.$transaction(async (tx) => subject.eraseSurveysTx(tx, await subject.surveyEraseItems(tx, id))));
      expect(await counts()).toEqual({ people: 9 - i, answered: 5, atLeast: true });
      expect(await tenant.hrSurveyInvite.count({ where: { userId: id } })).toBe(0);
    }
    await tenant.user.updateMany({ where: { id: { in: [sales[0]!, support[0]!] } }, data: { status: "ACTIVE" } });
  });

  it("takes no answer once it is settled, whatever the clock says", async () => {
    const survey = await publish();
    await tenant.hrSurvey.update({ where: { id: survey.id }, data: { settledAt: new Date() } });
    expect(await refusal(answer(sales[0]!, survey.id))).toBe("HR_SURVEY_STATE");
    expect(await tenant.hrSurveyAnswer.count()).toBe(0);
  });

  it("refuses an answer to the version before a change that came in between", async () => {
    const survey = await publish();
    let late: Promise<unknown> = Promise.resolve();
    await tenant.$transaction(async (tx) => {
      await tx.hrSurvey.update({ where: { id: survey.id }, data: { anonymous: false, version: { increment: 1 } } });
      // It reads the survey as it was, then waits for the lock.
      late = refusal(answer(sales[0]!, survey.id));
      await new Promise((r) => setTimeout(r, 1200));
    });
    expect(await late).toBe("HR_SURVEY_CHANGED");
    expect(await tenant.hrSurveyAnswer.count()).toBe(0);
    expect(await tenant.hrSurveyInvite.count({ where: { answered: true } })).toBe(0);
  });
});

describe("sending", () => {
  const about = (title: string) => sent.list.filter((n) => n.title.includes(title));
  const draftOf = async (title: string) => {
    const survey = await publish({ title });
    sent.list.length = 0;
    await tenant.hrSurveyInvite.deleteMany({});
    return survey;
  };

  it("stops when the survey closes while people are being told", async () => {
    const survey = await draftOf("Closing now");
    hook.before = async () => {
      hook.before = null;
      await tenant.hrSurvey.update({ where: { id: survey.id }, data: { closesAt: new Date(), version: { increment: 1 } } });
    };
    await run(() => tellSurvey(survey.id));
    expect(about("Closing now")).toHaveLength(1);
    expect(await tenant.hrSurveyInvite.count()).toBe(1);
  });

  it("tries a message once more, and gives the claim back when it still fails", async () => {
    const survey = await draftOf("Bumpy");
    let once = 0;
    hook.before = async (n) => {
      if (n.userId === sales[0] && (once += 1) === 1) throw new Error("away for a moment");
      if (n.userId === sales[1]) throw new Error("away");
    };
    await run(() => tellSurvey(survey.id));
    expect(about("Bumpy")).toHaveLength(9);
    expect(about("Bumpy").filter((n) => n.userId === sales[0])).toHaveLength(1);
    hook.before = null;
    await run(() => runHrSurveys());
    expect(about("Bumpy")).toHaveLength(10);
    expect(about("Bumpy").at(-1)!.userId).toBe(sales[1]);
  });

  it("does not say how many were reminded of an anonymous survey", async () => {
    const survey = await publish();
    await tenant.hrSurvey.update({ where: { id: survey.id }, data: { opensAt: new Date(Date.now() - 2 * DAY) } });
    sent.list.length = 0;
    expect(await run(() => views.remindHrSurvey(actor(), survey.id))).toEqual({ reminded: null });
    expect(sent.list).toHaveLength(10);
  });
});

describe("the life of a survey", () => {
  it("needs five people when it is anonymous, and fixes everything but its end once it is open", async () => {
    const small = await run(() => write.createHrSurvey(actor(), input({ audience: { kind: "DEPARTMENT", ids: [dep.support] } })));
    expect(await refusal(run(() => write.publishHrSurvey(actor(), small.id, { version: small.version })))).toBe("HR_SURVEY_TOO_FEW_PEOPLE");
    const survey = await publish();
    const { version } = await run(() => views.getHrSurvey(actor(), survey.id));
    expect(await refusal(run(() => write.saveHrSurvey(actor(), survey.id, { version, survey: input({ anonymous: false }) })))).toBe("HR_SURVEY_STATE");
    expect(await refusal(run(() => write.extendHrSurvey(actor(), survey.id, { version, closesAt: new Date(Date.now() + DAY).toISOString() })))).toBe("HR_SURVEY_STATE");
    expect(await refusal(run(() => write.extendHrSurvey(actor(), survey.id, { version, closesAt: new Date(Date.now() + 20 * DAY).toISOString() })))).toBe("allowed");
    expect(await refusal(run(() => write.removeHrSurvey(actor(), survey.id, { version: version + 1 })))).toBe("HR_SURVEY_STATE");
  });

  it("tells everybody once, and reminds only those who have not answered", async () => {
    const survey = await publish({ title: "Round one" });
    // An earlier test may still be telling people about its own survey.
    const about = () => sent.list.filter((n) => n.title.includes("Round one"));
    await run(() => tellSurvey(survey.id));
    await run(() => runHrSurveys());
    expect(about()).toHaveLength(10);
    await answer(sales[0]!, survey.id);
    sent.list.length = 0;
    await run(() => runHrSurveys(new Date(Date.now() + 3.5 * DAY)));
    expect(about()).toHaveLength(9);
    expect(about().map((n) => n.userId)).not.toContain(sales[0]);
    await run(() => runHrSurveys(new Date(Date.now() + 7 * DAY)));
    await run(() => runHrSurveys(new Date(Date.now() + 9.9 * DAY)));
    // Two reminders by the settings, never a third.
    expect(about()).toHaveLength(18);
  });
});

it("a survey with names shows them, and goes with the person", async () => {
  const survey = await publish({ anonymous: false, breakdown: "NONE", audience: { kind: "DEPARTMENT", ids: [dep.support] } });
  await answer(support[0]!, survey.id, given(3, "home", "A quieter room"), false);
  const [rating, choice, text] = (await read(survey.id)).questions;
  expect(rating!.named).toEqual([{ person: "Survey Support0 Test", text: "3" }]);
  expect(choice!.named).toEqual([{ person: "Survey Support0 Test", text: "At home" }]);
  expect(text!.named).toEqual([{ person: "Survey Support0 Test", text: "A quieter room" }]);
  expect(await run(() => subject.surveysForExport("self", support[0]!))).toEqual([expect.objectContaining({ title: "Pulse", anonymous: false, answered: true, answers: expect.stringContaining("A quieter room") })]);
  await run(async () => tenant.$transaction(async (tx) => subject.eraseSurveysTx(tx, await subject.surveyEraseItems(tx, support[0]!))));
  expect(await tenant.hrSurveyNamedAnswer.count()).toBe(0);
  expect(await tenant.hrSurveyInvite.count({ where: { userId: support[0] } })).toBe(0);
});

it("an export says that an anonymous survey was answered, and never what", async () => {
  const survey = await publish();
  await answer(sales[0]!, survey.id, given(1, "home", "Only I know this"));
  expect(await run(() => subject.surveysForExport("self", sales[0]!))).toEqual([{ title: "Pulse", anonymous: true, answered: true, answeredAt: null, answers: null, mentioned: false }]);
  // HR reads its copy first, so that one does not say it.
  expect(await run(() => subject.surveysForExport("hr", sales[0]!))).toEqual([{ title: "Pulse", anonymous: true, answered: null, answeredAt: null, answers: null, mentioned: false }]);
  expect(NONE).toHaveLength(randomUUID().length);
});
