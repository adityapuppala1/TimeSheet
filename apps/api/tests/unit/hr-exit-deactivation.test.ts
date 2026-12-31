/**
 * HRMS phase 6 (plan 6 D8, D9, D14; spec C11): the daily exit worker's per-org run,
 * services/hr-offboarding/exit-deactivation.ts#runHrExitDeactivation.
 *
 *   - An ACCEPTED exit whose last working day has passed (before the server's today) is completed: the person goes
 *     INACTIVE, the exit COMPLETED, audits hr.exit_completed and user.deactivated (SYSTEM, "hr-exit-worker"), and only
 *     AFTER the commit their access is revoked and the notices go.
 *   - Never from a bare User.lastWorkingDate (C11); never the only active super admin (blocked once, told once); with the
 *     offboarding switch off or the plan downgraded it still happens (D1).
 *   - Exactly once: the row locks (User, then HrExit) and the status re-check; a rescind or an LWD_CHANGE that committed
 *     first wins.
 *   - The checklist reconcile (D9): a missed start is started, a withdrawn exit's open run is cancelled.
 *
 * Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInTenant } from "../helpers/tenant-context.js";
import { addHrUser, emptyHrWorld, hrWorldClient, seedHrRoles, roleId, type HrChangeWorld, type HrWorldClient } from "../helpers/hr-change-world.js";

const hooks = vi.hoisted(() => ({ events: [] as string[] }));

const ensureExitChecklist = vi.hoisted(() => vi.fn(async (_exitId: string) => undefined));
const cancelExitChecklist = vi.hoisted(() => vi.fn(async (_exitId: string) => undefined));
vi.mock("../../src/services/hr-offboarding/exit-checklist.js", () => ({ ensureExitChecklist, cancelExitChecklist }));
const claimJobPeriod = vi.fn(async (_job: string, _period: string) => true);
vi.mock("../../src/services/job-claim.service.js", () => ({ claimJobPeriod: (job: string, period: string) => claimJobPeriod(job, period), runOncePerTick: vi.fn() }));
const noticeHrExit = vi.hoisted(() =>
  vi.fn(async (event: string, exitId: string, _actorId: string | null) => {
    hooks.events.push(`notice:${event}:${exitId}`);
  })
);
vi.mock("../../src/services/hr-offboarding/exit-notices.js", () => ({ noticeHrExit }));
const syncSeatsAfterChange = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncSeatsAfterChange
}));
// D1: the worker never reads the switches. They are OFF here, and every test still completes exits.
const isHrmsModuleOn = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isHrmsModuleOn
}));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getEffectiveSeatLimit: vi.fn().mockResolvedValue(100),
  isPlanningCapabilityAllowed: vi.fn().mockResolvedValue(false),
  isHrmsCapabilityAllowed: vi.fn().mockResolvedValue(false)
}));
vi.mock("../../src/services/user-access.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/user-access.service.js")>();
  return {
    ...real,
    revokeUserAccess: vi.fn(async (userId: string, cause: Parameters<typeof real.revokeUserAccess>[1]) => {
      hooks.events.push(`revoke:${userId}:${cause}`);
      await real.revokeUserAccess(userId, cause);
    })
  };
});

const { runHrExitDeactivation } = await import("../../src/services/hr-offboarding/exit-deactivation.js");
const { hrExitReconcileDue, runHrExitForOrg } = await import("../../src/workers/hr-exit.worker.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

type Row = Record<string, any>;
type ExitWorld = HrChangeWorld & { session: Row[]; calendarFeedToken: Row[]; deviceKey: Row[]; passwordResetToken: Row[]; approvalDelegation: Row[]; mcpCredential: Row[] };

const DAY_MS = 86_400_000;
const NOW = new Date("2027-01-15T12:00:00Z");
const TODAY = todayKeyFor(NOW, null, serverTimezone);
const day = (offset: number) => new Date(new Date(`${TODAY}T00:00:00Z`).getTime() + offset * DAY_MS);
const ACCEPTED_AT = new Date(day(-40).getTime() + 10 * 3_600_000);

let world: ExitWorld;
let handle: HrWorldClient;

function exitWorld(): ExitWorld {
  const w = Object.assign(emptyHrWorld(), {
    session: [] as Row[],
    calendarFeedToken: [] as Row[],
    deviceKey: [] as Row[],
    passwordResetToken: [] as Row[],
    approvalDelegation: [] as Row[],
    mcpCredential: [] as Row[]
  }) as ExitWorld;
  seedHrRoles(w);
  addHrUser(w, { id: "founder", role: "SUPER_ADMIN", name: "Kiran Test" });
  addHrUser(w, { id: "asha", role: "EMPLOYEE", name: "Asha Test", lastWorkingDate: day(-1), managerId: "ravi" });
  addHrUser(w, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(w, { id: "meera", role: "EMPLOYEE", name: "Meera Test" });
  w.session.push({ id: "s-asha", userId: "asha", revokedAt: null });
  return w;
}

function addExit(over: Row): Row {
  const row: Row = {
    id: `exit-${over.userId}`,
    type: "RESIGNATION",
    status: "ACCEPTED",
    openKey: over.status && over.status !== "ACCEPTED" && over.status !== "SUBMITTED" ? null : `exit:${over.userId}`,
    submittedOn: day(-60),
    submittedById: over.userId,
    recordedById: null,
    noticeDays: 30,
    policyLastDay: day(-30),
    proposedLastDay: day(-1),
    lastWorkingDate: day(-1),
    managerAcceptedAt: null,
    managerAcceptedById: null,
    acceptedAt: ACCEPTED_AT,
    acceptedById: "founder",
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
    createdAt: day(-60),
    updatedAt: day(-40),
    ...over
  };
  world.hrExit.push(row);
  return row;
}

/** An OFFBOARDING run for `userId` (the reconcile reads kind, subject, status and createdAt). */
function addRun(userId: string, over: Row = {}): Row {
  const row: Row = {
    id: `run-${userId}-${world.hrChecklistRun.length}`,
    templateId: "tpl-exit",
    templateVersion: 1,
    templateName: "Standard exit",
    kind: "OFFBOARDING",
    subjectUserId: userId,
    preJoinerId: null,
    anchorDate: day(-1),
    status: "OPEN",
    openKey: null,
    startedById: "founder",
    cancelledById: null,
    cancelReason: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: new Date(ACCEPTED_AT.getTime() + 60_000),
    updatedAt: new Date(ACCEPTED_AT.getTime() + 60_000),
    ...over
  };
  world.hrChecklistRun.push(row);
  return row;
}

const user = (id: string) => world.user.find((u) => u.id === id)!;
const exitOf = (id: string) => world.hrExit.find((e) => e.id === id)!;
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);
const run = (now: Date = NOW) => runInTenant(handle.client as never, () => runHrExitDeactivation(now));

beforeEach(() => {
  world = exitWorld();
  handle = hrWorldClient(world);
  // The commit, as an event: access is revoked and notices go only after it.
  const transaction = handle.client.$transaction;
  handle.client.$transaction = async (fn: never, ...rest: unknown[]) => {
    const out = await transaction(fn, ...rest);
    hooks.events.push("commit");
    return out;
  };
  hooks.events = [];
  ensureExitChecklist.mockClear();
  cancelExitChecklist.mockClear();
  noticeHrExit.mockClear();
  syncSeatsAfterChange.mockClear();
  isHrmsModuleOn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runHrExitDeactivation", () => {
  it("Asha's exit ACCEPTED with yesterday as the last day: INACTIVE, exit COMPLETED, hr.exit_completed and user.deactivated, access revoked after the commit", async () => {
    addExit({ userId: "asha" });
    addRun("asha");
    const counts = await run();

    expect(counts).toEqual({ completed: 1, blocked: 0, checklistsStarted: 0, checklistsCancelled: 0 });
    expect(user("asha").status).toBe("INACTIVE");
    expect(exitOf("exit-asha")).toMatchObject({ status: "COMPLETED", completedAt: expect.any(Date), openKey: null });
    expect(audits("hr.exit_completed")).toEqual([
      expect.objectContaining({ actorId: undefined, entity: "HrExit", entityId: "exit-asha", metadata: { exitId: "exit-asha" }, actorType: "SYSTEM", actorLabel: "hr-exit-worker" })
    ]);
    expect(audits("user.deactivated")).toEqual([
      expect.objectContaining({ actorId: undefined, entity: "User", entityId: "asha", metadata: { cause: "exit" }, actorType: "SYSTEM", actorLabel: "hr-exit-worker" })
    ]);
    // Never a name in an audit row.
    expect(JSON.stringify(world.auditLog)).not.toContain("Asha Test");
    // The commit first, then the revocation (her session is gone), then the manager's notice; seats once.
    expect(hooks.events).toEqual(["commit", "revoke:asha:exit", "notice:completed:exit-asha"]);
    expect(world.session[0].revokedAt).toBeInstanceOf(Date);
    expect(noticeHrExit).toHaveBeenCalledWith("completed", "exit-asha", null);
    expect(syncSeatsAfterChange).toHaveBeenCalledTimes(1);
  });

  it("a last day of today is not touched; a SUBMITTED or WITHDRAWN exit is never touched", async () => {
    addExit({ userId: "asha", lastWorkingDate: day(0) });
    addExit({ userId: "ravi", status: "SUBMITTED", acceptedAt: null, lastWorkingDate: null, proposedLastDay: day(-3) });
    addExit({ userId: "meera", status: "WITHDRAWN", lastWorkingDate: day(-5), withdrawnAt: day(-20) });
    const counts = await run();

    expect(counts.completed).toBe(0);
    expect(world.user.filter((u) => u.status !== "ACTIVE")).toEqual([]);
    expect(world.hrExit.map((e) => e.status)).toEqual(["ACCEPTED", "SUBMITTED", "WITHDRAWN"]);
    expect(world.auditLog).toEqual([]);
    expect(hooks.events.filter((e) => !e.startsWith("commit"))).toEqual([]);
    expect(syncSeatsAfterChange).not.toHaveBeenCalled();

    // The next server day, the same exit falls due.
    expect((await run(new Date(NOW.getTime() + DAY_MS))).completed).toBe(1);
    expect(user("asha").status).toBe("INACTIVE");
  });

  it("a bare User.lastWorkingDate in the past with no HrExit deactivates nobody (C11)", async () => {
    user("meera").lastWorkingDate = day(-30);
    expect(await run()).toEqual({ completed: 0, blocked: 0, checklistsStarted: 0, checklistsCancelled: 0 });
    expect(world.user.every((u) => u.status === "ACTIVE")).toBe(true);
    expect(world.auditLog).toEqual([]);
  });

  it("the only active super admin is not deactivated: deactivationBlockedAt once, one blocked notice, ACTIVE", async () => {
    addExit({ userId: "founder" });
    const first = await run();
    expect(first).toMatchObject({ completed: 0, blocked: 1 });
    expect(user("founder").status).toBe("ACTIVE");
    expect(exitOf("exit-founder")).toMatchObject({ status: "ACCEPTED", deactivationBlockedAt: expect.any(Date), openKey: "exit:founder" });
    expect(audits("hr.exit_deactivation_blocked")).toEqual([
      expect.objectContaining({ entity: "HrExit", entityId: "exit-founder", metadata: { exitId: "exit-founder" }, actorType: "SYSTEM" })
    ]);
    expect(noticeHrExit.mock.calls).toEqual([["deactivation_blocked", "exit-founder", null]]);
    const blockedAt = exitOf("exit-founder").deactivationBlockedAt;

    // The next day: still blocked, but no second notice or audit row, and the first time stays.
    const second = await run(new Date(NOW.getTime() + DAY_MS));
    expect(second).toMatchObject({ completed: 0, blocked: 0 });
    expect(exitOf("exit-founder").deactivationBlockedAt).toEqual(blockedAt);
    expect(audits("hr.exit_deactivation_blocked")).toHaveLength(1);
    expect(noticeHrExit).toHaveBeenCalledTimes(1);
    expect(hooks.events.some((e) => e.startsWith("revoke:"))).toBe(false);

    // A super admin held through a UserRole row counts as one; once Ravi holds it, the founder is completed.
    world.userRole.push({ id: "ur-ravi-SA", userId: "ravi", roleId: roleId("SUPER_ADMIN") });
    expect((await run(new Date(NOW.getTime() + 2 * DAY_MS))).completed).toBe(1);
    expect(user("founder").status).toBe("INACTIVE");
  });

  it("a super admin among others, or a deactivated one, is completed (the guard counts ACTIVE holders only)", async () => {
    addHrUser(world, { id: "hana", role: "EMPLOYEE", held: ["SUPER_ADMIN"], status: "ACTIVE" });
    addExit({ userId: "hana" });
    expect((await run()).completed).toBe(1);
    expect(user("hana").status).toBe("INACTIVE");
  });

  it("offboarding switched off or the plan downgraded: an accepted exit is still completed (D1)", async () => {
    addExit({ userId: "asha" });
    expect((await run()).completed).toBe(1);
    expect(user("asha").status).toBe("INACTIVE");
    // It never even asks.
    expect(isHrmsModuleOn).not.toHaveBeenCalled();
  });

  it("an already INACTIVE or deleted person: the exit completes, with no second user.deactivated", async () => {
    user("asha").status = "INACTIVE";
    user("meera").deletedAt = day(-3);
    user("meera").status = "INACTIVE";
    addExit({ userId: "asha" });
    addExit({ userId: "meera" });
    expect((await run()).completed).toBe(2);
    expect(world.hrExit.map((e) => e.status)).toEqual(["COMPLETED", "COMPLETED"]);
    expect(audits("hr.exit_completed")).toHaveLength(2);
    expect(audits("user.deactivated")).toEqual([]);
    // Revocation is idempotent and runs anyway.
    expect(hooks.events.filter((e) => e.startsWith("revoke:"))).toEqual(["revoke:asha:exit", "revoke:meera:exit"]);
  });

  it("a rescind or an LWD_CHANGE that committed first wins (the re-check under the lock)", async () => {
    addExit({ userId: "asha" });
    addExit({ userId: "meera" });
    // While the run waits for each person's User row, Asha's exit is rescinded and Meera's last day moves out.
    const queryRaw = handle.client.$queryRaw;
    handle.client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes("`User`")) {
        if (values.includes("asha")) Object.assign(exitOf("exit-asha"), { status: "WITHDRAWN", openKey: null, withdrawnAt: new Date() });
        if (values.includes("meera")) exitOf("exit-meera").lastWorkingDate = day(5);
      }
      return queryRaw(strings, ...values);
    };
    expect(await run()).toMatchObject({ completed: 0, blocked: 0 });
    expect(user("asha").status).toBe("ACTIVE");
    expect(user("meera").status).toBe("ACTIVE");
    expect(exitOf("exit-asha").status).toBe("WITHDRAWN");
    expect(exitOf("exit-meera").status).toBe("ACCEPTED");
    expect(world.auditLog).toEqual([]);
    expect(hooks.events.some((e) => e.startsWith("revoke:") || e.startsWith("notice:completed"))).toBe(false);
  });

  it("two runs at once, or the same day twice: one deactivation", async () => {
    addExit({ userId: "asha" });
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.completed + b.completed).toBe(1);
    expect((await run()).completed).toBe(0);
    expect(audits("hr.exit_completed")).toHaveLength(1);
    expect(audits("user.deactivated")).toHaveLength(1);
    expect(hooks.events.filter((e) => e.startsWith("revoke:"))).toEqual(["revoke:asha:exit"]);
    expect(noticeHrExit).toHaveBeenCalledTimes(1);
  });

  it("the reconcile starts a checklist for an accepted exit with none since acceptance and cancels a withdrawn exit's open run", async () => {
    // Asha: accepted, last day ahead, no run at all -> started.
    addExit({ userId: "asha", lastWorkingDate: day(10) });
    // Ravi: accepted, a run since acceptance -> nothing (even one HR cancelled: never restarted, D9).
    addExit({ userId: "ravi", lastWorkingDate: day(10) });
    addRun("ravi", { status: "CANCELLED", cancelledAt: new Date() });
    // Meera: accepted, only an OLD run from before this acceptance -> started.
    addExit({ userId: "meera", lastWorkingDate: day(10) });
    addRun("meera", { status: "COMPLETED", createdAt: new Date(ACCEPTED_AT.getTime() - DAY_MS) });
    // Kiran: a withdrawn exit with an OPEN run -> cancelled.
    addHrUser(world, { id: "kiran", role: "EMPLOYEE" });
    addExit({ userId: "kiran", status: "WITHDRAWN", withdrawnAt: new Date(), lastWorkingDate: day(10) });
    addRun("kiran");
    // Hana: a COMPLETED exit's open run stays (tasks after the last day), and so does Lata's run under a newer accepted
    // exit whose older exit was withdrawn.
    addHrUser(world, { id: "hana", role: "EMPLOYEE", status: "INACTIVE" });
    addExit({ userId: "hana", status: "COMPLETED", completedAt: day(-3), lastWorkingDate: day(-4) });
    addRun("hana");
    addHrUser(world, { id: "lata", role: "EMPLOYEE" });
    addExit({ id: "exit-lata-old", userId: "lata", status: "WITHDRAWN", createdAt: day(-90), lastWorkingDate: day(-50) });
    addExit({ id: "exit-lata-new", userId: "lata", lastWorkingDate: day(10), createdAt: day(-50) });
    addRun("lata");

    const counts = await run();
    expect(counts).toEqual({ completed: 0, blocked: 0, checklistsStarted: 2, checklistsCancelled: 1 });
    expect(ensureExitChecklist.mock.calls.map((c) => c[0]).sort()).toEqual(["exit-asha", "exit-meera"]);
    expect(cancelExitChecklist.mock.calls).toEqual([["exit-kiran"]]);
  });

  it("the reconcile pages by id: 600 accepted exits that have a run never hide one that has none (review NIT)", async () => {
    for (let i = 0; i < 600; i += 1) {
      const id = `a${String(i).padStart(3, "0")}`;
      addExit({ id: `exit-${id}`, userId: id, lastWorkingDate: day(10) });
      addRun(id);
    }
    // Its id sorts after all of them: a single "first 500" read would never reach it.
    addExit({ id: "exit-zz", userId: "zz", lastWorkingDate: day(10) });
    // Likewise a withdrawn exit's open run behind 600 runs of accepted exits.
    addExit({ id: "exit-zy", userId: "zy", status: "WITHDRAWN", withdrawnAt: new Date(), lastWorkingDate: day(10) });
    addRun("zy", { id: "run-zz-open" });
    const counts = await run();
    expect(counts).toMatchObject({ checklistsStarted: 1, checklistsCancelled: 1 });
    expect(ensureExitChecklist.mock.calls).toEqual([["exit-zz"]]);
    expect(cancelExitChecklist.mock.calls).toEqual([["exit-zy"]]);
  });

  it("at most 500 per org per run; one failing exit is logged by id and code and the rest continue", async () => {
    // 500 transactions: no per-transaction snapshot here (the rollback is pinned below and elsewhere), or this takes seconds.
    handle.client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(handle.client);
    for (let i = 0; i < 502; i += 1) {
      const id = `p${String(i).padStart(3, "0")}`;
      addHrUser(world, { id, role: "EMPLOYEE", name: `Person ${id} Test` });
      addExit({ id: `exit-${id}`, userId: id, lastWorkingDate: day(-1 - (i % 3)) });
    }
    const first = await run();
    expect(first.completed).toBe(500);
    expect(world.hrExit.filter((e) => e.status === "ACCEPTED")).toHaveLength(2);
    // The rest the next run (the same day: the worker claims once a day, a manual re-run picks them up).
    expect((await run()).completed).toBe(2);
    expect(syncSeatsAfterChange).toHaveBeenCalledTimes(2);

    // One person's write fails: logged by exit id and code, never a name or a message; the others complete.
    world = exitWorld();
    handle = hrWorldClient(world);
    addExit({ userId: "asha" });
    addExit({ userId: "meera" });
    const update = handle.client.user.update;
    handle.client.user.update = async (args: { where: { id: string } }) => {
      if (args.where.id === "asha") throw Object.assign(new Error("Deadlock found for Asha Test"), { code: "P2034" });
      return update(args);
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await run()).completed).toBe(1);
    expect(user("meera").status).toBe("INACTIVE");
    expect(user("asha").status).toBe("ACTIVE");
    expect(exitOf("exit-asha").status).toBe("ACCEPTED");
    expect(audits("hr.exit_completed").map((a) => a.entityId)).toEqual(["exit-meera"]);
    const lines = errors.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("exit-asha") && l.includes("P2034"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/Asha Test|Deadlock/);
  });

  it("the locks: the subject's User FOR UPDATE, then the HrExit row (D14)", async () => {
    addExit({ userId: "asha" });
    await run();
    const locks = handle.raw.filter((s) => /FOR UPDATE/.test(s.sql));
    expect(locks.map((s) => ({ sql: s.sql, values: s.values }))).toEqual([
      { sql: "SELECT id FROM `User` WHERE id = ? FOR UPDATE", values: ["asha"] },
      { sql: "SELECT id FROM `HrExit` WHERE id = ? FOR UPDATE", values: ["exit-asha"] }
    ]);
  });
});

describe("the end of the last working day is the person's own midnight (gap fix C1)", () => {
  // Server zone in tests: Asia/Kolkata (UTC+5:30, no DST). NOW is 12:00 UTC on TODAY.
  const at = (iso: string) => new Date(iso);
  const dayKey = (k: string) => new Date(`${k}T00:00:00Z`);

  it("a positive offset far ahead of the server (UTC+14): the last day ends at their midnight, before the server's", async () => {
    // 12:00 UTC on 15 Jan is 02:00 on 16 Jan in Kiritimati: the 15th is over there, not yet in Kolkata.
    user("asha").timezone = "Pacific/Kiritimati";
    addExit({ userId: "asha", lastWorkingDate: dayKey(TODAY) });
    expect((await run(at(`${TODAY}T09:59:00Z`))).completed).toBe(0);
    expect(user("asha").status).toBe("ACTIVE");
    expect((await run(at(`${TODAY}T10:00:00Z`))).completed).toBe(1);
    expect(user("asha").status).toBe("INACTIVE");
  });

  it("a negative offset (UTC-11): not deactivated while their last day is still running, then deactivated at their midnight", async () => {
    // Last day 14 Jan. At 05:00 UTC on the 15th Kolkata is on the 15th (the old rule fired) but Pago Pago is still on the 14th.
    user("asha").timezone = "Pacific/Pago_Pago";
    addExit({ userId: "asha", lastWorkingDate: day(-1) });
    expect((await run(at(`${TODAY}T05:00:00Z`))).completed).toBe(0);
    expect((await run(at(`${TODAY}T10:59:00Z`))).completed).toBe(0);
    expect(user("asha").status).toBe("ACTIVE");
    expect(exitOf("exit-asha").status).toBe("ACCEPTED");
    expect(world.auditLog).toEqual([]);
    expect((await run(at(`${TODAY}T11:00:00Z`))).completed).toBe(1);
    expect(user("asha").status).toBe("INACTIVE");
  });

  it("a DST-free zone with a half-hour offset (Asia/Kolkata set on the person): the minute after their midnight", async () => {
    user("asha").timezone = "Asia/Kolkata";
    addExit({ userId: "asha", lastWorkingDate: day(-1) });
    const midnight = new Date(`${TODAY}T00:00:00+05:30`);
    expect((await run(new Date(midnight.getTime() - 60_000))).completed).toBe(0);
    expect((await run(midnight)).completed).toBe(1);
  });

  it("a zone with daylight saving (America/New_York in summer, UTC-4)", async () => {
    user("asha").timezone = "America/New_York";
    addExit({ userId: "asha", lastWorkingDate: dayKey("2027-07-01") });
    expect((await run(at("2027-07-02T03:59:00Z"))).completed).toBe(0);
    expect((await run(at("2027-07-02T04:00:00Z"))).completed).toBe(1);
  });

  it("no zone, or one that is not a real zone: the workspace zone decides (the server's day, as before)", async () => {
    user("asha").timezone = "Mars/Olympus_Mons";
    addExit({ userId: "asha", lastWorkingDate: day(-1) });
    addExit({ userId: "meera", lastWorkingDate: dayKey(TODAY) });
    // 18:29 UTC on the 14th is 23:59 in Kolkata: nobody's day is over.
    const kolkataMidnight = new Date(`${TODAY}T00:00:00+05:30`);
    expect((await run(new Date(kolkataMidnight.getTime() - 60_000))).completed).toBe(0);
    expect((await run(kolkataMidnight)).completed).toBe(1);
    expect(user("asha").status).toBe("INACTIVE");
    expect(user("meera").status).toBe("ACTIVE");
  });

  it("the zone is read again under the lock: a person whose zone moved west meanwhile waits for their new midnight", async () => {
    user("asha").timezone = "Pacific/Kiritimati";
    addExit({ userId: "asha", lastWorkingDate: dayKey(TODAY) });
    const queryRaw = handle.client.$queryRaw;
    handle.client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes("`User`") && values.includes("asha")) user("asha").timezone = "Pacific/Pago_Pago";
      return queryRaw(strings, ...values);
    };
    expect((await run(at(`${TODAY}T12:00:00Z`))).completed).toBe(0);
    expect(user("asha").status).toBe("ACTIVE");
    expect(world.auditLog).toEqual([]);
  });
});

describe("the worker's per-org run", () => {
  it("runHrExitForOrg runs the deactivation and logs the org slug and counts only", async () => {
    addExit({ userId: "asha" });
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await runInTenant(handle.client as never, () => runHrExitForOrg(NOW));
    expect(user("asha").status).toBe("INACTIVE");
    const lines = info.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([expect.stringContaining("test-org")]);
    expect(lines[0]).toContain("1 completed");
    expect(lines.join("\n")).not.toMatch(/asha|Asha/);
  });

  it("runs every hour for the deactivation; the checklist reconcile on the first tick of the server's day that runs (a missed 00:30 is made up at 01:30)", async () => {
    addExit({ userId: "asha", lastWorkingDate: day(10) });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const claimed = new Set<string>();
    claimJobPeriod.mockImplementation(async (job: string, period: string) => !claimed.has(`${job}|${period}`) && Boolean(claimed.add(`${job}|${period}`)));
    // 00:30 was missed (the box was down): 01:30 in Kolkata is the day's first tick, so it reconciles.
    const first = new Date(`${TODAY}T01:30:00+05:30`);
    const due = await hrExitReconcileDue(first);
    expect(due).toBe(true);
    expect(claimJobPeriod).toHaveBeenCalledWith("hr-exit:reconcile", TODAY);
    await runInTenant(handle.client as never, () => runHrExitForOrg(first, { reconcile: due }));
    expect(ensureExitChecklist.mock.calls).toEqual([["exit-asha"]]);
    // Later ticks that day: deactivation only.
    ensureExitChecklist.mockClear();
    const later = new Date(`${TODAY}T05:30:00+05:30`);
    expect(await hrExitReconcileDue(later)).toBe(false);
    await runInTenant(handle.client as never, () => runHrExitForOrg(later, { reconcile: false }));
    expect(ensureExitChecklist).not.toHaveBeenCalled();
    // The claim table unreachable: no reconcile this tick (the next tick tries again), never a throw.
    claimJobPeriod.mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await hrExitReconcileDue(new Date(`${TODAY}T23:30:00+05:30`))).toBe(false);
  });

});
