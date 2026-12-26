/**
 * The HR checklist engine (plan 4a Tasks 3-6) against REAL MySQL/MariaDB: the throwaway `<db>_test`
 * tenant database that tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for
 * every run, never a dev tenant's data. Invented people only.
 *
 * What only a real database can prove (Task 3):
 *   - D6/S7: two starts for the same person at once leave ONE open run: the nullable unique openKey makes
 *     the second insert wait on the first's uncommitted key and then fail (409 HR_CHECKLIST_RUN_EXISTS),
 *     or the loser is 409 HR_REQUEST_BUSY, never a second open run and never a 500;
 *   - the migration is rerunnable: run again, it seeds "Standard joining" once, with its eleven tasks and
 *     the PAN and address-proof requirements resolved by code;
 *   - D11: two template edits at once serialise on the template row's FOR UPDATE, so the versions are
 *     N+1 and N+2 and the stored task list is one edit's, never a mix of both.
 *
 * What only a real database can prove (Task 4), each with a transaction HELD mid-flight so the race is
 * deterministic, and each failing if the run row's FOR UPDATE is dropped:
 *   - D7: a second Done waits for the first and then succeeds as a repeat, with no second audit row;
 *   - D7: the last two tasks closing at once complete the run exactly once (the second sees the first's
 *     committed status under the run lock);
 *   - D7: an action racing a cancel waits for it and is then 409 HR_CHECKLIST_RUN_CLOSED; one racing a
 *     reopen sees the reopened task (a repeat, no second audit row); a reopen racing a newer start for
 *     the same person collides on the open key (409 HR_CHECKLIST_RUN_EXISTS or HR_REQUEST_BUSY).
 *
 * What only a real database can prove (Task 5), each failing if the sync's run row FOR UPDATE is dropped:
 *   - D8/D11: a join-date change committed while a task action holds the run makes the sync WAIT for the
 *     action, then re-date only what is still open: the task done meanwhile keeps its old date;
 *   - D8/D11: a sync waits for an uncommitted join-date change (the PATCH's User row FOR UPDATE) on its
 *     share lock, then counts from the new date;
 *   - D11: the user-PATCH write path (lockProfileSubject, then the sync after the commit) racing the
 *     assignee's Done never deadlocks and never answers anything but success or 409 HR_REQUEST_BUSY.
 *
 * What only a real database can prove (Task 6), failing if the claim's lastRemindedOn condition is dropped:
 *   - D10: two digests at once, both past their candidate read before either claims (a barrier on the claim),
 *     claim each overdue task once, so each assignee and each HR recipient is told once.
 *
 * What only a real database can prove (plan 4b Task 4, the pre-joiner subject, D10, D11, D13):
 *   - two starts for the same pre-joiner at once leave ONE open run (the pre-joiner open key), the loser 409;
 *   - a pre-joiner edit moving the planned date (the pre-joiner FOR UPDATE, then the sync after its commit:
 *     the pre-joiner LOCK IN SHARE MODE, then the run FOR UPDATE) racing HR's Done on one of her tasks (the
 *     run FOR UPDATE, then the actor's User row) never deadlocks: the task done meanwhile keeps its date.
 *
 * The module gate and status are mocked to "onboarding on" (the plan entitlement lives in the control
 * plane), and so are the plan's seats (the pre-joiner edit reads them from the control plane). The assigned notice is mocked out (it would write Notification rows into the shared database
 * after this file disconnected; hr-checklist-runs.test.ts covers it), and so is the mailer. The digest's
 * dispatchNotification is a recorder: the dev box sends REAL email.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient, type HrChecklistOwnerRole } from "@prisma/client";
import mariadb from "mariadb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false };

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...real, assertHrmsModuleEnabled: vi.fn(async () => status()), getHrmsStatus: vi.fn(async () => status()) };
});

/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));
vi.mock("../../src/services/hr-checklists/checklist-notices.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hr-checklists/checklist-notices.js")>()),
  noticeHrChecklistAssigned: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  seatHeadroom: vi.fn(async () => ({ limit: 100, used: 1 }))
}));
const sent = vi.hoisted(() => ({ notices: [] as Array<{ userId: string; title: string; category: string }> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: { userId: string; title: string; category: string }) => {
      sent.notices.push({ userId: n.userId, title: n.title, category: n.category });
    })
  };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const runs = await import("../../src/services/hr-checklists/run.service.js");
const taskActions = await import("../../src/services/hr-checklists/task.service.js");
const templates = await import("../../src/services/hr-checklists/template.service.js");
const sync = await import("../../src/services/hr-checklists/checklist-sync.js");
const digest = await import("../../src/services/hr-checklists/checklist-digest.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");
const { hrSubjectTransaction, lockProfileSubject } = await import("../../src/services/hr-profile/profile.service.js");
const preJoinerService = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");
const { lockHrPreJoiner } = await import("../../src/services/hr-pre-joiners/pre-joiner-lock.js");

const MIGRATION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../prisma/migrations/20261215100000_hrms_checklists/migration.sql");
const SEED_ID = "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17";
const ORG = randomUUID();
const RUN = Date.now().toString(36);

let tenant: PrismaClient;
const ids = {
  admin: "",
  hr: "",
  manager: "",
  manager2: "",
  joiner: "",
  joiner2: "",
  joiner3: "",
  joiner4: "",
  joiner5: "",
  joiner6: "",
  joiner7: "",
  joiner8: "",
  joiner9: "",
  joiner10: "",
  joiner11: "",
  joiner12: "",
  joiner13: "",
  digestJoiner: "",
  digestIt: ""
};
const templateIds: string[] = [];
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-checklists-integration");
const HR_ADMIN_KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const hrAdmin = () => ({ id: ids.admin, role: "HR_ADMIN", permissions: HR_ADMIN_KEYS, ip: "127.0.0.1" });
const hr = () => ({ id: ids.hr, role: "HR", permissions: ["hr:view", "hr:manage", "hr:documents:sensitive"], ip: "127.0.0.1" });

/** Today, as a UTC-midnight Date, plus `days`: a join date always inside the start window. */
const joinDay = (days: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days));
};

async function addUser(key: keyof typeof ids, roleName: string, extra: Prisma.UserUncheckedCreateInput | Record<string, unknown> = {}) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: {
      name: `Checklists ${key} Test`,
      email: `hr-checklists-${key}-${RUN}@integration.test`,
      passwordHash: "not-a-real-hash",
      status: "ACTIVE",
      roleId: role.id,
      ...extra
    } as Prisma.UserUncheckedCreateInput,
    select: { id: true }
  });
  ids[key] = user.id;
}

/**
 * A transaction that holds its locks until released: `work` runs, then the transaction waits on the
 * returned `release()` before it commits. `held` resolves once `work` is done (its locks are taken).
 */
function holdTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      const out = await work(tx);
      markHeld();
      await released;
      return out;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  return { held, release, done };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );
/** Resolves `finished` true once `p` settles: a check that it was still waiting on a lock. */
function watched<T>(p: Promise<T>) {
  const state = { finished: false };
  const outcome = settled(p).then((r) => {
    state.finished = true;
    return r;
  });
  return { state, outcome };
}

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("admin", "HR_ADMIN");
  await addUser("hr", "HR");
  await addUser("manager", "MANAGER");
  await addUser("manager2", "MANAGER");
  await addUser("joiner", "EMPLOYEE", { joinDate: joinDay(3), managerId: ids.manager });
  await addUser("joiner2", "EMPLOYEE", { joinDate: joinDay(5), managerId: ids.manager });
  await addUser("joiner3", "EMPLOYEE", { joinDate: joinDay(3), managerId: ids.manager });
  await addUser("joiner4", "EMPLOYEE", { joinDate: joinDay(4), managerId: ids.manager });
  for (const key of ["joiner5", "joiner6", "joiner7", "joiner8", "joiner9", "joiner10", "joiner11", "joiner12", "joiner13"] as const) {
    await addUser(key, "EMPLOYEE", { joinDate: joinDay(3), managerId: ids.manager });
  }
});

afterAll(async () => {
  if (tenant) {
    const people = Object.values(ids).filter(Boolean);
    const runRows = await tenant.hrChecklistRun.findMany({ where: { subjectUserId: { in: people } }, select: { id: true } });
    const runIds = runRows.map((r) => r.id);
    const taskRows = await tenant.hrChecklistTask.findMany({ where: { runId: { in: runIds } }, select: { id: true } });
    // The subject sync's rows are SYSTEM rows (no actor): removed by what they name.
    await tenant.auditLog.deleteMany({ where: { actorLabel: "hr-checklist-sync", entityId: { in: [...runIds, ...taskRows.map((t) => t.id)] } } });
    await tenant.hrChecklistTask.deleteMany({ where: { runId: { in: runIds } } });
    await tenant.hrChecklistRun.deleteMany({ where: { id: { in: runIds } } });
    await tenant.hrChecklistTemplateTask.deleteMany({ where: { templateId: { in: templateIds } } });
    await tenant.hrChecklistTemplate.deleteMany({ where: { id: { in: templateIds } } });
    await tenant.auditLog.deleteMany({ where: { actorId: { in: people } } });
    await tenant.user.updateMany({ where: { id: { in: people } }, data: { managerId: null } });
    await tenant.user.deleteMany({ where: { id: { in: people } } });
    await tenant.$disconnect();
  }
});

describe("starting on real MySQL (Task 3)", () => {
  it("two starts for the same person at once leave one OPEN run; the loser gets 409 HR_CHECKLIST_RUN_EXISTS or HR_REQUEST_BUSY (Review Focus 3)", async () => {
    // Deterministic: a start mid-flight (the run inserted, not committed) while a second start for the same person arrives.
    const holder = holdTransaction((tx) =>
      run(() =>
        runs.startHrChecklistRunTx(tx, {
          templateId: SEED_ID,
          kind: "ONBOARDING",
          subjectUserId: ids.joiner,
          anchorDate: joinDay(3).toISOString().slice(0, 10),
          actorId: ids.admin
        })
      )
    );
    await holder.held;
    const second = settled(run(() => runs.startHrChecklistRun(hr(), { templateId: SEED_ID, subjectUserId: ids.joiner })));
    await pause(300);
    holder.release();
    const first = await holder.done;
    const outcome = await second;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_CHECKLIST_RUN_EXISTS|HR_REQUEST_BUSY)$/) });
    const open = await tenant.hrChecklistRun.findMany({ where: { subjectUserId: ids.joiner, status: "OPEN" }, select: { id: true, openKey: true } });
    expect(open).toEqual([{ id: first.runId, openKey: `ONBOARDING:user:${ids.joiner}` }]);
    // The eleven, and phase 5's without the assets task: that module is off here.
    expect(await tenant.hrChecklistTask.count({ where: { runId: first.runId } })).toBe(15);
    expect(await tenant.auditLog.count({ where: { action: "hr.checklist_started", entityId: first.runId } })).toBe(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.checklist_started", actorId: ids.hr } })).toBe(0);

    // And truly at once, through the route-level service, for a second person.
    const results = await Promise.all([
      settled(run(() => runs.startHrChecklistRun(hr(), { templateId: SEED_ID, subjectUserId: ids.joiner2 }))),
      settled(run(() => runs.startHrChecklistRun(hrAdmin(), { templateId: SEED_ID, subjectUserId: ids.joiner2 })))
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    for (const r of results) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_CHECKLIST_RUN_EXISTS|HR_REQUEST_BUSY)$/) });
    expect(await tenant.hrChecklistRun.count({ where: { subjectUserId: ids.joiner2, status: "OPEN" } })).toBe(1);
    const joiner2Runs = (await tenant.hrChecklistRun.findMany({ where: { subjectUserId: ids.joiner2 }, select: { id: true } })).map((r) => r.id);
    expect(joiner2Runs).toHaveLength(1);
    expect(await tenant.hrChecklistTask.count({ where: { runId: { in: joiner2Runs } } })).toBe(15);
  });
});

describe("what a start reads under its locks, on real MySQL (Task 3)", () => {
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);

  it("a start waits for an uncommitted join-date change on the person and then counts from the new date", async () => {
    const newDate = joinDay(10);
    // A user PATCH mid-flight: the subject's User row changed (and so locked FOR UPDATE), not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.user.update({ where: { id: ids.joiner3 }, data: { joinDate: newDate }, select: { id: true } });
    });
    await holder.held;
    let finished = false;
    const start = settled(run(() => runs.startHrChecklistRun(hr(), { templateId: SEED_ID, subjectUserId: ids.joiner3 }))).then((r) => {
      finished = true;
      return r;
    });
    await pause(300);
    // The share lock on the person waits for the change to commit.
    expect(finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await start;
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.anchorDate).toBe(dayKey(newDate));
    const row = await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: outcome.value.id }, select: { anchorDate: true } });
    expect(dayKey(row.anchorDate)).toBe(dayKey(newDate));
    const welcome = await tenant.hrChecklistTask.findFirstOrThrow({ where: { runId: outcome.value.id, sortOrder: 1 }, select: { offsetDays: true, dueDate: true } });
    expect(dayKey(welcome.dueDate)).toBe(dayKey(new Date(newDate.getTime() + welcome.offsetDays * 86_400_000)));
  });

  it("a start waits for an uncommitted template edit and copies version N+1 and its tasks", async () => {
    const taskInput = (title: string) => ({ title, description: null, ownerRole: "IT" as const, ownerUserId: null, offsetDays: 1, required: true, requiresDocumentTypeId: null });
    const created = await run(() =>
      templates.createHrChecklistTemplate(hrAdmin(), { kind: "ONBOARDING", name: `Test start race ${RUN}`, description: null, tasks: [taskInput("Test original task")] })
    );
    templateIds.push(created.id);
    // A template edit mid-flight: the row FOR UPDATE, its tasks replaced and the version bumped, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistTemplate\` WHERE id = ${created.id} FOR UPDATE`;
      await tx.hrChecklistTemplateTask.deleteMany({ where: { templateId: created.id } });
      await tx.hrChecklistTemplateTask.createMany({
        data: ["Test held A1", "Test held A2"].map((title, i) => ({ ...taskInput(title), id: randomUUID(), templateId: created.id, sortOrder: i + 1 }))
      });
      await tx.hrChecklistTemplate.update({ where: { id: created.id }, data: { version: { increment: 1 } }, select: { id: true } });
    });
    await holder.held;
    const start = settled(run(() => runs.startHrChecklistRun(hr(), { templateId: created.id, subjectUserId: ids.joiner4 })));
    await pause(300);
    holder.release();
    await holder.done;
    const outcome = await start;
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.templateVersion).toBe(created.version + 1);
    expect(outcome.value.tasks.map((t) => t.title)).toEqual(["Test held A1", "Test held A2"]);
    const stored = await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: outcome.value.id }, select: { templateVersion: true } });
    expect(stored.templateVersion).toBe(created.version + 1);
  });
});

describe("the migration on real MySQL (Task 3)", () => {
  it("the seeded template exists once after the migration runs twice, with 11 tasks (and phase 5's five) and the PAN and address document requirements", async () => {
    // global-setup ran it once (prisma migrate deploy); run the same file again, whole, as a rerun would.
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      await conn.query(sql);
    } finally {
      await conn.end();
    }
    const seeded = await tenant.hrChecklistTemplate.findMany({ where: { OR: [{ code: "STANDARD_JOINING" }, { kind: "ONBOARDING", name: "Standard joining" }] } });
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toMatchObject({ id: SEED_ID, code: "STANDARD_JOINING", kind: "ONBOARDING", archivedAt: null });
    const tasks = await tenant.hrChecklistTemplateTask.findMany({ where: { templateId: SEED_ID }, orderBy: { sortOrder: "asc" } });
    expect(tasks.filter((t) => t.sortOrder <= 11)).toHaveLength(11);
    expect(tasks).toHaveLength(16);
    const types = await tenant.hrDocumentType.findMany({ where: { code: { in: ["PAN_CARD", "ADDRESS_PROOF"] } }, select: { id: true, code: true } });
    const typeId = (code: string) => types.find((t) => t.code === code)?.id;
    expect(typeId("PAN_CARD")).toBeTruthy();
    expect(tasks.find((t) => t.title === "Share your PAN card")!.requiresDocumentTypeId).toBe(typeId("PAN_CARD"));
    expect(tasks.find((t) => t.title === "Share your address proof")!.requiresDocumentTypeId).toBe(typeId("ADDRESS_PROOF"));
  });
});

describe("template edits on real MySQL (Task 3)", () => {
  const taskInput = (title: string) => ({
    title,
    description: null,
    ownerRole: "IT" as const,
    ownerUserId: null,
    offsetDays: 1,
    required: true,
    requiresDocumentTypeId: null
  });
  const input = (name: string, titles: string[]) => ({ kind: "ONBOARDING" as const, name, description: null, tasks: titles.map(taskInput) });

  it("two concurrent template edits give versions N+1 and N+2", async () => {
    const created = await run(() => templates.createHrChecklistTemplate(hrAdmin(), input(`Test edits ${RUN}`, ["Test original task"])));
    templateIds.push(created.id);
    const n = created.version;

    // An edit mid-flight: the template row FOR UPDATE, its tasks replaced and the version bumped, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistTemplate\` WHERE id = ${created.id} FOR UPDATE`;
      await tx.hrChecklistTemplateTask.deleteMany({ where: { templateId: created.id } });
      await tx.hrChecklistTemplateTask.createMany({
        data: ["Test held A1", "Test held A2"].map((title, i) => ({ ...taskInput(title), id: randomUUID(), templateId: created.id, sortOrder: i + 1 }))
      });
      await tx.hrChecklistTemplate.update({ where: { id: created.id }, data: { version: { increment: 1 } }, select: { id: true } });
    });
    await holder.held;
    // The second edit renames the template and keeps the ORIGINAL task list. Read before the held edit commits, that list looks
    // unchanged, and an edit that compared against it would keep the held edit's tasks (a lost update). Under the template's
    // FOR UPDATE it waits, compares against what the held edit committed, and stores its own list whole.
    const second = settled(run(() => templates.updateHrChecklistTemplate(hrAdmin(), created.id, input(`Test edits renamed ${RUN}`, ["Test original task"]))));
    await pause(300);
    holder.release();
    await holder.done;
    const outcome = await second;
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value).toMatchObject({ version: n + 2, name: `Test edits renamed ${RUN}`, taskCount: 1 });
    const stored = await tenant.hrChecklistTemplate.findUniqueOrThrow({ where: { id: created.id }, select: { version: true, name: true } });
    expect(stored).toEqual({ version: n + 2, name: `Test edits renamed ${RUN}` });
    const titles = (await tenant.hrChecklistTemplateTask.findMany({ where: { templateId: created.id }, orderBy: { sortOrder: "asc" }, select: { title: true } })).map((t) => t.title);
    expect(titles).toEqual(["Test original task"]);
    expect(await tenant.auditLog.count({ where: { action: "hr.checklist_template_updated", entityId: created.id } })).toBe(1);

    // And two real edits at once: versions n+3 and n+4, one task list.
    const both = await Promise.all([
      settled(run(() => templates.updateHrChecklistTemplate(hrAdmin(), created.id, input(`Test edits ${RUN}`, ["Test C1"])))),
      settled(run(() => templates.updateHrChecklistTemplate(hrAdmin(), created.id, input(`Test edits ${RUN}`, ["Test D1", "Test D2"]))))
    ]);
    const versions = both.flatMap((r) => (r.ok ? [r.value.version] : []));
    for (const r of both) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    expect(versions.sort((a, b) => a - b)).toEqual(versions.length === 2 ? [n + 3, n + 4] : [n + 3]);
    const final = (await tenant.hrChecklistTemplateTask.findMany({ where: { templateId: created.id }, select: { title: true } })).map((t) => t.title).sort();
    expect([["Test C1"], ["Test D1", "Test D2"]]).toContainEqual(final);
  });
});

describe("task actions on real MySQL (Task 4)", () => {
  type Status = "TODO" | "DONE" | "SKIPPED" | "BLOCKED";
  const manager = () => ({ id: ids.manager, role: "MANAGER", permissions: [] as string[], ip: "127.0.0.1" });

  /** A run written straight into the database: `tasks` in order, the open key set while OPEN. */
  async function makeRun(subject: string, tasks: Array<{ assigneeId: string | null; status?: Status }>, status: "OPEN" | "DONE" = "OPEN") {
    const runId = randomUUID();
    await tenant.hrChecklistRun.create({
      data: {
        id: runId,
        templateId: SEED_ID,
        templateVersion: 1,
        templateName: "Standard joining",
        kind: "ONBOARDING",
        subjectUserId: subject,
        anchorDate: joinDay(3),
        status,
        openKey: status === "OPEN" ? `ONBOARDING:user:${subject}` : null,
        startedById: ids.admin,
        completedAt: status === "DONE" ? new Date() : null
      },
      select: { id: true }
    });
    const taskIds = tasks.map(() => randomUUID());
    await tenant.hrChecklistTask.createMany({
      data: tasks.map((t, i) => ({
        id: taskIds[i],
        runId,
        title: `Test task ${i + 1}`,
        ownerRole: "IT" as const,
        assigneeId: t.assigneeId,
        offsetDays: 0,
        dueDate: joinDay(3),
        required: true,
        sortOrder: i + 1,
        status: t.status ?? "TODO",
        doneById: t.status === "DONE" ? ids.manager : null,
        doneAt: t.status === "DONE" ? new Date() : null
      }))
    });
    return { runId, taskIds };
  }

  const auditCount = (action: string, entityId: string) => tenant.auditLog.count({ where: { action, entityId } });

  it("two Done requests at once on real MySQL leave one DONE task and one audit row", async () => {
    const { runId, taskIds } = await makeRun(ids.joiner5, [{ assigneeId: ids.manager }, { assigneeId: ids.manager }]);
    // A first Done mid-flight: the run FOR UPDATE, the task DONE and its audit row written, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
      await tx.hrChecklistTask.update({ where: { id: taskIds[0] }, data: { status: "DONE", doneById: ids.manager, doneAt: new Date() }, select: { id: true } });
      await tx.auditLog.create({ data: { actorId: ids.manager, action: "hr.checklist_task_done", entity: "HrChecklistTask", entityId: taskIds[0], metadata: { runId, taskId: taskIds[0] } } });
    });
    await holder.held;
    const second = watched(run(() => taskActions.completeHrChecklistTask(manager(), taskIds[0], {})));
    await pause(300);
    // The second click waits on the run row.
    expect(second.state.finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await second.outcome;
    // ...then sees the committed DONE: a repeat, a success, nothing written.
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value).toMatchObject({ runStatus: "OPEN", task: { status: "DONE" } });
    expect(await auditCount("hr.checklist_task_done", taskIds[0])).toBe(1);

    // And two truly at once, on the run's last task: one audit row, and the run completes once.
    const both = await Promise.all([1, 2].map(() => settled(run(() => taskActions.completeHrChecklistTask(manager(), taskIds[1], { note: "Test done" })))));
    for (const r of both) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    expect(both.some((r) => r.ok)).toBe(true);
    const task = await tenant.hrChecklistTask.findUniqueOrThrow({ where: { id: taskIds[1] }, select: { status: true } });
    expect(task.status).toBe("DONE");
    expect(await auditCount("hr.checklist_task_done", taskIds[1])).toBe(1);
    expect(await auditCount("hr.checklist_completed", runId)).toBe(1);
  });

  it("the last two tasks completed at once complete the run exactly once", async () => {
    const { runId, taskIds } = await makeRun(ids.joiner6, [{ assigneeId: ids.manager }, { assigneeId: null }]);
    // The other last task's Done mid-flight: it ran its completion check while this task was still TODO, so it did not complete.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
      await tx.hrChecklistTask.update({ where: { id: taskIds[0] }, data: { status: "DONE", doneById: ids.manager, doneAt: new Date() }, select: { id: true } });
    });
    await holder.held;
    const second = watched(run(() => taskActions.completeHrChecklistTask(hr(), taskIds[1], {})));
    await pause(300);
    expect(second.state.finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await second.outcome;
    // Under the run lock it reads the first one's committed DONE, so IT completes the run.
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.runStatus).toBe("DONE");
    const stored = await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true, openKey: true, completedAt: true } });
    expect(stored).toMatchObject({ status: "DONE", openKey: null });
    expect(stored.completedAt).not.toBeNull();
    expect(await auditCount("hr.checklist_completed", runId)).toBe(1);

    // And truly at once, through the services.
    const again = await makeRun(ids.joiner7, [{ assigneeId: ids.manager }, { assigneeId: null }]);
    const results = await Promise.all([
      settled(run(() => taskActions.completeHrChecklistTask(manager(), again.taskIds[0], {}))),
      settled(run(() => taskActions.completeHrChecklistTask(hr(), again.taskIds[1], {})))
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results.flatMap((r) => (r.ok ? [r.value.runStatus] : [])).sort()).toEqual(["DONE", "OPEN"]);
    expect(await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: again.runId }, select: { status: true } })).toEqual({ status: "DONE" });
    expect(await auditCount("hr.checklist_completed", again.runId)).toBe(1);
  });

  it("an action racing a cancel waits for it and then answers 409 HR_CHECKLIST_RUN_CLOSED; nothing is written", async () => {
    const { runId, taskIds } = await makeRun(ids.joiner8, [{ assigneeId: ids.manager }]);
    // A cancel mid-flight (cancelHrChecklistRun's writes): the run FOR UPDATE, CANCELLED, the open key cleared, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
      await tx.hrChecklistRun.update({
        where: { id: runId },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: ids.admin, cancelReason: "Test cancelled", openKey: null },
        select: { id: true }
      });
    });
    await holder.held;
    const action = watched(run(() => taskActions.completeHrChecklistTask(manager(), taskIds[0], {})));
    await pause(300);
    expect(action.state.finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await action.outcome;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_RUN_CLOSED" });
    expect(await tenant.hrChecklistTask.findUniqueOrThrow({ where: { id: taskIds[0] }, select: { status: true, doneById: true } })).toEqual({ status: "TODO", doneById: null });
    expect(await auditCount("hr.checklist_task_done", taskIds[0])).toBe(0);
  });

  it("a reopen racing another reopen of the same task sees it reopened: one audit row, the run OPEN once", async () => {
    const { runId, taskIds } = await makeRun(ids.joiner9, [{ assigneeId: ids.manager, status: "DONE" }], "DONE");
    // The first reopen mid-flight: the run FOR UPDATE, the task TODO, the run OPEN with its open key, audited, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
      await tx.hrChecklistTask.update({ where: { id: taskIds[0] }, data: { status: "TODO", doneById: null, doneAt: null }, select: { id: true } });
      await tx.hrChecklistRun.update({ where: { id: runId }, data: { status: "OPEN", completedAt: null, openKey: `ONBOARDING:user:${ids.joiner9}` }, select: { id: true } });
      await tx.auditLog.create({ data: { actorId: ids.admin, action: "hr.checklist_task_reopened", entity: "HrChecklistTask", entityId: taskIds[0], metadata: { runId, taskId: taskIds[0] } } });
    });
    await holder.held;
    const second = watched(run(() => taskActions.reopenHrChecklistTask(hr(), taskIds[0])));
    await pause(300);
    expect(second.state.finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await second.outcome;
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value).toMatchObject({ runStatus: "OPEN", task: { status: "TODO" } });
    expect(await auditCount("hr.checklist_task_reopened", taskIds[0])).toBe(1);
    expect(await auditCount("hr.checklist_reopened", runId)).toBe(0);
    expect(await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true, openKey: true } })).toEqual({
      status: "OPEN",
      openKey: `ONBOARDING:user:${ids.joiner9}`
    });
  });

  it("a reopen racing a newer start for the same person is 409 HR_CHECKLIST_RUN_EXISTS (or HR_REQUEST_BUSY) and leaves the finished run as it was", async () => {
    const old = await makeRun(ids.joiner10, [{ assigneeId: ids.manager, status: "DONE" }], "DONE");
    // A new start for the same person mid-flight: its run row (and open key) inserted, not committed.
    const holder = holdTransaction((tx) =>
      run(() =>
        runs.startHrChecklistRunTx(tx, { templateId: SEED_ID, kind: "ONBOARDING", subjectUserId: ids.joiner10, anchorDate: joinDay(3).toISOString().slice(0, 10), actorId: ids.admin })
      )
    );
    await holder.held;
    const reopen = settled(run(() => taskActions.reopenHrChecklistTask(hr(), old.taskIds[0])));
    await pause(300);
    holder.release();
    const started = await holder.done;
    const outcome = await reopen;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_CHECKLIST_RUN_EXISTS|HR_REQUEST_BUSY)$/) });
    expect(await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: old.runId }, select: { status: true, openKey: true } })).toEqual({ status: "DONE", openKey: null });
    expect(await tenant.hrChecklistTask.findUniqueOrThrow({ where: { id: old.taskIds[0] }, select: { status: true } })).toEqual({ status: "DONE" });
    expect(await auditCount("hr.checklist_task_reopened", old.taskIds[0])).toBe(0);
    // The new run is the one open run.
    expect(await tenant.hrChecklistRun.findMany({ where: { subjectUserId: ids.joiner10, status: "OPEN" }, select: { id: true } })).toEqual([{ id: started.runId }]);
    // A reopen with the new run in place is refused the same way, without any race.
    const plain = await settled(run(() => taskActions.reopenHrChecklistTask(hr(), old.taskIds[0])));
    expect(plain.ok).toBe(false);
    if (!plain.ok) expect(plain.error).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_RUN_EXISTS" });
  });
});

describe("the subject sync on real MySQL (Task 5)", () => {
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const plus = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
  const manager = () => ({ id: ids.manager, role: "MANAGER", permissions: [] as string[], ip: "127.0.0.1" });
  type Status = "TODO" | "DONE" | "SKIPPED" | "BLOCKED";

  /** A joining run written straight in, anchored on the person's join date: one task per [ownerRole, offset, status, assignee]. */
  async function joiningRun(subject: string, anchor: Date, tasks: Array<[string, number, Status, string | null]>) {
    const runId = randomUUID();
    await tenant.hrChecklistRun.create({
      data: {
        id: runId,
        templateId: SEED_ID,
        templateVersion: 1,
        templateName: "Standard joining",
        kind: "ONBOARDING",
        subjectUserId: subject,
        anchorDate: anchor,
        status: "OPEN",
        openKey: `ONBOARDING:user:${subject}`,
        startedById: ids.admin
      },
      select: { id: true }
    });
    const taskIds = tasks.map(() => randomUUID());
    await tenant.hrChecklistTask.createMany({
      data: tasks.map(([ownerRole, offsetDays, status, assigneeId], i) => ({
        id: taskIds[i],
        runId,
        title: `Test task ${i + 1}`,
        ownerRole: ownerRole as never,
        assigneeId,
        offsetDays,
        dueDate: plus(anchor, offsetDays),
        required: true,
        sortOrder: i + 1,
        status,
        doneById: status === "DONE" ? ids.manager : null,
        doneAt: status === "DONE" ? new Date() : null
      }))
    });
    return { runId, taskIds };
  }

  const dueOf = async (taskId: string) => dayKey((await tenant.hrChecklistTask.findUniqueOrThrow({ where: { id: taskId }, select: { dueDate: true } })).dueDate);

  it("a user PATCH moving the join date while the assignee completes a task on real MySQL ends consistent with no deadlock: the task is DONE with its old date, and the open ones moved (Review Focus 3)", async () => {
    const oldAnchor = joinDay(3);
    const newAnchor = joinDay(17);
    const { runId, taskIds } = await joiningRun(ids.joiner11, oldAnchor, [
      ["IT", 0, "TODO", ids.manager],
      ["IT", 2, "TODO", ids.manager],
      ["MANAGER", 5, "BLOCKED", ids.manager]
    ]);
    // The assignee's Done mid-flight (completeHrChecklistTask's writes): the run FOR UPDATE, the task DONE and audited, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${runId} FOR UPDATE`;
      await tx.hrChecklistTask.update({ where: { id: taskIds[0] }, data: { status: "DONE", doneById: ids.manager, doneAt: new Date() }, select: { id: true } });
      await tx.auditLog.create({ data: { actorId: ids.manager, action: "hr.checklist_task_done", entity: "HrChecklistTask", entityId: taskIds[0], metadata: { runId, taskId: taskIds[0] } } });
    });
    await holder.held;
    // The user PATCH commits its new join date (its own transaction, the person's User row FOR UPDATE)...
    await run(() =>
      hrSubjectTransaction(async (tx) => {
        await lockProfileSubject(tx, ids.joiner11);
        await tx.user.update({ where: { id: ids.joiner11 }, data: { joinDate: newAnchor }, select: { id: true } });
      }, () => new Error("busy"))
    );
    // ...then runs the sync after its commit, which waits for the Done on the run row.
    const synced = watched(run(() => sync.syncHrChecklistSubject(ids.joiner11)));
    await pause(300);
    expect(synced.state.finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await synced.outcome;
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value).toEqual({ runs: 1, redated: 2, reassigned: 0 });

    // The task done meanwhile keeps its old date; the open ones count from the new join date.
    expect(await tenant.hrChecklistTask.findUniqueOrThrow({ where: { id: taskIds[0] }, select: { status: true } })).toEqual({ status: "DONE" });
    expect(await dueOf(taskIds[0])).toBe(dayKey(oldAnchor));
    expect(await dueOf(taskIds[1])).toBe(dayKey(plus(newAnchor, 2)));
    expect(await dueOf(taskIds[2])).toBe(dayKey(plus(newAnchor, 5)));
    expect(dayKey((await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: runId }, select: { anchorDate: true } })).anchorDate)).toBe(dayKey(newAnchor));
    const redated = await tenant.auditLog.findMany({ where: { action: "hr.checklist_redated", entityId: runId }, select: { metadata: true, actorType: true, actorId: true } });
    expect(redated).toEqual([{ metadata: { runId, tasks: 2 }, actorType: "SYSTEM", actorId: null }]);
    // Saving the same date again writes nothing.
    expect(await run(() => sync.syncHrChecklistSubject(ids.joiner11))).toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(await tenant.auditLog.count({ where: { action: "hr.checklist_redated", entityId: runId } })).toBe(1);
  });

  it("a sync waits for an uncommitted join-date or manager change on the person, then counts from what committed", async () => {
    const anchor = joinDay(3);
    const newAnchor = joinDay(10);
    const { taskIds } = await joiningRun(ids.joiner12, anchor, [
      ["IT", 1, "TODO", ids.manager],
      ["MANAGER", 5, "TODO", ids.manager]
    ]);
    // A user PATCH mid-flight: the person's User row FOR UPDATE, a new join date and manager written, not committed.
    const holder = holdTransaction(async (tx) => {
      await lockProfileSubject(tx, ids.joiner12, undefined, ids.manager2);
      await tx.user.update({ where: { id: ids.joiner12 }, data: { joinDate: newAnchor, managerId: ids.manager2 }, select: { id: true } });
    });
    await holder.held;
    // A sync for the same person (an earlier save's hook, or the digest's reconcile) arrives meanwhile.
    const synced = watched(run(() => sync.syncHrChecklistSubject(ids.joiner12)));
    await pause(300);
    // Its share lock on the person waits for the change to commit.
    expect(synced.state.finished).toBe(false);
    holder.release();
    await holder.done;
    const outcome = await synced.outcome;
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value).toEqual({ runs: 1, redated: 2, reassigned: 1 });
    expect(await dueOf(taskIds[0])).toBe(dayKey(plus(newAnchor, 1)));
    expect(await tenant.hrChecklistTask.findUniqueOrThrow({ where: { id: taskIds[1] }, select: { assigneeId: true, assigneeSource: true } })).toEqual({
      assigneeId: ids.manager2,
      assigneeSource: "AUTO"
    });
  });

  it("the PATCH write path racing the assignee's Done, many times over, never deadlocks: each side succeeds or is 409 HR_REQUEST_BUSY, and the open tasks end on the last join date", async () => {
    const anchor = joinDay(3);
    const rounds = 6;
    const { runId, taskIds } = await joiningRun(
      ids.joiner13,
      anchor,
      Array.from({ length: rounds + 1 }, (_, i) => ["IT", i, "TODO" as Status, ids.manager] as [string, number, Status, string | null])
    );
    const patchThenSync = async (date: Date) => {
      await run(() =>
        hrSubjectTransaction(async (tx) => {
          await lockProfileSubject(tx, ids.joiner13);
          await tx.user.update({ where: { id: ids.joiner13 }, data: { joinDate: date }, select: { id: true } });
        }, () => Object.assign(new Error("busy"), { statusCode: 409, code: "USER_BUSY" }))
      );
      return run(() => sync.syncHrChecklistSubject(ids.joiner13));
    };
    let last = anchor;
    for (let i = 0; i < rounds; i++) {
      last = joinDay(4 + i);
      const results = await Promise.all([settled(patchThenSync(last)), settled(run(() => taskActions.completeHrChecklistTask(manager(), taskIds[i], {})))]);
      for (const r of results) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_REQUEST_BUSY|USER_BUSY)$/) });
    }
    // Quiet now: one more sync settles anything a busy round left, and the run agrees with the person.
    await run(() => sync.syncHrChecklistSubject(ids.joiner13));
    const stored = await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: runId }, select: { anchorDate: true, status: true } });
    expect(stored).toMatchObject({ status: "OPEN" });
    expect(dayKey(stored.anchorDate)).toBe(dayKey(last));
    const rows = await tenant.hrChecklistTask.findMany({ where: { runId }, select: { status: true, offsetDays: true, dueDate: true } });
    for (const t of rows.filter((r) => r.status === "TODO")) expect(dayKey(t.dueDate)).toBe(dayKey(plus(last, t.offsetDays)));
    expect(rows.filter((r) => r.status === "TODO").length).toBeGreaterThan(0);
  });
});

describe("the overdue digest on real MySQL (Task 6)", () => {
  /**
   * A client whose hrChecklistTask.updateMany (only the digest's claim uses it) waits until `n` claims have arrived, so
   * every digest has read its candidates before any claims: the race is real, not a matter of timing. Later claims pass.
   */
  function claimBarrier(n: number) {
    let arrived = 0;
    let opened = false;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const timer = setTimeout(open, 10_000);
    const wait = async () => {
      arrived += 1;
      if (arrived >= n && !opened) {
        opened = true;
        clearTimeout(timer);
        open();
      }
      await gate;
    };
    const delegate = new Proxy(tenant.hrChecklistTask, {
      get(target, prop) {
        if (prop === "updateMany") {
          return async (args: Prisma.HrChecklistTaskUpdateManyArgs) => {
            await wait();
            return target.updateMany(args);
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    const client = new Proxy(tenant, {
      get(target, prop) {
        if (prop === "hrChecklistTask") return delegate;
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    return { client, raced: () => opened };
  }

  it("the digest claims with a conditional update on real MySQL: two runs at once notify each assignee once", async () => {
    const today = todayKeyFor(new Date(), null, serverTimezone);
    const dayAt = (n: number) => new Date(Date.parse(`${today}T00:00:00.000Z`) + n * 86_400_000);
    await addUser("digestJoiner", "EMPLOYEE", { joinDate: dayAt(-10), managerId: ids.manager });
    await addUser("digestIt", "EMPLOYEE");
    // Drain: whatever earlier tests left overdue is claimed now, so the two digests below see only this run's tasks.
    await run(() => digest.runHrChecklistDigest());
    sent.notices = [];

    const runId = randomUUID();
    await tenant.hrChecklistRun.create({
      data: {
        id: runId,
        templateId: SEED_ID,
        templateVersion: 1,
        templateName: "Standard joining",
        kind: "ONBOARDING",
        subjectUserId: ids.digestJoiner,
        anchorDate: dayAt(-10),
        status: "OPEN",
        openKey: `ONBOARDING:user:${ids.digestJoiner}`,
        startedById: ids.hr
      },
      select: { id: true }
    });
    // One task per recipient: the joiner's own, IT's, and one in the HR queue.
    const owners: Array<[HrChecklistOwnerRole, string | null, number]> = [
      ["EMPLOYEE", ids.digestJoiner, 2],
      ["IT", ids.digestIt, 3],
      ["HR", null, 4]
    ];
    const taskIds = owners.map(() => randomUUID());
    await tenant.hrChecklistTask.createMany({
      data: owners.map(([ownerRole, assigneeId, offsetDays], i) => ({
        id: taskIds[i],
        runId,
        title: `Test digest task ${i + 1}`,
        ownerRole,
        assigneeId,
        offsetDays,
        dueDate: dayAt(-10 + offsetDays),
        required: true,
        sortOrder: i + 1
      }))
    });

    const barrier = claimBarrier(2);
    const both = await Promise.all([
      runInTenant(barrier.client, () => digest.runHrChecklistDigest(), ORG, "hr-checklists-integration"),
      runInTenant(barrier.client, () => digest.runHrChecklistDigest(), ORG, "hr-checklists-integration")
    ]);

    // Both digests reached the claim with the same candidates before either claimed.
    expect(barrier.raced()).toBe(true);
    expect(both[0].claimed + both[1].claimed).toBe(3);
    const rows = await tenant.hrChecklistTask.findMany({ where: { runId }, select: { lastRemindedOn: true } });
    for (const r of rows) expect(r.lastRemindedOn?.toISOString().slice(0, 10)).toBe(today);
    const toUser = (id: string) => sent.notices.filter((n) => n.userId === id);
    expect(toUser(ids.digestJoiner).map((n) => n.title)).toEqual(["You have overdue checklist tasks"]);
    expect(toUser(ids.digestIt).map((n) => n.title)).toEqual(["You have overdue checklist tasks"]);
    // HR (HR and HR_ADMIN both hold hr:view and hr:manage in one role) is told once about the queue task.
    for (const id of [ids.hr, ids.admin]) expect(toUser(id).map((n) => n.title)).toEqual(["Some checklist tasks are overdue and have no owner"]);
    for (const n of sent.notices) expect(n.category).toBe("hr.checklist_overdue");

    // A third digest the same day claims nothing.
    sent.notices = [];
    expect(await run(() => digest.runHrChecklistDigest())).toMatchObject({ claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    expect(sent.notices).toEqual([]);
  });
});

describe("pre-joiner runs on real MySQL (plan 4b Task 4)", () => {
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const plus = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
  const preJoinerIds: string[] = [];

  /** A pre-joiner written straight in (invented data; no personal email or phone needed here). */
  async function addPreJoiner(plannedJoinDate: Date): Promise<string> {
    const row = await tenant.hrPreJoiner.create({
      data: { name: "Checklists Joiner Test", plannedJoinDate, managerId: ids.manager, createdById: ids.admin },
      select: { id: true }
    });
    preJoinerIds.push(row.id);
    return row.id;
  }

  afterAll(async () => {
    const runRows = await tenant.hrChecklistRun.findMany({ where: { preJoinerId: { in: preJoinerIds } }, select: { id: true } });
    const runIds = runRows.map((r) => r.id);
    const taskRows = await tenant.hrChecklistTask.findMany({ where: { runId: { in: runIds } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entityId: { in: [...runIds, ...taskRows.map((t) => t.id), ...preJoinerIds] } } });
    await tenant.hrChecklistTask.deleteMany({ where: { runId: { in: runIds } } });
    await tenant.hrChecklistRun.deleteMany({ where: { id: { in: runIds } } });
    await tenant.hrPreJoiner.deleteMany({ where: { id: { in: preJoinerIds } } });
  });

  it("two starts for the same pre-joiner at once leave one OPEN run; the loser gets 409 HR_CHECKLIST_RUN_EXISTS or HR_REQUEST_BUSY", async () => {
    const asha = await addPreJoiner(joinDay(5));
    // Deterministic: a start mid-flight (the pre-joiner share-locked first, the run inserted, not committed) while a second arrives.
    const holder = holdTransaction(async (tx) =>
      run(async () => {
        await lockHrPreJoiner(tx, asha, "share");
        return runs.startHrChecklistRunTx(tx, {
          templateId: SEED_ID,
          kind: "ONBOARDING",
          subject: { kind: "preJoiner", id: asha },
          anchorDate: dayKey(joinDay(5)),
          actorId: ids.admin
        });
      })
    );
    await holder.held;
    const second = settled(run(() => runs.startHrChecklistRun(hr(), { templateId: SEED_ID, preJoinerId: asha })));
    await pause(300);
    holder.release();
    const first = await holder.done;
    const outcome = await second;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_CHECKLIST_RUN_EXISTS|HR_REQUEST_BUSY)$/) });
    const open = await tenant.hrChecklistRun.findMany({ where: { preJoinerId: asha, status: "OPEN" }, select: { id: true, openKey: true, subjectUserId: true } });
    expect(open).toEqual([{ id: first.runId, openKey: `ONBOARDING:prejoiner:${asha}`, subjectUserId: null }]);
    // The eleven, and phase 5's without the assets task: that module is off here.
    expect(await tenant.hrChecklistTask.count({ where: { runId: first.runId } })).toBe(15);
    // Her EMPLOYEE tasks wait in the HR queue; her MANAGER tasks went to her manager.
    const owners = await tenant.hrChecklistTask.findMany({ where: { runId: first.runId }, select: { ownerRole: true, assigneeId: true } });
    for (const t of owners) expect(t.assigneeId).toBe(t.ownerRole === "MANAGER" ? ids.manager : null);

    // And truly at once, through the route-level service, for a second pre-joiner.
    const ravi = await addPreJoiner(joinDay(6));
    const results = await Promise.all([
      settled(run(() => runs.startHrChecklistRun(hr(), { templateId: SEED_ID, preJoinerId: ravi }))),
      settled(run(() => runs.startHrChecklistRun(hrAdmin(), { templateId: SEED_ID, preJoinerId: ravi })))
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    for (const r of results) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_CHECKLIST_RUN_EXISTS|HR_REQUEST_BUSY)$/) });
    expect(await tenant.hrChecklistRun.count({ where: { preJoinerId: ravi } })).toBe(1);
  });

  it("a pre-joiner edit moving the planned date while HR completes one of her tasks on real MySQL ends consistent with no deadlock", async () => {
    const oldAnchor = joinDay(4);
    const newAnchor = joinDay(18);
    const asha = await addPreJoiner(oldAnchor);
    const started = await run(() => runs.startHrChecklistRun(hr(), { templateId: SEED_ID, preJoinerId: asha }));
    const taskRows = await tenant.hrChecklistTask.findMany({ where: { runId: started.id }, orderBy: { sortOrder: "asc" }, select: { id: true, offsetDays: true, ownerRole: true } });
    const welcome = taskRows[0];
    // HR's Done mid-flight (completeHrChecklistTask's writes): the run FOR UPDATE, the task DONE and audited, not committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${started.id} FOR UPDATE`;
      await tx.hrChecklistTask.update({ where: { id: welcome.id }, data: { status: "DONE", doneById: ids.hr, doneAt: new Date() }, select: { id: true } });
      await tx.auditLog.create({ data: { actorId: ids.hr, action: "hr.checklist_task_done", entity: "HrChecklistTask", entityId: welcome.id, metadata: { runId: started.id, taskId: welcome.id } } });
    });
    await holder.held;
    // The pre-joiner edit commits (the pre-joiner FOR UPDATE), then its post-commit sync waits for the Done on the run row.
    const edit = watched(run(() => preJoinerService.updateHrPreJoiner(hr(), asha, { plannedJoinDate: dayKey(newAnchor) })));
    await pause(300);
    expect(edit.state.finished).toBe(false);
    expect(dayKey((await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: asha }, select: { plannedJoinDate: true } })).plannedJoinDate)).toBe(dayKey(newAnchor));
    holder.release();
    await holder.done;
    const outcome = await edit.outcome;
    expect(outcome.ok).toBe(true);

    const stored = await tenant.hrChecklistTask.findMany({
      where: { runId: started.id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, status: true, offsetDays: true, dueDate: true, requiresDocumentTypeId: true }
    });
    const done = stored.find((t) => t.id === welcome.id)!;
    expect(done.status).toBe("DONE");
    expect(dayKey(done.dueDate)).toBe(dayKey(plus(oldAnchor, done.offsetDays)));
    for (const t of stored.filter((r) => r.status === "TODO")) expect(dayKey(t.dueDate)).toBe(dayKey(plus(newAnchor, t.offsetDays)));
    const redated = await tenant.auditLog.findMany({ where: { action: "hr.checklist_redated", entityId: started.id }, select: { metadata: true, actorType: true, actorId: true } });
    expect(redated).toEqual([{ metadata: { runId: started.id, tasks: 14 }, actorType: "SYSTEM", actorId: null }]);

    // And many times over, truly at once: each side succeeds or is 409 HR_REQUEST_BUSY, never a deadlock or a 500.
    // Tasks with no document requirement (a document task waits for its check, D9).
    const open = stored.filter((t) => t.status === "TODO" && t.requiresDocumentTypeId === null).map((t) => t.id);
    let last = newAnchor;
    for (let i = 0; i < 5; i++) {
      last = joinDay(20 + i);
      const results = await Promise.all([
        settled(run(() => preJoinerService.updateHrPreJoiner(hr(), asha, { plannedJoinDate: dayKey(last) }))),
        settled(run(() => taskActions.completeHrChecklistTask(hrAdmin(), open[i], {})))
      ]);
      for (const r of results) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    }
    // Quiet now: one more sync settles anything a busy round left, and the run agrees with the pre-joiner.
    await run(() => sync.syncHrPreJoinerChecklist(asha));
    const run2 = await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: started.id }, select: { anchorDate: true, status: true } });
    expect(run2.status).toBe("OPEN");
    expect(dayKey(run2.anchorDate)).toBe(dayKey(last));
    const rows = await tenant.hrChecklistTask.findMany({ where: { runId: started.id }, select: { status: true, offsetDays: true, dueDate: true } });
    for (const t of rows.filter((r) => r.status === "TODO")) expect(dayKey(t.dueDate)).toBe(dayKey(plus(last, t.offsetDays)));
  });
});
