/**
 * Programme phase 8 against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database of tests/setup/global-setup.integration.ts.
 * Invented people only. What only a real database can prove: the migration re-runs cleanly, also over a checklist somebody edited; the ten
 * races of the plan end in one result each; an exit runs from acceptance to paid; nobody reads pay without the right; and no amount or note
 * reaches an audit row, a notice, a log line or an error.
 *
 * Each race holds the row the requests queue on, so they really overlap (hr-positions.integration.test.ts).
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import { HR_DEFAULT_EXIT_SETTINGS, HR_DEFAULT_PAY_SETTINGS, type HrPay } from "@timesheet/shared";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHrKeyRing } from "../../src/config/hr-key-ring.js";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const all = () => ({ core: true, documents: true, onboarding: true, offboarding: true, payroll: true, positions: true, hiring: true, performance: true, helpdesk: true, expenses: true, assets: true, pay: true });
  const status = () => ({ entitled: all(), enabled: all(), documentStorageMb: 10_000 });
  return {
    ...(await importOriginal<object>()),
    isHrmsModuleOn: async () => true,
    assertHrmsModuleEnabled: async () => status(),
    getHrmsStatus: async () => status(),
    getHrmsStatusCached: async () => status()
  };
});
/** The dev box sends REAL email: nothing here may reach a mailer. */
const notices = vi.hoisted(() => [] as Array<{ userId: string; category: string; title: string; body: string; link: string }>);
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (notice: (typeof notices)[number]) => {
    notices.push(notice);
  },
  dispatchTransactional: async () => ({ ok: true, status: "SENT" }),
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
await import("../../src/services/hr-change/handlers/index.js");
const { approveHrChangeRequest, getHrChangeRequestView } = await import("../../src/services/hr-change/hr-change.service.js");
const { acceptExit, handOffExitFnf, recordResignation } = await import("../../src/services/hr-offboarding/exit.service.js");
const { requestFnfSignoff, requestLastDayChange } = await import("../../src/services/hr-offboarding/exit-handlers.js");
const clearance = await import("../../src/services/hr-exit-work/clearance.js");
const { setExitSettlementPaid } = await import("../../src/services/hr-exit-work/settlement.js");
const { applyExitHandover, saveExitHandover } = await import("../../src/services/hr-exit-work/handover.js");
const { getExitHandover } = await import("../../src/services/hr-exit-work/handover-view.js");
const { getExitWork, listExitWork } = await import("../../src/services/hr-exit-work/work-view.js");
const { alertSettlements, askClearanceAreas } = await import("../../src/services/hr-exit-work/ticks.js");
const { saveHrExitSettings } = await import("../../src/services/hr-exit-work/settings.js");
const { saveHrPaySettings } = await import("../../src/services/hr-pay/settings.js");
const person = await import("../../src/services/hr-pay/person.js");
const rounds = await import("../../src/services/hr-pay/rounds.js");
const { savePayLine, savePayLines } = await import("../../src/services/hr-pay/round-lines.js");
const { getPayRound, listPayLines, listPayRounds } = await import("../../src/services/hr-pay/round-view.js");
const { listPayPeople } = await import("../../src/services/hr-pay/people.js");
const { payDaysOf } = await import("../../src/services/hr-pay/export-columns.js");
const { tellStartedPay } = await import("../../src/services/hr-pay/started.js");
const { getMyLeaving } = await import("../../src/services/hr-exit-work/my-leaving.js");
const { getExitNumbers } = await import("../../src/services/hr-exit-work/numbers.js");
const { getHrInterviewOfferSettings } = await import("../../src/services/hr-interviews/settings.js");
const { sealHrText } = await import("../../src/services/hr-support/seal.js");
const { loadPayFile } = await import("../../src/services/hr-pay/load.js");
const { applyPayRound } = await import("../../src/services/hr-pay/apply-round.js");
const { addPayRecord, lockPayPerson } = await import("../../src/services/hr-pay/records.js");
const { hrSubjectTransaction, lockProfileSubject } = await import("../../src/services/hr-profile/profile.service.js");
const { hrOrgBusy } = await import("../../src/services/hr-organisation/org-shared.js");
const { sealHrLetter, sealHrPay } = await import("../../src/services/hr-offers/secrets.js");
const { buildHrSubjectExport } = await import("../../src/services/hr-export/export.service.js");
const { eraseHrSubjectTx, planHrErase } = await import("../../src/services/hr-retention/anonymiser.js");
const { HR_CIPHER_COLUMNS, rekeyHrData } = await import("../../src/services/hr-rekey.service.js");
const { hrToday } = await import("../../src/services/hr-positions/position-shared.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20270101100000_hrms_exits_pay/migration.sql", import.meta.url));
const EXIT_TEMPLATE = "5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31";
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const day = (n: number) => new Date(hrToday().getTime() + n * 86_400_000).toISOString().slice(0, 10);
const PEOPLE = ["hr", "checker", "second", "boss", "manager", "former", "it", "named", "admin", "outsider", "taker", "leaver", "mover", "handover", "due", "ann", "ben", "cid", "dot", "eve", "gone", "joiner"] as const;
type Who = (typeof PEOPLE)[number];
const who = Object.fromEntries(PEOPLE.map((p) => [p, ""])) as Record<Who, string>;
const ROLE: Partial<Record<Who, string>> = { hr: "HR_ADMIN", checker: "HR_ADMIN", second: "HR_ADMIN", boss: "SUPER_ADMIN", admin: "ADMIN" };
/** What the role really holds in the database, so the migration's grants are tested too. */
const keys = new Map<string, string[]>();
const as = (p: Who, extra: string[] = []) => ({ id: who[p], role: ROLE[p] ?? "EMPLOYEE", permissions: [...(keys.get(ROLE[p] ?? "") ?? []), ...extra], ip: "127.0.0.1" });
const named = () => as("named", ["hr:view"]);

/** Never to be seen in an audit row, a notice, a log line or an error. */
const SECRET = "Quartz-note";
const AMOUNTS = [7_310_419, 7_310_427, 7_310_431, 7_310_443, 7_310_451];
const PAY = (amount: number): HrPay => ({ currency: "INR", lines: [{ label: "Basic pay", amount, basic: true }] });

let tenant: PrismaClient;
const errors: string[] = [];
const printed: string[] = [];
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-exits-pay-integration");
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const settled = (p: Promise<unknown>): Promise<Outcome> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => {
      errors.push(`${String(error)} ${JSON.stringify(error)}`);
      return { ok: false as const, error };
    }
  );
/** The code of a refusal, or null when it was not refused. */
const refusal = async (fn: () => Promise<unknown>) => {
  const outcome = await settled(run(fn));
  return outcome.ok ? null : ((outcome.error as { code?: string }).code ?? String(outcome.error));
};
/** Runs `racing` while a lock holds the row they queue on, then lets them go. */
async function race(table: string, id: string, racing: (() => Promise<unknown>)[]): Promise<Outcome[]> {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe(`SELECT * FROM \`${table}\` WHERE id = ? FOR UPDATE`, id);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  await held;
  const outcomes = racing.map((fn) => settled(run(fn)));
  await new Promise((resolve) => setTimeout(resolve, 500));
  release();
  await done;
  return Promise.all(outcomes);
}
const won = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
/** Every loser got one of these codes: never a 500. */
function lostWith(outcomes: Outcome[], ...codes: string[]) {
  for (const o of outcomes) if (!o.ok) expect([...codes, "HR_REQUEST_BUSY", "HR_ORG_BUSY"]).toContain((o.error as { code?: string }).code ?? String(o.error));
}
/** What runs behind an answer. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 400));

const TABLES = ["hrPayRoundLine", "hrPayRound", "hrPayRecord", "hrPayPerson", "hrPaySettings", "hrExitHandover", "hrExitClearance", "hrExitSettings", "hrChangeRequest", "hrOfferVersion", "hrOffer"] as const;
async function clear() {
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      printed.push(parts.map(String).join(" "));
    });
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  await clear();
  for (const p of PEOPLE) {
    const name = ROLE[p] ?? "EMPLOYEE";
    const role = await tenant.role.findUniqueOrThrow({ where: { name }, select: { id: true, permissions: { select: { permission: { select: { key: true } } } } } });
    if (ROLE[p]) keys.set(name, role.permissions.map((r) => r.permission.key));
    const data = { name: `Exit ${p} ${RUN}`, email: `hr-exit-${p}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE" as const, roleId: role.id, joinDate: new Date("2020-01-01") };
    who[p] = (await tenant.user.create({ data, select: { id: true } })).id;
  }
  await tenant.user.updateMany({ where: { id: { in: [who.leaver, who.mover, who.handover, who.due, who.ann, who.ben] } }, data: { managerId: who.manager } });
  const areas = HR_DEFAULT_EXIT_SETTINGS.areas.map((a) => (a.area === "IT" ? { ...a, ownerIds: [who.it] } : a));
  await run(() => saveHrExitSettings(as("hr"), { ...HR_DEFAULT_EXIT_SETTINGS, areas, clearanceOn: true }));
  await run(() => saveHrPaySettings(as("boss"), { ...HR_DEFAULT_PAY_SETTINGS, staffIds: [who.named], managersSeePay: true }));
});
afterAll(async () => {
  if (!tenant) return;
  await quiet();
  await clear();
  const ids = Object.values(who);
  await tenant.hrExit.deleteMany({ where: { userId: { in: ids } } });
  await tenant.hrPreJoiner.deleteMany({ where: { userId: { in: ids } } });
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: ids } } });
  await tenant.ticket.deleteMany({ where: { reporterId: { in: ids } } });
  await tenant.project.deleteMany({ where: { code: `EX${RUN}`.slice(0, 20) } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: ids } } });
  await tenant.user.updateMany({ where: { id: { in: ids } }, data: { managerId: null } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await tenant.$disconnect();
});
beforeEach(() => {
  notices.length = 0;
});

/** The second person's click. */
const approve = async (kind: string, subject: { subjectUserId?: string; field?: string }, by: Who = "checker") => {
  const { id, payloadHash } = await tenant.hrChangeRequest.findFirstOrThrow({ where: { kind: kind as never, status: "PENDING", ...subject }, select: { id: true, payloadHash: true } });
  return () => approveHrChangeRequest(as(by), id, { payloadHash, note: kind.startsWith("PAY_") ? SECRET : "Agreed" });
};
async function accepted(p: Who, last = day(20)) {
  const { id } = await run(() => recordResignation(as("hr"), who[p], { submittedOn: day(0), proposedLastDay: last, reason: "" }));
  // No notice rule here, so the acceptance is about this day only.
  await tenant.hrExit.update({ where: { id }, data: { policyLastDay: null } });
  await run(() => acceptExit(as("hr"), id, { lastWorkingDate: last, withoutManager: true, rehireEligible: null }));
  await vi.waitFor(async () => expect(await tenant.hrExitClearance.count({ where: { exitId: id } })).toBe(4), { timeout: 5_000 });
  return id;
}
const exitRow = (id: string) => tenant.hrExit.findUniqueOrThrow({ where: { id } });
const areaRow = (exitId: string, area: string) => tenant.hrExitClearance.findUniqueOrThrow({ where: { exitId_area: { exitId, area } } });
const live = (p: Who) => tenant.hrPayRecord.findMany({ where: { userId: who[p], liveKey: { not: null } }, orderBy: { effectiveFrom: "asc" } });
const payVersion = async (p: Who) => (await tenant.hrPayPerson.findUnique({ where: { id: who[p] } }))?.version ?? 0;
const change = async (p: Who, amount: number, from = day(0), over: object = {}) => ({ seen: await payVersion(p), effectiveFrom: from, pay: PAY(amount), reason: "MARKET", note: SECRET, fromOffer: false, ...over });
/** A first record, through both people. */
async function paid(p: Who, amount: number, from = day(-30)) {
  const body = await change(p, amount, from);
  await run(() => person.askPayChange(as("hr"), who[p], body));
  await run(await approve("PAY_RECORD", { subjectUserId: who[p] }));
}

/* ---------- The migration ---------- */

describe("the migration", () => {
  it("runs again, whole, over its own output; an exit checklist somebody edited stays as it is", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const tasks = () => tenant.hrChecklistTemplateTask.findMany({ where: { templateId: EXIT_TEMPLATE }, orderBy: { id: "asc" }, select: { id: true, action: true } });
    const template = (data: object) => tenant.hrChecklistTemplate.update({ where: { id: EXIT_TEMPLATE }, data });
    const without = () => tenant.hrChecklistTemplateTask.updateMany({ where: { templateId: EXIT_TEMPLATE, action: { in: ["HANDOVER", "EXIT_LETTERS"] } }, data: { action: null } });
    try {
      const shape = async () => {
        const columns = await conn.query("SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1, ORDINAL_POSITION");
        const indexes = await conn.query("SELECT LOWER(TABLE_NAME) AS t, INDEX_NAME, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) LIKE 'hr%' ORDER BY 1, 2, SEQ_IN_INDEX");
        return JSON.stringify([columns, indexes, await tasks(), await tenant.permission.count(), await tenant.rolePermission.count()]);
      };
      const before = await shape();
      for (const part of ["clearanceRules", "settlementVersion", "hrpayroundline", "EXIT_LETTERS", "HANDOVER"]) expect(before).toContain(part);
      expect((await tenant.hrChecklistTemplate.findUniqueOrThrow({ where: { id: EXIT_TEMPLATE } })).version).toBe(3);
      await conn.query(sql);
      expect(await shape()).toBe(before);
      // As phase 5 left it, and never touched: the two actions arrive.
      await without();
      await template({ version: 2, createdById: null, updatedById: null });
      await conn.query(sql);
      expect(await shape()).toBe(before);
      // Edited by somebody: their list stays theirs.
      await without();
      await template({ version: 2, updatedById: who.hr });
      const edited = await shape();
      await conn.query(sql);
      expect(await shape()).toBe(edited);
      expect(edited).not.toContain("EXIT_LETTERS");
    } finally {
      await template({ version: 2, updatedById: null });
      await conn.query(sql);
      await conn.end();
    }
  });
});

/* ---------- Exits ---------- */

describe("an exit, from the acceptance to paid", () => {
  let exitId = "";
  it("race 2: clearance started by the acceptance, the worker and a click: one set of rows", async () => {
    exitId = await accepted("leaver");
    await tenant.hrExitClearance.deleteMany({ where: { exitId } });
    await tenant.hrExit.update({ where: { id: exitId }, data: { clearanceRules: Prisma.DbNull } });
    const seen = (await exitRow(exitId)).settlementVersion;
    const outcomes = await race("HrExit", exitId, [() => clearance.ensureExitClearance(exitId), () => clearance.ensureExitClearance(exitId), () => clearance.startExitClearance(as("hr"), exitId, { seen })]);
    lostWith(outcomes, "HR_EXIT_STATE");
    expect((await tenant.hrExitClearance.findMany({ where: { exitId }, select: { area: true } })).map((r) => r.area).sort()).toEqual(["ADMIN", "FINANCE", "IT", "MANAGER"]);
  });

  it("the date is the rule's; each reader gets their part, everybody else and the leaver the 404", async () => {
    const row = await exitRow(exitId);
    expect([row.fnfDays, row.fnfDayKind, row.fnfDueOn !== null && row.fnfDueOn > row.lastWorkingDate!]).toEqual([2, "WORKING", true]);
    const areas = async (actor: ReturnType<typeof as>) => (await run(() => getExitWork(actor, exitId))).areas.map((a) => a.area);
    expect(await areas(as("hr"))).toEqual(["MANAGER", "IT", "FINANCE", "ADMIN"]);
    expect(await areas(as("manager"))).toEqual(["MANAGER"]);
    // Twenty days before the last one IT was not asked yet, and does not learn that somebody leaves.
    expect(await refusal(() => getExitWork(as("it"), exitId))).toBe("HR_EXIT_NOT_FOUND");
    expect((await run(() => listExitWork(as("it"), {}))).total).toBe(0);
    notices.length = 0;
    await run(() => clearance.remindExitArea(as("hr"), exitId, "IT", { seen: 1 }));
    await vi.waitFor(() => expect(notices.map((n) => n.userId)).toEqual([who.it]));
    expect(await areas(as("it"))).toEqual(["IT"]);
    await tenant.user.update({ where: { id: who.leaver }, data: { employeeCode: `EC${RUN}` } });
    const it = await run(() => getExitWork(as("it"), exitId));
    expect([it.settlement, it.handover, it.letters, it.employeeCode, it.managerName, it.equipmentReturned]).toEqual([null, null, null, null, null, []]);
    const manager = await run(() => getExitWork(as("manager"), exitId));
    expect([manager.employeeCode, manager.managerName, manager.equipmentReturned]).toEqual([`EC${RUN}`, `Exit manager ${RUN}`, null]);
    const numbers = await run(() => getExitNumbers(as("hr"), {}));
    const month = day(0).slice(0, 7);
    expect([numbers.today, numbers.now.lastDayThisMonth]).toEqual([day(0), day(20).slice(0, 7) === month ? 1 : 0]);
    expect([numbers.nearest.settlementDue, numbers.nearest.settlementOverdue, numbers.nearest.clearanceLate].map((n) => n !== null)).toEqual([numbers.now.settlementDueIn7Days > 0, numbers.now.settlementOverdue > 0, numbers.now.clearanceLate > 0]);
    for (const p of ["leaver", "outsider", "admin", "former"] as const) expect([p, await refusal(() => getExitWork(as(p), exitId))]).toEqual([p, "HR_EXIT_NOT_FOUND"]);
    // The person's own question has an answer, also for somebody who stays.
    expect([(await run(() => getMyLeaving(as("leaver"))))?.exitId, await run(() => getMyLeaving(as("outsider")))]).toEqual([exitId, null]);
    expect(await refusal(() => getExitWork(as("hr"), randomUUID()))).toBe("HR_EXIT_NOT_FOUND");
    const list = await run(() => listExitWork(as("it"), {}));
    expect([list.mine, list.items.map((i) => i.exitId)]).toEqual([1, [exitId]]);
    expect((await run(() => listExitWork(as("outsider"), { filter: "OPEN" }))).total).toBe(0);
  });

  it("what was done shortly after midnight was done that day, whatever the day is in UTC", async () => {
    const { id: runId } = await tenant.hrChecklistRun.findFirstOrThrow({ where: { kind: "OFFBOARDING", subjectUserId: who.leaver }, select: { id: true } });
    const task = await tenant.hrChecklistTask.findFirstOrThrow({ where: { runId, ownerRole: "IT", action: { not: "CLEARANCE" } } });
    const today = new Date();
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 30);
    await tenant.hrChecklistTask.update({ where: { id: task.id }, data: { status: "DONE", doneAt: at } });
    const { id: rowId } = await areaRow(exitId, "FINANCE");
    await tenant.hrExitClearance.update({ where: { id: rowId }, data: { clearedAt: at } });
    const work = await run(() => getExitWork(as("hr"), exitId));
    const done = work.areas.find((a) => a.area === "IT")!.done.find((i) => i.id === task.id)!;
    expect(done.detail).toMatch(new RegExp(`^Done ${Number(day(0).slice(8))} `));
    expect(work.areas.find((a) => a.area === "FINANCE")!.clearedAt).toBe(day(0));
    await tenant.hrChecklistTask.update({ where: { id: task.id }, data: { status: task.status, doneAt: task.doneAt } });
    await tenant.hrExitClearance.update({ where: { id: rowId }, data: { clearedAt: null } });
  });

  it("numbers: the first late clearance and the first settlement by name and day", async () => {
    const before = await exitRow(exitId);
    await tenant.hrExit.update({ where: { id: exitId }, data: { lastWorkingDate: new Date(day(-3)), fnfDueOn: new Date(day(1)) } });
    const soon = await run(() => getExitNumbers(as("hr"), {}));
    expect(soon.nearest).toEqual({ settlementDue: { exitId, person: expect.objectContaining({ id: who.leaver }), day: day(1) }, settlementOverdue: null, clearanceLate: { exitId, person: expect.objectContaining({ id: who.leaver }), day: day(-3) } });
    await tenant.hrExit.update({ where: { id: exitId }, data: { fnfDueOn: new Date(day(-1)) } });
    expect((await run(() => getExitNumbers(as("hr"), {}))).nearest.settlementOverdue?.day).toBe(day(-1));
    // Never the reader's own.
    expect((await run(() => getExitNumbers({ ...as("hr"), id: who.leaver }, {}))).nearest).toEqual({ settlementDue: null, settlementOverdue: null, clearanceLate: null });
    await tenant.hrExit.update({ where: { id: exitId }, data: { lastWorkingDate: before.lastWorkingDate, fnfDueOn: before.fnfDueOn } });
  });

  it("race 1: two sign one area, then signing against reopening: one result, the other hears it changed", async () => {
    const twice = await race("HrExit", exitId, [() => clearance.clearExitArea(as("it"), exitId, "IT", { seen: 1, note: "Checked" }), () => clearance.clearExitArea(as("hr"), exitId, "IT", { seen: 1, note: SECRET })]);
    expect(won(twice)).toBe(1);
    lostWith(twice, "HR_EXIT_CHANGED");
    expect((await areaRow(exitId, "IT")).version).toBe(2);
    const back = await race("HrExit", exitId, [() => clearance.reopenExitArea(as("hr"), exitId, "IT", { seen: 2, note: SECRET }), () => clearance.clearExitArea(as("it"), exitId, "IT", { seen: 2, note: "Checked" })]);
    expect(back[0].ok).toBe(true);
    lostWith(back, "HR_EXIT_CHANGED", "HR_EXIT_STATE");
    expect(await areaRow(exitId, "IT")).toMatchObject({ state: "OPEN", version: 3 });
    expect(await refusal(() => clearance.clearExitArea(as("manager"), exitId, "IT", { seen: 3, note: "" }))).toBe("HR_EXIT_NOT_FOUND");
  });

  it("every area signed, handed off, signed off by a second person, paid once", async () => {
    for (const [area, by] of [["IT", "it"], ["MANAGER", "manager"], ["FINANCE", "hr"], ["ADMIN", "hr"]] as const) {
      const { version } = await areaRow(exitId, area);
      await run(() => clearance.clearExitArea(as(by), exitId, area, { seen: version, note: SECRET }));
    }
    const { settlementVersion: seen } = await exitRow(exitId);
    expect(await refusal(() => setExitSettlementPaid(as("hr"), exitId, { seen, paidOn: day(0) }))).toBe("HR_EXIT_SETTLEMENT_STATE");
    await run(() => handOffExitFnf(as("hr"), exitId));
    await run(() => requestFnfSignoff(as("hr"), exitId, { reason: "Agreed" }));
    expect(await refusal(await approve("FNF_SIGNOFF", { subjectUserId: who.leaver }, "hr"))).not.toBeNull();
    await run(await approve("FNF_SIGNOFF", { subjectUserId: who.leaver }));
    const { version } = await areaRow(exitId, "IT");
    expect(await refusal(() => clearance.reopenExitArea(as("hr"), exitId, "IT", { seen: version, note: "Late" }))).toBe("HR_EXIT_SETTLEMENT_STATE");
    const now = (await exitRow(exitId)).settlementVersion;
    const outcomes = await race("HrExit", exitId, [() => setExitSettlementPaid(as("hr"), exitId, { seen: now, paidOn: day(0) }), () => setExitSettlementPaid(as("boss"), exitId, { seen: now, paidOn: day(-1) })]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_EXIT_CHANGED");
    const work = await run(() => getExitWork(as("hr"), exitId));
    expect([work.settlement?.state, work.cleared, work.settlement?.signedOffBy?.id]).toEqual(["PAID_ON_TIME", { done: 4, total: 4 }, who.checker]);
    expect(await refusal(() => setExitSettlementPaid(as("manager"), exitId, { seen: now + 1, paidOn: null }))).toBe("HR_EXIT_FORBIDDEN");
  });

  it("race 3: the last day moves while somebody says it is paid: the date follows the day, and a stale click is refused", async () => {
    const id = await accepted("mover");
    await tenant.hrExit.update({ where: { id }, data: { fnfStatus: "SIGNED_OFF", fnfSignedOffAt: new Date(), fnfSignedOffById: who.checker } });
    const before = await exitRow(id);
    await run(() => requestLastDayChange(as("hr"), id, { lastWorkingDate: day(40), reason: "Longer handover" }));
    const outcomes = await race("User", who.mover, [await approve("LWD_CHANGE", { subjectUserId: who.mover }), () => setExitSettlementPaid(as("hr"), id, { seen: before.settlementVersion, paidOn: day(0) })]);
    expect(outcomes[0].ok).toBe(true);
    lostWith(outcomes, "HR_EXIT_CHANGED");
    const after = await exitRow(id);
    expect(after.lastWorkingDate?.toISOString().slice(0, 10)).toBe(day(40));
    expect(after.fnfDueOn! > before.fnfDueOn!).toBe(true);
    expect([after.settlementVersion, after.fnfPaidOn !== null]).toEqual(outcomes[1].ok ? [before.settlementVersion + 2, true] : [before.settlementVersion + 1, false]);
  });

  it("race 4: two hand over one ticket: it moves once, and only within the project", async () => {
    const id = await accepted("handover");
    const project = await tenant.project.create({ data: { code: `EX${RUN}`.slice(0, 20), name: `Exit ${RUN}`, assignments: { create: [{ userId: who.handover }, { userId: who.manager }] } }, select: { id: true } });
    const ticket = await tenant.ticket.create({ data: { key: `EX${RUN}-1`.slice(0, 20), title: "Invented", description: "x", projectId: project.id, reporterId: who.handover, assigneeId: who.handover }, select: { id: true } });
    const line = { kind: "TICKET" as const, itemId: ticket.id };
    await run(() => saveExitHandover(as("handover"), id, { items: [{ ...line, seen: 0, newOwnerId: who.taker, note: SECRET }] }));
    const early = await run(() => applyExitHandover(as("manager"), id, { items: [{ ...line, seen: 1 }] }));
    expect([early.done, early.failed.length]).toEqual([0, 1]);
    expect(await refusal(() => applyExitHandover(as("handover"), id, { items: [{ ...line, seen: 1 }] }))).toBe("HR_EXIT_FORBIDDEN");
    await tenant.userProjectAssignment.create({ data: { projectId: project.id, userId: who.taker } });
    const outcomes = await race("HrExit", id, [() => applyExitHandover(as("manager"), id, { items: [{ ...line, seen: 1 }] }), () => applyExitHandover(as("hr"), id, { items: [{ ...line, seen: 1 }] })]);
    const results = outcomes.map((o) => (o.ok ? (o.value as { done: number }).done : -1));
    expect([...results].sort()).toEqual([0, 1]);
    expect((await tenant.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).assigneeId).toBe(who.taker);
    expect(await tenant.auditLog.count({ where: { action: "ticket.assigned", entityId: ticket.id } })).toBe(1);
    expect(await refusal(() => getExitHandover(as("it"), id))).toBe("HR_EXIT_NOT_FOUND");
    const said = async () => (await run(() => getExitWork(as("manager"), id))).areas[0].done.find((d) => d.kind === "HANDOVER")!;
    expect((await said()).label).toBe("1 thing handed over");
    await tenant.userProjectAssignment.deleteMany({ where: { projectId: project.id, userId: who.handover } });
    expect(await said()).toMatchObject({ label: "Work handed over", detail: "1 thing" });
  });

  it("a new owner who leaves too is not refused, which would tell; only HR is warned", async () => {
    const { id } = await tenant.hrExit.findFirstOrThrow({ where: { userId: who.handover } });
    await tenant.user.update({ where: { id: who.outsider }, data: { managerId: who.handover } });
    const item = { kind: "REPORT" as const, itemId: who.outsider, seen: 0, note: "" };
    const rowOf = (view: { rows: Array<{ kind: string; newOwnerLeaving: boolean; newOwner: { id: string } | null }> }) => view.rows.find((r) => r.kind === "REPORT")!;
    const saved = rowOf(await run(() => saveExitHandover(as("manager"), id, { items: [{ ...item, newOwnerId: who.mover }] })));
    expect([saved.newOwner?.id, saved.newOwnerLeaving]).toEqual([who.mover, false]);
    expect(rowOf(await run(() => getExitHandover(as("handover"), id))).newOwnerLeaving).toBe(false);
    expect(rowOf(await run(() => getExitHandover(as("hr"), id))).newOwnerLeaving).toBe(true);
    await tenant.user.update({ where: { id: who.outsider }, data: { managerId: null } });
  });

  it("race 9: two replicas ask and alert at once: one notice each, never to the leaver", async () => {
    const id = await accepted("due", day(1));
    notices.length = 0;
    await Promise.all([run(askClearanceAreas), run(askClearanceAreas)]);
    const asked = notices.filter((n) => n.link.includes(id));
    expect(asked.map((n) => n.userId).sort()).toEqual([who.it, who.manager].sort());
    await tenant.hrExit.update({ where: { id }, data: { fnfDueOn: hrToday() } });
    notices.length = 0;
    const sent = await Promise.all([run(alertSettlements), run(alertSettlements)]);
    expect(sent[0] + sent[1]).toBeGreaterThanOrEqual(1);
    const mine = notices.filter((n) => n.link.includes(id));
    expect(new Set(mine.map((n) => n.userId)).size).toBe(mine.length);
    expect(mine.map((n) => n.userId)).toContain(who.hr);
    expect(mine.map((n) => n.userId)).not.toContain(who.due);
    notices.length = 0;
    expect(await run(alertSettlements)).toBe(0);
  });
});

/* ---------- Pay ---------- */

describe("pay of one person", () => {
  it("race 5a: two ask at once: one waits, the other hears so; the maker and the person cannot approve", async () => {
    const body = await change("ann", AMOUNTS[0], day(-30));
    const outcomes = await race("User", who.ann, [() => person.askPayChange(as("hr"), who.ann, body), () => person.askPayChange(as("boss"), who.ann, body)]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_PAY_WAITING");
    const maker: Who = outcomes[0].ok ? "hr" : "boss";
    expect(await refusal(await approve("PAY_RECORD", { subjectUserId: who.ann }, maker))).toMatch(/^HR_/);
    await run(await approve("PAY_RECORD", { subjectUserId: who.ann }));
    expect(await live("ann")).toHaveLength(1);
    const request = await tenant.hrChangeRequest.findFirstOrThrow({ where: { kind: "PAY_RECORD", subjectUserId: who.ann } });
    expect(request).toMatchObject({ field: "pay", beforeMasked: null, afterMasked: "Hidden", status: "APPROVED", decisionNote: null });
    expect(request).not.toHaveProperty("decisionNoteEnc");
    expect((await run(() => getHrChangeRequestView(as("hr"), request.id))).decisionNote).toBe(SECRET);
    expect(JSON.stringify(await tenant.$queryRaw`SELECT * FROM \`HrChangeRequest\` WHERE id = ${request.id}`)).not.toContain(SECRET);
    // On paper every stored figure is sealed.
    const raw = await tenant.hrPayRecord.findFirstOrThrow({ where: { userId: who.ann }, omit: { payEnc: false, noteEnc: false } });
    expect(JSON.stringify(raw)).not.toMatch(new RegExp(`${AMOUNTS[0]}|${SECRET}`));
  });

  it("who may read: hr:pay, the people named, the manager when that is on, and the person their own page only", async () => {
    const read = (actor: ReturnType<typeof as>) => refusal(() => person.getPersonPay(actor, who.ann));
    expect([await read(as("hr")), await read(as("boss")), await read(named()), await read(as("manager"))]).toEqual([null, null, null, null]);
    for (const p of ["admin", "outsider", "former", "it", "ann"] as const) expect([p, await read(as(p))]).toEqual([p, "HR_PAY_NOT_FOUND"]);
    // A name in the settings is worth nothing without hr:view.
    expect(await read(as("named"))).toBe("HR_PAY_NOT_FOUND");
    expect(await refusal(() => person.getPersonPay(as("hr"), who.hr))).toBe("HR_PAY_SELF");
    const seen = await run(() => person.getPersonPay(as("manager"), who.ann));
    expect([seen.records[0].note, seen.records[0].approvedBy, seen.waiting, seen.can.propose]).toEqual(["", null, null, false]);
    expect((await run(() => person.getPersonPay(as("hr"), who.ann))).records[0].note).toBe(SECRET);
    expect(await refusal(async () => person.askPayChange(as("manager"), who.ann, await change("ann", 1)))).toBe("HR_PAY_NOT_FOUND");
    expect(await refusal(() => listPayPeople(as("admin"), {}))).toBe("HR_PAY_NOT_FOUND");
    // The list of reviews refuses like every other pay page: no empty list for somebody without the right or a team.
    expect([await refusal(() => listPayRounds(as("admin"), {})), await refusal(() => listPayRounds(as("outsider"), {})), await refusal(() => listPayRounds(as("manager"), {}))]).toEqual(["HR_PAY_NOT_FOUND", "HR_PAY_NOT_FOUND", null]);
    // Former manager: the relation of today decides.
    await tenant.user.update({ where: { id: who.ann }, data: { managerId: who.former } });
    expect([await read(as("manager")), await read(as("former"))]).toEqual(["HR_PAY_NOT_FOUND", null]);
    await tenant.user.update({ where: { id: who.ann }, data: { managerId: who.manager } });
    const mine = await run(() => person.getMyPay(as("ann")));
    expect([mine.shown, mine.records.map((r) => r.total)]).toEqual([true, [AMOUNTS[0]]]);
    expect((await run(() => person.getMyPay(as("outsider")))).records).toEqual([]);
  });

  it("the person named prepares and never approves", async () => {
    const body = await change("ben", AMOUNTS[1], day(-30));
    await run(() => person.askPayChange(named(), who.ben, body));
    expect(await refusal(await approve("PAY_RECORD", { subjectUserId: who.ben }, "named"))).toMatch(/^HR_/);
    await run(await approve("PAY_RECORD", { subjectUserId: who.ben }));
    expect(await live("ben")).toHaveLength(1);
  });

  it("the accepted offer becomes the first pay; a changed figure is no longer the offer's", async () => {
    const [joiner, offer, version] = [randomUUID(), randomUUID(), randomUUID()];
    const made = { createdById: who.hr, status: "JOINED" as const, name: "Invented joiner", plannedJoinDate: new Date(day(-10)), userId: who.joiner };
    await tenant.hrPreJoiner.create({ data: { id: joiner, ...made }, select: { id: true } });
    const ids = { applicationId: randomUUID(), candidateId: randomUUID(), jobId: randomUUID(), departmentId: randomUUID() };
    await tenant.hrOffer.create({ data: { id: offer, code: `OF${RUN}`.slice(0, 16), ...ids, status: "ACCEPTED", expiresOn: new Date(day(30)), preJoinerId: joiner, preparedById: who.hr }, select: { id: true } });
    const sealed = await run(async () => ({ payEnc: sealHrPay(version, PAY(AMOUNTS[2])), letterEnc: sealHrLetter(version, { body: "Hello" }) }));
    await tenant.hrOfferVersion.create({ data: { id: version, offerId: offer, version: 1, letterName: "Offer", designation: "Tester", joiningDate: new Date(day(-10)), managerId: who.manager, employmentType: "FULL_TIME", expiresOn: new Date(day(30)), ...sealed }, select: { id: true } });
    const page = await run(() => person.getPersonPay(as("hr"), who.joiner));
    expect(page.offer).toMatchObject({ joiningDate: day(-10), pay: PAY(AMOUNTS[2]) });
    const body = { seen: page.seen, effectiveFrom: day(-10), pay: page.offer!.pay, reason: "JOINING", note: "", fromOffer: true };
    await run(() => person.askPayChange(as("hr"), who.joiner, body));
    await run(await approve("PAY_RECORD", { subjectUserId: who.joiner }));
    expect(await live("joiner")).toEqual([expect.objectContaining({ source: "OFFER", offerId: offer })]);
    expect((await run(() => person.getPersonPay(as("hr"), who.joiner))).offer).toBeNull();
    const other = await change("joiner", AMOUNTS[2] + 1, day(-9), { fromOffer: true });
    await run(() => person.askPayChange(as("hr"), who.joiner, other));
    await run(await approve("PAY_RECORD", { subjectUserId: who.joiner }));
    expect((await live("joiner")).at(-1)).toMatchObject({ source: "TYPED", offerId: null });
  });
});

describe("what somebody with the right may still not learn about themselves", () => {
  it("the list says nothing about the reader's own waiting change, in the row, a filter or a count", async () => {
    const body = await change("checker", AMOUNTS[0], day(3));
    await run(() => person.askPayChange(as("hr"), who.checker, body));
    const list = (by: Who, filter: string) => run(() => listPayPeople(as(by), { filter, q: RUN }));
    expect((await list("hr", "WAITING")).items.map((r) => r.person.id)).toEqual([who.checker]);
    const own = await list("checker", "WAITING");
    expect([own.items, own.numbers.waiting]).toEqual([[], 0]);
    await run(await approve("PAY_RECORD", { subjectUserId: who.checker }, "second"));
    expect((await list("hr", "UPCOMING")).items.map((r) => r.person.id)).toEqual([who.checker]);
    const later = await list("checker", "UPCOMING");
    expect([later.items, later.numbers.upcoming]).toEqual([[], 0]);
    expect((await list("checker", "ALL")).items.find((r) => r.person.id === who.checker)).toMatchObject({ waiting: false, upcomingFrom: null });
    await tenant.hrPayRecord.deleteMany({ where: { userId: who.checker } });
  });

  it("the export of a month to come: the exporter's own day is today", async () => {
    const dayOf = await run(() => payDaysOf(day(40).slice(0, 7), [who.ann, who.ben], who.ann));
    expect([dayOf(who.ann), dayOf(who.ben) > day(0)]).toEqual([day(0), true]);
  });

  it("switching My pay on tells nobody about pay that began while it was off", async () => {
    const settings = async (over: object) => {
      const { version } = (await tenant.hrPaySettings.findUniqueOrThrow({ where: { id: "default" } }));
      return run(() => saveHrPaySettings(as("boss"), { ...HR_DEFAULT_PAY_SETTINGS, version, staffIds: [who.named], managersSeePay: true, ...over }));
    };
    await settings({ employeesSeePay: false });
    await tenant.hrPayRecord.updateMany({ where: { userId: who.ann }, data: { toldOn: null } });
    notices.length = 0;
    expect(await run(tellStartedPay)).toBe(0);
    await settings({ employeesSeePay: true });
    expect([await run(tellStartedPay), notices.filter((n) => n.category === "hr.pay_record")]).toEqual([0, []]);
  });

  it("the least basic share: an old page neither undoes nor overwrites what the offer page saved", async () => {
    const stored = async () => (await run(() => getHrInterviewOfferSettings(tenant as never))).minBasicPercent;
    const { version } = await tenant.hrPaySettings.findUniqueOrThrow({ where: { id: "default" } });
    const seen = await stored();
    const body = (over: object, v = version) => ({ ...HR_DEFAULT_PAY_SETTINGS, version: v, staffIds: [who.named], managersSeePay: true, minBasicPercent: seen, minBasicPercentSeen: seen, ...over });
    await run(() => saveHrPaySettings(as("boss"), body({ minBasicPercent: 41 })));
    const next = (await tenant.hrPaySettings.findUniqueOrThrow({ where: { id: "default" } })).version;
    // Not touched on that page: the newer value stays, and the rest is saved.
    await run(() => saveHrPaySettings(as("boss"), body({ includeInPayrollExport: true }, next)));
    expect(await stored()).toBe(41);
    expect(await refusal(() => saveHrPaySettings(as("boss"), body({ includeInPayrollExport: true, minBasicPercent: 45 }, next + 1)))).toBe("HR_PAY_SETTINGS_CHANGED");
    expect(await refusal(() => saveHrPaySettings(as("boss"), body({ includeInPayrollExport: true, minBasicPercentSeen: undefined }, next + 1)))).toBe("HR_PAY_SETTINGS_CHANGED");
    await run(() => saveHrPaySettings(as("boss"), body({ minBasicPercentSeen: 41 }, next + 1)));
    expect(await stored()).toBe(seen);
  });
});

describe("a pay review", () => {
  const ROUND = { name: `Review ${RUN}`, kind: "REVIEW", effectiveFrom: day(0), budget: null, managersPropose: false, proposeBy: null, currency: "INR", cycleId: null, departmentIds: [] };
  const lineOf = async (roundId: string, p: Who) => tenant.hrPayRoundLine.findFirstOrThrow({ where: { roundId, userId: who[p] } });
  const save = async (roundId: string, p: Who, amount: number, by: Who = "hr") => {
    const line = await lineOf(roundId, p);
    return () => savePayLine(as(by), roundId, line.id, { seen: line.version, decision: "RAISE", pay: PAY(amount), designationId: null, note: SECRET });
  };
  /** Only these people stay in it, everybody with a record. */
  async function review(...people: Who[]) {
    const { id } = await run(() => rounds.createPayRound(as("hr"), ROUND));
    await tenant.hrPayRoundLine.deleteMany({ where: { roundId: id, userId: { notIn: people.map((p) => who[p]) } } });
    return id;
  }
  const seenOf = async (id: string) => (await tenant.hrPayRound.findUniqueOrThrow({ where: { id } })).version;
  const submit = async (id: string, by: Who = "hr") => {
    const seen = await seenOf(id);
    return () => rounds.submitPayRound(as(by), id, { seen, overBudgetNote: "" });
  };

  it("race 8: two lines saved at once: the money counts both", async () => {
    await paid("cid", AMOUNTS[1]);
    await paid("dot", AMOUNTS[1]);
    const id = await review("cid", "dot");
    const outcomes = await race("HrPayRound", id, [await save(id, "cid", AMOUNTS[1] + 100), await save(id, "dot", AMOUNTS[1] + 40, "boss")]);
    expect(won(outcomes)).toBe(2);
    expect((await run(() => getPayRound(as("hr"), id))).money).toMatchObject({ cost: 140 });
    // The same line twice: one is refused.
    const twice = await race("HrPayRound", id, [await save(id, "cid", AMOUNTS[1] + 200), await save(id, "cid", AMOUNTS[1] + 300, "boss")]);
    expect(won(twice)).toBe(1);
    lostWith(twice, "HR_PAY_CHANGED");
    await run(async () => rounds.cancelPayRound(as("hr"), id, { seen: await seenOf(id) }));
  });

  it("somebody in the review gets no total, no count of their own line, and does not change its frame or send it", async () => {
    const { id } = await run(() => rounds.createPayRound(as("hr"), { ...ROUND, budget: 5 }));
    await tenant.hrPayRoundLine.deleteMany({ where: { roundId: id, userId: { notIn: [who.cid, who.checker] } } });
    await tenant.hrPayRoundLine.updateMany({ where: { roundId: id, userId: who.checker }, data: { decision: "NO_CHANGE" } });
    await run(await save(id, "cid", AMOUNTS[1] + 100));
    const page = await run(() => getPayRound(as("checker"), id));
    expect(page).toMatchObject({ ownLine: true, money: null, overBudgetNote: "", people: 1, open: 0, counts: { NO_CHANGE: 0, RAISE: 1 }, can: { edit: false, submit: false, lines: true } });
    expect(await run(() => getPayRound(as("hr"), id))).toMatchObject({ ownLine: false, people: 2, money: { cost: 100, over: true }, can: { edit: true, submit: true } });
    const listed = async (by: Who) => (await run(() => listPayRounds(as(by), {}))).items.find((r) => r.id === id)!.people;
    expect([await listed("hr"), await listed("checker")]).toEqual([2, 1]);
    const seen = await seenOf(id);
    const frame = { name: ROUND.name, effectiveFrom: ROUND.effectiveFrom, budget: 1, managersPropose: false, proposeBy: null };
    expect(await refusal(() => rounds.savePayRound(as("checker"), id, { seen, ...frame }))).toBe("HR_PAY_OWN_LINE");
    // Without a note: an answer about the budget would be the total in small steps.
    expect(await refusal(() => rounds.submitPayRound(as("checker"), id, { seen, overBudgetNote: "" }))).toBe("HR_PAY_OWN_LINE");
    expect(await refusal(() => rounds.submitPayRound(as("hr"), id, { seen, overBudgetNote: "" }))).toBe("HR_PAY_OVER_BUDGET");
    const line = await lineOf(id, "cid");
    const saved = await run(() => savePayLine(as("checker"), id, line.id, { seen: line.version, decision: "RAISE", pay: PAY(AMOUNTS[1] + 50), designationId: null, note: "" }));
    expect(saved.round).toMatchObject({ money: null, counts: { NO_CHANGE: 0 } });
    await run(async () => rounds.cancelPayRound(as("hr"), id, { seen: await seenOf(id) }));
  });

  it("many lines at once: every undecided one raised, or all of a list or none", async () => {
    const { id } = await run(() => rounds.createPayRound(as("hr"), ROUND));
    // eve has no pay record yet, so her line has a problem; checker is in it too.
    await tenant.hrPayRoundLine.deleteMany({ where: { roundId: id, userId: { notIn: [who.cid, who.dot, who.eve, who.checker] } } });
    const before = await seenOf(id);
    const bulk = (by: Who, body: object) => savePayLines(as(by), id, body);
    const raised = await run(() => bulk("checker", { kind: "RAISE_OPEN", hundredths: 1000 }));
    // Their own line is neither raised nor counted.
    expect(raised).toMatchObject({ saved: 2, skipped: 1, round: { seen: before + 1, open: 1, money: null, counts: { RAISE: 2, OPEN: 1 } } });
    expect((await lineOf(id, "checker")).decision).toBe("OPEN");
    const { items } = await run(() => listPayLines(as("hr"), id, { filter: "RAISE" }));
    expect(items.map((l) => l.change)).toEqual([expect.closeTo(1000, -1), expect.closeTo(1000, -1)]);
    const line = async (p: Who, over: object = {}) => {
      const { id: lineId, version } = await lineOf(id, p);
      return { lineId, proposal: { seen: version, decision: "NO_CHANGE", pay: null, designationId: null, note: SECRET, ...over } };
    };
    const [cid, dot, stale, own] = [await line("cid"), await line("dot"), await line("dot", { seen: 1 }), await line("checker")];
    expect(await refusal(() => bulk("hr", { kind: "LINES", lines: [cid, stale] }))).toBe("HR_PAY_CHANGED");
    expect(await refusal(() => bulk("checker", { kind: "LINES", lines: [cid, own] }))).toBe("HR_PAY_SELF");
    expect(await refusal(() => bulk("hr", { kind: "LINES", lines: [cid, { ...dot, lineId: randomUUID() }] }))).toBe("HR_PAY_NOT_FOUND");
    expect(await refusal(() => bulk("manager", { kind: "LINES", lines: [cid] }))).toBe("HR_PAY_NOT_FOUND");
    expect((await lineOf(id, "cid")).decision).toBe("RAISE");
    expect(await run(() => bulk("hr", { kind: "LINES", lines: [cid, dot] }))).toMatchObject({ saved: 2, skipped: 0, round: { counts: { NO_CHANGE: 2 }, money: { cost: 0 } } });
    expect((await lineOf(id, "cid")).writerIds).toEqual([who.checker, who.hr]);
    expect(await tenant.auditLog.count({ where: { action: "hr.pay_lines_saved", entityId: id } })).toBe(2);
    await run(async () => rounds.cancelPayRound(as("hr"), id, { seen: await seenOf(id) }));
  });

  it("race 6: sending against a changed line, then approving against one: what was approved is what was sent", async () => {
    const id = await review("cid", "dot");
    await run(await save(id, "cid", AMOUNTS[3]));
    await run(await save(id, "dot", AMOUNTS[3]));
    const outcomes = await race("HrPayRound", id, [await submit(id), await save(id, "dot", AMOUNTS[4])]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_PAY_CHANGED", "HR_PAY_STATE");
    if (!outcomes[0].ok) await run(await submit(id));
    const sent = (await lineOf(id, "dot")).version;
    // hr sent it and wrote every line; the other two could both approve.
    expect(await refusal(await approve("PAY_ROUND", { field: id }, "hr"))).toMatch(/^HR_/);
    const both = await race("HrPayRound", id, [await approve("PAY_ROUND", { field: id }), await save(id, "dot", AMOUNTS[0]), await approve("PAY_ROUND", { field: id }, "second")]);
    expect([both[1].ok, won([both[0], both[2]])]).toEqual([false, 1]);
    lostWith([both[1]], "HR_PAY_STATE");
    expect((await lineOf(id, "dot")).version).toBe(sent);
    await vi.waitFor(async () => expect((await tenant.hrPayRound.findUniqueOrThrow({ where: { id } })).status).toBe("DONE"), { timeout: 10_000 });
    expect(await tenant.hrPayRecord.count({ where: { roundId: id } })).toBe(2);
    const request = await tenant.hrChangeRequest.findFirstOrThrow({ where: { kind: "PAY_ROUND", field: id } });
    expect([request.beforeMasked, request.afterMasked]).toEqual(["Hidden", "Hidden"]);
  });

  it("race 5b: a change of one pay is approved while the review with that pay is: one new record, the other is told", async () => {
    const id = await review("ann");
    await run(await save(id, "ann", AMOUNTS[3]));
    await run(await submit(id));
    const body = await change("ann", AMOUNTS[4], day(0));
    await run(() => person.askPayChange(as("hr"), who.ann, body));
    const before = (await live("ann")).length;
    const outcomes = await race("User", who.ann, [await approve("PAY_RECORD", { subjectUserId: who.ann }), await approve("PAY_ROUND", { field: id }, "second")]);
    expect(won(outcomes)).toBeGreaterThanOrEqual(1);
    lostWith(outcomes, "HR_PAY_CHANGED");
    const stored = async () => (await tenant.hrPayRound.findUniqueOrThrow({ where: { id } })).status;
    if (outcomes[1].ok) await vi.waitFor(async () => expect(await stored()).toBe("DONE"), { timeout: 10_000 });
    // The pay of a line changed before the approval was written: the approver has not seen that, so nothing of the review is applied.
    else expect(await stored()).toBe("DRAFT");
    const line = await lineOf(id, "ann");
    expect((await live("ann")).length).toBe(before + 1);
    const settledAs = outcomes[1].ok ? [!outcomes[0].ok, outcomes[0].ok ? expect.stringMatching(/^(PAY_CHANGED|WAITING)$/) : null] : [null, null];
    expect([line.applied, line.leftOut]).toEqual(settledAs);
  });

  it("race 7: two workers apply one review, and one comes back after a crash: every record once", async () => {
    const id = await review("ben", "eve");
    await paid("eve", AMOUNTS[1]);
    // eve's line was made before her first record: refreshed by hand here.
    await tenant.hrPayRoundLine.updateMany({ where: { roundId: id, userId: who.eve }, data: { baseRecordId: (await live("eve"))[0].id } });
    await run(await save(id, "ben", AMOUNTS[3]));
    await run(await save(id, "eve", AMOUNTS[3]));
    // Approved, and the process died before the first record.
    const approved = { status: "APPLYING", requestId: randomUUID(), submittedById: who.hr, approvedById: who.checker, approvedAt: new Date() };
    await tenant.hrPayRound.update({ where: { id }, data: approved });
    const outcomes = await race("User", who.ben, [() => applyPayRound(id), () => applyPayRound(id)]);
    expect(outcomes.map((o) => o.ok && o.value)).toEqual([0, 0]);
    expect(await tenant.hrPayRecord.count({ where: { roundId: id } })).toBe(2);
    expect(await tenant.auditLog.count({ where: { action: "hr.pay_review_applied", entityId: id } })).toBe(1);
    // Died after the records, before the end.
    await tenant.hrPayRound.update({ where: { id }, data: { status: "APPLYING", finishedAt: null } });
    expect(await run(() => applyPayRound(id))).toBe(0);
    expect(await tenant.hrPayRecord.count({ where: { roundId: id } })).toBe(2);
    expect((await tenant.hrPayRound.findUniqueOrThrow({ where: { id } })).status).toBe("DONE");
    expect(notices.filter((n) => n.category === "hr.pay_record" && n.userId === who.eve && n.link === "/app/my-pay").length).toBeLessThanOrEqual(2);
  });

  it("a manager is asked, and reads and writes only their team's lines, without a total", async () => {
    const { id } = await run(() => rounds.createPayRound(as("hr"), { ...ROUND, managersPropose: true, proposeBy: day(5) }));
    expect(await refusal(() => getPayRound(as("manager"), id))).toBe("HR_PAY_NOT_FOUND");
    await run(async () => rounds.askManagers(as("hr"), id, { seen: await seenOf(id) }));
    const page = await run(() => getPayRound(as("manager"), id));
    expect([page.money, page.approvers, page.can.submit]).toEqual([null, [], false]);
    const lines = await run(() => listPayLines(as("manager"), id, {}));
    expect(lines.items.map((l) => l.person.id).sort()).toEqual([who.ann, who.ben].sort());
    await run(await save(id, "ann", AMOUNTS[4], "manager"));
    expect(await refusal(await save(id, "cid", AMOUNTS[4], "manager"))).toBe("HR_PAY_NOT_FOUND");
    expect(await refusal(() => getPayRound(as("former"), id))).toBe("HR_PAY_NOT_FOUND");
    expect(await refusal(() => getPayRound(as("admin"), id))).toBe("HR_PAY_NOT_FOUND");
    await run(async () => rounds.cancelPayRound(as("hr"), id, { seen: await seenOf(id) }));
  });

  it("a manager sees no pay before its first day: not in the record, a review, a count or a write", async () => {
    const body = await change("ann", AMOUNTS[2], day(30));
    await run(() => person.askPayChange(as("hr"), who.ann, body));
    await run(await approve("PAY_RECORD", { subjectUserId: who.ann }));
    const [mine, team, staff] = [await run(() => person.getMyPay(as("ann"))), await run(() => person.getPersonPay(as("manager"), who.ann)), await run(() => person.getPersonPay(as("hr"), who.ann))];
    expect(team.records.map((r) => r.id)).toEqual(mine.records.map((r) => r.id));
    expect([team.seen, JSON.stringify(team).includes(String(AMOUNTS[2])), JSON.stringify(team).includes(day(30))]).toEqual([0, false, false]);
    expect(staff.records.map((r) => r.state)).toContain("UPCOMING");

    const { id } = await run(() => rounds.createPayRound(as("hr"), { ...ROUND, effectiveFrom: day(60), managersPropose: true, proposeBy: day(5) }));
    await run(async () => rounds.askManagers(as("hr"), id, { seen: await seenOf(id) }));
    const line = async (by: Who) => (await run(() => listPayLines(as(by), id, {}))).items.find((l) => l.person.id === who.ann)!;
    const [hidden, full] = [await line("manager"), await line("hr")];
    expect([hidden.hidden, hidden.current, hidden.can]).toEqual([true, null, { edit: false, refresh: false }]);
    expect([full.hidden, full.current?.total]).toEqual([undefined, AMOUNTS[2]]);
    expect(await refusal(await save(id, "ann", AMOUNTS[4], "manager"))).toBe("HR_PAY_STATE");
    await run(await save(id, "ann", AMOUNTS[4]));
    const [lines, page] = [await run(() => listPayLines(as("manager"), id, {})), await run(() => getPayRound(as("manager"), id))];
    expect(JSON.stringify([lines, page])).not.toMatch(new RegExp(`${AMOUNTS[2]}|${AMOUNTS[4]}|${day(30)}`));
    expect([page.counts.RAISE, (await run(() => listPayLines(as("manager"), id, { filter: "RAISE" }))).total]).toEqual([0, 0]);
    await run(async () => rounds.cancelPayRound(as("hr"), id, { seen: await seenOf(id) }));
    await tenant.hrPayRecord.deleteMany({ where: { userId: who.ann, effectiveFrom: new Date(day(30)) } });
  });

  it("today's pay from a file: all or nothing, and approved like the rest", async () => {
    const { id } = await run(() => rounds.createPayRound(as("hr"), { ...ROUND, kind: "LOAD" }));
    const email = (p: Who) => `hr-exit-${p}-${RUN}@integration.test`;
    const file = (rows: object[]) => ({ seen: 1, dryRun: false, parts: [{ label: "Basic pay", basic: true }], rows });
    const bad = await run(() => loadPayFile(as("hr"), id, file([{ person: email("gone"), effectiveFrom: day(-400), amounts: ["73,10,451"] }, { person: "nobody@integration.test", effectiveFrom: day(-1), amounts: ["1"] }])));
    expect([bad.added, bad.errors.map((e) => e.row)]).toEqual([0, [2]]);
    expect(await tenant.hrPayRoundLine.count({ where: { roundId: id } })).toBe(0);
    expect((await run(() => loadPayFile(as("hr"), id, file([{ person: email("gone"), effectiveFrom: day(-400), amounts: ["73,10,451"] }])))).added).toBe(1);
    await run(await submit(id));
    notices.length = 0;
    await run(await approve("PAY_ROUND", { field: id }));
    await vi.waitFor(async () => expect(await live("gone")).toHaveLength(1), { timeout: 10_000 });
    expect(notices.filter((n) => n.userId === who.gone)).toEqual([]);
  });
});

/* ---------- Across HR data ---------- */

describe("exports, key rotation, erase and what is written down", () => {
  const section = async (p: Who, edition: "self" | "hr", actor: ReturnType<typeof as>, key: string) => {
    const file = await run(() => buildHrSubjectExport(who[p], edition, actor));
    return JSON.stringify(file.sections.filter((s) => s.key === key));
  };

  it("Download my data and the HR file: own pay without the note; the note only for somebody with the right", async () => {
    const [own, full, none] = [await section("ann", "self", as("ann"), "pay"), await section("ann", "hr", as("hr"), "pay"), await section("ann", "hr", as("outsider", ["hr:view", "hr:sensitive:view"]), "pay")];
    expect(own).toContain(String(AMOUNTS[0]));
    expect(own).not.toContain(SECRET);
    expect(full).toContain(SECRET);
    expect(none).not.toMatch(new RegExp(`${AMOUNTS[0]}|${SECRET}`));
    const [mine, hrs] = [await section("leaver", "self", as("leaver"), "exitClearance"), await section("leaver", "hr", as("hr"), "exitClearance")];
    expect(mine).toContain("IT");
    expect(mine).not.toContain(SECRET);
    // What the leaver wrote in the plan, without the title of the ticket or the name of whoever took it.
    const plan = await section("handover", "self", as("handover"), "exitHandoverNotes");
    expect(plan).toContain(SECRET);
    expect(plan).not.toMatch(/Invented|Exit taker/);
    expect(hrs).toContain(SECRET);
  });

  it("race 10: an erase against a pay write: the figures go, or the write is refused; nothing comes back afterwards", async () => {
    const exitDay = new Date("2000-01-31");
    await tenant.user.update({ where: { id: who.gone }, data: { status: "INACTIVE", lastWorkingDate: exitDay } });
    const subject = { kind: "USER", userId: who.gone } as const;
    const { id: caseId, ...caseRow } = await tenant.hrRetentionCase.create({ data: { openKey: `USER:${who.gone}`, subjectKind: "USER", subjectUserId: who.gone, exitDay, nextDueOn: exitDay }, select: { id: true, status: true, holdUntil: true } });
    const plan = async () => (await run(() => planHrErase(tenant as never, subject, day(0), { caseRow })))!;
    // Something waits for an answer: not yet.
    const body = await change("gone", AMOUNTS[0]);
    await run(() => person.askPayChange(as("hr"), who.gone, body));
    expect((await plan()).blockers).toContain("PENDING_REQUEST");
    await tenant.hrChangeRequest.deleteMany({ where: { subjectUserId: who.gone, status: "PENDING" } });
    const planned = await plan();
    expect(planned.blockers).toEqual([]);
    // The note about the budget of a finished review they were in.
    const { roundId } = await tenant.hrPayRoundLine.findFirstOrThrow({ where: { userId: who.gone, applied: true } });
    const overBudgetNoteEnc = await run(async () => sealHrText("HrPayRound", roundId, "overBudgetNote", SECRET));
    await tenant.hrPayRound.update({ where: { id: roundId }, data: { overBudgetNoteEnc } });
    const erase = () => tenant.$transaction((tx) => eraseHrSubjectTx(tx, subject, planned.previewHash, who.hr, day(0), { caseId }), { timeout: 20_000 });
    const write = () =>
      hrSubjectTransaction(async (tx) => {
        await lockProfileSubject(tx, who.gone, who.checker);
        await lockPayPerson(tx, who.gone);
        await addPayRecord(tx, { userId: who.gone, effectiveFrom: day(-2), pay: PAY(AMOUNTS[0]), note: SECRET, reason: "CORRECTION", source: "TYPED", requestId: randomUUID(), preparedById: who.hr, approvedById: who.checker });
      }, hrOrgBusy);
    const outcomes = await race("User", who.gone, [erase, write]);
    expect(won(outcomes)).toBeGreaterThanOrEqual(1);
    if (!outcomes[1].ok) lostWith([outcomes[1]], "HR_PERSON_ERASED");
    if (!outcomes[0].ok) {
      const again = await plan();
      await run(() => tenant.$transaction((tx) => eraseHrSubjectTx(tx, subject, again.previewHash, who.hr, day(0), { caseId }), { timeout: 20_000 }));
    }
    const rows = await tenant.hrPayRecord.findMany({ where: { userId: who.gone }, omit: { payEnc: false, noteEnc: false } });
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const r of rows) expect([r.payEnc, r.noteEnc, r.erasedAt !== null]).toEqual([null, null, true]);
    const lines = await tenant.hrPayRoundLine.findMany({ where: { userId: who.gone }, omit: { payEnc: false, noteEnc: false } });
    for (const l of lines) expect([l.payEnc, l.noteEnc]).toEqual([null, null]);
    expect((await tenant.hrPayRound.findUniqueOrThrow({ where: { id: roundId }, omit: { overBudgetNoteEnc: false } })).overBudgetNoteEnc).toBeNull();
    const decided = await tenant.hrChangeRequest.findMany({ where: { OR: [{ subjectUserId: who.gone }, { kind: "PAY_ROUND", field: roundId }], status: "APPROVED" }, omit: { decisionNoteEnc: false } });
    expect(decided.length).toBeGreaterThanOrEqual(1);
    for (const r of decided) expect([r.decisionNote, r.decisionNoteEnc]).toEqual([null, null]);
    expect(await refusal(write)).toBe("HR_PERSON_ERASED");
  });

  it("no amount and no note in an audit row, a request, a notice, a log line or an error", async () => {
    await quiet();
    const ids = Object.values(who);
    const written = JSON.stringify([
      await tenant.auditLog.findMany({ where: { OR: [{ actorId: { in: ids } }, { action: { startsWith: "hr." } }] } }),
      await tenant.hrChangeRequest.findMany({}),
      notices,
      printed,
      errors
    ]);
    expect(written).toContain("hr.pay_record_added");
    for (const secret of [...AMOUNTS.map(String), "73,10,4", SECRET]) expect([secret, written.includes(secret)]).toEqual([secret, false]);
  });

  it("a new key: every pay and clearance column is sealed again and opens with it", async () => {
    const ring = parseHrKeyRing(`${process.env.HR_DATA_KEYS},v2:${randomBytes(32).toString("hex")}`)!;
    const mine = HR_CIPHER_COLUMNS.filter((c) => ["HrPayRecord", "HrPayRound", "HrPayRoundLine", "HrExitClearance"].includes(c.table));
    mine.push(HR_CIPHER_COLUMNS.find((c) => c.table === "HrChangeRequest" && c.column === "decisionNoteEnc")!);
    expect(mine.map((c) => `${c.table}.${c.column}`).sort()).toEqual(["HrChangeRequest.decisionNoteEnc", "HrExitClearance.noteEnc", "HrPayRecord.noteEnc", "HrPayRecord.payEnc", "HrPayRound.budgetEnc", "HrPayRound.overBudgetNoteEnc", "HrPayRoundLine.noteEnc", "HrPayRoundLine.payEnc"]);
    const report = await run(() => rekeyHrData({ apply: true, verify: true, ring, columns: mine }));
    expect(report.refused).toBeNull();
    for (const c of report.columns) expect([c.column, c.unknown, c.failed, c.verifyFailed, c.rewritten]).toEqual([c.column, 0, 0, 0, c.toMove]);
    expect(report.columns.find((c) => c.table === "HrPayRecord" && c.column === "payEnc")!.rewritten).toBeGreaterThan(5);
    expect(report.columns.find((c) => c.column === "decisionNoteEnc")!.rewritten).toBeGreaterThan(3);
  });
});
