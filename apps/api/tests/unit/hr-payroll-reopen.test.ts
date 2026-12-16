/**
 * HRMS phase 7, Task 3: re-opening a locked month through PAYROLL_REOPEN (plan 7 D5, D15), the first workspace-scope
 * maker-checker kind, through the REAL engine (hr-change.service.ts), the REAL handler (payroll-reopen.handler.ts) and
 * the REAL two-person lock, against the in-memory tenant of hr-change-world.ts.
 *
 * The rule under test above all: the re-open checker is never the maker, and never a person whose own figures changed
 * since the lock (HR_PAYROLL_OWN_CHANGE), including when the changed list is longer than the payload can carry.
 *
 * Mocked: the month's figures (tests set the rows), the HRMS switches, the attendance settings, the notification
 * pipeline (captured; nothing is sent) and the engine's own hr.change_* notices. All people are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { getHrKeyRing } from "../../src/utils/hr-crypto.js";
import { actorOf, fakeCompute, fakeMonth, MONTH, NOW, payrollRow, payrollWorld, type FakeMonth, type Who } from "../helpers/hr-payroll-lock-fixtures.js";
import { setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const state = vi.hoisted(() => ({ moduleOn: true, fallback: false, month: null as unknown, sent: [] as Array<Record<string, any>> }));

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => {
    if (!state.moduleOn) {
      const { AppError: E } = await import("../../src/middleware/error.js");
      throw new E(403, "Payroll is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
    }
    return {};
  }),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: state.fallback, includeBankInPayrollExport: false })),
  isHrmsModuleOn: vi.fn(async () => state.moduleOn)
}));
vi.mock("../../src/services/attendance-settings.service.js", async (orig) => ({
  ...(await orig<object>()),
  getAttendanceSettings: vi.fn(async () => ({ payrollLockEnabled: true, attendanceEnabled: true, leaveEnabled: true }))
}));
vi.mock("../../src/services/leave-capacity.service.js", async (orig) => ({ ...(await orig<object>()), attendanceOrLeaveOn: vi.fn(async () => true) }));
vi.mock("../../src/services/payroll-export.service.js", async (orig) => ({
  ...(await orig<object>()),
  computePayrollMonth: vi.fn(async (month: string) => fakeCompute(state.month as FakeMonth)(month))
}));
vi.mock("../../src/services/notify.service.js", async (orig) => ({
  ...(await orig<object>()),
  dispatchNotification: vi.fn(async (args: Record<string, any>) => {
    state.sent.push(args);
  })
}));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const flow = await import("../../src/services/hr-payroll/payroll-lock-flow.js");
const reopen = await import("../../src/services/hr-payroll/payroll-reopen.handler.js");
const views = await import("../../src/services/hr-payroll/payroll-month-views.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const { openPayload } = await import("../../src/services/hr-change/envelope.js");

let world: HrChangeWorld;
let client: Record<string, any>;
let month: FakeMonth;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const lockRow = () => world.payrollMonthLock.find((r) => r.month === MONTH)!;

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** Meera sends, Kiran approves: November locked at version 1 (or the next version). */
async function lockNovember(checker: Who = "kiran") {
  const sent = await run(() => flow.requestPayrollLock(actorOf("meera"), MONTH, {}, NOW));
  return run(() => flow.approvePayrollLock(actorOf(checker), MONTH, { reviewHash: sent.lockRequest!.reviewHash }, NOW));
}

const askReopen = (who: Who = "meera", version = 1) =>
  run(() => reopen.requestPayrollReopen(actorOf(who), MONTH, { version, reason: "A late leave approval for the 28th." }, NOW));
const decide = (who: Who, id: string, payloadHash: string) => run(() => engine.approveHrChangeRequest(actorOf(who), id, { payloadHash }));
const payloadOf = (id: string) =>
  run(async () => {
    const row = world.hrChangeRequest.find((r) => r.id === id)!;
    return openPayload(row.payloadEnc, engine.hrChangeAad(id, "payload"), getHrKeyRing()).payload as Record<string, unknown>;
  });
/** A figure moves after the lock for these people. */
const changeRowsOf = (...ids: string[]) => {
  month.rows = month.rows.map((r) => (ids.includes(r.userId) ? { ...r, lossOfPayDays: 1, payableDays: 29 } : r));
};

beforeEach(() => {
  ({ world, client } = payrollWorld());
  month = fakeMonth();
  Object.assign(state, { moduleOn: true, fallback: false, month, sent: [] });
});

describe("the re-open request (D5)", () => {
  it("a re-open request carries the version and the changed user ids; one pending per month", async () => {
    await lockNovember();
    changeRowsOf("asha");
    const made = await askReopen();
    expect(made).toMatchObject({ kind: "PAYROLL_REOPEN", scope: "workspace", field: MONTH, subject: { name: "Whole workspace" }, beforeMasked: "Locked (version 1)", afterMasked: "Open for corrections" });
    expect(await payloadOf(made.id)).toEqual({ month: MONTH, version: 1, changedUserIds: ["asha"], changedTruncated: false });
    // The month reads "Re-open requested", with the request for the payroll team.
    const view = await run(() => views.getPayrollMonthView(actorOf("hana"), MONTH, NOW));
    expect(view).toMatchObject({ state: "REOPEN_REQUESTED", reopenRequestId: made.id, waitingForCaller: true, can: { askReopen: false } });
    // One pending per month, whoever asks.
    expect(await refusedWith(askReopen("hana"))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_PENDING" });
    // The version must be the locked one; an open month cannot be re-opened.
    await run(() => engine.cancelHrChangeRequest(actorOf("meera"), made.id, {}));
    expect(await refusedWith(askReopen("meera", 2))).toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_CHANGED" });
    ({ world, client } = payrollWorld());
    expect(await refusedWith(askReopen())).toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_NOT_LOCKED" });
    // A caller without hr:payroll is never a maker.
    expect(await refusedWith(run(() => reopen.requestPayrollReopen(actorOf("ada"), MONTH, { version: 1, reason: "Please re-open it." }, NOW)))).toMatchObject({ statusCode: 403 });
  });

  it("the maker never checks; a checker whose own row changed since the lock is 403 HR_PAYROLL_OWN_CHANGE", async () => {
    await lockNovember();
    changeRowsOf("kiran");
    // Gap fix B1: with Hana asking and Kiran's own figures changed, no HR admin is free; with the fallback off, nobody
    // could approve, so the request is refused up front with the reason (it used to wait, un-approvable).
    expect(await refusedWith(askReopen("hana"))).toMatchObject({ statusCode: 409, code: "HR_NO_ELIGIBLE_CHECKER" });
    state.fallback = true;
    setFallback(world, true);
    const made = await askReopen("hana");
    expect(await payloadOf(made.id)).toMatchObject({ changedUserIds: ["kiran"] });
    // The maker.
    expect(await refusedWith(decide("hana", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_SELF_MAKER" });
    // Kiran's own figures changed: refused, in the view and on approve, with a fixed message.
    const seen = await run(() => engine.getHrChangeRequestView(actorOf("kiran"), made.id));
    expect(seen).toMatchObject({ canDecide: false, blockedReason: "Your own payroll figures changed in this month. Someone else must approve the re-open." });
    expect(await refusedWith(decide("kiran", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_OWN_CHANGE" });
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 1 });
    // The view never carries the payload's ids.
    expect(JSON.stringify(seen)).not.toContain("changedUserIds");
    // A bank change approved after the lock counts as the person's own change too.
    await run(() => engine.cancelHrChangeRequest(actorOf("hana"), made.id, {}));
    month.rows = fakeMonth().rows;
    world.hrChangeRequest.push({
      id: "bank-1", kind: "PROFILE_SENSITIVE", field: "bank", fieldLabel: "Bank", subjectUserId: "hana", makerId: "meera", checkerId: "kiran",
      status: "APPROVED", decidedAt: new Date(NOW.getTime() + 1000), createdAt: NOW, expiresAt: NOW, payloadEnc: "x", payloadHash: "x", reason: "r", pendingKey: null
    });
    const second = await run(() => reopen.requestPayrollReopen(actorOf("meera"), MONTH, { version: 1, reason: "Bank details moved." }, new Date(NOW.getTime() + 5000)));
    expect(await payloadOf(second.id)).toMatchObject({ changedUserIds: ["hana"] });
    expect(await refusedWith(decide("hana", second.id, second.payloadHash))).toMatchObject({ code: "HR_PAYROLL_OWN_CHANGE" });
  });

  it("past 500 changed people the payload carries the cleared checkers: only they may approve (the rest fail closed)", async () => {
    // 600 people besides the named ones, coded A0000.. so they sort before Hana (E005): all change, and so does Hana, who is cut from the list.
    month.rows = [...month.rows, ...Array.from({ length: 600 }, (_, i) => payrollRow(`p${String(i).padStart(4, "0")}`, `Person ${i}`, `A${String(i).padStart(4, "0")}`))];
    await lockNovember();
    changeRowsOf("hana", ...month.rows.filter((r) => r.userId.startsWith("p")).map((r) => r.userId));
    const made = await askReopen("meera");
    const payload = await payloadOf(made.id);
    expect(payload).toMatchObject({ changedTruncated: true });
    expect((payload.changedUserIds as string[]).length).toBe(500);
    // Kiran (unchanged) and Root (not in the month) are cleared; Hana (changed, though cut from the list) is not.
    expect([...(payload.clearedCheckerIds as string[])].sort()).toEqual(["kiran", "root"]);
    expect(payload.changedUserIds).not.toContain("hana");
    expect(await refusedWith(decide("hana", made.id, made.payloadHash))).toMatchObject({ code: "HR_PAYROLL_OWN_CHANGE" });
    // Pure rule: a checker on no list at all (a role granted after the request) fails closed.
    expect(reopen.refusePayrollReopenChecker("someone-new", payload as never)).toMatchObject({ code: "HR_PAYROLL_OWN_CHANGE" });
    const decided = await decide("kiran", made.id, made.payloadHash);
    expect(decided.status).toBe("APPROVED");
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2 });
  });
});

describe("gap fix B1/D5: the checker's own figures judged at approval, not only at create (2026-12-16)", () => {
  it("a checker whose own row changed AFTER the re-open was made is refused at approval; the request stays for someone else", async () => {
    await lockNovember();
    changeRowsOf("asha");
    const made = await askReopen();
    expect(await payloadOf(made.id)).toMatchObject({ changedUserIds: ["asha"] });
    // Kiran's figures move after the request: the frozen list does not name him, the approval still refuses him.
    changeRowsOf("kiran");
    expect(await refusedWith(decide("kiran", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_OWN_CHANGE" });
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 1 });
    expect(world.hrChangeRequest.find((r) => r.id === made.id)).toMatchObject({ status: "PENDING" });
    expect(world.auditLog.filter((a) => a.action === "hr.change_approved")).toEqual([]);
    // A bank change approved for Hana after the request counts the same way.
    world.hrChangeRequest.push({
      id: "bank-late", kind: "PROFILE_SENSITIVE", field: "bank", fieldLabel: "Bank", subjectUserId: "hana", makerId: "meera", checkerId: "kiran",
      status: "APPROVED", decidedAt: new Date(NOW.getTime() + 1000), createdAt: NOW, expiresAt: NOW, payloadEnc: "x", payloadHash: "x", reason: "r", pendingKey: null
    });
    expect(await refusedWith(decide("hana", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_OWN_CHANGE" });
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 1 });
  });

  it("the fallback super admin is judged the same way: Root, added to the month after the request, is refused", async () => {
    await lockNovember();
    changeRowsOf("kiran", "hana");
    state.fallback = true;
    setFallback(world, true);
    const made = await askReopen();
    month.rows = [...month.rows, payrollRow("root", "Root Test", "E009")];
    expect(await refusedWith(decide("root", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_OWN_CHANGE" });
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 1 });
    // Back out of the month: Root is free again and approves through the fallback.
    month.rows = month.rows.filter((r) => r.userId !== "root");
    await expect(decide("root", made.id, made.payloadHash)).resolves.toMatchObject({ status: "APPROVED", viaFallback: true });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2 });
  });
});

describe("approving a re-open (D5, D15)", () => {
  it("approval unlocks with version + 1, keeps the snapshot, and the next lock writes version 2", async () => {
    await lockNovember();
    const firstSnapshot = structuredClone(world.payrollMonthSnapshot[0]);
    changeRowsOf("asha");
    const made = await askReopen();
    state.sent.length = 0;
    const decided = await decide("kiran", made.id, made.payloadHash);
    expect(decided).toMatchObject({ status: "APPROVED", scope: "workspace" });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2, unlockedById: "kiran", unlockReason: "Re-opened through an approved HR request." });
    // The old snapshot is untouched.
    expect(world.payrollMonthSnapshot).toEqual([firstSnapshot]);
    // The maker and the payroll team are told, never the checker; the email carries no reason.
    await vi.waitFor(() => expect(state.sent.map((s) => s.userId).sort()).toEqual(["hana", "meera", "root"]));
    expect(state.sent.every((s) => s.category === "hr.payroll" && s.email.vars.subject === "Payroll for November 2026 was re-opened")).toBe(true);
    expect(JSON.stringify(state.sent)).not.toContain("28th");
    // The month is OPEN again; the next lock is version 2 beside version 1.
    const open = await run(() => views.getPayrollMonthView(actorOf("meera"), MONTH, NOW));
    expect(open).toMatchObject({ state: "OPEN", version: null, can: { sendForLock: true } });
    const relocked = await lockNovember("hana");
    expect(relocked).toMatchObject({ state: "LOCKED", version: 2 });
    expect(world.payrollMonthSnapshot.map((s) => s.version).sort()).toEqual([1, 2]);
    expect(relocked.versions.map((v) => v.version)).toEqual([2, 1]);
  });

  it("a re-open approved twice applies once; approving after the month changed version is 409 PAYROLL_LOCK_CHANGED", async () => {
    await lockNovember();
    const made = await askReopen();
    const both = await Promise.allSettled([decide("kiran", made.id, made.payloadHash), decide("hana", made.id, made.payloadHash)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2 });
    expect(await refusedWith(decide("kiran", made.id, made.payloadHash))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_DECIDED" });
    expect(lockRow()).toMatchObject({ version: 2 });

    // The month moved on under a waiting request (locked again at another version): the approval is refused.
    await lockNovember("hana");
    const second = await askReopen("meera", 2);
    lockRow().version = 3;
    expect(await refusedWith(decide("kiran", second.id, second.payloadHash))).toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_CHANGED" });
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 3 });
    expect(world.hrChangeRequest.find((r) => r.id === second.id)).toMatchObject({ status: "PENDING" });
  });

  it("apply locks PayrollMonthLock after the engine's User and request locks", async () => {
    await lockNovember();
    const made = await askReopen();
    const { raw } = (() => {
      const statements: { sql: string; values: unknown[] }[] = [];
      const original = client.$queryRaw;
      client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        statements.push({ sql: [...strings].join("?").replace(/\s+/g, " ").trim(), values });
        return original(strings, ...values);
      };
      return { raw: statements };
    })();
    await decide("kiran", made.id, made.payloadHash);
    const order = raw.map((r) => r.sql.split(" FROM ")[1].split(" ")[0]);
    expect(order).toEqual(["`User`", "`HrChangeRequest`", "`PayrollMonthLock`"]);
  });

  it("payroll switched off: create and approve refused, reject and cancel still work", async () => {
    await lockNovember();
    const made = await askReopen();
    state.moduleOn = false;
    expect(await refusedWith(askReopen("hana"))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(await refusedWith(decide("kiran", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    const rejected = await run(() => engine.rejectHrChangeRequest(actorOf("kiran"), made.id, { note: "Not needed after all." }));
    expect(rejected.status).toBe("REJECTED");
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 1 });
    state.moduleOn = true;
    const again = await askReopen();
    state.moduleOn = false;
    const cancelled = await run(() => engine.cancelHrChangeRequest(actorOf("meera"), again.id, {}));
    expect(cancelled.status).toBe("CANCELLED");
  });
});
