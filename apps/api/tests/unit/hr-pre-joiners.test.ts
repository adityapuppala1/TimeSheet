/**
 * HRMS phase 4b, Task 3: the pre-joiner records (services/hr-pre-joiners/pre-joiner.service.ts and pre-joiner-views.ts;
 * plan 4b D1-D5, D13, D15, D16, Review Focus 4) against the in-memory tenant of tests/helpers/hr-change-world.ts, through the
 * REAL tenant context (runInTenant). The HRMS gate and status are mocked with mutable switches, the plan's seats are mocked,
 * and Task 4's checklist hooks (cancel on withdraw, the sync after an edit) are recorders: Task 4 owns what they do. The mailer
 * is mocked (the dev box sends real mail; nothing here may send any). "Today" is pinned to 2026-12-15. Invented, masked data
 * only: "Asha Test", asha.personal@example.com, +91 90000 00000.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addChecklistDocTypes, day, TYPE } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type CallLog, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, onboardingOn: true, documentsOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: gate.coreOn, documents: gate.coreOn && gate.documentsOn, onboarding: gate.coreOn && gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "onboarding" && !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

const seats = vi.hoisted(() => ({ value: { limit: 10, used: 9 }, reads: 0, inTxReads: 0 }));
const flags = vi.hoisted(() => ({ inTx: false }));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  seatHeadroom: vi.fn(async () => {
    seats.reads += 1;
    if (flags.inTx) seats.inTxReads += 1;
    return { ...seats.value };
  })
}));

/** Task 4 owns the cancel and the sync: here they only record that, and when, they were called. */
const hooks = vi.hoisted(() => ({
  cancel: [] as Array<{ preJoinerId: string; actorId: string; inTx: boolean }>,
  sync: [] as Array<{ preJoinerId: string; inTx: boolean }>
}));
vi.mock("../../src/services/hr-checklists/pre-joiner-subject.js", () => ({
  cancelHrPreJoinerRunsTx: vi.fn(async (_tx: unknown, preJoinerId: string, actorId: string) => {
    hooks.cancel.push({ preJoinerId, actorId, inTx: flags.inTx });
    return { runIds: [] };
  }),
  syncHrPreJoinerChecklistSafely: vi.fn(async (preJoinerId: string) => {
    hooks.sync.push({ preJoinerId, inTx: flags.inTx });
  })
}));

const mail = vi.hoisted(() => ({ sent: 0 }));
vi.mock("../../src/services/mail.service.js", () => ({
  sendMail: vi.fn(async () => {
    mail.sent += 1;
    return { ok: true, status: "SENT" };
  })
}));

const svc = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");
const views = await import("../../src/services/hr-pre-joiners/pre-joiner-views.js");
const lock = await import("../../src/services/hr-pre-joiners/pre-joiner-lock.js");

const ORG = "org-1";
const NAME = "Asha Test";
const EMAIL = "asha.personal@example.com";
const PHONE = "+91 90000 00000";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let calls: CallLog;
let logged: string[];

type Actor = { id: string; role: string; permissions: string[]; ip: string };
const actor = (id: string, role: string, keys?: string[]): Actor => ({ id, role, permissions: keys ?? permissionsOf(role), ip: "10.0.0.9" });
const HR = () => actor("hal", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const EMPLOYEE = () => actor("ivan", "EMPLOYEE");
const ADMIN = () => actor("adam", "ADMIN");
/** hr:view only: reads, never writes. */
const VIEWER = () => actor("vera", "HR", ["hr:view"]);
/** hr:view and hr:manage, without hr:documents:sensitive. */
const PLAIN_HR = () => actor("vera", "HR", ["hr:view", "hr:manage"]);

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const body = (over: Record<string, unknown> = {}) => ({
  name: NAME,
  personalEmail: EMAIL,
  phone: PHONE,
  plannedJoinDate: "2027-01-04",
  designation: "Test engineer",
  department: "Test team",
  managerId: "ravi",
  siteId: "site-1",
  employmentType: "FULL_TIME",
  ...over
});
const create = (who: Actor = HR(), b: Record<string, unknown> = body()) => run(() => svc.createHrPreJoiner(who, b));
const update = (id: string, b: unknown, who: Actor = HR()) => run(() => svc.updateHrPreJoiner(who, id, b));
const accept = (id: string, who: Actor = HR()) => run(() => svc.acceptHrPreJoiner(who, id));
const withdraw = (id: string, reason = "DECLINED_OFFER", who: Actor = HR()) => run(() => svc.withdrawHrPreJoiner(who, id, { reason }));
const list = (query: unknown = {}, who: Actor = HR()) => run(() => views.listHrPreJoiners(who, query));
const detail = (id: string, who: Actor = HR()) => run(() => views.getHrPreJoiner(who, id));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const audits = (prefix = "hr.pre_joiner_") => world.auditLog.filter((a) => String(a.action).startsWith(prefix));
const rowOf = (id: string) => world.hrPreJoiner.find((r) => r.id === id) as Record<string, any>;

/** A pre-joiner written straight into the world. */
function addPreJoiner(over: Record<string, unknown> = {}): string {
  const id = randomUUID();
  world.hrPreJoiner.push({
    id,
    name: "Ravi Joiner Test",
    personalEmail: null,
    phone: null,
    plannedJoinDate: day("2027-01-04"),
    designation: null,
    department: null,
    managerId: null,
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

/** The next transaction sees `mutate` applied after the caller's early read: a change committed by someone else meanwhile. */
function changeBeforeNextTransaction(mutate: () => void) {
  const original = client.$transaction;
  client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
    client.$transaction = original;
    mutate();
    return original(fn);
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "vera", role: "HR", name: "Vera Test" });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "mona", role: "MANAGER", name: "Mona Test" });
  addHrUser(world, { id: "ivan", role: "EMPLOYEE", name: "Ivan Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  addHrUser(world, { id: "gone", role: "MANAGER", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "MANAGER", name: "Bot Test", isAgent: true });
  world.attendanceSite.push({ id: "site-1", name: "Test Pune" }, { id: "site-2", name: "Test Hyderabad" });
  addChecklistDocTypes(world);
  const built = hrWorldClient(world);
  client = built.client;
  raw = built.raw;
  calls = built.calls;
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
  gate.coreOn = true;
  gate.onboardingOn = true;
  gate.documentsOn = true;
  seats.value = { limit: 10, used: 9 };
  seats.reads = 0;
  seats.inTxReads = 0;
  flags.inTx = false;
  hooks.cancel = [];
  hooks.sync = [];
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
  // The product never emails a pre-joiner (D2).
  expect(mail.sent).toBe(0);
});

describe("creating a pre-joiner", () => {
  it("HR creates Asha Test as OFFERED; the audit carries her id only; the list shows no personal email or phone, the detail view does", async () => {
    const view = await create();
    expect(view).toMatchObject({
      name: NAME,
      status: "OFFERED",
      plannedJoinDate: "2027-01-04",
      joinState: "upcoming",
      daysToJoin: 20,
      designation: "Test engineer",
      department: "Test team",
      employmentType: "FULL_TIME",
      manager: { id: "ravi", name: "Ravi Test", avatarUrl: null },
      site: { id: "site-1", name: "Test Pune" },
      checklist: null,
      documentsToCheck: 0,
      userId: null,
      personalEmail: EMAIL,
      phone: PHONE,
      acceptedAt: null,
      withdrawnAt: null,
      retainUntil: null,
      seats: null,
      can: { edit: true, accept: true, withdraw: true, convert: false, startChecklist: true, uploadDocuments: true }
    });
    const stored = rowOf(view.id);
    expect(stored).toMatchObject({ status: "OFFERED", createdById: "hal", personalEmail: EMAIL, phone: PHONE });

    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({ action: "hr.pre_joiner_created", entity: "HrPreJoiner", entityId: view.id, actorId: "hal", metadata: { preJoinerId: view.id } });

    const page = await list();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).not.toHaveProperty("personalEmail");
    expect(page.items[0]).not.toHaveProperty("phone");
    const listed = JSON.stringify(page);
    expect(listed).not.toContain(EMAIL);
    expect(listed).not.toContain(PHONE);
    expect(listed).toContain(NAME);

    const read = await detail(view.id);
    expect(read).toMatchObject({ personalEmail: EMAIL, phone: PHONE });
  });

  it("stores the manager and the site by their canonical ids, and accepts a record with only the required fields", async () => {
    const view = await create(HR(), body({ managerId: "RAVI", siteId: "SITE-1" }));
    expect(rowOf(view.id)).toMatchObject({ managerId: "ravi", siteId: "site-1" });
    const bare = await create(HR(), { name: "Ravi Bare Test", plannedJoinDate: "2026-12-20" });
    expect(bare).toMatchObject({ personalEmail: null, phone: null, manager: null, site: null, employmentType: null, designation: null });
  });

  it("a planned date 31 days ago is 422 HR_PRE_JOINER_PLANNED_DATE_RANGE; an inactive or agent manager is HR_PRE_JOINER_MANAGER_INVALID; an unknown site is HR_PRE_JOINER_SITE_INVALID", async () => {
    expect(await refusedWith(create(HR(), body({ plannedJoinDate: "2026-11-14" })))).toMatchObject({
      statusCode: 422,
      code: "HR_PRE_JOINER_PLANNED_DATE_RANGE",
      message: "Choose a join date from 30 days ago to a year ahead."
    });
    expect(await refusedWith(create(HR(), body({ plannedJoinDate: "2027-12-16" })))).toMatchObject({ code: "HR_PRE_JOINER_PLANNED_DATE_RANGE" });
    await expect(create(HR(), body({ plannedJoinDate: "2026-11-15", personalEmail: null }))).resolves.toMatchObject({ joinState: "past", daysToJoin: -30 });
    for (const managerId of ["gone", "bot", "nobody"]) {
      expect(await refusedWith(create(HR(), body({ managerId, personalEmail: null })))).toMatchObject({
        statusCode: 422,
        code: "HR_PRE_JOINER_MANAGER_INVALID",
        message: "Choose an active person as the manager."
      });
    }
    expect(await refusedWith(create(HR(), body({ siteId: "site-9", personalEmail: null })))).toMatchObject({
      statusCode: 422,
      code: "HR_PRE_JOINER_SITE_INVALID",
      message: "Choose a site from the list."
    });
    // Nothing was written by a refusal.
    expect(world.hrPreJoiner).toHaveLength(1);
    expect(audits()).toHaveLength(1);
  });

  it("an open pre-joiner with the same personal email (other case) is 409 HR_PRE_JOINER_DUPLICATE; a withdrawn one is not", async () => {
    await create();
    const error = await refusedWith(create(HR(), body({ name: "Asha Again Test", personalEmail: "ASHA.Personal@Example.com" })));
    expect(error).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_DUPLICATE", message: "Someone with this personal email is already in Onboarding." });
    addPreJoiner({ personalEmail: "old.joiner@example.com", status: "WITHDRAWN", withdrawnAt: new Date("2026-12-01T00:00:00Z"), withdrawReason: "NO_SHOW" });
    await expect(create(HR(), body({ name: "Old Joiner Test", personalEmail: "old.joiner@example.com" }))).resolves.toMatchObject({ status: "OFFERED" });
    // An edit onto another open record's email is refused the same way; its own email is not a duplicate.
    const other = await create(HR(), body({ name: "Bina Test", personalEmail: "bina.personal@example.com" }));
    expect(await refusedWith(update(other.id, { personalEmail: EMAIL }))).toMatchObject({ code: "HR_PRE_JOINER_DUPLICATE" });
    await expect(update(other.id, { personalEmail: "bina.personal@example.com", name: "Bina New Test" })).resolves.toMatchObject({ name: "Bina New Test" });
  });
});

describe("who may do what (D4)", () => {
  it("an EMPLOYEE, an ADMIN (no hr:*) and an hr:view-only holder get 403 on every write; the first two get 403 on reads too", async () => {
    const id = addPreJoiner();
    for (const who of [EMPLOYEE(), ADMIN(), VIEWER()]) {
      for (const write of [create(who), update(id, { name: "New Name Test" }, who), accept(id, who), withdraw(id, "OTHER", who)]) {
        expect(await refusedWith(write)).toMatchObject({ statusCode: 403, code: "HR_PRE_JOINER_FORBIDDEN", message: "You can't change joiners." });
      }
    }
    for (const who of [EMPLOYEE(), ADMIN()]) {
      for (const read of [list({}, who), detail(id, who), run(() => views.getHrSeatHeadroom(who))]) {
        expect(await refusedWith(read)).toMatchObject({ statusCode: 403, code: "HR_PRE_JOINER_FORBIDDEN" });
      }
    }
    // hr:view reads, and is offered nothing.
    const seen = await detail(id, VIEWER());
    expect(seen.can).toEqual({ edit: false, accept: false, withdraw: false, convert: false, startChecklist: false, uploadDocuments: false });
    expect((await list({}, VIEWER())).items).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ status: "OFFERED", name: "Ravi Joiner Test" });
    expect(audits()).toHaveLength(0);
  });

  it("onboarding switched off: writes are 403 HRMS_MODULE_OFF and reads still answer (4a D12)", async () => {
    const id = addPreJoiner();
    gate.onboardingOn = false;
    for (const write of [create(), update(id, { name: "New Name Test" }), accept(id), withdraw(id)]) {
      expect(await refusedWith(write)).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    }
    const seen = await detail(id);
    expect(seen.can).toEqual({ edit: false, accept: false, withdraw: false, convert: false, startChecklist: false, uploadDocuments: false });
    expect((await list()).items.map((i) => i.id)).toEqual([id]);
    // Documents off: everything but the upload stays offered.
    gate.onboardingOn = true;
    gate.documentsOn = false;
    expect((await detail(id)).can).toEqual({ edit: true, accept: true, withdraw: true, convert: false, startChecklist: true, uploadDocuments: false });
  });

  it("an unknown id, or one too long to be an id, is 404 HR_PRE_JOINER_NOT_FOUND on every read and write", async () => {
    for (const id of ["nope", "x".repeat(192)]) {
      for (const p of [detail(id), update(id, { name: "New Name Test" }), accept(id), withdraw(id)]) {
        expect(await refusedWith(p)).toMatchObject({ statusCode: 404, code: "HR_PRE_JOINER_NOT_FOUND", message: "Joiner not found." });
      }
    }
  });
});

describe("accept and withdraw (D3, D5)", () => {
  it("accept moves OFFERED to ACCEPTED once; a second accept returns the view and writes no audit row; the view carries the seat headroom", async () => {
    const { id } = await create();
    addPreJoiner({ status: "ACCEPTED", acceptedAt: new Date("2026-12-10T00:00:00Z") });
    const view = await accept(id);
    expect(view).toMatchObject({ status: "ACCEPTED", seats: { limit: 10, used: 9, free: 1, acceptedWaiting: 2 }, can: { accept: false, convert: true, withdraw: true } });
    expect(rowOf(id)).toMatchObject({ status: "ACCEPTED", updatedById: "hal" });
    expect(rowOf(id).acceptedAt).toEqual(new Date("2026-12-15T12:00:00Z"));
    expect(audits("hr.pre_joiner_accepted")).toHaveLength(1);
    expect(audits("hr.pre_joiner_accepted")[0]).toMatchObject({ entity: "HrPreJoiner", entityId: id, metadata: { preJoinerId: id } });

    const again = await accept(id, HR_ADMIN());
    expect(again.status).toBe("ACCEPTED");
    expect(audits("hr.pre_joiner_accepted")).toHaveLength(1);
    // The plan's seats are read before the lock, never inside the transaction (the control plane under a row lock).
    expect(seats.reads).toBeGreaterThan(0);
    expect(seats.inTxReads).toBe(0);

    // Advisory, never a reservation: more accepted than free seats is fine, and free is never negative.
    seats.value = { limit: 5, used: 7 };
    expect((await run(() => views.getHrSeatHeadroom(HR()))).free).toBe(0);
    expect(await run(() => views.getHrSeatHeadroom(VIEWER()))).toEqual({ limit: 5, used: 7, free: 0, acceptedWaiting: 2 });
    // Only ACCEPTED views carry the seats.
    const offered = await create(HR(), body({ name: "Bina Test", personalEmail: null }));
    expect(offered.seats).toBeNull();
  });

  it("withdraw stores the reason code, calls cancelHrPreJoinerRunsTx inside its transaction (spied: Task 4 owns the cancel itself), and shows retainUntil 180 days on", async () => {
    const { id } = await create();
    await accept(id);
    const view = await withdraw(id, "DECLINED_OFFER");
    expect(view).toMatchObject({
      status: "WITHDRAWN",
      withdrawReason: "DECLINED_OFFER",
      withdrawnAt: "2026-12-15T12:00:00.000Z",
      retainUntil: "2027-06-13",
      seats: null,
      can: { edit: false, accept: false, withdraw: false, convert: false, startChecklist: false, uploadDocuments: false }
    });
    expect(rowOf(id)).toMatchObject({ status: "WITHDRAWN", withdrawReason: "DECLINED_OFFER", updatedById: "hal" });
    expect(hooks.cancel).toEqual([{ preJoinerId: id, actorId: "hal", inTx: true }]);
    expect(audits("hr.pre_joiner_withdrawn")).toHaveLength(1);
    expect(audits("hr.pre_joiner_withdrawn")[0]).toMatchObject({ entity: "HrPreJoiner", entityId: id, metadata: { preJoinerId: id, reason: "DECLINED_OFFER" } });

    // The same withdrawal again is a repeat: no audit row, no second cancel.
    await expect(withdraw(id, "DECLINED_OFFER")).resolves.toMatchObject({ status: "WITHDRAWN" });
    expect(audits("hr.pre_joiner_withdrawn")).toHaveLength(1);
    expect(hooks.cancel).toHaveLength(1);
    // Another reason on a WITHDRAWN one is not a repeat: WITHDRAWN is terminal.
    expect(await refusedWith(withdraw(id, "NO_SHOW"))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    expect(rowOf(id).withdrawReason).toBe("DECLINED_OFFER");

    // The Withdrawn tab lists it; a free-text reason is refused by the schema.
    expect((await list({ status: "withdrawn" })).items.map((i) => i.id)).toEqual([id]);
    const other = await create(HR(), body({ name: "Bina Test", personalEmail: null }));
    await expect(run(() => svc.withdrawHrPreJoiner(HR(), other.id, { reason: "She found a better offer" }))).rejects.toThrow();
    expect(rowOf(other.id).status).toBe("OFFERED");
  });

  it("every write on a JOINED or WITHDRAWN pre-joiner is 409 HR_PRE_JOINER_CLOSED; accepting a WITHDRAWN one is not a repeat", async () => {
    const joined = addPreJoiner({ status: "JOINED", userId: "ivan", joinedAt: new Date("2026-12-12T00:00:00Z") });
    const withdrawn = addPreJoiner({ status: "WITHDRAWN", withdrawnAt: new Date("2026-12-12T00:00:00Z"), withdrawReason: "OTHER" });
    for (const id of [joined, withdrawn]) {
      expect(await refusedWith(update(id, { name: "New Name Test" }))).toMatchObject({
        statusCode: 409,
        code: "HR_PRE_JOINER_CLOSED",
        message: "This joiner has already joined or withdrawn."
      });
      expect(await refusedWith(accept(id))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    }
    expect(await refusedWith(withdraw(joined, "OTHER"))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    expect(rowOf(joined)).toMatchObject({ status: "JOINED", name: "Ravi Joiner Test" });
    expect(rowOf(withdrawn)).toMatchObject({ status: "WITHDRAWN", name: "Ravi Joiner Test" });
    expect(audits()).toHaveLength(0);
    expect(hooks.cancel).toHaveLength(0);
  });

  it("plan 6 D20: an erased candidate is read-only: edit, accept and withdraw are 409 HR_PERSON_ERASED, also when the erase lands under the lock", async () => {
    const erased = addPreJoiner({ name: "Former candidate", erasedAt: new Date("2026-12-12T00:00:00Z") });
    const ERASED = { statusCode: 409, code: "HR_PERSON_ERASED", message: "This candidate's details were erased under the retention policy, so the record can't be changed." };
    expect(await refusedWith(update(erased, { designation: "Analyst" }))).toMatchObject(ERASED);
    expect(await refusedWith(accept(erased))).toMatchObject(ERASED);
    expect(await refusedWith(withdraw(erased, "OTHER"))).toMatchObject(ERASED);
    // The erase committed after the caller's early read: refused under the pre-joiner lock all the same.
    const late = addPreJoiner();
    changeBeforeNextTransaction(() => Object.assign(rowOf(late), { name: "Former candidate", erasedAt: new Date() }));
    expect(await refusedWith(update(late, { designation: "Analyst" }))).toMatchObject(ERASED);
    expect(rowOf(erased)).toMatchObject({ status: "OFFERED", designation: null });
    expect(rowOf(late).designation ?? null).toBeNull();
    expect(audits()).toHaveLength(0);
  });

  it("a status that moved after the caller's read is 409 HR_PRE_JOINER_CHANGED; one that reached the asked-for status is a repeat", async () => {
    // Withdraw read OFFERED; someone accepted meanwhile: reload and try again.
    const a = addPreJoiner();
    changeBeforeNextTransaction(() => Object.assign(rowOf(a), { status: "ACCEPTED", acceptedAt: new Date() }));
    expect(await refusedWith(withdraw(a))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CHANGED", message: "This joiner changed. Reload and try again." });
    expect(rowOf(a).status).toBe("ACCEPTED");
    expect(hooks.cancel).toHaveLength(0);
    // Accept read OFFERED; someone withdrew meanwhile: closed.
    const b = addPreJoiner();
    changeBeforeNextTransaction(() => Object.assign(rowOf(b), { status: "WITHDRAWN", withdrawnAt: new Date(), withdrawReason: "OTHER" }));
    expect(await refusedWith(accept(b))).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    // Accept read OFFERED; someone accepted meanwhile (a double click): a repeat, no audit row.
    const c = addPreJoiner();
    changeBeforeNextTransaction(() => Object.assign(rowOf(c), { status: "ACCEPTED", acceptedAt: new Date() }));
    await expect(accept(c)).resolves.toMatchObject({ status: "ACCEPTED" });
    expect(audits()).toHaveLength(0);
  });
});

describe("editing (D1, D11)", () => {
  it("an edit of plannedJoinDate or managerId calls the pre-joiner sync after the commit; an edit of the name does not; an identical body writes nothing", async () => {
    const { id } = await create();
    const renamed = await update(id, { name: "Asha Renamed Test" });
    expect(renamed.name).toBe("Asha Renamed Test");
    expect(hooks.sync).toHaveLength(0);
    expect(audits("hr.pre_joiner_updated")).toHaveLength(1);
    expect(audits("hr.pre_joiner_updated")[0]).toMatchObject({ entity: "HrPreJoiner", entityId: id, metadata: { preJoinerId: id, fields: ["name"] } });

    const moved = await update(id, { plannedJoinDate: "2027-01-18" });
    expect(moved).toMatchObject({ plannedJoinDate: "2027-01-18", daysToJoin: 34 });
    expect(hooks.sync).toEqual([{ preJoinerId: id, inTx: false }]);

    await update(id, { managerId: "mona" });
    expect(rowOf(id).managerId).toBe("mona");
    expect(hooks.sync).toHaveLength(2);
    expect(hooks.sync[1]).toEqual({ preJoinerId: id, inTx: false });

    // The whole form sent back unchanged (the manager in another case): nothing written, no audit row, no sync.
    const before = { ...rowOf(id) };
    const updatesBefore = calls.filter((c) => c === "hrPreJoiner.update").length;
    const same = await update(
      id,
      body({ name: "Asha Renamed Test", plannedJoinDate: "2027-01-18", managerId: "MONA", siteId: "Site-1", designation: "  Test engineer  " })
    );
    expect(same.name).toBe("Asha Renamed Test");
    expect(calls.filter((c) => c === "hrPreJoiner.update").length).toBe(updatesBefore);
    expect(rowOf(id)).toEqual(before);
    expect(audits("hr.pre_joiner_updated")).toHaveLength(3);
    expect(hooks.sync).toHaveLength(2);

    // Clearing an optional field is a change; the fields are named, never their values.
    await update(id, { phone: null, department: null });
    expect(rowOf(id)).toMatchObject({ phone: null, department: null });
    expect(audits("hr.pre_joiner_updated")[3].metadata).toEqual({ preJoinerId: id, fields: ["phone", "department"] });
  });

  it("an edit re-checks what changed: a moved date outside the window, an inactive manager and an unknown site are refused; an unchanged old date is not", async () => {
    const id = addPreJoiner({ plannedJoinDate: day("2026-11-01"), managerId: "ravi" });
    expect(await refusedWith(update(id, { plannedJoinDate: "2026-11-10" }))).toMatchObject({ code: "HR_PRE_JOINER_PLANNED_DATE_RANGE" });
    expect(await refusedWith(update(id, { managerId: "gone" }))).toMatchObject({ code: "HR_PRE_JOINER_MANAGER_INVALID" });
    expect(await refusedWith(update(id, { siteId: "site-9" }))).toMatchObject({ code: "HR_PRE_JOINER_SITE_INVALID" });
    // The stored date is 44 days ago: sending it back unchanged with a new name still saves.
    await expect(update(id, { name: "New Name Test", plannedJoinDate: "2026-11-01" })).resolves.toMatchObject({ name: "New Name Test", joinState: "past", daysToJoin: -44 });
    expect(rowOf(id).plannedJoinDate).toEqual(day("2026-11-01"));
    // An edit on an ACCEPTED one shows its seats.
    rowOf(id).status = "ACCEPTED";
    await expect(update(id, { designation: "Test lead" })).resolves.toMatchObject({ seats: { free: 1 } });
    expect(seats.inTxReads).toBe(0);
  });
});

describe("locks (D13)", () => {
  it("every write locks the pre-joiner FOR UPDATE first and never a User row FOR UPDATE (D13)", async () => {
    const { id } = await create();
    // Create inserts a new row: no pre-joiner lock to take, and no User row FOR UPDATE.
    expect(raw.filter((r) => /FOR UPDATE/.test(r.sql))).toHaveLength(0);
    for (const write of [() => update(id, { name: "New Name Test", managerId: "mona" }), () => accept(id), () => withdraw(id)]) {
      raw.length = 0;
      await write();
      expect(raw[0]).toEqual({ sql: "SELECT id FROM `HrPreJoiner` WHERE id = ? FOR UPDATE", values: [id] });
      expect(raw.filter((r) => /`User`/.test(r.sql) && /FOR UPDATE/.test(r.sql))).toHaveLength(0);
    }
  });

  it("lockHrPreJoiner takes FOR UPDATE or LOCK IN SHARE MODE, re-reads without the personal fields, and is 404 for an unknown id", async () => {
    const id = addPreJoiner({ personalEmail: EMAIL, phone: PHONE });
    const row = await run(() => client.$transaction((tx: never) => lock.lockHrPreJoiner(tx, id.toUpperCase(), "share")));
    expect(raw.at(-1)).toEqual({ sql: "SELECT id FROM `HrPreJoiner` WHERE id = ? LOCK IN SHARE MODE", values: [id.toUpperCase()] });
    expect(row.id).toBe(id);
    expect(row).not.toHaveProperty("personalEmail");
    expect(row).not.toHaveProperty("phone");
    expect(await refusedWith(run(() => client.$transaction((tx: never) => lock.lockHrPreJoiner(tx, "nope", "update")))) ).toMatchObject({ code: "HR_PRE_JOINER_NOT_FOUND" });
  });

  it("pre-joiner-lock.ts is a leaf: it imports no other pre-joiner, checklist or service module, so Task 4 can import the lock without a cycle", () => {
    const source = readFileSync(fileURLToPath(new URL("../../src/services/hr-pre-joiners/pre-joiner-lock.ts", import.meta.url)), "utf8");
    const imports = [...source.matchAll(/^import\s.*?from\s+"([^"]+)";$/gms)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["../../middleware/error.js", "@prisma/client"]);
  });

  /** The next transaction does all its work, then fails as the database would at commit: the world rolls every table back. */
  function failNextTransaction(error: unknown) {
    const original = client.$transaction;
    client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
      client.$transaction = original;
      return original(async (tx: unknown) => {
        await fn(tx);
        throw error;
      });
    };
  }

  const CONTENTION: Array<[string, () => unknown]> = [
    ["a Prisma write conflict (P2034)", () => Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" })],
    ["a deadlock reported by the driver (errno 1213 on the cause)", () => Object.assign(new Error("driver error"), { cause: { errno: 1213 } })],
    ["a unique collision (P2002)", () => Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { target: ["userId"] } })]
  ];
  const WRITES: Array<[string, (id: string) => Promise<unknown>]> = [
    ["create", () => create(HR(), body({ name: "Busy Create Test", personalEmail: null }))],
    ["edit", (id) => update(id, { name: "Busy Edit Test" })],
    ["accept", (id) => accept(id)],
    ["withdraw", (id) => withdraw(id)]
  ];
  it.each(CONTENTION.flatMap(([what, error]) => WRITES.map(([write, call]) => [write, what, error, call] as const)))(
    "%s refused by %s is 409 HR_REQUEST_BUSY with the fixed text, and writes nothing",
    async (_write, _what, error, call) => {
      const id = addPreJoiner();
      const before = structuredClone(world.hrPreJoiner);
      failNextTransaction(error());
      expect(await refusedWith(call(id))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY", message: "Someone else is changing this joiner. Try again." });
      expect(world.hrPreJoiner).toEqual(before);
      expect(world.auditLog).toHaveLength(0);
      expect(hooks.sync).toHaveLength(0);
    }
  );

  it("another failure inside the transaction passes through unchanged (never turned into a 409)", async () => {
    const id = addPreJoiner();
    failNextTransaction(Object.assign(new Error("boom"), { code: "P2025" }));
    await expect(accept(id)).rejects.toMatchObject({ code: "P2025" });
    expect(world.auditLog).toHaveLength(0);
  });
});

describe("the control plane is never called while a row is locked (D5)", () => {
  it("an edit or accept reads the seats before its transaction, even when the joiner is accepted between the early read and the lock", async () => {
    const offered = addPreJoiner();
    changeBeforeNextTransaction(() => Object.assign(rowOf(offered), { status: "ACCEPTED", acceptedAt: new Date() }));
    await expect(update(offered, { designation: "Test lead" })).resolves.toMatchObject({ status: "ACCEPTED", seats: { limit: 10, used: 9, free: 1 } });
    const accepted = addPreJoiner({ status: "ACCEPTED", acceptedAt: new Date() });
    await expect(update(accepted, { designation: "Test lead" })).resolves.toMatchObject({ seats: { free: 1 } });
    await expect(accept(accepted)).resolves.toMatchObject({ seats: { free: 1 } });
    const created = await create(HR(), body({ name: "Seats Create Test", personalEmail: null }));
    await accept(created.id);
    await withdraw(created.id);
    expect(seats.reads).toBeGreaterThan(0);
    expect(seats.inTxReads).toBe(0);
  });

  it("a view built with seats: null shows none and reads nothing; a read outside a transaction reads them", async () => {
    const id = addPreJoiner({ status: "ACCEPTED", acceptedAt: new Date() });
    const inTx = await run(() => client.$transaction((tx: never) => views.hrPreJoinerViewOf(tx, HR(), id, { seats: null })));
    expect(inTx.seats).toBeNull();
    expect(seats.reads).toBe(0);
    expect((await detail(id)).seats).toEqual({ limit: 10, used: 9, free: 1, acceptedWaiting: 1 });
    expect(seats.reads).toBe(1);
    expect(seats.inTxReads).toBe(0);
  });
});

describe("the views (D5, D16, D18)", () => {
  it("documentsToCheck drops MEDICAL documents for a viewer without hr:documents:sensitive (Review Focus 4)", async () => {
    const id = addPreJoiner();
    const doc = (typeId: string, over: Record<string, unknown> = {}) =>
      world.hrDocument.push({ id: randomUUID(), preJoinerId: id, userId: null, typeId, status: "PENDING", deletedAt: null, purgedAt: null, uploadedById: "hal", ...over });
    doc(TYPE.pan);
    doc(TYPE.medical);
    doc(TYPE.addr, { status: "VERIFIED" });
    doc(TYPE.degree, { deletedAt: new Date() });
    doc(TYPE.degree, { purgedAt: new Date() });
    // Another person's pending document counts for them only.
    world.hrDocument.push({ id: randomUUID(), preJoinerId: null, userId: "ivan", typeId: TYPE.pan, status: "PENDING", deletedAt: null, purgedAt: null, uploadedById: "hal" });
    expect((await detail(id, HR_ADMIN())).documentsToCheck).toBe(2);
    expect((await detail(id, PLAIN_HR())).documentsToCheck).toBe(1);
    expect((await list({}, PLAIN_HR())).items[0].documentsToCheck).toBe(1);
    expect((await list({}, HR_ADMIN())).items[0].documentsToCheck).toBe(2);
  });

  it("the Upcoming list is by planned date; Joined and Withdrawn are newest first; the cursor pages through; one batched read per lookup", async () => {
    const late = addPreJoiner({ name: "Late Test", plannedJoinDate: day("2027-02-01"), managerId: "ravi", siteId: "site-1" });
    const soon = addPreJoiner({ name: "Soon Test", plannedJoinDate: day("2026-12-20"), status: "ACCEPTED", managerId: "mona", siteId: "site-2" });
    const mid = addPreJoiner({ name: "Mid Test", plannedJoinDate: day("2027-01-10"), managerId: "ravi" });
    const j1 = addPreJoiner({ status: "JOINED", userId: "ivan", joinedAt: new Date("2026-12-10T00:00:00Z") });
    const j2 = addPreJoiner({ status: "JOINED", userId: "vera", joinedAt: new Date("2026-12-12T00:00:00Z") });
    const w1 = addPreJoiner({ status: "WITHDRAWN", withdrawnAt: new Date("2026-12-11T00:00:00Z"), withdrawReason: "NO_SHOW" });

    calls.length = 0;
    const page = await list({ take: "2" });
    expect(page.items.map((i) => i.id)).toEqual([soon, mid]);
    expect(page.items[0]).toMatchObject({ joinState: "upcoming", daysToJoin: 5, manager: { id: "mona" }, site: { id: "site-2", name: "Test Hyderabad" } });
    // No N+1: one read each of the people, the sites, the runs, the MEDICAL types and the pending counts.
    expect(calls.filter((c) => c === "user.findMany")).toHaveLength(1);
    expect(calls.filter((c) => c === "attendanceSite.findMany")).toHaveLength(1);
    expect(calls.filter((c) => c === "hrChecklistRun.findMany")).toHaveLength(1);
    expect(calls.filter((c) => c === "hrDocument.groupBy")).toHaveLength(1);
    expect(page.nextCursor).toBe(mid);
    const next = await list({ take: "2", cursor: page.nextCursor });
    expect(next).toEqual({ items: [expect.objectContaining({ id: late })], nextCursor: null });

    expect((await list({ status: "joined" })).items.map((i) => i.id)).toEqual([j2, j1]);
    expect((await list({ status: "joined", take: 1, cursor: j2 })).items.map((i) => i.id)).toEqual([j1]);
    expect((await list({ status: "joined" })).items[0].userId).toBe("vera");
    expect((await list({ status: "withdrawn" })).items.map((i) => i.id)).toEqual([w1]);

    expect(await refusedWith(list({ cursor: j1 }))).toMatchObject({ statusCode: 422, code: "HR_CURSOR_INVALID" });
    await expect(list({ take: "51" })).rejects.toThrow();
    await expect(list({ status: "everyone" })).rejects.toThrow();
  });

  it("the view shows the open joining checklist with its progress, and offers no start while one is open", async () => {
    const id = addPreJoiner({ status: "ACCEPTED", acceptedAt: new Date("2026-12-10T00:00:00Z") });
    const runId = randomUUID();
    world.hrChecklistRun.push({ id: runId, kind: "ONBOARDING", preJoinerId: id, subjectUserId: null, status: "OPEN", anchorDate: day("2027-01-04"), templateId: "t", templateName: "Standard joining", templateVersion: 1, startedById: "hal", createdAt: new Date() });
    world.hrChecklistTask.push(
      { id: randomUUID(), runId, status: "DONE", dueDate: day("2026-12-10") },
      { id: randomUUID(), runId, status: "TODO", dueDate: day("2026-12-12") },
      { id: randomUUID(), runId, status: "TODO", dueDate: day("2027-01-04") }
    );
    const view = await detail(id);
    expect(view.checklist).toEqual({ runId, progress: { done: 1, total: 3, overdue: 1 } });
    expect(view.can).toMatchObject({ startChecklist: false, convert: true });
  });

  it("a finished (DONE) joining checklist still counts: the view and the list show it and offer no start; OPEN wins over DONE; a CANCELLED one does not count (final review SHOULD-FIX 1)", async () => {
    const id = addPreJoiner({ status: "ACCEPTED", acceptedAt: new Date("2026-12-10T00:00:00Z") });
    const base = { kind: "ONBOARDING", preJoinerId: id, subjectUserId: null, anchorDate: day("2027-01-04"), templateId: "t", templateName: "Standard joining", templateVersion: 1, startedById: "hal" };
    const cancelled = randomUUID();
    world.hrChecklistRun.push({ ...base, id: cancelled, status: "CANCELLED", createdAt: new Date("2026-12-12T00:00:00Z") });
    const before = await detail(id);
    expect(before.checklist).toBeNull();
    expect(before.can.startChecklist).toBe(true);

    const doneId = randomUUID();
    world.hrChecklistRun.push({ ...base, id: doneId, status: "DONE", createdAt: new Date("2026-12-11T00:00:00Z") });
    world.hrChecklistTask.push({ id: randomUUID(), runId: doneId, status: "DONE", dueDate: day("2026-12-10") }, { id: randomUUID(), runId: doneId, status: "SKIPPED", dueDate: day("2026-12-12") });
    const finished = await detail(id);
    expect(finished.checklist).toEqual({ runId: doneId, progress: expect.objectContaining({ total: 2 }) });
    expect(finished.can).toMatchObject({ startChecklist: false, convert: true });
    expect((await list({})).items.find((i) => i.id === id)?.checklist?.runId).toBe(doneId);

    // An OPEN run (older than the DONE one) is the one shown: conversion moves the OPEN run first.
    const openId = randomUUID();
    world.hrChecklistRun.push({ ...base, id: openId, status: "OPEN", createdAt: new Date("2026-12-01T00:00:00Z") });
    expect((await detail(id)).checklist?.runId).toBe(openId);
  });
});

describe("personal data (D2, Review Focus 4)", () => {
  it("no error message, audit row or log line contains the name, the personal email or the phone", async () => {
    const markers = [NAME, EMAIL, PHONE, NAME.toLowerCase(), EMAIL.toUpperCase()];
    const errors: AppError[] = [];
    const { id } = await create();
    errors.push(await refusedWith(create(HR(), body({ name: "Asha Test", personalEmail: EMAIL.toUpperCase() }))));
    errors.push(await refusedWith(create(HR(), body({ managerId: "gone", personalEmail: "asha.other@example.com" }))));
    errors.push(await refusedWith(create(HR(), body({ plannedJoinDate: "2020-01-01" }))));
    errors.push(await refusedWith(update(id, { managerId: "bot", name: NAME })));
    await update(id, { name: "Asha Test Two", phone: "+91 90000 00001" });
    await accept(id);
    await withdraw(id, "OTHER");
    errors.push(await refusedWith(update(id, { name: NAME, personalEmail: EMAIL, phone: PHONE })));
    // A schema refusal's messages are fixed too.
    const zod = await run(() => svc.createHrPreJoiner(HR(), body({ personalEmail: `${EMAIL}x@`, phone: `${PHONE}abc` }))).catch((e: unknown) => e);
    const texts = [...errors.map((e) => e.message), JSON.stringify((zod as { issues?: unknown }).issues ?? zod), JSON.stringify(world.auditLog), ...logged];
    for (const text of texts) for (const marker of markers) expect(text).not.toContain(marker);
    expect(world.auditLog.length).toBeGreaterThan(0);
  });
});
