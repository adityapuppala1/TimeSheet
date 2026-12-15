/**
 * HRMS phase 4a, Task 5: re-dating and the manager follow ("subject sync", plan 4a D8, D11, D12) and the
 * digest's reconcile (services/hr-checklists/checklist-sync.ts) against the in-memory tenant of
 * tests/helpers/hr-change-world.ts, through the REAL tenant context (runInTenant).
 *
 * The sync runs AFTER the write that moved the anchor or the manager committed (the user PATCH, the CSV
 * import), so each test changes the person in the world first, then syncs. The HRMS status is mocked with
 * mutable switches; the in-app notice goes through the REAL notify.service with dispatchInAppToMany
 * wrapped in a spy, and the mailer is mocked (the dev box sends real mail). "Today" is pinned to
 * 2026-12-15. Invented names and ids only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRun, day } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ onboardingOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: true, onboarding: gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module !== "onboarding" || !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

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

const sync = await import("../../src/services/hr-checklists/checklist-sync.js");
const tasks = await import("../../src/services/hr-checklists/task.service.js");

const ORG = "org-1";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let logged: string[];

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const HR = () => ({ id: "hal", role: "HR", permissions: permissionsOf("HR"), ip: "10.0.0.9" });

/** Let background work (runInBackground) finish. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

const audits = (prefix = "hr.checklist_") => world.auditLog.filter((a) => String(a.action).startsWith(prefix));
const taskRow = (id: string) => world.hrChecklistTask.find((t) => t.id === id)!;
const runRow = (id: string) => world.hrChecklistRun.find((r) => r.id === id)!;
const user = (id: string) => world.user.find((u) => u.id === id)!;
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const snapshot = () => JSON.stringify({ runs: world.hrChecklistRun, tasks: world.hrChecklistTask, audit: world.auditLog });

/**
 * Asha's joining run, started when her join date was 2026-12-05 (Review Focus 1):
 *   [0] HR's welcome (TODO, -3), [1] IT's laptop (DONE, -2), [2] her PAN card (SKIPPED, 0),
 *   [3] her manager's check-in (BLOCKED, +5), [4] Finance's payroll task HR re-dated by hand (TODO, stored offset +10).
 */
function ashaRun(anchorDate = "2026-12-05") {
  return addRun(world, {
    subjectUserId: "asha",
    anchorDate,
    tasks: [
      { ownerRole: "HR", assigneeId: "hal", offsetDays: -3, dueDate: "2026-12-02" },
      { ownerRole: "IT", assigneeId: "itty", offsetDays: -2, dueDate: "2026-12-03", status: "DONE", doneById: "itty", doneAt: new Date("2026-12-03T10:00:00Z") },
      { ownerRole: "EMPLOYEE", assigneeId: "asha", offsetDays: 0, dueDate: "2026-12-05", status: "SKIPPED", note: "Test not needed" },
      { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-10", status: "BLOCKED", note: "Test waiting" },
      { ownerRole: "FINANCE", assigneeId: "fin", assigneeSource: "MANUAL", offsetDays: 10, dueDate: "2026-12-15" }
    ]
  });
}

/** Asha's manager tasks for the follow (Review Focus 2): AUTO open, MANUAL open, AUTO done, AUTO blocked, and an IT task. */
function managerRun() {
  return addRun(world, {
    subjectUserId: "asha",
    anchorDate: "2026-12-19",
    tasks: [
      { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-24" },
      { ownerRole: "MANAGER", assigneeId: "hal", assigneeSource: "MANUAL", offsetDays: 30, dueDate: "2027-01-18" },
      { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 0, dueDate: "2026-12-19", status: "DONE", doneById: "ravi" },
      { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 10, dueDate: "2026-12-29", status: "BLOCKED", note: "Test waiting" },
      { ownerRole: "IT", assigneeId: "itty", offsetDays: -2, dueDate: "2026-12-17" }
    ]
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", joinDate: day("2026-12-05"), managerId: "ravi" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "mona", role: "MANAGER", name: "Mona Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "itty", role: "EMPLOYEE", name: "Itty Test" });
  addHrUser(world, { id: "fin", role: "EMPLOYEE", name: "Fin Test" });
  addHrUser(world, { id: "bea", role: "EMPLOYEE", name: "Bea Test", joinDate: day("2026-12-20"), managerId: "ravi" });
  addHrUser(world, { id: "carl", role: "EMPLOYEE", name: "Carl Test", joinDate: day("2026-12-21"), managerId: "mona" });
  addHrUser(world, { id: "gone", role: "MANAGER", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "MANAGER", name: "Bot Test", isAgent: true });
  const built = hrWorldClient(world);
  client = built.client;
  raw = built.raw;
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
  gate.onboardingOn = true;
  notices.calls = [];
  notices.inTx = false;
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

describe("re-dating (D8, Review Focus 1)", () => {
  it("a join date moved 14 days later moves TODO and BLOCKED tasks 14 days; DONE and SKIPPED keep their dates; one audit row with a count, no dates (Review Focus 1)", async () => {
    const { runId, taskIds } = ashaRun();
    user("asha").joinDate = day("2026-12-19");

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));

    expect(counts).toEqual({ runs: 1, redated: 3, reassigned: 0 });
    expect(dayOf(runRow(runId).anchorDate)).toBe("2026-12-19");
    expect(taskIds.map((id) => dayOf(taskRow(id).dueDate))).toEqual(["2026-12-16", "2026-12-03", "2026-12-05", "2026-12-24", "2026-12-29"]);
    // Statuses, notes and owners are untouched.
    expect(taskIds.map((id) => taskRow(id).status)).toEqual(["TODO", "DONE", "SKIPPED", "BLOCKED", "TODO"]);
    expect(taskRow(taskIds[4])).toMatchObject({ assigneeId: "fin", assigneeSource: "MANUAL", offsetDays: 10 });
    const rows = audits();
    expect(rows).toHaveLength(1);
    expect(rows[0].actorId ?? null).toBeNull();
    expect(rows[0]).toMatchObject({
      actorType: "SYSTEM",
      actorLabel: "hr-checklist-sync",
      action: "hr.checklist_redated",
      entity: "HrChecklistRun",
      entityId: runId,
      metadata: { runId, tasks: 3 }
    });
    expect(JSON.stringify(rows.map((r) => [r.metadata, r.actorLabel, r.ipAddress]))).not.toMatch(/2026-12|Asha Test|Test waiting/);
    // A re-date is no new owner: no notice.
    await settle();
    expect(notices.calls).toEqual([]);
  });

  it("a task HR re-dated by hand keeps its shift relative to the new join date", async () => {
    const { taskIds } = addRun(world, {
      subjectUserId: "asha",
      anchorDate: "2026-12-05",
      tasks: [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 5, dueDate: "2026-12-10" }]
    });
    // HR moves the task by hand to 2026-12-20: 15 days after the join date (stored as offset 15).
    await run(() => tasks.editHrChecklistTask(HR(), taskIds[0], { dueDate: "2026-12-20" }));
    expect(taskRow(taskIds[0])).toMatchObject({ offsetDays: 15 });

    user("asha").joinDate = day("2026-12-19");
    await run(() => sync.syncHrChecklistSubject("asha"));

    // Still 15 days after the (new) join date.
    expect(dayOf(taskRow(taskIds[0]).dueDate)).toBe("2027-01-03");
    expect(taskRow(taskIds[0]).offsetDays).toBe(15);
  });

  it("the same join date again writes nothing and audits nothing", async () => {
    ashaRun();
    user("asha").joinDate = day("2026-12-19");
    await run(() => sync.syncHrChecklistSubject("asha"));
    const before = snapshot();
    raw.length = 0;

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));

    expect(counts).toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(snapshot()).toBe(before);
    expect(audits()).toHaveLength(1);
    // A run that was already right: its lock and the subject's share lock, nothing else raw.
    expect(raw.map((s) => s.sql.replace(/\s+/g, " ").trim())).toEqual(["SELECT id FROM `HrChecklistRun` WHERE id = ? FOR UPDATE", "SELECT id FROM `User` WHERE id = ? LOCK IN SHARE MODE"]);
  });

  it("a cleared join date (null) keeps the stored anchor and dates", async () => {
    const { runId, taskIds } = ashaRun();
    user("asha").joinDate = null;
    const before = snapshot();

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));

    expect(counts).toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(snapshot()).toBe(before);
    expect(dayOf(runRow(runId).anchorDate)).toBe("2026-12-05");
    expect(dayOf(taskRow(taskIds[0]).dueDate)).toBe("2026-12-02");
  });

  it("only OPEN runs of a live kind move: a DONE, a cancelled and a not-yet-live kind's run keep their dates", async () => {
    const done = addRun(world, { subjectUserId: "asha", anchorDate: "2026-12-05", status: "DONE", tasks: [{ offsetDays: 0, dueDate: "2026-12-05", status: "DONE" }] });
    const cancelled = addRun(world, { subjectUserId: "asha", anchorDate: "2026-12-05", status: "CANCELLED", tasks: [{ offsetDays: 0, dueDate: "2026-12-05" }] });
    const exit = addRun(world, { subjectUserId: "asha", kind: "OFFBOARDING", anchorDate: "2026-12-05", tasks: [{ offsetDays: 0, dueDate: "2026-12-05" }] });
    user("asha").joinDate = day("2026-12-19");
    const before = snapshot();

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));

    expect(counts).toEqual({ runs: 0, redated: 0, reassigned: 0 });
    expect(snapshot()).toBe(before);
    for (const r of [done, cancelled, exit]) expect(dayOf(runRow(r.runId).anchorDate)).toBe("2026-12-05");
  });
});

describe("the manager follow (D8, Review Focus 2)", () => {
  it("a new manager takes the AUTO manager tasks that are still open and gets one in-app notice; a MANUAL one stays; a done one stays (Review Focus 2)", async () => {
    const { runId, taskIds } = managerRun();
    user("asha").joinDate = day("2026-12-19");
    user("asha").managerId = "mona";

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));
    await settle();

    expect(counts).toEqual({ runs: 1, redated: 0, reassigned: 2 });
    expect(taskIds.map((id) => taskRow(id).assigneeId)).toEqual(["mona", "hal", "ravi", "mona", "itty"]);
    // The follow keeps the task AUTO: it follows the next change too.
    expect(taskIds.map((id) => taskRow(id).assigneeSource)).toEqual(["AUTO", "MANUAL", "AUTO", "AUTO", "AUTO"]);
    const rows = audits();
    expect(rows.map((r) => r.metadata)).toEqual([
      { runId, taskId: taskIds[0], reason: "manager_changed" },
      { runId, taskId: taskIds[3], reason: "manager_changed" }
    ]);
    for (const r of rows) expect(r).toMatchObject({ action: "hr.checklist_task_reassigned", entity: "HrChecklistTask", actorType: "SYSTEM", actorLabel: "hr-checklist-sync" });
    expect(rows.map((r) => r.actorId ?? null)).toEqual([null, null]);
    expect(JSON.stringify(rows)).not.toMatch(/Mona Test|Ravi Test|Asha Test/);
    // One notice, to the new manager only, after the commit, with the fixed copy.
    expect(notices.calls).toEqual([
      { userIds: ["mona"], category: "hr.checklist_assigned", title: "You have new checklist tasks", body: "Open My work to see them.", link: "/app/my-work#hr-tasks", inTx: false }
    ]);

    // Nothing more to follow: a second sync writes nothing and tells nobody.
    const before = snapshot();
    expect(await run(() => sync.syncHrChecklistSubject("asha"))).toEqual({ runs: 1, redated: 0, reassigned: 0 });
    await settle();
    expect(snapshot()).toBe(before);
    expect(notices.calls).toHaveLength(1);
  });

  it("a new manager who is inactive, or the subject, leaves the task unassigned (the HR queue)", async () => {
    for (const next of ["gone", "bot", "asha", null]) {
      world.hrChecklistRun.length = 0;
      world.hrChecklistTask.length = 0;
      notices.calls = [];
      const { taskIds } = managerRun();
      user("asha").managerId = next;

      await run(() => sync.syncHrChecklistSubject("asha"));
      await settle();

      expect(taskIds.map((id) => taskRow(id).assigneeId), String(next)).toEqual([null, "hal", "ravi", null, "itty"]);
      expect(notices.calls, String(next)).toEqual([]);
    }
  });

  it("it runs with onboarding switched off (data upkeep, D8) but sends no notice then (D12)", async () => {
    gate.onboardingOn = false;
    const { runId, taskIds } = managerRun();
    user("asha").joinDate = day("2026-12-26");
    user("asha").managerId = "mona";

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));
    await settle();

    expect(counts).toEqual({ runs: 1, redated: 4, reassigned: 2 });
    expect(dayOf(runRow(runId).anchorDate)).toBe("2026-12-26");
    expect(taskRow(taskIds[0])).toMatchObject({ assigneeId: "mona" });
    expect(dayOf(taskRow(taskIds[0]).dueDate)).toBe("2026-12-31");
    expect(notices.calls).toEqual([]);
  });
});

describe("locks and failures (D8, D11)", () => {
  it("each run locks the run FOR UPDATE, then reads the subject LOCK IN SHARE MODE; no User row is locked FOR UPDATE (D11)", async () => {
    const first = ashaRun();
    const second = addRun(world, { subjectUserId: "asha", kind: "ONBOARDING", anchorDate: "2026-12-05", tasks: [{ offsetDays: 1, dueDate: "2026-12-06" }] });
    // Two OPEN runs for one person cannot exist through the services (the open key); written straight in, each still gets its own lock.
    runRow(second.runId).openKey = null;
    user("asha").joinDate = day("2026-12-19");
    user("asha").managerId = "mona";
    raw.length = 0;

    await run(() => sync.syncHrChecklistSubject("asha"));

    const locks = raw.filter((s) => /FOR UPDATE|LOCK IN SHARE MODE/.test(s.sql));
    const ordered = [first.runId, second.runId].sort();
    expect(locks.map((s) => [s.sql.replace(/\s+/g, " ").trim(), s.values])).toEqual([
      ["SELECT id FROM `HrChecklistRun` WHERE id = ? FOR UPDATE", [ordered[0]]],
      ["SELECT id FROM `User` WHERE id = ? LOCK IN SHARE MODE", ["asha"]],
      ["SELECT id FROM `HrChecklistRun` WHERE id = ? FOR UPDATE", [ordered[1]]],
      ["SELECT id FROM `User` WHERE id = ? LOCK IN SHARE MODE", ["asha"]]
    ]);
    expect(raw.filter((s) => /`User`/.test(s.sql) && /FOR UPDATE/.test(s.sql))).toEqual([]);
    expect(raw.filter((s) => /`HrChecklistTemplate`/.test(s.sql))).toEqual([]);
  });

  it("the run and the subject are re-read under the lock: a run closed meanwhile is left alone", async () => {
    const { runId, taskIds } = ashaRun();
    user("asha").joinDate = day("2026-12-19");
    // The run closes between the list read and its lock (a cancel that committed first).
    const findMany = client.hrChecklistRun.findMany;
    client.hrChecklistRun.findMany = async (args: unknown) => {
      const out = await findMany(args);
      runRow(runId).status = "CANCELLED";
      runRow(runId).openKey = null;
      return out;
    };

    const counts = await run(() => sync.syncHrChecklistSubject("asha"));

    expect(counts).toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(dayOf(taskRow(taskIds[0]).dueDate)).toBe("2026-12-02");
    expect(audits()).toEqual([]);
  });

  it("syncHrChecklistSubjectSafely swallows and logs a failure by code with no PII", async () => {
    ashaRun();
    user("asha").joinDate = day("2026-12-19");
    client.hrChecklistRun.findMany = async () => {
      throw Object.assign(new Error("Lost connection while reading Asha Test (asha@example.test)"), { code: "P1001" });
    };

    await expect(run(() => sync.syncHrChecklistSubjectSafely("asha"))).resolves.toBeUndefined();

    expect(logged).toContain("[hr-checklist-sync] asha: P1001");
    expect(logged.join("\n")).not.toMatch(/Asha Test|example\.test|Lost connection/);
    // The plain form throws, so a caller that must know (phase 6) can.
    await expect(run(() => sync.syncHrChecklistSubject("asha"))).rejects.toMatchObject({ code: "P1001" });
  });

  it("a failed run's transaction rolls back whole: no task moved without its audit row", async () => {
    const { runId, taskIds } = ashaRun();
    user("asha").joinDate = day("2026-12-19");
    const create = client.auditLog.create;
    client.auditLog.create = async () => {
      throw Object.assign(new Error("audit down"), { code: "P2010" });
    };

    await run(() => sync.syncHrChecklistSubjectSafely("asha"));

    client.auditLog.create = create;
    expect(dayOf(runRow(runId).anchorDate)).toBe("2026-12-05");
    expect(dayOf(taskRow(taskIds[0]).dueDate)).toBe("2026-12-02");
    expect(logged).toContain("[hr-checklist-sync] asha: P2010");
  });

  it("an unknown or empty user id syncs nothing", async () => {
    ashaRun();
    for (const id of ["", "nobody", "x".repeat(192)]) expect(await run(() => sync.syncHrChecklistSubject(id))).toEqual({ runs: 0, redated: 0, reassigned: 0 });
    expect(audits()).toEqual([]);
  });
});

describe("the digest's reconcile (D8, D10)", () => {
  it("reconcileHrChecklistRuns repairs a drift the hook missed and touches only drifted runs", async () => {
    // Asha: her join date moved and nobody synced. Bea: nothing moved. Carl: his manager changed and nobody synced.
    const asha = ashaRun();
    user("asha").joinDate = day("2026-12-19");
    const bea = addRun(world, {
      subjectUserId: "bea",
      anchorDate: "2026-12-20",
      tasks: [
        { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-25" },
        { ownerRole: "IT", assigneeId: "itty", offsetDays: -2, dueDate: "2026-12-18" }
      ]
    });
    const carl = addRun(world, {
      subjectUserId: "carl",
      anchorDate: "2026-12-21",
      tasks: [{ ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-26" }]
    });
    const beaBefore = JSON.stringify([runRow(bea.runId), ...bea.taskIds.map(taskRow)]);
    raw.length = 0;

    const counts = await run(() => sync.reconcileHrChecklistRuns());
    await settle();

    expect(counts).toEqual({ runs: 3, redated: 3, reassigned: 1 });
    // Only the drifted runs were locked.
    const locked = raw.filter((s) => /`HrChecklistRun`.*FOR UPDATE/.test(s.sql)).map((s) => s.values[0]);
    expect(locked.sort()).toEqual([asha.runId, carl.runId].sort());
    expect(dayOf(runRow(asha.runId).anchorDate)).toBe("2026-12-19");
    expect(dayOf(taskRow(asha.taskIds[0]).dueDate)).toBe("2026-12-16");
    expect(taskRow(carl.taskIds[0]).assigneeId).toBe("mona");
    expect(JSON.stringify([runRow(bea.runId), ...bea.taskIds.map(taskRow)])).toBe(beaBefore);
    expect(notices.calls.map((c) => c.userIds)).toEqual([["mona"]]);

    // A second reconcile finds nothing to do and locks nothing.
    raw.length = 0;
    expect(await run(() => sync.reconcileHrChecklistRuns())).toEqual({ runs: 3, redated: 0, reassigned: 0 });
    expect(raw.filter((s) => /FOR UPDATE/.test(s.sql))).toEqual([]);
  });

  it("a manager who left counts as drift: their AUTO tasks go to the HR queue; one failing run never stops the others", async () => {
    const carl = addRun(world, { subjectUserId: "carl", anchorDate: "2026-12-21", tasks: [{ ownerRole: "MANAGER", assigneeId: "mona", offsetDays: 5, dueDate: "2026-12-26" }] });
    const asha = ashaRun();
    user("asha").joinDate = day("2026-12-19");
    user("mona").status = "INACTIVE";
    // Asha's run fails inside its transaction (her audit row cannot be written).
    const create = client.auditLog.create;
    client.auditLog.create = async (args: { data: { entityId?: string } }) => {
      if (args.data.entityId === asha.runId) throw Object.assign(new Error("audit down"), { code: "P2010" });
      return create(args);
    };

    const counts = await run(() => sync.reconcileHrChecklistRuns());

    expect(taskRow(carl.taskIds[0]).assigneeId).toBeNull();
    expect(dayOf(runRow(asha.runId).anchorDate)).toBe("2026-12-05");
    expect(counts).toEqual({ runs: 2, redated: 0, reassigned: 1 });
    expect(logged.some((l) => l.startsWith("[hr-checklist-sync] reconcile") && l.endsWith(": P2010"))).toBe(true);
  });
});

describe("review fixes (Task 5 review)", () => {
  it("the reconcile pages through EVERY OPEN run: a drifted run past the first batch of 500 is still synced", async () => {
    // 500 runs that are right (Bea's, anchored on her join date), ids before the drifted one.
    for (let i = 0; i < 500; i++) addRun(world, { id: `run-${String(i).padStart(4, "0")}`, subjectUserId: "bea", anchorDate: "2026-12-20", tasks: [] });
    const late = addRun(world, { id: "run-zzzz", subjectUserId: "asha", anchorDate: "2026-12-05", tasks: [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: "2026-12-06" }] });
    user("asha").joinDate = day("2026-12-19");
    raw.length = 0;

    const counts = await run(() => sync.reconcileHrChecklistRuns());

    expect(counts).toEqual({ runs: 501, redated: 1, reassigned: 0 });
    expect(dayOf(runRow(late.runId).anchorDate)).toBe("2026-12-19");
    expect(dayOf(taskRow(late.taskIds[0]).dueDate)).toBe("2026-12-20");
    expect(raw.filter((s) => /FOR UPDATE/.test(s.sql)).map((s) => s.values[0])).toEqual(["run-zzzz"]);
  });

  it("the reconcile does not count a cleared (null) join date as drift", async () => {
    const { runId } = ashaRun();
    user("asha").joinDate = null;
    const before = snapshot();
    raw.length = 0;

    expect(await run(() => sync.reconcileHrChecklistRuns())).toEqual({ runs: 1, redated: 0, reassigned: 0 });

    expect(raw).toEqual([]);
    expect(snapshot()).toBe(before);
    expect(dayOf(runRow(runId).anchorDate)).toBe("2026-12-05");
  });

  it("a join date that would put a due date past 9999 skips that run in sync and reconcile, logged by run id and code only, never thrown", async () => {
    const { runId, taskIds } = ashaRun();
    const other = addRun(world, { subjectUserId: "carl", anchorDate: "2026-12-01", tasks: [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 0, dueDate: "2026-12-01" }] });
    user("asha").joinDate = day("9999-12-30");
    const before = JSON.stringify([runRow(runId), ...taskIds.map(taskRow)]);

    await expect(run(() => sync.syncHrChecklistSubject("asha"))).resolves.toEqual({ runs: 1, redated: 0, reassigned: 0 });
    const counts = await run(() => sync.reconcileHrChecklistRuns());

    expect(JSON.stringify([runRow(runId), ...taskIds.map(taskRow)])).toBe(before);
    // The other drifted run still synced.
    expect(counts).toEqual({ runs: 2, redated: 1, reassigned: 0 });
    expect(dayOf(runRow(other.runId).anchorDate)).toBe("2026-12-21");
    expect(logged.filter((l) => l === `[hr-checklist-sync] ${runId}: HR_CHECKLIST_ANCHOR_RANGE`)).toHaveLength(2);
    expect(logged.join("\n")).not.toMatch(/9999|Asha Test/);
    expect(audits()).toHaveLength(1);
  });

  it("reopening a task of a DONE run syncs the person after the commit: dates that moved while it was finished catch up", async () => {
    const { runId, taskIds } = addRun(world, {
      subjectUserId: "asha",
      anchorDate: "2026-12-05",
      status: "DONE",
      tasks: [
        { ownerRole: "IT", assigneeId: "itty", offsetDays: 2, dueDate: "2026-12-07", status: "DONE", doneById: "itty" },
        { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-10", status: "SKIPPED", note: "Test not needed" }
      ]
    });
    // Moved while the run was DONE: the sync leaves a finished run alone.
    user("asha").joinDate = day("2026-12-19");
    user("asha").managerId = "mona";
    expect(await run(() => sync.syncHrChecklistSubject("asha"))).toEqual({ runs: 0, redated: 0, reassigned: 0 });

    const result = await run(() => tasks.reopenHrChecklistTask(HR(), taskIds[0]));
    await settle();

    expect(result.runStatus).toBe("OPEN");
    expect(dayOf(runRow(runId).anchorDate)).toBe("2026-12-19");
    // The reopened task counts from the new join date; the skipped one keeps its date and owner.
    expect(dayOf(taskRow(taskIds[0]).dueDate)).toBe("2026-12-21");
    expect(taskRow(taskIds[1])).toMatchObject({ status: "SKIPPED", assigneeId: "ravi" });
    expect(audits().map((a) => a.action)).toEqual(["hr.checklist_task_reopened", "hr.checklist_reopened", "hr.checklist_redated"]);
  });
});
