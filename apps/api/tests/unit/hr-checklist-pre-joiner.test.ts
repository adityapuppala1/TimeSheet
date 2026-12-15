/**
 * HRMS phase 4b, Task 4: the checklist engine's second subject, the pre-joiner (plan 4b D10, D11, D13; Review Focus 3), against
 * the in-memory tenant of tests/helpers/hr-change-world.ts through the REAL tenant context (runInTenant): the start for a
 * pre-joiner, the pre-joiner open key, the views, the task rules, the document state, the pre-joiner sync and the reconcile, the
 * cancel on withdraw, and the move at conversion.
 *
 * The HRMS gate and status are mocked with mutable switches; the plan's seats are mocked (the pre-joiner edit reads them); the
 * in-app notice goes through the REAL notify.service with dispatchInAppToMany spied, and dispatchNotification (the digest) is a
 * recorder; the mailer is mocked (the dev box sends real mail: nothing here may send any). "Today" is pinned to 2026-12-15.
 * Invented, masked data only: "Asha Test", asha.personal@example.com, +91 90000 00000.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addChecklistDocTypes, addRun, day, SEED_TEMPLATE_ID, seedStandardJoining, TYPE } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ onboardingOn: true, documentsOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: gate.documentsOn, onboarding: gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module === "onboarding" && !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "offboarding" || module === "payroll") throw new Err(403, "Not switched on.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

/** Only ONBOARDING is live in 4b, so a non-joining kind is faked as live and startable (on the onboarding module): the pre-joiner start
 *  must still refuse it. Every other kind answer is the real registry's. */
vi.mock("../../src/services/hr-checklists/checklist-kinds.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-checklists/checklist-kinds.js")>();
  const onboarding = real.hrChecklistKindSpec("ONBOARDING")!;
  const exit = { ...onboarding, kind: "OFFBOARDING" as const };
  return { ...real, hrChecklistKindSpec: (kind: unknown) => (kind === "OFFBOARDING" ? exit : real.hrChecklistKindSpec(kind)) };
});

vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  seatHeadroom: vi.fn(async () => ({ limit: 10, used: 9 }))
}));

const mail = vi.hoisted(() => ({ sent: 0 }));
vi.mock("../../src/services/mail.service.js", () => ({
  sendMail: vi.fn(async () => {
    mail.sent += 1;
    return { ok: true, status: "SENT" };
  })
}));

/** dispatchInAppToMany (the assigned notice) spied through to the real one; dispatchNotification (the digest) recorded. */
const notices = vi.hoisted(() => ({ inApp: [] as Array<{ userIds: string[]; category: string }>, digest: [] as Array<Record<string, any>> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchInAppToMany: vi.fn(async (args: { userIds: string[]; category: string; title: string; body: string; link?: string }) => {
      notices.inApp.push({ userIds: [...args.userIds], category: args.category });
      return real.dispatchInAppToMany(args as never);
    }),
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      notices.digest.push(n);
    })
  };
});

const runs = await import("../../src/services/hr-checklists/run.service.js");
const tasks = await import("../../src/services/hr-checklists/task.service.js");
const views = await import("../../src/services/hr-checklists/run-views.js");
const sync = await import("../../src/services/hr-checklists/checklist-sync.js");
const digest = await import("../../src/services/hr-checklists/checklist-digest.js");
const subject = await import("../../src/services/hr-checklists/pre-joiner-subject.js");
const keys = await import("../../src/services/hr-checklists/checklist-keys.js");
const preJoiners = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");

const ORG = "org-1";
const NAME = "Asha Test";
const EMAIL = "asha.personal@example.com";
const PHONE = "+91 90000 00000";
const PLANNED = "2027-01-04";
const EXIT_TEMPLATE_ID = "66666666-6666-4666-8666-666666666666";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let logged: string[];

type Actor = { id: string; role: string; permissions: string[]; ip: string };
const actor = (id: string, role: string, keys?: string[]): Actor => ({ id, role, permissions: keys ?? permissionsOf(role), ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const RAVI = () => actor("ravi", "MANAGER");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** Let background work (runInBackground) finish. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const runRow = (id: string) => world.hrChecklistRun.find((r) => r.id === id) as Record<string, any>;
const runTasks = (runId: string) => world.hrChecklistTask.filter((t) => t.runId === runId).sort((a, b) => a.sortOrder - b.sortOrder);
const preJoinerRow = (id: string) => world.hrPreJoiner.find((p) => p.id === id) as Record<string, any>;
const audits = (prefix = "hr.checklist_") => world.auditLog.filter((a) => String(a.action).startsWith(prefix));

/** A pre-joiner written straight into the world, with a personal email and a phone (which no checklist view may ever carry). */
function addPreJoiner(over: Record<string, unknown> = {}): string {
  const id = (over.id as string | undefined) ?? `pj-${world.hrPreJoiner.length + 1}`;
  world.hrPreJoiner.push({
    id,
    name: NAME,
    personalEmail: EMAIL,
    phone: PHONE,
    plannedJoinDate: day(PLANNED),
    designation: null,
    department: null,
    managerId: "ravi",
    siteId: null,
    employmentType: null,
    status: "OFFERED",
    userId: null,
    acceptedAt: null,
    joinedAt: null,
    withdrawnAt: null,
    withdrawReason: null,
    createdById: "hal",
    updatedById: null,
    convertedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  });
  return id;
}

const start = (preJoinerId: string, who: Actor = HR(), templateId = SEED_TEMPLATE_ID) => run(() => runs.startHrChecklistRun(who, { templateId, preJoinerId }));
/** The task of the run whose title starts with `title`. */
const taskTitled = (runId: string, title: string) => runTasks(runId).find((t) => String(t.title).startsWith(title)) as Record<string, any>;

/** A pre-joiner document written straight into the world (on file unless deleted, purged or REJECTED). */
function addPreJoinerDocument(preJoinerId: string, typeId: string, status: string) {
  world.hrDocument.push({
    id: `doc-${world.hrDocument.length + 1}`,
    userId: null,
    preJoinerId,
    typeId,
    status,
    fileName: "test.pdf",
    mimeType: "application/pdf",
    sizeBytes: 10,
    sha256: null,
    storageKey: null,
    dataKeyEnc: null,
    rejectReason: null,
    expiresOn: null,
    expiryRemindedDays: null,
    uploadedById: "hal",
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: new Date("2026-12-10T00:00:00Z"),
    updatedAt: new Date("2026-12-10T00:00:00Z")
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "mona", role: "MANAGER", name: "Mona Test" });
  addHrUser(world, { id: "gone", role: "MANAGER", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "ivan", role: "EMPLOYEE", name: "Ivan Test", joinDate: day("2026-12-20"), managerId: "ravi" });
  addChecklistDocTypes(world);
  seedStandardJoining(world);
  world.attendanceSite.push({ id: "site-1", name: "Test Pune" });
  const built = hrWorldClient(world);
  client = built.client;
  raw = built.raw;
  gate.onboardingOn = true;
  gate.documentsOn = true;
  notices.inApp = [];
  notices.digest = [];
  mail.sent = 0;
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("starting a pre-joiner's checklist (D10, D13)", () => {
  it("HR starts Standard joining for pre-joiner Asha: due dates from her planned date, the manager assigned, EMPLOYEE tasks unassigned in the HR queue, one audit row", async () => {
    const asha = addPreJoiner();
    const view = await start(asha);
    await settle();

    const row = runRow(view.id);
    expect(row).toMatchObject({ subjectUserId: null, preJoinerId: asha, status: "OPEN", openKey: `ONBOARDING:prejoiner:${asha}`, startedById: "hal" });
    expect(dayOf(row.anchorDate)).toBe(PLANNED);
    const copied = runTasks(view.id);
    expect(copied).toHaveLength(11);
    // Every due date is the planned date + the template offset.
    expect(copied.map((t) => dayOf(t.dueDate))).toEqual(["2027-01-01", "2027-01-02", "2027-01-04", "2027-01-04", "2027-01-07", "2027-01-09", "2027-01-11", "2027-01-11", "2027-01-11", "2027-01-18", "2027-02-03"]);
    // MANAGER tasks to her manager; EMPLOYEE tasks (no account yet) and the unnamed owners to the HR queue (D10, spec 3.6).
    for (const t of copied) {
      expect(t.assigneeId, t.title).toBe(t.ownerRole === "MANAGER" ? "ravi" : null);
      expect(t.assigneeSource).toBe("AUTO");
    }
    expect(audits()).toEqual([expect.objectContaining({ action: "hr.checklist_started", entityId: view.id, actorId: "hal" })]);
    expect(audits()[0].metadata).toEqual({ runId: view.id, templateId: SEED_TEMPLATE_ID, templateVersion: 1 });
    // The view names the pre-joiner as the subject, with no avatar.
    expect(view.subject).toEqual({ id: asha, name: NAME, avatarUrl: null, active: true, preJoiner: true });
    expect(view.anchorDate).toBe(PLANNED);
    // The assigned notice goes after the commit to the manager only.
    expect(notices.inApp).toEqual([{ userIds: ["ravi"], category: "hr.checklist_assigned" }]);
  });

  it("a second start for her is 409 HR_CHECKLIST_RUN_EXISTS; a start for a WITHDRAWN or JOINED pre-joiner is 409 HR_PRE_JOINER_CLOSED; a planned date 31 days ago is HR_CHECKLIST_ANCHOR_PAST", async () => {
    const asha = addPreJoiner();
    await start(asha);
    const before = world.hrChecklistRun.length;
    const again = await refusedWith(start(asha));
    expect([again.statusCode, again.code]).toEqual([409, "HR_CHECKLIST_RUN_EXISTS"]);
    expect(world.hrChecklistRun).toHaveLength(before);

    const withdrawn = addPreJoiner({ status: "WITHDRAWN", withdrawnAt: new Date(), withdrawReason: "NO_SHOW" });
    const joined = addPreJoiner({ status: "JOINED", userId: "ivan" });
    for (const id of [withdrawn, joined]) {
      const closed = await refusedWith(start(id));
      expect([closed.statusCode, closed.code, closed.message]).toEqual([409, "HR_PRE_JOINER_CLOSED", "This joiner has already joined or withdrawn."]);
    }
    const old = addPreJoiner({ plannedJoinDate: day("2026-11-14") });
    const past = await refusedWith(start(old));
    expect([past.statusCode, past.code]).toEqual([422, "HR_CHECKLIST_ANCHOR_PAST"]);
    // Exactly 30 days ago still starts.
    const edge = addPreJoiner({ plannedJoinDate: day("2026-11-15") });
    await expect(start(edge)).resolves.toMatchObject({ anchorDate: "2026-11-15" });

    const unknown = await refusedWith(start("no-such-joiner"));
    expect([unknown.statusCode, unknown.code]).toEqual([404, "HR_PRE_JOINER_NOT_FOUND"]);
    // Without hr:manage + hr:view: the checklist gate.
    const forbidden = await refusedWith(start(asha, actor("vera", "HR", ["hr:view"])));
    expect([forbidden.statusCode, forbidden.code]).toEqual([403, "HR_CHECKLIST_FORBIDDEN"]);
    // The onboarding module off: no start.
    gate.onboardingOn = false;
    const off = await refusedWith(start(addPreJoiner()));
    expect([off.statusCode, off.code]).toEqual([403, "HRMS_MODULE_OFF"]);
  });

  it("a DONE joining checklist refuses a second start with 422 HR_PRE_JOINER_HAS_CHECKLIST, read after the pre-joiner's share lock; a CANCELLED one does not (final review SHOULD-FIX 1)", async () => {
    const asha = addPreJoiner();
    addRun(world, { preJoinerId: asha, anchorDate: PLANNED, status: "CANCELLED", tasks: [] });
    const fresh = await start(asha);
    expect(runRow(fresh.id).status).toBe("OPEN");

    const ben = addPreJoiner();
    addRun(world, { preJoinerId: ben, anchorDate: PLANNED, status: "DONE", tasks: [{ dueDate: PLANNED, status: "DONE" }] });
    const before = world.hrChecklistRun.length;
    const auditsBefore = audits().length;
    raw.length = 0;
    const refused = await refusedWith(start(ben));
    expect([refused.statusCode, refused.code, refused.message]).toEqual([422, "HR_PRE_JOINER_HAS_CHECKLIST", "This joiner already has a joining checklist."]);
    expect(world.hrChecklistRun).toHaveLength(before);
    expect(audits()).toHaveLength(auditsBefore);
    // Refused under the pre-joiner's share lock, before the template is locked.
    const sqls = raw.map((r) => r.sql);
    expect(sqls.some((s) => s.includes("HrPreJoiner") && s.includes("LOCK IN SHARE MODE"))).toBe(true);
    expect(sqls.some((s) => s.includes("HrChecklistTemplate"))).toBe(false);
  });

  it("the pre-joiner is checked again under its lock: withdrawn between the early read and the transaction is 409 HR_PRE_JOINER_CLOSED, and nothing is written", async () => {
    const asha = addPreJoiner();
    const original = client.$transaction;
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
      client.$transaction = original;
      preJoinerRow(asha).status = "WITHDRAWN";
      return original(fn);
    };
    const closed = await refusedWith(start(asha));
    expect(closed.code).toBe("HR_PRE_JOINER_CLOSED");
    expect(world.hrChecklistRun).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("the start locks the pre-joiner LOCK IN SHARE MODE before the template, and never a User row FOR UPDATE (D13)", async () => {
    const asha = addPreJoiner();
    await start(asha);
    const locks = raw.map((r) => r.sql);
    const preJoinerLock = locks.findIndex((sql) => /FROM `HrPreJoiner`.*LOCK IN SHARE MODE/.test(sql));
    const templateLock = locks.findIndex((sql) => /FROM `HrChecklistTemplate`.*LOCK IN SHARE MODE/.test(sql));
    const actorLock = locks.findIndex((sql) => /FROM `User`.*LOCK IN SHARE MODE/.test(sql));
    expect(preJoinerLock).toBe(0);
    expect(templateLock).toBeGreaterThan(preJoinerLock);
    expect(actorLock).toBeGreaterThan(templateLock);
    expect(raw[preJoinerLock].values).toEqual([asha]);
    expect(raw[actorLock].values).toEqual(["hal"]);
    expect(locks.some((sql) => /`User`.*FOR UPDATE/.test(sql))).toBe(false);
    expect(locks.some((sql) => /`HrPreJoiner`.*FOR UPDATE/.test(sql))).toBe(false);
  });

  it("the pre-joiner and user open keys never collide, and a 191-plus key is hashed", async () => {
    expect(keys.hrChecklistPreJoinerOpenKey("ONBOARDING", "x1")).toBe("ONBOARDING:prejoiner:x1");
    expect(keys.hrChecklistOpenKey("ONBOARDING", "x1")).toBe("ONBOARDING:user:x1");
    const long = "p".repeat(185);
    const hashed = keys.hrChecklistPreJoinerOpenKey("ONBOARDING", long);
    expect(hashed).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashed).toBe(keys.hrChecklistPreJoinerOpenKey("ONBOARDING", long));
    expect(hashed).not.toBe(keys.hrChecklistOpenKey("ONBOARDING", long));
    // A pre-joiner whose id is a user's id: both open runs exist side by side.
    addPreJoiner({ id: "ivan" });
    await run(() => runs.startHrChecklistRun(HR(), { templateId: SEED_TEMPLATE_ID, subjectUserId: "ivan" }));
    await start("ivan");
    expect(world.hrChecklistRun.map((r) => r.openKey).sort()).toEqual(["ONBOARDING:prejoiner:ivan", "ONBOARDING:user:ivan"]);
  });

  it("hrChecklistSubjectOf throws on a run with both subjects or neither", () => {
    expect(subject.hrChecklistSubjectOf({ subjectUserId: "u1", preJoinerId: null })).toEqual({ kind: "user", id: "u1" });
    expect(subject.hrChecklistSubjectOf({ subjectUserId: null, preJoinerId: "p1" })).toEqual({ kind: "preJoiner", id: "p1" });
    expect(() => subject.hrChecklistSubjectOf({ subjectUserId: "u1", preJoinerId: "p1" })).toThrow("HR_CHECKLIST_SUBJECT_INVALID");
    expect(() => subject.hrChecklistSubjectOf({ subjectUserId: null, preJoinerId: null })).toThrow("HR_CHECKLIST_SUBJECT_INVALID");
  });
});

describe("tasks and views of a pre-joiner's run (D10)", () => {
  it("an EMPLOYEE task of a pre-joiner run cannot be given to anyone (null included); HR completes and skips it with hr:manage", async () => {
    const asha = addPreJoiner();
    const view = await start(asha);
    const bank = taskTitled(view.id, "Fill in your bank");
    const policies = taskTitled(view.id, "Read and accept");
    for (const assigneeId of ["ravi", "hal", null]) {
      const refused = await refusedWith(run(() => tasks.editHrChecklistTask(HR(), bank.id, { assigneeId })));
      expect([refused.statusCode, refused.code]).toEqual([422, "HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK"]);
    }
    expect(taskTitled(view.id, "Fill in your bank").assigneeId).toBeNull();
    // A MANAGER task can still be reassigned by hand.
    const checkIn = taskTitled(view.id, "First-week check-in");
    await run(() => tasks.editHrChecklistTask(HR(), checkIn.id, { assigneeId: "mona" }));
    expect(taskTitled(view.id, "First-week check-in")).toMatchObject({ assigneeId: "mona", assigneeSource: "MANUAL" });

    const done = await run(() => tasks.completeHrChecklistTask(HR(), bank.id, {}));
    expect(done.task.status).toBe("DONE");
    expect(taskTitled(view.id, "Fill in your bank")).toMatchObject({ status: "DONE", doneById: "hal", assigneeId: null });
    const skipped = await run(() => tasks.skipHrChecklistTask(HR(), policies.id, { note: "Test done on paper" }));
    expect(skipped.task.status).toBe("SKIPPED");
    // The task view offers HR every power (no own-run rule for a pre-joiner run).
    const runView = await run(() => views.getHrChecklistRun(HR(), view.id));
    expect(runView.tasks.find((t) => t.id === bank.id)?.can.reopen).toBe(true);
    expect(runView.can.cancel).toBe(true);
    // The manager may not act on an EMPLOYEE task (it is not theirs): the not-found 404.
    const notTheirs = await refusedWith(run(() => tasks.completeHrChecklistTask(RAVI(), taskTitled(view.id, "Share your address").id, {})));
    expect(notTheirs.code).toBe("HR_CHECKLIST_TASK_NOT_FOUND");
  });

  it("the run and unassigned views show the pre-joiner as subject with preJoiner true and no avatar; no personal email or phone anywhere in the JSON", async () => {
    const asha = addPreJoiner();
    const started = await start(asha);
    const single = await run(() => views.getHrChecklistRun(HR(), started.id));
    const page = await run(() => views.listHrChecklistRuns(HR(), {}));
    const queue = await run(() => views.listUnassignedHrChecklistTasks(HR(), {}));
    const mine = await run(() => views.listMyHrChecklistTasks(RAVI()));
    const expected = { id: asha, name: NAME, avatarUrl: null, active: true, preJoiner: true };
    expect(single.subject).toEqual(expected);
    expect(page.items.find((i) => i.id === started.id)?.subject).toEqual(expected);
    expect(queue.items.length).toBeGreaterThan(0);
    for (const item of queue.items) expect(item.subject).toEqual(expected);
    // Her EMPLOYEE tasks are in HR's queue.
    expect(queue.items.filter((i) => i.task.ownerRole === "EMPLOYEE")).toHaveLength(5);
    // The manager's My tasks: her two check-ins, her name only.
    expect(mine.items.map((i) => i.task.title)).toEqual(["First-week check-in", "30-day check-in"]);
    expect(mine.items[0].subject).toEqual({ id: asha, name: NAME, avatarUrl: null });
    const json = JSON.stringify({ single, page, queue, mine });
    expect(json).not.toContain(EMAIL);
    expect(json).not.toContain(PHONE);
    expect(json).not.toContain("asha.personal");
  });

  it("a PAN task on a pre-joiner run reads her pre-joiner documents: missing, uploaded, then verified", async () => {
    const asha = addPreJoiner();
    const other = addPreJoiner({ name: "Ravi Test Joiner" });
    const started = await start(asha);
    const pan = taskTitled(started.id, "Share your PAN card");
    const stateOf = async () => (await run(() => views.getHrChecklistRun(HR(), started.id))).tasks.find((t) => t.id === pan.id)?.documentRequirement;
    expect(await stateOf()).toEqual({ typeName: "PAN card", state: "missing" });
    // Another pre-joiner's verified PAN, or a user's whose id is hers, says nothing about hers.
    addPreJoinerDocument(other, TYPE.pan, "VERIFIED");
    world.hrDocument.push({ ...world.hrDocument.at(-1)!, id: "doc-user", preJoinerId: null, userId: asha });
    expect((await stateOf())?.state).toBe("missing");
    addPreJoinerDocument(asha, TYPE.pan, "PENDING");
    expect((await stateOf())?.state).toBe("uploaded");
    // Completing it waits for the check (D9).
    const missing = await refusedWith(run(() => tasks.completeHrChecklistTask(HR(), pan.id, {})));
    expect(missing.code).toBe("HR_CHECKLIST_DOCUMENT_MISSING");
    world.hrDocument.find((d) => d.preJoinerId === asha)!.status = "VERIFIED";
    expect((await stateOf())?.state).toBe("verified");
    await expect(run(() => tasks.completeHrChecklistTask(HR(), pan.id, {}))).resolves.toMatchObject({ task: { status: "DONE" } });
  });

  it("reopening a task of her DONE run restores the pre-joiner open key and resyncs through the pre-joiner sync", async () => {
    const asha = addPreJoiner();
    const { runId, taskIds } = addRun(world, {
      preJoinerId: asha,
      anchorDate: PLANNED,
      status: "DONE",
      tasks: [{ ownerRole: "HR", assigneeId: null, offsetDays: 0, dueDate: PLANNED, status: "DONE", doneById: "hal" }]
    });
    // Her planned date moved while the run was finished: the resync after the reopen brings the run up to date.
    preJoinerRow(asha).plannedJoinDate = day("2027-01-11");
    const out = await run(() => tasks.reopenHrChecklistTask(HR(), taskIds[0]));
    expect(out.runStatus).toBe("OPEN");
    expect(runRow(runId)).toMatchObject({ status: "OPEN", openKey: `ONBOARDING:prejoiner:${asha}` });
    expect(dayOf(runRow(runId).anchorDate)).toBe("2027-01-11");
    expect(dayOf(world.hrChecklistTask.find((t) => t.id === taskIds[0])!.dueDate)).toBe("2027-01-11");
  });
});

describe("reopening a closed pre-joiner's run (review fix)", () => {
  for (const status of ["WITHDRAWN", "JOINED"] as const) {
    it(`a task of a DONE run is never reopened once the pre-joiner is ${status}: 409 HR_PRE_JOINER_CLOSED, nothing written, can.reopen false`, async () => {
      const asha = addPreJoiner(status === "JOINED" ? { status, userId: "ivan" } : { status, withdrawnAt: new Date(), withdrawReason: "NO_SHOW" });
      const { runId, taskIds } = addRun(world, {
        preJoinerId: asha,
        anchorDate: PLANNED,
        status: "DONE",
        tasks: [{ ownerRole: "HR", assigneeId: null, offsetDays: 0, dueDate: PLANNED, status: "DONE", doneById: "hal" }]
      });
      const before = JSON.stringify({ runs: world.hrChecklistRun, tasks: world.hrChecklistTask, audit: world.auditLog });
      const refused = await refusedWith(run(() => tasks.reopenHrChecklistTask(HR(), taskIds[0])));
      expect([refused.statusCode, refused.code, refused.message]).toEqual([409, "HR_PRE_JOINER_CLOSED", "This joiner has already joined or withdrawn."]);
      expect(JSON.stringify({ runs: world.hrChecklistRun, tasks: world.hrChecklistTask, audit: world.auditLog })).toBe(before);
      expect(runRow(runId)).toMatchObject({ status: "DONE", openKey: null });
      // No pre-joiner lock: the D13 order (pre-joiner before run) is never reversed.
      expect(raw.some((r) => /`HrPreJoiner`/.test(r.sql))).toBe(false);
      const view = await run(() => views.getHrChecklistRun(HR(), runId));
      expect(view.tasks[0].can.reopen).toBe(false);
    });
  }

  it("an OFFERED pre-joiner's DONE run still reopens, and its view offers it", async () => {
    const asha = addPreJoiner();
    const { runId, taskIds } = addRun(world, {
      preJoinerId: asha,
      anchorDate: PLANNED,
      status: "DONE",
      tasks: [{ ownerRole: "HR", assigneeId: null, offsetDays: 0, dueDate: PLANNED, status: "DONE", doneById: "hal" }]
    });
    expect((await run(() => views.getHrChecklistRun(HR(), runId))).tasks[0].can.reopen).toBe(true);
    await expect(run(() => tasks.reopenHrChecklistTask(HR(), taskIds[0]))).resolves.toMatchObject({ runStatus: "OPEN" });
  });

  it("a pre-joiner start refuses any kind but ONBOARDING with 422 HR_CHECKLIST_KIND_UNAVAILABLE", async () => {
    const asha = addPreJoiner();
    world.hrChecklistTemplate.push({ ...world.hrChecklistTemplate[0], id: EXIT_TEMPLATE_ID, code: null, kind: "OFFBOARDING", name: "Test exit" });
    const refused = await refusedWith(start(asha, HR(), EXIT_TEMPLATE_ID));
    expect([refused.statusCode, refused.code]).toEqual([422, "HR_CHECKLIST_KIND_UNAVAILABLE"]);
    expect(world.hrChecklistRun).toHaveLength(0);
  });
});

describe("the pre-joiner sync and the reconcile (D11, Review Focus 3)", () => {
  it("a planned date moved 14 days moves her open tasks; DONE ones keep theirs; a manager change moves the AUTO manager tasks (Review Focus 3)", async () => {
    const asha = addPreJoiner();
    const started = await start(asha);
    const welcome = taskTitled(started.id, "Send the welcome");
    await run(() => tasks.completeHrChecklistTask(HR(), welcome.id, {}));
    const thirty = taskTitled(started.id, "30-day check-in");
    // HR gives the 30-day check-in to Hana by hand: it no longer follows the manager.
    await run(() => tasks.editHrChecklistTask(HR(), thirty.id, { assigneeId: "hana" }));
    audits().splice(0);
    world.auditLog.splice(0);

    // Through the real pre-joiner edit: its post-commit hook is the pre-joiner sync.
    await run(() => preJoiners.updateHrPreJoiner(HR(), asha, { plannedJoinDate: "2027-01-18" }));
    expect(dayOf(runRow(started.id).anchorDate)).toBe("2027-01-18");
    expect(dayOf(taskTitled(started.id, "Send the welcome").dueDate)).toBe("2027-01-01");
    expect(dayOf(taskTitled(started.id, "Prepare the laptop").dueDate)).toBe("2027-01-16");
    expect(dayOf(taskTitled(started.id, "First-week check-in").dueDate)).toBe("2027-01-23");
    expect(dayOf(taskTitled(started.id, "30-day check-in").dueDate)).toBe("2027-02-17");
    const redated = audits().filter((a) => a.action === "hr.checklist_redated");
    expect(redated).toHaveLength(1);
    expect(redated[0]).toMatchObject({ actorType: "SYSTEM", actorLabel: "hr-checklist-sync", entityId: started.id, metadata: { runId: started.id, tasks: 10 } });
    expect(redated[0].actorId ?? null).toBeNull();

    // Her manager changes: the AUTO manager task follows; the one HR gave by hand stays.
    await run(() => preJoiners.updateHrPreJoiner(HR(), asha, { managerId: "mona" }));
    await settle();
    expect(taskTitled(started.id, "First-week check-in")).toMatchObject({ assigneeId: "mona", assigneeSource: "AUTO" });
    expect(taskTitled(started.id, "30-day check-in")).toMatchObject({ assigneeId: "hana", assigneeSource: "MANUAL" });
    expect(audits().filter((a) => a.action === "hr.checklist_task_reassigned").map((a) => a.metadata.reason)).toEqual(["manager_changed"]);
    expect(notices.inApp.at(-1)).toEqual({ userIds: ["mona"], category: "hr.checklist_assigned" });
    // An inactive manager: the AUTO task goes to the HR queue.
    preJoinerRow(asha).managerId = "gone";
    await run(() => subject.syncHrPreJoinerChecklist(asha));
    expect(taskTitled(started.id, "First-week check-in").assigneeId).toBeNull();
    // The EMPLOYEE tasks never moved off the queue.
    expect(runTasks(started.id).filter((t) => t.ownerRole === "EMPLOYEE").every((t) => t.assigneeId === null)).toBe(true);
    // No audit row carries a date, a name or a personal detail.
    const json = JSON.stringify(world.auditLog);
    for (const secret of [NAME, EMAIL, PHONE, "2027-01-18"]) expect(json).not.toContain(secret);
  });

  it("the pre-joiner sync locks the pre-joiner LOCK IN SHARE MODE before the run FOR UPDATE", async () => {
    const asha = addPreJoiner();
    const started = await start(asha);
    raw.splice(0);
    preJoinerRow(asha).plannedJoinDate = day("2027-01-10");
    await expect(run(() => subject.syncHrPreJoinerChecklist(asha))).resolves.toEqual({ runs: 1, redated: 11, reassigned: 0 });
    const sqls = raw.map((r) => r.sql);
    expect(sqls[0]).toMatch(/FROM `HrPreJoiner`.*LOCK IN SHARE MODE/);
    expect(raw[0].values).toEqual([asha]);
    expect(sqls[1]).toMatch(/FROM `HrChecklistRun`.*FOR UPDATE/);
    expect(raw[1].values).toEqual([started.id]);
    expect(sqls.some((sql) => /`User`/.test(sql))).toBe(false);
    // The safe form never throws, and logs the id and a code only.
    vi.spyOn(client.hrChecklistRun, "findMany").mockRejectedValueOnce(Object.assign(new Error(`boom ${EMAIL}`), { code: "P1001" }));
    await expect(run(() => subject.syncHrPreJoinerChecklistSafely(asha))).resolves.toBeUndefined();
    expect(logged.at(-1)).toBe(`[hr-checklist-sync] ${asha}: P1001`);
  });

  it("a run moved to a user meanwhile is left alone by the pre-joiner sync", async () => {
    const asha = addPreJoiner();
    const started = await start(asha);
    preJoinerRow(asha).plannedJoinDate = day("2027-01-10");
    // The conversion moved the run after the sync's plain read: re-read under the lock, it is no longer hers.
    const original = client.$transaction;
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
      client.$transaction = original;
      Object.assign(runRow(started.id), { preJoinerId: null, subjectUserId: "ivan", openKey: "ONBOARDING:user:ivan" });
      return original(fn);
    };
    await expect(run(() => subject.syncHrPreJoinerChecklist(asha))).resolves.toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(dayOf(runRow(started.id).anchorDate)).toBe(PLANNED);
  });

  it("reconcile repairs a pre-joiner run whose hook was missed", async () => {
    const asha = addPreJoiner();
    const started = await start(asha);
    // Both changed with no hook (a write nobody wired): the planned date and the manager.
    Object.assign(preJoinerRow(asha), { plannedJoinDate: day("2027-01-11"), managerId: "mona" });
    const counts = await run(() => sync.reconcileHrChecklistRuns());
    expect(counts).toEqual({ runs: 1, redated: 11, reassigned: 2 });
    expect(dayOf(runRow(started.id).anchorDate)).toBe("2027-01-11");
    expect(runTasks(started.id).filter((t) => t.ownerRole === "MANAGER").map((t) => t.assigneeId)).toEqual(["mona", "mona"]);
    // In the D13 order: the pre-joiner, then the run.
    const sqls = raw.map((r) => r.sql);
    const share = sqls.findLastIndex((sql) => /FROM `HrPreJoiner`.*LOCK IN SHARE MODE/.test(sql));
    const runLock = sqls.findLastIndex((sql) => /FROM `HrChecklistRun`.*FOR UPDATE/.test(sql));
    expect(share).toBeGreaterThanOrEqual(0);
    expect(runLock).toBeGreaterThan(share);
    // Nothing drifted: a second reconcile writes nothing.
    const audited = world.auditLog.length;
    await expect(run(() => sync.reconcileHrChecklistRuns())).resolves.toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(world.auditLog).toHaveLength(audited);
  });
});

describe("a run whose pre-joiner is gone (review fix)", () => {
  it("the reconcile skips it quietly: no error logged, nothing written", async () => {
    const { runId } = addRun(world, {
      preJoinerId: "gone-joiner",
      anchorDate: PLANNED,
      tasks: [{ ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2027-01-09" }]
    });
    const before = JSON.stringify({ runs: world.hrChecklistRun, tasks: world.hrChecklistTask, audit: world.auditLog });
    await expect(run(() => sync.reconcileHrChecklistRuns())).resolves.toEqual({ runs: 1, redated: 0, reassigned: 0 });
    expect(JSON.stringify({ runs: world.hrChecklistRun, tasks: world.hrChecklistTask, audit: world.auditLog })).toBe(before);
    expect(logged.filter((l) => l.includes("[hr-checklist-sync]"))).toEqual([]);
    expect(runRow(runId).status).toBe("OPEN");
  });
});

describe("withdraw and conversion (D3, D9, D10)", () => {
  it("withdrawing cancels her open run; its tasks leave the manager's My tasks, the Unassigned list and the digest (Review Focus 3)", async () => {
    // A planned date in the past, so some tasks are overdue for the digest.
    const asha = addPreJoiner({ plannedJoinDate: day("2026-12-01") });
    const started = await start(asha);
    expect((await run(() => views.listMyHrChecklistTasks(RAVI()))).items).toHaveLength(2);
    expect((await run(() => views.listUnassignedHrChecklistTasks(HR(), {}))).items.length).toBeGreaterThan(0);

    await run(() => preJoiners.withdrawHrPreJoiner(HR(), asha, { reason: "DECLINED_OFFER" }));
    const row = runRow(started.id);
    expect(row).toMatchObject({ status: "CANCELLED", cancelledById: "hal", cancelReason: null, openKey: null });
    expect(row.cancelledAt).toBeInstanceOf(Date);
    const cancelled = audits().filter((a) => a.action === "hr.checklist_cancelled");
    expect(cancelled).toEqual([expect.objectContaining({ entityId: started.id, actorId: "hal", metadata: { runId: started.id } })]);
    // The cancel ran inside the withdraw's transaction, after the pre-joiner's FOR UPDATE.
    const sqls = raw.map((r) => r.sql);
    expect(sqls.findLastIndex((sql) => /`HrChecklistRun`.*FOR UPDATE/.test(sql))).toBeGreaterThan(sqls.findLastIndex((sql) => /`HrPreJoiner`.*FOR UPDATE/.test(sql)));

    expect((await run(() => views.listMyHrChecklistTasks(RAVI()))).items).toEqual([]);
    expect((await run(() => views.listUnassignedHrChecklistTasks(HR(), {}))).items).toEqual([]);
    await expect(run(() => digest.runHrChecklistDigest(new Date("2026-12-15T12:00:00Z")))).resolves.toMatchObject({ claimed: 0, assigneeNotices: 0, hrNotices: 0 });
    expect(notices.digest).toEqual([]);
  });

  it("an OPEN run left on a WITHDRAWN pre-joiner (a missed cancel) is nobody's work; an active pre-joiner's overdue tasks are reminded", async () => {
    const active = addPreJoiner({ plannedJoinDate: day("2026-12-01") });
    const gone = addPreJoiner({ status: "WITHDRAWN", withdrawnAt: new Date("2026-12-10T00:00:00Z"), withdrawReason: "NO_SHOW", plannedJoinDate: day("2026-12-01") });
    addRun(world, {
      preJoinerId: gone,
      anchorDate: "2026-12-01",
      tasks: [
        { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-06" },
        { ownerRole: "EMPLOYEE", assigneeId: null, offsetDays: 0, dueDate: "2026-12-01" }
      ]
    });
    expect((await run(() => views.listMyHrChecklistTasks(RAVI()))).items).toEqual([]);
    expect((await run(() => views.listUnassignedHrChecklistTasks(HR(), {}))).items).toEqual([]);
    const none = await run(() => digest.runHrChecklistDigest(new Date("2026-12-15T12:00:00Z")));
    expect(none).toMatchObject({ claimed: 0, assigneeNotices: 0, hrNotices: 0 });

    const { runId } = addRun(world, {
      preJoinerId: active,
      anchorDate: "2026-12-01",
      tasks: [
        { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2026-12-06" },
        { ownerRole: "EMPLOYEE", assigneeId: null, offsetDays: 0, dueDate: "2026-12-01" }
      ]
    });
    const counts = await run(() => digest.runHrChecklistDigest(new Date("2026-12-15T12:00:00Z")));
    // The manager for theirs, and HR for the joiner's task in the queue.
    expect(counts).toMatchObject({ claimed: 2, assigneeNotices: 1 });
    expect(counts.hrNotices).toBeGreaterThan(0);
    expect(notices.digest.map((n) => n.userId)).toContain("ravi");
    expect(JSON.stringify(notices.digest)).not.toContain(NAME);
    expect(runTasks(runId).every((t) => dayOf(t.lastRemindedOn) === "2026-12-15")).toBe(true);
  });

  it("moveHrChecklistRunToUserTx re-owns the run, re-keys it, re-dates the open tasks to the join date, gives the open unassigned EMPLOYEE tasks to the new user, keeps DONE tasks as they were, and audits hr.checklist_moved", async () => {
    const asha = addPreJoiner({ status: "ACCEPTED" });
    const started = await start(asha);
    const bank = taskTitled(started.id, "Fill in your bank");
    await run(() => tasks.completeHrChecklistTask(HR(), bank.id, {}));
    const doneBefore = { ...taskTitled(started.id, "Fill in your bank") };
    // A reminder already went for one open task: the move restarts its clock.
    taskTitled(started.id, "Share your address").lastRemindedOn = day("2026-12-14");
    addHrUser(world, { id: "asha-u", role: "EMPLOYEE", name: NAME, managerId: "ravi" });
    world.auditLog.splice(0);

    raw.splice(0);
    const out = await run(() => client.$transaction((tx: any) => subject.moveHrChecklistRunToUserTx(tx, started.id, asha, "asha-u", "2027-01-06", "hal")));
    expect(out).toEqual({ assigneeIds: ["asha-u"] });
    // The move takes the run's lock itself.
    expect(raw[0]).toEqual({ sql: expect.stringMatching(/FROM `HrChecklistRun`.*FOR UPDATE/), values: [started.id] });
    const row = runRow(started.id);
    expect(row).toMatchObject({ subjectUserId: "asha-u", preJoinerId: null, openKey: "ONBOARDING:user:asha-u", status: "OPEN" });
    expect(dayOf(row.anchorDate)).toBe("2027-01-06");
    for (const t of runTasks(started.id)) {
      if (t.id === bank.id) continue;
      // Every open task moved by the two days between the planned and the actual join date.
      expect(dayOf(t.dueDate), t.title).toBe(dayOf(new Date(day(PLANNED).getTime() + (t.offsetDays + 2) * 86_400_000)));
      expect(t.lastRemindedOn, t.title).toBeNull();
      if (t.ownerRole === "EMPLOYEE") expect(t, t.title).toMatchObject({ assigneeId: "asha-u", assigneeSource: "AUTO" });
      if (t.ownerRole === "MANAGER") expect(t.assigneeId).toBe("ravi");
      if (["HR", "IT", "ADMIN", "FINANCE"].includes(t.ownerRole)) expect(t.assigneeId).toBeNull();
    }
    // The task HR did on her behalf stays as HR did it.
    expect(taskTitled(started.id, "Fill in your bank")).toMatchObject({ status: "DONE", doneById: "hal", assigneeId: null, dueDate: doneBefore.dueDate });
    expect(world.auditLog).toEqual([expect.objectContaining({ action: "hr.checklist_moved", entity: "HrChecklistRun", entityId: started.id, actorId: "hal", metadata: { runId: started.id } })]);
    // She now sees her own tasks on My work, and the run lists under her account.
    const mine = await run(() => views.listMyHrChecklistTasks(actor("asha-u", "EMPLOYEE")));
    // Her four open EMPLOYEE tasks (HR did the fifth on her behalf).
    expect(mine.items.length).toBe(4);
    const view = await run(() => views.getHrChecklistRun(HR(), started.id));
    expect(view.subject).toEqual({ id: "asha-u", name: NAME, avatarUrl: null, active: true, preJoiner: false });
    // Her user sync now drives the run.
    world.user.find((u) => u.id === "asha-u")!.joinDate = day("2027-01-08");
    await run(() => sync.syncHrChecklistSubject("asha-u"));
    expect(dayOf(runRow(started.id).anchorDate)).toBe("2027-01-08");
  });

  it("a DONE run is only re-owned: no open key, no re-dating, no task change, audited hr.checklist_moved", async () => {
    const asha = addPreJoiner({ status: "ACCEPTED" });
    const { runId, taskIds } = addRun(world, {
      preJoinerId: asha,
      anchorDate: PLANNED,
      status: "DONE",
      tasks: [
        { ownerRole: "EMPLOYEE", assigneeId: null, offsetDays: 0, dueDate: PLANNED, status: "DONE", doneById: "hal" },
        { ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2027-01-09", status: "SKIPPED", note: "Test not needed" }
      ]
    });
    const tasksBefore = JSON.stringify(runTasks(runId));
    world.auditLog.splice(0);
    const out = await run(() => client.$transaction((tx: any) => subject.moveHrChecklistRunToUserTx(tx, runId, asha, "ivan", "2027-01-10", "hal")));
    expect(out).toEqual({ assigneeIds: [] });
    const row = runRow(runId);
    expect(row).toMatchObject({ subjectUserId: "ivan", preJoinerId: null, openKey: null, status: "DONE" });
    expect(dayOf(row.anchorDate)).toBe(PLANNED);
    expect(JSON.stringify(runTasks(runId))).toBe(tasksBefore);
    expect(taskIds).toHaveLength(2);
    expect(world.auditLog).toEqual([expect.objectContaining({ action: "hr.checklist_moved", entityId: runId, metadata: { runId } })]);
  });

  it("the move refuses a CANCELLED run, a user's run and another pre-joiner's run, and writes nothing", async () => {
    const asha = addPreJoiner();
    const other = addPreJoiner();
    const cancelled = addRun(world, { preJoinerId: asha, anchorDate: PLANNED, status: "CANCELLED", tasks: [] });
    const users = addRun(world, { subjectUserId: "ivan", anchorDate: "2026-12-20", tasks: [] });
    const theirs = addRun(world, { preJoinerId: other, anchorDate: PLANNED, tasks: [] });
    const move = (runId: string) => run(() => client.$transaction((tx: any) => subject.moveHrChecklistRunToUserTx(tx, runId, asha, "ivan", PLANNED, "hal")));
    const closed = await refusedWith(move(cancelled.runId));
    expect(closed.code).toBe("HR_CHECKLIST_RUN_CLOSED");
    await expect(move(users.runId)).rejects.toThrow("HR_CHECKLIST_SUBJECT_INVALID");
    await expect(move(theirs.runId)).rejects.toThrow("HR_CHECKLIST_SUBJECT_INVALID");
    expect(runRow(users.runId)).toMatchObject({ subjectUserId: "ivan", preJoinerId: null });
    expect(runRow(theirs.runId)).toMatchObject({ subjectUserId: null, preJoinerId: other, status: "OPEN" });
    expect(runRow(cancelled.runId)).toMatchObject({ subjectUserId: null, preJoinerId: asha });
    expect(audits("hr.checklist_moved")).toHaveLength(0);
  });

  it("cancelHrPreJoinerRunsTx leaves other pre-joiners' runs and closed runs alone", async () => {
    const asha = addPreJoiner();
    const other = addPreJoiner();
    const mine = await start(asha);
    const theirs = await start(other);
    const done = addRun(world, { preJoinerId: asha, anchorDate: PLANNED, status: "DONE", tasks: [] });
    const out = await run(() => client.$transaction((tx: any) => subject.cancelHrPreJoinerRunsTx(tx, asha, "hana", "10.0.0.1")));
    expect(out).toEqual({ runIds: [mine.id] });
    expect(runRow(mine.id)).toMatchObject({ status: "CANCELLED", cancelledById: "hana" });
    expect(runRow(theirs.id).status).toBe("OPEN");
    expect(runRow(done.runId).status).toBe("DONE");
  });
});
