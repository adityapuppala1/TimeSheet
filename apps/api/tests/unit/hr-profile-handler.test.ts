/**
 * HRMS phase 2 (plan 2 Task 3): the PROFILE_SENSITIVE handler (services/hr-profile/
 * profile-change.handler.ts) driven through the REAL maker-checker engine, the engine's new hooks
 * (a per-field mask, the `flag` code, `subjectLink`), the subject's own list
 * (listSubjectHrChanges), and the work-email swap guards (services/hr-profile/email-swap.ts), against
 * the in-memory tenant of tests/helpers/hr-change-world.ts through the REAL tenant context.
 *
 * The production handler is registered after resetHrChangeHandlersForTests(), as every engine test
 * resets first. The HRMS gate is mocked "core on"; the key ring is swappable per test (rotation);
 * the notices are mocked (their own tests are hr-change-notices / hr-change-notice-wiring).
 * Invented, masked data only.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { makeTestHandler } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ ring: null as unknown }));

vi.mock("../../src/services/hrms-settings.service.js", () => {
  const status = { entitled: { core: true }, enabled: { core: true }, documentStorageMb: 0 };
  return {
    assertHrmsModuleEnabled: vi.fn(async () => status),
    getHrmsStatus: vi.fn(async () => status),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

vi.mock("../../src/utils/hr-crypto.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/utils/hr-crypto.js")>();
  return { ...real, getHrKeyRing: () => (gate.ring as ReturnType<typeof real.getHrKeyRing> | null) ?? real.getHrKeyRing() };
});

// Programme phase 7: its own sweeps, and the modules they load, are tested with it.
vi.mock("../../src/services/hr-support/ticks.js", () => ({ runHrSupportDaily: async () => undefined }));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");
const { PROFILE_CHANGE_HANDLER } = await import("../../src/services/hr-profile/profile-change.handler.js");
const swap = await import("../../src/services/hr-profile/email-swap.js");
const { profileAad, BANK_INDEX_PURPOSE } = await import("../../src/services/hr-profile/profile-fields.js");
const crypto = await import("../../src/utils/hr-crypto.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");

const ORG = "org-1";
const PAN = "ABCDE1234F";
const OLD_PAN = "PQRST6789K";
const UAN = "100200300400";
const ACCOUNT = "000123456789";
const OLD_ACCOUNT = "000987654321";
const BANK = { accountNumber: ACCOUNT, ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Kumari" };
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const ASHA = () => actor("asha", "EMPLOYEE");
const EVE = () => actor("eve", "EMPLOYEE");
const HAL = () => actor("hal", "HR");
const HANA = () => actor("hana", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const ask = (a: ReturnType<typeof actor>, subjectUserId: string, payload: unknown, kind = "PROFILE_SENSITIVE") =>
  run(() => svc.createHrChangeRequest(a, { kind, subjectUserId, payload, reason: "Updated documents received" } as never));
const rowOf = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const approve = (a: ReturnType<typeof actor>, id: string) => run(() => svc.approveHrChangeRequest(a, id, { payloadHash: rowOf(id).payloadHash }));
const reject = (a: ReturnType<typeof actor>, id: string, note: string) => run(() => svc.rejectHrChangeRequest(a, id, { note }));
const profileOf = (userId: string) => world.employeeProfile.find((p) => p.userId === userId);
const hexKey = () => randomBytes(32).toString("hex");

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function seedProfile(userId: string, over: Record<string, unknown> = {}) {
  world.employeeProfile.push({
    userId,
    legalName: null,
    panEnc: null,
    panLast4: null,
    aadhaarLast4: null,
    uanEnc: null,
    uanLast4: null,
    bankAccountEnc: null,
    bankAccountLast4: null,
    bankAccountIdx: null,
    bankIfsc: null,
    bankName: null,
    accountHolderName: null,
    previousWorkEmail: null,
    workEmailChangedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  });
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  gate.ring = null;
  ({ client, calls } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", email: "asha@example.test", dateOfBirth: new Date("1990-05-14T00:00:00Z") });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal HR" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Admin" });
  addHrUser(world, { id: "hugo", role: "HR_ADMIN", name: "Hugo Admin" });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(PROFILE_CHANGE_HANDLER);
});

afterEach(() => registry.resetHrChangeHandlersForTests());

describe("PROFILE_SENSITIVE: ask and apply", () => {
  it("the employee asks for their own PAN change; an HR admin approves; panEnc decrypts under (org, EmployeeProfile, userId, 'pan') and panLast4 is set", async () => {
    const view = await ask(ASHA(), "asha", { field: "pan", value: " abcde1234f " });
    expect(view.fieldLabel).toBe("PAN");
    expect(view.afterMasked).toBe("XXXX234F");
    await approve(HANA(), view.id);
    const p = profileOf("asha")!;
    expect(crypto.decryptHrField(p.panEnc, profileAad(ORG, "asha", "pan"))).toBe(PAN);
    expect(() => crypto.decryptHrField(p.panEnc, profileAad(ORG, "eve", "pan"))).toThrow();
    expect(p.panLast4).toBe("234F");
    expect(p.updatedById).toBe("hana");
    expect(rowOf(view.id).status).toBe("APPROVED");
  });

  it("HR with hr:manage asks for someone else's bank change; a different HR admin approves; all four bank columns, last 4 and the blind index are written", async () => {
    const view = await ask(HAL(), "eve", { field: "bank", value: { ...BANK, accountNumber: "0001-2345 6789" } });
    expect(view.fieldLabel).toBe("Bank account");
    await approve(HANA(), view.id);
    const p = profileOf("eve")!;
    expect(crypto.decryptHrField(p.bankAccountEnc, profileAad(ORG, "eve", "bankAccount"))).toBe(ACCOUNT);
    expect(p.bankAccountLast4).toBe("6789");
    expect(p.bankAccountIdx).toBe(crypto.hrBlindIndex(BANK_INDEX_PURPOSE, ACCOUNT, ORG));
    expect([p.bankIfsc, p.bankName, p.accountHolderName]).toEqual([BANK.ifsc, BANK.bankName, BANK.accountHolderName]);
    expect(p.updatedById).toBe("hana");
  });

  it("an employee cannot ask about someone else (HR_NOT_MAKER)", async () => {
    expect((await refusedWith(ask(EVE(), "asha", { field: "pan", value: PAN }))).code).toBe("HR_NOT_MAKER");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("a second pending bank request for the same person is refused (HR_REQUEST_PENDING); a pending PAN does not block a bank request", async () => {
    await ask(ASHA(), "asha", { field: "pan", value: PAN });
    await ask(ASHA(), "asha", { field: "bank", value: BANK });
    const second = await refusedWith(ask(HAL(), "asha", { field: "bank", value: { ...BANK, bankName: "Other Test Bank" } }));
    expect(second.code).toBe("HR_REQUEST_PENDING");
    expect(world.hrChangeRequest.map((r) => r.field).sort()).toEqual(["bank", "pan"]);
  });

  it("the request's masked copies are XXXX + last 4, and neither the row, the audit metadata nor the view contains the account number", async () => {
    seedProfile("asha", {
      bankAccountEnc: crypto.encryptHrField(OLD_ACCOUNT, profileAad(ORG, "asha", "bankAccount")),
      bankAccountLast4: OLD_ACCOUNT.slice(-4),
      bankIfsc: "OLDB0004321",
      bankName: "Old Test Bank",
      accountHolderName: "Asha Kumari"
    });
    const view = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    const row = rowOf(view.id);
    expect(row.beforeMasked).toBe("XXXX4321");
    expect(row.afterMasked).toBe("XXXX6789");
    const approved = await approve(HANA(), view.id);
    const everything = JSON.stringify({ row: rowOf(view.id), audit: world.auditLog, view, approved });
    for (const secret of [ACCOUNT, OLD_ACCOUNT, BANK.ifsc, "OLDB0004321", BANK.bankName, "Old Test Bank"]) expect(everything).not.toContain(secret);
  });

  it("a dateOfBirth change applies to User.dateOfBirth and masks as XXXX-MM-DD", async () => {
    const view = await ask(HAL(), "asha", { field: "dateOfBirth", value: "1991-07-09" });
    expect(view.beforeMasked).toBe("XXXX-05-14");
    expect(view.afterMasked).toBe("XXXX-07-09");
    await approve(HANA(), view.id);
    expect((world.user.find((u) => u.id === "asha")!.dateOfBirth as Date).toISOString()).toBe("1991-07-09T00:00:00.000Z");
    expect(JSON.stringify(world.auditLog)).not.toMatch(/1991|1990/);
  });

  it("an approval refuses a date of birth that is in the future on the server's day (HR_DOB_FUTURE) and applies nothing", async () => {
    const future = new Date(Date.now() + 3 * DAY_MS).toISOString().slice(0, 10);
    const view = await ask(HAL(), "asha", { field: "dateOfBirth", value: future });
    expect((await refusedWith(approve(HANA(), view.id))).code).toBe("HR_DOB_FUTURE");
    expect(rowOf(view.id).status).toBe("PENDING");
    expect((world.user.find((u) => u.id === "asha")!.dateOfBirth as Date).toISOString()).toBe("1990-05-14T00:00:00.000Z");
  });

  it("legalName, aadhaarLast4 and uan write their columns", async () => {
    for (const payload of [
      { field: "legalName", value: "Asha  Kumari Test" },
      { field: "aadhaarLast4", value: "70-71" },
      { field: "uan", value: "1002 0030 0400" }
    ]) {
      const view = await ask(ASHA(), "asha", payload);
      await approve(HANA(), view.id);
    }
    const p = profileOf("asha")!;
    expect([p.legalName, p.aadhaarLast4, p.uanLast4]).toEqual(["Asha Kumari Test", "7071", "0400"]);
    expect(crypto.decryptHrField(p.uanEnc, profileAad(ORG, "asha", "uan"))).toBe(UAN);
  });
});

describe("flag (D10)", () => {
  it("flag: a bank account already on another person's record stores SHARED_BANK_ACCOUNT; the same account on the subject's own record does not", async () => {
    seedProfile("eve", { bankAccountIdx: crypto.hrBlindIndex(BANK_INDEX_PURPOSE, ACCOUNT, ORG) });
    const shared = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    expect(rowOf(shared.id).flag).toBe("SHARED_BANK_ACCOUNT");
    // The maker never sees it (an oracle for "this account is a colleague's"); the checker does.
    expect(shared.flag).toBeNull();
    expect((await run(() => svc.getHrChangeRequestView(ASHA(), shared.id))).flag).toBeNull();
    expect((await run(() => svc.getHrChangeRequestView(HAL(), shared.id))).flag).toBeNull();
    expect((await run(() => svc.getHrChangeRequestView(HANA(), shared.id))).flag).toBe("SHARED_BANK_ACCOUNT");
    // Nor does the subject's own list carry it.
    expect(JSON.stringify(await run(() => svc.listSubjectHrChanges(ASHA(), "asha", ["PROFILE_SENSITIVE"])))).not.toMatch(/SHARED|flag/i);
    // (The sealed payload is random text, which may spell any three letters.)
    // Never who: the flag is a code, and nothing about Eve is on the row or in the audit.
    expect(JSON.stringify({ row: { ...rowOf(shared.id), payloadEnc: "sealed" }, audit: world.auditLog })).not.toMatch(/eve/i);

    // Eve's own record holding the same account: no flag on her own (new IFSC) request (once Asha's
    // pending request for that account is out of the way: a pending one would flag it, below).
    await run(() => svc.cancelHrChangeRequest(ASHA(), shared.id, {}));
    const own = await ask(EVE(), "eve", { field: "bank", value: { ...BANK, ifsc: "TEST0009999" } });
    expect(rowOf(own.id).flag).toBeNull();
    // A PAN request is never flagged.
    const pan = await ask(EVE(), "eve", { field: "pan", value: PAN });
    expect(rowOf(pan.id).flag).toBeNull();
  });

  it("flag still matches an index written under v1 after v2 becomes active (hrBlindIndexCandidates)", async () => {
    const k1 = hexKey();
    const v1Only = parseHrKeyRing(`v1:${k1}`, 1)!;
    gate.ring = v1Only;
    seedProfile("eve", { bankAccountIdx: crypto.hrBlindIndex(BANK_INDEX_PURPOSE, ACCOUNT, ORG, v1Only) });
    gate.ring = parseHrKeyRing(`v1:${k1},v2:${hexKey()}`, 2)!;
    const view = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    expect(rowOf(view.id).flag).toBe("SHARED_BANK_ACCOUNT");
    // The apply writes the ACTIVE version's index.
    await approve(HANA(), view.id);
    expect(profileOf("asha")!.bankAccountIdx).toMatch(/^v2:[0-9a-f]{64}$/);
  });
});

describe("flag (D10): pending requests and the approve-time recompute", () => {
  const otherAccount = { ...BANK, accountNumber: "000555666777" };

  it("two pending requests to the same account for different people are both flagged; neither maker sees it", async () => {
    const first = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    expect(rowOf(first.id).flag).toBeNull();
    expect(rowOf(first.id).matchIdx).toBe(crypto.hrBlindIndex(BANK_INDEX_PURPOSE, ACCOUNT, ORG));
    const second = await ask(EVE(), "eve", { field: "bank", value: { ...BANK, accountNumber: "0001 2345 6789" } });
    expect(rowOf(second.id).flag).toBe("SHARED_BANK_ACCOUNT");
    expect(rowOf(first.id).flag).toBe("SHARED_BANK_ACCOUNT");
    expect(first.flag).toBeNull();
    expect(second.flag).toBeNull();
    const inbox = await run(() => svc.listHrChangeRequests(HANA(), { scope: "pending" }));
    expect(inbox.items.map((v) => v.flag)).toEqual(["SHARED_BANK_ACCOUNT", "SHARED_BANK_ACCOUNT"]);

    // A different account never matches.
    const third = await ask(HAL(), "hal", { field: "bank", value: otherAccount });
    expect(rowOf(third.id).flag).toBeNull();
    // A decided request no longer matches: its matchIdx is cleared with pendingKey.
    await reject(HANA(), third.id, "Wrong account");
    expect(rowOf(third.id)).toMatchObject({ pendingKey: null, matchIdx: null });
    const hugo = await ask(HAL(), "hugo", { field: "bank", value: otherAccount });
    expect(rowOf(hugo.id).flag).toBeNull();
  });

  it("a cancel and an expiry clear matchIdx when the request leaves PENDING", async () => {
    const mine = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    await run(() => svc.cancelHrChangeRequest(ASHA(), mine.id, {}));
    expect(rowOf(mine.id)).toMatchObject({ status: "CANCELLED", matchIdx: null });
    const again = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    rowOf(again.id).expiresAt = new Date(Date.now() - 1000);
    await run(() => svc.expireDueHrChangeRequests(new Date()));
    expect(rowOf(again.id)).toMatchObject({ status: "EXPIRED", matchIdx: null });
    // Neither cleared row flags a new request for the same account by someone else.
    const eve = await ask(EVE(), "eve", { field: "bank", value: BANK });
    expect(rowOf(eve.id).flag).toBeNull();
  });

  it("approve refuses with HR_FLAG_CHANGED when a match appeared after the request, commits the flag, and the next approve applies", async () => {
    const view = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    expect(rowOf(view.id).flag).toBeNull();
    // Eve's record gets the same account after Asha asked (say, a racing create that slipped past).
    seedProfile("eve", { bankAccountIdx: crypto.hrBlindIndex(BANK_INDEX_PURPOSE, ACCOUNT, ORG) });
    const refused = await refusedWith(approve(HANA(), view.id));
    expect(refused.statusCode).toBe(409);
    expect(refused.code).toBe("HR_FLAG_CHANGED");
    expect(refused.message).toBe("This request needs another look: its bank account now matches another person's.");
    // The flag survived the refusal (committed); nothing applied.
    expect(rowOf(view.id)).toMatchObject({ status: "PENDING", flag: "SHARED_BANK_ACCOUNT" });
    expect(profileOf("asha")).toBeUndefined();
    expect((await run(() => svc.getHrChangeRequestView(HANA(), view.id))).flag).toBe("SHARED_BANK_ACCOUNT");
    // The checker has now seen it: approving again applies.
    await approve(HANA(), view.id);
    expect(rowOf(view.id)).toMatchObject({ status: "APPROVED", matchIdx: null });
    expect(profileOf("asha")!.bankAccountLast4).toBe("6789");
  });

  it("approve refuses with HR_FLAG_CHANGED when another person's PENDING request for the account appeared after", async () => {
    const view = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    // Two creates that raced past each other: Eve's request exists, neither is flagged.
    const eve = await ask(EVE(), "eve", { field: "bank", value: BANK });
    rowOf(view.id).flag = null;
    rowOf(eve.id).flag = null;
    expect((await refusedWith(approve(HANA(), view.id))).code).toBe("HR_FLAG_CHANGED");
    expect(rowOf(view.id).flag).toBe("SHARED_BANK_ACCOUNT");
    expect(rowOf(view.id).status).toBe("PENDING");
  });

  it("the other person's request flagged at create is audited hr.change_flagged by the maker: the code only, never the index or the account", async () => {
    const first = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    expect(world.auditLog.filter((a) => a.action === "hr.change_flagged")).toEqual([]);
    const second = await ask(EVE(), "eve", { field: "bank", value: BANK });
    const flagged = world.auditLog.filter((a) => a.action === "hr.change_flagged");
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({
      actorId: "eve",
      entity: "HrChangeRequest",
      entityId: first.id,
      metadata: { requestId: first.id, kind: "PROFILE_SENSITIVE", field: "bank", flag: "SHARED_BANK_ACCOUNT" }
    });
    expect(Object.keys(flagged[0].metadata as object).sort()).toEqual(["field", "flag", "kind", "requestId"]);
    const json = JSON.stringify(flagged);
    expect(json).not.toContain(ACCOUNT);
    expect(json).not.toContain("6789");
    expect(json).not.toContain((rowOf(first.id).matchIdx as string).slice(3));
    expect(json).not.toMatch(/matchIdx/);

    // A third person with the same account: both earlier requests are already flagged, so neither is
    // flagged (or audited) again.
    await ask(HAL(), "hal", { field: "bank", value: BANK });
    expect(world.auditLog.filter((a) => a.action === "hr.change_flagged")).toHaveLength(1);
    expect(rowOf(second.id).flag).toBe("SHARED_BANK_ACCOUNT");
  });

  it("the approve-time flag is audited hr.change_flagged by the checker, in the transaction that commits it", async () => {
    const view = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    seedProfile("eve", { bankAccountIdx: crypto.hrBlindIndex(BANK_INDEX_PURPOSE, ACCOUNT, ORG) });
    expect((await refusedWith(approve(HANA(), view.id))).code).toBe("HR_FLAG_CHANGED");
    const flagged = world.auditLog.filter((a) => a.action === "hr.change_flagged");
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({
      actorId: "hana",
      entityId: view.id,
      metadata: { requestId: view.id, kind: "PROFILE_SENSITIVE", field: "bank", flag: "SHARED_BANK_ACCOUNT" }
    });
    expect(JSON.stringify(flagged)).not.toContain(ACCOUNT);
    // The second approve applies; it flags nothing new.
    await approve(HANA(), view.id);
    expect(world.auditLog.filter((a) => a.action === "hr.change_flagged")).toHaveLength(1);
  });

  it("matchIdx never appears in a view, a list, the subject's list or the audit log", async () => {
    const view = await ask(HAL(), "asha", { field: "bank", value: BANK });
    const idx = rowOf(view.id).matchIdx as string;
    expect(idx).toMatch(/^v\d+:[0-9a-f]{64}$/);
    const served = [
      view,
      await run(() => svc.getHrChangeRequestView(HANA(), view.id)),
      await run(() => svc.listHrChangeRequests(HANA(), { scope: "pending" })),
      await run(() => svc.listSubjectHrChanges(ASHA(), "asha", ["PROFILE_SENSITIVE"])),
      await approve(HANA(), view.id)
    ];
    const json = JSON.stringify({ served, audit: world.auditLog });
    expect(json).not.toContain(idx.slice(3));
    expect(json).not.toMatch(/matchIdx/);
  });
});

describe("the work-email swap (D8, S1)", () => {
  it("a bank request inside the 72-hour cooling is refused at create, even straight through the engine, and writes nothing", async () => {
    seedProfile("asha", { previousWorkEmail: "asha.old@example.test", workEmailChangedAt: new Date(Date.now() - HOUR_MS) });
    for (const maker of [ASHA(), HAL()]) {
      const refused = await refusedWith(ask(maker, "asha", { field: "bank", value: BANK }));
      expect(refused.code).toBe("HR_BANK_COOLING");
    }
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
    // Other fields are not held back, and after 72 hours the bank request goes ahead.
    await ask(ASHA(), "asha", { field: "pan", value: PAN });
    profileOf("asha")!.workEmailChangedAt = new Date(Date.now() - 73 * HOUR_MS);
    await ask(ASHA(), "asha", { field: "bank", value: BANK });
    expect(world.hrChangeRequest.map((r) => r.field).sort()).toEqual(["bank", "pan"]);
  });

  it("A -> X -> Y inside the notice window keeps A as the previous address, so A is still notified", async () => {
    const t0 = new Date(Date.now() - 2 * DAY_MS);
    const t1 = new Date(Date.now() - DAY_MS);
    await run(() => client.$transaction((tx: never) => swap.guardWorkEmailChange(tx, "asha", "asha.a@example.test", t0)));
    await run(() => client.$transaction((tx: never) => swap.guardWorkEmailChange(tx, "asha", "asha.x@example.test", t1)));
    expect(profileOf("asha")).toMatchObject({ previousWorkEmail: "asha.a@example.test", workEmailChangedAt: t1 });
    expect(await run(() => swap.subjectNoticeAddresses("asha", new Date()))).toEqual(["asha@example.test", "asha.a@example.test"]);

    // Once the window has passed, the next change records the address it replaces.
    const later = new Date(t1.getTime() + 31 * DAY_MS);
    await run(() => client.$transaction((tx: never) => swap.guardWorkEmailChange(tx, "asha", "asha.y@example.test", later)));
    expect(profileOf("asha")).toMatchObject({ previousWorkEmail: "asha.y@example.test", workEmailChangedAt: later });
  });

  it("apply refuses a bank change with HR_BANK_COOLING when the work email changed within 72 hours, and applies nothing (Review Focus 2)", async () => {
    const view = await ask(ASHA(), "asha", { field: "bank", value: BANK });
    const changedAt = new Date(Date.now() - HOUR_MS);
    seedProfile("asha", { previousWorkEmail: "asha.old@example.test", workEmailChangedAt: changedAt });
    const refused = await refusedWith(approve(HANA(), view.id));
    expect(refused.statusCode).toBe(409);
    expect(refused.code).toBe("HR_BANK_COOLING");
    const until = new Date(changedAt.getTime() + 72 * HOUR_MS).toISOString();
    expect(refused.message).toBe(
      `The work email on this record changed less than 72 hours ago, so bank details can change from ${until.slice(0, 10)} ${until.slice(11, 16)} UTC.`
    );
    expect(rowOf(view.id).status).toBe("PENDING");
    expect(profileOf("asha")!.bankAccountEnc).toBeNull();

    // After 72 hours the same request applies.
    profileOf("asha")!.workEmailChangedAt = new Date(Date.now() - 73 * HOUR_MS);
    await approve(HANA(), view.id);
    expect(profileOf("asha")!.bankAccountLast4).toBe("6789");
  });

  it("guardWorkEmailChange refuses with HR_EMAIL_LOCKED while a sensitive request is pending, else records the old address", async () => {
    await ask(ASHA(), "asha", { field: "pan", value: PAN });
    const now = new Date();
    const locked = await refusedWith(run(() => client.$transaction((tx: never) => swap.guardWorkEmailChange(tx, "asha", "asha@example.test", now))));
    expect(locked.code).toBe("HR_EMAIL_LOCKED");
    expect(profileOf("asha")).toBeUndefined();

    await run(() => client.$transaction((tx: never) => swap.guardWorkEmailChange(tx, "eve", "eve.old@example.test", now)));
    expect(profileOf("eve")).toMatchObject({ previousWorkEmail: "eve.old@example.test", workEmailChangedAt: now });
  });

  it("subjectNoticeAddresses: both addresses within 30 days of a change, only the current one after, never a duplicate", async () => {
    const now = new Date();
    seedProfile("asha", { previousWorkEmail: "asha.old@example.test", workEmailChangedAt: new Date(now.getTime() - 5 * DAY_MS) });
    expect(await run(() => swap.subjectNoticeAddresses("asha", now))).toEqual(["asha@example.test", "asha.old@example.test"]);
    profileOf("asha")!.workEmailChangedAt = new Date(now.getTime() - 31 * DAY_MS);
    expect(await run(() => swap.subjectNoticeAddresses("asha", now))).toEqual(["asha@example.test"]);
    profileOf("asha")!.workEmailChangedAt = new Date(now.getTime() - DAY_MS);
    profileOf("asha")!.previousWorkEmail = "ASHA@example.test";
    expect(await run(() => swap.subjectNoticeAddresses("asha", now))).toEqual(["asha@example.test"]);
    expect(await run(() => swap.subjectNoticeAddresses("eve", now))).toEqual(["eve@example.test"]);
  });

  it("subjectNoticeAddresses skips the previous address while another live account holds it (any case), so A's notices never reach B", async () => {
    const now = new Date();
    seedProfile("asha", { previousWorkEmail: "Shared.Box@example.test", workEmailChangedAt: new Date(now.getTime() - DAY_MS) });
    const bea = addHrUser(world, { id: "bea", role: "EMPLOYEE", email: "shared.box@example.test" });
    expect(await run(() => swap.subjectNoticeAddresses("asha", now))).toEqual(["asha@example.test"]);
    // A deleted holder no longer owns the address: the previous address gets the notice again.
    bea.deletedAt = new Date(now.getTime() - HOUR_MS);
    expect(await run(() => swap.subjectNoticeAddresses("asha", now))).toEqual(["asha@example.test", "Shared.Box@example.test"]);
  });

  it("a swap past both windows is forgotten lazily on read: previousWorkEmail and workEmailChangedAt go to null; a newer one is kept", async () => {
    const now = new Date();
    seedProfile("asha", { previousWorkEmail: "asha.old@example.test", workEmailChangedAt: new Date(now.getTime() - 31 * DAY_MS) });
    seedProfile("eve", { previousWorkEmail: "eve.old@example.test", workEmailChangedAt: new Date(now.getTime() - 29 * DAY_MS) });
    expect(await run(() => swap.subjectNoticeAddresses("asha", now))).toEqual(["asha@example.test"]);
    expect(profileOf("asha")).toMatchObject({ previousWorkEmail: null, workEmailChangedAt: null });
    expect(await run(() => swap.subjectNoticeAddresses("eve", now))).toEqual(["eve@example.test", "eve.old@example.test"]);
    expect(profileOf("eve")).toMatchObject({ previousWorkEmail: "eve.old@example.test" });
    // Gone means gone: the bank cooling has no change to count from either.
    await expect(run(() => swap.assertBankCoolingOver(client as never, "asha", now))).resolves.toBeUndefined();
  });

  it("forgetExpiredWorkEmailSwaps clears every swap past both windows across batches, keeps the rest, and is idempotent", async () => {
    const now = new Date();
    const cutoff = swap.workEmailSwapCutoff(now);
    // The retention is the longer window: 30 days of notices outlast the 72-hour bank cooling.
    expect(now.getTime() - cutoff.getTime()).toBe(30 * DAY_MS);
    for (let i = 0; i < 205; i++) {
      addHrUser(world, { id: `old-${String(i).padStart(3, "0")}`, role: "EMPLOYEE" });
      seedProfile(`old-${String(i).padStart(3, "0")}`, { previousWorkEmail: `old${i}@example.test`, workEmailChangedAt: new Date(cutoff.getTime() - i * 1000) });
    }
    seedProfile("asha", { previousWorkEmail: "asha.old@example.test", workEmailChangedAt: new Date(cutoff.getTime() + 1000) });
    seedProfile("eve", { bloodGroup: "O+" });
    const cleared = await run(() => swap.forgetExpiredWorkEmailSwaps(now));
    expect(cleared).toBe(205);
    expect(world.employeeProfile.filter((p) => String(p.userId).startsWith("old-")).every((p) => p.previousWorkEmail === null && p.workEmailChangedAt === null)).toBe(true);
    expect(profileOf("asha")).toMatchObject({ previousWorkEmail: "asha.old@example.test" });
    expect(profileOf("eve")).toMatchObject({ bloodGroup: "O+" });
    expect(await run(() => swap.forgetExpiredWorkEmailSwaps(now))).toBe(0);
  });

  // The first import loads most of the server, which alone can take 10 seconds on a busy machine.
  it("the daily worker runs the swap tidy, logs a count and never an address, and a failure never throws", { timeout: 60_000 }, async () => {
    const { forgetWorkEmailSwaps } = await import("../../src/workers/hr-change-expiry.worker.js");
    const now = new Date();
    seedProfile("asha", { previousWorkEmail: "asha.old@example.test", workEmailChangedAt: new Date(now.getTime() - 40 * DAY_MS) });
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await run(() => forgetWorkEmailSwaps(now))).toBe(1);
      expect(profileOf("asha")).toMatchObject({ previousWorkEmail: null, workEmailChangedAt: null });
      const logged = [...info.mock.calls, ...err.mock.calls].flat().join(" ");
      expect(logged).toContain("forgot 1 past work-email change(s)");
      expect(logged).not.toContain("@");
      const broken = { employeeProfile: { findMany: async () => { throw Object.assign(new Error("db down for asha.old@example.test"), { code: "P1001" }); } } };
      expect(await runInTenant(broken as never, () => forgetWorkEmailSwaps(now), ORG)).toBe(0);
      expect(err.mock.calls.flat().join(" ")).not.toContain("@");
    } finally {
      info.mockRestore();
      err.mockRestore();
    }
  });
});

describe("readBefore (N5)", () => {
  it("readBefore detects a value changed after the request (the engine's HR_BEFORE_CHANGED) for an encrypted field", async () => {
    seedProfile("asha", { panEnc: crypto.encryptHrField(OLD_PAN, profileAad(ORG, "asha", "pan")), panLast4: OLD_PAN.slice(-4) });
    const view = await ask(ASHA(), "asha", { field: "pan", value: PAN });
    expect(view.beforeMasked).toBe("XXXX789K");
    // Someone else's write lands between the request and the approval.
    profileOf("asha")!.panEnc = crypto.encryptHrField("LMNOP4321Z", profileAad(ORG, "asha", "pan"));
    expect((await refusedWith(approve(HANA(), view.id))).code).toBe("HR_BEFORE_CHANGED");
    expect(crypto.decryptHrField(profileOf("asha")!.panEnc, profileAad(ORG, "asha", "pan"))).toBe("LMNOP4321Z");
  });
});

describe("listSubjectHrChanges (D5)", () => {
  const REASONS = /Updated documents received/;

  async function seedRequests() {
    const own = await ask(ASHA(), "asha", { field: "pan", value: PAN });
    await reject(HANA(), own.id, "The PAN card copy is unreadable");
    const ownPending = await ask(ASHA(), "asha", { field: "uan", value: UAN });
    const hrPending = await ask(HAL(), "asha", { field: "bank", value: BANK });
    const hrDecided = await ask(HAL(), "asha", { field: "legalName", value: "Asha Kumari" });
    await reject(HANA(), hrDecided.id, "Needs the gazette notice first");
    // Another kind about Asha: never on her list.
    registry.registerHrChangeHandler(makeTestHandler({ kind: "PROBATION_EXTEND" }));
    await ask(HAL(), "asha", { field: "designation", value: "Analyst" }, "PROBATION_EXTEND");
    return { own, ownPending, hrPending, hrDecided };
  }

  it("listSubjectHrChanges: the subject sees PROFILE_SENSITIVE only, never another kind; no reason; decisionNote only on their own; canCancel only on their own PENDING", async () => {
    const r = await seedRequests();
    const list = await run(() => svc.listSubjectHrChanges(ASHA(), "asha", ["PROFILE_SENSITIVE"]));
    expect(list.map((v) => v.id).sort()).toEqual([r.own.id, r.ownPending.id, r.hrPending.id, r.hrDecided.id].sort());
    const byId = new Map(list.map((v) => [v.id, v]));
    expect(byId.get(r.own.id)).toMatchObject({ status: "REJECTED", madeByMe: true, decisionNote: "The PAN card copy is unreadable", canCancel: false, makerName: "Asha Test" });
    expect(byId.get(r.ownPending.id)).toMatchObject({ status: "PENDING", madeByMe: true, canCancel: true, afterMasked: "XXXX0400" });
    expect(byId.get(r.hrPending.id)).toMatchObject({ status: "PENDING", madeByMe: false, canCancel: false, makerName: "Hal HR" });
    expect(byId.get(r.hrDecided.id)).toMatchObject({ status: "REJECTED", madeByMe: false, decisionNote: null });
    const json = JSON.stringify(list);
    expect(json).not.toMatch(REASONS);
    expect(json).not.toMatch(/gazette|Analyst|payloadHash/);
    for (const v of list) expect(Object.keys(v)).not.toContain("reason");
    // Newest first.
    expect(list.map((v) => v.createdAt)).toEqual([...list.map((v) => v.createdAt)].sort().reverse());

    // Decided more than 90 days ago: gone.
    rowOf(r.hrDecided.id).decidedAt = new Date(Date.now() - 91 * DAY_MS);
    const later = await run(() => svc.listSubjectHrChanges(ASHA(), "asha", ["PROFILE_SENSITIVE"]));
    expect(later.map((v) => v.id)).not.toContain(r.hrDecided.id);
  });

  it("listSubjectHrChanges: a third user gets 404; hr:view sees anyone's", async () => {
    const r = await seedRequests();
    expect((await refusedWith(run(() => svc.listSubjectHrChanges(EVE(), "asha", ["PROFILE_SENSITIVE"])))).statusCode).toBe(404);
    expect((await refusedWith(run(() => svc.listSubjectHrChanges(HAL(), "nobody", ["PROFILE_SENSITIVE"])))).statusCode).toBe(404);
    // Hal sees Asha's list; "mine" is now his own requests, and only his own carry the decision note.
    const list = await run(() => svc.listSubjectHrChanges(HAL(), "ASHA", ["PROFILE_SENSITIVE"]));
    expect(list).toHaveLength(4);
    const byId = new Map(list.map((v) => [v.id, v]));
    expect(byId.get(r.hrDecided.id)).toMatchObject({ madeByMe: true, decisionNote: "Needs the gazette notice first" });
    expect(byId.get(r.own.id)).toMatchObject({ madeByMe: false, decisionNote: null });
    expect(byId.get(r.hrPending.id)).toMatchObject({ madeByMe: true, canCancel: true });
  });
});

describe("guards and registration", () => {
  it("hasPendingSensitiveHrRequest reads through the transaction client it is given", async () => {
    const tx = { hrChangeRequest: { findMany: vi.fn(async () => [{ kind: "PROFILE_SENSITIVE" }]) } };
    expect(await run(() => svc.hasPendingSensitiveHrRequest("asha", tx as never))).toBe(true);
    expect(tx.hrChangeRequest.findMany).toHaveBeenCalledTimes(1);
    expect(calls).not.toContain("hrChangeRequest.findMany");
    // Without one, the tenant client.
    expect(await run(() => svc.hasPendingSensitiveHrRequest("asha"))).toBe(false);
    expect(calls).toContain("hrChangeRequest.findMany");
  });

  // The first import loads most of the server, which alone can take 10 seconds on a busy machine.
  it("handlers/index.ts registers PROFILE_SENSITIVE exactly once", { timeout: 60_000 }, async () => {
    const index = readFileSync(join(__dirname, "../../src/services/hr-change/handlers/index.ts"), "utf8");
    expect(index.match(/import "\.\.\/\.\.\/hr-profile\/profile-change\.handler\.js";/g)).toHaveLength(1);
    // A fresh module graph: importing the index twice registers one handler and never throws.
    vi.resetModules();
    const freshRegistry = await import("../../src/services/hr-change/registry.js");
    await import("../../src/services/hr-change/handlers/index.js");
    await import("../../src/services/hr-change/handlers/index.js");
    const handler = freshRegistry.hrChangeHandler("PROFILE_SENSITIVE");
    expect(handler).toMatchObject({ kind: "PROFILE_SENSITIVE", module: "core", sensitive: true, subjectLink: "/app/profile/hr" });
    freshRegistry.resetHrChangeHandlersForTests();
  });

  it("mayMake: the subject or hr:manage; the mask is per field", () => {
    expect(PROFILE_CHANGE_HANDLER.mayMake!(ASHA(), "asha")).toBe(true);
    expect(PROFILE_CHANGE_HANDLER.mayMake!(EVE(), "asha")).toBe(false);
    expect(PROFILE_CHANGE_HANDLER.mayMake!(HAL(), "asha")).toBe(true);
    expect(PROFILE_CHANGE_HANDLER.mask("1990-05-14", "dateOfBirth")).toBe("XXXX-05-14");
    expect(PROFILE_CHANGE_HANDLER.mask(`${ACCOUNT} · ${BANK.ifsc} · ${BANK.bankName} · ${BANK.accountHolderName}`, "bank")).toBe("XXXX6789");
  });
});
