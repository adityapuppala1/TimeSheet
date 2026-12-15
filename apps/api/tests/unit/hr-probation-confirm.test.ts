/**
 * HRMS phase 5 (plan 5 Task 3; D5, D8, D13, D17): the 7.6 probation service's confirm, made race-free, and the
 * permission-based gate, against the in-memory tenant of tests/helpers/hr-change-world.ts through the REAL tenant
 * context (runInTenant).
 *
 *   - Who: SUPER_ADMIN and ADMIN by role (as today, C5), everyone else only through the hr:manage key (D5).
 *   - Confirm runs in ONE READ COMMITTED transaction: the subject's and the actor's User rows FOR UPDATE in one
 *     ascending statement, then the re-read, the already-confirmed check, the pending-extension check, the update
 *     and the audit row (D8, D13). The notices go after the commit.
 *   - The list gains `hrms` per row only with People (HR) core on (D17).
 *
 * The plan and the settings row are mocked (probation on, 3 months, 14 reminder days); the HRMS core switch is
 * mutable; the outcome notices and the list extras (Tasks 3 and 4's other halves) are spied. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true }));
/** What the world looked like when each notice ran: inside a transaction or not, and whether the confirm had landed. */
const seen = vi.hoisted(() => ({ inTx: false, world: null as null | { user: Array<Record<string, any>>; auditLog: unknown[] } }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({
    entitled: { core: true, documents: false, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: false, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    ...real,
    isHrmsModuleOn: vi.fn(async (module: string) => module === "core" && gate.coreOn),
    getHrmsStatus: vi.fn(async () => status())
  };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...real, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: true, probationMonths: 3, probationReminderDays: 14 })) };
});
const noticeLog = vi.hoisted(() => [] as Array<{ kind: string; args: unknown[]; inTx: boolean; confirmedAt: unknown; audits: number }>);
vi.mock("../../src/services/hr-probation/probation-notices.js", () => {
  const record = (kind: string) =>
    vi.fn(async (...args: unknown[]) => {
      const person = args[0] as { id: string };
      noticeLog.push({
        kind,
        args,
        inTx: seen.inTx,
        confirmedAt: seen.world?.user.find((u) => u.id === person.id)?.probationConfirmedAt ?? null,
        audits: seen.world?.auditLog.length ?? 0
      });
    });
  return { noticeProbationConfirmed: record("confirmed"), noticeProbationExtended: record("extended") };
});
vi.mock("../../src/services/hr-probation/review-summary.js", () => ({ hrProbationListExtras: vi.fn(async () => new Map()) }));

const svc = await import("../../src/services/probation.service.js");
const reviewSummary = await import("../../src/services/hr-probation/review-summary.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const DAY = (k: string) => new Date(`${k}T00:00:00Z`);
const NOW = new Date("2026-12-20T06:00:00Z");
const TODAY = todayKeyFor(NOW, null, serverTimezone);

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let raw: Array<{ sql: string; values: unknown[] }>;

const actor = (id: string, role: string, perms?: string[]) => ({ id, role, permissions: perms ?? permissionsOf(role) });
const HR = () => actor("hal", "HR");
const ADMIN = () => actor("ada", "ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const PERSON = { joinDate: null, probationEndDate: null, probationConfirmedAt: null, probationReminderFor: null, managerId: null, timezone: null, employeeCode: null, employmentType: null };

function extensionRequest(over: Record<string, unknown> = {}) {
  world.hrChangeRequest.push({
    id: `req-${world.hrChangeRequest.length}`,
    kind: "PROBATION_EXTEND",
    status: "PENDING",
    subjectUserId: "asha",
    makerId: "hal",
    field: "probationEndDate",
    pendingKey: null,
    createdAt: DAY("2026-12-18"),
    expiresAt: DAY("2027-01-15"),
    ...over
  });
}

const asha = () => world.user.find((u) => u.id === "asha")!;

beforeEach(() => {
  gate.coreOn = true;
  noticeLog.length = 0;
  vi.mocked(reviewSummary.hrProbationListExtras).mockClear();
  vi.mocked(reviewSummary.hrProbationListExtras).mockImplementation(async () => new Map());
  world = emptyHrWorld();
  seedHrRoles(world);
  // Asha joined on 1 Oct with 3 months: the probation ends on 31 Dec, DUE on 20 Dec.
  addHrUser(world, { id: "asha", role: "EMPLOYEE", ...PERSON, name: "Asha Test", joinDate: DAY("2026-10-01"), managerId: "mo" });
  addHrUser(world, { id: "mo", role: "MANAGER", ...PERSON, name: "Meera Test" });
  addHrUser(world, { id: "hal", role: "HR", ...PERSON, name: "Ravi Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", ...PERSON });
  addHrUser(world, { id: "ada", role: "ADMIN", ...PERSON });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", ...PERSON });
  ({ client, calls, raw } = hrWorldClient(world));
  const transaction = client.$transaction;
  client.$transaction = async (fn: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) =>
    transaction(async (tx: unknown) => {
      seen.inTx = true;
      try {
        return await fn(tx);
      } finally {
        seen.inTx = false;
      }
    }, ...rest);
  seen.world = world;
});

describe("confirm", () => {
  it("HR (hr:manage) confirms Asha Test: one update, hr.probation_confirmed, notices after the commit", async () => {
    const view = await run(() => svc.confirmProbation(HR(), "asha", "  Settled in well  ", NOW));
    expect(view).toMatchObject({ userId: "asha", name: "Asha Test", status: "CONFIRMED", confirmedAt: NOW.toISOString(), endDate: "2026-12-31" });
    expect(asha().probationConfirmedAt).toEqual(NOW);
    expect(calls.filter((c) => c === "user.updateMany")).toHaveLength(1);
    expect(calls).not.toContain("user.update");
    expect(world.auditLog).toHaveLength(1);
    expect(world.auditLog[0]).toMatchObject({ actorId: "hal", action: "hr.probation_confirmed", entity: "User", entityId: "asha", metadata: { note: "Settled in well" } });

    await vi.waitFor(() => expect(noticeLog).toHaveLength(1));
    expect(noticeLog[0]).toMatchObject({ kind: "confirmed", inTx: false, confirmedAt: NOW, audits: 1 });
    expect(noticeLog[0].args).toEqual([{ id: "asha", name: "Asha Test", managerId: "mo" }, todayKeyFor(NOW, null, serverTimezone)]);
  });

  it("an ADMIN confirms as today; a MANAGER and an EMPLOYEE get 403 PROBATION_FORBIDDEN; a role named HR without hr:manage is refused", async () => {
    for (const who of [actor("mo", "MANAGER"), actor("eve", "EMPLOYEE"), actor("hal", "HR", []), actor("ada", "admin")]) {
      const refused = await refusedWith(run(() => svc.confirmProbation(who, "asha", null, NOW)));
      expect(refused).toMatchObject({ statusCode: 403, code: "PROBATION_FORBIDDEN", message: "Only administrators and HR can manage probation." });
    }
    expect(asha().probationConfirmedAt).toBeNull();
    expect(world.auditLog).toHaveLength(0);
    expect(calls).not.toContain("$transaction");

    await run(() => svc.confirmProbation(ADMIN(), "asha", null, NOW));
    expect(asha().probationConfirmedAt).toEqual(NOW);
    expect(world.auditLog[0]).toMatchObject({ actorId: "ada", action: "hr.probation_confirmed", metadata: { note: null } });
  });

  it("a pending PROBATION_EXTEND about her makes confirm 409 PROBATION_EXTENSION_PENDING and writes nothing; an expired one does not block", async () => {
    extensionRequest();
    const refused = await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW)));
    expect(refused).toMatchObject({
      statusCode: 409,
      code: "PROBATION_EXTENSION_PENDING",
      message: "An extension is waiting for approval. Reject or cancel it in HR approvals before confirming."
    });
    expect(asha().probationConfirmedAt).toBeNull();
    expect(world.auditLog).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(noticeLog).toHaveLength(0);

    // Past its expiry (the sweep has not run yet), an EXPIRED one, a decided one, and another person's: none blocks.
    world.hrChangeRequest.length = 0;
    extensionRequest({ expiresAt: DAY("2026-12-19") });
    extensionRequest({ status: "EXPIRED" });
    extensionRequest({ status: "REJECTED" });
    extensionRequest({ subjectUserId: "eve" });
    extensionRequest({ kind: "PROFILE_SENSITIVE" });
    await run(() => svc.confirmProbation(HR(), "asha", null, NOW));
    expect(asha().probationConfirmedAt).toEqual(NOW);
  });

  it("confirm locks the subject and the actor FOR UPDATE in one ascending statement before reading the requests (D13)", async () => {
    await run(() => svc.confirmProbation(ADMIN(), "asha", null, NOW));
    const locks = raw.filter((r) => /FOR UPDATE/.test(r.sql));
    expect(locks).toHaveLength(1);
    expect(locks[0].sql).toMatch(/FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE/);
    expect(locks[0].values).toEqual(["ada", "asha"]);
    // The transaction opens with the lock; the person, the requests, the update and the audit row follow it.
    const tx = calls.slice(calls.indexOf("$transaction"));
    expect(tx[1]).toBe("$queryRaw");
    const at = (c: string) => tx.indexOf(c);
    expect(at("hrChangeRequest.findMany")).toBeGreaterThan(at("$queryRaw"));
    expect(at("user.updateMany")).toBeGreaterThan(at("hrChangeRequest.findMany"));
    expect(at("auditLog.create")).toBeGreaterThan(at("user.updateMany"));

    // The actor's id sorting after the subject's: the same one statement, still ascending.
    world.user.find((u) => u.id === "asha")!.probationConfirmedAt = null;
    raw.length = 0;
    await run(() => svc.confirmProbation(HR(), "asha", null, NOW));
    expect(raw.filter((r) => /FOR UPDATE/.test(r.sql)).map((r) => r.values)).toEqual([["asha", "hal"]]);
  });

  it("a second confirm is 409 PROBATION_ALREADY_CONFIRMED; lock contention is 409 HR_REQUEST_BUSY, never a 500", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async () => {
      throw Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1213", kind: "mysql" } } } });
    };
    const deadlock = await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW)));
    client.$queryRaw = queryRaw;
    expect(deadlock).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY", message: "Someone else is changing this person's probation. Try again." });

    const updateMany = client.user.updateMany;
    client.user.updateMany = async () => {
      throw Object.assign(new Error("Transaction already closed"), { code: "P2028" });
    };
    const timedOut = await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW)));
    client.user.updateMany = updateMany;
    expect(timedOut.code).toBe("HR_REQUEST_BUSY");
    expect(asha().probationConfirmedAt).toBeNull();
    expect(world.auditLog).toHaveLength(0);

    await run(() => svc.confirmProbation(HR(), "asha", null, NOW));
    const again = await refusedWith(run(() => svc.confirmProbation(actor("hana", "HR_ADMIN"), "asha", null, NOW)));
    expect(again).toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    expect(world.auditLog).toHaveLength(1);
  });

  it("the already-confirmed check reads the row under the lock: a confirm that landed while this one waited is a 409", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async (...args: unknown[]) => {
      // Another confirm committed just before this lock was granted.
      asha().probationConfirmedAt = DAY("2026-12-19");
      return queryRaw(...args);
    };
    const refused = await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW)));
    expect(refused).toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    expect(world.auditLog).toHaveLength(0);
  });

  it("still refuses your own probation (a super admin excepted) and an unknown person, before any lock", async () => {
    expect(await refusedWith(run(() => svc.confirmProbation(actor("hal", "HR"), "hal", null, NOW)))).toMatchObject({ statusCode: 403, code: "PROBATION_SELF_DECISION" });
    expect(await refusedWith(run(() => svc.confirmProbation(actor("hal", "HR"), "HAL", null, NOW)))).toMatchObject({ statusCode: 403, code: "PROBATION_SELF_DECISION" });
    // Task 6 review: judged on the loaded row's id too: the collation pads a trailing space, so "hal " finds Hal's own row.
    expect(await refusedWith(run(() => svc.confirmProbation(actor("hal", "HR"), "hal ", null, NOW)))).toMatchObject({ statusCode: 403, code: "PROBATION_SELF_DECISION" });
    // The direct extend (People (HR) core off: with it on, an extension is a request and the engine judges the maker).
    gate.coreOn = false;
    expect(await refusedWith(run(() => svc.extendProbation(actor("hal", "HR"), "hal  ", "2027-06-01", "More time", NOW)))).toMatchObject({ statusCode: 403, code: "PROBATION_SELF_DECISION" });
    gate.coreOn = true;
    expect(await refusedWith(run(() => svc.confirmProbation(HR(), "nobody", null, NOW)))).toMatchObject({ statusCode: 404 });
    expect(raw).toHaveLength(0);
  });

  it("a super admin confirms their own probation only with People (HR) off; with it on, nobody does (review SF2)", async () => {
    addHrUser(world, { id: "sam", role: "SUPER_ADMIN", ...PERSON, name: "Sam Test", joinDate: DAY("2026-10-01") });
    const sam = () => world.user.find((u) => u.id === "sam")!;
    const refused = await refusedWith(run(() => svc.confirmProbation(actor("sam", "SUPER_ADMIN"), "sam", null, NOW)));
    expect(refused).toMatchObject({ statusCode: 403, code: "PROBATION_SELF_DECISION", message: "You cannot confirm or extend your own probation. Ask another administrator." });
    expect(await refusedWith(run(() => svc.confirmProbation(actor("sam", "SUPER_ADMIN"), "SAM", null, NOW)))).toMatchObject({ code: "PROBATION_SELF_DECISION" });
    expect(sam().probationConfirmedAt).toBeNull();
    expect(raw).toHaveLength(0);

    gate.coreOn = false;
    await run(() => svc.confirmProbation(actor("sam", "SUPER_ADMIN"), "sam", null, NOW));
    expect(sam().probationConfirmedAt).toEqual(NOW);
  });

  it("with People (HR) core off a leftover pending extension blocks nothing and is not read (review NIT)", async () => {
    extensionRequest();
    gate.coreOn = false;
    await run(() => svc.confirmProbation(HR(), "asha", null, NOW));
    expect(asha().probationConfirmedAt).toEqual(NOW);
    expect(calls).not.toContain("hrChangeRequest.findMany");
    expect(world.auditLog).toHaveLength(1);
  });
});

describe("the gate", () => {
  it("assertProbationOn carries PROBATION_NOT_IN_PLAN and PROBATION_OFF with today's texts", async () => {
    const plan = await import("../../src/services/plan-limits.service.js");
    const settings = await import("../../src/services/attendance-settings.service.js");
    vi.mocked(plan.isPlanningCapabilityAllowed).mockResolvedValueOnce(false);
    expect(await refusedWith(run(() => svc.assertProbationOn()))).toMatchObject({
      statusCode: 403,
      code: "PROBATION_NOT_IN_PLAN",
      message: "Probation tracking is part of HR policies, which are not included in this plan."
    });
    vi.mocked(settings.getAttendanceSettings).mockResolvedValueOnce({ probationEnabled: false } as never);
    expect(await refusedWith(run(() => svc.assertProbationOn()))).toMatchObject({
      statusCode: 403,
      code: "PROBATION_OFF",
      message: "Probation tracking is off for this workspace. A super admin can enable it in Workspace Settings → Attendance & Leave."
    });
  });
});

describe("the list", () => {
  beforeEach(() => {
    // Ravi: ended 31 Oct, OVERDUE. Nia: joined 1 Dec, ON_PROBATION. Asha: DUE.
    addHrUser(world, { id: "ravi", role: "EMPLOYEE", ...PERSON, name: "Ravi Joiner", joinDate: DAY("2026-08-01") });
    addHrUser(world, { id: "nia", role: "EMPLOYEE", ...PERSON, name: "Nia Test", joinDate: DAY("2026-12-01") });
  });

  it("listProbation adds hrms only with People (HR) core on, from hrProbationListExtras, and keeps every other field and the sort", async () => {
    gate.coreOn = false;
    const off = await run(() => svc.listProbation(HR(), NOW));
    expect(reviewSummary.hrProbationListExtras).not.toHaveBeenCalled();
    expect(off.people.map((p) => p.userId)).toEqual(["ravi", "asha", "nia"]);
    expect(off.people.every((p) => p.hrms === null)).toBe(true);

    gate.coreOn = true;
    const ashaExtras = { pendingExtension: true, reviews: { submitted: 1, open: 1, overdue: 0, latest: { recommendation: "EXTEND" as const, rating: 3, final: false } } };
    vi.mocked(reviewSummary.hrProbationListExtras).mockResolvedValueOnce(new Map([["asha", ashaExtras]]));
    const on = await run(() => svc.listProbation(HR(), NOW));
    expect(reviewSummary.hrProbationListExtras).toHaveBeenCalledTimes(1);
    const [passedActor, people, today] = vi.mocked(reviewSummary.hrProbationListExtras).mock.calls[0];
    expect(passedActor).toEqual(HR());
    expect(today).toBe(TODAY);
    expect(people).toEqual([
      { userId: "ravi", joinDate: "2026-08-01", endDate: "2026-10-31", confirmed: false, settled: false },
      { userId: "asha", joinDate: "2026-10-01", endDate: "2026-12-31", confirmed: false, settled: false },
      { userId: "nia", joinDate: "2026-12-01", endDate: "2027-02-28", confirmed: false, settled: false }
    ]);
    expect(on.people.map((p) => [p.userId, p.hrms])).toEqual([
      ["ravi", { pendingExtension: false, reviews: null }],
      ["asha", ashaExtras],
      ["nia", { pendingExtension: false, reviews: null }]
    ]);
    const strip = (list: typeof on.people) => list.map(({ hrms: _hrms, ...rest }) => rest);
    expect(strip(on.people)).toEqual(strip(off.people));
    expect({ ...on, people: null }).toEqual({ ...off, people: null });
  });

  it("is refused to anyone who may not manage probation", async () => {
    expect(await refusedWith(run(() => svc.listProbation(actor("mo", "MANAGER"), NOW)))).toMatchObject({ statusCode: 403, code: "PROBATION_FORBIDDEN" });
  });
});
