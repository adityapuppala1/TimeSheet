/**
 * HRMS phase 4a, Task 3: the checklist read views (services/hr-checklists/run-views.ts; plan 4a D1, D4,
 * D9, D12, D13, D15, S6) against the in-memory tenant of tests/helpers/hr-change-world.ts, through the
 * REAL tenant context. The HRMS status is mocked with mutable switches. Runs are written straight into
 * the world (tests/helpers/hr-checklist-fixtures.ts). "Today" is pinned to 2026-12-15 (server zone).
 * Invented names and ids only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addChecklistDocTypes, addRun, day, seedStandardJoining, TYPE } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, onboardingOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: gate.coreOn, documents: gate.coreOn, onboarding: gate.coreOn && gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn || !gate.onboardingOn) throw new Err(403, "Switched off.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

const views = await import("../../src/services/hr-checklists/run-views.js");

const ORG = "org-1";

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
const R: Record<string, string> = {};
const T: Record<string, string> = {};

const actor = (id: string, role: string, permissions: string[] = permissionsOf(role)) => ({ id, role, permissions, ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", joinDate: day("2026-12-18"), managerId: "ravi" });
  addHrUser(world, { id: "bea", role: "EMPLOYEE", name: "Bea Test" });
  addHrUser(world, { id: "cara", role: "EMPLOYEE", name: "Cara Test", status: "INACTIVE" });
  addHrUser(world, { id: "dan", role: "EMPLOYEE", name: "Dan Test" });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test" });
  addHrUser(world, { id: "fay", role: "EMPLOYEE", name: "Fay Test" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "ivan", role: "EMPLOYEE", name: "Ivan Test" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Agent Test", isAgent: true });
  addHrUser(world, { id: "del", role: "EMPLOYEE", name: "Deleted Test", deletedAt: new Date("2026-12-01T00:00:00Z") });
  addChecklistDocTypes(world);
  seedStandardJoining(world);

  let ids = addRun(world, {
    subjectUserId: "asha",
    anchorDate: "2026-12-18",
    createdAt: new Date("2026-12-10T09:00:00Z"),
    tasks: [
      { title: "Test welcome", ownerRole: "HR", assigneeId: null, dueDate: "2026-12-12" },
      { title: "Test laptop", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-12-14" },
      { title: "Test PAN", ownerRole: "EMPLOYEE", assigneeId: "asha", dueDate: "2026-12-15", requiresDocumentTypeId: TYPE.pan },
      { title: "Test check-in", ownerRole: "MANAGER", assigneeId: "ravi", dueDate: "2026-12-20", status: "DONE", doneById: "ravi", doneAt: new Date("2026-12-14T10:00:00Z") },
      { title: "Test payroll", ownerRole: "FINANCE", assigneeId: "gone", dueDate: "2026-12-16", status: "BLOCKED", note: "Test waiting on a form" },
      { title: "Test skipped", ownerRole: "EMPLOYEE", assigneeId: "asha", dueDate: "2026-12-01", status: "SKIPPED", note: "Test not needed" }
    ]
  });
  R.a = ids.runId;
  [T.welcome, T.laptop, T.pan, T.checkin, T.payroll, T.skipped] = ids.taskIds;
  ids = addRun(world, {
    subjectUserId: "bea",
    anchorDate: "2026-12-20",
    createdAt: new Date("2026-12-11T09:00:00Z"),
    tasks: [
      { title: "Test bea laptop", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-12-20" },
      { title: "Test bea admin", ownerRole: "ADMIN", assigneeId: null, dueDate: "2026-12-25" }
    ]
  });
  R.b = ids.runId;
  [T.beaLaptop, T.beaAdmin] = ids.taskIds;
  ids = addRun(world, {
    subjectUserId: "cara",
    anchorDate: "2026-12-05",
    createdAt: new Date("2026-12-09T09:00:00Z"),
    tasks: [{ title: "Test cara laptop", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-12-10" }]
  });
  R.c = ids.runId;
  T.caraLaptop = ids.taskIds[0];
  // Same createdAt as Asha's: the cursor must still name one place.
  ids = addRun(world, {
    subjectUserId: "fay",
    anchorDate: "2026-12-12",
    createdAt: new Date("2026-12-10T09:00:00Z"),
    tasks: [{ title: "Test fay welcome", ownerRole: "HR", assigneeId: "hal", dueDate: "2026-12-12" }]
  });
  R.f = ids.runId;
  ids = addRun(world, {
    subjectUserId: "dan",
    anchorDate: "2026-11-20",
    status: "DONE",
    createdAt: new Date("2026-12-01T09:00:00Z"),
    tasks: [
      { title: "Test dan done", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-11-25", status: "DONE" },
      { title: "Test dan orphan", ownerRole: "HR", assigneeId: null, dueDate: "2026-11-25", status: "SKIPPED" }
    ]
  });
  R.d = ids.runId;
  ids = addRun(world, {
    subjectUserId: "eve",
    anchorDate: "2026-11-20",
    status: "CANCELLED",
    cancelReason: "Test cancel reason",
    createdAt: new Date("2026-12-02T09:00:00Z"),
    tasks: [{ title: "Test eve open", ownerRole: "HR", assigneeId: null, dueDate: "2026-11-25" }]
  });
  R.e = ids.runId;
  // A hand-inserted run of a retired kind (not live; every enum kind is live since phase 7): invisible everywhere.
  ids = addRun(world, {
    kind: "RETIRED",
    subjectUserId: "bea",
    anchorDate: "2026-12-30",
    createdAt: new Date("2026-12-12T09:00:00Z"),
    templateName: "Test exit",
    tasks: [
      { title: "Test exit laptop", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-12-01" },
      { title: "Test exit orphan", ownerRole: "HR", assigneeId: null, dueDate: "2026-12-01" }
    ]
  });
  R.x = ids.runId;

  const built = hrWorldClient(world);
  client = built.client;
  calls = built.calls;
  gate.coreOn = true;
  gate.onboardingOn = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("HR lists", () => {
  it("listHrChecklistRuns pages by startedAt with a stable cursor, filters by status, and refuses a foreign cursor", async () => {
    const all = await run(() => views.listHrChecklistRuns(HR(), {}));
    const tied = [R.a, R.f].sort().reverse();
    expect(all.items.map((r) => r.id)).toEqual([R.b, ...tied, R.c]);
    expect(all.nextCursor).toBeNull();
    expect(all.items.find((r) => r.id === R.c)!.subject).toEqual({ id: "cara", name: "Cara Test", avatarUrl: null, active: false, preJoiner: false });
    expect(all.items.find((r) => r.id === R.a)).toMatchObject({
      kind: "ONBOARDING",
      templateName: "Standard joining",
      templateVersion: 1,
      anchorDate: "2026-12-18",
      status: "OPEN",
      startedAt: "2026-12-10T09:00:00.000Z",
      completedAt: null,
      cancelledAt: null
    });

    // One at a time, by cursor: the same order, nothing twice, nothing missed.
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof views.listHrChecklistRuns>> = await run(() => views.listHrChecklistRuns(HR(), { take: "1", ...(cursor ? { cursor } : {}) }));
      expect(page.items).toHaveLength(1);
      paged.push(page.items[0].id);
      cursor = page.nextCursor;
    } while (cursor);
    expect(paged).toEqual(all.items.map((r) => r.id));

    expect((await run(() => views.listHrChecklistRuns(HR(), { status: "done" }))).items.map((r) => r.id)).toEqual([R.d]);
    const cancelled = await run(() => views.listHrChecklistRuns(HR(), { status: "cancelled", kind: "ONBOARDING" }));
    expect(cancelled.items.map((r) => r.id)).toEqual([R.e]);
    expect(cancelled.items[0].cancelledAt).not.toBeNull();

    for (const foreign of [R.d, R.x, "no-such-run"]) {
      expect(await refusedWith(run(() => views.listHrChecklistRuns(HR(), { cursor: foreign })))).toMatchObject({ statusCode: 422, code: "HR_CURSOR_INVALID" });
    }
    expect(await refusedWith(run(() => views.listHrChecklistRuns(HR(), { kind: "RETIRED" })))).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_KIND_UNAVAILABLE" });
    expect(await refusedWith(run(() => views.listHrChecklistRuns(actor("asha", "EMPLOYEE"), {})))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
    for (const bad of [{ take: "51" }, { take: "0" }, { status: "open", extra: "1" }, { status: "all" }]) {
      await expect(run(() => views.listHrChecklistRuns(HR(), bad))).rejects.toThrow();
    }

    // No N+1: one read of the people and one of the tasks, however many runs.
    calls.length = 0;
    await run(() => views.listHrChecklistRuns(HR(), {}));
    expect(calls.filter((c) => c === "user.findMany")).toHaveLength(1);
    expect(calls.filter((c) => c === "hrChecklistTask.findMany")).toHaveLength(1);
  });

  it("progress counts done, total and overdue from the server's today (D13)", async () => {
    const view = await run(() => views.getHrChecklistRun(HR(), R.a));
    expect(view.progress).toEqual({ done: 2, total: 6, overdue: 2 });
    expect(view.tasks.map((t) => [t.title, t.dueState, t.overdueDays])).toEqual([
      ["Test welcome", "overdue", 3],
      ["Test laptop", "overdue", 1],
      ["Test PAN", "today", 0],
      ["Test check-in", "done", 0],
      ["Test payroll", "upcoming", 0],
      ["Test skipped", "done", 0]
    ]);
    expect(view.tasks[3]).toMatchObject({ status: "DONE", doneBy: { id: "ravi", name: "Ravi Test", avatarUrl: null }, doneAt: "2026-12-14T10:00:00.000Z" });
    expect(view.tasks[4]).toMatchObject({ status: "BLOCKED", note: "Test waiting on a form", assignee: { id: "gone" }, assigneeInactive: true });
    // HR's powers on someone else's run: by status.
    expect(view.tasks[0].can).toEqual({ complete: true, block: true, unblock: false, skip: true, reopen: false, edit: true });
    expect(view.tasks[3].can).toEqual({ complete: false, block: false, unblock: false, skip: false, reopen: true, edit: false });
    expect(view.tasks[4].can).toEqual({ complete: true, block: false, unblock: true, skip: true, reopen: false, edit: true });
    expect(view.can).toEqual({ cancel: true });

    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    const later = await run(() => views.getHrChecklistRun(HR(), R.a));
    expect(later.progress).toEqual({ done: 2, total: 6, overdue: 4 });
    expect(later.tasks[4]).toMatchObject({ dueState: "overdue", overdueDays: 1 });

    // Onboarding off: still readable (D12), and no write is offered.
    gate.onboardingOn = false;
    const off = await run(() => views.getHrChecklistRun(HR(), R.a));
    expect(off.can).toEqual({ cancel: false });
    expect(off.tasks.every((t) => Object.values(t.can).every((v) => v === false))).toBe(true);
    expect(await refusedWith(run(() => views.getHrChecklistRun(HR(), "no-such-run")))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_RUN_NOT_FOUND", message: "Checklist not found." });
    expect(await refusedWith(run(() => views.getHrChecklistRun(actor("ivan", "EMPLOYEE"), R.a)))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
  });

  it("the cancelled run shows its reason to HR; a done run offers only reopen", async () => {
    const cancelled = await run(() => views.getHrChecklistRun(HR(), R.e));
    expect(cancelled).toMatchObject({ status: "CANCELLED", cancelReason: "Test cancel reason", can: { cancel: false } });
    expect(cancelled.tasks[0].can).toEqual({ complete: false, block: false, unblock: false, skip: false, reopen: false, edit: false });
    const done = await run(() => views.getHrChecklistRun(HR(), R.d));
    expect(done.tasks.map((t) => t.can.reopen)).toEqual([true, true]);
    expect(done.tasks.every((t) => !t.can.complete && !t.can.edit)).toBe(true);
  });

  it("the unassigned list includes tasks whose assignee was deactivated and excludes closed runs", async () => {
    const page = await run(() => views.listUnassignedHrChecklistTasks(HR(), {}));
    expect(page.items.map((i) => i.task.id)).toEqual([T.welcome, T.payroll, T.beaAdmin]);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toMatchObject({ runId: R.a, kind: "ONBOARDING", subject: { id: "asha", name: "Asha Test", avatarUrl: null, active: true, preJoiner: false } });
    expect(page.items[0].task).toMatchObject({ assignee: null, assigneeInactive: false, dueState: "overdue", overdueDays: 3 });
    expect(page.items[1].task).toMatchObject({ assignee: { id: "gone" }, assigneeInactive: true, status: "BLOCKED" });

    const first = await run(() => views.listUnassignedHrChecklistTasks(HR(), { take: "2" }));
    expect(first.items.map((i) => i.task.id)).toEqual([T.welcome, T.payroll]);
    expect(first.nextCursor).toBe(T.payroll);
    const second = await run(() => views.listUnassignedHrChecklistTasks(HR(), { take: "2", cursor: first.nextCursor! }));
    expect(second.items.map((i) => i.task.id)).toEqual([T.beaAdmin]);
    expect(second.nextCursor).toBeNull();
    expect(await refusedWith(run(() => views.listUnassignedHrChecklistTasks(HR(), { cursor: T.laptop })))).toMatchObject({ statusCode: 422, code: "HR_CURSOR_INVALID" });

    // Ivan leaves: his open tasks join the queue at read time (nothing is written).
    world.user.find((u) => u.id === "ivan")!.status = "INACTIVE";
    const after = await run(() => views.listUnassignedHrChecklistTasks(HR(), {}));
    expect(after.items.map((i) => i.task.id)).toEqual([T.caraLaptop, T.welcome, T.laptop, T.payroll, T.beaLaptop, T.beaAdmin]);
    expect(world.hrChecklistTask.find((t) => t.id === T.laptop)!.assigneeId).toBe("ivan");
    expect(await refusedWith(run(() => views.listUnassignedHrChecklistTasks(actor("ravi", "MANAGER"), {})))).toMatchObject({ statusCode: 403 });
  });

  it("listPersonHrChecklists needs hr:view and is 404 for a person the caller may not see", async () => {
    const asha = await run(() => views.listPersonHrChecklists(HR(), "asha"));
    expect(asha.map((r) => r.id)).toEqual([R.a]);
    expect(asha[0].progress).toEqual({ done: 2, total: 6, overdue: 2 });
    expect((await run(() => views.listPersonHrChecklists(HR(), "BEA"))).map((r) => r.id)).toEqual([R.b]);
    // Your own record is not enough: the person routes are HR's.
    expect(await refusedWith(run(() => views.listPersonHrChecklists(actor("asha", "EMPLOYEE"), "asha")))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
    for (const nobody of ["nobody", "bot", "del", "x".repeat(192)]) {
      expect(await refusedWith(run(() => views.listPersonHrChecklists(HR(), nobody)))).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    }
  });
});

describe("a task that points at its own subject (D4, the digest's rule too)", () => {
  it("a non-EMPLOYEE task assigned to the run's own subject is off their My tasks and on HR's Unassigned list", async () => {
    // Stray data: start and a manual assignment never do this. Asha's own PAN task stays hers.
    const stray = world.hrChecklistTask.find((t) => t.id === T.laptop)!;
    stray.assigneeId = "ASHA";

    const asha = await run(() => views.listMyHrChecklistTasks(actor("asha", "EMPLOYEE")));
    expect(asha.items.map((i) => i.task.title)).toEqual(["Test PAN"]);
    const queue = await run(() => views.listUnassignedHrChecklistTasks(HR(), {}));
    expect(queue.items.map((i) => i.task.id)).toEqual([T.welcome, T.laptop, T.payroll, T.beaAdmin]);

    // Given back to someone else, it leaves the queue again.
    stray.assigneeId = "ivan";
    expect((await run(() => views.listUnassignedHrChecklistTasks(HR(), {}))).items.map((i) => i.task.id)).toEqual([T.welcome, T.payroll, T.beaAdmin]);
  });
});

describe("a task that opens the asset register (programme phase 5 D14)", () => {
  const opens = async (who: string, title: string) => (await run(() => views.listMyHrChecklistTasks(actor(who, "EMPLOYEE")))).items.find((i) => i.task.title === title)!.task.action;

  it("names it only to HR, a keeper and the person themselves; any other link is not touched", async () => {
    for (const id of [T.laptop, T.pan]) world.hrChecklistTask.find((t) => t.id === id)!.action = "ASSETS";
    expect([await opens("ivan", "Test laptop"), await opens("asha", "Test PAN")]).toEqual([null, "ASSETS"]);
    world.hrAssetSettings.push({ id: "default", keepersEnabled: true, keeperIds: ["ivan"] });
    expect(await opens("ivan", "Test laptop")).toBe("ASSETS");
    world.hrAssetSettings[0].keepersEnabled = false;
    expect(await opens("ivan", "Test laptop")).toBeNull();
    const forHr = await run(() => views.getHrChecklistRun(HR(), R.a));
    expect(forHr.tasks.find((t) => t.id === T.laptop)!.action).toBe("ASSETS");
    world.hrChecklistTask.find((t) => t.id === T.laptop)!.action = "LETTERS";
    expect(await opens("ivan", "Test laptop")).toBe("LETTERS");
  });
});

describe("My tasks", () => {
  it("listMyHrChecklistTasks returns only the actor's open tasks of enabled kinds, without run ids, other tasks or the join date (D15, Review Focus 4)", async () => {
    const mine = await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")));
    expect(mine.items.map((i) => i.task.id)).toEqual([T.laptop, T.beaLaptop]);
    expect(mine.items[0]).toEqual({
      kind: "ONBOARDING",
      subject: { id: "asha", name: "Asha Test", avatarUrl: null },
      task: expect.objectContaining({ title: "Test laptop", dueState: "overdue", overdueDays: 1, status: "TODO", assignee: { id: "ivan", name: "Ivan Test", avatarUrl: null } })
    });
    expect(mine.items[0].task.can).toEqual({ complete: true, block: true, unblock: false, skip: false, reopen: false, edit: false });
    const json = JSON.stringify(mine);
    for (const leak of [R.a, R.b, "2026-12-18", "2026-12-20T", "Standard joining", "Test welcome", "Test PAN", "Test payroll", "Test exit", "runId", "anchorDate", "templateName"]) {
      expect(json, leak).not.toContain(leak);
    }

    const asha = await run(() => views.listMyHrChecklistTasks(actor("asha", "EMPLOYEE")));
    expect(asha.items.map((i) => i.task.title)).toEqual(["Test PAN"]);
    expect(asha.items[0].task.note).toBeNull();
    // Re-cased ids are the same person; an agent or a deleted account has no tasks.
    expect((await run(() => views.listMyHrChecklistTasks(actor("IVAN", "EMPLOYEE")))).items).toHaveLength(2);
    world.hrChecklistTask.find((t) => t.id === T.beaLaptop)!.assigneeId = "bot";
    expect((await run(() => views.listMyHrChecklistTasks(actor("bot", "EMPLOYEE")))).items).toEqual([]);

    gate.onboardingOn = false;
    expect((await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")))).items).toEqual([]);
  });

  it("my tasks hide a deactivated joiner's tasks (ONBOARDING remindWhenSubjectInactive false)", async () => {
    world.hrChecklistTask.find((t) => t.id === T.caraLaptop)!.assigneeId = "ivan";
    const mine = await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")));
    expect(mine.items.map((i) => i.task.id)).not.toContain(T.caraLaptop);
    world.user.find((u) => u.id === "cara")!.status = "ACTIVE";
    const back = await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")));
    expect(back.items.map((i) => i.task.id)).toEqual([T.caraLaptop, T.laptop, T.beaLaptop]);
  });

  it("my tasks skip an open task left on a CANCELLED or DONE run, whatever its due date", async () => {
    const cancelled = addRun(world, {
      subjectUserId: "dan",
      anchorDate: "2026-11-20",
      status: "CANCELLED",
      createdAt: new Date("2026-12-03T09:00:00Z"),
      tasks: [{ title: "Test cancelled leftover", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-11-01" }]
    });
    const done = addRun(world, {
      subjectUserId: "eve",
      anchorDate: "2026-11-20",
      status: "DONE",
      createdAt: new Date("2026-12-04T09:00:00Z"),
      tasks: [{ title: "Test done leftover", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-11-02", status: "BLOCKED" }]
    });
    const mine = await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")));
    expect(mine.items.map((i) => i.task.id)).toEqual([T.laptop, T.beaLaptop]);
    expect(JSON.stringify(mine)).not.toMatch(/leftover/);
    expect(mine.items.map((i) => i.task.id)).not.toContain(cancelled.taskIds[0]);
    expect(mine.items.map((i) => i.task.id)).not.toContain(done.taskIds[0]);
    // Only the open runs' tasks are read: the closed runs' are never fetched.
    calls.length = 0;
    await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")));
    expect(calls.filter((c) => c === "hrChecklistTask.findMany")).toHaveLength(1);
  });

  it("documentRequirement shows words only: no document id, file name or link anywhere in the JSON (S6)", async () => {
    const doc = (id: string, status: string, over: Record<string, unknown> = {}) =>
      world.hrDocument.push({
        id,
        userId: "asha",
        preJoinerId: null,
        typeId: TYPE.pan,
        fileName: `secret-pan-${id}.pdf`,
        mime: "application/pdf",
        sizeBytes: 100,
        status,
        uploadedById: "asha",
        deletedAt: null,
        purgedAt: null,
        createdAt: new Date("2026-12-12T00:00:00Z"),
        updatedAt: new Date("2026-12-12T00:00:00Z"),
        ...over
      });
    const state = async () => (await run(() => views.listMyHrChecklistTasks(actor("asha", "EMPLOYEE")))).items[0].task.documentRequirement;
    doc("doc-rejected", "REJECTED");
    doc("doc-deleted", "VERIFIED", { deletedAt: new Date("2026-12-13T00:00:00Z") });
    doc("doc-purged", "VERIFIED", { purgedAt: new Date("2026-12-13T00:00:00Z") });
    doc("doc-other", "VERIFIED", { userId: "bea" });
    expect(await state()).toEqual({ typeName: "PAN card", state: "missing" });
    doc("doc-pending", "PENDING");
    expect(await state()).toEqual({ typeName: "PAN card", state: "uploaded" });
    doc("doc-verified", "VERIFIED");
    expect(await state()).toEqual({ typeName: "PAN card", state: "verified" });

    const everything = JSON.stringify([
      await run(() => views.getHrChecklistRun(HR(), R.a)),
      await run(() => views.listMyHrChecklistTasks(actor("asha", "EMPLOYEE"))),
      await run(() => views.listUnassignedHrChecklistTasks(HR(), {})),
      await run(() => views.listPersonHrChecklists(HR(), "asha"))
    ]);
    for (const leak of ["doc-", "secret-pan", "/api/", "href", "storageKey", TYPE.pan]) expect(everything, leak).not.toContain(leak);

    // A type that became MEDICAL after the template was saved is named to nobody without hr:documents:sensitive.
    world.hrDocumentType.find((t) => t.id === TYPE.pan)!.category = "MEDICAL";
    expect(await state()).toBeNull();
    const viewOnly = await run(() => views.getHrChecklistRun(actor("vic", "EMPLOYEE", ["hr:view"]), R.a));
    expect(viewOnly.tasks[2].documentRequirement).toBeNull();
    const sensitive = await run(() => views.getHrChecklistRun(HR(), R.a));
    expect(sensitive.tasks[2].documentRequirement).toEqual({ typeName: "PAN card", state: "verified" });
  });
});

describe("kinds that are not live", () => {
  it("runs and tasks of a not-live kind (a hand-inserted row of a retired kind) are invisible everywhere", async () => {
    const lists = await Promise.all(
      (["open", "done", "cancelled"] as const).map((status) => run(() => views.listHrChecklistRuns(HR(), { status })))
    );
    expect(lists.flatMap((l) => l.items.map((r) => r.id))).not.toContain(R.x);
    expect(await refusedWith(run(() => views.getHrChecklistRun(HR(), R.x)))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_RUN_NOT_FOUND" });
    const unassigned = await run(() => views.listUnassignedHrChecklistTasks(HR(), {}));
    expect(JSON.stringify(unassigned)).not.toContain("Test exit");
    const mine = await run(() => views.listMyHrChecklistTasks(actor("ivan", "EMPLOYEE")));
    expect(JSON.stringify(mine)).not.toContain("Test exit");
    expect((await run(() => views.listPersonHrChecklists(HR(), "bea"))).map((r) => r.id)).toEqual([R.b]);
  });
});

describe("an hr:view holder's own exit checklist (plan 6 D5, final review SF2)", () => {
  it("their own OFFBOARDING runs leave every HR list and queue and are 404 by id (any id case); others' stay; own ONBOARDING unchanged", async () => {
    const own = addRun(world, {
      kind: "OFFBOARDING",
      subjectUserId: "hal",
      anchorDate: "2026-12-31",
      templateName: "Standard exit",
      createdAt: new Date("2026-12-14T09:00:00Z"),
      tasks: [{ title: "Test hal exit access", ownerRole: "HR", assigneeId: null, dueDate: "2026-12-14", note: "Test hal secret note" }]
    });
    const ownCancelled = addRun(world, {
      kind: "OFFBOARDING",
      status: "CANCELLED",
      subjectUserId: "hal",
      anchorDate: "2026-11-30",
      templateName: "Standard exit",
      cancelReason: "Test hal cancel reason",
      createdAt: new Date("2026-11-01T09:00:00Z"),
      tasks: [{ title: "Test hal old exit", ownerRole: "HR", assigneeId: null, dueDate: "2026-11-30" }]
    });
    const peer = addRun(world, {
      kind: "OFFBOARDING",
      subjectUserId: "bea",
      anchorDate: "2026-12-31",
      templateName: "Standard exit",
      createdAt: new Date("2026-12-14T10:00:00Z"),
      tasks: [{ title: "Test bea exit access", ownerRole: "HR", assigneeId: null, dueDate: "2026-12-14" }]
    });
    const halOnboarding = addRun(world, {
      subjectUserId: "hal",
      anchorDate: "2026-12-20",
      createdAt: new Date("2026-12-13T09:00:00Z"),
      tasks: [{ title: "Test hal joining", ownerRole: "IT", assigneeId: "ivan", dueDate: "2026-12-20" }]
    });

    const asHal = [HR(), actor("HAL", "HR")];
    for (const hal of asHal) {
      const lists = await Promise.all((["open", "done", "cancelled"] as const).map((status) => run(() => views.listHrChecklistRuns(hal, { status }))));
      const listed = lists.flatMap((l) => l.items.map((r) => r.id));
      expect(listed).not.toContain(own.runId);
      expect(listed).not.toContain(ownCancelled.runId);
      expect(listed).toEqual(expect.arrayContaining([peer.runId, halOnboarding.runId]));
      for (const id of [own.runId, ownCancelled.runId, own.runId.toUpperCase()]) {
        expect(await refusedWith(run(() => views.getHrChecklistRun(hal, id)))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_RUN_NOT_FOUND" });
      }
      expect((await run(() => views.getHrChecklistRun(hal, halOnboarding.runId))).id).toBe(halOnboarding.runId);
      const queue = JSON.stringify(await run(() => views.listUnassignedHrChecklistTasks(hal, {})));
      expect(queue).not.toContain("Test hal exit access");
      expect(queue).not.toContain("Test hal secret note");
      expect(queue).toContain("Test bea exit access");
      const person = await run(() => views.listPersonHrChecklists(hal, "hal"));
      expect(person.map((r) => r.id)).toEqual([halOnboarding.runId]);
    }

    // Another HR person still sees Hal's exit checklist, with its note and reason.
    addHrUser(world, { id: "hana", role: "HR", name: "Hana Test" });
    const hana = actor("hana", "HR");
    const view = await run(() => views.getHrChecklistRun(hana, own.runId));
    expect(view.tasks[0].note).toBe("Test hal secret note");
    expect((await run(() => views.getHrChecklistRun(hana, ownCancelled.runId))).cancelReason).toBe("Test hal cancel reason");
    expect((await run(() => views.listPersonHrChecklists(hana, "hal"))).map((r) => r.id)).toEqual([own.runId, halOnboarding.runId, ownCancelled.runId]);
    expect(JSON.stringify(await run(() => views.listUnassignedHrChecklistTasks(hana, {})))).toContain("Test hal exit access");
  });
});

describe("My checklists (HRMS round 3)", () => {
  it("listMyHrChecklistRuns returns only the caller's own runs, counts only", async () => {
    const asha = await run(() => views.listMyHrChecklistRuns(actor("asha", "EMPLOYEE")));
    expect(asha.items).toHaveLength(1);
    expect(asha.items[0]).toEqual({ templateName: expect.any(String), kind: "ONBOARDING", status: "OPEN", done: expect.any(Number), total: 6, startedAt: "2026-12-10T09:00:00.000Z" });
    expect(Object.keys(asha.items[0]).sort()).toEqual(["done", "kind", "startedAt", "status", "templateName", "total"]);
    const json = JSON.stringify(asha);
    for (const leak of [R.a, R.b, "Test welcome", "Test PAN", "Test waiting", "Test not needed", "ivan", "Bea", "runId", "assignee", "note"]) {
      expect(json, leak).not.toContain(leak);
    }
    // Someone else's runs never; a person with none gets an empty list; re-cased ids are the same person.
    expect((await run(() => views.listMyHrChecklistRuns(actor("ivan", "EMPLOYEE")))).items).toEqual([]);
    expect((await run(() => views.listMyHrChecklistRuns(actor("BEA", "EMPLOYEE")))).items).toHaveLength(1);
    // An agent or deleted account sees nothing; the module switched off hides it all.
    expect((await run(() => views.listMyHrChecklistRuns(actor("bot", "EMPLOYEE")))).items).toEqual([]);
    gate.onboardingOn = false;
    expect((await run(() => views.listMyHrChecklistRuns(actor("asha", "EMPLOYEE")))).items).toEqual([]);
  });
});
