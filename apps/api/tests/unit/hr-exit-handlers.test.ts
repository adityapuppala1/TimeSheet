/**
 * HRMS phase 6, Task 3 (plan 6 D5, D7, D14): the four exit maker-checker handlers (services/hr-offboarding/exit-handlers.ts:
 * EXIT_INITIATE, NOTICE_WAIVE, LWD_CHANGE, FNF_SIGNOFF) and their request services, driven through the REAL engine against the
 * in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context.
 *
 * The People (HR) gate is mocked with a mutable offboarding switch; the engine's notices, the exit checklist, the exit notices
 * (Task 2's, mocked here) and the checklist re-date are spies. "Today" is pinned (Date only). Invented people only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ offboardingOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: false },
    enabled: { core: true, documents: true, onboarding: true, offboarding: gate.offboardingOn, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: "core" | "offboarding") => {
      if (!status().enabled[module]) throw new Err(403, "Offboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "offboarding") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, probationReviewCheckpoints: [30, 60, 90] }))
  };
});
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-offboarding/exit-checklist.js", () => ({
  ensureExitChecklist: vi.fn(async () => undefined),
  cancelExitChecklist: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-offboarding/exit-notices.js", () => ({ noticeHrExit: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-checklists/checklist-sync.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-checklists/checklist-sync.js")>();
  return { ...real, syncHrChecklistSubjectSafely: vi.fn(async () => undefined) };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const registry = await import("../../src/services/hr-change/registry.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const handlers = await import("../../src/services/hr-offboarding/exit-handlers.js");
const checklist = await import("../../src/services/hr-offboarding/exit-checklist.js");
const exitNotices = await import("../../src/services/hr-offboarding/exit-notices.js");
const sync = await import("../../src/services/hr-checklists/checklist-sync.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "org-1";
const NOW = new Date("2026-12-15T12:00:00Z");
const TODAY = todayKeyFor(NOW, null, serverTimezone);
const DAY_MS = 86_400_000;
const MARKER = "Zq-exit-reason-77";
const REASON = `Performance plan ended; ${MARKER}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const day = (k: string) => new Date(`${k}T00:00:00.000Z`);
const key = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const label = (k: string) => {
  const [y, m, d] = k.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const HOPE = () => actor("hope", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const rowOf = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const approve = (who: ReturnType<typeof actor>, id: string) => run(() => engine.approveHrChangeRequest(who, id, { payloadHash: rowOf(id).payloadHash }));
const user = (id: string) => world.user.find((u) => u.id === id)!;
const exitOf = (id: string) => world.hrExit.find((e) => e.id === id)!;
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const initiate = (who = HR(), userId = "kiran", over: Record<string, unknown> = {}) =>
  run(() => handlers.requestExitInitiate(who, userId, { type: "TERMINATION", lastWorkingDate: plus(30), rehireEligible: false, reason: REASON, ...over }));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function addExit(over: Record<string, unknown>) {
  const row = {
    id: "exit-1",
    userId: "asha",
    type: "RESIGNATION",
    status: "SUBMITTED",
    openKey: "exit:asha",
    submittedOn: day(TODAY),
    submittedById: "asha",
    recordedById: null,
    noticeDays: 60,
    policyLastDay: day(plus(60)),
    proposedLastDay: day(plus(60)),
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
    createdAt: NOW,
    updatedAt: NOW,
    ...over
  };
  world.hrExit.push(row);
  return row;
}

function pendingRequest(kind: string, subjectUserId: string) {
  world.hrChangeRequest.push({
    id: `seeded-${world.hrChangeRequest.length}`,
    kind,
    status: "PENDING",
    subjectUserId,
    makerId: "hope",
    field: "exit",
    pendingKey: `${kind}:${subjectUserId}:exit`,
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
  gate.offboardingOn = true;
  ({ client, raw } = hrWorldClient(world));
  const base = { lastWorkingDate: null, employmentType: "FULL_TIME", managerId: null };
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", ...base });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test", ...base });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test", ...base });
  addHrUser(world, { id: "mgr", role: "MANAGER", name: "Ravi Test", ...base });
  addHrUser(world, { id: "kiran", role: "EMPLOYEE", name: "Kiran Test", ...base, managerId: "mgr" });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", ...base, managerId: "mgr" });
  world.hrmsSettings[0].noticeDaysByType = { FULL_TIME: 60 };
  registry.resetHrChangeHandlersForTests();
  for (const h of [handlers.EXIT_INITIATE_HANDLER, handlers.NOTICE_WAIVE_HANDLER, handlers.LWD_CHANGE_HANDLER, handlers.FNF_SIGNOFF_HANDLER]) {
    registry.registerHrChangeHandler(h);
  }
  vi.mocked(checklist.ensureExitChecklist).mockClear();
  vi.mocked(exitNotices.noticeHrExit).mockClear();
  vi.mocked(sync.syncHrChecklistSubjectSafely).mockClear();
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("EXIT_INITIATE (D7)", () => {
  it("EXIT_INITIATE for Kiran Test (termination, a day 30 days ahead): one PENDING request, masks 'No exit' and 'Termination, last day ...', no ISO date in a mask", async () => {
    const view = await initiate();
    expect(view).toMatchObject({
      kind: "EXIT_INITIATE",
      status: "PENDING",
      field: "exit",
      fieldLabel: "Exit",
      subject: { id: "kiran" },
      beforeMasked: "No exit",
      afterMasked: `Termination, last day ${label(plus(30))}`
    });
    expect(world.hrChangeRequest).toHaveLength(1);
    for (const masked of [view.beforeMasked, view.afterMasked]) expect(masked).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(world.hrExit).toHaveLength(0);
    expect(user("kiran").lastWorkingDate).toBeNull();
  });

  it("an HR_ADMIN approves: an ACCEPTED HrExit with makerId, acceptedById, requestId; User.lastWorkingDate; then ensureExitChecklist and noticeHrExit('accepted')", async () => {
    const { id } = await initiate();
    await approve(HR_ADMIN(), id);
    expect(world.hrExit).toHaveLength(1);
    const exit = world.hrExit[0];
    expect(exit).toMatchObject({ userId: "kiran", type: "TERMINATION", status: "ACCEPTED", makerId: "hal", acceptedById: "hana", requestId: id, rehireEligible: false, noticeDays: 60 });
    expect([key(exit.lastWorkingDate), key(exit.policyLastDay), key(exit.submittedOn)]).toEqual([plus(30), plus(60), TODAY]);
    expect(key(user("kiran").lastWorkingDate)).toBe(plus(30));
    expect(audits("hr.exit_accepted")).toHaveLength(1);
    expect(audits("hr.exit_accepted")[0]).toMatchObject({
      actorId: "hana",
      entity: "HrExit",
      entityId: exit.id,
      metadata: { exitId: exit.id, subjectUserId: "kiran", type: "TERMINATION", managerAccepted: false, requestId: id }
    });
    await settle();
    expect(checklist.ensureExitChecklist).toHaveBeenCalledWith(exit.id);
    expect(exitNotices.noticeHrExit).toHaveBeenCalledWith("accepted", exit.id, "hana");
    expect(vi.mocked(checklist.ensureExitChecklist).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(exitNotices.noticeHrExit).mock.invocationCallOrder[0]);
  });

  it("an exit already open, or a pending PROBATION_TERMINATE, refuses EXIT_INITIATE at create and again at approval", async () => {
    addExit({ userId: "kiran", openKey: "exit:kiran" });
    expect(await refusedWith(initiate())).toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    world.hrExit.length = 0;

    pendingRequest("PROBATION_TERMINATE", "kiran");
    expect(await refusedWith(initiate())).toMatchObject({ statusCode: 409, code: "HR_EXIT_REQUEST_PENDING" });
    world.hrChangeRequest.length = 0;

    // Allowed at create; a resignation arrives before the approval.
    const { id } = await initiate();
    addExit({ userId: "kiran", openKey: "exit:kiran" });
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    expect(rowOf(id).status).toBe("PENDING");
    expect(world.hrExit).toHaveLength(1);
    world.hrExit.length = 0;

    pendingRequest("PROBATION_TERMINATE", "kiran");
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 409, code: "HR_EXIT_REQUEST_PENDING" });
    expect(world.hrExit).toHaveLength(0);
  });

  it("the day rule: a past day, or one past a year ahead, is 422 HR_EXIT_DAY_INVALID; RESIGNATION is not a type it may start; offboarding off is 403", async () => {
    expect(await refusedWith(initiate(HR(), "kiran", { lastWorkingDate: plus(-1) }))).toMatchObject({ statusCode: 422, code: "HR_EXIT_DAY_INVALID" });
    expect(await refusedWith(initiate(HR(), "kiran", { lastWorkingDate: plus(366) }))).toMatchObject({ statusCode: 422, code: "HR_EXIT_DAY_INVALID" });
    await expect(initiate(HR(), "kiran", { type: "RESIGNATION" })).rejects.toThrow();
    // D4: about yourself, 403 HR_EXIT_SELF before the engine.
    expect(await refusedWith(initiate(HOPE(), "hope"))).toMatchObject({ statusCode: 403, code: "HR_EXIT_SELF" });
    gate.offboardingOn = false;
    expect(await refusedWith(initiate())).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(world.hrChangeRequest).toHaveLength(0);
  });
});

describe("NOTICE_WAIVE (D3, D7)", () => {
  it("NOTICE_WAIVE accepts a SUBMITTED resignation with the shorter day; a day that keeps the full notice is 422 HR_EXIT_NOT_SHORT", async () => {
    addExit({});
    expect(await refusedWith(run(() => handlers.requestNoticeWaiver(HR(), "exit-1", { lastWorkingDate: plus(60), reason: REASON })))).toMatchObject({
      statusCode: 422,
      code: "HR_EXIT_NOT_SHORT"
    });
    const view = await run(() => handlers.requestNoticeWaiver(HR(), "exit-1", { lastWorkingDate: plus(40), reason: REASON }));
    expect(view).toMatchObject({ kind: "NOTICE_WAIVE", subject: { id: "asha" }, beforeMasked: `Notice ends ${label(plus(60))}`, afterMasked: `Last day ${label(plus(40))}` });
    await approve(HR_ADMIN(), view.id);
    expect(exitOf("exit-1")).toMatchObject({ status: "ACCEPTED", acceptedById: "hana", requestId: view.id, makerId: "hal" });
    expect(key(exitOf("exit-1").lastWorkingDate)).toBe(plus(40));
    expect(key(user("asha").lastWorkingDate)).toBe(plus(40));
    expect(audits("hr.exit_accepted")[0].metadata).toEqual({ exitId: "exit-1", subjectUserId: "asha", type: "RESIGNATION", managerAccepted: false, requestId: view.id });
    await settle();
    expect(checklist.ensureExitChecklist).toHaveBeenCalledWith("exit-1");
    expect(exitNotices.noticeHrExit).toHaveBeenCalledWith("accepted", "exit-1", "hana");
  });

  it("the audit records the manager's acceptance; an exit accepted meanwhile is 409 HR_EXIT_DECIDED at approval", async () => {
    addExit({ managerAcceptedAt: NOW, managerAcceptedById: "mgr" });
    const view = await run(() => handlers.requestNoticeWaiver(HR(), "exit-1", { lastWorkingDate: plus(40), reason: REASON }));
    exitOf("exit-1").status = "ACCEPTED";
    expect(await refusedWith(approve(HR_ADMIN(), view.id))).toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    exitOf("exit-1").status = "SUBMITTED";
    await approve(HR_ADMIN(), view.id);
    expect(audits("hr.exit_accepted")[0].metadata).toMatchObject({ managerAccepted: true });
  });
});

describe("LWD_CHANGE (D3, D7, D14)", () => {
  it("LWD_CHANGE moves the exit and User.lastWorkingDate; after the commit the checklist re-dates (syncHrChecklistSubjectSafely)", async () => {
    addExit({ userId: "kiran", type: "TERMINATION", status: "ACCEPTED", openKey: "exit:kiran", lastWorkingDate: day(plus(20)) });
    user("kiran").lastWorkingDate = day(plus(20));
    const view = await run(() => handlers.requestLastDayChange(HR(), "exit-1", { lastWorkingDate: plus(35), reason: REASON }));
    expect(view).toMatchObject({ kind: "LWD_CHANGE", beforeMasked: `Last day ${label(plus(20))}`, afterMasked: `Last day ${label(plus(35))}`, fieldLabel: "Last working day" });
    raw.length = 0;
    // After the commit: the hook sees the moved day already written.
    let seenDay: string | null = null;
    vi.mocked(sync.syncHrChecklistSubjectSafely).mockImplementationOnce(async () => {
      seenDay = key(exitOf("exit-1").lastWorkingDate);
    });
    await approve(HR_ADMIN(), view.id);
    expect(key(exitOf("exit-1").lastWorkingDate)).toBe(plus(35));
    expect(key(user("kiran").lastWorkingDate)).toBe(plus(35));
    expect(audits("hr.exit_last_day_changed")[0]).toMatchObject({
      actorId: "hana",
      entity: "HrExit",
      metadata: { exitId: "exit-1", subjectUserId: "kiran", from: plus(20), to: plus(35), requestId: view.id }
    });
    // D14: the engine's User rows first, then the HrExit row.
    const userLock = raw.findIndex((s) => /FROM `User`.*FOR UPDATE/.test(s.sql));
    const exitLock = raw.findIndex((s) => /FROM `HrExit`.*FOR UPDATE/.test(s.sql));
    expect(userLock).toBeGreaterThanOrEqual(0);
    expect(exitLock).toBeGreaterThan(userLock);
    await settle();
    expect(sync.syncHrChecklistSubjectSafely).toHaveBeenCalledWith("kiran");
    expect(seenDay).toBe(plus(35));
    expect(exitNotices.noticeHrExit).toHaveBeenCalledWith("last_day_changed", "exit-1", "hana");
  });

  it("LWD_CHANGE to a past day is 422; to the same day 422; on a COMPLETED exit it is 409 HR_EXIT_DECIDED", async () => {
    addExit({ userId: "kiran", type: "TERMINATION", status: "ACCEPTED", openKey: "exit:kiran", lastWorkingDate: day(plus(20)) });
    const ask = (d: string) => run(() => handlers.requestLastDayChange(HR(), "exit-1", { lastWorkingDate: d, reason: REASON }));
    expect(await refusedWith(ask(plus(-2)))).toMatchObject({ statusCode: 422, code: "HR_EXIT_DAY_INVALID" });
    expect(await refusedWith(ask(plus(20)))).toMatchObject({ statusCode: 422, code: "HR_EXIT_DAY_UNCHANGED" });
    exitOf("exit-1").status = "COMPLETED";
    expect(await refusedWith(ask(plus(25)))).toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
    expect(world.hrChangeRequest).toHaveLength(0);
  });
});

describe("FNF_SIGNOFF (D7)", () => {
  it("FNF_SIGNOFF needs HANDED_OFF and works for a deactivated subject; the subject herself can never be maker or checker", async () => {
    addExit({ userId: "kiran", type: "TERMINATION", status: "COMPLETED", openKey: null, lastWorkingDate: day(plus(-3)) });
    user("kiran").status = "INACTIVE";
    const ask = () => run(() => handlers.requestFnfSignoff(HR(), "exit-1", { reason: REASON }));
    expect(await refusedWith(ask())).toMatchObject({ statusCode: 409, code: "HR_EXIT_FNF_NOT_HANDED_OFF" });
    exitOf("exit-1").fnfStatus = "HANDED_OFF";
    const view = await ask();
    expect(view).toMatchObject({ kind: "FNF_SIGNOFF", beforeMasked: "Handed off", afterMasked: "Signed off" });
    await approve(HR_ADMIN(), view.id);
    expect(exitOf("exit-1")).toMatchObject({ fnfStatus: "SIGNED_OFF", fnfSignedOffById: "hana" });
    expect(exitOf("exit-1").fnfSignedOffAt).toBeInstanceOf(Date);
    expect(audits("hr.exit_fnf_signed_off")[0].metadata).toEqual({ exitId: "exit-1", subjectUserId: "kiran", requestId: view.id });
    expect(await refusedWith(ask())).toMatchObject({ statusCode: 409, code: "HR_EXIT_FNF_SIGNED_OFF" });

    // Hope (HR) is the subject of her own exit: she cannot ask about it (404: it is hidden from her), nor through the engine.
    addExit({ id: "exit-2", userId: "hope", type: "TERMINATION", status: "COMPLETED", openKey: null, fnfStatus: "HANDED_OFF" });
    expect(await refusedWith(run(() => handlers.requestFnfSignoff(HOPE(), "exit-2", { reason: REASON })))).toMatchObject({ statusCode: 404, code: "HR_EXIT_NOT_FOUND" });
    expect(
      await refusedWith(run(() => engine.createHrChangeRequest(HOPE(), { kind: "FNF_SIGNOFF", subjectUserId: "hope", payload: { exitId: "exit-2" }, reason: REASON })))
    ).toMatchObject({ statusCode: 403, code: "HR_NOT_MAKER" });
    // Asked by Hal; Hope holds hr:manage but not hr:approve, and is the subject: she can never decide it.
    const other = await run(() => handlers.requestFnfSignoff(HR(), "exit-2", { reason: REASON }));
    const refusal = await refusedWith(approve(HOPE(), other.id));
    expect([403, 404]).toContain(refusal.statusCode);
    expect(exitOf("exit-2").fnfStatus).toBe("HANDED_OFF");
  });
});

describe("who sees what (D5) and what never leaks", () => {
  it("an exit request about the caller is absent from her inbox, counts and hint, and 404 on view (D5)", async () => {
    const { id } = await initiate(HR(), "hope");
    const list = await run(() => engine.listHrChangeRequests(HOPE(), { scope: "pending" }));
    expect(list.items).toHaveLength(0);
    expect(list.counts.pending).toBe(0);
    expect(await run(() => engine.hasVisibleHrChangeRequests(HOPE()))).toBe(false);
    expect(await refusedWith(run(() => engine.getHrChangeRequestView(HOPE(), id)))).toMatchObject({ statusCode: 404 });
    // HR who is not the subject sees it.
    expect((await run(() => engine.listHrChangeRequests(HR_ADMIN(), { scope: "pending" }))).items.map((r) => r.id)).toEqual([id]);
    // Her own exit, through an exit-about request: the same 404 as an unknown exit; a caller without hr:view too.
    addExit({ userId: "hope", openKey: "exit:hope" });
    expect(await refusedWith(run(() => handlers.requestNoticeWaiver(HOPE(), "exit-1", { lastWorkingDate: plus(40), reason: REASON })))).toMatchObject({
      statusCode: 404,
      code: "HR_EXIT_NOT_FOUND"
    });
    expect(await refusedWith(run(() => handlers.requestNoticeWaiver(HR(), "no-such-exit", { lastWorkingDate: plus(40), reason: REASON })))).toMatchObject({
      statusCode: 404,
      code: "HR_EXIT_NOT_FOUND"
    });
    const noView = { id: "hal", role: "HR", permissions: ["hr:manage"], ip: "10.0.0.9" };
    expect(await refusedWith(run(() => handlers.requestNoticeWaiver(noView, "exit-1", { lastWorkingDate: plus(40), reason: REASON })))).toMatchObject({
      statusCode: 404,
      code: "HR_EXIT_NOT_FOUND"
    });
  });

  it("no mask, refusal or audit row contains the request reason or a name", async () => {
    const refusals: AppError[] = [];
    const { id } = await initiate();
    await approve(HR_ADMIN(), id);
    const exitId = world.hrExit[0].id;
    const lwd = await run(() => handlers.requestLastDayChange(HR(), exitId, { lastWorkingDate: plus(45), reason: REASON }));
    await approve(HR_ADMIN(), lwd.id);
    refusals.push(await refusedWith(initiate()));
    refusals.push(await refusedWith(run(() => handlers.requestLastDayChange(HR(), exitId, { lastWorkingDate: plus(45), reason: REASON }))));
    refusals.push(await refusedWith(run(() => handlers.requestNoticeWaiver(HR(), exitId, { lastWorkingDate: plus(10), reason: REASON }))));
    const text = JSON.stringify([world.auditLog, world.hrChangeRequest.map((r) => [r.beforeMasked, r.afterMasked]), refusals.map((e) => e.message)]);
    expect(text).not.toContain(MARKER);
    for (const name of ["Kiran Test", "Hal Test", "Hana Test"]) expect(text).not.toContain(name);
    expect(JSON.stringify(world.hrExit)).not.toContain(MARKER);
  });
});

describe("plan 8 R4: an erased person (HR_PERSON_ERASED, under the engine's subject lock)", () => {
  const erase = (userId: string) => world.hrRetentionCase.push({ id: `case-${userId}`, subjectKind: "USER", subjectUserId: userId, status: "CLOSED", lastErasedAt: NOW });
  const ERASED = { statusCode: 409, code: "HR_PERSON_ERASED" };

  it("NOTICE_WAIVE, LWD_CHANGE and FNF_SIGNOFF are refused at create", async () => {
    addExit({});
    addExit({ id: "exit-2", userId: "kiran", type: "TERMINATION", status: "ACCEPTED", openKey: "exit:kiran", lastWorkingDate: day(plus(20)), fnfStatus: "HANDED_OFF" });
    erase("asha");
    erase("kiran");
    expect(await refusedWith(run(() => handlers.requestNoticeWaiver(HR(), "exit-1", { lastWorkingDate: plus(40), reason: REASON })))).toMatchObject(ERASED);
    expect(await refusedWith(run(() => handlers.requestLastDayChange(HR(), "exit-2", { lastWorkingDate: plus(35), reason: REASON })))).toMatchObject(ERASED);
    expect(await refusedWith(run(() => handlers.requestFnfSignoff(HR(), "exit-2", { reason: REASON })))).toMatchObject(ERASED);
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("an erase that lands while a request waits refuses its approval (readBefore runs again), and writes nothing", async () => {
    addExit({});
    addExit({ id: "exit-2", userId: "kiran", type: "TERMINATION", status: "ACCEPTED", openKey: "exit:kiran", lastWorkingDate: day(plus(20)), fnfStatus: "HANDED_OFF" });
    const waiver = await run(() => handlers.requestNoticeWaiver(HR(), "exit-1", { lastWorkingDate: plus(40), reason: REASON }));
    const lastDay = await run(() => handlers.requestLastDayChange(HR(), "exit-2", { lastWorkingDate: plus(35), reason: REASON }));
    erase("asha");
    erase("kiran");
    expect(await refusedWith(approve(HR_ADMIN(), waiver.id))).toMatchObject(ERASED);
    expect(await refusedWith(approve(HR_ADMIN(), lastDay.id))).toMatchObject(ERASED);
    expect(exitOf("exit-1").status).toBe("SUBMITTED");
    expect(key(exitOf("exit-2").lastWorkingDate)).toBe(plus(20));
  });

  it("FNF_SIGNOFF: an erase while the sign-off waits refuses the approval; the exit stays HANDED_OFF", async () => {
    addExit({ userId: "kiran", type: "TERMINATION", status: "COMPLETED", openKey: null, lastWorkingDate: day(plus(-3)), fnfStatus: "HANDED_OFF" });
    user("kiran").status = "INACTIVE";
    const view = await run(() => handlers.requestFnfSignoff(HR(), "exit-1", { reason: REASON }));
    erase("kiran");
    expect(await refusedWith(approve(HR_ADMIN(), view.id))).toMatchObject(ERASED);
    expect(exitOf("exit-1")).toMatchObject({ fnfStatus: "HANDED_OFF", fnfSignedOffById: null });
    expect(audits("hr.exit_fnf_signed_off")).toEqual([]);
  });
});
