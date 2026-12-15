/**
 * HRMS phase 4a, Task 6: the overdue digest (services/hr-checklists/checklist-digest.ts; plan 4a D8, D10,
 * D12, D13; Review Focus 4 and 5) and the shared HR digest recipients (services/hr-recipients.ts), against
 * the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context.
 *
 * The HRMS status is mocked with a mutable switch; dispatchNotification is replaced by a recorder and the
 * mailer is mocked too: the dev box sends REAL email. "Today" is the SERVER zone's day
 * (todayKeyFor(now, null, serverTimezone)), as the 3b expiry sweep counts it. Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRun, day } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, roleId, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ onboardingOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", () => {
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: true, onboarding: gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => status()),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const sent = vi.hoisted(() => ({ notices: [] as Array<Record<string, any>>, failFor: null as string | null }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      if (sent.failFor === n.userId) throw Object.assign(new Error(`smtp down for ${n.userId}@example.test`), { code: "ECONNREFUSED" });
      sent.notices.push(n);
    })
  };
});

const digest = await import("../../src/services/hr-checklists/checklist-digest.js");
const taskActions = await import("../../src/services/hr-checklists/task.service.js");
const recipients = await import("../../src/services/hr-recipients.js");
const notify = await import("../../src/services/notify.service.js");
const { TEMPLATE_KEYS, TEMPLATE_VARIABLES, TEMPLATE_DESCRIPTIONS, TEMPLATE_DEFAULTS, sampleVariables } = await import("../../src/services/template-store.service.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "4a6d0c1e-2b3f-4c5d-8e9f-0a1b2c3d4e5f";
const NOW = new Date("2026-12-15T12:00:00Z");
const DAY_MS = 86_400_000;

const ASSIGNEE_TITLE = "You have overdue checklist tasks";
const ASSIGNEE_BODY = "Open My work to see them.";
const HR_TITLE = "Some checklist tasks are overdue and have no owner";
const HR_BODY = "Open People > Checklists > Unassigned to give them an owner.";
const TITLES = ["Test prepare laptop", "Test welcome email", "Test payroll registration"];

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let logged: string[];

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const today = (now: Date = NOW) => todayKeyFor(now, null, serverTimezone);
/** The server zone's today + n days, as YYYY-MM-DD. */
const plus = (n: number, now: Date = NOW) => new Date(Date.parse(`${today(now)}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const later = (days: number) => new Date(NOW.getTime() + days * DAY_MS);
const sweep = (now: Date = NOW) => run(() => digest.runHrChecklistDigest(now));
const to = (userId: string) => sent.notices.filter((n) => n.userId === userId);
const hrNoticed = () =>
  sent.notices
    .filter((n) => n.title === HR_TITLE)
    .map((n) => n.userId)
    .sort();
const taskRow = (id: string) => world.hrChecklistTask.find((t) => t.id === id)!;
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const user = (id: string) => world.user.find((u) => u.id === id)!;
const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const HAL = () => actor("hal", permissionsOf("HR"));
const ITTY = () => actor("itty", []);

/** A run for `subject`, anchored on their join date (so the reconcile finds nothing to change). */
function runFor(subjectUserId: string, tasks: Parameters<typeof addRun>[1]["tasks"], over: Partial<Parameters<typeof addRun>[1]> = {}) {
  return addRun(world, { subjectUserId, anchorDate: dayOf(user(subjectUserId).joinDate as Date)!, tasks, ...over });
}

beforeEach(() => {
  gate.onboardingOn = true;
  sent.notices = [];
  sent.failFor = null;
  world = emptyHrWorld();
  seedHrRoles(world);
  // hr:view + hr:manage in ONE role, without the documents key: still a digest recipient.
  world.role.push({ id: roleId("HR_LITE"), name: "HR_LITE" });
  for (const key of ["hr:view", "hr:manage"]) world.rolePermission.push({ roleId: roleId("HR_LITE"), permissionId: `perm-${key}` });
  // hr:manage alone: can act but not see, so never a recipient.
  world.role.push({ id: roleId("MANAGE_ONLY"), name: "MANAGE_ONLY" });
  world.rolePermission.push({ roleId: roleId("MANAGE_ONLY"), permissionId: "perm-hr:manage" });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", joinDate: day(plus(-14)), managerId: "ravi" });
  addHrUser(world, { id: "carl", role: "EMPLOYEE", name: "Carl Test", joinDate: day(plus(-10)), managerId: "ravi" });
  addHrUser(world, { id: "bea", role: "EMPLOYEE", name: "Bea Test", joinDate: day(plus(-12)), managerId: "ravi", status: "INACTIVE" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "itty", role: "EMPLOYEE", name: "Itty Test" });
  addHrUser(world, { id: "fin", role: "EMPLOYEE", name: "Fin Test" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Bot Test", isAgent: true });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hugo", role: "HR_LITE", name: "Hugo Test" });
  // HR by a HELD role (the active one is EMPLOYEE): still a recipient. Also a joiner, for the own-run case.
  addHrUser(world, { id: "hera", role: "EMPLOYEE", held: ["HR"], name: "Hera Test", joinDate: day(plus(-9)), managerId: "ravi" });
  addHrUser(world, { id: "milo", role: "MANAGE_ONLY", name: "Milo Test" });
  addHrUser(world, { id: "hank", role: "HR", name: "Hank Test", status: "INACTIVE" });
  addHrUser(world, { id: "hrbot", role: "HR", name: "Hrbot Test", isAgent: true });
  ({ client, calls } = hrWorldClient(world));
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runHrChecklistDigest (D10, Review Focus 5)", () => {
  it("an assignee with three overdue tasks gets one notice; fixed copy with no person, task or count (Review Focus 5)", async () => {
    const a = runFor("asha", [
      { ownerRole: "IT", assigneeId: "itty", title: TITLES[0], offsetDays: 13, dueDate: plus(-1) },
      { ownerRole: "IT", assigneeId: "itty", title: TITLES[1], offsetDays: 4, dueDate: plus(-10) }
    ]);
    // A second person's run: still one notice for itty in this digest run.
    const c = runFor("carl", [{ ownerRole: "IT", assigneeId: "itty", title: TITLES[2], offsetDays: 7, dueDate: plus(-3) }]);

    expect(await sweep()).toEqual({ redated: 0, claimed: 3, assigneeNotices: 1, hrNotices: 0 });
    for (const id of [...a.taskIds, ...c.taskIds]) expect(dayOf(taskRow(id).lastRemindedOn)).toBe(today());
    expect(sent.notices).toHaveLength(1);
    const [n] = to("itty");
    expect(n).toMatchObject({ category: "hr.checklist_overdue", title: ASSIGNEE_TITLE, body: ASSIGNEE_BODY, link: "/app/my-work#hr-tasks", metadata: {} });
    expect(n.email.templateKey).toBe("hr.checklist_overdue");
    expect(n.email.vars).toEqual({ name: "Itty Test", subject: ASSIGNEE_TITLE, message: ASSIGNEE_BODY });
    expect(n.email.fallback.subject).toBe(ASSIGNEE_TITLE);
    expect(n.email.fallback.html).toMatch(/href="[^"]*\/app\/my-work"/);
    // Nothing names the subject, a task, a date, an id or a count.
    const everything = JSON.stringify(sent.notices);
    for (const leak of ["Asha Test", "Carl Test", ...TITLES, plus(-1), plus(-3), plus(-10), a.runId, c.runId, ...a.taskIds, ...c.taskIds]) {
      expect(everything).not.toContain(leak);
    }
    for (const x of sent.notices) expect(`${x.title} ${x.body}`).not.toMatch(/\d/);
  });

  it("a task due today is not reminded; due yesterday it is; a second run the same day claims nothing; the next reminder is 7 days later", async () => {
    const { taskIds } = runFor("asha", [
      { ownerRole: "IT", assigneeId: "itty", offsetDays: 14, dueDate: plus(0) },
      { ownerRole: "IT", assigneeId: "itty", offsetDays: 13, dueDate: plus(-1) }
    ]);
    const [dueToday, dueYesterday] = taskIds;

    expect(await sweep()).toMatchObject({ claimed: 1, assigneeNotices: 1 });
    expect(taskRow(dueToday).lastRemindedOn).toBeNull();
    expect(dayOf(taskRow(dueYesterday).lastRemindedOn)).toBe(today());
    // The same day again: nothing.
    expect(await sweep()).toEqual({ redated: 0, claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    // Six days later: only the task that became overdue since (its first reminder); never daily.
    expect(await sweep(later(6))).toMatchObject({ claimed: 1 });
    expect(dayOf(taskRow(dueToday).lastRemindedOn)).toBe(today(later(6)));
    expect(dayOf(taskRow(dueYesterday).lastRemindedOn)).toBe(today());
    // Seven days after its last reminder: the weekly repeat.
    expect(await sweep(later(7))).toMatchObject({ claimed: 1 });
    expect(dayOf(taskRow(dueYesterday).lastRemindedOn)).toBe(today(later(7)));
    expect(to("itty")).toHaveLength(3);
  });

  it("tasks with no assignee, or an inactive one, produce one HR notice per digest recipient who holds hr:view and hr:manage in one role", async () => {
    const { taskIds } = runFor("asha", [
      { ownerRole: "HR", assigneeId: null, offsetDays: 10, dueDate: plus(-4) },
      { ownerRole: "IT", assigneeId: "gone", offsetDays: 11, dueDate: plus(-3) },
      { ownerRole: "FINANCE", assigneeId: "bot", offsetDays: 12, dueDate: plus(-2) }
    ]);

    expect(await sweep()).toEqual({ redated: 0, claimed: 3, assigneeNotices: 0, hrNotices: 3 });
    for (const id of taskIds) expect(dayOf(taskRow(id).lastRemindedOn)).toBe(today());
    // HR by the seeded role, by a HELD role, and by a role without the documents key; never manage-only, inactive or an agent.
    expect(hrNoticed()).toEqual(["hal", "hera", "hugo"]);
    expect(to("gone")).toEqual([]);
    expect(to("bot")).toEqual([]);
    const [hal] = to("hal");
    expect(hal).toMatchObject({ category: "hr.checklist_overdue", title: HR_TITLE, body: HR_BODY, link: "/app/people/checklists?view=unassigned", metadata: {} });
    expect(hal.email.vars).toEqual({ name: "Hal Test", subject: HR_TITLE, message: HR_BODY });
    expect(hal.email.fallback.html).toMatch(/href="[^"]*\/app\/people\/checklists"/);
    expect(JSON.stringify(sent.notices)).not.toContain("Asha Test");
  });

  it("the subject never gets someone else's task reminder: a non-EMPLOYEE task on them goes to HR, and HR is not told about their own run alone", async () => {
    // Hera (in HR) is joining. Her own EMPLOYEE task is hers; an IT task that somehow points at her is the HR queue (D4),
    // and as an HR recipient she is not told about her own run's queue (she can't act on it: HR_CHECKLIST_OWN_RUN).
    runFor("hera", [
      { ownerRole: "EMPLOYEE", assigneeId: "hera", offsetDays: 1, dueDate: plus(-8) },
      { ownerRole: "IT", assigneeId: "hera", offsetDays: 2, dueDate: plus(-7) }
    ]);

    expect(await sweep()).toEqual({ redated: 0, claimed: 2, assigneeNotices: 1, hrNotices: 2 });
    expect(to("hera").map((n) => n.title)).toEqual([ASSIGNEE_TITLE]);
    expect(hrNoticed()).toEqual(["hal", "hugo"]);

    // Another person's queue task as well, next week: Hera is told about that one.
    sent.notices = [];
    runFor("asha", [{ ownerRole: "HR", assigneeId: null, offsetDays: 20, dueDate: plus(-1, later(7)) }]);
    expect(await sweep(later(7))).toMatchObject({ claimed: 3, hrNotices: 3 });
    expect(hrNoticed()).toEqual(["hal", "hera", "hugo"]);
  });

  it("a deactivated joiner's tasks are never reminded (remindWhenSubjectInactive false)", async () => {
    const { taskIds } = runFor("bea", [
      { ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-11) },
      { ownerRole: "HR", assigneeId: null, offsetDays: 2, dueDate: plus(-10) },
      { ownerRole: "EMPLOYEE", assigneeId: "bea", offsetDays: 3, dueDate: plus(-9) }
    ]);
    // An agent or a deleted subject is no active human either.
    addHrUser(world, { id: "del", role: "EMPLOYEE", joinDate: day(plus(-5)), deletedAt: new Date("2026-12-01T00:00:00Z") });
    const deleted = runFor("del", [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-4) }]);

    expect(await sweep()).toEqual({ redated: 0, claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    for (const id of [...taskIds, ...deleted.taskIds]) expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(sent.notices).toEqual([]);
  });

  it("DONE, SKIPPED, cancelled-run and done-run tasks are never reminded", async () => {
    const open = runFor("asha", [
      { ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-13), status: "DONE", doneById: "itty" },
      { ownerRole: "HR", assigneeId: null, offsetDays: 2, dueDate: plus(-12), status: "SKIPPED", note: "Test not needed" }
    ]);
    const cancelled = runFor("carl", [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-9) }], { status: "CANCELLED", cancelReason: "Test" });
    const done = runFor("hera", [{ ownerRole: "HR", assigneeId: null, offsetDays: 1, dueDate: plus(-8) }], { status: "DONE" });

    expect(await sweep()).toEqual({ redated: 0, claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    for (const id of [...open.taskIds, ...cancelled.taskIds, ...done.taskIds]) expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(sent.notices).toEqual([]);
  });

  it("onboarding switched off: no reconcile, no claim and no notice", async () => {
    const { runId, taskIds } = runFor("asha", [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 0, dueDate: plus(-14) }]);
    // A drifted join date: the reconcile would re-date it.
    user("asha").joinDate = day(plus(5));
    gate.onboardingOn = false;

    expect(await sweep()).toEqual({ redated: 0, claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    expect(taskRow(taskIds[0]).lastRemindedOn).toBeNull();
    expect(dayOf(world.hrChecklistRun.find((r) => r.id === runId)!.anchorDate)).toBe(plus(-14));
    expect(sent.notices).toEqual([]);
    // No read beyond the status.
    expect(calls).toEqual([]);
  });

  it("the reconcile runs first: a drifted run is re-dated, and a task that moved into the future is not reminded", async () => {
    const { runId, taskIds } = runFor("asha", [
      { ownerRole: "IT", assigneeId: "itty", offsetDays: 0, dueDate: plus(-14) },
      { ownerRole: "HR", assigneeId: null, offsetDays: 1, dueDate: plus(-13) }
    ]);
    // The join date moved to next week and the hook never ran.
    user("asha").joinDate = day(plus(7));

    expect(await sweep()).toEqual({ redated: 2, claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    expect(dayOf(world.hrChecklistRun.find((r) => r.id === runId)!.anchorDate)).toBe(plus(7));
    expect(taskIds.map((id) => dayOf(taskRow(id).dueDate))).toEqual([plus(7), plus(8)]);
    for (const id of taskIds) expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(sent.notices).toEqual([]);
    expect(world.auditLog.filter((a) => a.action === "hr.checklist_redated")).toHaveLength(1);
  });

  it("two concurrent digests claim each task once", async () => {
    const { taskIds } = runFor("asha", [
      { ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-13) },
      { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 2, dueDate: plus(-12) },
      { ownerRole: "HR", assigneeId: null, offsetDays: 3, dueDate: plus(-11) }
    ]);
    // Count every claim that went through.
    let claims = 0;
    const real = client.hrChecklistTask.updateMany;
    client.hrChecklistTask.updateMany = async (args: unknown) => {
      const out = await real(args);
      claims += out.count;
      return out;
    };

    const [a, b] = await Promise.all([sweep(), sweep()]);

    expect(a.claimed + b.claimed).toBe(3);
    expect(claims).toBe(3);
    for (const id of taskIds) expect(dayOf(taskRow(id).lastRemindedOn)).toBe(today());
    // One task each: each recipient is told once.
    expect(to("itty")).toHaveLength(1);
    expect(to("ravi")).toHaveLength(1);
    expect(hrNoticed()).toEqual(["hal", "hera", "hugo"]);
  });

  it("reads the open runs a page at a time: more runs than one page are all reached, with one notice per assignee", async () => {
    const taskIds: string[] = [];
    for (let i = 0; i < 503; i++) {
      const id = `joiner-${String(i).padStart(3, "0")}`;
      addHrUser(world, { id, role: "EMPLOYEE", name: `Joiner ${i} Test`, joinDate: day(plus(-14)) });
      taskIds.push(...runFor(id, [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 13, dueDate: plus(-1) }]).taskIds);
    }
    const runReads = () => calls.filter((c) => c === "hrChecklistRun.findMany").length;

    expect(await sweep()).toEqual({ redated: 0, claimed: 503, assigneeNotices: 1, hrNotices: 0 });
    for (const id of taskIds) expect(dayOf(taskRow(id).lastRemindedOn)).toBe(today());
    // The reconcile's two pages, the digest's two pages, and the one re-read of the claimed tasks' runs.
    expect(runReads()).toBe(5);
    expect(to("itty")).toHaveLength(1);
  });

  it("a task done between the read and the claim is not reminded (the claim re-checks it is open and overdue)", async () => {
    const { taskIds } = runFor("asha", [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-13) }]);
    const real = client.hrChecklistTask.updateMany;
    client.hrChecklistTask.updateMany = async (args: unknown) => {
      Object.assign(taskRow(taskIds[0]), { status: "DONE", doneById: "itty" });
      return real(args);
    };

    expect(await sweep()).toEqual({ redated: 0, claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    expect(taskRow(taskIds[0]).lastRemindedOn).toBeNull();
    expect(sent.notices).toEqual([]);
  });

  it("a failed notice is logged by code only and never stops the sweep", async () => {
    runFor("asha", [
      { ownerRole: "IT", assigneeId: "itty", title: TITLES[0], offsetDays: 1, dueDate: plus(-13) },
      { ownerRole: "FINANCE", assigneeId: "fin", title: TITLES[2], offsetDays: 2, dueDate: plus(-12) }
    ]);
    sent.failFor = "itty";

    expect(await sweep()).toEqual({ redated: 0, claimed: 2, assigneeNotices: 1, hrNotices: 0 });
    expect(to("fin")).toHaveLength(1);
    const all = logged.join("\n");
    expect(all).toContain("ECONNREFUSED");
    for (const leak of ["itty@example.test", "smtp down", "Itty Test", "Asha Test", ...TITLES]) expect(all).not.toContain(leak);
  });

  it("after the claim, a task whose run closed or whose assignee changed meanwhile is not notified; a moved task's claim is released for its new owner", async () => {
    const moved = runFor("asha", [{ ownerRole: "IT", assigneeId: "itty", offsetDays: 1, dueDate: plus(-13) }]).taskIds[0];
    const closed = runFor("carl", [{ ownerRole: "FINANCE", assigneeId: "fin", offsetDays: 1, dueDate: plus(-9) }]);
    const real = client.hrChecklistTask.updateMany;
    client.hrChecklistTask.updateMany = async (args: { where: unknown; data: { lastRemindedOn: Date | null } }) => {
      const out = await real(args);
      // Committed right after each claim: HR gives the task to Fin, and HR cancels Carl's checklist.
      if (args.data.lastRemindedOn !== null) {
        if (taskRow(moved).assigneeId === "itty") Object.assign(taskRow(moved), { assigneeId: "fin", assigneeSource: "MANUAL" });
        Object.assign(world.hrChecklistRun.find((r) => r.id === closed.runId)!, { status: "CANCELLED", openKey: null });
      }
      return out;
    };

    expect(await sweep()).toEqual({ redated: 0, claimed: 2, assigneeNotices: 0, hrNotices: 0 });
    expect(sent.notices).toEqual([]);
    // The moved task's claim is given back; the cancelled run's stays (nobody is asked about it).
    expect(taskRow(moved).lastRemindedOn).toBeNull();
    expect(dayOf(taskRow(closed.taskIds[0]).lastRemindedOn)).toBe(today());
    // The next digest tells the new owner.
    client.hrChecklistTask.updateMany = real;
    expect(await sweep()).toMatchObject({ claimed: 1, assigneeNotices: 1 });
    expect(to("fin")).toHaveLength(1);
    expect(to("itty")).toEqual([]);
  });
});

describe("a change restarts the weekly clock (lastRemindedOn null)", () => {
  /** An IT task for Itty, reminded today; a later task keeps the run open. */
  function remindedToday(ownerRole = "IT", assigneeId = "itty") {
    const { taskIds } = runFor("asha", [
      { ownerRole, assigneeId, offsetDays: 13, dueDate: plus(-1) },
      { ownerRole: "HR", assigneeId: "hal", offsetDays: 60, dueDate: plus(46) }
    ]);
    return taskIds[0];
  }

  it("a reopened task is reminded at the next digest, not a week later; an unblock keeps the clock", async () => {
    const id = remindedToday();
    expect(await sweep()).toMatchObject({ claimed: 1 });
    await run(() => taskActions.completeHrChecklistTask(ITTY(), id, {}));
    await run(() => taskActions.reopenHrChecklistTask(HAL(), id));
    expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(await sweep(later(1))).toMatchObject({ claimed: 1, assigneeNotices: 1 });

    // Blocked and unblocked: the task never closed, so the next reminder is still 7 days after the last.
    await run(() => taskActions.blockHrChecklistTask(ITTY(), id, { note: "Test waiting" }));
    await run(() => taskActions.reopenHrChecklistTask(ITTY(), id));
    expect(dayOf(taskRow(id).lastRemindedOn)).toBe(today(later(1)));
    expect(await sweep(later(2))).toMatchObject({ claimed: 0 });
    expect(await sweep(later(8))).toMatchObject({ claimed: 1 });
  });

  it("a due date HR moves by hand is reminded the day after the new date", async () => {
    const id = remindedToday();
    expect(await sweep()).toMatchObject({ claimed: 1 });
    await run(() => taskActions.editHrChecklistTask(HAL(), id, { dueDate: plus(2) }));
    expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(await sweep(later(2))).toMatchObject({ claimed: 0 });
    expect(await sweep(later(3))).toMatchObject({ claimed: 1 });
    expect(dayOf(taskRow(id).lastRemindedOn)).toBe(today(later(3)));
  });

  it("a task HR gives to someone else reminds its new owner at the next digest", async () => {
    const id = remindedToday();
    expect(await sweep()).toMatchObject({ claimed: 1 });
    await run(() => taskActions.editHrChecklistTask(HAL(), id, { assigneeId: "fin" }));
    expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(await sweep(later(1))).toMatchObject({ claimed: 1, assigneeNotices: 1 });
    expect(to("fin")).toHaveLength(1);
  });

  it("a join date moved by the subject sync is reminded the day after the new due date", async () => {
    const id = remindedToday();
    expect(await sweep()).toMatchObject({ claimed: 1 });
    // The join date moves two days later: the task is now due tomorrow (the next digest's reconcile re-dates it).
    user("asha").joinDate = day(plus(-12));
    expect(await sweep(later(1))).toMatchObject({ redated: 2, claimed: 0 });
    expect(dayOf(taskRow(id).dueDate)).toBe(plus(1));
    expect(taskRow(id).lastRemindedOn).toBeNull();
    expect(await sweep(later(2))).toMatchObject({ claimed: 1 });
  });

  it("a manager task that follows a new manager reminds the new manager at the next digest", async () => {
    addHrUser(world, { id: "mona", role: "MANAGER", name: "Mona Test" });
    const id = remindedToday("MANAGER", "ravi");
    expect(await sweep()).toMatchObject({ claimed: 1 });
    expect(to("ravi")).toHaveLength(1);
    user("asha").managerId = "mona";
    expect(await sweep(later(1))).toMatchObject({ claimed: 1, assigneeNotices: 1 });
    expect(taskRow(id).assigneeId).toBe("mona");
    expect(to("mona").map((n) => n.title)).toEqual([ASSIGNEE_TITLE]);
  });
});

describe("the worker (workers/hr-checklist-digest.worker.ts)", () => {
  it("runHrChecklistDigestForOrg logs the org slug and counts only", async () => {
    runFor("asha", [{ ownerRole: "IT", assigneeId: "itty", title: TITLES[0], offsetDays: 1, dueDate: plus(-13) }]);
    const { runHrChecklistDigestForOrg } = await import("../../src/workers/hr-checklist-digest.worker.js");

    expect(await run(() => runHrChecklistDigestForOrg(NOW))).toEqual({ redated: 0, claimed: 1, assigneeNotices: 1, hrNotices: 0 });
    const lines = logged.filter((l) => l.startsWith("[hr-checklist-digest]"));
    expect(lines).toEqual(["[hr-checklist-digest] test-org: 0 task(s) re-dated, 1 reminder(s) due, 1 assignee notice(s), 0 HR notice(s)."]);
    for (const leak of ["Asha Test", "Itty Test", "itty", TITLES[0], plus(-13)]) expect(logged.join("\n")).not.toContain(leak);
  });
});

describe("the categories", () => {
  it("hr.checklist_overdue is BCC-exempt by prefix, uses the leave-requested toggle and has a template-store entry with the four vars; hr.checklist_assigned is in-app only", () => {
    expect(notify.skipsAuditBcc("hr.checklist_overdue")).toBe(true);
    expect(notify.emailPreferenceKey("hr.checklist_overdue")).toBe("emailLeaveRequested");
    expect(TEMPLATE_KEYS).toContain("hr.checklist_overdue");
    expect(TEMPLATE_VARIABLES["hr.checklist_overdue"]).toEqual(["name", "subject", "message", "appUrl"]);
    expect(TEMPLATE_DESCRIPTIONS["hr.checklist_overdue"]).toBe(
      "HR checklists: a person or HR is told some checklist tasks are overdue. Never a person, a task or a count."
    );
    expect(TEMPLATE_DEFAULTS["hr.checklist_overdue"].subject).toBe("{{subject}}");
    expect(Object.keys(sampleVariables("hr.checklist_overdue")).sort()).toEqual(["appUrl", "message", "name", "subject"]);

    expect(notify.skipsAuditBcc("hr.checklist_assigned")).toBe(true);
    expect(notify.emailPreferenceKey("hr.checklist_assigned")).toBeNull();
    expect(TEMPLATE_KEYS).not.toContain("hr.checklist_assigned");
  });
});

describe("the shared HR digest recipients (services/hr-recipients.ts)", () => {
  it("document-expiry's HR digest still picks the same recipients after the extraction", async () => {
    // Active humans holding ONE role that grants hr:view AND hr:manage (primary or held), ordered by id.
    const picked = await run(() => recipients.loadHrDigestRecipients());
    expect(picked).toEqual([
      { id: "hal", name: "Hal Test" },
      { id: "hera", name: "Hera Test" },
      { id: "hugo", name: "Hugo Test" }
    ]);
    // A role pair split across two roles is not ONE role that can see and act.
    world.role.push({ id: roleId("VIEW_ONLY"), name: "VIEW_ONLY" });
    world.rolePermission.push({ roleId: roleId("VIEW_ONLY"), permissionId: "perm-hr:view" });
    addHrUser(world, { id: "split", role: "VIEW_ONLY", held: ["MANAGE_ONLY"], name: "Split Test" });
    expect((await run(() => recipients.loadHrDigestRecipients())).map((r) => r.id)).toEqual(["hal", "hera", "hugo"]);
    expect(recipients.HR_RECIPIENTS_MAX).toBe(200);
  });
});
