/**
 * Programme phase 1 against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database that tests/setup/global-setup.integration.ts
 * drops, creates, migrates and seeds for every run, never a dev tenant's data. Invented people only.
 *
 * What only a real database can prove: the migration re-runs cleanly; two conversions at once get two codes, and one that rolls back
 * gives its number back; two re-parents at once cannot make a cycle; the same alias added twice at once ends with one owner; the
 * people counts and the exact text keys. The plan's module gate and seats and every mail are mocked (the dev box sends REAL email).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import mariadb from "mariadb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false };

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...real, isHrmsModuleOn: vi.fn(async () => true), assertHrmsModuleEnabled: vi.fn(async () => status()), getHrmsStatus: vi.fn(async () => status()) };
});
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  seatHeadroom: vi.fn(async () => ({ limit: 100, used: 10 })),
  // Conversion's seat check and seat sync use the control plane's billing.
  assertSeatAvailable: vi.fn(async () => undefined),
  syncSeatsAfterChange: vi.fn(async () => undefined)
}));
/** The invite mail is never sent; its link is a stand-in; the workspace index is not written. */
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchTransactional: vi.fn(async () => ({ ok: true, status: "SENT", emailLogId: "integration-log" }))
}));
vi.mock("../../src/services/set-password-link.service.js", () => ({
  issueSetPasswordLink: vi.fn(async () => "https://integration.test/reset-password?token=t&welcome=1")
}));
vi.mock("../../src/services/workspace-directory.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/workspace-directory.service.js")>()),
  rememberWorkspaceMembership: vi.fn(async () => undefined)
}));
/** It would write Notification rows after this file disconnected. */
vi.mock("../../src/services/hr-checklists/checklist-notices.js", () => ({ noticeHrChecklistAssigned: vi.fn(async () => undefined) }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const preJoiners = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");
const conversion = await import("../../src/services/hr-pre-joiners/pre-joiner-convert.js");
const org = await import("../../src/services/hr-organisation/organisation.service.js");
const series = await import("../../src/services/hr-organisation/number-series.service.js");
const chains = await import("../../src/services/hr-organisation/approval-chains.service.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261225100000_hrms_organisation/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);

let tenant: PrismaClient;
let hrId = "";
const accounts: string[] = [];
const joiners: string[] = [];
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-organisation-integration");
const HR = () => ({ id: hrId, role: "HR_ADMIN", permissions: ["hr:view", "hr:manage", "hr:config"], ip: "127.0.0.1" });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );

/** Holds the locks `work` takes until released, so the requests under test really do queue on them. */
function hold(work: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await work(tx);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  return { held, release, done };
}

async function addUser(tag: string, roleName: string, data: { department?: string; managerId?: string } = {}) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Org ${tag} Test`, email: `hr-org-${tag}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id, ...data },
    select: { id: true }
  });
  accounts.push(user.id);
  return user.id;
}

const today = () => new Date().toISOString().slice(0, 10);
async function acceptedJoiner(tag: string) {
  const view = await run(() => preJoiners.createHrPreJoiner(HR(), { name: `Joiner ${tag} Test`, plannedJoinDate: today(), employmentType: "INTERN" }));
  joiners.push(view.id);
  await run(() => preJoiners.acceptHrPreJoiner(HR(), view.id));
  return view.id;
}
const convert = (id: string, email: string, joinDate = today()) => settled(run(() => conversion.convertHrPreJoiner(HR(), id, { workEmail: `hr-org-conv-${email}-${RUN}@integration.test`, joinDate })));
type Outcome = Awaited<ReturnType<typeof convert>>;
const keep = (outcomes: Outcome[]) => outcomes.forEach((o) => o.ok && accounts.push(o.value.userId));
const codeOf = async (o: Outcome) => (o.ok ? (await tenant.user.findUniqueOrThrow({ where: { id: o.value.userId }, select: { employeeCode: true } })).employeeCode : null);
/** Losing a lock race is a retry for HR, never a wrong code. */
const BUSY = { statusCode: 409, code: "HR_REQUEST_BUSY" };

const PREFIX = "ORGT";
const SERIES = { enabled: true, prefix: PREFIX, separator: "-", yearMode: "NONE", includeDepartment: false, digits: 4, nextNumber: 1, resetYearly: false };
const nextNumber = async () => (await tenant.hrNumberSeries.findUniqueOrThrow({ where: { scope: "INTERN" } })).nextNumber;
const lockSeries = () => hold((tx) => tx.$queryRaw`SELECT scope FROM \`HrNumberSeries\` WHERE scope = 'INTERN' FOR UPDATE`);

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  hrId = await addUser("hr", "HR_ADMIN");
});

afterAll(async () => {
  if (!tenant) return;
  // The other integration files convert pre-joiners with typed codes: no series may be left on.
  await tenant.hrNumberSeries.deleteMany({});
  await tenant.hrApprovalChain.deleteMany({});
  await tenant.hrOrgText.deleteMany({});
  await tenant.hrDepartment.deleteMany({});
  await tenant.auditLog.deleteMany({ where: { actorId: { in: accounts } } });
  await tenant.hrPreJoiner.deleteMany({ where: { id: { in: joiners } } });
  await tenant.user.deleteMany({ where: { id: { in: accounts } } });
  await tenant.$disconnect();
});

describe("the migration", () => {
  it("runs again, whole, over its own output and changes nothing", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const shape = async () =>
        JSON.stringify(
          await conn.query(
            `SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
             AND LOWER(TABLE_NAME) IN ('hrdepartment','hrgrade','hrdesignation','hrorgtext','hrnumberseries','hrapprovalchain','hrmssettings','hrprejoiner') ORDER BY 1, ORDINAL_POSITION`
          )
        );
      const before = await shape();
      for (const column of ["textKey", "nameKey"]) expect(before).toMatch(new RegExp(`"COLUMN_NAME":"${column}"[^}]*"COLLATION_NAME":"utf8mb4_bin"`));
      expect(before).toContain('"aiFeatures"');
      expect(before).toContain('"employeeCodeReason"');
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
  });
});

describe("employee codes", () => {
  it("two conversions at once get two different codes, and a third skips one in use", async () => {
    await run(() => series.saveHrNumberSeries(HR(), "INTERN", SERIES));
    const savedAt = (await tenant.hrNumberSeries.findUniqueOrThrow({ where: { scope: "INTERN" } })).updatedAt;
    const [one, two] = [await acceptedJoiner("one"), await acceptedJoiner("two")];
    const holder = lockSeries();
    await holder.held;
    const racing = [convert(one, "one"), convert(two, "two")];
    await pause(600);
    holder.release();
    await holder.done;
    const outcomes = await Promise.all(racing);
    keep(outcomes);
    for (const o of outcomes) if (!o.ok) throw o.error;
    expect((await Promise.all(outcomes.map(codeOf))).sort()).toEqual([`${PREFIX}-0001`, `${PREFIX}-0002`]);

    // Case is ignored, as the unique column does.
    await tenant.user.update({ where: { id: hrId }, data: { employeeCode: `${PREFIX.toLowerCase()}-0003` } });
    const third = await convert(await acceptedJoiner("three"), "three");
    keep([third]);
    expect(await codeOf(third)).toBe(`${PREFIX}-0004`);
    const row = await tenant.hrNumberSeries.findUniqueOrThrow({ where: { scope: "INTERN" } });
    expect(row).toMatchObject({ nextNumber: 5, updatedAt: savedAt });
  });

  it("a conversion that rolls back after taking a number gives it back", async () => {
    const start = await nextNumber();
    // The same work email: both pass the early check, both take a number in turn, and the insert refuses one of them.
    const [a, b] = [await acceptedJoiner("dup-a"), await acceptedJoiner("dup-b")];
    const holder = lockSeries();
    await holder.held;
    const racing = [convert(a, "dup"), convert(b, "dup")];
    await pause(600);
    holder.release();
    await holder.done;
    const outcomes = await Promise.all(racing);
    keep(outcomes);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_EMAIL_TAKEN|HR_REQUEST_BUSY)$/) });
    expect(await nextNumber()).toBe(start + 1);
    const after = await convert(await acceptedJoiner("after"), "after");
    keep([after]);
    expect(await codeOf(after)).toBe(`${PREFIX}-${String(start + 1).padStart(4, "0")}`);
  });

  it("late joiners of last year follow last year's codes, two at once too, and the counter stays put", async () => {
    const before = await tenant.hrNumberSeries.findUniqueOrThrow({ where: { scope: "INTERN" } });
    const year = Number(today().slice(0, 4));
    await tenant.hrNumberSeries.update({ where: { scope: "INTERN" }, data: { prefix: "ORGY", yearMode: "YYYY", resetYearly: true, nextNumber: 1, counterYear: year + 1 } });
    const [one, two] = [await acceptedJoiner("late-a"), await acceptedJoiner("late-b")];
    const outcomes = await Promise.all([convert(one, "late-a"), convert(two, "late-b")]);
    keep(outcomes);
    for (const o of outcomes) if (!o.ok) throw o.error;
    expect((await Promise.all(outcomes.map(codeOf))).sort()).toEqual([`ORGY-${year}-0001`, `ORGY-${year}-0002`]);
    expect(await tenant.hrNumberSeries.findUniqueOrThrow({ where: { scope: "INTERN" } })).toMatchObject({ nextNumber: 1, counterYear: year + 1 });
    await tenant.hrNumberSeries.update({ where: { scope: "INTERN" }, data: { prefix: before.prefix, yearMode: before.yearMode, resetYearly: before.resetYearly, nextNumber: before.nextNumber, counterYear: before.counterYear } });
  });

  it("a settings save and a conversion at once never lose a number or answer a 500", async () => {
    for (let round = 0; round < 3; round++) {
      const pj = await acceptedJoiner(`save-${round}`);
      const [c, s] = await Promise.all([convert(pj, `save-${round}`), settled(run(() => series.saveHrNumberSeries(HR(), "INTERN", { ...SERIES, nextNumber: 100 * (round + 1) })))]);
      keep([c]);
      if (!c.ok) expect(c.error).toMatchObject(BUSY);
      if (!s.ok) expect(s.error).toMatchObject(BUSY);
    }
    const codes = await tenant.user.findMany({ where: { employeeCode: { startsWith: `${PREFIX}-` } }, select: { employeeCode: true } });
    expect(new Set(codes.map((c) => c.employeeCode!.toLowerCase())).size).toBe(codes.length);
  });
});

describe("the organisation", () => {
  const dept = (name: string, code: string, over: Record<string, unknown> = {}) => ({ name: `${name} ${RUN}`, code, parentId: null, headId: null, costCentre: null, ...over });
  const add = (name: string, code: string, over = {}) => run(() => org.saveHrDepartment(HR(), null, dept(name, code, over)));

  it("two re-parents at once cannot make a cycle", async () => {
    const [a, b] = [await add("Alpha", "OA"), await add("Beta", "OB")];
    const holder = hold((tx) => tx.$queryRaw`SELECT id FROM \`HrDepartment\` ORDER BY id FOR UPDATE`);
    await holder.held;
    const racing = [
      settled(run(() => org.saveHrDepartment(HR(), a.id, dept("Alpha", "OA", { parentId: b.id })))),
      settled(run(() => org.saveHrDepartment(HR(), b.id, dept("Beta", "OB", { parentId: a.id }))))
    ];
    await pause(500);
    holder.release();
    await holder.done;
    const outcomes = await Promise.all(racing);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: "HR_ORG_CYCLE" });
    const rows = await tenant.hrDepartment.findMany({ where: { id: { in: [a.id, b.id] } }, select: { parentId: true } });
    expect(rows.filter((r) => r.parentId !== null)).toHaveLength(1);
  });

  it("the same alias added at once ends with one owner; a new department at once cannot share a name either", async () => {
    const [c, d] = [await add("Gamma", "OC"), await add("Delta", "OD")];
    for (let round = 0; round < 5; round++) {
      const text = `Shared ${round} ${RUN}`;
      const racing = await Promise.all([c, d].map((t) => settled(run(() => org.addHrOrgAlias(HR(), { kind: "DEPARTMENT", text, targetId: t.id })))));
      expect(racing.filter((o) => o.ok)).toHaveLength(1);
      for (const o of racing) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_ORG_ALIAS_TAKEN|HR_REQUEST_BUSY)$/) });
      expect(await tenant.hrOrgText.count({ where: { textKey: text.toLowerCase() } })).toBe(1);
    }
    // A double click: the same owner twice is fine.
    const twice = `Twice ${RUN}`;
    const both = await Promise.all([1, 2].map(() => settled(run(() => org.addHrOrgAlias(HR(), { kind: "DEPARTMENT", text: twice, targetId: c.id })))));
    for (const o of both) if (!o.ok) expect(o.error).toMatchObject(BUSY);
    expect(await tenant.hrOrgText.count({ where: { textKey: twice.toLowerCase() } })).toBe(1);

    const same = await Promise.all(["O1", "O2"].map((code) => settled(add("Same", code))));
    expect(same.filter((o) => o.ok)).toHaveLength(1);
    expect(await tenant.hrDepartment.count({ where: { name: `Same ${RUN}` } })).toBe(1);
  });

  it("counts active people by exact text: an accent is a different text, case and spaces are not", async () => {
    await add("Cafe", "OE");
    const plain = `Cafe ${RUN}`;
    await addUser("cafe-1", "EMPLOYEE", { department: plain });
    await addUser("cafe-2", "EMPLOYEE", { department: `  CAFE   ${RUN} ` });
    await addUser("cafe-3", "EMPLOYEE", { department: `Café ${RUN}` });
    const left = await addUser("cafe-4", "EMPLOYEE", { department: plain });
    await tenant.user.update({ where: { id: left }, data: { status: "INACTIVE" } });
    const view = await run(() => org.getHrOrganisation(true));
    expect(view.departments.find((d) => d.name === plain)).toMatchObject({ people: 2 });
    expect(view.unmatched.find((u) => u.text === `Café ${RUN}`)).toMatchObject({ kind: "DEPARTMENT", people: 1 });
    // Both spellings can have an owner.
    await add("Café", "OF");
  });

  it("saves a chain and resolves it for a real person", async () => {
    const manager = await addUser("manager", "MANAGER");
    const requester = await addUser("requester", "EMPLOYEE", { managerId: manager });
    const steps = ["REPORTING_MANAGER", "HR_APPROVER"].map((approver) => ({ approver, personId: null, condition: "ALWAYS", escalateAfterDays: 2 }));
    expect(await run(() => chains.saveHrApprovalChain(HR(), "OFFER", { steps, fallbackId: hrId }))).toMatchObject({ configured: true, fallback: { id: hrId } });
    const result = await run(() => chains.testHrApprovalChain("OFFER", { requesterId: requester, inBudget: false }));
    expect(result).toMatchObject({ blocked: false, steps: [{ outcome: "ASK", person: { id: manager } }, { outcome: "ASK", person: { active: true } }] });
  });
});
