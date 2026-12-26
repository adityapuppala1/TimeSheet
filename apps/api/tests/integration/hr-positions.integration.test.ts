/**
 * Programme phase 2 against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database of tests/setup/global-setup.integration.ts.
 * Invented people only. What only a real database can prove: the migration re-runs cleanly; two codes never clash; one holder per
 * person, one open requisition per position, one request per submission; two decisions, or a decision and the time limit, end as one;
 * two edits cannot close a loop; two submissions cannot share the last planned opening; two back-fills place nobody twice.
 *
 * Each race holds the row the requests queue on, so they really overlap.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import mariadb from "mariadb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: true, hiring: true };
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...real, isHrmsModuleOn: vi.fn(async () => true), assertHrmsModuleEnabled: vi.fn(async () => status()), getHrmsStatus: vi.fn(async () => status()), getHrmsStatusCached: vi.fn(async () => status()) };
});
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/hr-approval-requests/notices.js", () => ({ noticeHrApproval: vi.fn(async () => undefined) }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const positions = await import("../../src/services/hr-positions/positions.service.js");
const backfill = await import("../../src/services/hr-positions/backfill.service.js");
const plan = await import("../../src/services/hr-positions/headcount-plan.service.js");
const requisitions = await import("../../src/services/hr-requisitions/requisitions.service.js");
const engine = await import("../../src/services/hr-approval-requests/approval-requests.service.js");
const org = await import("../../src/services/hr-organisation/organisation.service.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261226100000_hrms_positions/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);

let tenant: PrismaClient;
const accounts: string[] = [];
const who = { hr: "", requester: "", first: "", second: "", fallback: "" };
let departmentId = "";
let designationId = "";
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-positions-integration");
const actor = (id: string, permissions: string[] = []) => ({ id, permissions, ip: "127.0.0.1" });
const HR = () => actor(who.hr, ["hr:view", "hr:manage", "hr:config"]);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );

/** Runs `racing` while `lock` holds what they queue on, then lets them go. */
async function race<T>(lock: (tx: Prisma.TransactionClient) => Promise<unknown>, racing: (() => Promise<T>)[]) {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await lock(tx);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  await held;
  const outcomes = racing.map((fn) => settled(run(fn)));
  await pause(500);
  release();
  await done;
  return Promise.all(outcomes);
}
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const won = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
/** Every loser got one of these codes: never a 500. */
function lostWith(outcomes: Outcome[], ...codes: string[]) {
  for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ code: expect.stringMatching(new RegExp(`^(${codes.join("|")})$`)) });
}

async function addUser(tag: string, data: { department?: string; designation?: string; managerId?: string } = {}) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
  const { id } = await tenant.user.create({ data: { name: `Hiring ${tag} Test`, email: `hr-pos-${tag}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id, ...data }, select: { id: true } });
  accounts.push(id);
  return id;
}

const POS = () => ({ title: "Integration engineer", departmentId, designationId, gradeId: null, siteId: null, reportsToId: null as string | null, employmentType: "FULL_TIME", budgeted: false, targetDate: null, replacementForId: null, reason: "Invented" });
const REQ = () => ({ positionId: null as string | null, title: "Integration engineer", departmentId, siteId: null, openings: 1, employmentType: "FULL_TIME", reason: "NEW", replacesId: null, hireBy: "2099-02-15", experienceMin: 0, experienceMax: null, skills: ["Testing"], justification: "Invented", hiringManagerId: who.requester, recruiterId: null, description: "" });
const openPosition = (holderId: string | null = null, over: object = {}) => run(() => positions.recordHrPosition(HR(), { ...POS(), holderId, ...over }));
const draft = (over: object = {}) => run(() => requisitions.createHrRequisition(actor(who.requester), { ...REQ(), ...over }));
const submit = (id: string) => requisitions.submitHrRequisition(actor(who.requester), id);
const lockRow = (table: string, id: string) => (tx: Prisma.TransactionClient) => tx.$queryRawUnsafe(`SELECT * FROM \`${table}\` WHERE id = ? FOR UPDATE`, id);
const lockCounter = (scope: string) => (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT scope FROM \`HrCodeCounter\` WHERE scope = ${scope} FOR UPDATE`;
const stepsOf = (requestId: string) => tenant.hrApprovalStep.findMany({ where: { requestId }, orderBy: { sortOrder: "asc" } });
const counter = async (scope: string) => (await tenant.hrCodeCounter.findUniqueOrThrow({ where: { scope } })).nextNumber;

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  for (const key of ["hr", "requester", "first", "second", "fallback"] as const) who[key] = await addUser(key);
  // Their direct report, so the requester may raise requisitions.
  await addUser("report", { managerId: who.requester });
  departmentId = (await run(() => org.saveHrDepartment(HR(), null, { name: `Hiring ${RUN}`, code: "HIRE", parentId: null, headId: null, costCentre: null }))).id;
  designationId = (await run(() => org.saveHrDesignation(HR(), null, { name: `Hiring engineer ${RUN}`, gradeId: null, jobFamily: null }))).id;
  const step = (personId: string) => ({ approver: "PERSON", personId, condition: "ALWAYS", escalateAfterDays: 2 });
  for (const kind of ["REQUISITION", "POSITION"]) await tenant.hrApprovalChain.upsert({ where: { kind }, create: { kind, steps: [step(who.first), step(who.second)], fallbackId: who.fallback, updatedById: who.hr }, update: { steps: [step(who.first), step(who.second)], fallbackId: who.fallback, updatedById: who.hr } });
});

afterAll(async () => {
  if (!tenant) return;
  await tenant.hrApprovalStep.deleteMany({});
  await tenant.hrApprovalRequest.deleteMany({});
  await tenant.hrRequisition.deleteMany({});
  await tenant.hrPosition.deleteMany({});
  await tenant.hrHeadcountPlan.deleteMany({});
  await tenant.hrApprovalChain.deleteMany({});
  await tenant.hrOrgText.deleteMany({ where: { targetId: { in: [departmentId, designationId] } } });
  await tenant.hrDepartment.deleteMany({ where: { id: departmentId } });
  await tenant.hrDesignation.deleteMany({ where: { id: designationId } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: accounts } } });
  await tenant.user.deleteMany({ where: { managerId: { in: accounts } } });
  await tenant.user.deleteMany({ where: { id: { in: accounts } } });
  await tenant.$disconnect();
});

describe("the migration", () => {
  it("runs again, whole, over its own output: no change, and no counter reset", async () => {
    await openPosition();
    const next = await counter("POSITION");
    expect(next).toBeGreaterThan(1);
    const counters = await tenant.hrCodeCounter.count();
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const shape = async () =>
        JSON.stringify(
          await conn.query(
            `SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
             AND LOWER(TABLE_NAME) IN ('hrcodecounter','hrposition','hrheadcountplan','hrrequisition','hrapprovalrequest','hrapprovalstep','hrmssettings') ORDER BY 1, ORDINAL_POSITION`
          )
        );
      const before = await shape();
      for (const column of ["openKey", "holderId", "overBudgetRule", "nextNumber"]) expect(before).toContain(`"${column}"`);
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
    expect([await counter("POSITION"), await tenant.hrCodeCounter.count()]).toEqual([next, counters]);
  });
});

describe("codes and holders", () => {
  it("creates at once get different codes, and a refused one gives its number back", async () => {
    const start = await counter("POSITION");
    const outcomes = await race(lockCounter("POSITION"), Array.from({ length: 4 }, () => () => positions.createHrPosition(HR(), POS())));
    lostWith(outcomes, "HR_REQUEST_BUSY");
    const codes = outcomes.flatMap((o) => (o.ok ? [o.value.code] : []));
    expect(codes.length).toBeGreaterThan(0);
    expect(new Set(codes).size).toBe(codes.length);
    expect(await counter("POSITION")).toBe(start + codes.length);

    const taken = await addUser("taken");
    await openPosition(taken);
    const before = await counter("POSITION");
    await expect(openPosition(taken)).rejects.toMatchObject({ statusCode: 409, code: "HR_POSITION_HOLDER_TAKEN" });
    expect(await counter("POSITION")).toBe(before);
  });

  it("one person put into two positions at once holds one", async () => {
    const person = await addUser("holder");
    const [a, b] = [await openPosition(), await openPosition()];
    const outcomes = await race(lockRow("User", person), [a, b].map((p) => () => positions.setHrPositionHolder(HR(), p.id, { holderId: person })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_POSITION_HOLDER_TAKEN", "HR_REQUEST_BUSY");
    expect(await tenant.hrPosition.count({ where: { holderId: person } })).toBe(1);
  });

  it("two edits at once cannot close a loop", async () => {
    const [a, b] = [await openPosition(), await openPosition()];
    const under = (id: string, reportsToId: string) => () => positions.updateHrPosition(HR(), id, { ...POS(), reportsToId });
    const outcomes = await race((tx) => tx.$queryRaw`SELECT id FROM \`HrPosition\` ORDER BY id FOR UPDATE`, [under(a.id, b.id), under(b.id, a.id)]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_POSITION_LOOP", "HR_REQUEST_BUSY");
    expect(await tenant.hrPosition.count({ where: { id: { in: [a.id, b.id] }, reportsToId: { not: null } } })).toBe(1);
  });
});

describe("requisitions", () => {
  it("a position gets one requisition, however many are raised at once", async () => {
    const p = await openPosition();
    const outcomes = await race(lockRow("HrPosition", p.id), [1, 2, 3].map(() => () => requisitions.createHrRequisition(HR(), { ...REQ(), positionId: p.id })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_POSITION_NOT_AVAILABLE", "HR_REQUEST_BUSY");
    expect(await tenant.hrRequisition.count({ where: { openKey: p.id } })).toBe(1);
  });

  it("a double submission opens one request", async () => {
    const { id } = await draft();
    const outcomes = await race(lockRow("HrRequisition", id), [() => submit(id), () => submit(id)]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_REQUISITION_STATE", "HR_REQUEST_BUSY");
    expect(await tenant.hrApprovalRequest.count({ where: { subjectId: id } })).toBe(1);
  });

  it("two submissions at once cannot both take the last planned opening", async () => {
    await run(() => plan.saveHrHeadcountPlan(HR(), { year: 2099, cells: [{ departmentId, quarter: 3, approved: 1 }] }));
    const [a, b] = [await draft({ hireBy: "2099-08-01" }), await draft({ hireBy: "2099-08-01" })];
    // What the other tests left pending counts too, so start from none.
    await tenant.hrRequisition.updateMany({ where: { departmentId, id: { notIn: [a.id, b.id] } }, data: { status: "CANCELLED", openKey: null } });
    const outcomes = await race(lockRow("HrDepartment", departmentId), [() => submit(a.id), () => submit(b.id)]);
    expect(won(outcomes)).toBe(2);
    const rows = await tenant.hrRequisition.findMany({ where: { id: { in: [a.id, b.id] } }, select: { inBudget: true } });
    expect(rows.map((r) => r.inBudget).sort()).toEqual([false, true]);
  });

  it("freezing a position and raising a requisition for it at once: one of them is refused", async () => {
    const p = await openPosition();
    const outcomes = await race<unknown>(lockRow("HrPosition", p.id), [() => positions.actOnHrPosition(HR(), p.id, "freeze"), () => requisitions.createHrRequisition(HR(), { ...REQ(), positionId: p.id })]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_POSITION_IN_USE", "HR_POSITION_NOT_AVAILABLE", "HR_REQUEST_BUSY");
    const [{ status }, open] = [await tenant.hrPosition.findUniqueOrThrow({ where: { id: p.id } }), await tenant.hrRequisition.count({ where: { openKey: p.id } })];
    expect([["FROZEN", 0], ["OPEN", 1]]).toContainEqual([status, open]);
  });
});

describe("approval requests", () => {
  async function submitted() {
    const { id } = await draft();
    const view = await run(() => submit(id));
    return { id, requestId: view.approval!.id, stepId: view.approval!.steps[0].id };
  }
  const audits = (requestId: string) => tenant.auditLog.findMany({ where: { entityId: requestId, action: { startsWith: "hr.approval_" } }, orderBy: { createdAt: "asc" }, select: { action: true } });

  it("two decisions at once: one counts, the other is told it moved on", async () => {
    const { id, requestId, stepId } = await submitted();
    const decide = (decision: string) => () => engine.decideHrApproval(actor(who.first), requestId, { stepId, decision, note: "Invented" });
    const outcomes = await race(lockRow("HrApprovalRequest", requestId), [decide("APPROVE"), decide("REJECT")]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_APPROVAL_CHANGED", "HR_REQUEST_BUSY");
    const [step] = await stepsOf(requestId);
    const { status } = await tenant.hrRequisition.findUniqueOrThrow({ where: { id } });
    expect([step.status, status]).toEqual(step.status === "APPROVED" ? ["APPROVED", "PENDING"] : ["REJECTED", "REJECTED"]);
    expect(await audits(requestId)).toHaveLength(2);
  });

  it("a decision and two time-limit sweeps at once: the step is decided or moved, never both", async () => {
    for (let round = 0; round < 4; round++) {
      const { requestId, stepId } = await submitted();
      const late = new Date(Date.now() + 3 * 86_400_000);
      const outcomes = await race<unknown>(lockRow("HrApprovalRequest", requestId), [
        () => engine.escalateHrApprovals(late),
        () => engine.decideHrApproval(actor(who.first), requestId, { stepId, decision: "APPROVE" }),
        () => engine.escalateHrApprovals(late)
      ]);
      const decided = outcomes[1];
      lostWith([decided], "HR_APPROVAL_CHANGED", "HR_REQUEST_BUSY");
      const [step, next] = await stepsOf(requestId);
      const moves = (await audits(requestId)).filter((a) => a.action === "hr.approval_escalated").length;
      expect([step.personId, step.movedFromId, step.status, next.status, moves], `round ${round}`).toEqual(
        decided.ok ? [who.first, null, "APPROVED", "PENDING", 0] : [who.fallback, who.first, "PENDING", "WAITING", 1]
      );
      // Out of the next round's sweep.
      await tenant.hrApprovalStep.updateMany({ where: { requestId, status: "PENDING" }, data: { dueAt: null } });
    }
  });

  it("a withdrawal and a decision at once leave the request and its requisition agreeing", async () => {
    const { id, requestId, stepId } = await submitted();
    const outcomes = await race<unknown>(lockRow("HrRequisition", id), [
      () => requisitions.withdrawHrRequisition(actor(who.requester), id),
      () => engine.decideHrApproval(actor(who.first), requestId, { stepId, decision: "REJECT", note: "Invented" })
    ]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_APPROVAL_CHANGED", "HR_REQUISITION_STATE", "HR_REQUEST_BUSY");
    const [{ status }, request] = [await tenant.hrRequisition.findUniqueOrThrow({ where: { id } }), await tenant.hrApprovalRequest.findUniqueOrThrow({ where: { id: requestId } })];
    expect([["DRAFT", "WITHDRAWN"], ["REJECTED", "REJECTED"]]).toContainEqual([status, request.status]);
    expect([request.openKey, (await stepsOf(requestId)).filter((s) => s.status === "PENDING").length]).toEqual([null, 0]);
  });
});

describe("the back-fill", () => {
  it("two runs at once place everyone once", async () => {
    const people = [];
    for (let i = 0; i < 5; i++) people.push(await addUser(`fill-${i}`, { department: ` hiring  ${RUN}`, designation: `HIRING engineer ${RUN}` }));
    const outcomes = await race(lockCounter("POSITION"), [() => backfill.runHrPositionBackfill(HR()), () => backfill.runHrPositionBackfill(HR())]);
    for (const o of outcomes) if (!o.ok) throw o.error;
    expect(outcomes.flatMap((o) => (o.ok ? [o.value.created] : [])).sort()).toEqual([0, 5]);
    const made = await tenant.hrPosition.findMany({ where: { holderId: { in: people } }, select: { code: true, departmentId: true } });
    expect([made.length, new Set(made.map((m) => m.code)).size, made.every((m) => m.departmentId === departmentId)]).toEqual([5, 5, true]);
  });
});
