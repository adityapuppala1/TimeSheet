/**
 * HRMS phase 6, Task 3 (plan 6 D1, D7; plan 5 D10's deferred half): the PROBATION_TERMINATE handler
 * (services/hr-probation/probation-terminate.handler.ts) through the REAL engine, and the phase 5 follow-ups: confirm refuses
 * while a termination waits or an exit is open, a PROBATION_EXTEND refuses with an open exit, and the review reminders skip a
 * leaver. Against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context.
 *
 * probation.service.js is NOT mocked (the import cycle bypasses a mock): the plan capability (plan-limits.service.js) and the
 * attendance settings (getAttendanceSettings) are, with mutable switches, plus a local read-only GlobalAttendanceSettings table
 * for the handlers' in-transaction read. Notices and mail are mocked: the dev box sends real email. Invented people only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, offboardingOn: true, probationOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: false },
    enabled: { core: gate.coreOn, documents: false, onboarding: false, offboarding: gate.coreOn && gate.offboardingOn, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: "core" | "offboarding") => {
      if (!status().enabled[module]) throw new Err(403, "This part of People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "offboarding") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, probationReviewCheckpoints: [30, 60, 90] }))
  };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...real, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: gate.probationOn, probationMonths: 3, probationReminderDays: 14 })) };
});
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-probation/probation-notices.js", () => ({
  noticeProbationConfirmed: vi.fn(async () => undefined),
  noticeProbationExtended: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-offboarding/exit-checklist.js", () => ({
  ensureExitChecklist: vi.fn(async () => undefined),
  cancelExitChecklist: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-offboarding/exit-notices.js", () => ({ noticeHrExit: vi.fn(async () => undefined) }));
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

// Loaded BEFORE any reset: the production registration, as app.ts gets it.
await import("../../src/services/hr-change/handlers/index.js");
const registry = await import("../../src/services/hr-change/registry.js");
const registeredAtLoad = registry.hrChangeHandler("PROBATION_TERMINATE");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const term = await import("../../src/services/hr-probation/probation-terminate.handler.js");
const ext = await import("../../src/services/hr-probation/probation-extend.handler.js");
const probation = await import("../../src/services/probation.service.js");
const access = await import("../../src/services/hr-probation/probation-access.js");
const reminders = await import("../../src/services/hr-probation/review-reminders.js");
const reviews = await import("../../src/services/hr-probation/review.service.js");
const checklist = await import("../../src/services/hr-offboarding/exit-checklist.js");
const exitNotices = await import("../../src/services/hr-offboarding/exit-notices.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "org-1";
const NOW = new Date("2026-12-15T12:00:00Z");
const TODAY = todayKeyFor(NOW, null, serverTimezone);
const DAY_MS = 86_400_000;
const REASON = "Did not meet the role's standards in review";

const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const day = (k: string) => new Date(`${k}T00:00:00.000Z`);
const key = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

let world: HrChangeWorld;
let client: Record<string, any>;

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.7" });
const HR = () => actor("hal", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const rowOf = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const approve = (who: ReturnType<typeof actor>, id: string) => run(() => engine.approveHrChangeRequest(who, id, { payloadHash: rowOf(id).payloadHash }));
const asha = () => world.user.find((u) => u.id === "asha")!;
const terminate = (who = HR(), over: Record<string, unknown> = {}) =>
  run(() => term.requestProbationTermination(who, "asha", { lastWorkingDate: plus(14), rehireEligible: null, reason: REASON, ...over }));
const confirm = () => run(() => probation.confirmProbation(HR(), "asha", null, NOW));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function openExit(userId = "asha") {
  world.hrExit.push({
    id: `exit-${userId}`,
    userId,
    type: "RESIGNATION",
    status: "SUBMITTED",
    openKey: `exit:${userId}`,
    submittedOn: day(TODAY),
    submittedById: userId,
    proposedLastDay: day(plus(30)),
    lastWorkingDate: null,
    fnfStatus: "PENDING",
    createdAt: NOW,
    updatedAt: NOW
  });
}

function pendingRequest(kind: string) {
  world.hrChangeRequest.push({
    id: `seeded-${world.hrChangeRequest.length}`,
    kind,
    status: "PENDING",
    subjectUserId: "asha",
    makerId: "hope",
    field: kind === "PROBATION_EXTEND" ? "probationEndDate" : "exit",
    pendingKey: null,
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 14 * DAY_MS)
  });
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  Object.assign(gate, { coreOn: true, offboardingOn: true, probationOn: true });
  sent.notices = [];
  ({ client } = hrWorldClient(world));
  // The handlers' in-transaction read of the probation settings (never locked).
  client.globalAttendanceSettings = {
    findUnique: async ({ select }: { select?: Record<string, boolean> }) => {
      const row: Record<string, unknown> = { id: "global", probationEnabled: gate.probationOn, probationMonths: 3, probationReminderDays: 14 };
      return select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row;
    }
  };
  const base = { joinDate: null, probationEndDate: null, probationConfirmedAt: null, probationReminderFor: null, managerId: null, lastWorkingDate: null, timezone: null };
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", ...base });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test", ...base });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test", ...base });
  addHrUser(world, { id: "mgr", role: "MANAGER", name: "Ravi Test", ...base });
  // Joined 35 days ago, on a 3-month probation.
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", ...base, joinDate: day(plus(-35)), managerId: "mgr" });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(term.PROBATION_TERMINATE_HANDLER);
  registry.registerHrChangeHandler(ext.PROBATION_EXTEND_HANDLER);
  vi.mocked(checklist.ensureExitChecklist).mockClear();
  vi.mocked(exitNotices.noticeHrExit).mockClear();
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("PROBATION_TERMINATE (D7, C5)", () => {
  it("HR asks to end Asha's employment from probation; the HR_ADMIN approves: an ACCEPTED exit of type PROBATION_TERMINATION, probation still unconfirmed", async () => {
    const view = await terminate();
    expect(view).toMatchObject({ kind: "PROBATION_TERMINATE", status: "PENDING", field: "exit", beforeMasked: "No exit" });
    expect(view.afterMasked).toMatch(/^Ended during probation, last day \d{1,2} [A-Z][a-z]{2} \d{4}$/);
    await approve(HR_ADMIN(), view.id);
    expect(world.hrExit).toHaveLength(1);
    expect(world.hrExit[0]).toMatchObject({ userId: "asha", type: "PROBATION_TERMINATION", status: "ACCEPTED", makerId: "hal", acceptedById: "hana", requestId: view.id });
    expect(key(world.hrExit[0].lastWorkingDate)).toBe(plus(14));
    expect(key(asha().lastWorkingDate)).toBe(plus(14));
    expect(asha().probationConfirmedAt).toBeNull();
    expect(world.auditLog.find((a) => a.action === "hr.exit_accepted")?.metadata).toMatchObject({ type: "PROBATION_TERMINATION", subjectUserId: "asha" });
    await settle();
    expect(checklist.ensureExitChecklist).toHaveBeenCalledWith(world.hrExit[0].id);
    expect(exitNotices.noticeHrExit).toHaveBeenCalledWith("accepted", world.hrExit[0].id, "hana");
  });

  it("asking about yourself is 403 HR_EXIT_SELF (D4), not the engine's HR_NOT_MAKER; no probation in force is 422 PROBATION_NO_JOIN_DATE", async () => {
    expect(await refusedWith(run(() => term.requestProbationTermination(actor("asha", "HR"), "asha", { lastWorkingDate: plus(14), rehireEligible: null, reason: REASON })))).toMatchObject({
      statusCode: 403,
      code: "HR_EXIT_SELF"
    });
    asha().joinDate = null;
    expect(await refusedWith(terminate())).toMatchObject({ statusCode: 422, code: "PROBATION_NO_JOIN_DATE" });
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("offboarding off: 403 HRMS_MODULE_OFF; probation off: 403 PROBATION_OFF; a confirmed person: 409 PROBATION_ALREADY_CONFIRMED", async () => {
    gate.offboardingOn = false;
    expect(await refusedWith(terminate())).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    gate.offboardingOn = true;
    gate.probationOn = false;
    expect(await refusedWith(terminate())).toMatchObject({ statusCode: 403, code: "PROBATION_OFF" });
    gate.probationOn = true;
    asha().probationConfirmedAt = NOW;
    expect(await refusedWith(terminate())).toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    asha().probationConfirmedAt = null;
    openExit();
    expect(await refusedWith(terminate())).toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    world.hrExit.length = 0;
    expect(await refusedWith(terminate(HR(), { lastWorkingDate: plus(-1) }))).toMatchObject({ statusCode: 422, code: "HR_EXIT_DAY_INVALID" });
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("a confirm committed before the approval wins: the approval is refused and no exit is written", async () => {
    const view = await terminate();
    // Confirm refuses while the termination waits...
    expect(await refusedWith(confirm())).toMatchObject({ statusCode: 409, code: "PROBATION_DECISION_PENDING" });
    // ...so a confirm can only land once it is gone; if the person was confirmed meanwhile (the legacy path), approval refuses.
    asha().probationConfirmedAt = NOW;
    expect(await refusedWith(approve(HR_ADMIN(), view.id))).toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    expect(world.hrExit).toHaveLength(0);
  });

  it("PROBATION_TERMINATE is no longer HR_KIND_UNAVAILABLE", async () => {
    expect(registeredAtLoad).toMatchObject({ kind: "PROBATION_TERMINATE", module: "offboarding", sensitive: false });
    expect(typeof registeredAtLoad?.assertAvailable).toBe("function");
    expect(typeof registeredAtLoad?.afterApproved).toBe("function");
    expect(registeredAtLoad?.allowInactiveSubject).toBeUndefined();
    const view = await run(() =>
      engine.createHrChangeRequest(HR(), { kind: "PROBATION_TERMINATE", subjectUserId: "asha", payload: { lastWorkingDate: plus(10), rehireEligible: true }, reason: REASON })
    );
    expect(view.kind).toBe("PROBATION_TERMINATE");
  });
});

describe("the phase 5 follow-ups (D7)", () => {
  it("confirm while a termination waits is 409 PROBATION_DECISION_PENDING; while an exit is open, 409 HR_EXIT_OPEN; while an extension waits, still PROBATION_EXTENSION_PENDING", async () => {
    pendingRequest("PROBATION_TERMINATE");
    expect(await refusedWith(confirm())).toMatchObject({ statusCode: 409, code: "PROBATION_DECISION_PENDING" });
    world.hrChangeRequest.length = 0;
    openExit();
    expect(await refusedWith(confirm())).toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    world.hrExit.length = 0;
    pendingRequest("PROBATION_EXTEND");
    expect(await refusedWith(confirm())).toMatchObject({ statusCode: 409, code: "PROBATION_EXTENSION_PENDING" });
    expect(asha().probationConfirmedAt).toBeNull();
    world.hrChangeRequest.length = 0;
    await confirm();
    expect(asha().probationConfirmedAt).toEqual(NOW);
  });

  it("an open exit refuses a confirm and the legacy direct extension even with People (HR) core off (an accepted exit outlives a switch-off)", async () => {
    gate.coreOn = false;
    openExit();
    world.hrExit[0].status = "ACCEPTED";
    expect(await refusedWith(confirm())).toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    expect(await refusedWith(run(() => probation.extendProbation(HR(), "asha", plus(120), "More time on the payroll project", NOW)))).toMatchObject({
      statusCode: 409,
      code: "HR_EXIT_OPEN"
    });
    expect(asha().probationConfirmedAt).toBeNull();
    expect(asha().probationEndDate).toBeNull();
    // A withdrawn exit is not open: the confirm lands.
    world.hrExit[0].status = "WITHDRAWN";
    await confirm();
    expect(asha().probationConfirmedAt).toEqual(NOW);
  });

  it("the person view's can.confirm (and can.requestExtension) are false while a termination waits or an exit is open", async () => {
    const view = () => run(() => reviews.getHrProbationPerson(HR(), "asha", NOW));
    expect((await view()).can).toMatchObject({ confirm: true, requestExtension: true });
    pendingRequest("PROBATION_TERMINATE");
    expect((await view()).can.confirm).toBe(false);
    world.hrChangeRequest.length = 0;
    openExit();
    expect((await view()).can).toMatchObject({ confirm: false, requestExtension: false });
    world.hrExit.length = 0;
    pendingRequest("PROBATION_EXTEND");
    expect((await view()).can.confirm).toBe(false);
  });

  it("pendingProbationDecisionUserIds: extend AND terminate; pendingProbationExtensionUserIds stays extend-only", async () => {
    pendingRequest("PROBATION_TERMINATE");
    expect([...(await run(() => access.pendingProbationDecisionUserIds(["asha", "hal"], undefined, NOW)))]).toEqual(["asha"]);
    expect((await run(() => access.pendingProbationExtensionUserIds(["asha"], undefined, NOW))).size).toBe(0);
    expect((await run(() => access.pendingProbationDecisionUserIds([], undefined, NOW))).size).toBe(0);
  });

  it("a PROBATION_EXTEND request with an open exit is refused; the review reminder worker skips a leaver", async () => {
    openExit();
    expect(
      await refusedWith(run(() => ext.requestProbationExtension(HR(), "asha", { endDate: plus(120), reason: "More time on the payroll project" })))
    ).toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });

    // Two people at the same point of probation (the 30-day review open); only the one who is not leaving is reminded.
    addHrUser(world, { id: "meera", role: "EMPLOYEE", name: "Meera Test", joinDate: day(plus(-35)), probationEndDate: null, probationConfirmedAt: null, managerId: "mgr" });
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    expect(world.hrProbationReview.filter((r) => r.userId === "asha")).toHaveLength(0);
    expect(world.hrProbationReview.filter((r) => r.userId === "meera").length).toBeGreaterThan(0);
  });
});
