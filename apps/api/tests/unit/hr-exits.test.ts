/**
 * HRMS phase 6, Task 2: the exit lifecycle (services/hr-offboarding/exit.service.ts, exit-views.ts, exit-notices.ts; plan 6 D2-D6,
 * D14-D17; Review Focus 1 and 3), against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant
 * context (so every AAD org id comes from requireTenantContext()).
 *
 * The People (HR) status and settings are mocked with mutable switches; ensureExitChecklist / cancelExitChecklist and noticeHrExit
 * are spies (the real notices are driven once, through vi.importActual, with dispatchNotification as a recorder and the mailer
 * mocked: the dev box sends REAL email). "Today" is the SERVER zone's day; every date here is relative to it. Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ offboardingOn: true, noticeDays: { FULL_TIME: 60 } as Record<string, number> }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: false, onboarding: false, offboarding: gate.offboardingOn, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module === "offboarding" && !gate.offboardingOn) throw new AppError(403, "Offboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "offboarding") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ noticeDaysByType: { ...gate.noticeDays }, checkerFallbackToSuperAdmin: false }))
  };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const sent = vi.hoisted(() => ({ notices: [] as Array<Record<string, any>> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      sent.notices.push(n);
    })
  };
});

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const spies = vi.hoisted(() => ({ ensure: [] as string[], cancel: [] as string[], notices: [] as Array<[string, string, string | null]>, order: [] as string[] }));
vi.mock("../../src/services/hr-offboarding/exit-checklist.js", () => ({
  ensureExitChecklist: vi.fn(async (id: string) => {
    spies.ensure.push(id);
    spies.order.push("ensure");
  }),
  cancelExitChecklist: vi.fn(async (id: string) => {
    spies.cancel.push(id);
  })
}));
vi.mock("../../src/services/hr-offboarding/exit-notices.js", () => ({
  noticeHrExit: vi.fn(async (event: string, id: string, actorId: string | null) => {
    spies.notices.push([event, id, actorId]);
  })
}));

const svc = await import("../../src/services/hr-offboarding/exit.service.js");
const realNotices = await vi.importActual<typeof import("../../src/services/hr-offboarding/exit-notices.js")>("../../src/services/hr-offboarding/exit-notices.js");
const { acceptSubmittedExitTx } = await import("../../src/services/hr-offboarding/exit-writes.js");
const { hrExitOpenKey } = await import("../../src/services/hr-offboarding/exit-access.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");
const { decryptHrField } = await import("../../src/utils/hr-crypto.js");
const registry = await import("../../src/services/hr-change/registry.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const exitHandlers = await import("../../src/services/hr-offboarding/exit-handlers.js");

const ORG = "6c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f";
const NOW = new Date("2026-12-15T06:00:00Z");
const DAY_MS = 86_400_000;
const REASON = "MARKER-REASON-5521";
const WENT_WELL = "MARKER-WELL-8812";

let world: HrChangeWorld;
let w: ReturnType<typeof hrWorldClient>;

const run = <T>(fn: () => Promise<T>) => runInTenant(w.client as never, fn, ORG);
const TODAY = todayKeyFor(NOW, null, serverTimezone);
const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);
const key = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const actor = (id: string, role: string, extra: string[] = []) => ({ id, role, permissions: [...permissionsOf(role), ...extra], ip: "10.0.0.7" });
const ASHA = () => actor("asha", "EMPLOYEE");
const RAVI = () => actor("ravi", "MANAGER");
const OLGA = () => actor("olga", "MANAGER");
const HAL = () => actor("hal", "HR");
const HANA = () => actor("hana", "HR_ADMIN");
const HEIDI = () => actor("heidi", "HR");
const ADAM = () => actor("adam", "ADMIN");
const user = (id: string) => world.user.find((u) => u.id === id)!;
const exitOf = (userId: string) => world.hrExit.filter((e) => e.userId === userId);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const resign = (who = ASHA(), over: Record<string, unknown> = {}) => run(() => svc.submitResignation(who, { proposedLastDay: plus(60), reason: REASON, ...over }, NOW));

function seedExit(row: Record<string, unknown>) {
  // The columns' defaults, as a created row reads back (a pushed row gets none from the world).
  const base = {
    recordedById: null,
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
    reasonEnc: null,
    interviewEnc: null,
    interviewAt: null,
    interviewById: null,
    rehireEligible: null,
    fnfStatus: "PENDING",
    fnfHandedOffAt: null,
    fnfHandedOffById: null,
    fnfSignedOffAt: null,
    fnfSignedOffById: null,
    erasedAt: null,
    id: `exit-${String(row.userId)}`,
    type: "RESIGNATION",
    status: "SUBMITTED",
    submittedOn: day(TODAY),
    submittedById: row.userId,
    proposedLastDay: day(plus(60)),
    policyLastDay: day(plus(60)),
    noticeDays: 60,
    createdAt: NOW
  };
  const merged = { ...base, ...row };
  const open = merged.status === "SUBMITTED" || merged.status === "ACCEPTED";
  world.hrExit.push({ ...merged, openKey: open ? hrExitOpenKey(String(row.userId)) : null });
  return merged.id as string;
}

beforeEach(() => {
  gate.offboardingOn = true;
  gate.noticeDays = { FULL_TIME: 60 };
  sent.notices = [];
  spies.ensure = [];
  spies.cancel = [];
  spies.notices = [];
  spies.order = [];
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", managerId: "ravi", employmentType: "FULL_TIME", lastWorkingDate: null });
  addHrUser(world, { id: "meera", role: "EMPLOYEE", name: "Meera Test", managerId: null, employmentType: "FULL_TIME", lastWorkingDate: null });
  addHrUser(world, { id: "kiran", role: "EMPLOYEE", name: "Kiran Test", managerId: "ravi", employmentType: "CONTRACT", lastWorkingDate: null });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test", managerId: null });
  addHrUser(world, { id: "olga", role: "MANAGER", name: "Olga Test", managerId: null });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", managerId: null });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test", managerId: null });
  addHrUser(world, { id: "heidi", role: "HR", name: "Heidi Test", managerId: "hana", employmentType: "FULL_TIME", lastWorkingDate: null });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test", managerId: null });
  w = hrWorldClient(world);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resign (D2, D3)", () => {
  it("Asha Test resigns with a 60-day notice: SUBMITTED, policy day stored, the reason encrypted, audit hr.exit_submitted with ids only", async () => {
    const view = await resign();
    expect(view).toMatchObject({ type: "RESIGNATION", status: "SUBMITTED", noticeDays: 60, policyLastDay: plus(60), proposedLastDay: plus(60), reason: REASON, can: { withdraw: true } });
    const [row] = exitOf("asha");
    expect(row).toMatchObject({ status: "SUBMITTED", openKey: "exit:asha", submittedById: "asha", recordedById: null });
    expect(key(row.submittedOn)).toBe(TODAY);
    expect(row.reasonEnc).toBeTruthy();
    expect(row.reasonEnc).not.toContain(REASON);
    // Bound to the row id (D2: the id is generated before the reason is sealed).
    expect(decryptHrField(row.reasonEnc, { orgId: ORG, entity: "HrExit", id: row.id, field: "reason" })).toBe(REASON);
    const audit = world.auditLog.find((a) => a.action === "hr.exit_submitted")!;
    expect(audit).toMatchObject({ actorId: "asha", entity: "HrExit", entityId: row.id, ipAddress: "10.0.0.7" });
    expect(audit.metadata).toEqual({ exitId: row.id, subjectUserId: "asha", type: "RESIGNATION" });
    expect(JSON.stringify(world.auditLog)).not.toContain(REASON);
    await flush();
    expect(spies.notices).toEqual([["submitted", row.id, "asha"]]);
  });

  it("the profile's own notice period beats the type rule; no rule leaves no policy day", async () => {
    world.employeeProfile.push({ userId: "asha", noticePeriodDays: 30 });
    expect((await resign(ASHA(), { proposedLastDay: plus(30) })).policyLastDay).toBe(plus(30));
    const state = await run(() => svc.getMyExitState(actor("kiran", "EMPLOYEE"), NOW));
    expect(state).toEqual({ exit: null, canResign: true, noticeDays: null, policyLastDayIfToday: null });
  });

  it("a second resignation is 409 HR_EXIT_OPEN", async () => {
    await resign();
    await expect(resign()).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    expect(exitOf("asha")).toHaveLength(1);
  });

  it("D5 privacy: a resignation while an EXIT_INITIATE about her waits is SUBMITTED (never HR_EXIT_REQUEST_PENDING); the request's approval then 409s HR_EXIT_OPEN", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      registry.resetHrChangeHandlersForTests();
      registry.registerHrChangeHandler(exitHandlers.EXIT_INITIATE_HANDLER);
      const request = await run(() => exitHandlers.requestExitInitiate(HAL(), "meera", { type: "TERMINATION", lastWorkingDate: plus(30), rehireEligible: false, reason: REASON }));
      const view = await resign(actor("meera", "EMPLOYEE"));
      expect(view).toMatchObject({ type: "RESIGNATION", status: "SUBMITTED" });
      expect(JSON.stringify(view)).not.toMatch(/TERMINATION|EXIT_INITIATE/);
      const row = world.hrChangeRequest.find((r) => r.id === request.id)!;
      const approval = run(() => engine.approveHrChangeRequest(HANA(), request.id, { payloadHash: row.payloadHash }));
      await expect(approval).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
      expect(exitOf("meera")).toHaveLength(1);
      expect(exitOf("meera")[0]).toMatchObject({ type: "RESIGNATION", status: "SUBMITTED" });
    } finally {
      registry.resetHrChangeHandlersForTests();
      vi.useRealTimers();
    }
  });

  it("a day outside today..today+365 is 422 HR_EXIT_DAY_INVALID; a reason never reaches an error", async () => {
    for (const bad of [plus(-1), plus(366)]) {
      const error = await resign(ASHA(), { proposedLastDay: bad }).catch((e: unknown) => e);
      expect(error).toMatchObject({ statusCode: 422, code: "HR_EXIT_DAY_INVALID" });
      expect(JSON.stringify(error)).not.toContain(REASON);
    }
    expect(world.hrExit).toHaveLength(0);
  });

  it("round 3: HR and a super admin may record an exit for anyone active (managers, admins, HR), never for themselves", async () => {
    const SAM = () => ({ id: "sam", role: "SUPER_ADMIN", permissions: ["hr:view", "hr:manage", "hr:approve", "hr:config"], ip: "10.0.0.7" });
    addHrUser(world, { id: "sam", role: "SUPER_ADMIN", name: "Sam Test", managerId: null });
    addHrUser(world, { id: "sue", role: "SUPER_ADMIN", name: "Sue Test", managerId: null });
    const body = { submittedOn: TODAY, proposedLastDay: plus(50), reason: null };
    for (const who of ["ravi", "adam", "heidi"]) await run(() => svc.recordResignation(HAL(), who, body, NOW));
    await run(() => svc.recordResignation(SAM(), "hana", body, NOW));
    await run(() => svc.recordResignation(SAM(), "sue", body, NOW));
    for (const who of ["ravi", "adam", "heidi", "hana", "sue"]) expect(exitOf(who), who).toHaveLength(1);
    await expect(run(() => svc.recordResignation(SAM(), "sam", body, NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_SELF" });
    // A manager without hr:manage still may not use the HR flow.
    await expect(run(() => svc.recordResignation(RAVI(), "kiran", body, NOW))).rejects.toMatchObject({ statusCode: 403 });
  });

  it("round 3: the workspace's only active super admin cannot have an exit recorded (409 HR_EXIT_LAST_SUPER_ADMIN)", async () => {
    addHrUser(world, { id: "sam", role: "SUPER_ADMIN", name: "Sam Test", managerId: null });
    addHrUser(world, { id: "old", role: "SUPER_ADMIN", name: "Old Test", managerId: null, status: "INACTIVE" });
    const body = { submittedOn: TODAY, proposedLastDay: plus(50), reason: null };
    await expect(run(() => svc.recordResignation(HAL(), "sam", body, NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_LAST_SUPER_ADMIN" });
    expect(exitOf("sam")).toHaveLength(0);
    // A second active super admin (here through a held role) lifts it.
    addHrUser(world, { id: "pat", role: "EMPLOYEE", name: "Pat Test", held: ["SUPER_ADMIN"], status: "ACTIVE" });
    await run(() => svc.recordResignation(HAL(), "sam", body, NOW));
    expect(exitOf("sam")).toHaveLength(1);
  });

  it("HR records a resignation handed in on paper: submittedOn up to 30 days back is the notice start", async () => {
    const view = await run(() => svc.recordResignation(HAL(), "asha", { submittedOn: plus(-10), proposedLastDay: plus(50), reason: null }, NOW));
    expect(view).toMatchObject({ status: "SUBMITTED", policyLastDay: plus(50), submittedOn: plus(-10), reason: null });
    expect(exitOf("asha")[0]).toMatchObject({ recordedById: "hal", submittedById: "asha" });
    expect(world.auditLog.find((a) => a.action === "hr.exit_recorded")).toMatchObject({ actorId: "hal" });
    await expect(run(() => svc.recordResignation(HAL(), "meera", { submittedOn: plus(-31), proposedLastDay: plus(50), reason: null }, NOW))).rejects.toMatchObject({
      statusCode: 422,
      code: "HR_EXIT_DAY_INVALID"
    });
    await expect(run(() => svc.recordResignation(HAL(), "hal", { submittedOn: TODAY, proposedLastDay: plus(50), reason: null }, NOW))).rejects.toMatchObject({
      statusCode: 403,
      code: "HR_EXIT_SELF"
    });
    // Task 6 review: judged on the loaded row's id too: the collation pads a trailing space, so "hal " finds Hal's own row.
    await expect(run(() => svc.recordResignation(HAL(), "hal ", { submittedOn: TODAY, proposedLastDay: plus(50), reason: null }, NOW))).rejects.toMatchObject({
      statusCode: 403,
      code: "HR_EXIT_SELF"
    });
    await expect(run(() => svc.recordResignation(RAVI(), "meera", { submittedOn: TODAY, proposedLastDay: plus(50), reason: null }, NOW))).rejects.toMatchObject({ statusCode: 403 });
    // HR's path keeps the pending-request refusal (only the person's own resignation hides it, D5).
    world.hrChangeRequest.push({ id: "req-1", kind: "EXIT_INITIATE", status: "PENDING", subjectUserId: "meera", makerId: "hana", expiresAt: new Date(NOW.getTime() + 5 * DAY_MS), createdAt: NOW });
    await expect(run(() => svc.recordResignation(HAL(), "meera", { submittedOn: TODAY, proposedLastDay: plus(50), reason: null }, NOW))).rejects.toMatchObject({
      statusCode: 409,
      code: "HR_EXIT_REQUEST_PENDING"
    });
    expect(exitOf("meera")).toHaveLength(0);
  });
});

describe("the manager (D4, D5)", () => {
  it("Ravi Test (manager) accepts from his team list; a former manager and a peer get 404", async () => {
    const { id } = await resign();
    const team = await run(() => svc.listTeamExits(RAVI(), NOW));
    expect(team.items).toEqual([
      { id, subject: { id: "asha", name: "Asha Test", avatarUrl: null }, type: "RESIGNATION", status: "SUBMITTED", proposedLastDay: plus(60), lastWorkingDate: null, managerAccepted: false }
    ]);
    expect(JSON.stringify(team)).not.toContain(REASON);
    expect((await run(() => svc.listTeamExits(OLGA(), NOW))).items).toEqual([]);
    for (const who of [OLGA(), actor("kiran", "EMPLOYEE"), ADAM()]) {
      await expect(run(() => svc.managerAcceptExit(who, id, NOW))).rejects.toMatchObject({ statusCode: 404, code: "HR_EXIT_NOT_FOUND" });
    }
    await expect(run(() => svc.managerAcceptExit(ASHA(), id, NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_SELF" });
    const item = await run(() => svc.managerAcceptExit(RAVI(), id, NOW));
    expect(item.managerAccepted).toBe(true);
    expect(exitOf("asha")[0]).toMatchObject({ managerAcceptedById: "ravi" });
    expect(world.auditLog.find((a) => a.action === "hr.exit_manager_accepted")?.metadata).toEqual({ exitId: id, subjectUserId: "asha" });
    await expect(run(() => svc.managerAcceptExit(RAVI(), id, NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    // Ravi moves on: he is a former manager now.
    user("asha").managerId = "olga";
    await expect(run(() => svc.listTeamExits(RAVI(), NOW))).resolves.toEqual({ items: [] });
  });
});

describe("HR acceptance (D3, D4)", () => {
  it("HR accepts at the policy day: ACCEPTED, User.lastWorkingDate written, ensureExitChecklist after the commit", async () => {
    const { id } = await resign();
    await run(() => svc.managerAcceptExit(RAVI(), id, NOW));
    const view = await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), rehireEligible: true }, NOW));
    expect(view).toMatchObject({ status: "ACCEPTED", lastWorkingDate: plus(60), daysToLastDay: 60, rehireEligible: true, managerAccepted: true, reason: REASON });
    expect(key(user("asha").lastWorkingDate)).toBe(plus(60));
    expect(world.auditLog.find((a) => a.action === "hr.exit_accepted")?.metadata).toEqual({ exitId: id, subjectUserId: "asha", type: "RESIGNATION", managerAccepted: true });
    await flush();
    expect(spies.ensure).toEqual([id]);
    expect(spies.notices).toContainEqual(["accepted", id, "hal"]);
  });

  it("HR accepting a day before the policy day is 409 HR_EXIT_NOTICE_SHORT and writes nothing", async () => {
    const { id } = await resign();
    const audits = world.auditLog.length;
    await expect(run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(59), withoutManager: true }, NOW))).rejects.toMatchObject({
      statusCode: 409,
      code: "HR_EXIT_NOTICE_SHORT"
    });
    expect(exitOf("asha")[0].status).toBe("SUBMITTED");
    expect(user("asha").lastWorkingDate).toBeNull();
    expect(world.auditLog).toHaveLength(audits);
    await flush();
    expect(spies.ensure).toEqual([]);
  });

  it("HR accepting before the manager needs withoutManager; the audit says managerAccepted false", async () => {
    const { id } = await resign();
    await expect(run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(70) }, NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_MANAGER_PENDING" });
    await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(70), withoutManager: true }, NOW));
    expect(world.auditLog.find((a) => a.action === "hr.exit_accepted")?.metadata).toMatchObject({ managerAccepted: false });
    // With no active manager HR accepts alone.
    const meera = await resign(actor("meera", "EMPLOYEE"));
    await expect(run(() => svc.acceptExit(HAL(), meera.id, { lastWorkingDate: plus(60) }, NOW))).resolves.toMatchObject({ status: "ACCEPTED" });
  });

  it("the subject holding hr:view cannot accept, rescind or interview herself (403 HR_EXIT_SELF), and her exit is absent from GET /exits and 404 by id", async () => {
    const { id } = await resign(HEIDI());
    await resign();
    const body = { lastWorkingDate: plus(60), withoutManager: true };
    await expect(run(() => svc.acceptExit(HEIDI(), id, body, NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_SELF" });
    await expect(run(() => svc.recordExitInterview(HEIDI(), id, { mainReason: "PAY", managerSupport: 3, wouldReturn: "YES" }))).rejects.toMatchObject({ code: "HR_EXIT_SELF" });
    await expect(run(() => svc.withdrawExit(HEIDI(), id, NOW))).rejects.toMatchObject({ code: "HR_EXIT_SELF" });
    await run(() => svc.acceptExit(HAL(), id, body, NOW));
    await expect(run(() => svc.rescindExit(HEIDI(), id, NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_SELF" });
    await expect(run(() => svc.handOffExitFnf(HEIDI(), id))).rejects.toMatchObject({ code: "HR_EXIT_SELF" });
    const list = await run(() => svc.listHrExits(HEIDI(), {}, NOW));
    expect(list.items.map((i) => i.subject.id)).toEqual(["asha"]);
    await expect(run(() => svc.getHrExit(HEIDI(), id, NOW))).rejects.toMatchObject({ statusCode: 404, code: "HR_EXIT_NOT_FOUND" });
    // ...while she still reads it as its subject, without the HR fields.
    const mine = await run(() => svc.getMyExitState(HEIDI(), NOW));
    expect(mine.exit).toMatchObject({ id, status: "ACCEPTED" });
    expect(Object.keys(mine.exit!).sort()).toEqual(["can", "id", "lastWorkingDate", "noticeDays", "policyLastDay", "proposedLastDay", "reason", "status", "submittedOn", "type"]);
    // Anyone else without hr:view: 404 (list: 403).
    await expect(run(() => svc.getHrExit(ADAM(), id, NOW))).rejects.toMatchObject({ statusCode: 404, code: "HR_EXIT_NOT_FOUND" });
    await expect(run(() => svc.listHrExits(ADAM(), {}, NOW))).rejects.toMatchObject({ statusCode: 403 });
  });

  it("two accepts at once give one ACCEPTED and one 409 HR_EXIT_DECIDED; lock contention is 409 HR_REQUEST_BUSY", async () => {
    const { id } = await resign();
    const body = { lastWorkingDate: plus(60), withoutManager: true };
    const results = await Promise.allSettled([run(() => svc.acceptExit(HAL(), id, body, NOW)), run(() => svc.acceptExit(HANA(), id, body, NOW))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    expect(world.auditLog.filter((a) => a.action === "hr.exit_accepted")).toHaveLength(1);

    // She withdraws while HR accepts: exactly one wins.
    const meera = await resign(actor("meera", "EMPLOYEE"));
    const race = await Promise.allSettled([run(() => svc.withdrawMyResignation(actor("meera", "EMPLOYEE"), NOW)), run(() => svc.acceptExit(HAL(), meera.id, body, NOW))]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((race.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });

    const kiranExit = seedExit({ userId: "kiran" });
    const realTx = w.client.$transaction;
    w.client.$transaction = () => Promise.reject(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    await expect(run(() => svc.acceptExit(HAL(), kiranExit, body, NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    w.client.$transaction = realTx;
  });

  it("the locks: User rows ascending FOR UPDATE in one statement, then the HrExit row (D14)", async () => {
    const { id } = await resign();
    w.raw.length = 0;
    await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true }, NOW));
    const sql = w.raw.map((r) => r.sql);
    expect(sql[0]).toBe("SELECT id FROM `User` WHERE id IN (?) ORDER BY id FOR UPDATE");
    expect(w.raw[0].values).toEqual(["asha", "hal"]);
    expect(sql[1]).toBe("SELECT id FROM `HrExit` WHERE id = ? FOR UPDATE");
    expect(w.raw[1].values).toEqual([id]);
    // Programme phase 8 D7: clearance starts after the commit, in a transaction of its own that takes the exit row only.
    await vi.waitFor(() => expect(w.raw.map((r) => r.sql).slice(2)).toEqual(["SELECT id FROM `HrExit` WHERE id = ? FOR UPDATE"]));
    // The resign takes the subject's row alone (actor and subject are one), before the insert.
    w.raw.length = 0;
    await resign(actor("meera", "EMPLOYEE"));
    expect(w.raw.map((r) => r.sql)).toEqual(["SELECT id FROM `User` WHERE id = ? FOR UPDATE"]);
  });
});

describe("withdraw and rescind (D4)", () => {
  it("withdraw by Asha while SUBMITTED; after ACCEPTED she cannot", async () => {
    const { id } = await resign();
    const view = await run(() => svc.withdrawMyResignation(ASHA(), NOW));
    expect(view).toMatchObject({ id, status: "WITHDRAWN", can: { withdraw: false } });
    expect(exitOf("asha")[0]).toMatchObject({ openKey: null, withdrawnById: "asha" });
    await expect(run(() => svc.withdrawMyResignation(ASHA(), NOW))).rejects.toMatchObject({ statusCode: 404, code: "HR_EXIT_NOT_FOUND" });
    // A new resignation is possible once withdrawn.
    const second = await resign();
    await run(() => svc.acceptExit(HAL(), second.id, { lastWorkingDate: plus(60), withoutManager: true }, NOW));
    await expect(run(() => svc.withdrawMyResignation(ASHA(), NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    await expect(run(() => svc.withdrawExit(HAL(), second.id, NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
  });

  it("rescind: a resignation by hr:manage; an HR-initiated exit only by hr:approve and not its maker; User.lastWorkingDate cleared only when equal", async () => {
    const { id } = await resign();
    await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true }, NOW));
    const view = await run(() => svc.rescindExit(HAL(), id, NOW));
    expect(view).toMatchObject({ status: "WITHDRAWN" });
    expect(user("asha").lastWorkingDate).toBeNull();
    expect(world.auditLog.find((a) => a.action === "hr.exit_rescinded")?.metadata).toEqual({ exitId: id, subjectUserId: "asha", type: "RESIGNATION" });
    await flush();
    expect(spies.cancel).toEqual([id]);
    expect(spies.notices).toContainEqual(["rescinded", id, "hal"]);

    // Kiran: a termination made by Hal and approved by Hana. Hal (hr:manage, the maker) and Hana's maker-twin may not undo it.
    const term = seedExit({ userId: "kiran", type: "TERMINATION", status: "ACCEPTED", lastWorkingDate: day(plus(20)), acceptedAt: NOW, acceptedById: "hana", makerId: "hal", requestId: "req-9" });
    user("kiran").lastWorkingDate = day(plus(25));
    await expect(run(() => svc.rescindExit(HAL(), term, NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_FORBIDDEN" });
    await expect(run(() => svc.rescindExit(actor("hana", "HR_ADMIN"), term, NOW))).resolves.toMatchObject({ status: "WITHDRAWN" });
    // Someone edited the mirror since: it stays.
    expect(key(user("kiran").lastWorkingDate)).toBe(plus(25));
    // A maker who holds hr:approve is still the maker.
    const twin = seedExit({ id: "exit-meera", userId: "meera", type: "OTHER", status: "ACCEPTED", lastWorkingDate: day(plus(5)), acceptedAt: NOW, acceptedById: "hal", makerId: "hana" });
    await expect(run(() => svc.rescindExit(HANA(), twin, NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_FORBIDDEN" });
  });

  it("a rescind after the last day has passed is 409 HR_EXIT_DECIDED", async () => {
    const id = seedExit({ userId: "asha", status: "ACCEPTED", lastWorkingDate: day(plus(-1)), acceptedAt: NOW, acceptedById: "hal" });
    await expect(run(() => svc.rescindExit(HAL(), id, NOW))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
  });
});

describe("days of the timeline", () => {
  it("are the workspace's, not those of UTC", async () => {
    // Half an hour after midnight where the server is: east of Greenwich it is still the day before in UTC.
    const at = new Date(2026, 11, 26, 0, 30);
    const id = seedExit({ userId: "asha", status: "ACCEPTED", createdAt: at, lastWorkingDate: day(plus(20)), acceptedAt: at, acceptedById: "hal", interviewAt: at, interviewById: "hal" });
    const view = await run(() => svc.getHrExit(HAL(), id, NOW));
    expect(view.timeline.map((t) => t.day)).toEqual(["2026-12-26", "2026-12-26", "2026-12-26"]);
    expect(view.interviewAt).toBe("2026-12-26");
  });
});

describe("the interview and F&F (D6, D7)", () => {
  it("the interview is encrypted, replaceable, shown only to hr:view, never in the list, the audit or a notice", async () => {
    const { id } = await resign();
    const answers = { mainReason: "CAREER_GROWTH", wentWell: WENT_WELL, improve: null, managerSupport: 4, wouldReturn: "MAYBE" };
    const view = await run(() => svc.recordExitInterview(HAL(), id, answers));
    expect(view.interview).toEqual(answers);
    expect(view.interviewAt).toBeTruthy();
    expect(view.timeline.map((t) => t.label)).toContain("Exit interview recorded");
    const row = exitOf("asha")[0];
    expect(row.interviewEnc).not.toContain(WENT_WELL);
    expect(row.interviewById).toBe("hal");
    const replaced = await run(() => svc.recordExitInterview(HANA(), id, { ...answers, wentWell: null, managerSupport: 2 }));
    expect(replaced.interview).toMatchObject({ wentWell: null, managerSupport: 2 });
    expect((await run(() => svc.getHrExit(HAL(), id, NOW))).interview).toMatchObject({ managerSupport: 2 });

    const list = await run(() => svc.listHrExits(HAL(), {}, NOW));
    const team = await run(() => svc.listTeamExits(RAVI(), NOW));
    const mine = await run(() => svc.getMyExitState(ASHA(), NOW));
    for (const text of [JSON.stringify(list), JSON.stringify(team), JSON.stringify(mine), JSON.stringify(world.auditLog), JSON.stringify(sent.notices)]) {
      expect(text).not.toContain(WENT_WELL);
      expect(text).not.toContain("CAREER_GROWTH");
    }
    expect(JSON.stringify(list)).not.toContain(REASON);
    expect(world.auditLog.filter((a) => a.action === "hr.exit_interview_recorded").map((a) => a.metadata)).toEqual([
      { exitId: id, subjectUserId: "asha" },
      { exitId: id, subjectUserId: "asha" }
    ]);
    await expect(run(() => svc.recordExitInterview(HAL(), id, { ...answers, mainReason: "HEALTH" }))).rejects.toMatchObject({ name: "ZodError" });
    await run(() => svc.withdrawExit(HAL(), id, NOW));
    await expect(run(() => svc.recordExitInterview(HAL(), id, answers))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
  });

  it("F&F inputs are handed off once an exit is accepted (also after it completed), once", async () => {
    const { id } = await resign();
    await expect(run(() => svc.handOffExitFnf(HAL(), id))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true }, NOW));
    const view = await run(() => svc.handOffExitFnf(HAL(), id));
    expect(view).toMatchObject({ fnfStatus: "HANDED_OFF", can: { handOffFnf: false, requestFnfSignoff: true } });
    await expect(run(() => svc.handOffExitFnf(HAL(), id))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    const done = seedExit({ id: "exit-done", userId: "kiran", status: "COMPLETED", lastWorkingDate: day(plus(-3)), acceptedAt: NOW, acceptedById: "hal", completedAt: NOW });
    user("kiran").status = "INACTIVE";
    await expect(run(() => svc.handOffExitFnf(HAL(), done))).resolves.toMatchObject({ fnfStatus: "HANDED_OFF" });
  });
});

describe("the switch, the views and the notices", () => {
  it("offboarding off: writes are 403 HRMS_MODULE_OFF; GET /exits and GET /exits/me still answer", async () => {
    const { id } = await resign();
    gate.offboardingOn = false;
    const off = { statusCode: 403, code: "HRMS_MODULE_OFF" };
    await expect(resign(actor("meera", "EMPLOYEE"))).rejects.toMatchObject(off);
    await expect(run(() => svc.withdrawMyResignation(ASHA(), NOW))).rejects.toMatchObject(off);
    await expect(run(() => svc.managerAcceptExit(RAVI(), id, NOW))).rejects.toMatchObject(off);
    await expect(run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true }, NOW))).rejects.toMatchObject(off);
    await expect(run(() => svc.withdrawExit(HAL(), id, NOW))).rejects.toMatchObject(off);
    await expect(run(() => svc.rescindExit(HAL(), id, NOW))).rejects.toMatchObject(off);
    await expect(run(() => svc.recordExitInterview(HAL(), id, { mainReason: "PAY", managerSupport: 3, wouldReturn: "NO" }))).rejects.toMatchObject(off);
    await expect(run(() => svc.handOffExitFnf(HAL(), id))).rejects.toMatchObject(off);
    await expect(run(() => svc.recordResignation(HAL(), "meera", { submittedOn: TODAY, proposedLastDay: plus(60), reason: null }, NOW))).rejects.toMatchObject(off);
    expect((await run(() => svc.listHrExits(HAL(), {}, NOW))).items).toHaveLength(1);
    expect(await run(() => svc.getHrExit(HAL(), id, NOW))).toMatchObject({ id });
    const mine = await run(() => svc.getMyExitState(ASHA(), NOW));
    expect(mine).toMatchObject({ canResign: false, exit: { id, can: { withdraw: false } } });
    expect(await run(() => svc.listTeamExits(RAVI(), NOW))).toEqual({ items: [] });
  });

  it("the list: tabs, the pending request kind, paging by cursor, and a strict query", async () => {
    for (let i = 0; i < 27; i += 1) {
      addHrUser(world, { id: `p${String(i).padStart(2, "0")}`, role: "EMPLOYEE", name: `Person ${i} Test` });
      seedExit({ id: `x${String(i).padStart(2, "0")}`, userId: `p${String(i).padStart(2, "0")}`, proposedLastDay: day(plus(10 + i)) });
    }
    seedExit({ id: "gone", userId: "kiran", status: "COMPLETED", lastWorkingDate: day(plus(-5)), completedAt: NOW });
    world.hrChangeRequest.push({ id: "req-w", kind: "NOTICE_WAIVE", status: "PENDING", subjectUserId: "p00", makerId: "hal", expiresAt: new Date(NOW.getTime() + DAY_MS), createdAt: NOW });
    const first = await run(() => svc.listHrExits(HAL(), {}, NOW));
    expect(first.items).toHaveLength(25);
    expect(first.items[0]).toMatchObject({ id: "x00", pendingRequestKind: "NOTICE_WAIVE", daysToLastDay: null, deactivationBlocked: false });
    expect(first.nextCursor).toBe("x24");
    const second = await run(() => svc.listHrExits(HAL(), { cursor: first.nextCursor }, NOW));
    expect(second.items.map((i) => i.id)).toEqual(["x25", "x26"]);
    expect(second.nextCursor).toBeNull();
    expect((await run(() => svc.listHrExits(HAL(), { view: "left" }, NOW))).items.map((i) => i.id)).toEqual(["gone"]);
    await expect(run(() => svc.listHrExits(HAL(), { cursor: "nope" }, NOW))).rejects.toMatchObject({ statusCode: 422, code: "HR_CURSOR_INVALID" });
    await expect(run(() => svc.listHrExits(HAL(), { view: "all" }, NOW))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.listHrExits(HAL(), { userId: "asha" }, NOW))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the real notices: names and days in-app, never in an email; the actor and the subject's HR role are skipped", async () => {
    const { id } = await resign();
    await run(() => realNotices.noticeHrExit("submitted", id, "asha"));
    const submitted = sent.notices.splice(0);
    expect(submitted.map((n) => [n.userId, n.category]).sort()).toEqual([
      ["hal", "hr.exit_action"],
      ["hana", "hr.exit_action"],
      ["heidi", "hr.exit_action"],
      ["ravi", "hr.exit_action"]
    ]);
    const toRavi = submitted.find((n) => n.userId === "ravi")!;
    expect(toRavi.title).toBe("Asha Test has resigned");
    expect(toRavi.email.vars).toEqual({ name: "Ravi Test", subject: "Someone in your team has resigned", message: "Someone in your team has resigned. Open TimeSphere to accept it." });
    for (const n of submitted) {
      expect(JSON.stringify(n.email)).not.toContain("Asha");
      expect(`${n.email.vars.subject} ${n.email.vars.message}`).not.toMatch(/\d/);
      expect(JSON.stringify(n)).not.toContain(REASON);
    }

    await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true }, NOW));
    await run(() => realNotices.noticeHrExit("accepted", id, "hal"));
    const accepted = sent.notices.splice(0);
    expect(accepted.map((n) => n.userId).sort()).toEqual(["asha", "hana", "heidi", "ravi"]);
    expect(accepted.find((n) => n.userId === "asha")).toMatchObject({ category: "hr.exit", title: "Your exit has been confirmed", link: "/app/profile" });
    // The email's own words carry no name and no date (the greeting is the recipient's own name).
    for (const n of accepted) expect(`${n.email.vars.subject} ${n.email.vars.message}`).not.toMatch(/Asha|\d/);

    await run(() => realNotices.noticeHrExit("completed", id, null));
    const completed = sent.notices.splice(0);
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ userId: "ravi", body: "Asha Test's access ended after their last working day." });
    expect(completed[0].email).toBeUndefined();

    // Heidi (HR) resigns: she is never told as HR about her own exit.
    const heidi = await resign(HEIDI());
    await run(() => realNotices.noticeHrExit("submitted", heidi.id, "heidi"));
    expect(sent.notices.map((n) => n.userId).sort()).toEqual(["hal", "hana"]);
    // Never throws, even for an unknown exit.
    await expect(run(() => realNotices.noticeHrExit("accepted", "nope", null))).resolves.toBeUndefined();
  });

  it("exit-writes' expectUserId guard: an exit of someone else is the 404", async () => {
    const id = seedExit({ userId: "asha" });
    await expect(
      run(() => w.client.$transaction((tx: any) => acceptSubmittedExitTx(tx, id, { lastWorkingDate: plus(60), acceptedById: "hal", requestId: null, expectUserId: "meera" })))
    ).rejects.toMatchObject({ statusCode: 404, code: "HR_EXIT_NOT_FOUND" });
    expect(exitOf("asha")[0].status).toBe("SUBMITTED");
  });
});

describe("Task 2 review fixes", () => {
  const ANSWERS = { mainReason: "PAY", wentWell: WENT_WELL, improve: null, managerSupport: 3, wouldReturn: "NO" };
  /** Hal with hr:manage but without hr:view (a custom role). */
  const MANAGE_ONLY = () => ({ id: "hal", role: "HR", permissions: permissionsOf("HR").filter((p) => p !== "hr:view"), ip: "10.0.0.7" });

  it("SF1: a write response to an hr:manage holder without hr:view carries no reason, interview or rehireEligible (D5, D6, D13)", async () => {
    const { id } = await resign();
    const blind = await run(() => svc.recordExitInterview(MANAGE_ONLY(), id, { ...ANSWERS, rehireEligible: true }));
    expect(blind).toMatchObject({ reason: null, interview: null, rehireEligible: null });
    expect(JSON.stringify(blind)).not.toContain(REASON);
    expect(JSON.stringify(blind)).not.toContain(WENT_WELL);
    const accepted = await run(() => svc.acceptExit(MANAGE_ONLY(), id, { lastWorkingDate: plus(60), withoutManager: true, rehireEligible: true }, NOW));
    expect(accepted).toMatchObject({ status: "ACCEPTED", reason: null, interview: null, rehireEligible: null });
    // hr:view still reads them.
    expect(await run(() => svc.getHrExit(HANA(), id, NOW))).toMatchObject({ reason: REASON, interview: ANSWERS, rehireEligible: true });
  });

  it("D6: the interview sets rehireEligible when given and keeps it when absent; an acceptance with null clears it", async () => {
    const { id } = await resign();
    expect((await run(() => svc.recordExitInterview(HAL(), id, { ...ANSWERS, rehireEligible: false }))).rehireEligible).toBe(false);
    expect((await run(() => svc.recordExitInterview(HAL(), id, ANSWERS))).rehireEligible).toBe(false);
    expect(exitOf("asha")[0].interviewEnc).not.toContain("rehire");
    expect((await run(() => svc.recordExitInterview(HAL(), id, { ...ANSWERS, rehireEligible: true }))).rehireEligible).toBe(true);
    await expect(run(() => svc.recordExitInterview(HAL(), id, { ...ANSWERS, rehireEligible: "yes" }))).rejects.toMatchObject({ name: "ZodError" });
    const accepted = await run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true, rehireEligible: null }, NOW));
    expect(accepted.rehireEligible).toBeNull();
    expect(exitOf("asha")[0].rehireEligible).toBeNull();
  });

  it("an erased exit takes no interview and no F&F hand-off (409 HR_EXIT_DECIDED)", async () => {
    const id = seedExit({ userId: "kiran", status: "COMPLETED", lastWorkingDate: day(plus(-400)), acceptedAt: NOW, acceptedById: "hal", completedAt: NOW, erasedAt: NOW });
    await expect(run(() => svc.recordExitInterview(HAL(), id, ANSWERS))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    await expect(run(() => svc.handOffExitFnf(HAL(), id))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    expect(exitOf("kiran")[0]).toMatchObject({ interviewAt: null, fnfStatus: "PENDING" });
  });

  it("accept re-checks the person is still an active human: deactivated since is 404 HR_PERSON_NOT_FOUND and writes nothing", async () => {
    const { id } = await resign();
    user("asha").status = "INACTIVE";
    await expect(run(() => svc.acceptExit(HAL(), id, { lastWorkingDate: plus(60), withoutManager: true }, NOW))).rejects.toMatchObject({
      statusCode: 404,
      code: "HR_PERSON_NOT_FOUND"
    });
    expect(exitOf("asha")[0].status).toBe("SUBMITTED");
    expect(user("asha").lastWorkingDate).toBeNull();
  });

  it("the pending request kind is per exit: a pending EXIT_INITIATE shows on the open exit to HR only; a kind the exit's status cannot take shows nothing", async () => {
    const pending = (id: string, kind: string, subjectUserId: string) =>
      world.hrChangeRequest.push({ id, kind, status: "PENDING", subjectUserId, makerId: "hana", expiresAt: new Date(NOW.getTime() + 5 * DAY_MS), createdAt: NOW });
    const meera = seedExit({ userId: "meera", createdAt: new Date(NOW.getTime() - DAY_MS) });
    pending("req-i", "EXIT_INITIATE", "meera");
    const kiranOld = seedExit({ id: "kiran-old", userId: "kiran", status: "WITHDRAWN", createdAt: new Date(NOW.getTime() - 9 * DAY_MS) });
    const kiran = seedExit({ userId: "kiran", status: "ACCEPTED", lastWorkingDate: day(plus(20)), acceptedAt: NOW, acceptedById: "hal", createdAt: new Date(NOW.getTime() - DAY_MS) });
    pending("req-w", "NOTICE_WAIVE", "kiran");
    expect(await run(() => svc.getHrExit(HAL(), meera, NOW))).toMatchObject({ pendingRequestKind: "EXIT_INITIATE", can: { requestNoticeWaiver: false } });
    const list = await run(() => svc.listHrExits(HAL(), {}, NOW));
    expect(list.items.find((i) => i.id === meera)?.pendingRequestKind).toBe("EXIT_INITIATE");
    expect(list.items.find((i) => i.id === kiran)?.pendingRequestKind).toBeNull();
    expect((await run(() => svc.getHrExit(HAL(), kiranOld, NOW))).pendingRequestKind).toBeNull();
    pending("req-l", "LWD_CHANGE", "kiran");
    expect((await run(() => svc.getHrExit(HAL(), kiran, NOW))).pendingRequestKind).toBe("LWD_CHANGE");
    // The subject's own view never names a pending request.
    expect(JSON.stringify(await run(() => svc.getMyExitState(actor("meera", "EMPLOYEE"), NOW)))).not.toMatch(/EXIT_INITIATE|pending/i);
  });
});

describe("plan 8 R1: one person's exit (getHrExitByPerson)", () => {
  it("returns the person's open exit, else their newest COMPLETED one; never a WITHDRAWN exit", async () => {
    seedExit({ id: "old-left", userId: "asha", status: "COMPLETED", lastWorkingDate: day(plus(-400)), completedAt: NOW, createdAt: new Date(NOW.getTime() - 500 * DAY_MS) });
    seedExit({ id: "new-left", userId: "asha", status: "COMPLETED", lastWorkingDate: day(plus(-40)), completedAt: NOW, createdAt: new Date(NOW.getTime() - 90 * DAY_MS) });
    seedExit({ id: "withdrawn", userId: "asha", status: "WITHDRAWN", createdAt: new Date(NOW.getTime() - DAY_MS) });
    expect((await run(() => svc.getHrExitByPerson(HAL(), "asha", NOW))).exit).toMatchObject({ id: "new-left", status: "COMPLETED", subject: { id: "asha", name: "Asha Test" } });
    const open = seedExit({ id: "open", userId: "asha", status: "SUBMITTED", createdAt: new Date(NOW.getTime() - 3 * DAY_MS) });
    const page = await run(() => svc.getHrExitByPerson(HAL(), "asha", NOW));
    expect(page.exit).toMatchObject({ id: open, status: "SUBMITTED" });
    // A summary only: never a reason or an interview.
    expect(Object.keys(page.exit!)).not.toContain("reason");
    expect(Object.keys(page.exit!)).not.toContain("interview");
    // Only a withdrawn exit: nothing.
    seedExit({ id: "meera-withdrawn", userId: "meera", status: "WITHDRAWN" });
    expect(await run(() => svc.getHrExitByPerson(HAL(), "meera", NOW))).toEqual({ exit: null });
    // No exit, or an unknown person: the same nothing.
    expect(await run(() => svc.getHrExitByPerson(HAL(), "kiran", NOW))).toEqual({ exit: null });
    expect(await run(() => svc.getHrExitByPerson(HAL(), "nobody", NOW))).toEqual({ exit: null });
  });

  it("the caller's own id (any casing) is { exit: null }, the same shape as no exit (plan 6 D5); hr:view is required", async () => {
    seedExit({ userId: "heidi", status: "ACCEPTED", lastWorkingDate: day(plus(20)), acceptedAt: NOW, acceptedById: "hana" });
    expect(await run(() => svc.getHrExitByPerson(HEIDI(), "heidi", NOW))).toEqual({ exit: null });
    expect(await run(() => svc.getHrExitByPerson(HEIDI(), "HEIDI", NOW))).toEqual({ exit: null });
    // A route id that differs from the caller's own but loads their row is still their own (the loaded row's id decides).
    // (The id column's collation ignores a trailing space; the route refuses one too, this is the service's own line.)
    expect(await run(() => svc.getHrExitByPerson(HEIDI(), "heidi ", NOW))).toEqual({ exit: null });
    expect((await run(() => svc.getHrExitByPerson(HANA(), "heidi", NOW))).exit).toMatchObject({ status: "ACCEPTED" });
    await expect(run(() => svc.getHrExitByPerson(ADAM(), "heidi", NOW))).rejects.toMatchObject({ statusCode: 403, code: "HR_EXIT_FORBIDDEN" });
  });
});

describe("plan 8 R4: an erased person is closed to offboarding writes", () => {
  const ANSWERS = { mainReason: "PAY", wentWell: null, improve: null, managerSupport: 3, wouldReturn: "NO" };
  const eraseKiran = () => world.hrRetentionCase.push({ id: "case-kiran", subjectKind: "USER", subjectUserId: "kiran", status: "CLOSED", lastErasedAt: NOW });

  it("the interview, rehire and the F&F hand-off are 409 HR_PERSON_ERASED and write nothing; the detail and by-person reads still answer", async () => {
    const id = seedExit({ userId: "kiran", status: "COMPLETED", lastWorkingDate: day(plus(-400)), acceptedAt: NOW, acceptedById: "hal", completedAt: NOW });
    user("kiran").status = "INACTIVE";
    eraseKiran();
    const erased = { statusCode: 409, code: "HR_PERSON_ERASED" };
    await expect(run(() => svc.recordExitInterview(HAL(), id, ANSWERS))).rejects.toMatchObject(erased);
    await expect(run(() => svc.recordExitInterview(HAL(), id, { ...ANSWERS, rehireEligible: true }))).rejects.toMatchObject(erased);
    await expect(run(() => svc.handOffExitFnf(HAL(), id))).rejects.toMatchObject(erased);
    expect(exitOf("kiran")[0]).toMatchObject({ interviewAt: null, interviewEnc: null, rehireEligible: null, fnfStatus: "PENDING" });
    expect(world.auditLog.filter((a) => a.action === "hr.exit_interview_recorded" || a.action === "hr.exit_fnf_handed_off")).toEqual([]);
    expect(await run(() => svc.getHrExit(HAL(), id, NOW))).toMatchObject({ id, status: "COMPLETED" });
    expect((await run(() => svc.getHrExitByPerson(HAL(), "kiran", NOW))).exit).toMatchObject({ id });
  });

  it("a person whose erase ran is refused even when the exit row itself was not stamped (the person decides, under the subject lock)", async () => {
    const id = seedExit({ userId: "kiran", status: "ACCEPTED", lastWorkingDate: day(plus(5)), acceptedAt: NOW, acceptedById: "hal" });
    eraseKiran();
    await expect(run(() => svc.handOffExitFnf(HAL(), id))).rejects.toMatchObject({ statusCode: 409, code: "HR_PERSON_ERASED" });
    // Another person's erase never blocks this one.
    const asha = seedExit({ userId: "asha", status: "ACCEPTED", lastWorkingDate: day(plus(5)), acceptedAt: NOW, acceptedById: "hal" });
    await expect(run(() => svc.handOffExitFnf(HAL(), asha))).resolves.toMatchObject({ fnfStatus: "HANDED_OFF" });
  });
});
