/**
 * Programme phase 2 D3, D7 to D9: positions, the back-fill and the headcount plan against the in-memory workspace of
 * tests/helpers/hr-hiring-world.ts. Races on real rows: tests/integration/hr-positions.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser } from "../helpers/hr-change-world.js";
import { as, code, ctx, ENG, FREE_TEXT, gate, leave, POS, refused, REQ, run, SALES, setUpHiringWorld, user } from "../helpers/hr-hiring-world.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
vi.mock("../../src/services/hr-organisation/ai-features.js", () => ({ isHrJobDescriptionOn: async () => false, draftHrJobDescriptionWithAi: vi.fn() }));
vi.mock("../../src/services/hr-approval-requests/notices.js", () => ({ noticeHrApproval: vi.fn(async () => undefined) }));

const svc = await import("../../src/services/hr-positions/positions.service.js");
const rules = await import("../../src/services/hr-positions/position-rules.js");
const { hrToday } = await import("../../src/services/hr-positions/position-shared.js");
const backfill = await import("../../src/services/hr-positions/backfill.service.js");
const plan = await import("../../src/services/hr-positions/headcount-plan.service.js");
const engine = await import("../../src/services/hr-approval-requests/approval-requests.service.js");
const requisitions = await import("../../src/services/hr-requisitions/requisitions.service.js");

const create = (over: Record<string, unknown> = {}, who = "hal") => run(() => svc.createHrPosition(as(who), { ...POS, ...over }));
const record = (over: Record<string, unknown> = {}) => run(() => svc.recordHrPosition(as("hana"), { ...POS, holderId: null, ...over }));
const update = (id: string, over: Record<string, unknown> = {}, who = "hal") => run(() => svc.updateHrPosition(as(who), id, { ...POS, ...over }));
const act = (id: string, action: "freeze" | "unfreeze" | "close") => run(() => svc.actOnHrPosition(as("hal"), id, action));
const hold = (id: string, holderId: string | null) => run(() => svc.setHrPositionHolder(as("hal"), id, { holderId }));
const row = (id: string) => ctx.world.hrPosition.find((p) => p.id === id)!;
const daysAgo = (n: number) => new Date(hrToday().getTime() - n * 86_400_000);
/** Asked in order: devi (the department head), then hana. */
async function submitted() {
  const { id } = await create();
  const view = await run(() => svc.submitHrPosition(as("hal"), id));
  return { id, approval: view.approval! };
}

beforeEach(setUpHiringWorld);

describe("creating and editing (D7)", () => {
  it("a draft gets the next code; the audit holds the code and status only", async () => {
    const a = await create();
    const b = await create({ title: "Tester" });
    expect([a.code, b.code]).toEqual(["POS-0001", "POS-0002"]);
    expect(a).toMatchObject({ status: "DRAFT", vacant: false, vacantDays: null, department: { id: ENG, name: "Engineering" }, grade: { name: "L2" }, gradeInherited: true, approval: null, reason: POS.reason });
    expect(await update(a.id, { gradeId: "g-2" })).toMatchObject({ grade: { name: "L2" }, gradeInherited: false });
    await update(a.id);
    expect(a.can).toEqual({ edit: true, editBudget: false, submit: true, assign: false, freeze: false, unfreeze: false, close: true, raiseRequisition: false });
    expect(ctx.world.auditLog[0]).toMatchObject({ actorId: "hal", action: "hr.position_created", entityId: a.id, metadata: { code: "POS-0001", status: "DRAFT" } });
    for (const text of FREE_TEXT) expect(JSON.stringify(ctx.world.auditLog)).not.toContain(text);
  });

  it("a refused create gives its number back", async () => {
    expect(await code(() => create({ departmentId: "nope" }))).toEqual([422, "HR_POSITION_INVALID"]);
    expect((await create()).code).toBe("POS-0001");
  });

  it("every id must be a live entry, spelled as stored; a site is needed once the workspace has one", async () => {
    ctx.world.hrDepartment.push({ id: "old", name: "Old", code: "OLD", parentId: null, headId: null, archivedAt: new Date() });
    for (const bad of [{ departmentId: "old" }, { departmentId: ENG.toUpperCase() }, { designationId: "x" }, { gradeId: "x" }, { siteId: "x" }, { reportsToId: "x" }, { replacementForId: "x" }, { replacementForId: "bot" }]) {
      expect(await code(() => create(bad)), JSON.stringify(bad)).toEqual([422, "HR_POSITION_INVALID"]);
    }
    ctx.world.attendanceSite.push({ id: "s1", name: "Pune", enabled: true }, { id: "s2", name: "Closed", enabled: false });
    expect(await code(() => create())).toEqual([422, "HR_POSITION_INVALID"]);
    expect(await code(() => create({ siteId: "s2" }))).toEqual([422, "HR_POSITION_INVALID"]);
    expect(await create({ siteId: "s1" })).toMatchObject({ site: { name: "Pune" } });
  });

  it("the budget flag, and moving an approved position, need hr:config", async () => {
    expect(await code(() => create({ budgeted: true }))).toEqual([403, "HR_POSITION_CONFIG_ONLY"]);
    const p = await create({ budgeted: true }, "hana");
    expect(p).toMatchObject({ budgeted: true, can: { editBudget: true } });
    // hal may change the rest of it, not the flag.
    expect(await update(p.id, { budgeted: true, title: "Lead" })).toMatchObject({ title: "Lead", budgeted: true });
    expect(await code(() => update(p.id, { title: "Lead" }))).toEqual([403, "HR_POSITION_CONFIG_ONLY"]);
    // A draft moves freely; an open one does not.
    expect(await update(p.id, { budgeted: true, departmentId: SALES })).toMatchObject({ department: { id: SALES } });
    row(p.id).status = "OPEN";
    expect(await code(() => update(p.id, { budgeted: true }))).toEqual([403, "HR_POSITION_CONFIG_ONLY"]);
    expect(await update(p.id, { budgeted: true }, "hana")).toMatchObject({ department: { id: ENG } });
  });

  it("a save that changes nothing writes nothing; a pending or closed one is locked", async () => {
    const { id } = await submitted();
    expect(await code(() => update(id, { title: "Other" }))).toEqual([409, "HR_POSITION_STATE"]);
    const d = await create();
    const audits = ctx.world.auditLog.length;
    await update(d.id);
    expect(ctx.world.auditLog).toHaveLength(audits);
    await act(d.id, "close");
    expect(await code(() => update(d.id, { title: "Other" }))).toEqual([409, "HR_POSITION_STATE"]);
  });

  it("the reporting line cannot loop, and the check locks every position", async () => {
    const a = await create();
    const b = await create({ reportsToId: a.id });
    const c = await create({ reportsToId: b.id });
    for (const under of [a, b, c]) expect(await code(() => update(a.id, { reportsToId: under.id }))).toEqual([409, "HR_POSITION_LOOP"]);
    ctx.raw.length = 0;
    expect(await update(c.id, { reportsToId: a.id })).toMatchObject({ reportsTo: { id: a.id, code: "POS-0001" } });
    expect(ctx.raw[0].sql).toBe("SELECT id FROM `HrPosition` ORDER BY id FOR UPDATE");
    await act(c.id, "close");
    expect(await code(() => update(b.id, { reportsToId: c.id }))).toEqual([422, "HR_POSITION_INVALID"]);
  });
});

describe("holders and vacancy", () => {
  it("one person holds one position; taking them out starts the vacancy today", async () => {
    const [a, b] = [await record(), await record()];
    expect(await hold(a.id, "asha")).toMatchObject({ holder: { id: "asha" }, vacant: false, vacantDays: null });
    expect(await code(() => hold(b.id, "asha"))).toEqual([409, "HR_POSITION_HOLDER_TAKEN"]);
    for (const bad of ["bot", "nobody"]) expect((await code(() => hold(b.id, bad)))[0]).toBe(422);
    expect(await hold(a.id, null)).toMatchObject({ holder: null, vacant: true, vacantDays: 0 });
    expect(await hold(b.id, "asha")).toMatchObject({ holder: { id: "asha" } });
  });

  it("a leaver's position is vacant from their last working day, without any hook", async () => {
    const p = await record({ holderId: "asha" });
    leave("asha", daysAgo(12));
    const view = await run(() => svc.getHrPosition(as("hal"), p.id));
    expect(view).toMatchObject({ holder: null, vacant: true, vacantDays: 12 });
    const states = async (state: string) => (await run(() => svc.listHrPositions(as("hal"), { state }))).items.map((i) => i.id);
    expect([await states("VACANT"), await states("FILLED")]).toEqual([[p.id], []]);
    // Taking the leaver off keeps their day.
    expect(await hold(p.id, null)).toMatchObject({ vacantDays: 12 });
  });

  it("a recorded position with nobody in it has no known age", async () => {
    expect(await record()).toMatchObject({ code: "POS-0001", status: "OPEN", vacant: true, vacantDays: null });
    expect(rules.hrVacancyOf({ status: "FROZEN", holderId: null, vacantSince: daysAgo(3) }, undefined)).toEqual({ vacant: false, since: null });
    expect(rules.hrDaysSince(daysAgo(-2), hrToday())).toBe(0);
  });
});

describe("freeze and close", () => {
  it("only a vacant one with no open requisition, and close only when nothing live reports to it", async () => {
    const p = await record({ holderId: "asha" });
    expect(await code(() => act(p.id, "freeze"))).toEqual([409, "HR_POSITION_IN_USE"]);
    expect(await code(() => act(p.id, "close"))).toEqual([409, "HR_POSITION_IN_USE"]);
    await hold(p.id, null);
    const r = await run(() => requisitions.createHrRequisition(as("hal"), { ...REQ, positionId: p.id }));
    expect(await run(() => svc.getHrPosition(as("hal"), p.id))).toMatchObject({ requisition: { code: "REQ-0001" }, can: { freeze: false, close: false, raiseRequisition: false } });
    expect(await code(() => act(p.id, "freeze"))).toEqual([409, "HR_POSITION_IN_USE"]);
    await run(() => requisitions.cancelHrRequisition(as("hal"), r.id));

    expect(await act(p.id, "freeze")).toMatchObject({ status: "FROZEN", vacant: false });
    expect(await code(() => hold(p.id, "asha"))).toEqual([409, "HR_POSITION_STATE"]);
    expect(await act(p.id, "unfreeze")).toMatchObject({ status: "OPEN", vacant: true });
    const under = await create({ reportsToId: p.id });
    expect(await code(() => act(p.id, "close"))).toEqual([409, "HR_POSITION_IN_USE"]);
    await act(under.id, "close");
    expect(await act(p.id, "close")).toMatchObject({ status: "CLOSED", can: { edit: false, close: false } });
    expect(await code(() => act(p.id, "unfreeze"))).toEqual([409, "HR_POSITION_STATE"]);
  });

  it("a leaver is cleared, so a reactivated account never lands in a frozen position", async () => {
    const p = await record({ holderId: "asha" });
    leave("asha", daysAgo(4));
    await act(p.id, "freeze");
    expect(row(p.id)).toMatchObject({ holderId: null, vacantSince: daysAgo(4) });
  });
});

describe("who reads what (D3)", () => {
  it("the approver, while asked and after, and the person who sent it read the position; nobody else does", async () => {
    const { id, approval } = await submitted();
    const read = (who: string) => run(() => svc.getHrPosition({ id: who, permissions: [] }, id));
    const nothing = { edit: false, editBudget: false, submit: false, assign: false, freeze: false, unfreeze: false, close: false, raiseRequisition: false };
    expect(await read("devi")).toMatchObject({ code: "POS-0001", reason: POS.reason, requisition: null, can: nothing, approval: { can: { decide: true, withdraw: false, reassign: false } } });
    // hal sent it, and has lost his HR keys since.
    expect(await read("hal")).toMatchObject({ requisition: null, can: nothing, approval: { can: { decide: false, withdraw: false } } });
    // A stranger, the later approver whose turn has not come, and an unknown id: the same answer.
    const unknown = await refused(() => svc.getHrPosition({ id: "devi", permissions: [] }, "nope"));
    for (const who of ["omar", "hana"]) expect(await refused(() => read(who)), who).toEqual(unknown);
    expect(unknown.slice(0, 2)).toEqual([404, "HR_POSITION_NOT_FOUND"]);

    await run(() => engine.decideHrApproval(as("devi"), approval.id, { stepId: approval.steps[0].id, decision: "APPROVE" }));
    expect(await read("devi")).toMatchObject({ approval: { can: { decide: false } } });
    expect(await read("hana")).toMatchObject({ approval: { can: { decide: true } } });
    // Once open and being hired for, its requisition stays with HR.
    await run(() => engine.decideHrApproval(as("hana"), approval.id, { stepId: approval.steps[1].id, decision: "APPROVE" }));
    await run(() => requisitions.createHrRequisition(as("hal"), { ...REQ, positionId: id }));
    expect((await read("devi")).requisition).toBeNull();
    expect((await run(() => svc.getHrPosition(as("hal"), id))).requisition).toMatchObject({ code: "REQ-0001" });
  });

  it("lists by state, department and text, a page at a time", async () => {
    await record({ holderId: "asha", title: "Lead" });
    await record({ departmentId: SALES });
    await create();
    const list = (query: object) => run(() => svc.listHrPositions(as("hal"), query));
    expect(await list({})).toMatchObject({ total: 3, page: 1, canManage: true, canConfigure: false });
    expect((await list({ departmentId: SALES })).items.map((i) => i.code)).toEqual(["POS-0002"]);
    expect((await list({ q: " lead " })).items.map((i) => i.code)).toEqual(["POS-0001"]);
    expect((await list({ q: "pos-0003" })).items.map((i) => i.status)).toEqual(["DRAFT"]);
    expect((await list({ page: "2" })).items).toEqual([]);
    for (const bad of [{ state: "X" }, { page: "0" }, { page: ["1"] }, { extra: "1" }]) await expect(list(bad)).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the chart holds every open position, filled or vacant, under the nearest open one above it", async () => {
    const top = await record({ title: "Head", holderId: "devi" });
    const frozen = await record({ reportsToId: top.id });
    await record({ title: "Engineer", reportsToId: frozen.id, holderId: "asha" });
    await record({ title: "Empty", reportsToId: top.id });
    await create({ title: "Draft" });
    await act(frozen.id, "freeze");
    leave("asha");
    const { items } = await run(() => svc.getHrPositionChart());
    expect(items.map((i) => [i.title, i.parentId, i.holder?.id ?? null])).toEqual([["Head", null, "devi"], ["Engineer", top.id, null], ["Empty", top.id, null]]);
    expect(Object.keys(items[0].holder!).sort()).toEqual(["avatarUrl", "id", "name"]);
    // A hand-made loop ends.
    row(top.id).status = "FROZEN";
    row(top.id).reportsToId = frozen.id;
    expect((await run(() => svc.getHrPositionChart())).items.map((i) => i.parentId)).toEqual([null, null]);
  });

  it("the summary counts approved, filled, vacant and pending per department, and the spans", async () => {
    await record({ holderId: "asha" });
    const empty = await record();
    row(empty.id).vacantSince = daysAgo(10);
    await record({ departmentId: SALES });
    await submitted();
    const s = await run(() => svc.getHrPositionSummary());
    expect(s.departments).toEqual([
      { id: ENG, name: "Engineering", parentId: null, approved: 2, filled: 1, vacant: 1, pending: 1 },
      { id: SALES, name: "Sales", parentId: null, approved: 1, filled: 0, vacant: 1, pending: 0 }
    ]);
    // Nine active people, one placed; ravi has one report and mira one.
    expect(s).toMatchObject({ approved: 3, filled: 1, vacant: 2, averageDaysVacant: 10, managerSpan: { average: 1, largest: 1 }, peopleWithoutPosition: 8 });
  });
});

describe("existing companies (D8)", () => {
  it("creates one filled position per person whose text matches live entries, and a second run adds nobody twice", async () => {
    addHrUser(ctx.world, { id: "p1", role: "EMPLOYEE", department: "Sales", designation: "Unknown title" });
    expect(await run(() => backfill.previewHrPositionBackfill())).toEqual({ ready: 2, unmatched: 8 });
    expect(await run(() => backfill.runHrPositionBackfill(as("hana")))).toEqual({ created: 2, remaining: 0 });
    expect(ctx.world.hrPosition.map((p) => [p.code, p.holderId, p.departmentId, p.title, p.status, p.employmentType])).toEqual([
      ["POS-0001", "asha", ENG, "Engineer", "OPEN", "FULL_TIME"],
      ["POS-0002", "ravi", ENG, "Engineer", "OPEN", "FULL_TIME"]
    ]);
    expect(await run(() => backfill.runHrPositionBackfill(as("hana")))).toEqual({ created: 0, remaining: 0 });
    ctx.world.hrDepartment[1].archivedAt = new Date();
    user("p1").designation = "Engineer";
    expect(await run(() => backfill.previewHrPositionBackfill())).toEqual({ ready: 0, unmatched: 8 });
  });

  it("takes 200 at a time and says how many are left", async () => {
    for (let i = 0; i < 203; i++) addHrUser(ctx.world, { id: `n${String(i).padStart(3, "0")}`, role: "EMPLOYEE", department: "Engineering", designation: "Engineer" });
    expect(await run(() => backfill.runHrPositionBackfill(as("hana")))).toEqual({ created: 200, remaining: 5 });
    expect(await run(() => backfill.runHrPositionBackfill(as("hana")))).toEqual({ created: 5, remaining: 0 });
    expect(new Set(ctx.world.hrPosition.map((p) => p.code)).size).toBe(205);
  });
});

describe("the headcount plan (D9)", () => {
  const save = (cells: unknown[], who = "hana") => run(() => plan.saveHrHeadcountPlan(as(who), { year: 2027, cells }));
  const cell = (quarter: number, approved: number | null, departmentId = ENG) => ({ departmentId, quarter, approved });

  it("saves the cells sent, clears a null one and leaves the others", async () => {
    await save([cell(1, 4), cell(2, 6)]);
    const view = await save([cell(2, null), cell(3, 0), cell(1, 9, SALES)]);
    expect(view).toMatchObject({ year: 2027, canEdit: true, rows: [{ departmentId: ENG, approved: [4, null, 0, null], people: 2, openings: 0 }, { departmentId: SALES, approved: [9, null, null, null], people: 0 }] });
    expect(ctx.world.auditLog.at(-1)).toMatchObject({ action: "hr.headcount_plan_updated", entityId: "2027", metadata: { counts: { cells: 3 } } });
    await save([cell(1, 4)]);
    expect(ctx.world.auditLog).toHaveLength(2);
    expect(await code(() => save([cell(1, 1), cell(1, 2)]))).toEqual([422, "HR_POSITION_INVALID"]);
    expect(await code(() => save([cell(1, 1, "nope")]))).toEqual([422, "HR_POSITION_INVALID"]);
  });

  it("counts the openings of pending and approved requisitions only", async () => {
    for (const [i, status] of ["DRAFT", "PENDING", "APPROVED", "REJECTED", "CANCELLED"].entries()) ctx.world.hrRequisition.push({ id: `r${i}`, code: `R${i}`, departmentId: ENG, openings: 10 ** i, status, openKey: null });
    const view = await run(() => plan.getHrHeadcountPlan(as("hal"), { year: "2027" }));
    expect(view).toMatchObject({ canEdit: false, rows: [{ openings: 110 }, { openings: 0 }] });
    await expect(run(() => plan.getHrHeadcountPlan(as("hal"), { year: "1999" }))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("leaves out an opening whose position is filled, and counts it again once the holder leaves", async () => {
    ctx.world.hrPosition.push({ id: "held", code: "POS-9", departmentId: ENG, status: "OPEN", holderId: "omar" }, { id: "free", code: "POS-8", departmentId: ENG, status: "OPEN", holderId: null });
    for (const positionId of ["held", "free", null]) ctx.world.hrRequisition.push({ id: `r-${positionId}`, code: `R-${positionId}`, departmentId: ENG, openings: 1, status: "APPROVED", positionId, openKey: positionId });
    const openings = async () => (await run(() => plan.getHrHeadcountPlan(as("hal"), { year: "2027" }))).rows[0].openings;
    expect(await openings()).toBe(2);
    leave("omar");
    expect(await openings()).toBe(3);
  });
});

describe("while the module is off, or lost in a downgrade (D1)", () => {
  it("every read stays open and says nothing can be done; every write is refused, except taking back a request", async () => {
    const { id } = await submitted();
    const p = await record();
    gate.positions = false;
    expect(await run(() => svc.listHrPositions(as("hana"), {}))).toMatchObject({ total: 2, canManage: false, canConfigure: false });
    expect(Object.values((await run(() => svc.getHrPosition(as("hana"), p.id))).can).some(Boolean)).toBe(false);
    await run(() => svc.getHrPositionSummary());
    expect((await run(() => svc.getHrPositionChart())).items).toHaveLength(1);
    expect(await run(() => plan.getHrHeadcountPlan(as("hana"), {}))).toMatchObject({ canEdit: false });
    const before = JSON.stringify(ctx.world);
    for (const write of [
      () => create(),
      () => record(),
      () => update(p.id, { title: "X" }),
      () => run(() => svc.submitHrPosition(as("hal"), p.id)),
      () => hold(p.id, "asha"),
      () => act(p.id, "freeze"),
      () => run(() => backfill.runHrPositionBackfill(as("hana"))),
      () => run(() => plan.saveHrHeadcountPlan(as("hana"), { year: 2027, cells: [{ departmentId: ENG, quarter: 1, approved: 1 }] }))
    ]) {
      expect(await code(write)).toEqual([403, "HRMS_MODULE_OFF"]);
    }
    expect(JSON.stringify(ctx.world)).toBe(before);
    expect(await run(() => svc.withdrawHrPosition(as("hal"), id))).toMatchObject({ status: "DRAFT", approval: { status: "WITHDRAWN" } });
    expect(await code(() => run(() => svc.withdrawHrPosition(as("hal"), id)))).toEqual([409, "HR_POSITION_STATE"]);
  });
});
