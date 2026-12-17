/**
 * HRMS phase 6 (plan 6 Task 5; D10): the retention queue, the daily sweep, holds and the weekly digest, against the
 * in-memory tenant of tests/helpers/hr-change-world.ts.
 *
 * The HRMS gate is mocked; the job claim is an in-memory set (once per key and period, as the control table is); every
 * notification is captured, never sent (the dev box sends real mail). Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, years: 8, claimed: new Set<string>() }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn, onboarding: gate.coreOn, offboarding: gate.coreOn, payroll: false },
    documentStorageMb: 0
  });
  return {
    ...actual,
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (m: "core") => status().enabled[m]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, hrRecordRetentionYears: gate.years }))
  };
});
vi.mock("../../src/services/job-claim.service.js", () => ({
  claimJobPeriod: vi.fn(async (job: string, period: string) => {
    const key = `${job}|${period}`;
    if (gate.claimed.has(key)) return false;
    gate.claimed.add(key);
    return true;
  })
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification: vi.fn(async () => undefined)
}));

const cases = await import("../../src/services/hr-retention/retention-cases.js");
const preview = await import("../../src/services/hr-retention/retention-preview.js");
const eraseHandler = await import("../../src/services/hr-retention/retention-erase.handler.js");
const { dispatchNotification } = await import("../../src/services/notify.service.js");
const { claimJobPeriod } = await import("../../src/services/job-claim.service.js");

const ORG = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const RAVI = "a6000000-0000-4000-8000-000000000001";
const MEERA = "a6000000-0000-4000-8000-000000000002";
const NOOR = "a6000000-0000-4000-8000-000000000003";
const KIRAN_PJ = "c2000000-0000-4000-8000-000000000001";
const LATE_PJ = "c2000000-0000-4000-8000-000000000002";
const T_PAN = "b2000000-0000-4000-8000-000000000001";
// 06:00 UTC: the same calendar day in every server zone from UTC-6 to UTC+14.
const NOW = new Date("2026-12-15T06:00:00Z");
const NEXT_WEEK = new Date("2026-12-22T06:00:00Z");

let world: HrChangeWorld;
let client: Record<string, any>;

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
const HAL = () => actor("hal", permissionsOf("HR"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const day = (d: string) => new Date(`${d}T00:00:00Z`);
const sweep = (now = NOW) => run(() => cases.runHrRetentionSweep(now));
const caseOf = (id: string) => world.hrRetentionCase.find((c) => c.subjectUserId === id || c.preJoinerId === id);
const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function formerEmployee(id: string, name: string, lastWorkingDate: string | null) {
  addHrUser(world, { id, role: "EMPLOYEE", name, status: "INACTIVE", lastWorkingDate: lastWorkingDate ? day(lastWorkingDate) : null, dateOfBirth: null, gender: null, employeeCode: null });
  world.employeeProfile.push({ userId: id, personalEmail: null, legalName: null, previousWorkEmail: null, workEmailChangedAt: null, createdAt: day("2015-01-01"), updatedAt: day("2015-01-01") });
}

function candidate(id: string, withdrawnOn: string) {
  world.hrPreJoiner.push({ id, name: "Kiran Test", personalEmail: null, phone: null, plannedJoinDate: day("2026-07-01"), designation: null, department: null, managerId: null, siteId: null, employmentType: "FULL_TIME", status: "WITHDRAWN", userId: null, acceptedAt: null, joinedAt: null, withdrawnAt: new Date(`${withdrawnOn}T06:00:00Z`), withdrawReason: "DECLINED_OFFER", createdById: "hal", updatedById: null, convertedById: null, createdAt: day("2026-05-01"), updatedAt: day("2026-05-01"), erasedAt: null });
}

beforeEach(() => {
  gate.coreOn = true;
  gate.years = 8;
  gate.claimed.clear();
  vi.mocked(dispatchNotification).mockClear();
  vi.mocked(claimJobPeriod).mockClear();
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  world.hrmsSettings[0].hrRecordRetentionYears = 8;
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  world.hrDocumentType.push({ id: T_PAN, code: null, name: "PAN card copy", category: "OTHER", sensitive: false, retentionYearsAfterExit: 3, archivedAt: null, createdAt: day("2016-01-01"), updatedAt: day("2016-01-01") });
  // Ravi: the 8-year record period ends on 2026-12-25, inside the 30-day lookahead. Meera: 2028, outside it.
  formerEmployee(RAVI, "Ravi Test", "2018-12-25");
  formerEmployee(MEERA, "Meera Test", "2020-01-10");
  // Noor: a former employee with no exit day at all (D10's residual count).
  addHrUser(world, { id: NOOR, role: "EMPLOYEE", name: "Noor Test", status: "INACTIVE", lastWorkingDate: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the daily sweep", () => {
  it("opens one case 30 days ahead, never a duplicate, and recomputes nextDueOn when the records change", async () => {
    expect(await sweep()).toEqual({ opened: 1, updated: 0, closed: 0, digestSent: false });
    expect(world.hrRetentionCase).toHaveLength(1);
    const ravi = caseOf(RAVI)!;
    expect(ravi).toMatchObject({ subjectKind: "USER", status: "OPEN", openKey: `retention:user:${RAVI}` });
    expect([dayOf(ravi.exitDay), dayOf(ravi.nextDueOn)]).toEqual(["2018-12-25", "2026-12-25"]);
    expect(world.auditLog.filter((a) => a.action === "hr.retention_case_opened").map((a) => a.metadata)).toEqual([{ caseId: ravi.id, subjectKind: "USER" }]);
    expect(caseOf(MEERA)).toBeUndefined();
    expect(caseOf("asha")).toBeUndefined();

    expect((await sweep()).opened).toBe(0);
    expect(world.hrRetentionCase).toHaveLength(1);

    // A 3-year document makes the case due at once.
    world.hrDocument.push({ id: "doc-ravi-pan", userId: RAVI, preJoinerId: null, typeId: T_PAN, fileName: "pan.pdf", status: "VERIFIED", rejectReason: null, purgedAt: null, deletedAt: null, createdAt: day("2018-01-01") });
    const third = await sweep();
    expect(third).toMatchObject({ opened: 0, updated: 1, closed: 0 });
    expect(dayOf(caseOf(RAVI)!.nextDueOn)).toBe("2021-12-25");
  });

  it("review SF2: the clock runs from the LATER of the completed exit's day and User.lastWorkingDate (left, rehired, left again)", async () => {
    world.hrExit.push({ id: "exit-old", userId: RAVI, type: "RESIGNATION", status: "COMPLETED", lastWorkingDate: day("2010-01-01"), reasonEnc: null, interviewEnc: null, rehireEligible: null, erasedAt: null, createdAt: day("2009-12-01"), updatedAt: day("2010-01-01") });
    await sweep();
    expect([dayOf(caseOf(RAVI)!.exitDay), dayOf(caseOf(RAVI)!.nextDueOn)]).toEqual(["2018-12-25", "2026-12-25"]);
    // And the other way round: a completed exit later than a stale lastWorkingDate wins.
    world.hrExit.push({ id: "exit-meera", userId: MEERA, type: "RESIGNATION", status: "COMPLETED", lastWorkingDate: day("2018-12-30"), reasonEnc: null, interviewEnc: null, rehireEligible: null, erasedAt: null, createdAt: day("2018-12-01"), updatedAt: day("2018-12-30") });
    world.user.find((u) => u.id === MEERA)!.lastWorkingDate = day("2012-01-01");
    await sweep();
    expect(dayOf(caseOf(MEERA)!.exitDay)).toBe("2018-12-30");
  });

  it("a CLOSED case whose lastWorkingDate is later than the completed exit is not re-planned (same exit-day rule as the erase)", async () => {
    world.hrExit.push({ id: "exit-old", userId: RAVI, type: "RESIGNATION", status: "COMPLETED", lastWorkingDate: day("2010-01-01"), reasonEnc: null, interviewEnc: null, rehireEligible: null, erasedAt: null, createdAt: day("2009-12-01"), updatedAt: day("2010-01-01") });
    world.hrRetentionCase.push({ id: "case-closed", subjectKind: "USER", subjectUserId: RAVI, preJoinerId: null, openKey: null, status: "CLOSED", exitDay: day("2018-12-25"), nextDueOn: day("2026-12-25"), lastErasedAt: NOW, closedAt: NOW, createdAt: NOW, updatedAt: NOW });
    expect(await sweep()).toMatchObject({ opened: 0 });
    expect(world.hrRetentionCase).toHaveLength(1);
  });

  it("opens a case for a candidate whose 180 days end within the lookahead, not for a recent one", async () => {
    candidate(KIRAN_PJ, "2026-06-20");
    candidate(LATE_PJ, "2026-12-01");
    await sweep();
    expect(caseOf(KIRAN_PJ)).toMatchObject({ subjectKind: "PRE_JOINER", subjectUserId: null, openKey: `retention:prejoiner:${KIRAN_PJ}` });
    expect(dayOf(caseOf(KIRAN_PJ)!.nextDueOn)).toBe("2026-12-17");
    expect(caseOf(LATE_PJ)).toBeUndefined();
  });

  it("a reactivated person is ACTIVE in the preview (never erasable) and the sweep closes the case", async () => {
    await sweep();
    world.user.find((u) => u.id === RAVI)!.status = "ACTIVE";
    const p = await run(() => preview.previewHrRetentionCase(HANA(), caseOf(RAVI)!.id, NOW));
    expect(p.blockers).toEqual(["ACTIVE"]);
    const e = await refusedWith(run(() => eraseHandler.requestHrRetentionErase(HANA(), caseOf(RAVI)!.id, { previewHash: p.previewHash, reason: "Retention period ended" }, NOW)));
    expect([e.statusCode, e.code]).toEqual([409, "HR_RETENTION_BLOCKED"]);
    expect(await sweep()).toMatchObject({ closed: 1 });
    expect(caseOf(RAVI)).toMatchObject({ status: "CLOSED", openKey: null });
    expect(world.hrChangeRequest).toEqual([]);
  });

  it("core off: the sweep does nothing; every route answers 403 HRMS_MODULE_OFF", async () => {
    gate.coreOn = false;
    expect(await sweep()).toEqual({ opened: 0, updated: 0, closed: 0, digestSent: false });
    expect(world.hrRetentionCase).toEqual([]);
    expect(world.auditLog).toEqual([]);
    world.hrRetentionCase.push({ id: "case-x", subjectKind: "USER", subjectUserId: RAVI, preJoinerId: null, openKey: `retention:user:${RAVI}`, status: "OPEN", exitDay: day("2018-12-25"), nextDueOn: day("2026-12-25"), createdAt: NOW, updatedAt: NOW });
    for (const call of [
      () => cases.listHrRetentionQueue(HANA(), {}, NOW),
      () => cases.holdHrRetentionCase(HANA(), "case-x", { reason: "LEGAL_CLAIM", until: null }, NOW),
      () => cases.releaseHrRetentionCase(HANA(), "case-x", NOW),
      () => preview.previewHrRetentionCase(HANA(), "case-x", NOW)
    ]) {
      const e = await refusedWith(run(call));
      expect([e.statusCode, e.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    }
  });
});

describe("the weekly digest (D10)", () => {
  it("goes once per ISO week, to the hr:config holders only, with a count and nothing else", async () => {
    world.hrDocument.push({ id: "doc-ravi-pan", userId: RAVI, preJoinerId: null, typeId: T_PAN, fileName: "pan.pdf", status: "VERIFIED", rejectReason: null, purgedAt: null, deletedAt: null, createdAt: day("2018-01-01") });
    expect((await sweep()).digestSent).toBe(true);
    const calls = vi.mocked(dispatchNotification).mock.calls.map(([n]) => n);
    expect(calls.map((n) => n.userId)).toEqual(["hana"]);
    expect(calls[0]).toMatchObject({
      category: "hr.retention_due",
      title: "Some HR records are due for review",
      body: "1 HR record is past its retention date. Open People > Retention to review them.",
      link: "/app/people/retention",
      metadata: {}
    });
    expect(JSON.stringify(calls)).not.toMatch(/Ravi|2018-12-25|2021-12-25/);
    expect(vi.mocked(claimJobPeriod).mock.calls[0]).toEqual([`hr-retention-digest:${ORG}`, "2026-W51"]);

    expect((await sweep()).digestSent).toBe(false);
    expect(dispatchNotification).toHaveBeenCalledTimes(1);
    expect((await sweep(NEXT_WEEK)).digestSent).toBe(true);
    expect(dispatchNotification).toHaveBeenCalledTimes(2);
  });

  it("a held case is not counted: nothing due, no digest", async () => {
    world.hrDocument.push({ id: "doc-ravi-pan", userId: RAVI, preJoinerId: null, typeId: T_PAN, fileName: "pan.pdf", status: "VERIFIED", rejectReason: null, purgedAt: null, deletedAt: null, createdAt: day("2018-01-01") });
    gate.coreOn = true;
    await run(() => cases.runHrRetentionSweep(new Date("2026-11-01T06:00:00Z")));
    vi.mocked(dispatchNotification).mockClear();
    gate.claimed.clear();
    await run(() => cases.holdHrRetentionCase(HANA(), caseOf(RAVI)!.id, { reason: "LEGAL_CLAIM", until: null }, NOW));
    expect((await sweep()).digestSent).toBe(false);
    expect(dispatchNotification).not.toHaveBeenCalled();
  });
});

describe("holds (D10)", () => {
  async function openRavi(): Promise<string> {
    await sweep();
    return caseOf(RAVI)!.id;
  }

  it("a hold stops the erase until released; codes and days only in the audit", async () => {
    world.hrDocument.push({ id: "doc-ravi-pan", userId: RAVI, preJoinerId: null, typeId: T_PAN, fileName: "pan.pdf", status: "VERIFIED", rejectReason: null, purgedAt: null, deletedAt: null, createdAt: day("2018-01-01") });
    const id = await openRavi();
    const held = await run(() => cases.holdHrRetentionCase(HANA(), id, { reason: "LEGAL_CLAIM", until: "2027-03-31" }, NOW));
    expect(held).toMatchObject({ id, state: "held", hold: { reason: "LEGAL_CLAIM", until: "2027-03-31" }, label: "Ravi Test" });
    const audit = world.auditLog.find((a) => a.action === "hr.retention_held")!;
    expect(audit).toMatchObject({ actorId: "hana", entity: "HrRetentionCase", entityId: id, metadata: { caseId: id, reason: "LEGAL_CLAIM", until: "2027-03-31" } });

    const p = await run(() => preview.previewHrRetentionCase(HANA(), id, NOW));
    expect(p.blockers).toEqual(["HELD"]);
    const e = await refusedWith(run(() => eraseHandler.requestHrRetentionErase(HANA(), id, { previewHash: p.previewHash, reason: "Retention period ended" }, NOW)));
    expect([e.statusCode, e.code]).toEqual([409, "HR_RETENTION_BLOCKED"]);
    expect(world.hrChangeRequest).toEqual([]);
    expect((await run(() => cases.listHrRetentionQueue(HANA(), { view: "held" }, NOW))).items.map((i) => i.id)).toEqual([id]);
    expect((await run(() => cases.listHrRetentionQueue(HANA(), { view: "due" }, NOW))).items).toEqual([]);

    const released = await run(() => cases.releaseHrRetentionCase(HANA(), id, NOW));
    expect(released).toMatchObject({ state: "due", hold: null });
    expect(world.auditLog.find((a) => a.action === "hr.retention_released")!.metadata).toEqual({ caseId: id });
    expect((await refusedWith(run(() => cases.releaseHrRetentionCase(HANA(), id, NOW)))).code).toBe("HR_RETENTION_CHANGED");
    const again = await run(() => preview.previewHrRetentionCase(HANA(), id, NOW));
    expect(again.blockers).toEqual([]);
  });

  it("refuses a hold ending in the past (422), a bad reason (422), and anyone without hr:config (403); none writes", async () => {
    const id = await openRavi();
    const before = world.auditLog.length;
    const past = await refusedWith(run(() => cases.holdHrRetentionCase(HANA(), id, { reason: "LEGAL_CLAIM", until: "2026-12-14" }, NOW)));
    expect([past.statusCode, past.code, past.message]).toEqual([422, "HR_RETENTION_INVALID", "Choose a day from today on."]);
    const bad = await refusedWith(run(() => cases.holdHrRetentionCase(HANA(), id, { reason: "BECAUSE", until: null }, NOW)));
    expect([bad.statusCode, bad.code]).toEqual([422, "HR_RETENTION_INVALID"]);
    const extra = await refusedWith(run(() => cases.holdHrRetentionCase(HANA(), id, { reason: "OTHER", until: null, note: "Ravi's lawyer" }, NOW)));
    expect([extra.statusCode, extra.code]).toEqual([422, "HR_RETENTION_INVALID"]);
    for (const call of [() => cases.holdHrRetentionCase(HAL(), id, { reason: "OTHER", until: null }, NOW), () => cases.listHrRetentionQueue(HAL(), {}, NOW)]) {
      const e = await refusedWith(run(call));
      expect([e.statusCode, e.code]).toEqual([403, "HR_RETENTION_FORBIDDEN"]);
    }
    // Today itself is allowed.
    await run(() => cases.holdHrRetentionCase(HANA(), id, { reason: "STATUTORY", until: "2026-12-15" }, NOW));
    expect(world.auditLog.length).toBe(before + 1);
    expect(caseOf(RAVI)!.status).toBe("HELD");
  });

  it("the sweep releases a hold whose day has passed", async () => {
    const id = await openRavi();
    await run(() => cases.holdHrRetentionCase(HANA(), id, { reason: "INVESTIGATION", until: "2026-12-15" }, NOW));
    await sweep(new Date("2026-12-16T06:00:00Z"));
    expect(caseOf(RAVI)).toMatchObject({ status: "OPEN", holdReason: null, holdUntil: null });
    const released = world.auditLog.filter((a) => a.action === "hr.retention_released");
    expect(released.map((a) => [a.actorId ?? null, a.metadata])).toEqual([[null, { caseId: id, cause: "expired" }]]);
  });
});

describe("the queue", () => {
  it("due, coming up and the no-exit-date count; never a case about the caller; a bad view is 422", async () => {
    await sweep();
    world.hrRetentionCase.push({ id: "case-own", subjectKind: "USER", subjectUserId: "hana", preJoinerId: null, openKey: "retention:user:hana", status: "OPEN", exitDay: day("2016-01-01"), nextDueOn: day("2024-01-01"), createdAt: NOW, updatedAt: NOW });
    const coming = await run(() => cases.listHrRetentionQueue(HANA(), { view: "coming_up" }, NOW));
    expect(coming.items).toEqual([
      expect.objectContaining({ subjectKind: "USER", label: "Ravi Test", exitDay: "2018-12-25", nextDueOn: "2026-12-25", state: "coming_up", hold: null, pendingErase: false })
    ]);
    expect(coming.noExitDateCount).toBe(1);
    const due = await run(() => cases.listHrRetentionQueue(HANA(), {}, NOW));
    expect(due.items).toEqual([]);
    const ownPreview = await refusedWith(run(() => preview.previewHrRetentionCase(HANA(), "case-own", NOW)));
    expect([ownPreview.statusCode, ownPreview.code]).toEqual([404, "HR_RETENTION_CASE_NOT_FOUND"]);
    const bad = await refusedWith(run(() => cases.listHrRetentionQueue(HANA(), { view: "all" }, NOW)));
    expect([bad.statusCode, bad.code, bad.message]).toEqual([422, "HR_RETENTION_INVALID", "Choose Due, Coming up or On hold."]);
  });
});
