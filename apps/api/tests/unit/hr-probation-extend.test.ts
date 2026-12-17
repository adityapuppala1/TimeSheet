/**
 * HRMS phase 5 (plan 5 Task 2, D6, D7, D10): the PROBATION_EXTEND maker-checker handler
 * (services/hr-probation/probation-extend.handler.ts) and its request service, driven through the REAL engine
 * against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context.
 *
 * The world has no GlobalAttendanceSettings table; this file adds a local, read-only one to the client (the
 * world helper changes only in Task 1). The HRMS gate and the probation gate (isProbationOn / assertProbationOn)
 * are mocked with mutable switches; the outcome notice (probation-notices.ts, Task 3's) and the engine's notices
 * are mocked. "Today" is pinned to 15 Dec 2026 (Date only). Invented people only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, probationOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn, onboarding: gate.coreOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, probationReviewCheckpoints: [30, 60, 90] }))
  };
});

vi.mock("../../src/services/probation.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/probation.service.js")>();
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...real,
    isProbationOn: vi.fn(async () => gate.probationOn),
    assertProbationOn: vi.fn(async () => {
      if (!gate.probationOn) throw new Err(403, "Probation tracking is off for this workspace.", { code: "PROBATION_OFF" });
    })
  };
});

vi.mock("../../src/services/hr-probation/probation-notices.js", () => ({
  noticeProbationConfirmed: vi.fn(async () => undefined),
  noticeProbationExtended: vi.fn(async () => undefined)
}));

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

// Loaded BEFORE any reset: the production registration, as app.ts gets it.
await import("../../src/services/hr-change/handlers/index.js");
const registry = await import("../../src/services/hr-change/registry.js");
const registeredAtLoad = registry.hrChangeHandler("PROBATION_EXTEND");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const ext = await import("../../src/services/hr-probation/probation-extend.handler.js");
const notices = await import("../../src/services/hr-probation/probation-notices.js");
const { addDaysKey } = await import("../../src/services/leave-calc.js");

const ORG = "org-1";
const NOW = new Date("2026-12-15T12:00:00Z");
const TODAY = "2026-12-15";
const MARKER = "Zq-reason-marker-41";
const REASON = `Needs more time on the ${MARKER} rollout`;
const day = (k: string) => new Date(`${k}T00:00:00.000Z`);

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let settings: { id: string; probationEnabled: boolean; probationMonths: number; probationReminderDays: number };

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.8" });
const HR = () => actor("hal", "HR");
const HR2 = () => actor("hope", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const ADMIN = () => actor("ada", "ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const ask = (who: ReturnType<typeof actor>, endDate = "2027-03-31", userId = "asha", reason: unknown = REASON) =>
  run(() => ext.requestProbationExtension(who, userId, { endDate, reason }));
const rowOf = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const approve = (who: ReturnType<typeof actor>, id: string) => run(() => engine.approveHrChangeRequest(who, id, { payloadHash: rowOf(id).payloadHash }));
const reject = (who: ReturnType<typeof actor>, id: string) => run(() => engine.rejectHrChangeRequest(who, id, { note: "Not this time" }));
const asha = () => world.user.find((u) => u.id === "asha")!;
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** The local GlobalAttendanceSettings table: one row, read (never locked) by the handler through tx. */
function addSettingsTable(c: Record<string, any>): void {
  const pick = (select: Record<string, boolean> | undefined) =>
    select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, (settings as Record<string, unknown>)[k]])) : { ...settings };
  c.globalAttendanceSettings = {
    findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => {
      calls.push("globalAttendanceSettings.findUnique");
      return where.id === settings.id ? pick(select) : null;
    },
    findFirst: async ({ select }: { select?: Record<string, boolean> } = {}) => {
      calls.push("globalAttendanceSettings.findFirst");
      return pick(select);
    }
  };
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
  gate.coreOn = true;
  gate.probationOn = true;
  settings = { id: "global", probationEnabled: true, probationMonths: 3, probationReminderDays: 14 };
  ({ client, calls } = hrWorldClient(world));
  addSettingsTable(client);
  const probation = { joinDate: null, probationEndDate: null, probationConfirmedAt: null, probationReminderFor: null, managerId: null };
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", ...probation });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test", ...probation });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test", ...probation });
  addHrUser(world, { id: "ada", role: "ADMIN", name: "Ada Test", ...probation });
  addHrUser(world, { id: "mgr", role: "MANAGER", name: "Ravi Test", ...probation });
  // Joined 1 Oct 2026 with 3 months: the default end is 31 Dec 2026. Reminded already for that end.
  addHrUser(world, {
    id: "asha",
    role: "EMPLOYEE",
    name: "Asha Test",
    ...probation,
    joinDate: day("2026-10-01"),
    probationReminderFor: day("2026-12-31"),
    managerId: "mgr"
  });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(ext.PROBATION_EXTEND_HANDLER);
  vi.mocked(notices.noticeProbationExtended).mockClear();
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
  vi.restoreAllMocks();
});

describe("PROBATION_EXTEND: the request (D6)", () => {
  it("HR asks to extend Asha Test to 2027-03-31: one PENDING request, field probationEndDate, masks 'Ends 31 Dec 2026' and 'Ends 31 Mar 2027'", async () => {
    const view = await ask(HR());
    expect(view).toMatchObject({
      kind: "PROBATION_EXTEND",
      status: "PENDING",
      field: "probationEndDate",
      fieldLabel: "Probation end date",
      subject: { id: "asha", name: "Asha Test" },
      maker: { id: "hal" },
      beforeMasked: "Ends 31 Dec 2026",
      afterMasked: "Ends 31 Mar 2027",
      flag: null
    });
    expect(world.hrChangeRequest).toHaveLength(1);
    expect(rowOf(view.id)).toMatchObject({ pendingKey: "PROBATION_EXTEND:asha:probationEndDate", reason: REASON });
    // Nothing applied yet.
    expect(asha().probationEndDate).toBeNull();
    // The settings row is read, never locked: the only raw statement is the engine's User lock.
    expect(calls).toContain("globalAttendanceSettings.findUnique");
  });

  it("the masks never contain the ISO date, and the hr.change_requested audit carries the masks and no reason", async () => {
    expect(ext.probationEndMask("2026-12-31")).toBe("Ends 31 Dec 2026");
    expect(ext.probationEndMask("2027-01-05")).toBe("Ends 5 Jan 2027");
    expect(ext.probationEndMask("2027-02-30")).toBe("XXXX");
    expect(ext.probationEndMask("31/12/2026")).toBe("XXXX");
    expect(ext.probationEndMask("")).toBe("XXXX");
    const { id } = await ask(HR());
    const row = rowOf(id);
    for (const masked of [row.beforeMasked, row.afterMasked]) {
      expect(masked).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    }
    const requested = audits("hr.change_requested");
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({
      actorId: "hal",
      entity: "HrChangeRequest",
      entityId: id,
      metadata: { kind: "PROBATION_EXTEND", field: "probationEndDate", subjectUserId: "asha", beforeMasked: "Ends 31 Dec 2026", afterMasked: "Ends 31 Mar 2027" }
    });
    const text = JSON.stringify(requested[0]);
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain("2027-03-31");
    expect(text).not.toContain("2026-12-31");
  });

  it("an ADMIN without hr:manage and the subject herself get 403 HR_NOT_MAKER; an HR user cannot approve (no hr:approve)", async () => {
    expect(await refusedWith(ask(ADMIN()))).toMatchObject({ statusCode: 403, code: "HR_NOT_MAKER" });
    // Asha holding hr:manage herself, typing her id in another case: still the subject (B1).
    const ashaAsHr = { id: "ASHA", role: "HR", permissions: permissionsOf("HR"), ip: "10.0.0.8" };
    expect(await refusedWith(ask(ashaAsHr, "2027-03-31", "asha"))).toMatchObject({ statusCode: 403, code: "HR_NOT_MAKER" });
    expect(world.hrChangeRequest).toHaveLength(0);

    const { id } = await ask(HR());
    expect(await refusedWith(approve(HR2(), id))).toMatchObject({ statusCode: 403, code: "HR_NOT_CHECKER" });
    expect(rowOf(id).status).toBe("PENDING");
    expect(asha().probationEndDate).toBeNull();
  });

  it("a second request while one waits is 409 HR_REQUEST_PENDING", async () => {
    await ask(HR());
    expect(await refusedWith(ask(HR2(), "2027-02-28"))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_PENDING" });
    expect(world.hrChangeRequest).toHaveLength(1);
  });

  it("refusals at create: confirmed 409 PROBATION_ALREADY_CONFIRMED, no join date 422 PROBATION_NO_JOIN_DATE, not later 422 PROBATION_END_NOT_LATER, 367 days 422 PROBATION_END_TOO_FAR", async () => {
    expect(await refusedWith(ask(HR(), "2026-12-31"))).toMatchObject({ statusCode: 422, code: "PROBATION_END_NOT_LATER" });
    expect(await refusedWith(ask(HR(), "2026-11-30"))).toMatchObject({ statusCode: 422, code: "PROBATION_END_NOT_LATER" });
    expect(await refusedWith(ask(HR(), addDaysKey(TODAY, 367)))).toMatchObject({ statusCode: 422, code: "PROBATION_END_TOO_FAR" });
    expect(world.hrChangeRequest).toHaveLength(0);

    asha().probationConfirmedAt = new Date("2026-12-01T09:00:00Z");
    expect(await refusedWith(ask(HR()))).toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    asha().probationConfirmedAt = null;

    asha().joinDate = null;
    expect(await refusedWith(ask(HR()))).toMatchObject({ statusCode: 422, code: "PROBATION_NO_JOIN_DATE" });
    // An end date set by hand counts as the end in force, with no join date.
    asha().probationEndDate = day("2027-01-31");
    expect(await refusedWith(ask(HR(), "2027-01-31"))).toMatchObject({ code: "PROBATION_END_NOT_LATER" });
    asha().probationEndDate = null;
    asha().joinDate = day("2026-10-01");

    // 366 days out is the limit, and allowed.
    expect((await ask(HR(), addDaysKey(TODAY, 366))).status).toBe("PENDING");
  });

  it("the request service parses first, then gates on probation, then asks the engine", async () => {
    // A malformed body: the shared schema's 422, nothing read.
    await expect(ask(HR(), "2027-02-30")).rejects.toMatchObject({ name: "ZodError" });
    await expect(ask(HR(), "2027-03-31", "asha", "no")).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => ext.requestProbationExtension(HR(), "asha", { endDate: "2027-03-31", reason: REASON, extra: 1 }))).rejects.toMatchObject({ name: "ZodError" });
    // Probation off: the probation 403, before the engine.
    gate.probationOn = false;
    expect(await refusedWith(ask(HR()))).toMatchObject({ statusCode: 403, code: "PROBATION_OFF" });
    gate.probationOn = true;
    // People (HR) core off: the engine's module gate.
    gate.coreOn = false;
    expect(await refusedWith(ask(HR()))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(world.hrChangeRequest).toHaveLength(0);
  });
});

describe("PROBATION_EXTEND: the decision (D6, D7)", () => {
  it("an HR_ADMIN approves: probationEndDate moves, probationReminderFor clears, hr.probation_extended carries { from, to, requestId } and no reason", async () => {
    const { id } = await ask(HR());
    const view = await approve(HR_ADMIN(), id);
    expect(view).toMatchObject({ status: "APPROVED", checker: { id: "hana" } });
    expect(asha().probationEndDate).toEqual(day("2027-03-31"));
    expect(asha().probationReminderFor).toBeNull();
    const extended = audits("hr.probation_extended");
    expect(extended).toHaveLength(1);
    expect(extended[0]).toMatchObject({ actorId: "hana", entity: "User", entityId: "asha" });
    expect(extended[0].metadata).toEqual({ from: "2026-12-31", to: "2027-03-31", requestId: id });
    expect(JSON.stringify(extended[0])).not.toContain(MARKER);
    expect(audits("hr.change_approved")).toHaveLength(1);
    // A second extension now starts from the new end.
    const next = await ask(HR(), "2027-04-30");
    expect(next.beforeMasked).toBe("Ends 31 Mar 2027");
  });

  it("after the commit, noticeProbationExtended gets { from, to, reason: null }", async () => {
    const { id } = await ask(HR());
    expect(notices.noticeProbationExtended).not.toHaveBeenCalled();
    await approve(HR_ADMIN(), id);
    await settle();
    expect(notices.noticeProbationExtended).toHaveBeenCalledTimes(1);
    expect(notices.noticeProbationExtended).toHaveBeenCalledWith({ id: "asha", name: "Asha Test", managerId: "mgr" }, { from: "2026-12-31", to: "2027-03-31", reason: null });
    // A rejection tells nobody through this notice.
    const second = await ask(HR(), "2027-04-30");
    await reject(HR_ADMIN(), second.id);
    await settle();
    expect(notices.noticeProbationExtended).toHaveBeenCalledTimes(1);
  });

  it("a join date edited after the request makes the approval 409 HR_BEFORE_CHANGED and writes nothing", async () => {
    const { id } = await ask(HR());
    asha().joinDate = day("2026-10-15");
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 409, code: "HR_BEFORE_CHANGED" });
    expect(rowOf(id).status).toBe("PENDING");
    expect(asha().probationEndDate).toBeNull();
    expect(audits("hr.probation_extended")).toHaveLength(0);
    // A months change moves the default end too.
    asha().joinDate = day("2026-10-01");
    settings.probationMonths = 4;
    expect((await refusedWith(approve(HR_ADMIN(), id))).code).toBe("HR_BEFORE_CHANGED");
    settings.probationMonths = 3;
    expect((await approve(HR_ADMIN(), id)).status).toBe("APPROVED");
  });

  it("a subject deactivated after the request makes the approval 404 HR_PERSON_NOT_FOUND and writes nothing (Task 2 review SF1)", async () => {
    const { id } = await ask(HR());
    (asha() as { status?: string }).status = "INACTIVE";
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    expect(rowOf(id).status).toBe("PENDING");
    expect(asha().probationEndDate).toBeNull();
  });

  it("an approval after a confirm is 409 PROBATION_ALREADY_CONFIRMED, and the request stays pending for the checker to reject", async () => {
    const { id } = await ask(HR());
    asha().probationConfirmedAt = new Date("2026-12-15T10:00:00Z");
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    expect(rowOf(id).status).toBe("PENDING");
    expect(asha().probationEndDate).toBeNull();
    expect((await reject(HR_ADMIN(), id)).status).toBe("REJECTED");
  });

  it("probation switched off before the approval: assertAvailable refuses, and the request stays PENDING and can be rejected", async () => {
    const { id } = await ask(HR());
    gate.probationOn = false;
    calls.length = 0;
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 403, code: "PROBATION_OFF" });
    expect(calls).not.toContain("$transaction");
    expect(rowOf(id).status).toBe("PENDING");
    expect(asha().probationEndDate).toBeNull();
    expect((await reject(HR_ADMIN(), id)).status).toBe("REJECTED");
  });

  it("probation switched off in the settings row between the gate and the lock: the apply refuses with 403 PROBATION_OFF and writes nothing", async () => {
    const { id } = await ask(HR());
    // The control-plane gate still says on (it was read before the transaction); the row, read under the lock, is off.
    settings.probationEnabled = false;
    expect(await refusedWith(approve(HR_ADMIN(), id))).toMatchObject({ statusCode: 403, code: "PROBATION_OFF" });
    expect(rowOf(id)).toMatchObject({ status: "PENDING", checkerId: null });
    expect(asha().probationEndDate).toBeNull();
    expect(asha().probationReminderFor).toEqual(day("2026-12-31"));
    expect(audits("hr.probation_extended")).toHaveLength(0);
    expect(audits("hr.change_approved")).toHaveLength(0);
    await settle();
    expect(notices.noticeProbationExtended).not.toHaveBeenCalled();

    // The apply's own re-check, called directly under a state readBefore passed: it refuses too.
    settings.probationEnabled = true;
    const tx = client as never;
    asha().probationConfirmedAt = new Date("2026-12-15T10:00:00Z");
    await expect(
      run(() => ext.PROBATION_EXTEND_HANDLER.apply({ tx, requestId: id, subjectUserId: "asha", makerId: "hal", checkerId: "hana", field: "probationEndDate", payload: { endDate: "2027-03-31" } }))
    ).rejects.toMatchObject({ code: "PROBATION_ALREADY_CONFIRMED" });
    expect(asha().probationEndDate).toBeNull();
  });

  it("no refusal message, mask or audit row contains the reason or the person's name", async () => {
    const refusals: AppError[] = [];
    refusals.push(await refusedWith(ask(HR(), "2026-12-31")));
    refusals.push(await refusedWith(ask(HR(), addDaysKey(TODAY, 400))));
    asha().probationConfirmedAt = new Date("2026-12-01T09:00:00Z");
    refusals.push(await refusedWith(ask(HR())));
    asha().probationConfirmedAt = null;
    asha().joinDate = null;
    refusals.push(await refusedWith(ask(HR())));
    asha().joinDate = day("2026-10-01");
    settings.probationEnabled = false;
    refusals.push(await refusedWith(ask(HR())));
    settings.probationEnabled = true;
    expect(refusals.map((e) => e.code)).toEqual(["PROBATION_END_NOT_LATER", "PROBATION_END_TOO_FAR", "PROBATION_ALREADY_CONFIRMED", "PROBATION_NO_JOIN_DATE", "PROBATION_OFF"]);

    const { id } = await ask(HR());
    await approve(HR_ADMIN(), id);
    const texts = [...refusals.map((e) => e.message), rowOf(id).beforeMasked, rowOf(id).afterMasked, JSON.stringify(world.auditLog)];
    for (const text of texts) {
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain("Asha");
    }
    // No refusal quotes a date either (D11).
    for (const e of refusals) expect(e.message).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("registration (D6, D10)", () => {
  it("handlers/index.ts registers PROBATION_EXTEND once; outside this file's registry (reset), PROBATION_TERMINATE is the engine's 422 (phase 6 registers it: hr-probation-terminate.test.ts)", async () => {
    expect(registeredAtLoad).toMatchObject({ kind: "PROBATION_EXTEND", module: "core", sensitive: false });
    expect(registeredAtLoad?.viewPermission).toBeUndefined();
    expect(registeredAtLoad?.allowInactiveSubject).toBeUndefined();
    expect(typeof registeredAtLoad?.assertAvailable).toBe("function");
    expect(typeof registeredAtLoad?.afterApproved).toBe("function");
    expect(registry.hrChangeHandler("PROBATION_TERMINATE")).toBeNull();
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const path = await import("node:path");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const index = readFileSync(path.resolve(here, "../../src/services/hr-change/handlers/index.ts"), "utf8");
    expect(index.match(/^import "\.\.\/\.\.\/hr-probation\/probation-extend\.handler\.js";$/gm)).toHaveLength(1);
    expect(() => registry.registerHrChangeHandler(ext.PROBATION_EXTEND_HANDLER)).toThrow(/already registered/);
    // With only PROBATION_EXTEND registered here, the terminate kind is the engine's 422 (phase 6 registers it for real).
    expect(
      await refusedWith(run(() => engine.createHrChangeRequest(HR(), { kind: "PROBATION_TERMINATE", subjectUserId: "asha", payload: {}, reason: REASON })))
    ).toMatchObject({ statusCode: 422, code: "HR_KIND_UNAVAILABLE" });
  });
});

describe("D4: a person never reads a probation request about themselves, even holding hr:view (final review fix 2)", () => {
  // Hira is HR herself (hr:view, hr:manage, no hr:approve) and on probation. Hal asks to extend it; Hope, another HR, may read it.
  const HIRA = () => actor("hira", "HR");
  const ids = (list: { items: Array<{ id: string }> }) => list.items.map((i) => i.id).sort();
  const list = (who: ReturnType<typeof actor>, scope: string) => run(() => engine.listHrChangeRequests(who, { scope }));
  const askProfile = () =>
    run(() =>
      engine.createHrChangeRequest(HR(), { kind: "PROFILE_SENSITIVE", subjectUserId: "hira", payload: { field: "designation", value: "Lead" }, reason: "Promoted this cycle" })
    );

  beforeEach(async () => {
    const { makeTestHandler } = await import("../helpers/hr-test-handler.js");
    addHrUser(world, {
      id: "hira",
      role: "HR",
      name: "Hira Test",
      joinDate: day("2026-10-01"),
      probationEndDate: null,
      probationConfirmedAt: null,
      probationReminderFor: null,
      managerId: null
    });
    registry.registerHrChangeHandler(makeTestHandler());
  });

  it("the inbox: her extension leaves every scope and count for her; another HR and the maker still see it", async () => {
    const hirasReason = "Hira-only-reason-marker-77 for the checker";
    const hers = await ask(HR(), "2027-03-31", "hira", hirasReason);
    const ashas = await ask(HR(), "2027-03-31", "asha");
    const profile = await askProfile();

    const pending = await list(HIRA(), "pending");
    expect(ids(pending)).toEqual([ashas.id, profile.id].sort());
    expect(pending.counts).toEqual({ waiting: 0, pending: 2, mine: 0 });
    expect(JSON.stringify(pending)).not.toContain("Hira-only-reason-marker-77");
    // Hope (hr:view) sees all three; Hal, the maker, sees his in "mine".
    const hope = await list(HR2(), "pending");
    expect(ids(hope)).toEqual([hers.id, ashas.id, profile.id].sort());
    expect(hope.counts.pending).toBe(3);
    expect(ids(await list(HR(), "mine"))).toContain(hers.id);
    // The cursor is scoped too: her request id is no cursor for her.
    expect(await refusedWith(run(() => engine.listHrChangeRequests(HIRA(), { scope: "pending", cursor: hers.id })))).toMatchObject({ code: "HR_CURSOR_INVALID" });

    // Decided: still hidden from her, shown to Hope.
    await reject(HR_ADMIN(), hers.id);
    expect(ids(await list(HIRA(), "decided"))).not.toContain(hers.id);
    expect(ids(await list(HR2(), "decided"))).toContain(hers.id);
    expect((await list(HIRA(), "pending")).counts.pending).toBe(2);
  });

  it("the view, reveal and every decision are the same 404 as an unknown id for her; another HR reads the view", async () => {
    const hers = await ask(HR(), "2027-03-31", "hira");
    const unknown = await refusedWith(run(() => engine.getHrChangeRequestView(HIRA(), "no-such-request")));
    for (const call of [
      () => engine.getHrChangeRequestView(HIRA(), hers.id),
      () => engine.revealHrChangeRequest(HIRA(), hers.id),
      () => engine.approveHrChangeRequest(HIRA(), hers.id, { payloadHash: rowOf(hers.id).payloadHash }),
      () => engine.rejectHrChangeRequest(HIRA(), hers.id, { note: "Not this time" }),
      () => engine.cancelHrChangeRequest(HIRA(), hers.id, {})
    ]) {
      const e = await refusedWith(run(call));
      expect({ status: e.statusCode, code: e.code, message: e.message }).toEqual({ status: unknown.statusCode, code: unknown.code, message: unknown.message });
    }
    // Re-cased, her own id is still hers (sameUserId).
    expect((await refusedWith(run(() => engine.getHrChangeRequestView(actor("HIRA", "HR"), hers.id)))).statusCode).toBe(404);
    // Hope may read it (and is refused the reveal for her keys, not for the person: 403, not 404).
    expect((await run(() => engine.getHrChangeRequestView(HR2(), hers.id))).id).toBe(hers.id);
    expect((await refusedWith(run(() => engine.revealHrChangeRequest(HR2(), hers.id)))).statusCode).toBe(403);
    expect(rowOf(hers.id).status).toBe("PENDING");
  });

  it("the 'any requests' hint does not count her own extension", async () => {
    await ask(HR(), "2027-03-31", "hira");
    expect(await run(() => engine.hasVisibleHrChangeRequests(HIRA()))).toBe(false);
    expect(await run(() => engine.hasVisibleHrChangeRequests(HR2()))).toBe(true);
  });

  it("PROFILE_SENSITIVE is unchanged: she sees a profile request about herself in the inbox, its view and on My HR profile", async () => {
    const profile = await askProfile();
    expect(ids(await list(HIRA(), "pending"))).toEqual([profile.id]);
    expect((await run(() => engine.getHrChangeRequestView(HIRA(), profile.id))).id).toBe(profile.id);
    expect((await run(() => engine.listSubjectHrChanges(HIRA(), "hira", ["PROFILE_SENSITIVE"]))).map((r) => r.id)).toEqual([profile.id]);
    expect(await run(() => engine.hasVisibleHrChangeRequests(HIRA()))).toBe(true);
  });
});
