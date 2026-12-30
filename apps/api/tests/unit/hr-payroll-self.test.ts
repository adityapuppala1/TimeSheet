/**
 * HRMS phase 7, Task 5: "My payroll days" (services/hr-payroll/payroll-self.ts; plan 7 D13) and the "Payroll days" section of
 * Download my data (services/hr-export/; D14), against the in-memory tenant of hr-change-world.ts.
 *
 * The figures come ONLY from locked snapshots: computePayrollMonth is mocked to throw, so a live read fails the test. The
 * months are hand-built (tests/helpers/hr-payroll-lock-fixtures.ts' payrollRow / buildMonth), stored the way lockMonth
 * stores them ({ report, register } as JSON), and bound to a PayrollMonthLock row as a real lock binds them.
 *
 * Invented people only: Asha Test (the employee), Ravi Test (another employee), Hal Test (HR: hr:view, hr:manage, hr:payroll),
 * Hope Test (hr:view and hr:manage only). Every text the self view must never carry is a MARKER-* string.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { buildMonth, payrollRow } from "../helpers/hr-payroll-lock-fixtures.js";
import { runInTenant } from "../helpers/tenant-context.js";
import type { PayrollRow } from "../../src/services/payroll-export.service.js";

const moduleOn = vi.hoisted(() => ({ payroll: true }));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const off = { core: false, documents: false, onboarding: false, offboarding: false, payroll: false };
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      throw new Error("not read here");
    }),
    getHrmsStatus: vi.fn(async () => ({ entitled: off, enabled: off, documentStorageMb: 0 })),
    isHrmsModuleOn: vi.fn(async (module: string) => module === "payroll" && moduleOn.payroll),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});
vi.mock("../../src/services/payroll-export.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/payroll-export.service.js")>()),
  computePayrollMonth: vi.fn(async () => {
    throw new Error("My payroll days never reads live figures (D13)");
  })
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

await import("../../src/services/hr-change/handlers/index.js");
const self = await import("../../src/services/hr-payroll/payroll-self.js");
const hrExport = await import("../../src/services/hr-export/export.service.js");
const { renderHrExportPdf } = await import("../../src/services/hr-export/export-pdf.js");
const settings = await import("../../src/services/hrms-settings.service.js");

const ORG = "9b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
const NOW = new Date("2026-12-15T06:00:00Z");
const ASHA = "a7000000-0000-4000-8000-000000000001";
const RAVI = "a7000000-0000-4000-8000-000000000002";
const NOTE = "MARKER-LOCK-NOTE";
const SENT_BACK = "MARKER-SENT-BACK";

let world: HrChangeWorld;
let client: Record<string, any>;
let snapSeq = 0;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const actor = (id: string, permissions: string[] = []) => ({ id, role: "EMPLOYEE", permissions, ip: "10.0.0.9" });

const ashaRow = (over: Partial<PayrollRow> = {}) =>
  payrollRow(ASHA, "Asha Test", "E-100", { leave: { CL: 1, SL: 0.5 }, halfDays: 1, payableDays: 29.5, lossOfPayDays: 0.5, ...over });
const raviRow = (over: Partial<PayrollRow> = {}) => payrollRow(RAVI, "Ravi Test", "E-200", { leave: { CL: 3 }, payableDays: 27, ...over });

/** Stores a snapshot of `rows` for `month` at `version` (the lockMonth shape); returns its id. */
function snapshot(month: string, version: number, rows: PayrollRow[], over: { report?: string; rowCount?: number; lockedById?: string; lockedAt?: Date } = {}): string {
  snapSeq += 1;
  const id = `snap-${String(snapSeq).padStart(3, "0")}`;
  const built = buildMonth(month, rows);
  built.report.leaveTypes = [
    { code: "CL", name: "Casual leave", isPaid: true },
    { code: "SL", name: "Sick leave", isPaid: true }
  ];
  world.payrollMonthSnapshot.push({
    id,
    month,
    version,
    report: over.report ?? JSON.stringify(built),
    summaryCsv: "",
    registerCsv: "",
    contentHash: "0".repeat(64),
    rowCount: over.rowCount ?? rows.length,
    lockedById: over.lockedById ?? "hal",
    lockedAt: over.lockedAt ?? new Date(`${month}-28T10:00:00.000Z`),
    preparedById: null,
    forced: false,
    pendingItems: 0,
    createdAt: new Date()
  });
  return id;
}

function lockRow(month: string, data: Record<string, unknown>): void {
  world.payrollMonthLock.push({
    id: `lock-${month}`,
    month,
    status: "LOCKED",
    version: 1,
    snapshotId: null,
    lockedById: "hal",
    lockedAt: new Date(`${month}-28T10:00:00.000Z`),
    unlockedById: null,
    unlockedAt: null,
    unlockReason: null,
    lockRequestedById: null,
    lockRequestedAt: null,
    lockReviewHash: null,
    lockForce: false,
    lockNote: null,
    lockReviewStaleAt: null,
    lockSentBackAt: null,
    lockSentBackById: null,
    lockSentBackReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...data
  });
}

function seed(): void {
  snapSeq = 0;
  moduleOn.payroll = true;
  world = emptyHrWorld();
  seedHrRoles(world);
  client = hrWorldClient(world).client;
  // Download my data's HR history needs a JSON-path filter the world lacks; none is needed here.
  client.auditLog.findMany = async () => [];
  addHrUser(world, { id: ASHA, role: "EMPLOYEE", name: "Asha Test", email: "asha@example.test", employeeCode: "E-100", joinDate: new Date("2025-04-01T00:00:00.000Z") });
  addHrUser(world, { id: RAVI, role: "EMPLOYEE", name: "Ravi Test", email: "ravi@example.test", employeeCode: "E-200" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });

  // November 2026: locked twice (re-opened, corrected). Version 2 is bound; the module was on (the HR columns).
  snapshot("2026-11", 1, [ashaRow({ payableDays: 30, lossOfPayDays: 0 }), raviRow()], { lockedById: "hal" });
  const nov = snapshot("2026-11", 2, [ashaRow({ hr: { status: "ACTIVE", lastWorkingDate: null, wfhDays: 2 }, lateCount: 1, overtimeHours: 3.5 }), raviRow()], {
    lockedById: "hope",
    lockedAt: new Date("2026-12-03T09:00:00.000Z")
  });
  lockRow("2026-11", { version: 2, snapshotId: nov, lockedAt: new Date("2026-12-03T09:00:00.000Z"), lockNote: NOTE, lockSentBackReason: SENT_BACK });
  // October 2026: a single-person (module off) lock: no HR columns, no late marks or overtime.
  lockRow("2026-10", { snapshotId: snapshot("2026-10", 1, [ashaRow(), raviRow()]) });
  // September 2026: re-opened for corrections (UNLOCKED, version bumped); its old snapshot is not "locked" any more.
  snapshot("2026-09", 1, [ashaRow(), raviRow()]);
  lockRow("2026-09", { status: "UNLOCKED", version: 2, snapshotId: null, unlockReason: "MARKER-UNLOCK-REASON" });
  // August 2026: locked, but Asha is not in it.
  lockRow("2026-08", { snapshotId: snapshot("2026-08", 1, [raviRow()]) });
  // July 2026: only a waiting lock request (version 0, never locked).
  lockRow("2026-07", { status: "UNLOCKED", version: 0, lockRequestedById: "hal", lockRequestedAt: NOW, lockReviewHash: "1".repeat(64), lockNote: NOTE });
  // June 2026: a damaged snapshot (unreadable JSON); May 2026: more rows than its row count says. Both are skipped.
  lockRow("2026-06", { snapshotId: snapshot("2026-06", 1, [ashaRow()], { report: "{not json" }) });
  lockRow("2026-05", { snapshotId: snapshot("2026-05", 1, [ashaRow(), raviRow()], { rowCount: 1 }) });
  // October 2025 (14 months back) and June 2024 (30 months back): only within months=24 / Download my data.
  lockRow("2025-10", { snapshotId: snapshot("2025-10", 1, [ashaRow()]) });
  lockRow("2024-06", { snapshotId: snapshot("2024-06", 1, [ashaRow({ leave: {} })]) });
  self.clearPayrollSelfCacheForTests();
}

beforeEach(seed);

const MONTH_KEYS = ["calendarDays", "halfDays", "lateMarks", "leave", "lockedAt", "lopDays", "month", "overtimeHours", "paidDays", "status", "version", "wfhDays", "workingDays"];
const refused = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { statusCode?: number; code?: string; message?: string }) => [e.statusCode, e.code ?? null, e.message]
  );

describe("My payroll days (D13)", () => {
  it("Asha sees her own rows from locked months only, newest first, never a live month, never bank or PAN", async () => {
    const view = await run(() => self.getMyPayrollView(actor(ASHA), { months: "12" }, NOW));
    expect(view.enabled).toBe(true);
    expect(view.months.map((m) => [m.month, m.version])).toEqual([
      ["2026-11", 2],
      ["2026-10", 1]
    ]);
    const [nov, oct] = view.months;
    for (const m of view.months) expect(Object.keys(m).sort()).toEqual(MONTH_KEYS);
    expect(nov).toEqual({
      month: "2026-11",
      version: 2,
      lockedAt: "2026-12-03T09:00:00.000Z",
      status: "ACTIVE",
      calendarDays: 30,
      workingDays: 21,
      paidDays: 29.5,
      lopDays: 0.5,
      halfDays: 1,
      wfhDays: 2,
      leave: [
        { code: "CL", name: "Casual leave", days: 1 },
        { code: "SL", name: "Sick leave", days: 0.5 }
      ],
      lateMarks: 1,
      overtimeHours: 3.5
    });
    // A module-off snapshot: no HR columns (status from the join day, WFH 0), late marks and overtime off (null).
    expect(oct).toMatchObject({ status: "ACTIVE", wfhDays: 0, lateMarks: null, overtimeHours: null });
    const text = JSON.stringify(view);
    for (const never of ["Ravi", "E-200", "ravi@example.test", "asha@example.test", NOTE, SENT_BACK, "MARKER-UNLOCK-REASON", "bank", '"pan', '"hope"', '"hal"', "Asha Test"]) {
      expect(text.toLowerCase(), never).not.toContain(never.toLowerCase());
    }
  });

  it("a month without her row is skipped (and a damaged snapshot, never a 500); months clamps to 1-24 with a fixed message", async () => {
    const months = async (q: unknown) => (await run(() => self.getMyPayrollView(actor(ASHA), q, NOW))).months.map((m) => m.month);
    expect(await months({})).toEqual(["2026-11", "2026-10"]);
    expect(await months({ months: "1" })).toEqual(["2026-11"]);
    expect(await months({ months: "24" })).toEqual(["2026-11", "2026-10", "2025-10"]);
    for (const q of [{ months: "0" }, { months: "25" }, { months: "abc" }, { months: "1.5" }, { months: ["1", "2"] }, { months: "12", extra: "1" }, { months: " 12" }]) {
      expect(await refused(run(() => self.getMyPayrollView(actor(ASHA), q, NOW))), JSON.stringify(q)).toEqual([422, "HR_PAYROLL_SELF_INVALID", "Choose between 1 and 24 months."]);
    }
  });

  it("payroll off: { enabled: false, months: [] }, with no snapshot read", async () => {
    moduleOn.payroll = false;
    let reads = 0;
    const real = client.payrollMonthSnapshot.findMany;
    client.payrollMonthSnapshot.findMany = async (...args: unknown[]) => {
      reads += 1;
      return real(...args);
    };
    expect(await run(() => self.getMyPayrollView(actor(ASHA), {}, NOW))).toEqual({ enabled: false, months: [] });
    expect(reads).toBe(0);
  });

  it("the caller is matched on the LOADED user row's id: an id the collation folds to Asha's is still Asha; an unknown or agent caller sees nothing", async () => {
    const view = await run(() => self.getMyPayrollView(actor(ASHA.toUpperCase()), {}, NOW));
    expect(view.months.map((m) => m.month)).toEqual(["2026-11", "2026-10"]);
    expect(await run(() => self.getMyPayrollView(actor("nobody"), {}, NOW))).toEqual({ enabled: true, months: [] });
    addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Bot Test", isAgent: true });
    lockRow("2026-04", { snapshotId: snapshot("2026-04", 1, [payrollRow("bot", "Bot Test", null)]) });
    expect(await run(() => self.getMyPayrollView(actor("bot"), {}, NOW))).toEqual({ enabled: true, months: [] });
  });

  it("an immutable snapshot is parsed once per tenant: the second read reuses the cache", async () => {
    let reportReads = 0;
    const real = client.payrollMonthSnapshot.findMany;
    client.payrollMonthSnapshot.findMany = async (args: { select?: Record<string, unknown> }) => {
      if (args?.select?.report) reportReads += 1;
      return real(args);
    };
    await run(() => self.getMyPayrollView(actor(ASHA), {}, NOW));
    const first = reportReads;
    expect(first).toBeGreaterThan(0);
    const again = await run(() => self.getMyPayrollView(actor(RAVI), {}, NOW));
    expect(reportReads).toBe(first);
    expect(again.months.map((m) => m.month)).toEqual(["2026-11", "2026-10", "2026-08"]);
    expect(JSON.stringify(again)).not.toContain("Asha");
  });
});

const sectionOf = (data: { sections: Array<{ key: string }> }, key: string) =>
  data.sections.find((s) => s.key === key) as { key: string; title: string; rows: Record<string, unknown>[]; note: string | null } | undefined;

describe("Download my data: Payroll days (D14)", () => {
  it("Download my data (self and HR editions) carries Payroll days for every locked month; the HR edition adds the version history", async () => {
    vi.mocked(settings.isHrmsModuleOn).mockClear();
    const mine = await run(() => hrExport.buildHrSubjectExport(ASHA, "self", actor(ASHA), NOW));
    const days = sectionOf(mine, "payroll")!;
    expect(days.title).toBe("Payroll days");
    // Every snapshot held, not only the last 24 months (June 2024 too) and not only the current locked version: November's
    // superseded version 1 and re-opened September are still personal data held (final review SF2). Newest first.
    expect(days.rows.map((r) => [r.month, r.version, r.versionStatus])).toEqual([
      ["November 2026", 2, "Current"],
      ["November 2026", 1, "Superseded version"],
      ["October 2026", 1, "Current"],
      ["September 2026", 1, "Re-opened"],
      ["October 2025", 1, "Current"],
      ["June 2024", 1, "Current"]
    ]);
    expect(days.rows[1]).toMatchObject({ lockedOn: "2026-11-28", paidDays: 30, lopDays: 0 });
    expect(days.rows[0]).toEqual({
      month: "November 2026",
      version: 2,
      versionStatus: "Current",
      lockedOn: "2026-12-03",
      status: "Active",
      calendarDays: 30,
      workingDays: 21,
      paidDays: 29.5,
      lopDays: 0.5,
      leave: "Casual leave 1; Sick leave 0.5",
      halfDays: 1,
      wfhDays: 2,
      lateMarks: 1,
      overtimeHours: 3.5
    });
    expect(days.rows[5]).toMatchObject({ leave: null });
    expect(sectionOf(mine, "payrollVersions")).toBeUndefined();
    // With payroll off the section is still there (D1, D14): the right of access outlives a switch-off.
    moduleOn.payroll = false;
    const off = await run(() => hrExport.buildHrSubjectExport(ASHA, "self", actor(ASHA), NOW));
    expect(sectionOf(off, "payroll")!.rows).toHaveLength(6);
    // Benefits alone ask, and only for somebody who has none.
    expect(vi.mocked(settings.isHrmsModuleOn).mock.calls.flat().filter((m) => m !== "benefits")).toEqual([]);

    const hr = await run(() => hrExport.buildHrSubjectExport(ASHA, "hr", actor("hal", permissionsOf("HR")), NOW));
    expect(sectionOf(hr, "payroll")!.rows).toEqual(days.rows);
    const versions = sectionOf(hr, "payrollVersions")!;
    expect(versions.title).toBe("Payroll versions");
    expect(versions.rows).toEqual([
      { month: "November 2026", version: 2, lockedOn: "2026-12-03", lockedBy: "Hope Test" },
      { month: "November 2026", version: 1, lockedOn: "2026-11-28", lockedBy: "Hal Test" },
      { month: "October 2026", version: 1, lockedOn: "2026-10-28", lockedBy: "Hal Test" },
      { month: "September 2026", version: 1, lockedOn: "2026-09-28", lockedBy: "Hal Test" },
      { month: "October 2025", version: 1, lockedOn: "2025-10-28", lockedBy: "Hal Test" },
      { month: "June 2024", version: 1, lockedOn: "2024-06-28", lockedBy: "Hal Test" }
    ]);
    // The PDF renders both sections, in order.
    const pdf = await renderHrExportPdf(hr, { compress: false });
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("the HR edition lists payroll figures only for an hr:payroll holder; anyone else gets a note line", async () => {
    const hope = await run(() => hrExport.buildHrSubjectExport(ASHA, "hr", actor("hope", ["hr:view", "hr:manage"]), NOW));
    expect(sectionOf(hope, "payroll")).toMatchObject({ rows: [], note: "Payroll days are not listed: that needs payroll access." });
    expect(sectionOf(hope, "payrollVersions")).toMatchObject({ rows: [], note: "Payroll versions are not listed: that needs payroll access." });
  });

  it("the self export never carries another person's row, a lock note or a send-back reason", async () => {
    const text = JSON.stringify(await run(() => hrExport.buildHrSubjectExport(ASHA, "self", actor(ASHA), NOW)));
    for (const never of ["Ravi Test", "E-200", "ravi@example.test", NOTE, SENT_BACK, "MARKER-UNLOCK-REASON", "Hope Test", "Hal Test"]) expect(text, never).not.toContain(never);
    // Ravi's own export holds his months only, never Asha's figures.
    const ravi = await run(() => hrExport.buildHrSubjectExport(RAVI, "self", actor(RAVI), NOW));
    expect(sectionOf(ravi, "payroll")!.rows.map((r) => r.month)).toEqual(["November 2026", "November 2026", "October 2026", "September 2026", "August 2026"]);
    expect(JSON.stringify(ravi)).not.toContain("Asha Test");
  });
});
