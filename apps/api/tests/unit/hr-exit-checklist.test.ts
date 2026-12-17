/**
 * HRMS phase 6, Task 2: the exit checklist (services/hr-offboarding/exit-checklist.ts) and the OFFBOARDING kind
 * (services/hr-checklists/checklist-kinds.ts; plan 6 D9, D14), against the in-memory tenant of tests/helpers/hr-change-world.ts
 * through the REAL tenant context. The People (HR) status is mocked; dispatchInAppToMany is a recorder and the mailer is mocked
 * (the dev box sends real mail). Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ offboardingOn: true }));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: false, onboarding: true, offboarding: gate.offboardingOn, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module === "offboarding" && !gate.offboardingOn) throw new AppError(403, "Off.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "offboarding") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ noticeDaysByType: {}, checkerFallbackToSuperAdmin: false }))
  };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));
const sent = vi.hoisted(() => ({ inApp: [] as Array<{ userIds: string[]; category: string }> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async () => undefined),
    dispatchInAppToMany: vi.fn(async (args: { userIds: string[]; category: string }) => {
      sent.inApp.push({ userIds: [...args.userIds], category: args.category });
      return args.userIds.length;
    })
  };
});

const { ensureExitChecklist, cancelExitChecklist } = await import("../../src/services/hr-offboarding/exit-checklist.js");
const { hrChecklistKindSpec } = await import("../../src/services/hr-checklists/checklist-kinds.js");
const runs = await import("../../src/services/hr-checklists/run.service.js");
const exits = await import("../../src/services/hr-offboarding/exit.service.js");
const { hrExitOpenKey } = await import("../../src/services/hr-offboarding/exit-access.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "7d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f50";
const STANDARD = "0f6e5d4c-3b2a-4190-8f7e-000000000001";
const OTHER = "0f6e5d4c-3b2a-4190-8f7e-000000000002";
const NEWER = "0f6e5d4c-3b2a-4190-8f7e-000000000003";
const DAY_MS = 86_400_000;
const NOW = new Date("2026-12-15T06:00:00Z");
const TODAY = todayKeyFor(NOW, null, serverTimezone);
const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const day = (k: string) => new Date(`${k}T00:00:00.000Z`);
const key = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.8" });

/** D9's nine Standard exit tasks: [title, owner, offset]. */
const STANDARD_TASKS: Array<[string, string, number]> = [
  ["Confirm the last working day and notice", "HR", -30],
  ["Plan the knowledge handover", "MANAGER", -21],
  ["Exit interview", "HR", -7],
  ["Return laptop, ID card and other assets", "EMPLOYEE", -1],
  ["Collect assets and confirm their condition", "IT", 0],
  ["Remove system access: email, SaaS tools, VPN", "IT", 0],
  ["Review API keys and integrations they created", "ADMIN", 0],
  ["Hand off full and final settlement inputs", "FINANCE", 3],
  ["Issue the relieving and experience letters", "HR", 7]
];

let world: HrChangeWorld;
let w: ReturnType<typeof hrWorldClient>;
const run = <T>(fn: () => Promise<T>) => runInTenant(w.client as never, fn, ORG);

function template(id: string, name: string, code: string | null, createdAt: Date, tasks: Array<[string, string, number]>) {
  world.hrChecklistTemplate.push({ id, kind: "OFFBOARDING", name, code, version: 1, description: null, archivedAt: null, createdById: null, updatedById: null, createdAt, updatedAt: createdAt });
  tasks.forEach(([title, ownerRole, offsetDays], i) =>
    world.hrChecklistTemplateTask.push({ id: `${id}-t${i}`, templateId: id, title, description: null, ownerRole, ownerUserId: null, offsetDays, required: true, requiresDocumentTypeId: null, sortOrder: i + 1 })
  );
}

function acceptedExit(userId: string, lastDay: string, over: Record<string, unknown> = {}) {
  const id = `exit-${userId}`;
  world.hrExit.push({
    id,
    userId,
    type: "RESIGNATION",
    status: "ACCEPTED",
    openKey: hrExitOpenKey(userId),
    submittedOn: day(TODAY),
    submittedById: userId,
    proposedLastDay: day(lastDay),
    lastWorkingDate: day(lastDay),
    acceptedAt: new Date(NOW.getTime() - 60_000),
    acceptedById: "hal",
    fnfStatus: "PENDING",
    createdAt: NOW,
    ...over
  });
  return id;
}

const offboardingRuns = (userId: string) => world.hrChecklistRun.filter((r) => r.kind === "OFFBOARDING" && r.subjectUserId === userId);

beforeEach(() => {
  gate.offboardingOn = true;
  sent.inApp = [];
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", managerId: "ravi", lastWorkingDate: null });
  addHrUser(world, { id: "meera", role: "EMPLOYEE", name: "Meera Test", managerId: null, lastWorkingDate: null });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test", managerId: null });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", managerId: null });
  template(STANDARD, "Standard exit", "STANDARD_EXIT", new Date("2026-12-01T00:00:00Z"), STANDARD_TASKS);
  w = hrWorldClient(world);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ensureExitChecklist (D9)", () => {
  it("acceptance starts STANDARD_EXIT anchored on the last day with the D9 offsets; a second call starts nothing", async () => {
    const exitId = acceptedExit("asha", plus(40));
    await run(() => ensureExitChecklist(exitId));
    const [r] = offboardingRuns("asha");
    expect(r).toMatchObject({ templateId: STANDARD, status: "OPEN", startedById: "hal", openKey: "OFFBOARDING:user:asha" });
    expect(key(r.anchorDate)).toBe(plus(40));
    const tasks = world.hrChecklistTask.filter((t) => t.runId === r.id).sort((a, b) => a.sortOrder - b.sortOrder);
    expect(tasks.map((t) => [t.title, key(t.dueDate)])).toEqual(STANDARD_TASKS.map(([title, , offset]) => [title, plus(40 + offset)]));
    // EMPLOYEE -> Asha, MANAGER -> Ravi, everyone else the HR queue.
    expect(tasks.find((t) => t.ownerRole === "EMPLOYEE")?.assigneeId).toBe("asha");
    expect(tasks.find((t) => t.ownerRole === "MANAGER")?.assigneeId).toBe("ravi");
    expect(world.auditLog.filter((a) => a.action === "hr.checklist_started")).toHaveLength(1);
    expect(sent.inApp).toEqual([{ userIds: expect.arrayContaining(["asha", "ravi"]), category: "hr.checklist_assigned" }]);

    await run(() => ensureExitChecklist(exitId));
    expect(offboardingRuns("asha")).toHaveLength(1);
    // A SUBMITTED, WITHDRAWN or unknown exit starts nothing.
    world.hrExit.push({ id: "sub", userId: "meera", status: "SUBMITTED", lastWorkingDate: null, acceptedAt: null, acceptedById: null });
    await run(() => ensureExitChecklist("sub"));
    await run(() => ensureExitChecklist("nope"));
    expect(offboardingRuns("meera")).toHaveLength(0);
  });

  it("no active OFFBOARDING template: no run, no throw; the newest active one is used when STANDARD_EXIT is archived", async () => {
    world.hrChecklistTemplate[0].archivedAt = NOW;
    const exitId = acceptedExit("asha", plus(20));
    const errors = vi.spyOn(console, "error");
    await expect(run(() => ensureExitChecklist(exitId))).resolves.toBeUndefined();
    expect(offboardingRuns("asha")).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();

    template(OTHER, "Contractor exit", null, new Date("2026-12-02T00:00:00Z"), [["Return the badge", "EMPLOYEE", 0]]);
    template(NEWER, "Short exit", null, new Date("2026-12-10T00:00:00Z"), [["Say goodbye", "MANAGER", -1]]);
    await run(() => ensureExitChecklist(exitId));
    expect(offboardingRuns("asha")).toEqual([expect.objectContaining({ templateId: NEWER })]);
  });

  it("a run HR cancelled after acceptance is never restarted", async () => {
    const exitId = acceptedExit("asha", plus(20));
    await run(() => ensureExitChecklist(exitId));
    const [r] = offboardingRuns("asha");
    await run(() => runs.cancelHrChecklistRun(actor("hal", "HR"), r.id, { reason: "Handled by hand" }));
    expect(offboardingRuns("asha")[0].status).toBe("CANCELLED");
    await run(() => ensureExitChecklist(exitId));
    expect(offboardingRuns("asha")).toHaveLength(1);
  });
});

describe("cancelExitChecklist and the OFFBOARDING kind (D9)", () => {
  it("rescind cancels the open OFFBOARDING run; the OFFBOARDING kind's anchor follows the exit, never User.lastWorkingDate", async () => {
    const exitId = acceptedExit("asha", plus(30));
    await run(() => ensureExitChecklist(exitId));
    const [r] = offboardingRuns("asha");

    const spec = hrChecklistKindSpec("OFFBOARDING")!;
    expect(spec).toMatchObject({ module: "offboarding", startableByHr: true, remindWhenSubjectInactive: true, startWindowPastDays: null });
    world.user.find((u) => u.id === "asha")!.lastWorkingDate = day(plus(99));
    world.user.find((u) => u.id === "meera")!.lastWorkingDate = day(plus(99));
    await run(async () => {
      expect(await spec.currentAnchor(w.client as never, { subjectUserId: "asha" })).toBe(plus(30));
      expect(await spec.currentAnchor(w.client as never, { subjectUserId: "meera" })).toBeNull();
      expect(await spec.currentAnchor(w.client as never, { subjectUserId: null, preJoinerId: "pj-1" })).toBeNull();
      const many = await spec.currentAnchors(w.client as never, [
        { id: "r1", subjectUserId: "asha" },
        { id: "r2", subjectUserId: "meera" }
      ]);
      expect([...many.entries()]).toEqual([
        ["r1", plus(30)],
        ["r2", null]
      ]);
    });
    // A SUBMITTED exit anchors nothing either; an LWD change moves the anchor.
    world.hrExit[0].lastWorkingDate = day(plus(45));
    await run(async () => expect(await spec.currentAnchor(w.client as never, { subjectUserId: "asha" })).toBe(plus(45)));

    // Still ACCEPTED: cancel does nothing.
    await run(() => cancelExitChecklist(exitId));
    expect(offboardingRuns("asha")[0].status).toBe("OPEN");
    // Rescinded: a system cancel, no reason, the open key freed.
    Object.assign(world.hrExit[0], { status: "WITHDRAWN", openKey: null, withdrawnAt: NOW });
    w.raw.length = 0;
    await run(() => cancelExitChecklist(exitId));
    expect(offboardingRuns("asha")[0]).toMatchObject({ id: r.id, status: "CANCELLED", cancelledById: null, cancelReason: null, openKey: null });
    expect(w.raw[0]).toEqual({ sql: "SELECT id FROM `HrChecklistRun` WHERE id = ? FOR UPDATE", values: [r.id] });
    const cancelled = world.auditLog.find((a) => a.action === "hr.checklist_cancelled")!;
    expect(cancelled).toMatchObject({ actorType: "SYSTEM", actorLabel: "hr-exit", metadata: { runId: r.id } });
    expect(cancelled.actorId ?? null).toBeNull();
    await expect(run(() => cancelExitChecklist("nope"))).resolves.toBeUndefined();
  });

  it("HR can start an OFFBOARDING checklist by hand only with an accepted exit (422 HR_CHECKLIST_NO_ANCHOR otherwise)", async () => {
    const hal = actor("hal", "HR");
    await expect(run(() => runs.startHrChecklistRun(hal, { templateId: STANDARD, subjectUserId: "asha" }))).rejects.toMatchObject({
      statusCode: 422,
      code: "HR_CHECKLIST_NO_ANCHOR"
    });
    acceptedExit("asha", plus(10));
    const view = await run(() => runs.startHrChecklistRun(hal, { templateId: STANDARD, subjectUserId: "asha" }));
    expect(view).toMatchObject({ kind: "OFFBOARDING" });
    expect(key(offboardingRuns("asha")[0].anchorDate)).toBe(plus(10));
    // Offboarding off: the kind's module refuses the start.
    gate.offboardingOn = false;
    acceptedExit("meera", plus(10));
    await expect(run(() => runs.startHrChecklistRun(hal, { templateId: STANDARD, subjectUserId: "meera" }))).rejects.toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
  });

  it("the accept path end to end: HR accepts, the run starts after the commit; a rescind cancels it", async () => {
    world.hrExit.push({
      id: "exit-meera",
      userId: "meera",
      type: "RESIGNATION",
      status: "SUBMITTED",
      openKey: hrExitOpenKey("meera"),
      submittedOn: day(TODAY),
      submittedById: "meera",
      recordedById: null,
      noticeDays: null,
      policyLastDay: null,
      proposedLastDay: day(plus(15)),
      lastWorkingDate: null,
      managerAcceptedAt: null,
      managerAcceptedById: null,
      acceptedAt: null,
      acceptedById: null,
      requestId: null,
      makerId: null,
      withdrawnAt: null,
      withdrawnById: null,
      completedAt: null,
      deactivationBlockedAt: null,
      interviewAt: null,
      interviewById: null,
      rehireEligible: null,
      fnfStatus: "PENDING",
      fnfHandedOffAt: null,
      fnfHandedOffById: null,
      fnfSignedOffAt: null,
      fnfSignedOffById: null,
      createdAt: NOW
    });
    const hal = actor("hal", "HR");
    await run(() => exits.acceptExit(hal, "exit-meera", { lastWorkingDate: plus(15) }, NOW));
    await vi.waitFor(() => expect(offboardingRuns("meera")).toHaveLength(1));
    expect((await run(() => exits.getHrExit(hal, "exit-meera", NOW))).checklistRunId).toBe(offboardingRuns("meera")[0].id);
    await run(() => exits.rescindExit(hal, "exit-meera", NOW));
    await vi.waitFor(() => expect(offboardingRuns("meera")[0].status).toBe("CANCELLED"));
  });
});

describe("plan 8 R4: an erased person gets no OFFBOARDING run", () => {
  const erase = (userId: string) => world.hrRetentionCase.push({ id: `case-${userId}`, subjectKind: "USER", subjectUserId: userId, status: "CLOSED", lastErasedAt: NOW });

  it("HR's start is 409 HR_PERSON_ERASED (active or not), and the acceptance hook starts nothing; another person still starts", async () => {
    const hal = actor("hal", "HR");
    const exitId = acceptedExit("asha", plus(10));
    erase("asha");
    await expect(run(() => runs.startHrChecklistRun(hal, { templateId: STANDARD, subjectUserId: "asha" }))).rejects.toMatchObject({ statusCode: 409, code: "HR_PERSON_ERASED" });
    world.user.find((u) => u.id === "asha")!.status = "INACTIVE";
    await expect(run(() => runs.startHrChecklistRun(hal, { templateId: STANDARD, subjectUserId: "asha" }))).rejects.toMatchObject({ statusCode: 409, code: "HR_PERSON_ERASED" });
    // The post-commit hook never throws: it logs by code and starts nothing.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run(() => ensureExitChecklist(exitId));
    expect(offboardingRuns("asha")).toEqual([]);
    expect(JSON.stringify(errors.mock.calls)).toContain("HR_PERSON_ERASED");
    expect(world.auditLog.filter((a) => a.action === "hr.checklist_started")).toEqual([]);
    acceptedExit("meera", plus(10));
    await expect(run(() => runs.startHrChecklistRun(hal, { templateId: STANDARD, subjectUserId: "meera" }))).resolves.toMatchObject({ kind: "OFFBOARDING" });
  });
});
