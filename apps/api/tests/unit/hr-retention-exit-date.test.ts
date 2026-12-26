/**
 * HRMS gap fix C2 (2026-12-16): former employees with no exit day were only COUNTED by the retention queue, never reviewed.
 * Now they are listed under "Needs an exit date" (hr:config, as the queue), and HR records the day (hr:manage, audited, never
 * told to the person, never about yourself, never an erased person); from then on the daily sweep plans them like anyone else.
 *
 * Against the in-memory tenant of tests/helpers/hr-change-world.ts. The HRMS gate is mocked; the job claim is an in-memory
 * set; notifications are captured, never sent. Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, claimed: new Set<string>() }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...actual,
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return {};
    }),
    isHrmsModuleOn: vi.fn(async () => gate.coreOn),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, hrRecordRetentionYears: 8 }))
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

const exitDate = await import("../../src/services/hr-retention/retention-exit-date.js");
const cases = await import("../../src/services/hr-retention/retention-cases.js");
const { hrSelfHistoryWhere } = await import("../../src/services/hr-export/subject-audit.js");
const { hrOwnSubjectRows, HR_FORMER_EMPLOYEE_EXIT_DATE_AUDIT_ACTION } = await import("../../src/utils/hr-audit-visibility.js");
const { dispatchNotification } = await import("../../src/services/notify.service.js");

const ORG = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const NOW = new Date("2026-12-15T06:00:00Z");
const day = (d: string) => new Date(`${d}T00:00:00Z`);

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
const HAL = () => actor("hal", permissionsOf("HR"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const person = (id: string) => world.user.find((u) => u.id === id)!;
const rows = (action: string) => world.auditLog.filter((a) => a.action === action);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const set = (who: ReturnType<typeof HANA>, userId: string, lastWorkingDate: unknown) => run(() => exitDate.setHrFormerEmployeeExitDate(who, userId, { lastWorkingDate }, NOW));
const list = (who = HANA()) => run(() => exitDate.listHrRetentionNeedsExitDate(who));

beforeEach(() => {
  gate.coreOn = true;
  gate.claimed.clear();
  vi.mocked(dispatchNotification).mockClear();
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  world.hrmsSettings[0].hrRecordRetentionYears = 8;
  ({ client, raw } = hrWorldClient(world));
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  // Noor and Zed: former employees with no exit day. Noor joined in 2015; Zed's account was deleted.
  addHrUser(world, { id: "noor", role: "EMPLOYEE", name: "Noor Test", status: "INACTIVE", lastWorkingDate: null, joinDate: day("2015-03-01"), employeeCode: "E-7" });
  addHrUser(world, { id: "zed", role: "EMPLOYEE", name: "Zed Test", status: "INACTIVE", deletedAt: day("2020-02-02"), lastWorkingDate: null });
  // Ravi: a former employee WITH an exit day. Bot: an agent. Erin: erased under the retention policy.
  addHrUser(world, { id: "ravi", role: "EMPLOYEE", name: "Ravi Test", status: "INACTIVE", lastWorkingDate: day("2019-01-01") });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Bot Test", status: "INACTIVE", isAgent: true, lastWorkingDate: null });
  addHrUser(world, { id: "erin", role: "EMPLOYEE", name: "Erin Test", status: "INACTIVE", lastWorkingDate: null });
  world.hrRetentionCase.push({ id: "case-erin", subjectKind: "USER", subjectUserId: "erin", preJoinerId: null, openKey: null, status: "CLOSED", exitDay: day("2010-01-01"), nextDueOn: day("2018-01-01"), holdReason: null, holdUntil: null, heldById: null, heldAt: null, lastErasedAt: day("2018-01-02"), closedAt: day("2018-01-02"), createdAt: day("2017-12-01"), updatedAt: day("2018-01-02") });
  // Kay: a COMPLETED exit with a last day (User.lastWorkingDate left empty): has an exit day.
  addHrUser(world, { id: "kay", role: "EMPLOYEE", name: "Kay Test", status: "INACTIVE", lastWorkingDate: null });
  world.hrExit.push({ id: "exit-kay", userId: "kay", status: "COMPLETED", type: "RESIGNATION", lastWorkingDate: day("2021-05-05"), createdAt: day("2021-04-01") });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the Needs an exit date list (C2)", () => {
  it("lists the former employees with no exit day by name: never an agent, an erased person, someone with an exit day", async () => {
    const result = await list();
    expect(result).toEqual({
      items: [
        { userId: "noor", name: "Noor Test", employeeCode: "E-7", status: "INACTIVE", joinDate: "2015-03-01" },
        { userId: "zed", name: "Zed Test", employeeCode: null, status: "DELETED", joinDate: null }
      ],
      total: 2
    });
  });

  it("matches the queue's noExitDateCount (erased people are no longer counted there either)", async () => {
    const queue = await run(() => cases.listHrRetentionQueue(HANA(), {}, NOW));
    expect(queue.noExitDateCount).toBe(2);
  });

  it("hr:config only (as the queue), People (HR) core on", async () => {
    expect((await refusedWith(list(HAL()))).statusCode).toBe(403);
    gate.coreOn = false;
    expect((await refusedWith(list())).code).toBe("HRMS_MODULE_OFF");
  });
});

describe("HR records the exit day (C2)", () => {
  it("hr:manage records it: User.lastWorkingDate set under the User locks, one audit row with the day only, nobody told", async () => {
    const result = await set(HAL(), "noor", "2019-06-30");
    expect(result).toEqual({ userId: "noor", lastWorkingDate: "2019-06-30" });
    expect(person("noor").lastWorkingDate).toEqual(day("2019-06-30"));
    expect(rows("hr.former_employee_exit_date_set").map((a) => ({ actorId: a.actorId, entity: a.entity, entityId: a.entityId, metadata: a.metadata, ip: a.ipAddress }))).toEqual([
      { actorId: "hal", entity: "User", entityId: "noor", metadata: { subjectUserId: "noor", to: "2019-06-30" }, ip: "10.0.0.9" }
    ]);
    expect(JSON.stringify(world.auditLog)).not.toContain("Noor Test");
    expect(dispatchNotification).not.toHaveBeenCalled();
    // The actor's and the subject's User rows, one ascending statement (the audit insert share-locks the actor's row).
    expect(raw.filter((s) => /FOR UPDATE/.test(s.sql)).map((s) => s.values)).toEqual([["hal", "noor"]]);
    // Off the list, and the normal clock now applies: the sweep plans Noor (8 years after mid-2019: not within 30 days, no case yet).
    expect((await list()).items.map((i) => i.userId)).toEqual(["zed"]);
  });

  it("after the day is recorded, the sweep opens a case when an item falls due, like anyone else's", async () => {
    world.employeeProfile.push({ userId: "zed", personalEmail: null, legalName: null, previousWorkEmail: null, workEmailChangedAt: null, createdAt: day("2015-01-01"), updatedAt: day("2015-01-01") });
    await set(HAL(), "zed", "2018-12-20");
    await run(() => cases.runHrRetentionSweep(NOW));
    expect(world.hrRetentionCase.find((c) => c.subjectUserId === "zed")).toMatchObject({ status: "OPEN", exitDay: day("2018-12-20") });
  });

  it("refuses without hr:manage (403), with core off, and about yourself, an agent or an unknown id (404, no oracle)", async () => {
    const noManage = actor("cfg", ["hr:view", "hr:config"]);
    expect((await refusedWith(set(noManage, "noor", "2019-06-30"))).statusCode).toBe(403);
    for (const id of ["hana", "bot", "nobody", "x".repeat(200)]) {
      const refused = await refusedWith(set(HANA(), id, "2019-06-30"));
      expect([refused.statusCode, refused.code], id).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    }
    gate.coreOn = false;
    expect((await refusedWith(set(HANA(), "noor", "2019-06-30"))).code).toBe("HRMS_MODULE_OFF");
    expect(person("noor").lastWorkingDate).toBeNull();
    expect(world.auditLog).toEqual([]);
  });

  it("refuses an erased person, an active one, or one who has an exit day by now: 409, nothing written", async () => {
    const erased = await refusedWith(set(HANA(), "erin", "2009-12-31"));
    expect([erased.statusCode, erased.code]).toEqual([409, "HR_PERSON_ERASED"]);
    for (const id of ["asha", "ravi", "kay"]) {
      const refused = await refusedWith(set(HANA(), id, "2019-06-30"));
      expect([refused.statusCode, refused.code], id).toEqual([409, "HR_RETENTION_CHANGED"]);
    }
    expect(world.auditLog).toEqual([]);
  });

  it("re-checked under the lock: a day recorded (or a reactivation) committed first wins", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes("`User`")) person("noor").status = "ACTIVE";
      return queryRaw(strings, ...values);
    };
    expect((await refusedWith(set(HANA(), "noor", "2019-06-30"))).code).toBe("HR_RETENTION_CHANGED");
    expect(person("noor").lastWorkingDate).toBeNull();
  });

  it("the day: a real date, not after today, not before the join date (422 HR_RETENTION_INVALID, fixed messages)", async () => {
    for (const bad of ["2019-02-30", "30/06/2019", "", null, 20190630]) {
      expect((await refusedWith(set(HANA(), "noor", bad))).code, String(bad)).toBe("HR_RETENTION_INVALID");
    }
    const future = await refusedWith(set(HANA(), "noor", "2026-12-16"));
    expect([future.code, future.message]).toEqual(["HR_RETENTION_INVALID", "Choose a day on or before today."]);
    const beforeJoin = await refusedWith(set(HANA(), "noor", "2015-02-28"));
    expect([beforeJoin.code, beforeJoin.message]).toEqual(["HR_RETENTION_INVALID", "Choose a day on or after the join date."]);
    expect(await set(HANA(), "noor", "2026-12-15")).toEqual({ userId: "noor", lastWorkingDate: "2026-12-15" });
  });

  it("an unknown body key is refused (strict)", async () => {
    const refused = await refusedWith(run(() => exitDate.setHrFormerEmployeeExitDate(HANA(), "noor", { lastWorkingDate: "2019-06-30", userId: "hana" }, NOW)));
    expect(refused.code).toBe("HR_RETENTION_INVALID");
  });

  it("the subject never sees the row: it is out of their own Download my data history", () => {
    const where = JSON.stringify(hrSelfHistoryWhere({ userId: "noor", preJoinerIds: [], ownRowIds: {}, own: { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] } }));
    expect(where).toContain("hr.former_employee_exit_date_set");
  });

  it("final review fix: one rule for both places, hrOwnSubjectRows (the Audit log page and Download my data) hides it from the subject", () => {
    const own = JSON.stringify(hrOwnSubjectRows("noor", { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] }));
    expect(own).toContain('"action":"hr.former_employee_exit_date_set"');
    expect(own).toContain('"equals":"noor"');
    expect(exitDate.HR_FORMER_EXIT_DATE_AUDIT_ACTION).toBe(HR_FORMER_EMPLOYEE_EXIT_DATE_AUDIT_ACTION);
  });
});
