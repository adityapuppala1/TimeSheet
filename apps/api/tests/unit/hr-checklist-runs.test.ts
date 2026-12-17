/**
 * HRMS phase 4a, Task 3: starting and cancelling checklist runs (services/hr-checklists/run.service.ts;
 * plan 4a D3, D4, D5, D6, D7, D10, D11, D12) against the in-memory tenant of
 * tests/helpers/hr-change-world.ts, through the REAL tenant context (runInTenant). The HRMS gate and
 * status are mocked with mutable switches; the in-app notice goes through the REAL notify.service with
 * dispatchInAppToMany wrapped in a spy, and the mailer is mocked (the dev box sends real mail). "Today" is
 * pinned to 2026-12-15 (server zone). Invented names and ids only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addChecklistDocTypes, day, SEED_TEMPLATE_ID, seedStandardJoining } from "../helpers/hr-checklist-fixtures.js";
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

const mail = vi.hoisted(() => ({ sent: 0 }));
vi.mock("../../src/services/mail.service.js", () => ({
  sendMail: vi.fn(async () => {
    mail.sent += 1;
    return { ok: true, status: "SENT" };
  })
}));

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

const svc = await import("../../src/services/hr-checklists/run.service.js");
const templates = await import("../../src/services/hr-checklists/template.service.js");

const ORG = "org-1";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let logged: string[];

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const EMPLOYEE = () => actor("asha", "EMPLOYEE");
const ADMIN = () => actor("adam", "ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const start = (who = HR(), subjectUserId = "asha", templateId = SEED_TEMPLATE_ID) => run(() => svc.startHrChecklistRun(who, { templateId, subjectUserId }));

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
const runTasks = (runId: string) => world.hrChecklistTask.filter((t) => t.runId === runId).sort((a, b) => a.sortOrder - b.sortOrder);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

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
  addHrUser(world, { id: "ivan", role: "EMPLOYEE", name: "Ivan Test" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", status: "INACTIVE" });
  addChecklistDocTypes(world);
  seedStandardJoining(world);
  const built = hrWorldClient(world);
  client = built.client;
  raw = built.raw;
  // Mark the span of every transaction, so a notice sent inside one is caught.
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
  notices.calls = [];
  notices.inTx = false;
  mail.sent = 0;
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

describe("starting a joining checklist", () => {
  it("HR starts Standard joining for Asha: 11 tasks, due dates from her join date, the manager and Asha assigned, IT/ADMIN/FINANCE in the queue, one audit row", async () => {
    const view = await start();
    expect(view).toMatchObject({
      kind: "ONBOARDING",
      subject: { id: "asha", name: "Asha Test", active: true },
      templateName: "Standard joining",
      templateVersion: 1,
      anchorDate: "2026-12-18",
      status: "OPEN",
      progress: { done: 0, total: 11, overdue: 0 },
      completedAt: null,
      cancelledAt: null,
      cancelReason: null,
      can: { cancel: true }
    });
    expect(view.tasks.map((t) => [t.title, t.dueDate, t.assignee?.id ?? null])).toEqual([
      ["Send the welcome email and first-day plan", "2026-12-15", null],
      ["Prepare the laptop and work accounts", "2026-12-16", null],
      ["Set up building access and the ID card", "2026-12-18", null],
      ["Share your PAN card", "2026-12-18", "asha"],
      ["Fill in your bank and emergency contact details in My HR profile", "2026-12-21", "asha"],
      ["First-week check-in", "2026-12-23", "ravi"],
      ["Share your address proof", "2026-12-25", "asha"],
      ["Read and accept the company policies", "2026-12-25", "asha"],
      ["Add to payroll and statutory registrations (PF and ESI where they apply)", "2026-12-25", null],
      ["Share your degree certificate", "2027-01-01", "asha"],
      ["30-day check-in", "2027-01-17", "ravi"]
    ]);
    expect(view.tasks[0]).toMatchObject({ dueState: "today", overdueDays: 0, status: "TODO", assigneeInactive: false });
    expect(view.tasks[3].documentRequirement).toEqual({ typeName: "PAN card", state: "missing" });
    expect(view.tasks[0].documentRequirement).toBeNull();

    const stored = world.hrChecklistRun;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: view.id,
      templateId: SEED_TEMPLATE_ID,
      templateVersion: 1,
      kind: "ONBOARDING",
      subjectUserId: "asha",
      status: "OPEN",
      openKey: "ONBOARDING:user:asha",
      startedById: "hal"
    });
    expect(dayOf(stored[0].anchorDate)).toBe("2026-12-18");
    const tasks = runTasks(view.id);
    expect(tasks).toHaveLength(11);
    expect(tasks.every((t) => t.assigneeSource === "AUTO" && t.status === "TODO")).toBe(true);
    expect(tasks.map((t) => t.offsetDays)).toEqual([-3, -2, 0, 0, 3, 5, 7, 7, 7, 14, 30]);

    const rows = audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: "hal", action: "hr.checklist_started", entity: "HrChecklistRun", entityId: view.id });
    expect(rows[0].metadata).toEqual({ runId: view.id, templateId: SEED_TEMPLATE_ID, templateVersion: 1 });
    expect(JSON.stringify(rows)).not.toMatch(/Asha|Standard joining|2026-12-18|PAN/);
  });

  it("a named owner from the template is assigned when active, and goes to the queue when deactivated (D4)", async () => {
    world.hrChecklistTemplateTask.find((t) => t.ownerRole === "IT")!.ownerUserId = "ivan";
    world.hrChecklistTemplateTask.find((t) => t.ownerRole === "FINANCE")!.ownerUserId = "gone";
    const view = await start();
    const byTitle = new Map(view.tasks.map((t) => [t.title, t]));
    expect(byTitle.get("Prepare the laptop and work accounts")!.assignee).toEqual({ id: "ivan", name: "Ivan Test", avatarUrl: null });
    expect(byTitle.get("Add to payroll and statutory registrations (PF and ESI where they apply)")!.assignee).toBeNull();
    expect(runTasks(view.id).find((t) => t.ownerRole === "FINANCE")!.assigneeId).toBeNull();
  });

  it("a non-EMPLOYEE task whose named owner is the subject goes to the queue, never to the subject", async () => {
    // Asha is an active human, so a template could name her as the IT and HR owner; her own joining must not give her those.
    world.hrChecklistTemplateTask.find((t) => t.ownerRole === "IT")!.ownerUserId = "ASHA";
    world.hrChecklistTemplateTask.find((t) => t.ownerRole === "HR")!.ownerUserId = "asha";
    // And a manager who is the subject (impossible by the org rules; defended anyway).
    world.user.find((u) => u.id === "asha")!.managerId = "asha";
    const view = await start();
    const notEmployee = runTasks(view.id).filter((t) => t.ownerRole !== "EMPLOYEE");
    expect(notEmployee.map((t) => t.assigneeId)).toEqual(notEmployee.map(() => null));
    expect(runTasks(view.id).filter((t) => t.ownerRole === "EMPLOYEE").every((t) => t.assigneeId === "asha")).toBe(true);
  });

  it("no join date is 422 HR_CHECKLIST_NO_ANCHOR; 31 days ago is HR_CHECKLIST_ANCHOR_PAST; 30 days ago and a future date start", async () => {
    const asha = world.user.find((u) => u.id === "asha")!;
    asha.joinDate = null;
    expect(await refusedWith(start())).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_NO_ANCHOR", message: "Add this person's join date first." });
    asha.joinDate = day("2026-11-14");
    expect(await refusedWith(start())).toMatchObject({
      statusCode: 422,
      code: "HR_CHECKLIST_ANCHOR_PAST",
      message: "A joining checklist can start up to 30 days after the join date."
    });
    expect(world.hrChecklistRun).toHaveLength(0);
    expect(audits()).toHaveLength(0);

    asha.joinDate = day("2026-11-15");
    const past = await start();
    expect(past.anchorDate).toBe("2026-11-15");
    // Its tasks are already overdue but the 30-day one (due today): the progress says so, from the server's today.
    expect(past.progress.overdue).toBe(10);
    await run(() => svc.cancelHrChecklistRun(HR(), past.id, { reason: "Test restart" }));

    asha.joinDate = day("2027-03-01");
    const future = await start();
    expect(future.anchorDate).toBe("2027-03-01");
    expect(future.tasks[0].dueDate).toBe("2027-02-26");
  });

  it("a second start for the same person is 409 HR_CHECKLIST_RUN_EXISTS; after cancel a new one starts", async () => {
    const first = await start();
    expect(await refusedWith(start(HR_ADMIN()))).toMatchObject({
      statusCode: 409,
      code: "HR_CHECKLIST_RUN_EXISTS",
      message: "This person already has an open joining checklist."
    });
    expect(world.hrChecklistRun).toHaveLength(1);
    expect(world.hrChecklistTask).toHaveLength(11);
    expect(audits()).toHaveLength(1);

    await run(() => svc.cancelHrChecklistRun(HR(), first.id, { reason: "Test wrong template" }));
    const second = await start(HR_ADMIN());
    expect(second.id).not.toBe(first.id);
    expect(world.hrChecklistRun.filter((r) => r.status === "OPEN").map((r) => r.id)).toEqual([second.id]);
  });

  it("the open key is the sha256 form when the plain key would overflow VARCHAR(191)", async () => {
    const longId = `p${"x".repeat(185)}`;
    addHrUser(world, { id: longId, role: "EMPLOYEE", name: "Long Test", joinDate: day("2026-12-18") });
    const view = await start(HR(), longId);
    const key = world.hrChecklistRun.find((r) => r.id === view.id)!.openKey as string;
    expect(key).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await refusedWith(start(HR(), longId))).toMatchObject({ code: "HR_CHECKLIST_RUN_EXISTS" });
  });

  it("an archived template is 409 HR_CHECKLIST_TEMPLATE_ARCHIVED; an EMPLOYEE and an ADMIN (no hr:*) get 403; HR starting their own is 403 HR_CHECKLIST_OWN_RUN", async () => {
    world.hrChecklistTemplate[0].archivedAt = new Date("2026-12-14T00:00:00Z");
    expect(await refusedWith(start())).toMatchObject({
      statusCode: 409,
      code: "HR_CHECKLIST_TEMPLATE_ARCHIVED",
      message: "This template is archived. Restore it or choose another."
    });
    world.hrChecklistTemplate[0].archivedAt = null;

    for (const who of [EMPLOYEE(), ADMIN()]) {
      expect(await refusedWith(start(who, "ivan"))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN", message: "You can't change HR checklists." });
    }
    expect(await refusedWith(start(HR(), "hal"))).toMatchObject({
      statusCode: 403,
      code: "HR_CHECKLIST_OWN_RUN",
      message: "Someone else in HR must change your own checklist."
    });
    // A re-cased id is still yourself.
    expect(await refusedWith(start(HR(), "HAL"))).toMatchObject({ code: "HR_CHECKLIST_OWN_RUN" });
    // An inactive person, an unknown id and a not-UUID template.
    expect(await refusedWith(start(HR(), "gone"))).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_SUBJECT_INACTIVE" });
    expect(await refusedWith(start(HR(), "nobody"))).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    expect(await refusedWith(start(HR(), "asha", "6c1f0c8e-0000-4000-8000-000000000000"))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
    await expect(run(() => svc.startHrChecklistRun(HR(), { templateId: "not-a-uuid", subjectUserId: "asha" }))).rejects.toThrow();
    await expect(run(() => svc.startHrChecklistRun(HR(), { templateId: SEED_TEMPLATE_ID, subjectUserId: "asha", actorId: "hana" }))).rejects.toThrow();
    expect(world.hrChecklistRun).toHaveLength(0);
  });

  it("hr:manage alone (no hr:view) can neither start nor cancel", async () => {
    const view = await start();
    const manageOnly = { id: "hana", role: "HR_ADMIN", permissions: ["hr:manage"], ip: "10.0.0.9" };
    expect(await refusedWith(start(manageOnly, "ivan"))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
    expect(await refusedWith(run(() => svc.cancelHrChecklistRun(manageOnly, view.id, { reason: "Test reason" })))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
  });

  it("a unique collision on anything but the open key is 409 HR_REQUEST_BUSY, not HR_CHECKLIST_RUN_EXISTS", async () => {
    client.hrChecklistTask.createMany = async () => {
      throw Object.assign(new Error("Unique constraint failed on id"), { code: "P2002", meta: { modelName: "HrChecklistTask", target: ["id"] } });
    };
    expect(await refusedWith(start())).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    expect(world.hrChecklistRun).toHaveLength(0);
  });

  it("the start re-checks the subject under its share lock: a join date cleared or an account deactivated by then is refused", async () => {
    // The plain pre-checks pass; the transaction's read (after the template and subject share locks) sees the change.
    // (A refused transaction restores the world's rows from a snapshot, so Asha's row is looked up afresh each time.)
    const ashaRow = () => world.user.find((u) => u.id === "asha")!;
    const transaction = client.$transaction;
    for (const [change, code] of [
      [() => (ashaRow().joinDate = null), "HR_CHECKLIST_NO_ANCHOR"],
      [() => (ashaRow().joinDate = day("2026-10-01")), "HR_CHECKLIST_ANCHOR_PAST"],
      [() => (ashaRow().status = "INACTIVE"), "HR_CHECKLIST_SUBJECT_INACTIVE"]
    ] as const) {
      ashaRow().joinDate = day("2026-12-18");
      ashaRow().status = "ACTIVE";
      client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => (change(), transaction(fn));
      expect(await refusedWith(start())).toMatchObject({ statusCode: 422, code });
      client.$transaction = transaction;
    }
    expect(world.hrChecklistRun).toHaveLength(0);
    // And the manager the MANAGER tasks get is the one read then.
    const asha = ashaRow();
    asha.joinDate = day("2026-12-19");
    asha.status = "ACTIVE";
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => ((asha.managerId = "ivan"), (asha.joinDate = day("2026-12-20")), transaction(fn));
    const view = await start();
    client.$transaction = transaction;
    expect(view.anchorDate).toBe("2026-12-20");
    expect(view.tasks.filter((t) => t.ownerRole === "MANAGER").map((t) => t.assignee?.id)).toEqual(["ivan", "ivan"]);
  });

  it("a template of a kind that is not live (a hand-inserted row of a retired kind) is 404, never started", async () => {
    world.hrChecklistTemplate[0].kind = "RETIRED";
    expect(await refusedWith(start())).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
    expect(world.hrChecklistRun).toHaveLength(0);
  });

  it("onboarding switched off: start and cancel are 403 HRMS_MODULE_OFF", async () => {
    const view = await start();
    gate.onboardingOn = false;
    expect(await refusedWith(start(HR(), "ivan"))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(await refusedWith(run(() => svc.cancelHrChecklistRun(HR(), view.id, { reason: "Test switched off" })))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(world.hrChecklistRun.find((r) => r.id === view.id)!.status).toBe("OPEN");
  });

  it("start locks the template LOCK IN SHARE MODE and never a User row FOR UPDATE (D11)", async () => {
    raw.length = 0;
    await start();
    expect(raw.length).toBeGreaterThan(0);
    expect(raw[0].sql).toMatch(/FROM `HrChecklistTemplate` WHERE id = \? LOCK IN SHARE MODE/);
    expect(raw[0].values).toEqual([SEED_TEMPLATE_ID]);
    // Then the subject's and the actor's rows, shared, in one statement ascending by id (the order the user PATCH
    // locks in, so neither can deadlock the other), and nothing else locked.
    expect(raw[1].sql).toMatch(/FROM `User` WHERE id IN \(\?, \?\) ORDER BY id LOCK IN SHARE MODE/);
    expect(raw[1].values[0]).toBe("asha");
    expect(raw[1].values).toHaveLength(2);
    expect(raw).toHaveLength(2);
    expect(raw.filter((s) => /`User`/.test(s.sql) && /FOR UPDATE/.test(s.sql))).toEqual([]);
    expect(raw.filter((s) => /`HrChecklistTemplate`/.test(s.sql) && /FOR UPDATE/.test(s.sql))).toEqual([]);
  });

  it("the assigned notice goes once per distinct active assignee, in-app only, fixed copy, after commit; none for a failed start", async () => {
    world.hrChecklistTemplateTask.find((t) => t.ownerRole === "IT")!.ownerUserId = "ivan";
    await start();
    await settle();
    expect(notices.calls).toHaveLength(1);
    const call = notices.calls[0];
    expect(call.inTx).toBe(false);
    expect([...call.userIds].sort()).toEqual(["asha", "ivan", "ravi"]);
    expect(call).toMatchObject({
      category: "hr.checklist_assigned",
      title: "You have new checklist tasks",
      body: "Open My work to see them.",
      link: "/app/my-work#hr-tasks"
    });
    const rows = world.notification;
    expect(rows.map((n) => n.userId).sort()).toEqual(["asha", "ivan", "ravi"]);
    expect(JSON.stringify(rows)).not.toMatch(/Asha|laptop|PAN|Standard joining|2026-12-18|runId|\b11\b/);
    expect(mail.sent).toBe(0);
    expect(logged.some((l) => l.includes("[hr-checklist-notice] sent 3"))).toBe(true);

    notices.calls = [];
    await refusedWith(start(HR_ADMIN()));
    await settle();
    expect(notices.calls).toEqual([]);
  });

  it("no notice while onboarding is off at send time, and an inactive assignee is never told", async () => {
    const { noticeHrChecklistAssigned } = await import("../../src/services/hr-checklists/checklist-notices.js");
    await run(() => noticeHrChecklistAssigned("ONBOARDING", ["gone", "ravi", "RAVI", "nobody"]));
    expect(notices.calls.map((c) => c.userIds)).toEqual([["ravi"]]);
    gate.onboardingOn = false;
    await run(() => noticeHrChecklistAssigned("ONBOARDING", ["ravi"]));
    expect(notices.calls).toHaveLength(1);
    await run(() => noticeHrChecklistAssigned("OFFBOARDING", ["ravi"]));
    expect(notices.calls).toHaveLength(1);
    expect(world.notification).toHaveLength(1);
  });

  it("a notice failure never throws and is logged by code only", async () => {
    const { noticeHrChecklistAssigned } = await import("../../src/services/hr-checklists/checklist-notices.js");
    client.notification.createMany = async () => {
      throw Object.assign(new Error("Asha Test could not be told"), { code: "P1001" });
    };
    await expect(run(() => noticeHrChecklistAssigned("ONBOARDING", ["ravi"]))).resolves.toBeUndefined();
    expect(logged.some((l) => l.includes("[hr-checklist-notice]") && l.includes("P1001"))).toBe(true);
    expect(logged.join("\n")).not.toContain("Asha");
  });
});

describe("cancelling a checklist", () => {
  it("cancel stores the reason, clears the open key, audits { runId } only; cancelling twice is 409 HR_CHECKLIST_RUN_CLOSED", async () => {
    const view = await start();
    const reason = "Test reason naming Asha Test's private matter";
    const cancelled = await run(() => svc.cancelHrChecklistRun(HR_ADMIN(), view.id, { reason }));
    expect(cancelled).toMatchObject({ id: view.id, status: "CANCELLED", cancelReason: reason, can: { cancel: false } });
    expect(cancelled.cancelledAt).toBe("2026-12-15T12:00:00.000Z");
    expect(cancelled.tasks.every((t) => !t.can.complete && !t.can.skip && !t.can.edit)).toBe(true);
    const row = world.hrChecklistRun.find((r) => r.id === view.id)!;
    expect(row).toMatchObject({ status: "CANCELLED", openKey: null, cancelledById: "hana", cancelReason: reason });
    // Open tasks stay as they are.
    expect(runTasks(view.id).every((t) => t.status === "TODO")).toBe(true);
    const cancelAudit = audits("hr.checklist_cancelled");
    expect(cancelAudit).toHaveLength(1);
    expect(cancelAudit[0]).toMatchObject({ actorId: "hana", entity: "HrChecklistRun", entityId: view.id, metadata: { runId: view.id } });
    expect(JSON.stringify(world.auditLog)).not.toContain("private matter");

    expect(await refusedWith(run(() => svc.cancelHrChecklistRun(HR_ADMIN(), view.id, { reason: "Test again" })))).toMatchObject({
      statusCode: 409,
      code: "HR_CHECKLIST_RUN_CLOSED",
      message: "This checklist is finished or cancelled."
    });
    expect(audits("hr.checklist_cancelled")).toHaveLength(1);
  });

  it("cancel needs hr:manage and a reason, is 404 for an unknown run, and HR cannot cancel their own; it locks the run FOR UPDATE first", async () => {
    const view = await start();
    expect(await refusedWith(run(() => svc.cancelHrChecklistRun(EMPLOYEE(), view.id, { reason: "Test reason" })))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });
    await expect(run(() => svc.cancelHrChecklistRun(HR(), view.id, { reason: "x" }))).rejects.toThrow();
    expect(await refusedWith(run(() => svc.cancelHrChecklistRun(HR(), "no-such-run", { reason: "Test reason" })))).toMatchObject({
      statusCode: 404,
      code: "HR_CHECKLIST_RUN_NOT_FOUND",
      message: "Checklist not found."
    });
    // Hal's own checklist, started by Hana.
    const own = await run(() => svc.startHrChecklistRun(HR_ADMIN(), { templateId: SEED_TEMPLATE_ID, subjectUserId: "hal" }));
    expect(await refusedWith(run(() => svc.cancelHrChecklistRun(HR(), own.id, { reason: "Test own" })))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_OWN_RUN" });

    raw.length = 0;
    await run(() => svc.cancelHrChecklistRun(HR(), view.id, { reason: "Test locked" }));
    expect(raw[0].sql).toMatch(/FROM `HrChecklistRun` WHERE id = \? FOR UPDATE/);
    expect(raw.filter((s) => /`User`/.test(s.sql) && /FOR UPDATE/.test(s.sql))).toEqual([]);
  });
});

describe("versioning by copy", () => {
  it("editing the template after the start changes nothing in the run (versioning by copy, D3)", async () => {
    const view = await start();
    const before = structuredClone(runTasks(view.id));
    const detail = await run(() => templates.getHrChecklistTemplate(HR_ADMIN(), SEED_TEMPLATE_ID));
    const edited = await run(() =>
      templates.updateHrChecklistTemplate(HR_ADMIN(), SEED_TEMPLATE_ID, {
        kind: "ONBOARDING",
        name: "Standard joining renamed",
        description: null,
        tasks: detail.tasks.slice(0, 2).map((t) => ({
          title: `${t.title} (edited)`,
          description: null,
          ownerRole: t.ownerRole,
          ownerUserId: null,
          offsetDays: t.offsetDays + 1,
          required: t.required,
          requiresDocumentTypeId: null
        }))
      })
    );
    expect(edited.version).toBe(2);
    expect(runTasks(view.id)).toEqual(before);
    const again = await run(async () => (await import("../../src/services/hr-checklists/run-views.js")).getHrChecklistRun(HR(), view.id));
    expect(again).toMatchObject({ templateName: "Standard joining", templateVersion: 1, progress: { total: 11 } });
  });
});
