/**
 * HRMS phase 4a, Task 4: the checklist task actions, the run's completion and its reopening
 * (services/hr-checklists/task.service.ts; plan 4a D5, D7, D9, D11, D12, D14) against the in-memory
 * tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context (runInTenant). The HRMS
 * gate and status are mocked with mutable switches; the in-app notice goes through the REAL
 * notify.service with dispatchInAppToMany wrapped in a spy, and the mailer is mocked (the dev box sends
 * real mail). "Today" is pinned to 2026-12-15 (server zone). Invented names and ids only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addChecklistDocTypes, addRun, day, TYPE } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, onboardingOn: true, documentsOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: {
      core: gate.coreOn,
      documents: gate.coreOn && gate.documentsOn,
      onboarding: gate.coreOn && gate.onboardingOn,
      offboarding: false,
      payroll: false
    },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "onboarding" && !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "offboarding" || module === "payroll") throw new Err(403, "Not switched on.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

/** The real dispatchInAppToMany, spied: each call records whether a transaction was still open when it ran. */
const notices = vi.hoisted(() => ({ calls: [] as Array<{ userIds: string[]; category: string; title: string; body: string; link?: string; inTx: boolean }>, inTx: false }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchInAppToMany: vi.fn(async (args: { userIds: string[]; category: string; title: string; body: string; link?: string }) => {
      notices.calls.push({ ...args, userIds: [...args.userIds], inTx: notices.inTx });
      return real.dispatchInAppToMany(args as never);
    })
  };
});

const svc = await import("../../src/services/hr-checklists/task.service.js");
const views = await import("../../src/services/hr-checklists/run-views.js");
const { redatedHrChecklistTasks } = await import("../../src/services/hr-checklists/checklist-rules.js");

const ORG = "org-1";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let logged: string[];

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const ASHA = () => actor("asha", "EMPLOYEE");
const RAVI = () => actor("ravi", "MANAGER");
const ITTY = () => actor("itty", "EMPLOYEE");
const IVAN = () => actor("ivan", "EMPLOYEE");
const ADMIN = () => actor("adam", "ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const complete = (who: ReturnType<typeof actor>, taskId: string, body: unknown = {}) => run(() => svc.completeHrChecklistTask(who, taskId, body));
const block = (who: ReturnType<typeof actor>, taskId: string, body: unknown = { note: "Test waiting on stock" }) => run(() => svc.blockHrChecklistTask(who, taskId, body));
const reopen = (who: ReturnType<typeof actor>, taskId: string) => run(() => svc.reopenHrChecklistTask(who, taskId));
const skip = (who: ReturnType<typeof actor>, taskId: string, body: unknown = { note: "Test not needed" }) => run(() => svc.skipHrChecklistTask(who, taskId, body));
const edit = (who: ReturnType<typeof actor>, taskId: string, body: unknown) => run(() => svc.editHrChecklistTask(who, taskId, body));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** Let background work (runInBackground) finish. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

const audits = (prefix = "hr.checklist_") => world.auditLog.filter((a) => String(a.action).startsWith(prefix));
const taskRow = (id: string) => world.hrChecklistTask.find((t) => t.id === id)!;
const runRow = (id: string) => world.hrChecklistRun.find((r) => r.id === id)!;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Asha's joining run: anchor 2026-12-18. [0] her PAN task, [1] IT's laptop task, [2] her manager's check-in. */
function ashaRun(overrides: { status?: "OPEN" | "DONE" | "CANCELLED"; subjectUserId?: string } = {}) {
  return addRun(world, {
    subjectUserId: overrides.subjectUserId ?? "asha",
    anchorDate: "2026-12-18",
    status: overrides.status,
    tasks: [
      { title: "Share your PAN card", ownerRole: "EMPLOYEE", assigneeId: overrides.subjectUserId ?? "asha", offsetDays: 0, dueDate: "2026-12-18", requiresDocumentTypeId: TYPE.pan },
      { title: "Prepare the laptop and work accounts", ownerRole: "IT", assigneeId: "itty", offsetDays: -2, dueDate: "2026-12-16" },
      { title: "First-week check-in", ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-23" }
    ]
  });
}

function addDoc(userId: string, typeId: string, status: string, extra: Record<string, unknown> = {}) {
  world.hrDocument.push({
    id: `doc-${world.hrDocument.length + 1}`,
    userId,
    typeId,
    status,
    deletedAt: null,
    purgedAt: null,
    fileName: "test-scan.pdf",
    createdAt: new Date("2026-12-10T00:00:00Z"),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...extra
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", joinDate: day("2026-12-18"), managerId: "ravi" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", joinDate: day("2026-12-10") });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  addHrUser(world, { id: "itty", role: "EMPLOYEE", name: "Itty Test" });
  addHrUser(world, { id: "ivan", role: "EMPLOYEE", name: "Ivan Test" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Bot Test", isAgent: true });
  addChecklistDocTypes(world);
  const built = hrWorldClient(world);
  client = built.client;
  raw = built.raw;
  const transaction = client.$transaction;
  client.$transaction = (fn: (tx: unknown) => Promise<unknown>) =>
    transaction(async (tx: unknown) => {
      notices.inTx = true;
      try {
        return await fn(tx);
      } finally {
        notices.inTx = false;
      }
    });
  gate.coreOn = true;
  gate.onboardingOn = true;
  gate.documentsOn = true;
  notices.calls = [];
  notices.inTx = false;
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
});

describe("done, and repeating it", () => {
  it("the assignee completes their task with a note; the audit carries ids only; a second Done returns the same view and writes no second audit row (Review Focus 3)", async () => {
    const { runId, taskIds } = ashaRun();
    const first = await complete(ITTY(), taskIds[1], { note: "Test laptop handed over" });
    expect(first.runStatus).toBe("OPEN");
    expect(first.task).toMatchObject({ id: taskIds[1], status: "DONE", note: "Test laptop handed over", dueState: "done", doneBy: { id: "itty", name: "Itty Test" } });
    expect(taskRow(taskIds[1])).toMatchObject({ status: "DONE", doneById: "itty" });
    const rows = audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: "itty", action: "hr.checklist_task_done", entity: "HrChecklistTask", entityId: taskIds[1], metadata: { runId, taskId: taskIds[1] } });
    expect(JSON.stringify(rows)).not.toMatch(/Test laptop|Prepare the laptop|Itty Test|2026-12-16/);

    const second = await complete(ITTY(), taskIds[1], { note: "Test a different note" });
    expect(second).toEqual(first);
    expect(taskRow(taskIds[1]).note).toBe("Test laptop handed over");
    expect(audits()).toHaveLength(1);
    // Nothing logged names the task or the note.
    expect(logged.join("\n")).not.toMatch(/Test laptop|Prepare the laptop/);
  });

  it("Done refuses hidden formatting and a one-letter note; a blank note is no note", async () => {
    const { taskIds } = ashaRun();
    await expect(complete(ITTY(), taskIds[1], { note: "Test‮hidden" })).rejects.toThrow();
    await expect(complete(ITTY(), taskIds[1], { note: "x" })).rejects.toThrow();
    await expect(complete(ITTY(), taskIds[1], { note: "Test", actorId: "hal" })).rejects.toThrow();
    expect(taskRow(taskIds[1]).status).toBe("TODO");
    const done = await complete(ITTY(), taskIds[1], { note: "   " });
    expect(done.task.note).toBeNull();
  });
});

describe("who may act (D5)", () => {
  it("someone who is neither the assignee nor hr:manage gets 404 HR_CHECKLIST_TASK_NOT_FOUND for every action, the same as an unknown id", async () => {
    const { taskIds } = ashaRun();
    const unknown = await refusedWith(complete(ITTY(), "no-such-task"));
    expect(unknown).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND", message: "Checklist task not found." });
    for (const who of [IVAN(), ADMIN(), RAVI()]) {
      const attempts = [
        complete(who, taskIds[1]),
        block(who, taskIds[1]),
        reopen(who, taskIds[1]),
        skip(who, taskIds[1]),
        edit(who, taskIds[1], { dueDate: "2026-12-20" })
      ];
      for (const attempt of attempts) {
        const e = await refusedWith(attempt);
        expect({ statusCode: e.statusCode, code: e.code, message: e.message }).toEqual({ statusCode: unknown.statusCode, code: unknown.code, message: unknown.message });
      }
    }
    // An id longer than any column names nothing either.
    expect(await refusedWith(complete(HR(), "x".repeat(192)))).toMatchObject({ code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    expect(taskRow(taskIds[1]).status).toBe("TODO");
    expect(audits()).toHaveLength(0);
  });

  it("an assignee who is no longer an active human may not act; HR may", async () => {
    const { taskIds } = ashaRun();
    world.user.find((u) => u.id === "itty")!.status = "INACTIVE";
    expect(await refusedWith(complete(ITTY(), taskIds[1]))).toMatchObject({ code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    expect((await complete(HR(), taskIds[1])).task).toMatchObject({ status: "DONE", doneBy: { id: "hal" } });
  });

  it("an assignee spelled in another case is the same person (sameUserId), and the stored ids are the canonical ones", async () => {
    const { taskIds } = ashaRun();
    const done = await complete(actor("ITTY", "EMPLOYEE"), taskIds[1]);
    expect(done.task.status).toBe("DONE");
    expect(taskRow(taskIds[1]).doneById).toBe("itty");
    expect(audits()[0].actorId).toBe("itty");
  });
});

describe("the document gate (D9)", () => {
  it("a PAN task cannot be done while the PAN card is missing or only uploaded, can once verified, and can with documents switched off (D9)", async () => {
    const { taskIds } = ashaRun();
    const missing = await refusedWith(complete(ASHA(), taskIds[0]));
    expect(missing).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_DOCUMENT_MISSING", message: "This task needs the document on file and checked by HR first." });
    // Rejected, deleted and purged rows count for nothing.
    addDoc("asha", TYPE.pan, "REJECTED");
    addDoc("asha", TYPE.pan, "VERIFIED", { deletedAt: new Date("2026-12-11T00:00:00Z") });
    addDoc("asha", TYPE.pan, "VERIFIED", { purgedAt: new Date("2026-12-11T00:00:00Z") });
    expect(await refusedWith(complete(ASHA(), taskIds[0]))).toMatchObject({ code: "HR_CHECKLIST_DOCUMENT_MISSING" });
    // Someone else's PAN card is not hers.
    addDoc("ivan", TYPE.pan, "VERIFIED");
    expect(await refusedWith(complete(ASHA(), taskIds[0]))).toMatchObject({ code: "HR_CHECKLIST_DOCUMENT_MISSING" });
    addDoc("asha", TYPE.pan, "PENDING");
    expect(await refusedWith(complete(HR(), taskIds[0]))).toMatchObject({ code: "HR_CHECKLIST_DOCUMENT_MISSING" });
    expect(audits()).toHaveLength(0);
    world.hrDocument.find((d) => d.userId === "asha" && d.status === "PENDING")!.status = "VERIFIED";
    const done = await complete(ASHA(), taskIds[0]);
    expect(done.task).toMatchObject({ status: "DONE", documentRequirement: { typeName: "PAN card", state: "verified" } });
    // S6: words only, never a document id or a file name.
    expect(JSON.stringify(done)).not.toMatch(/doc-\d|test-scan/);

    // Documents switched off: the state is still shown, and Done is allowed.
    const other = ashaRun({ subjectUserId: "ivan" });
    world.hrDocument.length = 0;
    gate.documentsOn = false;
    const off = await complete(IVAN(), other.taskIds[0]);
    expect(off.task).toMatchObject({ status: "DONE", documentRequirement: { typeName: "PAN card", state: "missing" } });
  });

  it("NOT_REQUIRED counts as verified; a requirement whose type became MEDICAL gates only a viewer who may see it named", async () => {
    const { taskIds } = ashaRun();
    addDoc("asha", TYPE.pan, "NOT_REQUIRED");
    expect((await complete(ASHA(), taskIds[0])).task.status).toBe("DONE");

    const other = ashaRun({ subjectUserId: "ivan" });
    world.hrChecklistTask.find((t) => t.id === other.taskIds[1])!.requiresDocumentTypeId = TYPE.medical;
    world.hrChecklistTask.find((t) => t.id === other.taskIds[2])!.requiresDocumentTypeId = TYPE.medical;
    // The IT assignee never learns a health document is involved: no requirement shown, no refusal naming one.
    const it = await complete(ITTY(), other.taskIds[1]);
    expect(it.task).toMatchObject({ status: "DONE", documentRequirement: null });
    // HR (hr:documents:sensitive) sees it named, so the gate applies to them.
    expect(await refusedWith(complete(HR(), other.taskIds[2]))).toMatchObject({ code: "HR_CHECKLIST_DOCUMENT_MISSING" });
  });
});

describe("block, unblock, skip and reopen (D7)", () => {
  it("blocking needs a note; the assignee unblocks; only hr:manage reopens a DONE or SKIPPED task", async () => {
    const { runId, taskIds } = ashaRun();
    await expect(block(ITTY(), taskIds[1], {})).rejects.toThrow();
    await expect(block(ITTY(), taskIds[1], { note: "no" })).rejects.toThrow();
    const blocked = await block(ITTY(), taskIds[1], { note: "Test waiting on stock" });
    expect(blocked.task).toMatchObject({ status: "BLOCKED", note: "Test waiting on stock", can: { unblock: true, block: false } });
    // A second block is a repeat: success, the first note kept, no second audit row.
    expect((await block(ITTY(), taskIds[1], { note: "Test another note" })).task.note).toBe("Test waiting on stock");
    expect(audits("hr.checklist_task_blocked")).toHaveLength(1);
    expect(audits("hr.checklist_task_blocked")[0].metadata).toEqual({ runId, taskId: taskIds[1] });

    const unblocked = await reopen(ITTY(), taskIds[1]);
    expect(unblocked.task).toMatchObject({ status: "TODO", note: "Test waiting on stock" });
    // Repeating the unblock is a success too.
    expect((await reopen(ITTY(), taskIds[1])).task.status).toBe("TODO");
    expect(audits("hr.checklist_task_reopened")).toHaveLength(1);

    // Blocked -> Done is allowed; a blocked task can't be blocked from DONE.
    await block(ITTY(), taskIds[1]);
    const done = await complete(ITTY(), taskIds[1]);
    expect(done.task).toMatchObject({ status: "DONE", note: "Test waiting on stock" });
    expect(await refusedWith(block(ITTY(), taskIds[1]))).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_TASK_CHANGED", message: "This task changed. Reload and try again." });
    // The assignee cannot reopen a DONE task: the same 404 as a stranger.
    expect(await refusedWith(reopen(ITTY(), taskIds[1]))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    const reopened = await reopen(HR(), taskIds[1]);
    expect(reopened.task).toMatchObject({ status: "TODO", doneAt: null, doneBy: null, note: "Test waiting on stock" });
    expect(taskRow(taskIds[1])).toMatchObject({ doneById: null, doneAt: null });

    await skip(HR(), taskIds[2]);
    expect(await refusedWith(reopen(RAVI(), taskIds[2]))).toMatchObject({ code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    expect((await reopen(HR(), taskIds[2])).task.status).toBe("TODO");
    // Done on a SKIPPED task (or skip on a DONE one) is a changed task.
    await skip(HR(), taskIds[2]);
    expect(await refusedWith(complete(RAVI(), taskIds[2]))).toMatchObject({ code: "HR_CHECKLIST_TASK_CHANGED" });
  });

  it("skipping needs hr:manage and a note; HR cannot skip, reassign or re-date tasks of their own run (HR_CHECKLIST_OWN_RUN)", async () => {
    const { runId, taskIds } = ashaRun();
    expect(await refusedWith(skip(ITTY(), taskIds[1]))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    await expect(skip(HR(), taskIds[1], {})).rejects.toThrow();
    const skipped = await skip(HR(), taskIds[1], { note: "Test brings own laptop" });
    expect(skipped.task).toMatchObject({ status: "SKIPPED", note: "Test brings own laptop", dueState: "done" });
    expect(audits("hr.checklist_task_skipped")).toEqual([expect.objectContaining({ actorId: "hal", metadata: { runId, taskId: taskIds[1] } })]);
    expect(JSON.stringify(audits())).not.toMatch(/own laptop/);

    // Hal's own joining run: Hal holds hr:manage but has no HR power over it.
    const own = addRun(world, {
      subjectUserId: "hal",
      anchorDate: "2026-12-10",
      tasks: [
        { ownerRole: "EMPLOYEE", assigneeId: "hal", dueDate: "2026-12-10" },
        { ownerRole: "IT", assigneeId: "itty", dueDate: "2026-12-12" },
        { ownerRole: "HR", assigneeId: "hana", dueDate: "2026-12-12", status: "DONE", doneById: "hana" }
      ]
    });
    const ownRun = { statusCode: 403, code: "HR_CHECKLIST_OWN_RUN", message: "Someone else in HR must change your own checklist." };
    expect(await refusedWith(skip(HR(), own.taskIds[0]))).toMatchObject(ownRun);
    expect(await refusedWith(edit(HR(), own.taskIds[1], { assigneeId: "ivan" }))).toMatchObject(ownRun);
    expect(await refusedWith(edit(HR(), own.taskIds[1], { dueDate: "2026-12-20" }))).toMatchObject(ownRun);
    expect(await refusedWith(reopen(HR(), own.taskIds[2]))).toMatchObject(ownRun);
    // Nor complete someone else's task there.
    expect(await refusedWith(complete(HR(), own.taskIds[1]))).toMatchObject(ownRun);
    // Completing a task assigned to Hal stays allowed.
    expect((await complete(HR(), own.taskIds[0])).task.status).toBe("DONE");
    // And another HR person may act on Hal's run.
    expect((await skip(actor("hana", "HR_ADMIN"), own.taskIds[1])).task.status).toBe("SKIPPED");
  });
});

describe("the run completes and reopens (D7)", () => {
  it("the last open task closing completes the run once, clears the open key and audits hr.checklist_completed; reopening a task reopens it", async () => {
    const { runId, taskIds } = ashaRun();
    taskRow(taskIds[0]).status = "DONE";
    await skip(HR(), taskIds[1]);
    expect(runRow(runId).status).toBe("OPEN");
    expect(audits("hr.checklist_completed")).toHaveLength(0);

    const last = await complete(RAVI(), taskIds[2]);
    expect(last.runStatus).toBe("DONE");
    expect(last.task.can).toMatchObject({ complete: false, reopen: false });
    expect(runRow(runId)).toMatchObject({ status: "DONE", openKey: null });
    expect(runRow(runId).completedAt).toBeInstanceOf(Date);
    expect(audits("hr.checklist_completed")).toEqual([expect.objectContaining({ actorId: "ravi", entity: "HrChecklistRun", entityId: runId, metadata: { runId } })]);

    // The double click on the last task: a success, the run still DONE, nothing written again.
    const again = await complete(RAVI(), taskIds[2]);
    expect(again.runStatus).toBe("DONE");
    expect(audits("hr.checklist_completed")).toHaveLength(1);
    expect(audits("hr.checklist_task_done")).toHaveLength(1);

    // HR reopens a task of the DONE run: the run is OPEN again with its open key.
    const reopened = await reopen(HR(), taskIds[2]);
    expect(reopened.runStatus).toBe("OPEN");
    expect(reopened.task).toMatchObject({ status: "TODO", can: { complete: true } });
    expect(runRow(runId)).toMatchObject({ status: "OPEN", openKey: "ONBOARDING:user:asha", completedAt: null });
    expect(audits("hr.checklist_reopened")).toEqual([expect.objectContaining({ entityId: runId, metadata: { runId } })]);
    expect(audits("hr.checklist_task_reopened")).toEqual([expect.objectContaining({ entityId: taskIds[2], metadata: { runId, taskId: taskIds[2] } })]);

    // Closing it again completes the run a second time (a second, separate completion).
    expect((await skip(HR(), taskIds[2])).runStatus).toBe("DONE");
    expect(audits("hr.checklist_completed")).toHaveLength(2);
  });

  it("a BLOCKED task keeps the run open; a run is complete only when every task is DONE or SKIPPED", async () => {
    const { runId, taskIds } = ashaRun();
    await block(RAVI(), taskIds[2]);
    taskRow(taskIds[0]).status = "DONE";
    expect((await complete(ITTY(), taskIds[1])).runStatus).toBe("OPEN");
    expect(runRow(runId).status).toBe("OPEN");
    expect((await complete(RAVI(), taskIds[2])).runStatus).toBe("DONE");
  });

  it("reopening a task of a DONE run is 409 HR_CHECKLIST_RUN_EXISTS when the person has a newer open run", async () => {
    const old = addRun(world, {
      subjectUserId: "asha",
      anchorDate: "2026-11-20",
      status: "DONE",
      tasks: [{ ownerRole: "IT", assigneeId: "itty", dueDate: "2026-11-20", status: "DONE", doneById: "itty" }]
    });
    ashaRun();
    const e = await refusedWith(reopen(HR(), old.taskIds[0]));
    expect(e).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_RUN_EXISTS" });
    // Nothing was written: the whole action rolled back.
    expect(taskRow(old.taskIds[0]).status).toBe("DONE");
    expect(runRow(old.runId)).toMatchObject({ status: "DONE", openKey: null });
    expect(audits()).toHaveLength(0);
  });

  it("a cancelled run refuses every action with HR_CHECKLIST_RUN_CLOSED; a DONE run takes only a reopen", async () => {
    const cancelled = addRun(world, {
      subjectUserId: "asha",
      anchorDate: "2026-12-18",
      status: "CANCELLED",
      tasks: [
        { ownerRole: "IT", assigneeId: "itty", dueDate: "2026-12-16" },
        { ownerRole: "MANAGER", assigneeId: "ravi", dueDate: "2026-12-23", status: "DONE", doneById: "ravi" },
        { ownerRole: "HR", assigneeId: "hana", dueDate: "2026-12-16", status: "BLOCKED", note: "Test held" }
      ]
    });
    const closed = { statusCode: 409, code: "HR_CHECKLIST_RUN_CLOSED", message: "This checklist is finished or cancelled." };
    for (const attempt of [
      complete(ITTY(), cancelled.taskIds[0]),
      block(ITTY(), cancelled.taskIds[0]),
      skip(HR(), cancelled.taskIds[0]),
      edit(HR(), cancelled.taskIds[0], { assigneeId: "ivan" }),
      reopen(HR(), cancelled.taskIds[1]),
      complete(RAVI(), cancelled.taskIds[1]),
      reopen(HR(), cancelled.taskIds[2])
    ]) {
      expect(await refusedWith(attempt)).toMatchObject(closed);
    }

    const done = addRun(world, {
      subjectUserId: "ivan",
      anchorDate: "2026-12-18",
      status: "DONE",
      tasks: [
        { ownerRole: "IT", assigneeId: "itty", dueDate: "2026-12-16", status: "DONE", doneById: "itty" },
        { ownerRole: "HR", assigneeId: "hana", dueDate: "2026-12-16", status: "SKIPPED" }
      ]
    });
    expect(await refusedWith(skip(HR(), done.taskIds[0]))).toMatchObject(closed);
    expect(await refusedWith(complete(HR(), done.taskIds[1]))).toMatchObject(closed);
    expect(await refusedWith(edit(HR(), done.taskIds[0], { dueDate: "2026-12-20" }))).toMatchObject(closed);
    expect(audits()).toHaveLength(0);
    expect((await reopen(HR(), done.taskIds[1])).runStatus).toBe("OPEN");
  });
});

describe("HR's edit: owner and due date", () => {
  it("reassigning to an inactive person is 422; a non-EMPLOYEE task to the subject is 422 HR_CHECKLIST_ASSIGNEE_SUBJECT; null returns it to the queue; the new assignee gets one in-app notice", async () => {
    const { runId, taskIds } = ashaRun();
    for (const id of ["gone", "bot", "no-such-person"]) {
      expect(await refusedWith(edit(HR(), taskIds[1], { assigneeId: id }))).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_ASSIGNEE_INVALID", message: "Choose an active person." });
    }
    for (const id of ["asha", "ASHA"]) {
      expect(await refusedWith(edit(HR(), taskIds[1], { assigneeId: id }))).toMatchObject({
        statusCode: 422,
        code: "HR_CHECKLIST_ASSIGNEE_SUBJECT",
        message: "Only the person's own tasks can be given to them."
      });
    }
    await expect(edit(HR(), taskIds[1], {})).rejects.toThrow();
    expect(audits()).toHaveLength(0);
    await settle();
    expect(notices.calls).toEqual([]);

    const queued = await edit(HR(), taskIds[1], { assigneeId: null });
    expect(queued.task).toMatchObject({ assignee: null, assigneeInactive: false });
    expect(taskRow(taskIds[1])).toMatchObject({ assigneeId: null, assigneeSource: "MANUAL" });
    await settle();
    expect(notices.calls).toEqual([]);

    const moved = await edit(HR(), taskIds[1], { assigneeId: "IVAN" });
    expect(moved.task.assignee).toMatchObject({ id: "ivan", name: "Ivan Test" });
    expect(taskRow(taskIds[1])).toMatchObject({ assigneeId: "ivan", assigneeSource: "MANUAL" });
    await settle();
    expect(notices.calls).toEqual([
      {
        userIds: ["ivan"],
        category: "hr.checklist_assigned",
        title: "You have new checklist tasks",
        body: "Open My work to see them.",
        link: "/app/my-work#hr-tasks",
        inTx: false
      }
    ]);
    const reassigned = audits("hr.checklist_task_reassigned");
    expect(reassigned.map((a) => a.metadata)).toEqual([
      { runId, taskId: taskIds[1], reason: "manual" },
      { runId, taskId: taskIds[1], reason: "manual" }
    ]);
    expect(JSON.stringify(reassigned)).not.toMatch(/Ivan|ivan@|laptop/);

    // The same owner again is a repeat: nothing written, no notice.
    await edit(HR(), taskIds[1], { assigneeId: "ivan" });
    await settle();
    expect(audits("hr.checklist_task_reassigned")).toHaveLength(2);
    expect(notices.calls).toHaveLength(1);
    // A closed task can't be edited.
    await complete(IVAN(), taskIds[1]);
    expect(await refusedWith(edit(HR(), taskIds[1], { assigneeId: "itty" }))).toMatchObject({ code: "HR_CHECKLIST_TASK_CHANGED" });
  });

  it("a manual due date rewrites offsetDays so the next re-date keeps the shift (Review Focus 1)", async () => {
    const { runId, taskIds } = ashaRun();
    const view = await edit(HR(), taskIds[2], { dueDate: "2026-12-30" });
    expect(view.task).toMatchObject({ dueDate: "2026-12-30", dueState: "upcoming" });
    expect(taskRow(taskIds[2]).offsetDays).toBe(12);
    expect(dayOf(taskRow(taskIds[2]).dueDate)).toBe("2026-12-30");
    // The owner did not change: no reassignment, no notice; the source stays AUTO.
    expect(taskRow(taskIds[2]).assigneeSource).toBe("AUTO");
    const redated = audits("hr.checklist_task_redated");
    expect(redated).toEqual([expect.objectContaining({ actorId: "hal", entityId: taskIds[2], metadata: { runId, taskId: taskIds[2] } })]);
    expect(JSON.stringify(redated)).not.toMatch(/2026-12-30|12-30/);
    expect(audits("hr.checklist_task_reassigned")).toHaveLength(0);

    // The join date moves two weeks: the hand-set task keeps its 12-day shift.
    const t = taskRow(taskIds[2]);
    expect(redatedHrChecklistTasks([{ id: t.id, status: t.status, offsetDays: t.offsetDays, dueDate: dayOf(t.dueDate) }], "2027-01-01")).toEqual([{ id: t.id, dueDate: "2027-01-13" }]);

    // The same date again writes nothing; a date too far from the join date is refused.
    await edit(HR(), taskIds[2], { dueDate: "2026-12-30" });
    expect(audits("hr.checklist_task_redated")).toHaveLength(1);
    expect(await refusedWith(edit(HR(), taskIds[2], { dueDate: "2028-12-31" }))).toMatchObject({
      statusCode: 422,
      code: "HR_CHECKLIST_DUE_DATE_RANGE",
      message: "Choose a date within a year of the join date."
    });
    expect(await refusedWith(edit(HR(), taskIds[2], { dueDate: "2025-12-01" }))).toMatchObject({ code: "HR_CHECKLIST_DUE_DATE_RANGE" });
    await expect(edit(HR(), taskIds[2], { dueDate: "2026-02-30" })).rejects.toThrow();
    // Within a year of the join date (2026-12-18), both ends inclusive.
    expect(await refusedWith(edit(HR(), taskIds[2], { dueDate: "2027-12-19" }))).toMatchObject({ code: "HR_CHECKLIST_DUE_DATE_RANGE" });
    expect(await refusedWith(edit(HR(), taskIds[2], { dueDate: "2025-12-17" }))).toMatchObject({ code: "HR_CHECKLIST_DUE_DATE_RANGE" });
    await edit(HR(), taskIds[2], { dueDate: "2027-12-18" });
    expect(taskRow(taskIds[2]).offsetDays).toBe(365);
    await edit(HR(), taskIds[2], { dueDate: "2025-12-18" });
    expect(taskRow(taskIds[2]).offsetDays).toBe(-365);

    // Both at once: one write, two audit rows.
    await edit(HR(), taskIds[1], { assigneeId: "ivan", dueDate: "2026-12-19" });
    expect(taskRow(taskIds[1])).toMatchObject({ assigneeId: "ivan", offsetDays: 1 });
    expect(audits("hr.checklist_task_redated")).toHaveLength(4);
    expect(audits("hr.checklist_task_reassigned")).toHaveLength(1);
  });
});

describe("Task 4 review fixes", () => {
  it("an EMPLOYEE task stays with the subject: moving it to anyone else or to the queue is 422 HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK; HR can still complete or skip it", async () => {
    const { taskIds } = addRun(world, {
      subjectUserId: "asha",
      anchorDate: "2026-12-18",
      tasks: [
        { ownerRole: "EMPLOYEE", assigneeId: "asha", dueDate: "2026-12-21" },
        { ownerRole: "EMPLOYEE", assigneeId: "asha", dueDate: "2026-12-25" }
      ]
    });
    const refusal = { statusCode: 422, code: "HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK", message: "This task is for the new joiner and can't be given to someone else." };
    for (const assigneeId of ["ivan", "hal", null, "gone"]) expect(await refusedWith(edit(HR(), taskIds[0], { assigneeId }))).toMatchObject(refusal);
    expect(taskRow(taskIds[0])).toMatchObject({ assigneeId: "asha", assigneeSource: "AUTO" });
    expect(audits()).toHaveLength(0);
    // The subject again is no change at all.
    expect((await edit(HR(), taskIds[0], { assigneeId: "ASHA" })).task.assignee).toMatchObject({ id: "asha" });
    expect(audits()).toHaveLength(0);
    expect((await complete(HR(), taskIds[0])).task.status).toBe("DONE");
    expect((await skip(HR(), taskIds[1])).task.status).toBe("SKIPPED");
  });

  it("a role with hr:manage but no hr:view cannot skip, reopen or edit tasks, and cannot read the HR task view", async () => {
    addHrUser(world, { id: "mona", role: "EMPLOYEE", name: "Mona Test" });
    const mona = { id: "mona", role: "EMPLOYEE", permissions: ["hr:manage"], ip: "10.0.0.9" };
    const { runId, taskIds } = ashaRun();
    taskRow(taskIds[2]).status = "DONE";
    const notFound = { statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND" };
    expect(await refusedWith(skip(mona, taskIds[1]))).toMatchObject(notFound);
    expect(await refusedWith(reopen(mona, taskIds[2]))).toMatchObject(notFound);
    expect(await refusedWith(edit(mona, taskIds[1], { dueDate: "2026-12-20" }))).toMatchObject(notFound);
    expect(await refusedWith(complete(mona, taskIds[1]))).toMatchObject(notFound);
    expect(await refusedWith(run(() => views.getHrChecklistRun(mona, runId)))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
    expect(audits()).toHaveLength(0);
    // As an assignee, Mona acts on her own task, and her view offers no HR power.
    taskRow(taskIds[1]).assigneeId = "mona";
    const blocked = await block(mona, taskIds[1]);
    expect(blocked.task.can).toEqual({ complete: true, block: false, unblock: true, skip: false, reopen: false, edit: false });
  });

  it("a task that moved under the lock from the assignee's state to HR's is 409 HR_CHECKLIST_TASK_CHANGED for the assignee, not 404", async () => {
    const { taskIds } = ashaRun();
    taskRow(taskIds[1]).status = "BLOCKED";
    // HR closes the task between the assignee's first read (BLOCKED: unblocking is theirs) and the run lock (DONE: reopening is HR's).
    const transaction = client.$transaction;
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
      client.$transaction = transaction;
      Object.assign(taskRow(taskIds[1]), { status: "DONE", doneById: "hal", doneAt: new Date() });
      return transaction(fn);
    };
    expect(await refusedWith(reopen(ITTY(), taskIds[1]))).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_TASK_CHANGED" });
    expect(taskRow(taskIds[1]).status).toBe("DONE");
    expect(audits()).toHaveLength(0);
  });

  it("D15: a viewer without hr:view learns no other person through a task (assignee and doneBy only when it is themselves)", async () => {
    const { taskIds } = ashaRun();
    const byHr = await complete(HR(), taskIds[1], { note: "Test done by HR" });
    expect(byHr.task).toMatchObject({ assignee: { id: "itty", name: "Itty Test" }, doneBy: { id: "hal", name: "Hal Test" } });
    // Itty's repeat click: her own name, never HR's.
    const mine = await complete(ITTY(), taskIds[1]);
    expect(mine.task).toMatchObject({ status: "DONE", assignee: { id: "itty" }, doneBy: null });
    expect(JSON.stringify(mine)).not.toMatch(/Hal Test|"hal"/);
    // A deactivated assignee is not revealed to someone else either.
    const ivanRun = ashaRun({ subjectUserId: "ivan" });
    taskRow(ivanRun.taskIds[0]).assigneeId = "gone";
    const others = await run(() => views.listMyHrChecklistTasks(ITTY()));
    expect(others.items.every((i) => i.task.assignee?.id === "itty" && i.task.doneBy === null && i.task.assigneeInactive === false)).toBe(true);
  });
});

describe("locks and gates", () => {
  it("every action locks the run FOR UPDATE first and never a User row FOR UPDATE (D11)", async () => {
    const { runId, taskIds } = ashaRun();
    addDoc("asha", TYPE.pan, "VERIFIED");
    const actions: Array<() => Promise<unknown>> = [
      () => block(ITTY(), taskIds[1]),
      () => reopen(ITTY(), taskIds[1]),
      () => complete(ITTY(), taskIds[1], { note: "Test done" }),
      () => reopen(HR(), taskIds[1]),
      () => skip(HR(), taskIds[1]),
      () => edit(HR(), taskIds[2], { assigneeId: "ivan", dueDate: "2026-12-29" }),
      () => complete(ASHA(), taskIds[0])
    ];
    for (const action of actions) {
      raw.length = 0;
      await action();
      expect(raw[0].sql).toMatch(/FROM `HrChecklistRun` WHERE id = \? FOR UPDATE/);
      expect(raw[0].values).toEqual([runId]);
      expect(raw.filter((s) => /`User`/.test(s.sql) && /FOR UPDATE/.test(s.sql))).toEqual([]);
      expect(raw.filter((s) => /`HrChecklistTemplate`/.test(s.sql))).toEqual([]);
    }
  });

  it("onboarding switched off: every action is 403 HRMS_MODULE_OFF", async () => {
    const { taskIds } = ashaRun();
    gate.onboardingOn = false;
    for (const attempt of [
      complete(ITTY(), taskIds[1]),
      block(ITTY(), taskIds[1]),
      reopen(HR(), taskIds[1]),
      skip(HR(), taskIds[1]),
      edit(HR(), taskIds[1], { assigneeId: "ivan" })
    ]) {
      expect(await refusedWith(attempt)).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    }
    expect(taskRow(taskIds[1])).toMatchObject({ status: "TODO", assigneeId: "itty" });
    expect(audits()).toHaveLength(0);
  });

  it("a task of a run of a kind that is not live is not there (D1)", async () => {
    const offboarding = addRun(world, { kind: "OFFBOARDING", subjectUserId: "asha", anchorDate: "2026-12-18", tasks: [{ ownerRole: "IT", assigneeId: "itty", dueDate: "2026-12-16" }] });
    expect(await refusedWith(complete(ITTY(), offboarding.taskIds[0]))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    expect(await refusedWith(skip(HR(), offboarding.taskIds[0]))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND" });
  });
});
