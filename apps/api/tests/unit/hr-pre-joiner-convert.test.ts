/**
 * HRMS phase 4b, Task 6: "Convert to employee" (services/hr-pre-joiners/pre-joiner-convert.ts; plan 4b D7, D8, D9, D13, Review
 * Focus 1, 2 and 4) against the in-memory tenant of tests/helpers/hr-change-world.ts through the REAL tenant context (runInTenant),
 * with the REAL user-create service (prepareUserCreate, insertUserTx, finishUserCreate), the REAL checklist engine and the REAL
 * document move.
 *
 * Mocked: the HRMS gate and status (mutable switches); the plan's seats (seatHeadroom, assertSeatAvailable and the seat sync, which
 * read the control plane); the control plane itself (the workspace name and sign-in policy); the workspace index; the set-password
 * link; the transactional mail dispatcher (recorded: the dev box sends REAL mail, so nothing here may reach a mailer, and the mailer
 * is mocked too); bcrypt (fast). The in-app notice goes through the REAL notify.service (dispatchInAppToMany spied through).
 * "Today" is pinned to 2026-12-15. Invented, masked data only: "Asha Test", asha.personal@example.com, +91 90000 00000.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addChecklistDocTypes, addRun, day, SEED_TEMPLATE_ID, seedStandardJoining, TYPE } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ onboardingOn: true }));
vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: true, onboarding: gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module === "onboarding" && !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

const flags = vi.hoisted(() => ({ inTx: false, controlInTx: 0 }));
const seats = vi.hoisted(() => ({ full: false, syncFails: false, syncs: 0 }));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const real = await importOriginal<typeof import("../../src/services/seats.service.js")>();
  const headroom = () => {
    if (flags.inTx) flags.controlInTx += 1;
    return { limit: 10, used: seats.full ? 10 : 9 };
  };
  return {
    ...real,
    seatHeadroom: vi.fn(async () => headroom()),
    assertSeatAvailable: vi.fn(async (n = 1, message?: (h: { limit: number; used: number }) => string) => {
      const h = headroom();
      if (h.used + n > h.limit) throw new Err(402, message ? message(h) : `Seat limit reached (${h.limit} seats on the current plan, all in use).`);
    }),
    syncSeatsAfterChange: vi.fn(async () => {
      seats.syncs += 1;
      if (seats.syncFails) throw Object.assign(new Error("billing down"), { code: "BILLING_DOWN" });
    })
  };
});

vi.mock("../../src/config/control-prisma.js", () => ({
  controlPrisma: {
    organization: {
      findUnique: vi.fn(async () => {
        if (flags.inTx) flags.controlInTx += 1;
        return { name: "Acme Test" };
      })
    },
    orgAuthMethod: { findUnique: vi.fn(async () => null) },
    orgUserDirectory: { upsert: vi.fn(async () => undefined), deleteMany: vi.fn(async () => undefined) }
  }
}));
const membership = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({
  rememberWorkspaceMembership: vi.fn(async (_org: string, email: string) => {
    membership.calls.push(email);
  }),
  forgetWorkspaceMembership: vi.fn(async () => undefined),
  tenantBaseUrl: () => "https://acme.timesphere.test"
}));
const LINK = "https://acme.timesphere.test/reset-password?token=t&welcome=1";
const links = vi.hoisted(() => ({ issued: [] as Array<{ userId: string; ttl: number }> }));
vi.mock("../../src/services/set-password-link.service.js", () => ({
  issueSetPasswordLink: vi.fn(async ({ id: userId }: { id: string }, ttl: number) => {
    links.issued.push({ userId, ttl });
    return "https://acme.timesphere.test/reset-password?token=t&welcome=1";
  })
}));
vi.mock("../../src/utils/security.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/security.js")>();
  return { ...actual, hashPassword: vi.fn(async (plain: string) => `$2b$04$fake.${plain.length}`) };
});

const mail = vi.hoisted(() => ({ sent: 0 }));
vi.mock("../../src/services/mail.service.js", () => ({
  sendMail: vi.fn(async () => {
    mail.sent += 1;
    return { ok: true, status: "SENT" };
  })
}));

/** The transactional mail recorded (never sent); the in-app notice spied through to the real one. */
const outbox = vi.hoisted(() => ({
  mails: [] as Array<{ to: string; templateKey: string; vars: Record<string, string>; sensitive?: boolean; inTx: boolean }>,
  fail: false,
  inApp: [] as Array<{ userIds: string[]; category: string }>
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchTransactional: vi.fn(async (args: { to: string; templateKey: string; vars: Record<string, string>; sensitive?: boolean }) => {
      outbox.mails.push({ to: args.to, templateKey: args.templateKey, vars: { ...args.vars }, sensitive: args.sensitive, inTx: flags.inTx });
      if (outbox.fail) return { ok: false, status: "FAILED", errorMessage: "550 mailbox asha.test@acme.example unavailable" };
      return { ok: true, status: "SENT", emailLogId: "log-1" };
    }),
    dispatchInAppToMany: vi.fn(async (args: { userIds: string[]; category: string; title: string; body: string; link?: string }) => {
      outbox.inApp.push({ userIds: [...args.userIds], category: args.category });
      return real.dispatchInAppToMany(args as never);
    })
  };
});

const convert = await import("../../src/services/hr-pre-joiners/pre-joiner-convert.js");

const ORG = "org-1";
const NAME = "Asha Test";
const EMAIL = "asha.personal@example.com";
const PHONE = "+91 90000 00000";
const WORK_EMAIL = "asha.test@acme.example";
const CODE = "EMP-T-0042";
const JOIN = "2026-12-21";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let logged: string[];

type Actor = { id: string; role: string; permissions: string[]; ip: string };
const actor = (id: string, role: string, keys?: string[]): Actor => ({ id, role, permissions: keys ?? permissionsOf(role), ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const ADMIN = () => actor("adam", "ADMIN", ["users:manage"]);
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const body = (over: Record<string, unknown> = {}) => ({ workEmail: WORK_EMAIL, employeeCode: CODE, joinDate: JOIN, ...over });
const doConvert = (id: string, b: Record<string, unknown> = body(), who: Actor = HR()) => run(() => convert.convertHrPreJoiner(who, id, b));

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
const preJoinerRow = (id: string) => world.hrPreJoiner.find((p) => p.id === id) as Record<string, any>;
const runRow = (id: string) => world.hrChecklistRun.find((r) => r.id === id) as Record<string, any>;
const runTasks = (runId: string) => world.hrChecklistTask.filter((t) => t.runId === runId).sort((a, b) => a.sortOrder - b.sortOrder);
const accountOf = (email = WORK_EMAIL) => world.user.find((u) => String(u.email).toLowerCase() === email) as Record<string, any> | undefined;

function addPreJoiner(over: Record<string, unknown> = {}): string {
  const id = (over.id as string | undefined) ?? `pj-${world.hrPreJoiner.length + 1}`;
  world.hrPreJoiner.push({
    id,
    name: NAME,
    personalEmail: EMAIL,
    phone: PHONE,
    plannedJoinDate: day("2027-01-04"),
    designation: "Test engineer",
    department: "Test team",
    managerId: "ravi",
    siteId: "site-1",
    employmentType: "FULL_TIME",
    status: "ACCEPTED",
    userId: null,
    acceptedAt: new Date("2026-12-05T00:00:00Z"),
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

function addPreJoinerDocument(preJoinerId: string, over: Record<string, unknown> = {}): string {
  const id = `doc-${world.hrDocument.length + 1}`;
  world.hrDocument.push({
    id,
    userId: null,
    preJoinerId,
    typeId: TYPE.pan,
    status: "PENDING",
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
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...over
  });
  return id;
}

/** Asha's open joining checklist, as HR started it on her planned date: two EMPLOYEE tasks HR has not done, one HR did, a manager task. */
function addOpenRun(preJoinerId: string) {
  return addRun(world, {
    preJoinerId,
    anchorDate: "2027-01-04",
    tasks: [
      { title: "Share your PAN card", ownerRole: "EMPLOYEE", offsetDays: 0, dueDate: "2027-01-04", requiresDocumentTypeId: TYPE.pan },
      { title: "Fill in your bank details", ownerRole: "EMPLOYEE", offsetDays: 3, dueDate: "2027-01-07" },
      { title: "Read the policies", ownerRole: "EMPLOYEE", offsetDays: 0, dueDate: "2027-01-04", status: "DONE", doneById: "hal", doneAt: new Date("2026-12-12T00:00:00Z") },
      { title: "First-week check-in", ownerRole: "MANAGER", assigneeId: "ravi", offsetDays: 5, dueDate: "2027-01-09" }
    ]
  });
}

/** A snapshot of every table a conversion writes, to prove a refusal wrote NOTHING. */
const snapshot = () =>
  JSON.stringify({
    user: world.user,
    userRole: world.userRole,
    employeeProfile: world.employeeProfile,
    hrDocument: world.hrDocument,
    hrChecklistRun: world.hrChecklistRun,
    hrChecklistTask: world.hrChecklistTask,
    hrPreJoiner: world.hrPreJoiner,
    auditLog: world.auditLog
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  addHrUser(world, { id: "gone", role: "MANAGER", name: "Gone Test", status: "INACTIVE" });
  world.attendanceSite.push({ id: "site-1", name: "Test Pune" });
  addChecklistDocTypes(world);
  seedStandardJoining(world);
  const built = hrWorldClient(world);
  client = built.client;
  raw = built.raw;
  const transaction = client.$transaction;
  client.$transaction = (fn: (tx: unknown) => Promise<unknown>) =>
    transaction(async (tx: unknown) => {
      flags.inTx = true;
      try {
        return await fn(tx);
      } finally {
        flags.inTx = false;
      }
    });
  gate.onboardingOn = true;
  seats.full = false;
  seats.syncFails = false;
  seats.syncs = 0;
  flags.inTx = false;
  flags.controlInTx = 0;
  membership.calls = [];
  links.issued = [];
  outbox.mails = [];
  outbox.fail = false;
  outbox.inApp = [];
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
  // The dev box sends real mail: no mailer is ever reached, and nothing is mailed inside a transaction.
  expect(mail.sent).toBe(0);
  expect(outbox.mails.every((m) => !m.inTx)).toBe(true);
  // The control plane is never read while a row is locked.
  expect(flags.controlInTx).toBe(0);
  // No personal email or phone in any log line (D2).
  for (const line of logged) {
    expect(line).not.toContain(EMAIL);
    expect(line).not.toContain(PHONE);
    expect(line).not.toContain(WORK_EMAIL);
  }
});

describe("converting an ACCEPTED pre-joiner", () => {
  it("HR converts ACCEPTED Asha: one EMPLOYEE account with her name, manager, site, employment type and join date; JOINED with userId; personal email and phone cleared on the pre-joiner and the personal email on her profile", async () => {
    const pj = addPreJoiner();
    const result = await doConvert(pj, body({ workPhone: "+91 98765 43210" }));

    const accounts = world.user.filter((u) => String(u.email) === WORK_EMAIL);
    expect(accounts).toHaveLength(1);
    const account = accounts[0];
    expect(account).toMatchObject({
      id: result.userId,
      name: NAME,
      email: WORK_EMAIL,
      roleId: "role-EMPLOYEE",
      status: "ACTIVE",
      managerId: "ravi",
      siteId: "site-1",
      employmentType: "FULL_TIME",
      designation: "Test engineer",
      department: "Test team",
      employeeCode: CODE,
      mustChangePassword: false
    });
    expect(dayOf(account.joinDate)).toBe(JOIN);
    expect(account.probationEndDate ?? null).toBeNull();
    // The work phone typed in the dialog; never the personal one (D2).
    expect(account.phoneNumber).toBe("+919876543210");
    expect(world.userRole.filter((r) => r.userId === account.id).map((r) => r.roleId)).toEqual(["role-EMPLOYEE"]);

    const row = preJoinerRow(pj);
    expect(row).toMatchObject({ status: "JOINED", userId: account.id, convertedById: "hal", personalEmail: null, phone: null });
    expect(row.joinedAt).toBeInstanceOf(Date);
    expect(dayOf(row.plannedJoinDate)).toBe(JOIN);
    expect(world.employeeProfile.find((p) => p.userId === account.id)).toMatchObject({ personalEmail: EMAIL });

    expect(result).toMatchObject({ userId: account.id, checklistStarted: true, documentsMoved: 0, inviteEmail: { sent: true } });
    expect(result.preJoiner).toMatchObject({ id: pj, status: "JOINED", userId: account.id, personalEmail: null, phone: null, seats: null });
    expect(result.preJoiner.can).toMatchObject({ convert: false, edit: false, withdraw: false });
  });

  it("a pre-joiner without a personal email gets no profile row; the account carries no phone when none is typed", async () => {
    const pj = addPreJoiner({ personalEmail: null });
    const result = await doConvert(pj);
    expect(world.employeeProfile.find((p) => p.userId === result.userId)).toBeUndefined();
    expect(accountOf()!.phoneNumber ?? null).toBeNull();
  });

  it("her documents (deleted ones too) and her open run move to the account; the run is re-dated to the actual join date; her unassigned EMPLOYEE tasks become hers and she gets one in-app notice", async () => {
    const pj = addPreJoiner();
    const live = addPreJoinerDocument(pj);
    const deleted = addPreJoinerDocument(pj, { deletedAt: new Date("2026-12-11T00:00:00Z"), deletedById: "hal" });
    const other = addPreJoiner({ id: "pj-other", personalEmail: "ravi.joiner@example.com" });
    const othersDoc = addPreJoinerDocument(other);
    const { runId, taskIds } = addOpenRun(pj);

    const result = await doConvert(pj);
    await settle();
    const userId = result.userId;
    expect(result).toMatchObject({ checklistRunId: runId, checklistStarted: false, documentsMoved: 2 });
    for (const id of [live, deleted]) expect(world.hrDocument.find((d) => d.id === id)).toMatchObject({ userId, preJoinerId: null });
    expect(world.hrDocument.find((d) => d.id === othersDoc)).toMatchObject({ userId: null, preJoinerId: other });

    expect(runRow(runId)).toMatchObject({ subjectUserId: userId, preJoinerId: null, status: "OPEN", openKey: `ONBOARDING:user:${userId}` });
    expect(dayOf(runRow(runId).anchorDate)).toBe(JOIN);
    const tasks = runTasks(runId);
    expect(tasks.map((t) => [dayOf(t.dueDate), t.assigneeId, t.status])).toEqual([
      [JOIN, userId, "TODO"],
      ["2026-12-24", userId, "TODO"],
      // HR did it on her behalf: kept as it was.
      ["2027-01-04", null, "DONE"],
      ["2026-12-26", "ravi", "TODO"]
    ]);
    expect(taskIds).toHaveLength(4);
    // One run: never a second joining checklist.
    expect(world.hrChecklistRun.filter((r) => r.subjectUserId === userId || r.preJoinerId === pj)).toHaveLength(1);
    expect(outbox.inApp).toEqual([{ userIds: [userId], category: "hr.checklist_assigned" }]);
    expect(world.notification.filter((n) => n.userId === userId)).toHaveLength(1);
  });

  it("with no open run, conversion starts Standard joining on the account (checklistStarted true); with it archived, the next template by name; with none, no run", async () => {
    // 1. Standard joining.
    const first = addPreJoiner();
    const one = await doConvert(first);
    await settle();
    expect(one.checklistStarted).toBe(true);
    const started = runRow(one.checklistRunId!);
    expect(started).toMatchObject({ templateId: SEED_TEMPLATE_ID, subjectUserId: one.userId, preJoinerId: null, status: "OPEN", openKey: `ONBOARDING:user:${one.userId}` });
    expect(dayOf(started.anchorDate)).toBe(JOIN);
    const tasks = runTasks(started.id);
    expect(tasks).toHaveLength(11);
    // Due dates from the actual join date; EMPLOYEE tasks hers, MANAGER tasks her manager's.
    expect(tasks.filter((t) => t.ownerRole === "EMPLOYEE").every((t) => t.assigneeId === one.userId)).toBe(true);
    expect(tasks.filter((t) => t.ownerRole === "MANAGER").every((t) => t.assigneeId === "ravi")).toBe(true);
    expect(dayOf(tasks.find((t) => t.ownerRole === "MANAGER")!.dueDate)).toBe("2026-12-26");
    // Everyone on a run started now hears of it: the manager and the new account.
    expect(outbox.inApp).toHaveLength(1);
    expect([...outbox.inApp[0].userIds].sort()).toEqual([one.userId, "ravi"].sort());

    // 2. Standard joining archived: the first other ONBOARDING template by name.
    world.hrChecklistTemplate[0].archivedAt = new Date("2026-12-14T00:00:00Z");
    for (const [id, name] of [
      ["tpl-zeta", "Zeta joining"],
      ["tpl-alpha", "Alpha joining"]
    ]) {
      world.hrChecklistTemplate.push({ id, code: null, kind: "ONBOARDING", name, description: null, version: 1, archivedAt: null, createdAt: new Date(), updatedAt: new Date() });
      world.hrChecklistTemplateTask.push({ id: `${id}-t1`, templateId: id, title: "Test step", description: null, ownerRole: "HR", ownerUserId: null, offsetDays: 0, required: true, requiresDocumentTypeId: null, sortOrder: 1 });
    }
    const second = addPreJoiner({ id: "pj-second", personalEmail: "second.personal@example.com" });
    const two = await doConvert(second, body({ workEmail: "second.test@acme.example", employeeCode: "EMP-T-0043" }));
    expect(two.checklistStarted).toBe(true);
    expect(runRow(two.checklistRunId!).templateId).toBe("tpl-alpha");

    // 3. None left: no run.
    for (const t of world.hrChecklistTemplate) t.archivedAt = new Date("2026-12-14T00:00:00Z");
    const third = addPreJoiner({ id: "pj-third", personalEmail: null });
    const three = await doConvert(third, body({ workEmail: "third.test@acme.example", employeeCode: "EMP-T-0044" }));
    expect(three).toMatchObject({ checklistStarted: false, checklistRunId: null });
    expect(world.hrChecklistRun.filter((r) => r.subjectUserId === three.userId)).toHaveLength(0);
  });

  it("a DONE run is re-owned and no second one is started; a CANCELLED one is left alone and a new one starts", async () => {
    const done = addPreJoiner();
    const { runId: doneRun } = addRun(world, { preJoinerId: done, anchorDate: "2027-01-04", status: "DONE", tasks: [{ ownerRole: "EMPLOYEE", dueDate: "2027-01-04", status: "DONE" }] });
    // A DONE run is "has a checklist" too (final review SHOULD-FIX 1): a templateId is refused, so the web sends none.
    const withTemplate = await refusedWith(doConvert(done, body({ templateId: SEED_TEMPLATE_ID })));
    expect(withTemplate).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_HAS_CHECKLIST" });
    const one = await doConvert(done);
    expect(one).toMatchObject({ checklistRunId: doneRun, checklistStarted: false });
    expect(runRow(doneRun)).toMatchObject({ status: "DONE", subjectUserId: one.userId, preJoinerId: null, openKey: null });
    expect(world.hrChecklistRun.filter((r) => r.subjectUserId === one.userId)).toHaveLength(1);

    const cancelled = addPreJoiner({ id: "pj-cancelled", personalEmail: null });
    const { runId: cancelledRun } = addRun(world, { preJoinerId: cancelled, anchorDate: "2027-01-04", status: "CANCELLED", tasks: [] });
    const two = await doConvert(cancelled, body({ workEmail: "second.test@acme.example", employeeCode: "EMP-T-0043" }));
    expect(two.checklistStarted).toBe(true);
    expect(two.checklistRunId).not.toBe(cancelledRun);
    expect(runRow(cancelledRun)).toMatchObject({ status: "CANCELLED", preJoinerId: cancelled, subjectUserId: null });
  });

  it("a templateId while a run is open is 422 HR_PRE_JOINER_HAS_CHECKLIST; with none, the named template starts; an archived or non-joining one is refused", async () => {
    const pj = addPreJoiner();
    addOpenRun(pj);
    const before = snapshot();
    const refused = await refusedWith(doConvert(pj, body({ templateId: SEED_TEMPLATE_ID })));
    expect(refused).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_HAS_CHECKLIST", message: "This joiner already has a joining checklist." });
    expect(snapshot()).toBe(before);

    const named = "77777777-7777-4777-8777-777777777777";
    world.hrChecklistTemplate.push({ id: named, code: null, kind: "ONBOARDING", name: "Named joining", description: null, version: 1, archivedAt: null, createdAt: new Date(), updatedAt: new Date() });
    const fresh = addPreJoiner({ id: "pj-fresh", personalEmail: null });
    const result = await doConvert(fresh, body({ templateId: named }));
    expect(runRow(result.checklistRunId!)).toMatchObject({ templateId: named, subjectUserId: result.userId });

    world.hrChecklistTemplate.find((t) => t.id === named)!.archivedAt = new Date();
    const later = addPreJoiner({ id: "pj-later", personalEmail: null });
    expect(await refusedWith(doConvert(later, body({ workEmail: "later.test@acme.example", employeeCode: "EMP-T-0050", templateId: named })))).toMatchObject({
      statusCode: 409,
      code: "HR_CHECKLIST_TEMPLATE_ARCHIVED"
    });
    expect(
      await refusedWith(doConvert(later, body({ workEmail: "later.test@acme.example", employeeCode: "EMP-T-0050", templateId: "99999999-9999-4999-8999-999999999999" })))
    ).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
    expect(preJoinerRow(later).status).toBe("ACCEPTED");
  });

  it("the work email gets one user.invite mail with a set-password link, marked sensitive; HR's answer carries no password (D7)", async () => {
    const pj = addPreJoiner();
    const result = await doConvert(pj);
    expect(outbox.mails).toHaveLength(1);
    expect(outbox.mails[0]).toMatchObject({
      to: WORK_EMAIL,
      templateKey: "user.invite",
      sensitive: true,
      vars: { name: NAME, workspaceName: "Acme Test", actionUrl: LINK, actionLabel: "Choose your password" }
    });
    expect(links.issued).toEqual([{ userId: result.userId, ttl: 72 * 60 * 60 * 1000 }]);
    // Never the personal address.
    expect(JSON.stringify(outbox.mails)).not.toContain(EMAIL);
    const answer = JSON.stringify(result);
    expect(answer).not.toMatch(/password/i);
    expect(answer).not.toContain("$2b$");
    expect(result.inviteEmail).toEqual({ sent: true });
    expect(membership.calls).toEqual([WORK_EMAIL]);
    expect(seats.syncs).toBe(1);
  });
});

describe("refusals", () => {
  it("an OFFERED pre-joiner is 409 HR_PRE_JOINER_NOT_ACCEPTED; a JOINED or WITHDRAWN one is HR_PRE_JOINER_CLOSED; an unknown one 404", async () => {
    const offered = addPreJoiner({ status: "OFFERED", acceptedAt: null });
    expect(await refusedWith(doConvert(offered))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_NOT_ACCEPTED", message: "Mark the offer as accepted first." });
    const joined = addPreJoiner({ id: "pj-joined", status: "JOINED", userId: "ravi", personalEmail: null, phone: null });
    expect(await refusedWith(doConvert(joined))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    const withdrawn = addPreJoiner({ id: "pj-withdrawn", status: "WITHDRAWN", withdrawReason: "NO_SHOW", withdrawnAt: new Date() });
    expect(await refusedWith(doConvert(withdrawn))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    expect(await refusedWith(doConvert("nobody"))).toMatchObject({ statusCode: 404, code: "HR_PRE_JOINER_NOT_FOUND" });
    expect(world.user.filter((u) => u.email === WORK_EMAIL)).toHaveLength(0);
  });

  it("plan 6 D20: an erased candidate is never converted: 409 HR_PERSON_ERASED, early and under the lock, and nothing is written", async () => {
    const erased = addPreJoiner({ id: "pj-erased", erasedAt: new Date(), personalEmail: null });
    expect(await refusedWith(doConvert(erased))).toMatchObject({ statusCode: 409, code: "HR_PERSON_ERASED" });
    const late = addPreJoiner({ id: "pj-erased-late", personalEmail: null });
    const original = client.$transaction;
    let before = "";
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
      client.$transaction = original;
      // The erase committed after this caller's early read.
      preJoinerRow(late).erasedAt = new Date();
      before = snapshot();
      return original(fn);
    };
    expect(await refusedWith(doConvert(late))).toMatchObject({ statusCode: 409, code: "HR_PERSON_ERASED" });
    expect(snapshot()).toBe(before);
    expect(world.user.filter((u) => u.email === WORK_EMAIL)).toHaveLength(0);
  });

  it("a status or record changed between the early read and the lock is 409 HR_PRE_JOINER_CHANGED, never CLOSED, and writes nothing", async () => {
    for (const change of [
      (row: Record<string, any>) => Object.assign(row, { status: "JOINED", userId: "ravi" }),
      (row: Record<string, any>) => Object.assign(row, { status: "WITHDRAWN", withdrawnAt: new Date(), withdrawReason: "NO_SHOW" }),
      (row: Record<string, any>) => Object.assign(row, { managerId: "hana" })
    ]) {
      const pj = addPreJoiner({ id: `pj-${world.hrPreJoiner.length + 1}`, personalEmail: null });
      const original = client.$transaction;
      let before = "";
      client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
        client.$transaction = original;
        // Committed by someone else after this caller's early read.
        change(preJoinerRow(pj));
        before = snapshot();
        return original(fn);
      };
      expect(await refusedWith(doConvert(pj))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CHANGED", message: "This joiner changed. Reload and try again." });
      expect(snapshot()).toBe(before);
    }
  });

  it("gap fix D4: a manager deactivated after the early checks is caught under the lock: 422 HR_PRE_JOINER_MANAGER_INVALID, nothing written", async () => {
    const pj = addPreJoiner();
    addPreJoinerDocument(pj);
    const original = client.$transaction;
    let before = "";
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
      client.$transaction = original;
      // Committed by someone else after prepareUserCreate checked the manager.
      world.user.find((u) => u.id === "ravi")!.status = "INACTIVE";
      before = snapshot();
      return original(fn);
    };
    expect(await refusedWith(doConvert(pj))).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_MANAGER_INVALID", message: "Choose an active person as the manager." });
    expect(snapshot()).toBe(before);
    expect(outbox.mails).toHaveLength(0);
    // The re-check holds the manager's row in SHARE mode (where the account's insert would take it), never FOR UPDATE.
    const managerLock = raw.find((r) => /FROM `User` WHERE id = \? LOCK IN SHARE MODE/.test(r.sql) && r.values.includes("ravi"));
    expect(managerLock?.values).toEqual(["ravi"]);
    expect(raw.some((r) => /`User`.*FOR UPDATE/.test(r.sql))).toBe(false);
  });

  it("a join date 31 days away is 422 HR_PRE_JOINER_JOIN_DATE_RANGE; 30 days either side is allowed", async () => {
    const pj = addPreJoiner();
    expect(await refusedWith(doConvert(pj, body({ joinDate: "2027-01-15" })))).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_JOIN_DATE_RANGE" });
    expect(await refusedWith(doConvert(pj, body({ joinDate: "2026-11-14" })))).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_JOIN_DATE_RANGE" });
    const result = await doConvert(pj, body({ joinDate: "2026-11-15" }));
    expect(dayOf(accountOf()!.joinDate)).toBe("2026-11-15");
    expect(result.preJoiner.plannedJoinDate).toBe("2026-11-15");
  });

  it("no seat (402 HR_PRE_JOINER_NO_SEAT), a taken work email, a taken employee ID and a deactivated manager each write NOTHING: no user, no document moved, the run and the pre-joiner unchanged (Review Focus 2)", async () => {
    const pj = addPreJoiner();
    addPreJoinerDocument(pj);
    addOpenRun(pj);
    addHrUser(world, { id: "taken", role: "EMPLOYEE", name: "Taken Test", email: "taken.test@acme.example", employeeCode: "EMP-T-TAKEN" });
    addHrUser(world, { id: "deleted", role: "EMPLOYEE", name: "Deleted Test", email: "deleted.test@acme.example", deletedAt: new Date("2026-01-01T00:00:00Z") });

    const cases: Array<[() => void, Record<string, unknown>, number, string, string]> = [
      [() => (seats.full = true), body(), 402, "HR_PRE_JOINER_NO_SEAT", "There's no free seat. Free one, or ask your platform administrator for more."],
      [() => undefined, body({ workEmail: "TAKEN.test@acme.example" }), 409, "HR_PRE_JOINER_EMAIL_TAKEN", "This work email already belongs to an account."],
      [() => undefined, body({ workEmail: "deleted.test@acme.example" }), 409, "HR_PRE_JOINER_EMAIL_TAKEN", "This work email already belongs to an account."],
      [() => undefined, body({ employeeCode: "EMP-T-TAKEN" }), 409, "HR_PRE_JOINER_CODE_TAKEN", "This employee ID is already used by someone else."],
      [() => (world.user.find((u) => u.id === "ravi")!.status = "INACTIVE"), body(), 422, "HR_PRE_JOINER_MANAGER_INVALID", "Choose an active person as the manager."],
      [() => (world.attendanceSite.length = 0), body(), 422, "HR_PRE_JOINER_SITE_INVALID", "Choose a site from the list."],
      // The shared pattern lets it through; the account's phone rule (E.164, a country code) does not.
      [() => undefined, body({ workPhone: "98765 43210" }), 422, "HR_PRE_JOINER_PHONE_INVALID", "Enter the work phone with its country code, for example +91 98765 43210."]
    ];
    for (const [arrange, b, status, code, message] of cases) {
      seats.full = false;
      world.user.find((u) => u.id === "ravi")!.status = "ACTIVE";
      if (world.attendanceSite.length === 0) world.attendanceSite.push({ id: "site-1", name: "Test Pune" });
      arrange();
      const before = snapshot();
      const error = await refusedWith(doConvert(pj, b));
      expect(error, code).toMatchObject({ statusCode: status, code, message });
      expect(snapshot(), code).toBe(before);
    }
    expect(preJoinerRow(pj)).toMatchObject({ status: "ACCEPTED", personalEmail: EMAIL, phone: PHONE, userId: null });
    expect(world.hrDocument.every((d) => d.userId === null)).toBe(true);
    expect(outbox.mails).toHaveLength(0);
  });

  it("no refusal message quotes the work email or the employee ID", async () => {
    const pj = addPreJoiner();
    addHrUser(world, { id: "taken", role: "EMPLOYEE", name: "Taken Test", email: WORK_EMAIL, employeeCode: CODE });
    const messages: string[] = [];
    /** Any refusal's text: an AppError's, or the strict schema's issues. */
    const textOf = async (b: Record<string, unknown>) => {
      const error = await doConvert(pj, b).then(
        () => null,
        (e: unknown) => e
      );
      expect(error, "expected a refusal").toBeInstanceOf(Error);
      return JSON.stringify({ message: (error as Error).message, issues: (error as { issues?: unknown }).issues ?? null });
    };
    messages.push(await textOf(body()));
    messages.push(await textOf(body({ workEmail: "free.test@acme.example" })));
    messages.push(await textOf(body({ workEmail: "free.test@acme.example", employeeCode: `EMP-T-FREE${"x".repeat(60)}` })));
    messages.push(await textOf(body({ workEmail: "free.test@acme.example", employeeCode: "EMP-T-FREE", workPhone: "98765 43210" })));
    seats.full = true;
    messages.push(await textOf(body({ workEmail: "free.test@acme.example", employeeCode: "EMP-T-FREE" })));
    for (const m of messages) {
      expect(m).not.toContain(WORK_EMAIL);
      expect(m).not.toContain(CODE);
      expect(m).not.toContain("free.test");
      expect(m).not.toContain("EMP-T-FREE");
      // The seat refusal never quotes the plan's numbers either.
      expect(m).not.toContain(" seats on the current plan");
    }
  });

  it("an ADMIN without hr:* gets 403; an hr:view-only holder gets 403; an HR user converts without users:manage; the account holds EMPLOYEE only", async () => {
    const pj = addPreJoiner();
    expect(await refusedWith(doConvert(pj, body(), ADMIN()))).toMatchObject({ statusCode: 403, code: "HR_PRE_JOINER_FORBIDDEN" });
    expect(await refusedWith(doConvert(pj, body(), actor("hal", "HR", ["hr:view"])))).toMatchObject({ statusCode: 403, code: "HR_PRE_JOINER_FORBIDDEN" });
    const hr = HR();
    expect(hr.permissions).not.toContain("users:manage");
    const result = await doConvert(pj, body(), hr);
    const held = world.userRole.filter((r) => r.userId === result.userId).map((r) => r.roleId);
    expect(held).toEqual(["role-EMPLOYEE"]);
    expect(accountOf()!.roleId).toBe("role-EMPLOYEE");
  });

  it("onboarding switched off: 403 HRMS_MODULE_OFF", async () => {
    const pj = addPreJoiner();
    gate.onboardingOn = false;
    expect(await refusedWith(doConvert(pj))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(preJoinerRow(pj).status).toBe("ACCEPTED");
  });

  it("an unknown body key, a bad work email or a bad date is refused by the strict schema, and a missing employee ID by the service while codes are not automatic", async () => {
    const pj = addPreJoiner();
    for (const b of [body({ password: "Secret123!" }), { workEmail: WORK_EMAIL, joinDate: JOIN }, body({ workEmail: "not-an-email" }), body({ joinDate: "2026-02-30" })]) {
      await expect(run(() => convert.convertHrPreJoiner(HR(), pj, b))).rejects.toThrow();
    }
    expect(await refusedWith(doConvert(pj, { workEmail: WORK_EMAIL, joinDate: JOIN }))).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_CODE_INVALID" });
    expect(world.user.filter((u) => u.email === WORK_EMAIL)).toHaveLength(0);
  });
});

describe("automatic employee codes (programme phase 1 D5)", () => {
  const AUTO = { workEmail: WORK_EMAIL, joinDate: JOIN };
  const REASON = "Kept from the old system";
  const addSeries = (over: Record<string, unknown> = {}) =>
    world.hrNumberSeries.push({ scope: "DEFAULT", enabled: true, prefix: "ACM", separator: "-", yearMode: "NONE", includeDepartment: false, digits: 4, nextNumber: 7, resetYearly: false, counterYear: null, updatedById: "hana", updatedAt: new Date("2026-12-01T00:00:00Z"), createdAt: new Date("2026-12-01T00:00:00Z"), ...over });
  const HANA = () => actor("hana", "HR_ADMIN");
  const actions = () => world.auditLog.map((a) => a.action);

  it("gives the next code and moves the number, with the series locked after the manager; HR needs no hr:config", async () => {
    addSeries();
    const pj = addPreJoiner();
    raw.length = 0;
    await doConvert(pj, AUTO);
    expect(accountOf()).toMatchObject({ employeeCode: "ACM-0007" });
    expect(world.hrNumberSeries[0]).toMatchObject({ nextNumber: 8, updatedById: "hana" });
    const locked = raw.map((r) => r.sql);
    const manager = locked.findIndex((s) => /`User`.*LOCK IN SHARE MODE/.test(s) && !/ORDER BY/.test(s));
    const series = locked.findIndex((s) => /`HrNumberSeries`.*FOR UPDATE/.test(s));
    expect(manager).toBeGreaterThan(-1);
    expect(series).toBeGreaterThan(manager);
    expect(actions()).not.toContain("hr.employee_code_overridden");
  });

  it("the employment type's own series wins, and skips codes in use, whatever their case or owner", async () => {
    addSeries();
    addSeries({ scope: "FULL_TIME", prefix: "FT", nextNumber: 1 });
    addHrUser(world, { id: "old", role: "EMPLOYEE", employeeCode: "ft-0001" });
    addHrUser(world, { id: "older", role: "EMPLOYEE", employeeCode: "FT-0002", deletedAt: new Date() });
    await doConvert(addPreJoiner(), AUTO);
    expect(accountOf()!.employeeCode).toBe("FT-0003");
    expect(world.hrNumberSeries.map((s) => s.nextNumber)).toEqual([7, 4]);
  });

  it("a switched-off series leaves the code to HR, and a reason is ignored", async () => {
    addSeries({ enabled: false });
    const pj = addPreJoiner();
    expect(await refusedWith(doConvert(pj, AUTO))).toMatchObject({ statusCode: 422, code: "HR_PRE_JOINER_CODE_INVALID" });
    await doConvert(pj, body({ employeeCodeReason: REASON }));
    expect(accountOf()!.employeeCode).toBe(CODE);
    expect(preJoinerRow(pj).employeeCodeReason).toBeNull();
    expect(world.hrNumberSeries[0].nextNumber).toBe(7);
  });

  it("typing a code over an automatic one needs hr:config and a reason; the audit row holds neither the code nor the reason", async () => {
    addSeries();
    const pj = addPreJoiner();
    const before = snapshot();
    expect(await refusedWith(doConvert(pj, body({ employeeCodeReason: REASON })))).toMatchObject({ statusCode: 403, code: "HR_CODE_OVERRIDE_FORBIDDEN" });
    expect(await refusedWith(doConvert(pj, body(), HANA()))).toMatchObject({ statusCode: 422, code: "HR_CODE_OVERRIDE_REASON" });
    expect(await refusedWith(doConvert(pj, { ...AUTO, employeeCodeReason: REASON }, HANA()))).toMatchObject({ statusCode: 422, code: "HR_CODE_OVERRIDE_REASON" });
    expect(snapshot()).toBe(before);

    const result = await doConvert(pj, body({ employeeCodeReason: REASON }), HANA());
    expect(accountOf()!.employeeCode).toBe(CODE);
    expect(world.hrNumberSeries[0].nextNumber).toBe(7);
    expect(preJoinerRow(pj).employeeCodeReason).toBe(REASON);
    const row = world.auditLog.find((a) => a.action === "hr.employee_code_overridden");
    expect(row).toMatchObject({ actorId: "hana", entityId: pj, metadata: { preJoinerId: pj, userId: result.userId } });
    expect(JSON.stringify(world.auditLog)).not.toContain(CODE);
    expect(JSON.stringify(world.auditLog)).not.toContain(REASON);
  });

  it("a conversion that fails after taking a number gives it back", async () => {
    addSeries();
    const pj = addPreJoiner();
    const create = client.employeeProfile.create;
    client.employeeProfile.create = async () => {
      throw Object.assign(new Error("lost"), { code: "P2034" });
    };
    expect(await refusedWith(doConvert(pj, AUTO))).toMatchObject({ code: "HR_REQUEST_BUSY" });
    expect(world.hrNumberSeries[0].nextNumber).toBe(7);
    client.employeeProfile.create = create;
    await doConvert(pj, AUTO);
    expect(accountOf()!.employeeCode).toBe("ACM-0007");
  });

  it("an automatic code somebody else took in the last moment is 'busy', never 'already used'", async () => {
    addSeries();
    const pj = addPreJoiner();
    const create = client.user.create;
    client.user.create = async () => {
      throw Object.assign(new Error("dup"), { code: "P2002", meta: { target: ["User_employeeCode_key"] } });
    };
    expect(await refusedWith(doConvert(pj, AUTO))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    client.user.create = create;
    expect(preJoinerRow(pj).status).toBe("ACCEPTED");
  });

  it("no free number left is 409 HR_CODE_IN_USE_RANGE and writes nothing", async () => {
    addSeries({ digits: 3, nextNumber: 1000 });
    const pj = addPreJoiner();
    const before = snapshot();
    expect(await refusedWith(doConvert(pj, AUTO))).toMatchObject({ statusCode: 409, code: "HR_CODE_IN_USE_RANGE" });
    expect(snapshot()).toBe(before);
  });
});

describe("the transaction", () => {
  it("the transaction locks the pre-joiner FOR UPDATE first, then the template or run, and never an existing User row FOR UPDATE (D13)", async () => {
    // A start (no run): pre-joiner X, then the template S.
    const pj = addPreJoiner();
    await doConvert(pj);
    const locks = raw.map((s) => s.sql).filter((sql) => /FOR UPDATE|LOCK IN SHARE MODE/.test(sql));
    expect(locks[0]).toMatch(/FROM `HrPreJoiner` WHERE id = \? FOR UPDATE/);
    expect(locks[1]).toMatch(/FROM `HrChecklistTemplate` WHERE id = \? LOCK IN SHARE MODE/);
    expect(locks.some((sql) => /`User`.*FOR UPDATE/.test(sql))).toBe(false);
    // The move locks the run after the pre-joiner.
    expect(locks.findIndex((sql) => /`HrChecklistRun`.*FOR UPDATE/.test(sql))).toBeGreaterThan(0);

    // A move (an open run): pre-joiner X, then the run X.
    raw.length = 0;
    const second = addPreJoiner({ id: "pj-second", personalEmail: null });
    addOpenRun(second);
    await doConvert(second, body({ workEmail: "second.test@acme.example", employeeCode: "EMP-T-0043" }));
    const moveLocks = raw.map((s) => s.sql).filter((sql) => /FOR UPDATE|LOCK IN SHARE MODE/.test(sql));
    expect(moveLocks[0]).toMatch(/`HrPreJoiner`.*FOR UPDATE/);
    // Gap fix D4: the manager's row in SHARE mode, where the account's insert takes it (the D13 order), before the run X.
    expect(moveLocks[1]).toMatch(/`User` WHERE id = \? LOCK IN SHARE MODE/);
    expect(moveLocks[2]).toMatch(/`HrChecklistRun`.*FOR UPDATE/);
    expect(moveLocks.some((sql) => /`User`.*FOR UPDATE|HrDocumentType/.test(sql))).toBe(false);
  });

  it("a P2002 on the user email index maps to HR_PRE_JOINER_EMAIL_TAKEN, on the employee-code index to HR_PRE_JOINER_CODE_TAKEN, on the open-key index to HR_CHECKLIST_RUN_EXISTS, and on any other index to HR_REQUEST_BUSY", async () => {
    const pj = addPreJoiner();
    const p2002 = (meta: Record<string, unknown>) => Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta });
    const create = client.user.create;
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ target: "User_email_key" }, 409, "HR_PRE_JOINER_EMAIL_TAKEN"],
      [{ driverAdapterError: { cause: { constraint: { index: "User_email_key" } } } }, 409, "HR_PRE_JOINER_EMAIL_TAKEN"],
      [{ driverAdapterError: { cause: { constraint: { index: "User_employeeCode_key" } } } }, 409, "HR_PRE_JOINER_CODE_TAKEN"],
      [{ target: "User_githubUsername_key" }, 409, "HR_REQUEST_BUSY"],
      // strictIndex: a P2002 that names no index is contention, never guessed to be the employee ID.
      [{}, 409, "HR_REQUEST_BUSY"]
    ];
    for (const [meta, status, code] of cases) {
      client.user.create = async () => {
        throw p2002(meta);
      };
      const before = snapshot();
      const error = await refusedWith(doConvert(pj));
      expect(error, code).toMatchObject({ statusCode: status, code });
      expect(error.message).not.toContain(WORK_EMAIL);
      expect(error.message).not.toContain(CODE);
      expect(snapshot()).toBe(before);
    }
    client.user.create = create;

    // The open key: the move re-keys the run to the user's key, which another OPEN run holds.
    const second = addPreJoiner({ id: "pj-second", personalEmail: null });
    addOpenRun(second);
    const update = client.hrChecklistRun.update;
    client.hrChecklistRun.update = async () => {
      throw p2002({ driverAdapterError: { cause: { constraint: { index: "HrChecklistRun_openKey_key" } } } });
    };
    expect(await refusedWith(doConvert(second, body({ workEmail: "second.test@acme.example", employeeCode: "EMP-T-0043" })))).toMatchObject({
      statusCode: 409,
      code: "HR_CHECKLIST_RUN_EXISTS"
    });
    client.hrChecklistRun.update = update;
    expect(preJoinerRow(second).status).toBe("ACCEPTED");
  });

  it("lock contention inside the transaction is 409 HR_REQUEST_BUSY and writes nothing", async () => {
    const pj = addPreJoiner();
    const create = client.employeeProfile.create;
    client.employeeProfile.create = async () => {
      throw Object.assign(new Error("deadlock"), { cause: { errno: 1213 } });
    };
    const before = snapshot();
    expect(await refusedWith(doConvert(pj))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    expect(snapshot()).toBe(before);
    client.employeeProfile.create = create;
  });

  it("a failed invite mail or seat sync after the commit still answers 200 with inviteEmail.sent false", async () => {
    const pj = addPreJoiner();
    outbox.fail = true;
    seats.syncFails = true;
    const result = await doConvert(pj);
    expect(result.inviteEmail).toEqual({ sent: false });
    expect(preJoinerRow(pj).status).toBe("JOINED");
    expect(world.auditLog.find((a) => a.action === "user.welcome_failed")).toMatchObject({ entityId: result.userId, metadata: { template: "user.invite", status: "FAILED" } });
    // The SMTP reply quoted the address: it is never logged or audited.
    expect(JSON.stringify(world.auditLog)).not.toContain(WORK_EMAIL);
  });

  it("the audit rows are hr.pre_joiner_converted with ids and counts, user.created, and hr.checklist_moved or hr.checklist_started: no name, email, phone or date", async () => {
    const pj = addPreJoiner();
    addPreJoinerDocument(pj);
    const { runId } = addOpenRun(pj);
    const result = await doConvert(pj);
    const actions = world.auditLog.map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["user.created", "hr.checklist_moved", "hr.pre_joiner_converted", "user.welcome_sent"]));
    expect(actions).not.toContain("hr.checklist_started");
    expect(world.auditLog.find((a) => a.action === "hr.pre_joiner_converted")).toMatchObject({
      actorId: "hal",
      entity: "HrPreJoiner",
      entityId: pj,
      metadata: { preJoinerId: pj, userId: result.userId, runId, checklistStarted: false, documents: 1 },
      ipAddress: "10.0.0.9"
    });

    const fresh = addPreJoiner({ id: "pj-fresh" });
    const started = await doConvert(fresh, body({ workEmail: "fresh.test@acme.example", employeeCode: "EMP-T-0099" }));
    expect(world.auditLog.filter((a) => a.action === "hr.checklist_started" && a.entityId === started.checklistRunId)).toHaveLength(1);
    expect(world.auditLog.filter((a) => a.action === "hr.checklist_moved" && a.entityId === started.checklistRunId)).toHaveLength(1);

    const rows = JSON.stringify(world.auditLog);
    for (const secret of [NAME, EMAIL, PHONE, WORK_EMAIL, "fresh.test", CODE, JOIN]) expect(rows).not.toContain(secret);
  });
});
