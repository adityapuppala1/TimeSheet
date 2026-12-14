/**
 * The HR profile service against REAL MySQL/MariaDB (plan 2 Task 2): the throwaway `<db>_test`
 * tenant database that tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for
 * every run, never a dev tenant's data. Invented, masked data only.
 *
 * What only a real database can prove:
 *   - D12: every EmployeeProfile write locks the subject's User row first, so two first writes on a
 *     person with no profile row serialise (one creates the row, the other updates it), never a
 *     P2002 or a 500 (Review Focus 3);
 *   - the same holds for a low-risk save racing an approval of a PROFILE_SENSITIVE request (Task 3),
 *     in either order: the approval's apply takes the same subject lock, so both land in one row;
 *   - a PAN ciphertext is bound to its own row by the AAD (id = userId): copied onto someone else's
 *     row it fails its tag check;
 *   - S1 (Task 4, Review Focus 2): a work-email change and a bank request racing on the same person
 *     never end with both the email changed and the bank change applied inside the cooling window,
 *     because both take the subject's User row lock and each re-checks the other under it;
 *   - Task 5: the request route's front (requestHrProfileChange) answers HR_BANK_COOLING from the
 *     real row before the engine, and its answer is the subject view (no reason, no flag).
 *
 * The tenant client is built the way production builds it (omit: TENANT_CLIENT_OMIT), so a path that
 * forgot to name an omitted column would fail here too. The module gate and status are mocked to
 * "core on": the plan entitlement lives in the control plane and has its own tests. The change notices
 * are mocked: they run in the background and would mail real people's test addresses.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: false, onboarding: false, offboarding: false, payroll: false };

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = { entitled: ON, enabled: ON, documentStorageMb: 0 };
  return { ...real, assertHrmsModuleEnabled: vi.fn(async () => status), getHrmsStatus: vi.fn(async () => status) };
});

/** Test seam for the staged races: when armed, the next audit insert of the armed action (made INSIDE
 *  its transaction, after the subject lock: hr.profile_updated for a save, hr.change_requested for a
 *  create) waits until released. Every other audit goes straight to the real auditTx. */
const auditHold = vi.hoisted(() => ({ armed: null as null | { action: string; reached: () => void; release: Promise<void> } }));

vi.mock("../../src/services/audit.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/audit.service.js")>();
  return {
    ...real,
    auditTx: async (...args: Parameters<typeof real.auditTx>) => {
      const hold = auditHold.armed;
      if (hold && args[2] === hold.action) {
        auditHold.armed = null;
        hold.reached();
        await hold.release;
      }
      return real.auditTx(...args);
    }
  };
});

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const svc = await import("../../src/services/hr-profile/profile.service.js");
const registry = await import("../../src/services/hr-change/registry.js");
const changes = await import("../../src/services/hr-change/hr-change.service.js");
const { PROFILE_CHANGE_HANDLER } = await import("../../src/services/hr-profile/profile-change.handler.js");
const { profileAad } = await import("../../src/services/hr-profile/profile-fields.js");
const { encryptHrField } = await import("../../src/utils/hr-crypto.js");
const { guardWorkEmailChange } = await import("../../src/services/hr-profile/email-swap.js");
const { requestHrProfileChange } = await import("../../src/services/hr-profile/profile-request.service.js");

const ORG = "org-hr-profile-integration";
const RUN = Date.now().toString(36);
const PAN = "ABCDE1234F";

let tenant: PrismaClient;
const ids = { owner: "", other: "", hr: "", racer: "", racer2: "", checker: "", swapA: "", swapB: "", swapC: "", swapD: "", swapE: "" };
const HR_PERMISSIONS = ["hr:view", "hr:manage"];
const HR_ADMIN_PERMISSIONS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-profile-integration");
const employee = (id: string) => ({ id, role: "EMPLOYEE", permissions: [] as string[], ip: "127.0.0.1" });
const hr = (id: string) => ({ id, role: "HR", permissions: HR_PERMISSIONS, ip: "127.0.0.1" });
const hrAdmin = (id: string) => ({ id, role: "HR_ADMIN", permissions: HR_ADMIN_PERMISSIONS, ip: "127.0.0.1" });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Holds the next decision on `requestId` INSIDE its transaction (after its row locks, through the
 *  engine's test-only seam) until `release` is called. */
function holdDecision(requestId: string) {
  const reached = deferred();
  const release = deferred();
  changes.setHrDecisionPauseForTests(async (id) => {
    if (id !== requestId) return;
    changes.setHrDecisionPauseForTests(null);
    reached.resolve();
    await release.promise;
  });
  return { reached: reached.promise, release: release.resolve };
}

/** Waits until some transaction ON THIS TEST DATABASE is blocked on a row lock, so a race is staged
 *  deterministically rather than by timing (as hr-change-request.integration.test.ts does). */
async function untilLockWait(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await tenant.$queryRaw<Array<{ n: bigint | number }>>`
      SELECT COUNT(*) AS n FROM information_schema.INNODB_TRX t
      JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
      WHERE t.trx_state = 'LOCK WAIT' AND p.DB = DATABASE()`;
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("No transaction ever waited on a row lock.");
}

/** Holds the next low-risk profile save INSIDE its transaction (subject locked, row upserted) until
 *  `release` is called. */
function holdProfileSave() {
  return holdAudit("hr.profile_updated");
}

/** Holds the next transaction that audits `action` INSIDE itself, after its locks, until `release`. */
function holdAudit(action: string) {
  const reached = deferred();
  const release = deferred();
  auditHold.armed = { action, reached: reached.resolve, release: release.promise };
  return { reached: reached.promise, release: release.resolve };
}

afterEach(() => {
  changes.setHrDecisionPauseForTests(null);
  auditHold.armed = null;
});

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Profile ${key} Test`, email: `hr-profile-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("owner", "EMPLOYEE");
  await addUser("other", "EMPLOYEE");
  await addUser("hr", "HR");
  await addUser("racer", "EMPLOYEE");
  await addUser("racer2", "EMPLOYEE");
  await addUser("checker", "HR_ADMIN");
  await addUser("swapA", "EMPLOYEE");
  await addUser("swapB", "EMPLOYEE");
  await addUser("swapC", "EMPLOYEE");
  await addUser("swapD", "EMPLOYEE");
  await addUser("swapE", "EMPLOYEE");
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(PROFILE_CHANGE_HANDLER);
});

afterAll(async () => {
  if (tenant) {
    registry.resetHrChangeHandlersForTests();
    const people = Object.values(ids).filter(Boolean);
    const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: { in: people } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrChangeRequest", entityId: { in: requests.map((r) => r.id) } } });
    await tenant.hrChangeRequest.deleteMany({ where: { subjectUserId: { in: people } } });
    await tenant.auditLog.deleteMany({ where: { entity: "EmployeeProfile", entityId: { in: people } } });
    await tenant.employeeProfile.deleteMany({ where: { userId: { in: people } } });
    await tenant.user.deleteMany({ where: { id: { in: people } } });
    await tenant.$disconnect();
  }
});

describe("HR profile: real database", () => {
  it("two first low-risk saves racing on a person with no EmployeeProfile row both succeed: one row, both changes (D12)", async () => {
    expect(await tenant.employeeProfile.count({ where: { userId: ids.owner } })).toBe(0);
    const results = await Promise.allSettled([
      run(() => svc.updateHrProfile(employee(ids.owner), ids.owner, { bloodGroup: "O+" })),
      run(() => svc.updateHrProfile(hr(ids.hr), ids.owner, { noticePeriodDays: 45 }))
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const rows = await tenant.employeeProfile.findMany({ where: { userId: ids.owner }, select: { bloodGroup: true, noticePeriodDays: true } });
    expect(rows).toEqual([{ bloodGroup: "O+", noticePeriodDays: 45 }]);
    expect(await tenant.auditLog.count({ where: { action: "hr.profile_updated", entityId: ids.owner } })).toBe(2);
  });

  it("the first low-risk save and an approval racing on a person with no EmployeeProfile row both succeed (Review Focus 3)", async () => {
    const request = await run(() =>
      changes.createHrChangeRequest(employee(ids.racer), {
        kind: "PROFILE_SENSITIVE",
        subjectUserId: ids.racer,
        payload: { field: "pan", value: PAN },
        reason: "New PAN card issued"
      })
    );
    expect(await tenant.employeeProfile.count({ where: { userId: ids.racer } })).toBe(0);

    // The approval holds the subject's lock (inside its transaction) while the first save starts and
    // waits on it; then the approval creates the row and the save, let through, updates it.
    const hold = holdDecision(request.id);
    const approving = run(() => changes.approveHrChangeRequest(hrAdmin(ids.checker), request.id, { payloadHash: request.payloadHash }));
    await hold.reached;
    const saving = run(() => svc.updateHrProfile(employee(ids.racer), ids.racer, { bloodGroup: "B+" }));
    await untilLockWait();
    hold.release();
    const results = await Promise.allSettled([approving, saving]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);

    const rows = await tenant.employeeProfile.findMany({ where: { userId: ids.racer }, select: { bloodGroup: true, panLast4: true, panEnc: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ bloodGroup: "B+", panLast4: PAN.slice(-4) });
    expect(await run(() => svc.revealHrProfileField(employee(ids.racer), ids.racer, { field: "pan" }))).toEqual({ field: "pan", value: PAN });
    expect((await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: request.id }, select: { status: true } })).status).toBe("APPROVED");
  });

  it("the reverse order: a first low-risk save holds the subject's lock, the approval waits on it, and both land in one row", async () => {
    const request = await run(() =>
      changes.createHrChangeRequest(employee(ids.racer2), {
        kind: "PROFILE_SENSITIVE",
        subjectUserId: ids.racer2,
        payload: { field: "pan", value: PAN },
        reason: "New PAN card issued"
      })
    );
    expect(await tenant.employeeProfile.count({ where: { userId: ids.racer2 } })).toBe(0);

    // The save creates the row and stops inside its transaction, the subject's User row locked; the
    // approval then waits on that lock (lockAndJudge) and, let through, updates the same row.
    const hold = holdProfileSave();
    const saving = run(() => svc.updateHrProfile(employee(ids.racer2), ids.racer2, { bloodGroup: "A+" }));
    await hold.reached;
    const approving = run(() => changes.approveHrChangeRequest(hrAdmin(ids.checker), request.id, { payloadHash: request.payloadHash }));
    await untilLockWait();
    hold.release();
    const results = await Promise.allSettled([saving, approving]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);

    const rows = await tenant.employeeProfile.findMany({ where: { userId: ids.racer2 }, select: { bloodGroup: true, panLast4: true } });
    expect(rows).toEqual([{ bloodGroup: "A+", panLast4: PAN.slice(-4) }]);
    expect(await run(() => svc.revealHrProfileField(employee(ids.racer2), ids.racer2, { field: "pan" }))).toEqual({ field: "pan", value: PAN });
    expect((await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: request.id }, select: { status: true, matchIdx: true } }))).toEqual({
      status: "APPROVED",
      matchIdx: null
    });
  });

  it("two people's pending bank requests for the same account flag each other on a real database (D10), and a decision clears matchIdx", async () => {
    const bank = { accountNumber: "000111222333", ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Joint Test" };
    const ask = (userId: string) =>
      run(() => changes.createHrChangeRequest(employee(userId), { kind: "PROFILE_SENSITIVE", subjectUserId: userId, payload: { field: "bank", value: bank }, reason: "Joint account" }));
    const first = await ask(ids.owner);
    const second = await ask(ids.other);
    const rows = await tenant.hrChangeRequest.findMany({ where: { id: { in: [first.id, second.id] } }, select: { id: true, flag: true, matchIdx: true } });
    expect(rows.map((r) => r.flag)).toEqual(["SHARED_BANK_ACCOUNT", "SHARED_BANK_ACCOUNT"]);
    expect(rows.every((r) => /^v\d+:[0-9a-f]{64}$/.test(r.matchIdx ?? ""))).toBe(true);
    // The makers never see it; the checker does.
    expect([first.flag, second.flag]).toEqual([null, null]);
    expect((await run(() => changes.getHrChangeRequestView(hrAdmin(ids.checker), first.id))).flag).toBe("SHARED_BANK_ACCOUNT");
    for (const r of [first, second]) await run(() => changes.cancelHrChangeRequest(employee(r.id === first.id ? ids.owner : ids.other), r.id, {}));
    expect(await tenant.hrChangeRequest.count({ where: { id: { in: [first.id, second.id] }, matchIdx: { not: null } } })).toBe(0);
  });

  it("a revealed PAN decrypts only under its own userId: copying panEnc to another person's row fails with HR_DECRYPT_FAILED", async () => {
    const panEnc = encryptHrField(PAN, profileAad(ORG, ids.owner, "pan"));
    await tenant.employeeProfile.upsert({
      where: { userId: ids.owner },
      create: { userId: ids.owner, panEnc, panLast4: PAN.slice(-4) },
      update: { panEnc, panLast4: PAN.slice(-4) }
    });
    expect(await run(() => svc.revealHrProfileField(employee(ids.owner), ids.owner, { field: "pan" }))).toEqual({ field: "pan", value: PAN });

    await tenant.employeeProfile.create({ data: { userId: ids.other, panEnc, panLast4: PAN.slice(-4) } });
    await expect(run(() => svc.revealHrProfileField(employee(ids.other), ids.other, { field: "pan" }))).rejects.toMatchObject({ code: "HR_DECRYPT_FAILED" });

    // The owner's reveal was audited, without the value; the failed one was not.
    const audits = await tenant.auditLog.findMany({ where: { action: "hr.profile_revealed", entityId: { in: [ids.owner, ids.other] } }, select: { entityId: true, metadata: true } });
    expect(audits).toEqual([{ entityId: ids.owner, metadata: { subjectUserId: ids.owner, field: "pan" } }]);
    // The view masks it.
    const view = await run(() => svc.getHrProfileView(employee(ids.owner), ids.owner));
    expect(view.sensitive.pan.masked).toBe("XXXX234F");
    expect(JSON.stringify(view)).not.toContain(PAN);
  });
});

describe("S1: the work-email swap against a real database (Task 4, Review Focus 2)", () => {
  const BANK = { accountNumber: "000123456789", ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Test" };

  /** The user PATCH's shape, through the PATCH's own runner (hrSubjectTransaction: READ COMMITTED):
   *  the subject's User row locked (D12), the guard through `tx`, then the update. With `hold`, it
   *  stops after the guard, the lock held, until released. With `readFirst`, it makes a plain read
   *  before the lock (as a later edit to the PATCH might), which at REPEATABLE READ would fix the
   *  snapshot the guard then reads from. */
  const changeEmail = (userId: string, hold?: { reached: () => void; release: Promise<void> }, readFirst = false) =>
    run(() =>
      svc.hrSubjectTransaction(async (tx) => {
        if (readFirst) await tx.hrChangeRequest.count({ where: { subjectUserId: userId } });
        await svc.lockProfileSubject(tx, userId);
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
        await guardWorkEmailChange(tx, userId, user.email, new Date());
        if (hold) {
          hold.reached();
          await hold.release;
        }
        await tx.user.update({ where: { id: userId }, data: { email: `moved-${user.email}` }, select: { id: true } });
      }, () => Object.assign(new Error("busy"), { code: "USER_BUSY" }))
    );
  const askBank = (userId: string) =>
    run(() => changes.createHrChangeRequest(employee(userId), { kind: "PROFILE_SENSITIVE", subjectUserId: userId, payload: { field: "bank", value: BANK }, reason: "Salary account moved" }));
  const emailOf = async (userId: string) => (await tenant.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email;
  const bankApplied = async (userId: string) =>
    (await tenant.employeeProfile.findUnique({ where: { userId }, select: { bankAccountLast4: true } }))?.bankAccountLast4 === "6789";
  const codeOf = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? (r.reason as { code?: string }).code : null);

  it("the email change holds the lock first: the bank request waiting on it is refused with HR_BANK_COOLING once it commits", async () => {
    const reached = deferred();
    const release = deferred();
    const emailing = changeEmail(ids.swapA, { reached: reached.resolve, release: release.promise });
    await reached.promise;
    const asking = askBank(ids.swapA);
    await untilLockWait();
    release.resolve();
    const [email, ask] = await Promise.allSettled([emailing, asking]);
    expect(email.status).toBe("fulfilled");
    expect(codeOf(ask)).toBe("HR_BANK_COOLING");
    expect(await emailOf(ids.swapA)).toMatch(/^moved-/);
    expect(await tenant.hrChangeRequest.count({ where: { subjectUserId: ids.swapA } })).toBe(0);
    expect(await bankApplied(ids.swapA)).toBe(false);
  });

  it("the bank request commits first: the email change is refused with HR_EMAIL_LOCKED, and the approval then applies", async () => {
    const request = await askBank(ids.swapB);
    const before = await emailOf(ids.swapB);
    await expect(changeEmail(ids.swapB)).rejects.toMatchObject({ code: "HR_EMAIL_LOCKED" });
    expect(await emailOf(ids.swapB)).toBe(before);
    expect(await tenant.employeeProfile.count({ where: { userId: ids.swapB, workEmailChangedAt: { not: null } } })).toBe(0);
    await run(() => changes.approveHrChangeRequest(hrAdmin(ids.checker), request.id, { payloadHash: request.payloadHash }));
    expect(await bankApplied(ids.swapB)).toBe(true);
  });

  it("a sensitive create holds the subject's lock, the email change waits on it, and once the create commits the change is refused with HR_EMAIL_LOCKED", async () => {
    const before = await emailOf(ids.swapD);
    const hold = holdAudit("hr.change_requested");
    const asking = askBank(ids.swapD);
    await hold.reached;
    // The PATCH reads before its lock (readFirst): at READ COMMITTED the guard, reading after the
    // lock, still sees the request that committed while it waited. At REPEATABLE READ it would not.
    const emailing = changeEmail(ids.swapD, undefined, true);
    await untilLockWait();
    hold.release();
    const [ask, email] = await Promise.allSettled([asking, emailing]);
    expect(ask.status).toBe("fulfilled");
    expect(codeOf(email)).toBe("HR_EMAIL_LOCKED");
    expect(await emailOf(ids.swapD)).toBe(before);
    expect(await tenant.employeeProfile.count({ where: { userId: ids.swapD, workEmailChangedAt: { not: null } } })).toBe(0);
  });

  it("an email change and a bank request racing never end with both the email changed and the bank change applied within 72 hours (Review Focus 2)", async () => {
    const before = await emailOf(ids.swapC);
    const [email, ask] = await Promise.allSettled([changeEmail(ids.swapC), askBank(ids.swapC)]);
    let approval: PromiseSettledResult<unknown> | null = null;
    if (ask.status === "fulfilled") {
      const request = ask.value;
      [approval] = await Promise.allSettled([
        run(() => changes.approveHrChangeRequest(hrAdmin(ids.checker), request.id, { payloadHash: request.payloadHash }))
      ]);
    }
    const emailChanged = (await emailOf(ids.swapC)) !== before;
    const applied = await bankApplied(ids.swapC);
    expect(emailChanged && applied).toBe(false);
    // Exactly one side lost, and with the guard's own code.
    if (email.status === "rejected") expect(codeOf(email)).toBe("HR_EMAIL_LOCKED");
    else if (ask.status === "rejected") expect(codeOf(ask)).toBe("HR_BANK_COOLING");
    else expect(approval && codeOf(approval)).toBe("HR_BANK_COOLING");
  });
});

describe("the request route's front against a real database (Task 5, Review Focus 2)", () => {
  it("after a work-email change, a bank request is refused with HR_BANK_COOLING before the engine; a PAN request goes ahead as the subject view", async () => {
    const userId = ids.swapE;
    await run(() =>
      svc.hrSubjectTransaction(async (tx) => {
        await svc.lockProfileSubject(tx, userId);
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
        await guardWorkEmailChange(tx, userId, user.email, new Date());
        await tx.user.update({ where: { id: userId }, data: { email: `moved-${user.email}` }, select: { id: true } });
      }, () => new Error("busy"))
    );
    const bank = { accountNumber: "000123456789", ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Test" };
    for (const who of [employee(userId), hr(ids.hr)]) {
      await expect(run(() => requestHrProfileChange(who, userId, { field: "bank", value: bank, reason: "Salary account moved" }))).rejects.toMatchObject({
        code: "HR_BANK_COOLING"
      });
    }
    expect(await tenant.hrChangeRequest.count({ where: { subjectUserId: userId } })).toBe(0);

    const view = await run(() => requestHrProfileChange(employee(userId), userId, { field: "pan", value: PAN, reason: "New PAN card issued" }));
    expect(view).toMatchObject({ status: "PENDING", field: "pan", afterMasked: "XXXX234F", madeByMe: true, canCancel: true });
    expect(Object.keys(view)).not.toContain("reason");
    expect(Object.keys(view)).not.toContain("flag");
    expect(JSON.stringify(view)).not.toContain(PAN);
    await expect(run(() => requestHrProfileChange(employee(userId), userId, { field: "pan", value: PAN, reason: "Again" }))).rejects.toMatchObject({
      code: "HR_REQUEST_PENDING"
    });
  });
});
