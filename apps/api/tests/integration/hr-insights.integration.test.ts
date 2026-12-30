/**
 * Programme phase 9, HR dashboard and reports, against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database of
 * tests/setup/global-setup.integration.ts. Invented people only. Who may open what is asked of real roles; every figure is compared with the
 * page behind it; small groups stay hidden; no private report is ever read; two servers send one mail and two people one reminder.
 */
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  hrLastFullHalf,
  hrHalfYearMonths,
  HR_PERF_DEFAULT_SETTINGS,
  permissions,
  hrReportKeys,
  type HrExitInterviewAnswers,
  type HrInsightCard,
  type HrReportKey,
  type HrReportView
} from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const { hrmsModules } = await import("@timesheet/shared");
  const all = Object.fromEntries(hrmsModules.map((m) => [m, true]));
  const status = async () => ({ entitled: all, enabled: all, documentStorageMb: 10_000 });
  return { ...(await importOriginal<object>()), isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: status, getHrmsStatus: status, getHrmsStatusCached: status };
});
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getPlanningEntitlements: async () => ({ hrmsPerformanceAdvancedEnabled: true, maxOpenJobs: 50 }), getSubModuleDenies: async () => [] }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
const sent = vi.hoisted(() => ({ mails: [] as Array<{ to: string; templateKey: string; skipBcc?: boolean; vars: object; fallback: { subject: string; html: string } }>, notices: [] as Array<{ userId: string; body: string }>, fails: false }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (n: { userId: string; body: string }) => {
    sent.notices.push(n);
  },
  dispatchTransactional: async (mail: (typeof sent.mails)[number]) => {
    sent.mails.push(mail);
    return sent.fails ? { ok: false, status: "FAILED" } : { ok: true, status: "SENT" };
  },
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { getHrInsightDashboard } = await import("../../src/services/hr-insights/dashboard.js");
const library = await import("../../src/services/hr-insights/reports/reports.service.js");
const deliveries = await import("../../src/services/hr-insights/deliveries.service.js");
const { sendDueHrReports } = await import("../../src/services/hr-insights/delivery-sender.js");
const { localMomentOf } = await import("../../src/services/hr-insights/delivery-rows.js");
const { loadInsightReaders } = await import("../../src/services/hr-insights/readers.js");
const { sendHrReminder } = await import("../../src/services/hr-insights/reminders.js");
const personal = await import("../../src/services/hr-insights/personal.js");
const { setHrRateLimitCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");
const { getExitNumbers } = await import("../../src/services/hr-exit-work/numbers.js");
const { sealExitInterview } = await import("../../src/services/hr-offboarding/exit-views.js");
const { getPerfSpread } = await import("../../src/services/hr-performance/calibration.service.js");
const { getHrHiringDashboard } = await import("../../src/services/hr-hiring/lists.js");
const { getHrPositionSummary } = await import("../../src/services/hr-positions/positions.service.js");
const { getHrCaseNumbers } = await import("../../src/services/hr-helpdesk/case-numbers.js");
const { getHrExpenseNumbers } = await import("../../src/services/hr-expenses/numbers.js");
const { hrToday } = await import("../../src/services/hr-positions/position-shared.js");
const { HR_ORG_PERSON_WHERE } = await import("../../src/services/hr-organisation/org-shared.js");
type Reader = import("../../src/services/hr-insights/readers.js").InsightReader;

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const BIG = { id: `big-${RUN}`, name: `Big ${RUN}` };
const SMALL = { id: `small-${RUN}`, name: `Small ${RUN}` };
const TINY = { id: `tiny-${RUN}`, name: `Tiny ${RUN}` };
/** Eleven who left, or were rated: six in one department, and two groups under five that may never be told apart. */
const GROUPS = [BIG, BIG, BIG, BIG, BIG, BIG, SMALL, SMALL, SMALL, TINY, TINY];
const REASON = { [BIG.id]: "PAY", [SMALL.id]: "RELOCATION", [TINY.id]: "MANAGER" } as const;
const SECRET = `Invented-secret-${RUN}`;

const ROLE_OF = { config: "HR_ADMIN", hr: "HR", rec: "RECRUITER", admin: "ADMIN", boss: "EMPLOYEE", emp: "EMPLOYEE" } as const;
type Who = keyof typeof ROLE_OF;
const who = Object.fromEntries(Object.keys(ROLE_OF).map((k) => [k, ""])) as Record<Who, string>;
const staff: string[] = [];
const readers = {} as Record<Who, Reader>;

let tenant: PrismaClient;
const sql: string[] = [];
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-insights-integration");
const refusal = (fn: () => Promise<unknown>) =>
  run(fn).then(
    () => "allowed",
    (error: unknown) => `${(error as { statusCode?: number }).statusCode} ${(error as { code?: string }).code}`
  );
/** The queries since `sql` was emptied; a raw one starts with a new line. */
const reading = () => sql.filter((q) => /^\s*SELECT/i.test(q));
const dayAt = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`);
const inDays = (n: number) => dayAt(new Date(Date.now() + n * DAY));
const view = (as: Reader, key: HrReportKey, query: object = {}) => run(() => library.buildHrReport(as, key, query));
const dashboard = (as: Reader = readers.config) => run(() => getHrInsightDashboard(as, {}));
const data = <T>(card: HrInsightCard<T> | null): T => {
  if (card?.state !== "READY") throw new Error(`The card is ${card?.state ?? "not there"}.`);
  return card.data;
};
const totalRow = (v: HrReportView) => v.rows.find((r) => r.kind === "TOTAL")!;
const figureOf = (v: HrReportView, label: string) => v.summary.find((s) => s.label === label)!.value;

const HALF = hrLastFullHalf(new Date().toISOString().slice(0, 10));
/** A day inside the last full half year. */
const inHalf = (n: number) => new Date(`${hrHalfYearMonths(HALF).to}-${String(n).padStart(2, "0")}T00:00:00.000Z`);
const step = (from: number, to: number) => ({ startsOn: inDays(from).toISOString().slice(0, 10), dueOn: inDays(to).toISOString().slice(0, 10) });

async function person(key: string, role: string, over: object = {}): Promise<string> {
  const { id } = await tenant.user.create({
    data: { name: `Insight ${key}`, email: `hr-insight-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", role: { connect: { name: role as never } }, joinDate: new Date("2024-01-01"), ...over },
    select: { id: true }
  });
  staff.push(id);
  return id;
}

async function leavers(): Promise<void> {
  const answers = (mainReason: HrExitInterviewAnswers["mainReason"]) => ({ mainReason, wentWell: SECRET, improve: SECRET, managerSupport: 3, wouldReturn: "YES" }) as HrExitInterviewAnswers;
  for (const [i, group] of GROUPS.entries()) {
    const userId = await person(`left${i}`, "EMPLOYEE", { status: "INACTIVE", department: group.name });
    const id = randomUUID();
    const interview = await run(async () => sealExitInterview(id, answers(REASON[group.id])));
    await tenant.hrExit.create({ data: { id, userId, type: "RESIGNATION", status: "COMPLETED", submittedOn: inHalf(1), submittedById: userId, proposedLastDay: inHalf(10), lastWorkingDate: inHalf(10 + i), interviewEnc: interview, interviewAt: inHalf(9), fnfDueOn: inHalf(20), fnfPaidOn: inHalf(i === 0 ? 25 : 18), completedAt: inHalf(10 + i) } });
  }
  await tenant.hrExit.create({ data: { userId: who.boss, type: "RESIGNATION", status: "ACCEPTED", submittedOn: inDays(-10), submittedById: who.boss, proposedLastDay: inDays(2), lastWorkingDate: inDays(2), fnfDueOn: inDays(4) } });
}

async function performance(): Promise<{ closed: string; open: string }> {
  const [scale] = HR_PERF_DEFAULT_SETTINGS.scales;
  const goals = [{ id: "g1", title: SECRET, description: "", category: "Delivery", weight: 100, measure: "Done", dueOn: "2026-10-01", link: null }];
  const cycle = async (name: string, status: string, review: { startsOn: string; dueOn: string }) => {
    const phases = { GOALS: step(-60, -50), SELF: step(-40, -30), PEER: null, REVIEW: review, CALIBRATION: null };
    const { id } = await tenant.hrPerfCycle.create({
      data: { name, status, periodStart: "2026-07-01", periodEnd: "2026-12-31", publishOn: inDays(40).toISOString().slice(0, 10), config: { goalsWeight: 100, competenciesWeight: 0, phases, peer: null }, scale: scale as unknown as Prisma.InputJsonValue, competencies: [], createdById: who.hr, openedAt: inDays(-70) }
    });
    return id;
  };
  const entry = async (cycleId: string, userId: string, department: { id: string; name: string }, rating: number | null) => {
    const score = rating === null ? undefined : { goals: rating, competencies: null, overall: rating, rating, complete: true };
    const { id } = await tenant.hrPerfEntry.create({ data: { cycleId, userId, reviewerId: who.boss, state: rating === null ? "ACTIVE" : "PUBLISHED", departmentId: department.id, departmentName: department.name, finalRating: rating, publishedAt: rating === null ? null : inDays(-5) } });
    await tenant.hrPerfSheet.create({ data: { entryId: id, status: "APPROVED", goals, sentGoals: goals } });
    for (const kind of ["SELF", "MANAGER"]) {
      await tenant.hrPerfReview.create({ data: { entryId: id, kind, status: rating === null ? "NONE" : "SUBMITTED", content: { goals: [{ goalId: "g1", rating: rating ?? 3, comment: SECRET }], competencies: [], strengths: "", improvements: "", development: "" }, score } });
    }
  };
  const closed = await cycle(`Closed ${RUN}`, "CLOSED", step(-20, -10));
  const open = await cycle(`Open ${RUN}`, "OPEN", step(-3, 5));
  for (const [i, group] of GROUPS.entries()) await entry(closed, staff[staff.length - 1 - i], group, group === BIG ? 4 : 2);
  for (const id of [who.emp, who.rec]) await entry(open, id, BIG, null);
  return { closed, open };
}

const jobIds = { theirs: "", other: "" };
async function hiring(): Promise<void> {
  const job = async (code: string, recruiterId: string, departmentId: string) => {
    const base = { title: code, departmentId, openings: 1, employmentType: "FULL_TIME", hireBy: inDays(40), experienceMin: 0, skills: [], hiringManagerId: who.boss, description: "Work" };
    const requisition = await tenant.hrRequisition.create({ data: { ...base, code: `R${code}`, reason: "NEW", justification: SECRET, status: "APPROVED", requestedById: who.boss } });
    const { id } = await tenant.hrJob.create({ data: { ...base, code, requisitionId: requisition.id, slug: code.toLowerCase(), recruiterId, location: "Pune", workMode: "HYBRID", visibility: "PUBLIC", status: "OPEN", pipelineId: "default", questions: [], openedAt: inDays(-40), createdById: who.hr } });
    return id;
  };
  jobIds.theirs = await job(`JA${RUN}`.slice(0, 16), who.rec, BIG.id);
  jobIds.other = await job(`JB${RUN}`.slice(0, 16), who.hr, SMALL.id);
  const apply = async (jobId: string, reachedKind: string, hired = false) => {
    const { id: candidateId } = await tenant.hrCandidate.create({ data: { name: SECRET } });
    return tenant.hrApplication.create({ data: { jobId, candidateId, status: hired ? "HIRED" : "ACTIVE", stageId: "applied", stageAt: inDays(-10), reachedKind, source: "CAREERS", appliedAt: inDays(-20), hiredAt: hired ? inDays(-2) : null } });
  };
  for (const kind of ["APPLIED", "SCREENING", "INTERVIEW"]) await apply(jobIds.theirs, kind);
  await apply(jobIds.theirs, "HIRED", true);
  const offered = await apply(jobIds.other, "OFFER");
  await tenant.hrOffer.create({ data: { code: `O${RUN}`.slice(0, 16), applicationId: offered.id, candidateId: offered.candidateId, jobId: jobIds.other, departmentId: SMALL.id, status: "SENT", expiresOn: inDays(2), preparedById: who.hr } });
}

async function support(): Promise<void> {
  const { categories } = await run(async () => (await import("../../src/services/hr-helpdesk/settings.js")).getHrHelpdeskSettings());
  for (let i = 0; i < 3; i += 1) {
    await tenant.hrCase.create({ data: { code: `C${i}${RUN}`, personId: who.emp, raisedById: who.emp, categoryId: categories[0].id, subject: SECRET, priority: "NORMAL", status: i === 2 ? "CLOSED" : "NEW", targetMinutes: 60, dueAt: inDays(i === 0 ? -1 : 3), resolvedAt: i === 2 ? new Date() : null } });
  }
  const type = await tenant.hrAssetType.create({ data: { name: `Laptop ${RUN}`, prefix: `L${RUN}`.slice(0, 6), needsSerial: false } });
  for (const [i, status] of ["IN_STOCK", "ISSUED", "RETIRED"].entries()) {
    await tenant.hrAsset.create({ data: { code: `A${i}${RUN}`, typeId: type.id, model: "=1+1", serial: "", currency: "INR", condition: "GOOD", status, statusAt: new Date(), note: SECRET, createdById: who.hr } });
  }
  const expenses = await run(async () => (await import("../../src/services/hr-expenses/settings.js")).getHrExpenseSettings());
  for (const [currency, amount] of [["INR", "1200.500"], ["USD", "40.000"]]) {
    const claim = await tenant.hrExpenseClaim.create({ data: { code: `E${currency}${RUN}`.slice(0, 16), personId: who.emp, title: SECRET, status: "APPROVED", currency, total: amount, rates: {}, approvedAt: new Date() } });
    await tenant.hrExpenseLine.create({ data: { claimId: claim.id, lineId: "l1", seq: 1, date: inDays(0), categoryId: expenses.categories[0].id, amount, currency, rate: 1, converted: amount, note: SECRET, reason: "" } });
  }
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  const client = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] });
  client.$on("query", (e) => sql.push(e.query));
  tenant = client as unknown as PrismaClient;
  for (const key of Object.keys(ROLE_OF) as Who[]) who[key] = await person(key, ROLE_OF[key], { department: BIG.name });
  await tenant.user.update({ where: { id: who.emp }, data: { managerId: who.boss } });
  for (const d of [BIG, SMALL, TINY]) {
    await tenant.hrDepartment.create({ data: { id: d.id, name: d.name, code: `${d.id.slice(0, 1)}${RUN.slice(-7)}`.toUpperCase(), createdById: who.hr } });
    await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", textKey: d.name.toLowerCase(), text: d.name, targetId: d.id, isName: true, createdById: who.hr } });
  }
  for (const [i, holderId] of [who.emp, null, null].entries()) {
    await tenant.hrPosition.create({ data: { code: `P${i}${RUN}`, title: "Engineer", departmentId: i === 2 ? SMALL.id : BIG.id, designationId: "none", employmentType: "FULL_TIME", status: "OPEN", reason: SECRET, holderId, vacantSince: holderId ? null : inDays(-30), createdById: who.hr } });
  }
  await leavers();
  await performance();
  await hiring();
  await support();
  const loaded = await run(() => loadInsightReaders(Object.values(who)));
  for (const key of Object.keys(ROLE_OF) as Who[]) readers[key] = loaded.get(who[key])!;
});
/** The other files of this suite count these tables too. */
const TABLES = ["hrInsightReminder", "reportSubscription", "hrPerfReminder", "hrPerfReview", "hrPerfSheet", "hrPerfEntry", "hrPerfCycle", "hrOffer", "hrApplication", "hrCandidate", "hrJob", "hrRequisition", "hrCase", "hrAsset", "hrExpenseLine", "hrExpenseClaim", "hrExit", "hrPosition"] as const;
afterAll(async () => {
  if (!tenant) return;
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  // Only this file's type: the shipped ones (Laptop and so on) are needed by hr-joining.
  await tenant.hrAssetType.deleteMany({ where: { name: `Laptop ${RUN}` } });
  const departments = [BIG.id, SMALL.id, TINY.id];
  await tenant.hrOrgText.deleteMany({ where: { targetId: { in: departments } } });
  await tenant.hrDepartment.deleteMany({ where: { id: { in: departments } } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: staff } } });
  await tenant.user.updateMany({ where: { id: { in: staff } }, data: { managerId: null } });
  await tenant.user.deleteMany({ where: { id: { in: staff } } });
  await tenant.$disconnect();
});
beforeEach(async () => {
  Object.assign(sent, { mails: [], notices: [], fails: false });
  await tenant.reportSubscription.deleteMany({});
  await tenant.hrInsightReminder.deleteMany({});
});

describe("who may open what", () => {
  const FOR_HR = ["HEADCOUNT", "JOINERS_LEAVERS", "VACANCIES", "GOALS_REVIEWS", "RATINGS", "ATTRITION", "SETTLEMENTS"] as const;
  const HIRING = ["HIRING_FUNNEL", "TIME_TO_FILL", "SOURCES"] as const;
  const open: Record<Who, readonly HrReportKey[]> = { config: hrReportKeys, hr: [...FOR_HR, ...HIRING, "CASES", "ASSETS", "EXPENSES", "TRAINING"], rec: HIRING, admin: [], boss: [], emp: [] };

  it("follows the page behind each report, for every role, in the library, the report, its options, its file and its mail", async () => {
    for (const key of Object.keys(open) as Who[]) {
      const me = readers[key];
      const { items } = await run(() => library.getHrReportLibrary(me));
      expect(items.map((i) => i.key).sort(), key).toEqual([...open[key]].sort());
      for (const report of hrReportKeys) {
        const expected = open[key].includes(report) ? "allowed" : "404 HR_REPORT_NOT_FOUND";
        expect(await refusal(() => library.openHrReport(me, report, {})), `${key} ${report}`).toBe(expected);
        expect(await refusal(() => library.getHrReportOptions(me, report)), `${key} ${report} options`).toBe(expected);
        expect(await refusal(() => library.downloadHrReport(me, report, {})), `${key} ${report} csv`).toBe(expected);
        expect(await refusal(() => deliveries.searchDeliveryPeople(me, { report })), `${key} ${report} people`).toBe(expected);
      }
    }
  });

  it("goes by the keys and not by the name of a role: one key opens its own pages alone", async () => {
    for (const key of Object.values(permissions).filter((k) => k.startsWith("hr:"))) {
      const one = { ...readers.admin, permissions: [key] };
      const { items } = await run(() => library.getHrReportLibrary(one));
      if (key === "hr:view") expect(items.map((i) => i.key)).toEqual(expect.arrayContaining([...FOR_HR, ...HIRING]));
      else expect(items.map((i) => i.key).filter((k) => (FOR_HR as readonly string[]).includes(k)), key).toEqual([]);
    }
  });

  it("gives a recruiter the numbers of their own jobs only", async () => {
    const [own, all] = [await view(readers.rec, "HIRING_FUNNEL"), await view(readers.config, "HIRING_FUNNEL")];
    expect([figureOf(own, "Applied"), figureOf(all, "Applied")]).toEqual([4, 5]);
    expect(own.notes).toContain("OWN_JOBS");
    expect(await refusal(() => library.buildHrReport(readers.rec, "HIRING_FUNNEL", { jobId: jobIds.other }))).toBe("422 HR_REPORT_FILTER");
    expect(await refusal(() => library.buildHrReport(readers.config, "HIRING_FUNNEL", { jobId: "nothing" }))).toBe("422 HR_REPORT_FILTER");
  });

  it("keeps trend, attrition and ratings of the dashboard for HR with both keys", async () => {
    const [lead, hr] = [await dashboard(), await dashboard(readers.hr)];
    expect([hr.trend, hr.attrition, hr.ratings]).toEqual([null, null, null]);
    expect([lead.trend?.state, lead.attrition?.state, lead.ratings?.state]).toEqual(["READY", "READY", "READY"]);
  });

  it("gives a manager a card of their team and anybody else a 404", async () => {
    expect(await refusal(() => personal.getMyTeamCards(readers.boss))).toBe("allowed");
    expect(await refusal(() => personal.getMyTeamCards(readers.emp))).toBe("404 HR_NOT_FOUND");
    expect(await refusal(() => personal.getMyInsightCards(readers.emp))).toBe("allowed");
  });
});

describe("the numbers", () => {
  it("are the numbers of the page behind each card and report", async () => {
    const d = await dashboard();
    const [spread, exits, hiring_, positions, cases, expenses] = await run(async () => [
      await getPerfSpread(readers.config, data(d.ratings).cycle.id),
      await getExitNumbers(readers.config, { to: hrHalfYearMonths(HALF).to }),
      await getHrHiringDashboard(readers.config),
      await getHrPositionSummary(),
      await getHrCaseNumbers(readers.config, {}),
      await getHrExpenseNumbers(readers.config, {})
    ] as const);
    expect(d.attentionFailed).toEqual([]);
    expect(data(d.headcount).people).toBe(await tenant.user.count({ where: HR_ORG_PERSON_WHERE }));
    expect(data(d.vacancies)).toEqual({ vacant: positions.vacant, openJobs: hiring_.openJobs });
    expect(data(d.ratings).spread).toEqual(spread);
    expect(data(d.attrition).rateTenths).toBe(exits.attritionTenths);
    expect(data(d.leavers).settlementsDueIn7Days).toBe(exits.now.settlementDueIn7Days + exits.now.settlementOverdue);
    expect(data(d.performance).managerReviews).toEqual({ done: 0, total: 2 });
    const facts = Object.fromEntries(d.attention.map((f) => [f.code, f.count]));
    expect(facts).toMatchObject({ OFFERS_EXPIRING: 1, MANAGER_REVIEWS_OPEN: 2, CASES_LATE: cases.overdue, POSITIONS_VACANT: positions.vacant, SETTLEMENTS_DUE: 1 });

    const attrition = await view(readers.config, "ATTRITION", { half: HALF });
    expect(figureOf(attrition, "Attrition")).toBe(exits.attritionTenths === null ? null : exits.attritionTenths / 10);
    expect(attrition.rows.filter((r) => r.kind === "ROW").map((r) => r.cells)).toEqual(exits.departments.items.map((i) => [i.name, i.count]));
    const vacancies = await view(readers.config, "VACANCIES");
    expect([figureOf(vacancies, "Approved"), figureOf(vacancies, "Filled"), figureOf(vacancies, "Empty")]).toEqual([positions.approved, positions.filled, positions.vacant]);
    expect(figureOf(await view(readers.config, "CASES"), "Past target now")).toBe(cases.overdue);
    const costs = JSON.stringify((await view(readers.config, "EXPENSES")).rows);
    for (const sum of expenses.byCategory) expect(costs).toContain(sum.amount);
    const headcount = await view(readers.config, "HEADCOUNT");
    expect(figureOf(headcount, "People")).toBe(data(d.headcount).people);
    expect(headcount.summary.find((s) => s.label === "Approved positions")).toMatchObject({ value: positions.approved, hint: `${positions.vacant} empty` });
  });

  it("add up to their totals, by every breakdown", async () => {
    for (const [report, by] of [["HEADCOUNT", "DEPARTMENT"], ["HEADCOUNT", "SITE"], ["HEADCOUNT", "EMPLOYMENT_TYPE"], ["JOINERS_LEAVERS", "DEPARTMENT"], ["VACANCIES", undefined], ["TIME_TO_FILL", "DEPARTMENT"], ["SOURCES", undefined], ["ASSETS", undefined], ["SETTLEMENTS", undefined]] as const) {
      const v = await view(readers.config, report, by === undefined ? {} : { by });
      const rows = v.rows.filter((r) => r.kind === "ROW");
      const counted = v.columns.flatMap((c, i) => (i > 0 && c.kind === "NUMBER" ? [i] : []));
      expect(rows.length, report).toBeGreaterThan(0);
      for (const i of counted) expect(rows.reduce((sum, r) => sum + Number(r.cells[i]), 0), `${report} ${v.columns[i].label}`).toBe(totalRow(v).cells[i]);
    }
  });

  it("hold no name and no text of anybody, and guard a file against formulas", async () => {
    const out: unknown[] = [await dashboard()];
    for (const key of hrReportKeys) out.push(await view(readers.config, key), (await run(() => library.downloadHrReport(readers.config, key, {}))).bytes.toString("utf8"));
    expect(JSON.stringify(out)).not.toContain("Insight ");
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(out)).not.toMatch(/(^|,|\\n)=1/);
  });

  it("are the same on the page and in the file", async () => {
    for (const key of hrReportKeys) {
      const v = await view(readers.config, key);
      const file = (await run(() => library.downloadHrReport(readers.config, key, {}))).bytes.toString("utf8");
      expect(file, key).toBe(library.reportCsv(v));
      expect(file.split("\r\n").length, key).toBe(v.rows.length + 2);
    }
  });

  it("never show a group under five, nor let it be worked out: leavers and ratings", async () => {
    const hidden = (v: HrReportView) => {
      const at = v.columns.length - 1;
      const rows = v.rows.filter((r) => r.kind === "ROW");
      for (const small of [SMALL.name, TINY.name, "Relocation", "Manager"]) expect(JSON.stringify(v.rows)).not.toContain(small);
      for (const r of rows) expect(Number(r.cells[at])).toBeGreaterThanOrEqual(5);
      const total = v.rows.find((r) => r.kind === "TOTAL");
      const rest = total ? Number(total.cells[at]) - rows.reduce((sum, r) => sum + Number(r.cells[at]), 0) : 0;
      // Nothing left over, or five and more.
      expect(rest === 0 || rest >= 5, JSON.stringify(v.rows)).toBe(true);
    };
    const [departments, reasons, ratings] = [await view(readers.config, "ATTRITION", { half: HALF, by: "DEPARTMENT" }), await view(readers.config, "ATTRITION", { half: HALF, by: "REASON" }), await view(readers.config, "RATINGS")];
    for (const v of [departments, reasons, ratings]) hidden(v);
    // The large ones are there, so the test above looked at something.
    expect(departments.rows.map((r) => r.cells)).toContainEqual([BIG.name, 6]);
    expect(reasons.rows.map((r) => r.cells)).toContainEqual(["Pay", 6]);
    expect(ratings.rows.map((r) => r.cells[0])).toContain(BIG.name);
    expect(JSON.stringify(data((await dashboard()).ratings))).not.toContain(SMALL.name);
  });

  it("read nothing of a private report, so one more changes none of them", async () => {
    const all = async () => {
      const d = await dashboard();
      const views = [];
      for (const key of hrReportKeys) views.push({ ...(await view(readers.config, key)), generatedAt: "" });
      return JSON.stringify([{ ...d, generatedAt: "" }, views]);
    };
    sql.length = 0;
    const before = await all();
    expect(sql.length).toBeGreaterThan(50);
    expect(sql.filter((q) => /HrPrivate/i.test(q))).toEqual([]);
    await tenant.hrPrivateCase.create({ data: { code: `X${RUN}`, status: "NEW" } });
    expect(await all()).toBe(before);
    await tenant.hrPrivateCase.deleteMany({ where: { code: `X${RUN}` } });
  });

  it("cost the dashboard a fixed number of queries, however many rows there are", async () => {
    const open = () => run(() => library.openHrInsightDashboard(readers.config, {}));
    // The client reports a query a moment after its answer: a late one of the first call must not count for the second.
    const settled = async () => {
      for (let seen = -1; seen !== sql.length; ) {
        seen = sql.length;
        await new Promise((done) => setTimeout(done, 100));
      }
    };
    const count = async () => {
      await open();
      await settled();
      sql.length = 0;
      await open();
      await settled();
      return reading().length;
    };
    const before = await count();
    for (let i = 0; i < 12; i += 1) await person(`more${i}`, "EMPLOYEE", { department: i % 2 ? BIG.name : SMALL.name });
    await tenant.hrPosition.createMany({ data: Array.from({ length: 12 }, (_, i) => ({ code: `Q${i}${RUN}`, title: "Engineer", departmentId: BIG.id, designationId: "none", employmentType: "FULL_TIME", status: "OPEN", reason: "More", createdById: who.hr })) });
    const after = await count();
    expect(after).toBe(before);
    expect(after, reading().join("\n")).toBeLessThanOrEqual(25);
  });

  it("count in one read what the pages count row by row: feedback, joining tasks, assets of leavers, manager reviews", async () => {
    const access = await import("../../src/services/hr-interviews/access.js");
    const joining = await import("../../src/services/hr-joining/numbers.js");
    const { countAssetsWithLeavers, hasLeftHr } = await import("../../src/services/hr-assets/holders.js");
    const [{ loadCycle, loadRecords }, lists] = [await import("../../src/services/hr-performance/records.js"), await import("../../src/services/hr-performance/lists.js")];
    const HOUR = 3_600_000;
    const now = new Date();
    const applications = await tenant.hrApplication.findMany({ select: { id: true, jobId: true, status: true } });
    const gone = (await tenant.user.findFirstOrThrow({ where: { id: { in: staff }, status: "INACTIVE" } })).id;
    const interviews: string[] = [];
    for (const [i, a] of applications.entries()) {
      for (const late of [true, false]) {
        const dueAt = new Date(now.getTime() + (late ? -HOUR : HOUR));
        const { id } = await tenant.hrInterview.create({ data: { applicationId: a.id, jobId: a.jobId, roundId: `r${late}`, roundName: "Talk", guidance: "", skills: [], status: i === 1 ? "CANCELLED" : "SCHEDULED", startsAt: dueAt, endsAt: dueAt, timeZone: "UTC", mode: "VIDEO", feedbackDueAt: dueAt, createdById: who.hr } });
        interviews.push(id);
        await tenant.hrInterviewer.createMany({ data: [who.boss, who.emp, who.hr, gone].map((userId) => ({ interviewId: id, userId })) });
        const card = { interviewId: id, skills: [], recommendation: "YES" };
        // One is in, and one was opened again.
        await tenant.hrScorecard.createMany({ data: [{ ...card, interviewerId: who.emp, version: 1, submittedAt: now }, { ...card, interviewerId: who.hr, version: 1, submittedAt: now }, { ...card, interviewerId: who.hr, version: 2, submittedAt: null }] });
      }
    }
    const people = (all: ReadonlyArray<{ userId: string }>) => all.map((s) => s.userId).sort();
    const wanted = people(await access.wantedHrFeedback(tenant, { feedbackDueAt: { lte: now } }, {}));
    const active = applications.filter((a, i) => a.status === "ACTIVE" && i !== 1).length;
    expect(wanted).toHaveLength(active * 2);
    expect(people(await access.overdueHrFeedback(tenant, now))).toEqual(wanted);
    expect(people(await access.overdueHrFeedback(tenant, now, [jobIds.theirs]))).toEqual(people(await access.wantedHrFeedback(tenant, { feedbackDueAt: { lte: now } }, { jobId: jobIds.theirs })));
    expect(await access.overdueHrFeedback(tenant, now, [])).toEqual([]);
    for (const table of ["hrScorecard", "hrInterviewer"] as const) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: { interviewId: { in: interviews } } });
    await tenant.hrInterview.deleteMany({ where: { id: { in: interviews } } });

    // The database is shared with the other files, so this counts what these two runs add.
    const readTasks = () => Promise.all([run(() => joining.overdueHrJoiningTasks(hrToday())), run(() => joining.getHrJoiningNumbers(readers.config))]);
    const ofHr = (page: { overdueByOwner: ReadonlyArray<{ owner: string; tasks: number }> }) => page.overdueByOwner.find((o) => o.owner === "HR")?.tasks ?? 0;
    const [tasksBefore, pageBefore] = await readTasks();
    const run_ = async (status: "OPEN" | "CANCELLED") => {
      const { id } = await tenant.hrChecklistRun.create({ data: { templateId: "t", templateVersion: 1, templateName: "Joining", kind: "ONBOARDING", subjectUserId: who.emp, anchorDate: inDays(0), status, startedById: who.hr } });
      const task = (n: number, state: "TODO" | "BLOCKED" | "DONE") => ({ runId: id, title: SECRET, ownerRole: "HR" as const, offsetDays: 0, dueDate: new Date(hrToday().getTime() + n * DAY), required: true, sortOrder: 1, status: state });
      await tenant.hrChecklistTask.createMany({ data: [task(-3, "TODO"), task(-2, "BLOCKED"), task(-2, "DONE"), task(0, "TODO"), task(2, "TODO")] });
      return id;
    };
    const runs = [await run_("OPEN"), await run_("CANCELLED")];
    const [tasks, page] = await readTasks();
    expect(tasks.length - tasksBefore.length).toBe(2);
    expect(ofHr(page) - ofHr(pageBefore)).toBe(2);
    const all = page.overdueByOwner.reduce((sum, o) => sum + o.tasks, 0);
    expect(all).toBe(tasks.length);
    await tenant.hrChecklistTask.deleteMany({ where: { runId: { in: runs } } });
    await tenant.hrChecklistRun.deleteMany({ where: { id: { in: runs } } });

    const issue = (userId: string, openKey: string | null) => ({ assetId: `a-${userId}`, openKey, userId, issuedOn: inDays(-9), conditionOut: "GOOD", note: "", confirmText: "", confirmState: "NONE", confirmNote: "" });
    await tenant.hrAssetIssue.createMany({ data: [issue(who.emp, "k1"), issue(gone, "k2"), issue(gone, null), issue("no-such-account", "k3")] });
    const holder = await tenant.user.findUniqueOrThrow({ where: { id: gone } });
    expect(hasLeftHr(holder, hrToday())).toBe(true);
    expect(await countAssetsWithLeavers(tenant)).toBe(2);
    await tenant.hrAssetIssue.deleteMany({});

    const hiringJobs = await import("../../src/services/hr-hiring/jobs.service.js");
    const base = { title: "Engineer", departmentId: BIG.id, openings: 1, employmentType: "FULL_TIME", experienceMin: 0, skills: [], hiringManagerId: who.boss, description: "Work", reason: "NEW", justification: SECRET, requestedById: who.boss };
    await tenant.hrRequisition.createMany({ data: [["APPROVED", 30], ["APPROVED", 9], ["PENDING", 1]].map(([status, n], i) => ({ ...base, code: `W${i}${RUN}`, status: String(status), hireBy: inDays(Number(n)) })) });
    const toOpen = await run(() => hiringJobs.countRequisitionsToOpen());
    expect(toOpen).toEqual({ count: 2, hireBy: inDays(9) });
    expect((await run(() => hiringJobs.requisitionsToOpen(readers.config))).length).toBe(2);
    await tenant.hrRequisition.deleteMany({ where: { code: { in: [0, 1, 2].map((i) => `W${i}${RUN}`) } } });

    const cycles = await tenant.hrPerfCycle.findMany({ select: { id: true } });
    const counts = await run(() => lists.managerReviewCounts(cycles.map((c) => c.id)));
    expect(cycles.length).toBeGreaterThan(1);
    for (const { id } of cycles) {
      const steps = await run(async () => {
        const cycle = await loadCycle(tenant, id);
        return lists.perfProgress(cycle, await loadRecords(tenant, { cycleId: id }, [cycle]), hrToday().toISOString().slice(0, 10));
      });
      expect(steps.find((s) => s.step === "REVIEW")).toMatchObject(counts.get(id)!);
    }
  });

  it("read exit interviews only for the reasons, in one query, and nothing of settlements", async () => {
    const attrition = async (by: string) => {
      sql.length = 0;
      await view(readers.config, "ATTRITION", { half: HALF, by });
      return { interviews: reading().filter((q) => /interviewEnc/.test(q)).length, settlements: reading().filter((q) => /fnfDueOn/.test(q)).length };
    };
    expect(await attrition("DEPARTMENT")).toEqual({ interviews: 0, settlements: 0 });
    expect(await attrition("REASON")).toEqual({ interviews: 1, settlements: 0 });
  });

  it("read the expenses of the period only, and are the same sums", async () => {
    const claim = async (status: string, day: Date, converted: string) => {
      const { id } = await tenant.hrExpenseClaim.create({ data: { code: randomUUID().slice(0, 16), personId: who.emp, title: SECRET, status, currency: "INR", total: converted, rates: {} } });
      await tenant.hrExpenseLine.create({ data: { claimId: id, lineId: "l1", seq: 1, date: day, categoryId: "gone", amount: converted, currency: "INR", rate: 1, converted, note: SECRET, reason: "" } });
      return id;
    };
    const [first, last, before] = [new Date("2025-03-01"), new Date("2025-03-31"), new Date("2025-02-28")];
    const ids = [await claim("PAID", first, "10.250"), await claim("APPROVED", last, "5.500"), await claim("PENDING", last, "100"), await claim("PAID", before, "1000"), await claim("PAID", new Date("2025-04-01"), "1000")];
    sql.length = 0;
    const v = await view(readers.config, "EXPENSES", { period: "CUSTOM", from: "2025-03-01", to: "2025-03-31", by: "DEPARTMENT" });
    expect(v.rows.map((r) => r.cells)).toEqual([[BIG.name, "15.75", "INR"], ["Total", "15.75", "INR"]]);
    const claims = reading().filter((q) => /HrExpenseClaim/.test(q));
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatch(/l\.date >= \? AND l\.date <= \?/);
    await tenant.hrExpenseLine.deleteMany({ where: { claimId: { in: ids } } });
    await tenant.hrExpenseClaim.deleteMany({ where: { id: { in: ids } } });
  });
});

describe("the log", () => {
  it("has one row a day for an opened sensitive report, and one for every file, with no figure and no choice", async () => {
    const rows = (action: string) => tenant.auditLog.findMany({ where: { action, actorId: who.hr }, orderBy: { createdAt: "asc" } });
    await tenant.auditLog.deleteMany({ where: { actorId: who.hr } });
    const other = { ...readers.hr, id: who.hr };
    for (let i = 0; i < 2; i += 1) await run(() => library.openHrReport(other, "HEADCOUNT", {}));
    expect(await rows("hr.report_opened")).toEqual([]);
    await run(() => library.downloadHrReport(other, "HEADCOUNT", { departmentId: BIG.id }));
    const [file] = await rows("hr.report_downloaded");
    expect(JSON.stringify(file.metadata)).toContain("departmentId");
    expect(JSON.stringify(file.metadata)).not.toContain(BIG.id);
  });

  it("has the same row, once a day, when the dashboard shows ratings and attrition", async () => {
    const opened = async () => (await tenant.auditLog.findMany({ where: { action: "hr.report_opened", actorId: who.config } })).map((r) => r.entityId).sort();
    const open = (as: Reader) => run(() => library.openHrInsightDashboard(as, {}));
    await tenant.auditLog.deleteMany({ where: { actorId: { in: [who.config, who.hr] } } });
    setHrRateLimitCounterBackend("memory");
    await open(readers.hr);
    expect(await tenant.auditLog.count({ where: { action: "hr.report_opened", actorId: who.hr } })).toBe(0);
    for (let i = 0; i < 2; i += 1) await open(readers.config);
    await run(() => library.openHrReport(readers.config, "RATINGS", {}));
    expect(await opened()).toEqual(["ATTRITION", "RATINGS"]);
  });

  it("keeps a sensitive card back when its row cannot be written, and shows the others", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    setHrRateLimitCounterBackend("memory");
    const broken = new Proxy(tenant, { get: (t, p) => (p === "auditLog" ? { create: async () => Promise.reject(new Error("full")) } : Reflect.get(t, p)) });
    const d = await runInTenant(broken, () => library.openHrInsightDashboard(readers.config, {}), ORG);
    expect([d.attrition?.state, d.ratings?.state, d.headcount.state, d.trend?.state]).toEqual(["FAILED", "FAILED", "READY", "READY"]);
    log.mockRestore();
  });

  it("refuses the file when it cannot be written", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = new Proxy(tenant, { get: (t, p) => (p === "auditLog" ? { create: async () => Promise.reject(new Error("full")) } : Reflect.get(t, p)) });
    const made = await runInTenant(broken, () => library.downloadHrReport(readers.config, "HEADCOUNT", {}), ORG).then(
      () => "a file",
      (e: { statusCode: number; code: string }) => `${e.statusCode} ${e.code}`
    );
    expect(made).toBe("503 HR_LOG_BUSY");
    log.mockRestore();
  });
});

describe("scheduled reports", () => {
  const body = (over: object = {}) => ({ report: "HEADCOUNT", filters: {}, cadence: "DAILY", dayOfWeek: null, dayOfMonth: null, hour: localMomentOf(new Date()).hour, personIds: [who.config, who.hr], ...over });
  const create = (over: object = {}, as: Reader = readers.config) => run(() => deliveries.createHrDelivery(as, body(over)));
  const mailsTo = () => sent.mails.map((m) => m.to).sort();
  const problem = async (id: string) => (await run(() => deliveries.listHrDeliveries(readers.config))).items.find((i) => i.id === id)?.problem;
  const tick = (at = new Date()) => run(() => sendDueHrReports(at));

  it("are somebody's own, for people who may open the report themselves", async () => {
    const mine = await create();
    expect(mine).toMatchObject({ report: "HEADCOUNT", active: true, problem: null });
    expect((await run(() => deliveries.listHrDeliveries(readers.hr))).items).toEqual([]);
    expect(await refusal(() => deliveries.updateHrDelivery(readers.hr, mine.id, body()))).toBe("404 HR_DELIVERY_NOT_FOUND");
    expect(await refusal(() => deliveries.removeHrDelivery(readers.hr, mine.id))).toBe("404 HR_DELIVERY_NOT_FOUND");
    expect(await refusal(() => deliveries.createHrDelivery(readers.config, body({ personIds: [who.config, who.emp] })))).toBe("422 HR_DELIVERY_PERSON");
    expect(await refusal(() => deliveries.createHrDelivery(readers.config, body({ personIds: ["nobody"] })))).toBe("422 HR_DELIVERY_PERSON");
    expect(await refusal(() => deliveries.createHrDelivery(readers.rec, body()))).toBe("404 HR_REPORT_NOT_FOUND");
    const { items } = await run(() => deliveries.searchDeliveryPeople(readers.config, { report: "HEADCOUNT", search: "Insight" }));
    expect(items.map((p) => p.id).sort()).toEqual([who.config, who.hr].sort());
  });

  it("filtered to a job go only to people who may open that job, at saving and at sending", async () => {
    const people = [who.config, who.rec];
    const funnel = (filters: object, personIds = people) => ({ report: "HIRING_FUNNEL", filters, personIds });
    for (const filters of [{ jobId: jobIds.other }, { departmentId: SMALL.id }]) expect(await refusal(() => deliveries.createHrDelivery(readers.config, body(funnel(filters))))).toBe("422 HR_DELIVERY_PERSON");
    await create(funnel({ jobId: jobIds.other }, [who.config, who.hr]));
    await tenant.reportSubscription.deleteMany({});
    await create(funnel({ jobId: jobIds.theirs, departmentId: BIG.id }));
    // Somebody else has the job now.
    await tenant.hrJob.update({ where: { id: jobIds.theirs }, data: { recruiterId: who.hr } });
    const [shown] = (await run(() => deliveries.listHrDeliveries(readers.config))).items;
    expect(shown.people.map((p) => [p.id, p.mayOpen]).sort()).toEqual([[who.config, true], [who.rec, false]].sort());
    await tick();
    expect(mailsTo()).toEqual([readers.config.email]);
    await tenant.hrJob.update({ where: { id: jobIds.theirs }, data: { recruiterId: who.rec } });
  });

  it("find their readers with the settings read once, and say when there are more", async () => {
    const find = (report: HrReportKey) => run(() => deliveries.searchDeliveryPeople(readers.config, { report, search: "Insight" }));
    const cost = async (report: HrReportKey) => {
      // Short-lived caches may have run out since the last look; that read is not what is counted here.
      await find(report);
      sql.length = 0;
      await find(report);
      return reading().length;
    };
    const reports = ["HEADCOUNT", "ASSETS", "EXPENSES", "CASES"] as const;
    expect((await find("CASES")).more).toBe(false);
    const before = [];
    for (const r of reports) before.push(await cost(r));
    const more = [];
    for (let i = 0; i < 20; i += 1) more.push(await person(`reader${i}`, "HR_ADMIN"));
    for (const [i, r] of reports.entries()) {
      expect(await cost(r), r).toBe(before[i]);
      const found = await find(r);
      expect([found.items.length, found.more], r).toEqual([20, true]);
    }
    await tenant.user.updateMany({ where: { id: { in: more } }, data: { status: "INACTIVE" } });
  });

  it("stop at twenty for one person, even when two are saved at once", async () => {
    for (let i = 0; i < 19; i += 1) await create();
    const both = await Promise.all([refusal(() => deliveries.createHrDelivery(readers.config, body())), refusal(() => deliveries.createHrDelivery(readers.config, body()))]);
    expect(both.sort()).toEqual(["409 HR_DELIVERY_LIMIT", "allowed"]);
  });

  it("mail a link and no figure, once, when two servers look at the same time", async () => {
    await create({ filters: { departmentId: BIG.id } });
    const now = new Date();
    await Promise.all([tick(now), tick(now), tick(now)]);
    expect(mailsTo()).toEqual([readers.config.email, readers.hr.email].sort());
    for (const mail of sent.mails) {
      expect(mail).toMatchObject({ templateKey: "hr.report_ready", skipBcc: true });
      expect(mail.fallback.html).toContain("/app/people/reports/HEADCOUNT?");
      expect(JSON.stringify(mail.vars)).not.toMatch(/\d/);
    }
    await tick(now);
    expect(sent.mails).toHaveLength(2);
  });

  it("do not name a sensitive report in the mail", async () => {
    await create({ report: "ATTRITION" });
    await tick();
    expect(sent.mails.length).toBe(2);
    expect(JSON.stringify(sent.mails)).not.toMatch(/attrition/i);
  });

  it("ask everybody again at every sending", async () => {
    const mine = await create();
    const employee = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" } });
    const role = async (id: string, name: "HR" | "HR_ADMIN" | null) => tenant.user.update({ where: { id }, data: { roleId: name === null ? employee.id : (await tenant.role.findUniqueOrThrow({ where: { name } })).id } });
    await role(who.hr, null);
    await tick();
    expect(mailsTo()).toEqual([readers.config.email]);
    await role(who.config, null);
    await tenant.reportSubscription.update({ where: { id: mine.id }, data: { lastSentAt: null } });
    await tick();
    expect(sent.mails).toHaveLength(1);
    expect(await tenant.reportSubscription.findUnique({ where: { id: mine.id }, select: { isActive: true, lastSendError: true } })).toEqual({ isActive: false, lastSendError: "OWNER_LOST_ACCESS" });
    await role(who.config, "HR_ADMIN");
    await role(who.hr, "HR");
  });

  it("say so when nobody is left, and when the mail failed", async () => {
    const mine = await create({ personIds: [who.hr] });
    await tenant.user.update({ where: { id: who.hr }, data: { status: "INACTIVE" } });
    await tick();
    expect([sent.mails.length, await problem(mine.id)]).toEqual([0, "NOBODY_LEFT"]);
    await tenant.user.update({ where: { id: who.hr }, data: { status: "ACTIVE" } });
    sent.fails = true;
    await tick();
    expect(await problem(mine.id)).toBe("MAIL_FAILED");
    expect((await tenant.reportSubscription.findUniqueOrThrow({ where: { id: mine.id } })).lastSentAt).toBeNull();
  });

  it("wait for their hour", async () => {
    await create({ hour: (localMomentOf(new Date()).hour + 5) % 24 });
    expect(await tick()).toBe(0);
    expect(sent.mails).toEqual([]);
  });
});

describe("a reminder from HR", () => {
  const remind = (as: Reader, code = "OFFERS_EXPIRING") => refusal(() => sendHrReminder(as, { code, text: "Please look at your offers today." }));

  it("goes out once a day for one fact, whoever sends it", async () => {
    const all = await Promise.all([remind(readers.hr), remind(readers.config), remind(readers.hr), remind(readers.config)]);
    expect(all.filter((r) => r === "allowed")).toHaveLength(1);
    expect(all.filter((r) => r === "409 HR_REMINDER_SENT")).toHaveLength(3);
    await vi.waitFor(() => expect(sent.notices).toHaveLength(1));
    expect(sent.notices[0].userId).toBe(who.hr);
    expect(await tenant.hrInsightReminder.count({ where: { day: hrToday() } })).toBe(1);
    expect((await dashboard()).attention.find((f) => f.code === "OFFERS_EXPIRING")?.canRemind).toBe(false);
  });

  it("reaches the managers with open reviews, and shares its limit with the reminder of the performance page", async () => {
    expect(await remind(readers.hr, "MANAGER_REVIEWS_OPEN")).toBe("allowed");
    await vi.waitFor(() => expect(sent.notices.map((n) => n.userId)).toEqual([who.boss]));
    await tenant.hrInsightReminder.deleteMany({});
    expect(await remind(readers.config, "MANAGER_REVIEWS_OPEN")).toBe("409 HR_REMINDER_SENT");
    expect(await tenant.hrInsightReminder.count()).toBe(0);
  });

  it("is refused for a fact nobody can act on, and when there is nothing to say", async () => {
    expect(await remind(readers.hr, "CASES_LATE")).toBe("422 HR_REMINDER_FACT");
    expect(await remind(readers.hr, "PROBATION_DUE")).toBe("409 HR_REMINDER_NOBODY");
  });
});
