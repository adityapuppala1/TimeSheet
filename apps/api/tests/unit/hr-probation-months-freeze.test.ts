/**
 * HRMS gap fix C4 (2026-12-16): changing the probation length (GlobalAttendanceSettings.probationMonths) must not silently move
 * every default probation end. With People (HR) core and probation on, a save that CHANGES the months first writes the end the
 * OLD months put in force into User.probationEndDate for everyone currently on probation with no end of their own (unconfirmed,
 * not deactivated, a join date, not long settled), as plan 5 D9's join-date freeze does: one transaction, the actor's and the
 * subjects' User rows FOR UPDATE in one ascending statement, then the settings row, then the writes, one
 * hr.probation_end_frozen { field, cause: "probationMonths" } row per person. Idempotent: the same months again freezes nothing.
 *
 * Through saveAttendanceSettings (the screen and the policy import), against the in-memory tenant of
 * tests/helpers/hr-change-world.ts. The control plane is mocked (People (HR) core switch, the plan capability). Invented data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, world: null as null | { globalAttendanceSettings: Array<Record<string, unknown>> } }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>()),
  isHrmsModuleOn: vi.fn(async (module: string) => module === "core" && gate.coreOn)
}));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: vi.fn(async () => true),
  getAttendanceEntitlementsFor: vi.fn(async () => ({}))
}));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return {
    ...real,
    getAttendanceSettings: vi.fn(async () => gate.world?.globalAttendanceSettings[0] ?? { probationEnabled: false, probationMonths: 3 }),
    getAttendanceEntitlements: vi.fn(async () => ({ hrPoliciesEnabled: true, leaveManagementEnabled: true, attendanceAiInsightsEnabled: false }))
  };
});
vi.mock("../../src/services/payroll-month-guard.service.js", () => ({ payrollModuleSwitchedOn: vi.fn(async () => false) }));

const { saveAttendanceSettings } = await import("../../src/services/settings-save.service.js");
// The freeze registers its save wrapper at load; app.ts imports it for that side effect (asserted below).
await import("../../src/services/hr-probation/probation-months-freeze.js");

type Row = Record<string, any>;
type FreezeWorld = HrChangeWorld & { globalAttendanceSettings: Row[] };

const DAY = (k: string) => new Date(`${k}T00:00:00Z`);
const key = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

let world: FreezeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
let calls: string[];

const user = (id: string) => world.user.find((u) => u.id === id)!;
const frozenRows = () => world.auditLog.filter((a) => a.action === "hr.probation_end_frozen");
const save = (body: Record<string, unknown>, actorId = "boss") => runInTenant(client as never, () => saveAttendanceSettings(actorId, body as never));

const PERSON = { joinDate: null, probationEndDate: null, probationConfirmedAt: null, probationReminderFor: null, managerId: null, timezone: null };

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  // "Today" for the settled rule is the server's day: pinned, so the dates below never age out.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T06:00:00Z") });
  gate.coreOn = true;
  world = Object.assign(emptyHrWorld(), { globalAttendanceSettings: [] as Row[] }) as FreezeWorld;
  seedHrRoles(world);
  world.globalAttendanceSettings.push({ id: "global", probationEnabled: true, probationMonths: 3, probationReminderDays: 14 });
  gate.world = world;
  addHrUser(world, { id: "boss", role: "SUPER_ADMIN", ...PERSON });
  // On probation, default end (joined 1 Dec 2026 + 3 months - 1 day = 28 Feb 2027).
  addHrUser(world, { id: "asha", role: "EMPLOYEE", ...PERSON, name: "Asha Test", joinDate: DAY("2026-12-01") });
  addHrUser(world, { id: "kiran", role: "EMPLOYEE", ...PERSON, name: "Kiran Test", joinDate: DAY("2026-11-15") });
  // An explicit end (an extension): untouched.
  addHrUser(world, { id: "ravi", role: "EMPLOYEE", ...PERSON, joinDate: DAY("2026-10-01"), probationEndDate: DAY("2027-03-31") });
  // Confirmed: untouched.
  addHrUser(world, { id: "meera", role: "EMPLOYEE", ...PERSON, joinDate: DAY("2026-11-01"), probationConfirmedAt: DAY("2026-12-10") });
  // No join date: nothing in force to keep.
  addHrUser(world, { id: "lata", role: "EMPLOYEE", ...PERSON });
  // Deactivated, and an agent: not counted people.
  addHrUser(world, { id: "gone", role: "EMPLOYEE", ...PERSON, joinDate: DAY("2026-12-01"), status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", ...PERSON, joinDate: DAY("2026-12-01"), isAgent: true });
  // Joined years ago and never confirmed: "settled" (probationState), so not frozen (it would read as overdue).
  addHrUser(world, { id: "old", role: "EMPLOYEE", ...PERSON, joinDate: DAY("2019-01-01") });
  ({ client, raw, calls } = hrWorldClient(world));
});

describe("probationMonths change freezes the default ends in force (C4)", () => {
  it("3 -> 6 months: the old default end is written for everyone on a default end, audited once each, nobody else touched", async () => {
    const updated = await save({ probationMonths: 6 });

    expect(updated).toMatchObject({ probationMonths: 6 });
    expect(world.globalAttendanceSettings[0].probationMonths).toBe(6);
    expect(key(user("asha").probationEndDate)).toBe("2027-02-28");
    expect(key(user("kiran").probationEndDate)).toBe("2027-02-14");
    expect(key(user("ravi").probationEndDate)).toBe("2027-03-31");
    for (const id of ["meera", "lata", "gone", "bot", "old"]) expect(user(id).probationEndDate, id).toBeNull();
    expect(frozenRows().map((a) => ({ actorId: a.actorId, entity: a.entity, entityId: a.entityId, metadata: a.metadata }))).toEqual([
      { actorId: "boss", entity: "User", entityId: "asha", metadata: { field: "probationEndDate", cause: "probationMonths" } },
      { actorId: "boss", entity: "User", entityId: "kiran", metadata: { field: "probationEndDate", cause: "probationMonths" } }
    ]);
    // Never a date or a name in the audit rows.
    expect(JSON.stringify(frozenRows())).not.toMatch(/2027|Asha|Kiran/);
  });

  it("one transaction: the actor's and the candidates' User rows FOR UPDATE in one ascending statement (a settled one is locked, not frozen), then the settings row", async () => {
    await save({ probationMonths: 6 });
    const locks = raw.filter((s) => /FOR UPDATE/.test(s.sql));
    expect(locks[0]).toEqual({ sql: "SELECT id FROM `User` WHERE id IN (?) ORDER BY id FOR UPDATE", values: ["asha", "boss", "kiran", "old"] });
    expect(locks[1].sql).toMatch(/GlobalAttendanceSettings.*FOR UPDATE/);
    expect(locks).toHaveLength(2);
    expect(calls.filter((c) => c === "$transaction")).toHaveLength(1);
  });

  it("idempotent: the same months again, or a save without probationMonths, freezes nothing and locks no User row", async () => {
    await save({ probationMonths: 3 });
    await save({ wfhEnabled: false });
    expect(frozenRows()).toEqual([]);
    expect(raw.filter((s) => /`User`.*FOR UPDATE/.test(s.sql))).toEqual([]);
    expect(world.user.every((u) => u.id === "ravi" || u.probationEndDate === null)).toBe(true);

    await save({ probationMonths: 6 });
    expect(frozenRows()).toHaveLength(2);
    // Back to 3, then 6 again: the ends are explicit now, so nothing more is frozen or audited.
    raw.length = 0;
    await save({ probationMonths: 3 });
    await save({ probationMonths: 6 });
    expect(frozenRows()).toHaveLength(2);
    expect(key(user("asha").probationEndDate)).toBe("2027-02-28");
  });

  it("People (HR) core off, or probation off: the 7.6 behaviour (every default end follows the new months), nothing frozen", async () => {
    gate.coreOn = false;
    await save({ probationMonths: 6 });
    expect(frozenRows()).toEqual([]);
    expect(user("asha").probationEndDate).toBeNull();

    gate.coreOn = true;
    world.globalAttendanceSettings[0].probationEnabled = false;
    await save({ probationMonths: 4 });
    expect(frozenRows()).toEqual([]);
    expect(user("asha").probationEndDate).toBeNull();
  });

  it("an extension committed while the save waited for the locks wins: the explicit end is never overwritten", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      // While the save waits for Asha's row, a PROBATION_EXTEND approval commits her new end.
      if (strings.join("?").includes("`User`")) user("asha").probationEndDate = DAY("2027-05-31");
      return queryRaw(strings, ...values);
    };
    await save({ probationMonths: 6 });
    expect(key(user("asha").probationEndDate)).toBe("2027-05-31");
    expect(frozenRows().map((a) => a.entityId)).toEqual(["kiran"]);
  });

  it("the same months, but another save changed them while this one waited for the settings row: 409 SETTINGS_BUSY, nothing written", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes("GlobalAttendanceSettings")) world.globalAttendanceSettings[0].probationMonths = 9;
      return queryRaw(strings, ...values);
    };
    const refused = await save({ probationMonths: 3, wfhEnabled: true }).catch((e: unknown) => e as { statusCode?: number; code?: string });
    expect(refused).toMatchObject({ statusCode: 409, code: "SETTINGS_BUSY" });
    expect(world.globalAttendanceSettings[0].wfhEnabled).toBeUndefined();
    expect(frozenRows()).toEqual([]);
  });

  it("nobody on a default end: the settings are saved with no User lock", async () => {
    for (const id of ["asha", "kiran", "old"]) user(id).probationConfirmedAt = DAY("2026-12-12");
    await save({ probationMonths: 6 });
    expect(world.globalAttendanceSettings[0].probationMonths).toBe(6);
    expect(raw.filter((s) => /`User`.*FOR UPDATE/.test(s.sql))).toEqual([]);
    expect(frozenRows()).toEqual([]);
  });
});

describe("many people on probation (review fix: no per-person round trips)", () => {
  it("600 people: one updateMany per distinct end date and one audit createMany, in one transaction with an explicit timeout", async () => {
    // 600 joiners over 20 distinct days: 20 default ends.
    for (let i = 0; i < 600; i++) {
      const day = String(1 + (i % 20)).padStart(2, "0");
      addHrUser(world, { id: `p${String(i).padStart(4, "0")}`, role: "EMPLOYEE", ...PERSON, joinDate: DAY(`2026-11-${day}`) });
    }
    ({ client, raw, calls } = hrWorldClient(world));
    const txOptions: unknown[] = [];
    const tx = client.$transaction;
    client.$transaction = (fn: unknown, options?: unknown) => {
      txOptions.push(options);
      return tx(fn, options);
    };

    await save({ probationMonths: 6 });

    expect(key(user("p0000").probationEndDate)).toBe("2027-01-31");
    expect(key(user("p0019").probationEndDate)).toBe("2027-02-19");
    expect(frozenRows()).toHaveLength(602);
    expect(new Set(frozenRows().map((a) => a.entityId)).size).toBe(602);
    expect(calls.filter((c) => c === "user.updateMany").length).toBeLessThanOrEqual(22);
    // The one single-row insert is the save's own attendance.settings_updated row.
    expect(calls.filter((c) => c === "auditLog.create")).toHaveLength(1);
    expect(calls.filter((c) => c === "auditLog.createMany")).toHaveLength(1);
    expect(calls.filter((c) => c === "$transaction")).toHaveLength(1);
    expect(txOptions[0]).toMatchObject({ isolationLevel: "ReadCommitted", timeout: expect.any(Number) });
    expect((txOptions[0] as { timeout: number }).timeout).toBeGreaterThanOrEqual(30_000);
  });
});

describe("wiring (gap fix C4)", () => {
  it("a save carrying probationMonths with no freeze registered still saves, and logs an error (a missing side-effect import is loud)", async () => {
    const { registerAttendanceSettingsSaveWrapper } = await import("../../src/services/settings-save.service.js");
    const { probationMonthsSaveWrapper } = await import("../../src/services/hr-probation/probation-months-freeze.js");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    registerAttendanceSettingsSaveWrapper(null);
    try {
      await save({ probationMonths: 6 });
      expect(world.globalAttendanceSettings[0].probationMonths).toBe(6);
      expect(frozenRows()).toHaveLength(0);
      expect(errors.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^\[settings-save\] .*probation/)]);
      errors.mockClear();
      await save({ wfhEnabled: false });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      registerAttendanceSettingsSaveWrapper(probationMonthsSaveWrapper);
      errors.mockRestore();
    }
  });

  it("app.ts loads the freeze for its side effect, and settings-save imports nothing of probation (the HR AI boundary)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = (rel: string) => readFileSync(new URL(`../../src/${rel}`, import.meta.url), "utf8");
    expect(src("app.ts")).toContain('import "./services/hr-probation/probation-months-freeze.js";');
    const imports = src("services/settings-save.service.ts").match(/(?:from|import\()\s*"[^"]+"/g) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((i) => /hr-probation|probation\.service|hr-profile/.test(i))).toEqual([]);
  });
});
