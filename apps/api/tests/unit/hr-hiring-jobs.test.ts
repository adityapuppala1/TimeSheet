/**
 * Programme phase 3 D1 to D4, D16: the hiring settings and jobs, against the in-memory workspace of tests/helpers/hr-hiring-world.ts.
 * Races on real rows are in tests/integration/hr-hiring.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addRecruiters, as, code, ctx, gate, leave, refused, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { applicationRow, approvedRequisition, JOB, jobRow, SETTINGS } from "../helpers/hr-hiring-jobs.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
const plan = vi.hoisted(() => ({ maxOpenJobs: 2 }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getPlanningEntitlements: async () => ({ ...plan }) }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ hrHiringAiOn: async () => ({ resumeFill: true, evidence: false, update: true }) }));
const keys = vi.hoisted(() => ({ ready: true }));
vi.mock("../../src/utils/hr-crypto.js", async (original) => ({ ...(await original<object>()), hrKeyRingConfigured: () => keys.ready }));

const jobs = await import("../../src/services/hr-hiring/jobs.service.js");
const settings = await import("../../src/services/hr-hiring/settings.js");
const requisitions = await import("../../src/services/hr-requisitions/requisitions.service.js");
const requisitionAccess = await import("../../src/services/hr-requisitions/access.js");

const create = (requisitionId: string, over: Record<string, unknown> = {}, who = "rhea") => run(() => jobs.createHrJob(as(who), { requisitionId, job: { ...JOB, ...over } }));
const act = (action: keyof typeof jobs.HR_JOB_ACTIONS, id: string, who = "rhea", body: unknown = {}) => run(() => jobs.HR_JOB_ACTIONS[action](as(who), id, body));
const save = (over: Record<string, unknown> = {}) => run(() => settings.saveHrHiringSettings(as("hana"), { ...SETTINGS, ...over }));
/** The same value with every object's keys the other way round. */
const reordered = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reordered);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reordered(v)]));
};
const audits = () => ctx.world.auditLog.map((a) => a.action);

beforeEach(() => {
  setUpHiringWorld();
  addRecruiters();
  plan.maxOpenJobs = 2;
  keys.ready = true;
});

describe("the settings (D16)", () => {
  it("are the defaults until the first save, and a save over somebody else's is refused", async () => {
    const before = await run(settings.getHrHiringSettingsView);
    expect(before).toMatchObject({ version: 0, maxOpenJobs: 2, openJobs: 0, filesReady: true, used: { pipelines: [], rejectionReasons: [], sources: [] } });
    expect(before.pipelines[0].stages.map((s) => s.kind)).toEqual(["APPLIED", "SCREENING", "INTERVIEW", "OFFER", "HIRED"]);
    expect((await save({ reapplyDays: 30 })).version).toBe(1);
    expect(await code(() => settings.saveHrHiringSettings(as("hana"), { ...SETTINGS, reapplyDays: 10 }))).toEqual([409, "HR_HIRING_SETTINGS_CHANGED"]);
    // The same again is no change: no version and no audit.
    expect((await save({ version: 1, reapplyDays: 30 })).version).toBe(1);
    expect(ctx.world.auditLog).toHaveLength(1);
    expect(ctx.world.auditLog[0]).toMatchObject({ action: "hr.hiring_settings_updated", metadata: { version: 1, changed: ["reapplyDays"] } });
  });

  it("compare by value: MySQL gives a JSON column back with its keys in another order", async () => {
    await save({ reapplyDays: 30, sources: [{ id: "src-1", name: "Job fair", archived: false }] });
    const row = ctx.world.hrHiringSettings[0];
    for (const key of ["pipelines", "rejectionReasons", "sources", "careers"]) row[key] = reordered(row[key]);
    const same = { version: 1, reapplyDays: 30, sources: [{ id: "src-1", name: "Job fair", archived: false }] };
    expect((await save(same)).version).toBe(1);
    // No colour and an empty one are the same.
    expect((await save({ ...same, careers: { ...SETTINGS.careers, accent: "" } })).version).toBe(1);
    expect(ctx.world.auditLog).toHaveLength(1);
    expect(await save({ ...same, careers: { ...SETTINGS.careers, accent: "#0a7d55" } })).toMatchObject({ version: 2, careers: { accent: "#0a7d55" } });
    expect(ctx.world.auditLog.at(-1)?.metadata).toMatchObject({ changed: ["careers"] });
    await expect(save({ ...same, version: 2, careers: { ...SETTINGS.careers, accent: "red;}" } })).rejects.toThrow(/colour/);
  });

  it("keep the public contact address when a save leaves it out, and take an empty one as none", async () => {
    const careers = { ...SETTINGS.careers, contactEmail: "jobs@example.com" };
    expect(await save({ careers })).toMatchObject({ version: 1, careers: { contactEmail: "jobs@example.com" } });
    expect((await save({ version: 1 })).careers.contactEmail).toBe("jobs@example.com");
    await expect(save({ version: 1, careers: { ...careers, contactEmail: "jobs at example" } })).rejects.toThrow();
    const view = await save({ version: 1, careers: { ...careers, contactEmail: "" } });
    expect(view.version).toBe(2);
    expect(view.careers.contactEmail ?? "").toBe("");
  });

  it("keep what is in use, take no built-in source id, and need the keys and a notice before the page is on", async () => {
    await save({ sources: [{ id: "src-1", name: "Job fair", archived: false }] });
    const job = jobRow();
    applicationRow(job, "Priya Nair", { source: "src-1", status: "REJECTED", rejectionReasonId: "skills" });
    const without = (over: Record<string, unknown>) => code(() => settings.saveHrHiringSettings(as("hana"), { ...SETTINGS, version: 1, sources: [{ id: "src-1", name: "Job fair", archived: true }], ...over }));
    expect(await without({ sources: [] })).toEqual([409, "HR_HIRING_SETTINGS_IN_USE"]);
    expect(await without({ rejectionReasons: SETTINGS.rejectionReasons.slice(1) })).toEqual([409, "HR_HIRING_SETTINGS_IN_USE"]);
    expect(await without({ pipelines: [{ ...SETTINGS.pipelines[0], id: "other" }] })).toEqual([409, "HR_HIRING_SETTINGS_IN_USE"]);
    expect(await without({ sources: [{ id: "referral", name: "X", archived: false }] })).toEqual([422, "HR_HIRING_SETTINGS_INVALID"]);
    keys.ready = false;
    expect(await without({ careers: { ...SETTINGS.careers, enabled: true } })).toEqual([409, "HR_KEYS_MISSING"]);
    await expect(save({ version: 1, careers: { ...SETTINGS.careers, enabled: true, privacyNotice: " " } })).rejects.toThrow(/privacy notice/);
    gate.hiring = false;
    expect(await without({})).toEqual([403, "HRMS_MODULE_OFF"]);
  });
});

describe("opening a job from a requisition (D3, D4)", () => {
  it("takes the requisition's facts, once, and names its recruiter there", async () => {
    const requisition = approvedRequisition({ openings: 3 });
    const job = await create(requisition);
    expect(job).toMatchObject({ code: "JOB-0001", status: "DRAFT", openings: 3, department: { name: "Engineering" }, recruiter: { id: "rhea" }, hiringManager: { id: "tara" }, publicPath: null });
    expect(ctx.world.hrRequisition[0].recruiterId).toBe("rhea");
    expect(await code(() => jobs.createHrJob(as("hana"), { requisitionId: requisition, job: { ...JOB, recruiterId: "hana" } }))).toEqual([409, "HR_JOB_EXISTS"]);
    expect(ctx.world.hrJob[0].slug).toMatch(/^backend-engineer-[0-9a-f]{32}$/);
  });

  it("only for a recruiter whose requisition it is: anything else is unknown", async () => {
    const other = approvedRequisition({ recruiterId: "ruth" });
    const pending = approvedRequisition({ status: "PENDING" });
    for (const id of [other, pending, "nothing"]) expect(await code(() => jobs.createHrJob(as("rhea"), { requisitionId: id, job: JOB }))).toEqual([404, "HR_REQUISITION_NOT_FOUND"]);
    for (const who of ["hal", "tara", "omar"]) expect((await code(() => jobs.createHrJob(as(who), { requisitionId: other, job: JOB })))[0]).toBe(403);
    // hr:config takes any, and may name another recruiter.
    expect((await create(other, { recruiterId: "rhea" }, "hana")).recruiter?.id).toBe("rhea");
  });

  it("lists what is left to open, by recruiter", async () => {
    const free = approvedRequisition();
    const hers = approvedRequisition({ recruiterId: "ruth" });
    const taken = approvedRequisition();
    await create(taken);
    const left = async (who: string) => (await run(() => jobs.getHrJobOptions(as(who)))).requisitions.map((r) => r.requisitionId);
    expect(await left("rhea")).toEqual([free]);
    expect(await left("ruth")).toEqual([free, hers]);
    expect(await left("hana")).toEqual([free, hers]);
    expect(await left("hal")).toEqual([]);
    const options = await run(() => jobs.getHrJobOptions(as("rhea")));
    expect(options.recruiters.map((r) => r.id).sort()).toEqual(["hana", "rhea", "ruth"]);
    expect(options).toMatchObject({ maxOpenJobs: 2, openJobs: 0, careersEnabled: false, ai: { resumeFill: true, evidence: false, update: true } });
    for (const who of ["tara", "omar"]) expect((await code(() => jobs.getHrJobOptions(as(who))))[0]).toBe(403);
  });

  it("checks what the form names", async () => {
    const id = approvedRequisition();
    const bad = (over: Record<string, unknown>, who = "hana") => code(() => jobs.createHrJob(as(who), { requisitionId: id, job: { ...JOB, ...over } }));
    expect(await bad({ recruiterId: "ruth" }, "rhea")).toEqual([422, "HR_JOB_INVALID"]);
    for (const recruiterId of ["omar", "bot", "RHEA", "nobody"]) expect(await bad({ recruiterId }), recruiterId).toEqual([422, "HR_JOB_INVALID"]);
    expect(await bad({ pipelineId: "gone" })).toEqual([422, "HR_JOB_INVALID"]);
    expect(await bad({ closesOn: "2026-12-24" })).toEqual([422, "HR_JOB_INVALID"]);
    leave("ruth");
    expect(await bad({ recruiterId: "ruth" })).toEqual([422, "HR_JOB_INVALID"]);
    expect(ctx.world.hrJob).toHaveLength(0);
  });
});

describe("saving a job", () => {
  it("unchanged is no change, whatever order the stored keys have", async () => {
    const questions = [{ id: "q1", label: "Shifts?", type: "CHOICE", required: true, options: ["Day", "Night"] }];
    const id = jobRow({ questions: reordered(questions) });
    await run(() => jobs.updateHrJob(as("rhea"), id, { ...JOB, questions }));
    expect(audits()).toEqual([]);
    await run(() => jobs.updateHrJob(as("rhea"), id, { ...JOB, questions: [{ ...questions[0], options: ["Night", "Day"] }] }));
    expect(ctx.world.auditLog[0].metadata).toMatchObject({ changed: ["questions"] });
  });
});

describe("a job's states (D4)", () => {
  it("DRAFT, OPEN, ON_HOLD, OPEN, CLOSED, and nothing out of order", async () => {
    const { id } = await create(approvedRequisition());
    expect(await code(() => jobs.HR_JOB_ACTIONS.hold(as("rhea"), id, {}))).toEqual([409, "HR_JOB_STATE"]);
    expect((await act("open", id)).status).toBe("OPEN");
    expect(await code(() => jobs.HR_JOB_ACTIONS.open(as("rhea"), id, {}))).toEqual([409, "HR_JOB_STATE"]);
    expect((await act("hold", id)).status).toBe("ON_HOLD");
    expect((await act("resume", id)).status).toBe("OPEN");
    expect(await act("close", id, "rhea", { reason: "FILLED" })).toMatchObject({ status: "CLOSED", closeReason: "FILLED", can: { edit: false, close: false, addCandidate: false } });
    expect(await code(() => jobs.closeHrJob(as("rhea"), id, { reason: "FILLED" }))).toEqual([409, "HR_JOB_STATE"]);
    expect(await code(() => jobs.updateHrJob(as("rhea"), id, JOB))).toEqual([409, "HR_JOB_STATE"]);
    expect(audits()).toEqual(["hr.job_created", "hr.job_opened", "hr.job_held", "hr.job_resumed", "hr.job_closed"]);
  });

  it("the plan's limit counts jobs on hold, and closing one makes room", async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await create(approvedRequisition())).id);
    await act("open", ids[0]);
    await act("open", ids[1]);
    await act("hold", ids[1]);
    const [status, reason, message] = await refused(() => jobs.openHrJob(as("rhea"), ids[2]));
    expect([status, reason]).toEqual([409, "HR_JOB_LIMIT"]);
    expect(message).toContain("2 open jobs");
    await act("close", ids[1], "rhea", { reason: "CANCELLED" });
    expect((await act("open", ids[2])).status).toBe("OPEN");
    plan.maxOpenJobs = 0;
    expect((await refused(() => jobs.openHrJob(as("rhea"), (ctx.world.hrJob[1].status = "DRAFT", ids[1]))))[1]).toBe("HR_JOB_LIMIT");
  });

  it("the stages are copied at opening: a later change of the pipeline does not reach the job, and its pipeline is fixed", async () => {
    const second = { id: "fast", name: "Fast", archived: false, stages: [SETTINGS.pipelines[0].stages[0], SETTINGS.pipelines[0].stages[1], SETTINGS.pipelines[0].stages[4]] };
    await save({ pipelines: [SETTINGS.pipelines[0], second] });
    const { id } = await create(approvedRequisition(), { pipelineId: "fast" });
    await act("open", id);
    await save({ version: 1, pipelines: [SETTINGS.pipelines[0], { ...second, stages: SETTINGS.pipelines[0].stages }] });
    expect((await run(() => jobs.getHrJob(as("rhea"), id))).stages).toHaveLength(3);
    expect(await code(() => jobs.updateHrJob(as("rhea"), id, { ...JOB, pipelineId: "default" }))).toEqual([422, "HR_JOB_INVALID"]);
    expect((await run(() => jobs.updateHrJob(as("rhea"), id, { ...JOB, pipelineId: "fast", title: "Platform engineer" }))).title).toBe("Platform engineer");
  });

  it("the public path exists only for an open job strangers may see, while the page is on", async () => {
    const { id } = await create(approvedRequisition());
    await act("open", id);
    const path = async () => (await run(() => jobs.getHrJob(as("rhea"), id))).publicPath;
    expect(await path()).toBeNull();
    await save({ careers: { ...SETTINGS.careers, enabled: true } });
    expect(await path()).toBe(`/careers/${ctx.world.hrJob[0].slug}`);
    ctx.world.hrJob[0].visibility = "INTERNAL";
    expect(await path()).toBeNull();
    Object.assign(ctx.world.hrJob[0], { visibility: "LINK", status: "ON_HOLD" });
    expect(await path()).toBeNull();
  });

  it("while the module is off a job can be read and closed, nothing else", async () => {
    const id = jobRow();
    gate.hiring = false;
    expect((await run(() => jobs.getHrJob(as("rhea"), id))).can).toEqual({ edit: false, open: false, hold: false, resume: false, close: true, addCandidate: false, move: false, reject: true, email: false });
    expect(await code(() => jobs.HR_JOB_ACTIONS.hold(as("rhea"), id, {}))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(await code(() => jobs.updateHrJob(as("rhea"), id, JOB))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect((await act("close", id, "rhea", { reason: "CANCELLED" })).status).toBe("CLOSED");
  });
});

describe("who sees and runs a job (D3)", () => {
  it("its recruiter and hr:config run it, hr:view and its hiring manager read it, to anybody else it does not exist", async () => {
    const id = jobRow();
    const read = (who: string) => run(() => jobs.getHrJob(as(who), id)).then((j) => j.can.edit, (e) => e.statusCode);
    expect(await Promise.all(["rhea", "hana", "hal", "tara", "ruth", "omar"].map(read))).toEqual([true, true, false, false, 404, 404]);
    const hold = async (who: string) => (await code(() => jobs.HR_JOB_ACTIONS.hold(as(who), id, {})))[0];
    expect(await Promise.all(["hal", "tara", "ruth", "omar"].map(hold))).toEqual([403, 403, 404, 404]);
    // The relation counts only with the role that carries it.
    expect(await code(() => jobs.getHrJob({ ...as("rhea"), permissions: [] }, id))).toEqual([404, "HR_JOB_NOT_FOUND"]);
  });

  it("the list holds the same jobs, finds by title and code, and refuses an unknown field", async () => {
    const mine = jobRow({ title: "Data engineer", createdAt: new Date(1) });
    const hers = jobRow({ recruiterId: "ruth", hiringManagerId: "devi" });
    const list = async (who: string, query: object = {}) => (await run(() => jobs.listHrJobs(as(who), query))).items.map((j) => j.id);
    expect(await list("rhea")).toEqual([mine]);
    expect(await list("devi")).toEqual([hers]);
    expect(await list("hal")).toEqual([hers, mine]);
    expect(await list("omar")).toEqual([]);
    expect(await list("hal", { q: "data" })).toEqual([mine]);
    expect(await list("hal", { q: ctx.world.hrJob[1].code.toLowerCase() })).toEqual([hers]);
    expect(await list("hal", { status: "DRAFT", page: "1" })).toEqual([]);
    await expect(run(() => jobs.listHrJobs(as("hal"), { sort: "score" }))).rejects.toThrow();
  });
});

describe("what a job tells its page", () => {
  it("canAdd on every row is the job page's own rule: who works on it, while it runs and the module is on", async () => {
    for (const status of ["OPEN", "ON_HOLD", "DRAFT", "CLOSED"]) jobRow({ status });
    jobRow({ recruiterId: "ruth" });
    const check = async (who: string) => {
      const { items } = await run(() => jobs.listHrJobs(as(who), {}));
      for (const row of items) {
        const page = await run(() => jobs.getHrJob(as(who), row.id));
        expect([page.canAdd, page.can.addCandidate], `${who} ${row.status}`).toEqual([row.canAdd, row.canAdd]);
      }
      return items.filter((j) => j.canAdd).map((j) => `${j.status} ${j.recruiter?.id}`).sort();
    };
    expect(await check("rhea")).toEqual(["ON_HOLD rhea", "OPEN rhea"]);
    expect(await check("hana")).toEqual(["ON_HOLD rhea", "OPEN rhea", "OPEN ruth"]);
    for (const who of ["hal", "tara"]) expect(await check(who)).toEqual([]);
    gate.hiring = false;
    expect(await check("hana")).toEqual([]);
  });

  it("sources: the built-in ones and the workspace's own in use, for a hiring manager too, by id and name only", async () => {
    await save({ sources: [{ id: "src-1", name: "Job fair", archived: false }, { id: "src-2", name: "Old board", archived: true }] });
    const id = jobRow();
    const expected = [
      { id: "CAREERS", name: "Careers page" },
      { id: "REFERRAL", name: "Referral" },
      { id: "ADDED", name: "Added by hand" },
      { id: "IMPORT", name: "Import" },
      { id: "JOB_BOARD", name: "Job board" },
      { id: "src-1", name: "Job fair" }
    ];
    for (const who of ["rhea", "hal", "tara"]) expect((await run(() => jobs.getHrJob(as(who), id))).sources).toEqual(expected);
  });
});

describe("the requisition and its job (D3)", () => {
  it("a recruiter sees every approved requisition they may take and those of their jobs; it cannot be cancelled once it has a job", async () => {
    const free = approvedRequisition();
    const hers = approvedRequisition({ recruiterId: "ruth" });
    const job = await create(free);
    const view = await run(() => requisitions.getHrRequisition(as("rhea"), free));
    expect(view).toMatchObject({ recruiter: { id: "rhea" }, job: { id: job.id, code: job.code }, can: { openJob: false } });
    expect((await run(() => requisitions.getHrRequisition(as("ruth"), hers))).can.openJob).toBe(true);
    expect((await code(() => requisitions.getHrRequisition(as("rhea"), hers)))[0]).toBe(404);
    expect(await code(() => requisitions.cancelHrRequisition(as("hana"), free))).toEqual([409, "HR_REQUISITION_HAS_JOB"]);
    expect((await run(() => requisitions.cancelHrRequisition(as("hana"), hers))).status).toBe("CANCELLED");
  });

  it("the menu flags: who recruits, who has jobs, who may refer", async () => {
    const flags = async (who: string) => {
      const { recruits, jobs: has, refer } = await run(() => requisitionAccess.getHrHiringAccess(as(who)));
      return [recruits, has, refer];
    };
    expect(await flags("tara")).toEqual([false, false, false]);
    jobRow();
    expect(await flags("rhea")).toEqual([true, true, true]);
    expect(await flags("tara")).toEqual([false, true, true]);
    expect(await flags("omar")).toEqual([false, false, true]);
    gate.hiring = false;
    expect((await flags("omar"))[2]).toBe(false);
  });
});
