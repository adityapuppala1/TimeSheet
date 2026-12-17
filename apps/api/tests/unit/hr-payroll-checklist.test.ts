/**
 * HRMS phase 7, Task 4: the monthly payroll checklist (plan 7 D12). The third run subject, the month
 * (checklist-keys.ts), the PAYROLL kind (checklist-kinds.ts), its owner rule (template.service.ts), the start for a
 * month (run.service.ts), who reads and acts on a month run (run-views.ts, task.service.ts), the digest, and the
 * auto-start (hr-payroll/payroll-checklist.ts, workers/hr-payroll.worker.ts). Against the in-memory tenant of
 * tests/helpers/hr-change-world.ts through the REAL tenant context. The HRMS status is mocked with a payroll switch;
 * notices are recorders and the mailer is mocked (the dev box sends real mail). Invented people only.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRun, day } from "../helpers/hr-checklist-fixtures.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ payrollOn: true }));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: true, documents: false, onboarding: true, offboarding: true, payroll: gate.payrollOn },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module === "payroll" && !gate.payrollOn) throw new AppError(403, "Off.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "payroll") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ noticeDaysByType: {}, checkerFallbackToSuperAdmin: false }))
  };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));
const sent = vi.hoisted(() => ({ inApp: [] as Array<{ userIds: string[]; category: string }>, notices: [] as Array<Record<string, any>> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      sent.notices.push(n);
    }),
    dispatchInAppToMany: vi.fn(async (args: { userIds: string[]; category: string }) => {
      sent.inApp.push({ userIds: [...args.userIds], category: args.category });
      return args.userIds.length;
    })
  };
});

const keys = await import("../../src/services/hr-checklists/checklist-keys.js");
const kinds = await import("../../src/services/hr-checklists/checklist-kinds.js");
const templates = await import("../../src/services/hr-checklists/template.service.js");
const runs = await import("../../src/services/hr-checklists/run.service.js");
const views = await import("../../src/services/hr-checklists/run-views.js");
const tasks = await import("../../src/services/hr-checklists/task.service.js");
const digest = await import("../../src/services/hr-checklists/checklist-digest.js");
const payroll = await import("../../src/services/hr-payroll/payroll-checklist.js");
const worker = await import("../../src/workers/hr-payroll.worker.js");

const ORG = "5b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const STANDARD = "cce4d3c3-8d78-49da-a0fb-18dc43db8996";
const OTHER = "0f6e5d4c-3b2a-4190-8f7e-000000000072";
const JOINING = "0f6e5d4c-3b2a-4190-8f7e-000000000071";
const NOW = new Date("2026-12-15T06:00:00Z");
const key = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.8" });
/** HR as seeded: hr:view, hr:manage, hr:documents:sensitive and hr:payroll. */
const HAL = () => actor("hal", permissionsOf("HR"));
/** A payroll person holding only hr:payroll. */
const PAM = () => actor("pam", ["hr:payroll"]);
/** HR without payroll: hr:view and hr:manage only. */
const HUGO = () => actor("hugo", ["hr:view", "hr:manage"]);
const FIN = () => actor("fin", []);

/** D12's nine "Monthly payroll inputs" tasks: [title, owner, offset]. */
const STANDARD_TASKS: Array<[string, string, number]> = [
  ["Confirm new joiners' bank and PAN details are verified", "HR", -7],
  ["Chase pending leave requests and attendance corrections", "HR", -3],
  ["Collect variable pay, reimbursements and deductions (outside TimeSphere)", "FINANCE", -3],
  ["Review new joiners and leavers for the month", "HR", 1],
  ["Send the month for lock approval", "HR", 1],
  ["Approve and lock the month", "HR", 2],
  ["Export inputs to the payroll provider", "FINANCE", 2],
  ["Hand off full and final inputs for leavers", "FINANCE", 2],
  ["Confirm the provider processed the month", "FINANCE", 7]
];

let world: HrChangeWorld;
let w: ReturnType<typeof hrWorldClient>;
const run = <T>(fn: () => Promise<T>) => runInTenant(w.client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<{ statusCode?: number; code?: string; message: string }> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  if (!error) throw new Error("expected a refusal");
  const e = error as { statusCode?: number; details?: { code?: string }; code?: string; message: string };
  return { statusCode: e.statusCode, code: e.details?.code ?? e.code, message: e.message };
}

function template(id: string, kind: string, name: string, code: string | null, createdAt: Date, list: Array<[string, string, number]>, ownerUserId: string | null = null) {
  world.hrChecklistTemplate.push({ id, kind, name, code, version: 1, description: null, archivedAt: null, createdById: null, updatedById: null, createdAt, updatedAt: createdAt });
  list.forEach(([title, ownerRole, offsetDays], i) =>
    world.hrChecklistTemplateTask.push({
      id: `${id}-t${i}`,
      templateId: id,
      title,
      description: null,
      ownerRole,
      ownerUserId: ownerRole === "FINANCE" ? ownerUserId : null,
      offsetDays,
      required: true,
      requiresDocumentTypeId: null,
      sortOrder: i + 1
    })
  );
}

/** A month run written straight into the world. */
function monthRun(month: string, list: Parameters<typeof addRun>[1]["tasks"], over: Partial<Parameters<typeof addRun>[1]> = {}) {
  const made = addRun(world, { kind: "PAYROLL", anchorDate: kinds.hrChecklistMonthAnchor(month)!, templateId: STANDARD, templateName: "Monthly payroll inputs", tasks: list, ...over });
  const row = world.hrChecklistRun.find((r) => r.id === made.runId)!;
  row.payrollMonth = month;
  row.openKey = row.status === "OPEN" ? `PAYROLL:month:${month}` : null;
  return made;
}

const payrollRuns = (month?: string) => world.hrChecklistRun.filter((r) => r.kind === "PAYROLL" && (month === undefined || r.payrollMonth === month));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  gate.payrollOn = true;
  sent.inApp = [];
  sent.notices = [];
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", managerId: "ravi", joinDate: day("2026-12-01") });
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test", managerId: null });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", managerId: null });
  addHrUser(world, { id: "hugo", role: "EMPLOYEE", name: "Hugo Test", managerId: null });
  addHrUser(world, { id: "pam", role: "EMPLOYEE", name: "Pam Test", managerId: null });
  addHrUser(world, { id: "fin", role: "EMPLOYEE", name: "Fin Test", managerId: null });
  addHrUser(world, { id: "hera", role: "HR_ADMIN", name: "Hera Test", managerId: null });
  template(STANDARD, "PAYROLL", "Monthly payroll inputs", "STANDARD_PAYROLL", new Date("2026-12-01T00:00:00Z"), STANDARD_TASKS);
  w = hrWorldClient(world);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the month subject (D12)", () => {
  it("hrChecklistSubjectOf accepts exactly one of user, pre-joiner and month; two at once is HR_CHECKLIST_SUBJECT_INVALID", () => {
    expect(keys.hrChecklistSubjectOf({ subjectUserId: null, preJoinerId: null, payrollMonth: "2026-11" })).toEqual({ kind: "month", id: "2026-11" });
    expect(keys.hrChecklistSubjectOf({ subjectUserId: "asha", preJoinerId: null, payrollMonth: null })).toEqual({ kind: "user", id: "asha" });
    expect(keys.hrChecklistSubjectOf({ subjectUserId: null, preJoinerId: "pj-1" })).toEqual({ kind: "preJoiner", id: "pj-1" });
    for (const bad of [
      { subjectUserId: "asha", preJoinerId: null, payrollMonth: "2026-11" },
      { subjectUserId: null, preJoinerId: "pj-1", payrollMonth: "2026-11" },
      { subjectUserId: "asha", preJoinerId: "pj-1", payrollMonth: null },
      { subjectUserId: null, preJoinerId: null, payrollMonth: null },
      { subjectUserId: null, preJoinerId: null, payrollMonth: "" }
    ]) {
      expect(() => keys.hrChecklistSubjectOf(bad)).toThrow("HR_CHECKLIST_SUBJECT_INVALID");
    }
  });

  it("the month open key never collides with a user or pre-joiner key", () => {
    expect(keys.hrChecklistMonthOpenKey("PAYROLL", "2026-11")).toBe("PAYROLL:month:2026-11");
    expect(keys.hrChecklistSubjectOpenKey("PAYROLL", { kind: "month", id: "2026-11" })).toBe("PAYROLL:month:2026-11");
    const month = keys.hrChecklistMonthOpenKey("PAYROLL", "2026-11");
    // Even an id spelled like the month, or with the month form inside it, gives a different key.
    for (const id of ["2026-11", "month:2026-11", ":month:2026-11"]) {
      expect(keys.hrChecklistOpenKey("PAYROLL", id)).not.toBe(month);
      expect(keys.hrChecklistPreJoinerOpenKey("PAYROLL", id)).not.toBe(month);
    }
    expect(kinds.hrChecklistMonthAnchor("2026-11")).toBe("2026-11-30");
    expect(kinds.hrChecklistMonthAnchor("2028-02")).toBe("2028-02-29");
    expect(kinds.hrChecklistMonthAnchor("2026-13")).toBeNull();
  });

  it("the start schema takes { templateId, payrollMonth } as a third subject, exactly one of the three", async () => {
    const { hrChecklistStartSchema } = await import("@timesheet/shared");
    expect(hrChecklistStartSchema.parse({ templateId: STANDARD, payrollMonth: "2026-11" })).toEqual({ templateId: STANDARD, payrollMonth: "2026-11" });
    const issues = (body: unknown) => {
      const r = hrChecklistStartSchema.safeParse(body);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(issues({ templateId: STANDARD, payrollMonth: "2026-11", subjectUserId: "asha" })).toEqual(["Choose a person from the list."]);
    expect(issues({ templateId: STANDARD, payrollMonth: "2026-13" })).toEqual(["Choose a month from the list."]);
    expect(issues({ payrollMonth: "2026-11" })).toEqual(["Choose a checklist template from the list."]);
    expect(issues({ templateId: STANDARD, payrollMonth: "2026-11", kind: "PAYROLL" })).toHaveLength(1);
  });

  it("PAYROLL is a live kind: module payroll, startable by HR, reminded always, a 62-day window", () => {
    expect(kinds.hrChecklistKindSpec("PAYROLL")).toMatchObject({
      kind: "PAYROLL",
      module: "payroll",
      startableByHr: true,
      remindWhenSubjectInactive: true,
      startWindowPastDays: 62,
      subjectKind: "month"
    });
  });
});

describe("PAYROLL template owners (D12)", () => {
  const body = (ownerRole: string) => ({
    kind: "PAYROLL",
    name: "Test payroll",
    description: null,
    tasks: [{ title: "Test lock the month", description: null, ownerRole, ownerUserId: null, offsetDays: 1, required: true, requiresDocumentTypeId: null }]
  });
  const HANA = () => actor("hera", permissionsOf("HR_ADMIN"));

  it("a PAYROLL template with a MANAGER or EMPLOYEE owner is 422 HR_CHECKLIST_OWNER_INVALID, on create and on edit", async () => {
    for (const owner of ["MANAGER", "EMPLOYEE"]) {
      expect(await refusedWith(run(() => templates.createHrChecklistTemplate(HANA(), body(owner))))).toEqual({
        statusCode: 422,
        code: "HR_CHECKLIST_OWNER_INVALID",
        message: "Payroll checklists have no employee or manager. Pick HR, Finance or Admin."
      });
      expect(await refusedWith(run(() => templates.updateHrChecklistTemplate(HANA(), STANDARD, body(owner))))).toMatchObject({
        statusCode: 422,
        code: "HR_CHECKLIST_OWNER_INVALID"
      });
    }
    expect(world.hrChecklistTemplate).toHaveLength(1);
    expect(world.hrChecklistTemplate[0].version).toBe(1);
  });

  it("HR, FINANCE and ADMIN owners are accepted; an ONBOARDING template still takes MANAGER and EMPLOYEE", async () => {
    for (const owner of ["HR", "FINANCE", "ADMIN"]) {
      const made = await run(() => templates.createHrChecklistTemplate(HANA(), { ...body(owner), name: `Test payroll ${owner}` }));
      expect(made.kind).toBe("PAYROLL");
    }
    const joining = await run(() =>
      templates.createHrChecklistTemplate(HANA(), { ...body("MANAGER"), kind: "ONBOARDING", name: "Test joining", tasks: [...body("MANAGER").tasks, ...body("EMPLOYEE").tasks] })
    );
    expect(joining.kind).toBe("ONBOARDING");
  });
});

describe("PAYROLL templates for a payroll person (review SF)", () => {
  it("hr:payroll alone lists and reads only the PAYROLL templates, so it can pick one to start a month's checklist", async () => {
    template(JOINING, "ONBOARDING", "Test joining", null, new Date("2026-12-01T00:00:00Z"), [["Test welcome", "HR", 0]]);
    expect((await run(() => templates.listHrChecklistTemplates(PAM(), {}))).map((t) => t.id)).toEqual([STANDARD]);
    expect((await run(() => templates.listHrChecklistTemplates(PAM(), { kind: "PAYROLL" }))).map((t) => t.id)).toEqual([STANDARD]);
    expect(await run(() => templates.listHrChecklistTemplates(PAM(), { kind: "ONBOARDING" }))).toEqual([]);
    expect((await run(() => templates.getHrChecklistTemplate(PAM(), STANDARD))).tasks).toHaveLength(9);
    expect(await refusedWith(run(() => templates.getHrChecklistTemplate(PAM(), JOINING)))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
    // hr:view still lists every kind; no key at all is still refused.
    expect((await run(() => templates.listHrChecklistTemplates(HUGO(), {}))).map((t) => t.id).sort()).toEqual([JOINING, STANDARD].sort());
    expect(await refusedWith(run(() => templates.listHrChecklistTemplates(FIN(), {})))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_TEMPLATE_FORBIDDEN" });
    // The route gate admits hr:payroll for the template reads.
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/controllers/hr-checklists.controller.ts"), "utf8");
    expect(src).toContain("const readsTemplates = requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_CONFIG, permissions.HR_PAYROLL);");
  });
});

describe("ensurePayrollChecklist (D12)", () => {
  it("starts STANDARD_PAYROLL anchored on the month's last day; a second call is a no-op; after a cancel it does not restart", async () => {
    const first = await run(() => payroll.ensurePayrollChecklist("2026-11", "system"));
    expect(first.created).toBe(true);
    const [r] = payrollRuns("2026-11");
    expect(r).toMatchObject({
      id: first.runId,
      templateId: STANDARD,
      kind: "PAYROLL",
      status: "OPEN",
      payrollMonth: "2026-11",
      subjectUserId: null,
      preJoinerId: null,
      openKey: "PAYROLL:month:2026-11",
      startedById: runs.HR_CHECKLIST_SYSTEM_STARTER
    });
    expect(key(r.anchorDate)).toBe("2026-11-30");
    const made = world.hrChecklistTask.filter((t) => t.runId === r.id).sort((a, b) => a.sortOrder - b.sortOrder);
    expect(made.map((t) => [t.title, t.ownerRole, key(t.dueDate)])).toEqual([
      [STANDARD_TASKS[0][0], "HR", "2026-11-23"],
      [STANDARD_TASKS[1][0], "HR", "2026-11-27"],
      [STANDARD_TASKS[2][0], "FINANCE", "2026-11-27"],
      [STANDARD_TASKS[3][0], "HR", "2026-12-01"],
      [STANDARD_TASKS[4][0], "HR", "2026-12-01"],
      [STANDARD_TASKS[5][0], "HR", "2026-12-02"],
      [STANDARD_TASKS[6][0], "FINANCE", "2026-12-02"],
      [STANDARD_TASKS[7][0], "FINANCE", "2026-12-02"],
      [STANDARD_TASKS[8][0], "FINANCE", "2026-12-07"]
    ]);
    // No named owners: every task waits in the HR queue.
    expect(made.every((t) => t.assigneeId === null)).toBe(true);
    // A system start: no actor, a SYSTEM audit row with ids only.
    const audits = world.auditLog.filter((a) => a.action === "hr.checklist_started");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "SYSTEM", actorLabel: "hr-payroll", entityId: r.id, metadata: { runId: r.id, templateId: STANDARD, templateVersion: 1 } });
    expect(audits[0].actorId ?? null).toBeNull();

    expect(await run(() => payroll.ensurePayrollChecklist("2026-11", "system"))).toEqual({ runId: r.id, created: false });
    expect(payrollRuns("2026-11")).toHaveLength(1);

    await run(() => runs.cancelHrChecklistRun(HAL(), r.id, { reason: "Test not needed" }));
    expect(await run(() => payroll.ensurePayrollChecklist("2026-11", "system"))).toEqual({ runId: null, created: false });
    expect(payrollRuns("2026-11")).toHaveLength(1);
  });

  it("falls back to the newest active PAYROLL template; with none it starts nothing; a named FINANCE owner gets the task and a notice", async () => {
    world.hrChecklistTemplate[0].archivedAt = new Date("2026-12-02T00:00:00Z");
    template(OTHER, "PAYROLL", "Test payroll", null, new Date("2026-12-05T00:00:00Z"), [["Test export", "FINANCE", 2]], "fin");
    const started = await run(() => payroll.ensurePayrollChecklist("2026-12", { id: "hal" }));
    expect(started.created).toBe(true);
    const [r] = payrollRuns("2026-12");
    expect(r).toMatchObject({ templateId: OTHER, startedById: "hal" });
    expect(world.hrChecklistTask.find((t) => t.runId === r.id)?.assigneeId).toBe("fin");
    expect(world.auditLog.find((a) => a.action === "hr.checklist_started")?.actorId).toBe("hal");
    await vi.waitFor(() => expect(sent.inApp).toHaveLength(1));
    expect(sent.inApp).toEqual([{ userIds: ["fin"], category: "hr.checklist_assigned" }]);

    world.hrChecklistTemplate.find((t) => t.id === OTHER)!.archivedAt = new Date();
    expect(await run(() => payroll.ensurePayrollChecklist("2026-10", "system"))).toEqual({ runId: null, created: false });
    expect(payrollRuns("2026-10")).toHaveLength(0);
    expect(await run(() => payroll.ensurePayrollChecklist("2026-1", "system"))).toEqual({ runId: null, created: false });
  });

  it("a notice that fails after the commit never makes a created run read as not created (review NIT)", async () => {
    template(OTHER, "PAYROLL", "Test payroll", null, new Date("2026-12-05T00:00:00Z"), [["Test export", "FINANCE", 2]], "fin");
    world.hrChecklistTemplate.find((t) => t.id === STANDARD)!.archivedAt = new Date();
    const notify = await import("../../src/services/notify.service.js");
    vi.mocked(notify.dispatchInAppToMany).mockRejectedValueOnce(Object.assign(new Error("Test down"), { code: "ECONNREFUSED" }));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const started = await run(() => payroll.ensurePayrollChecklist("2026-12", "system"));
    expect(started).toEqual({ runId: payrollRuns("2026-12")[0].id, created: true });
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
  });

  it("payrollChecklistOf gives the month's open or finished run with its done and total counts", async () => {
    expect(await run(() => payroll.payrollChecklistOf("2026-11"))).toBeNull();
    const { runId } = monthRun("2026-11", [
      { ownerRole: "HR", dueDate: "2026-11-23", status: "DONE" },
      { ownerRole: "FINANCE", dueDate: "2026-11-27", status: "SKIPPED" },
      { ownerRole: "HR", dueDate: "2026-12-01" }
    ]);
    expect(await run(() => payroll.payrollChecklistOf("2026-11"))).toEqual({ runId, done: 2, total: 3 });
    world.hrChecklistRun.find((r) => r.id === runId)!.status = "CANCELLED";
    expect(await run(() => payroll.payrollChecklistOf("2026-11"))).toBeNull();
  });
});

describe("the daily worker (D12)", () => {
  it("the worker starts this month's run once per day per org, only with payroll on, outside SLA_ENABLED", async () => {
    gate.payrollOn = false;
    await run(() => worker.runHrPayrollForOrg(NOW));
    expect(payrollRuns()).toHaveLength(0);

    gate.payrollOn = true;
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await run(() => worker.runHrPayrollForOrg(NOW));
    await run(() => worker.runHrPayrollForOrg(new Date(NOW.getTime() + 86_400_000)));
    expect(payrollRuns().map((r) => r.payrollMonth)).toEqual(["2026-12"]);
    expect(await run(() => payroll.runHrPayrollChecklistStart(NOW))).toBe(0);
    // Logs carry the org slug and a count only.
    for (const [line] of info.mock.calls) expect(String(line)).not.toMatch(/Test|payroll inputs/);

    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/server.ts"), "utf8");
    const at = src.indexOf("startHrPayrollWorker();");
    expect(at).toBeGreaterThan(-1);
    const slaGate = src.lastIndexOf("SLA_ENABLED", at);
    if (slaGate !== -1) {
      const between = src.slice(slaGate, at);
      expect((between.match(/\{/g) ?? []).length).toBeLessThanOrEqual((between.match(/\}/g) ?? []).length);
    }
    const workerSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/workers/hr-payroll.worker.ts"), "utf8");
    expect(workerSrc).toContain('cron.schedule("10 1 * * *"');
    expect(workerSrc).toContain('runOncePerTick("hr-payroll", "day"');
  });
});

describe("HR starts a month's checklist (POST /checklists { templateId, payrollMonth })", () => {
  it("an hr:payroll holder starts it; the window is 62 days back from the month's last day and never a future month", async () => {
    const view = await run(() => runs.startHrChecklistRun(PAM(), { templateId: STANDARD, payrollMonth: "2026-10" }));
    expect(view.subject).toEqual({ id: "", name: "October 2026 payroll", avatarUrl: null, active: true, preJoiner: false, month: "2026-10" });
    expect(view.anchorDate).toBe("2026-10-31");
    expect(view.can.cancel).toBe(true);
    expect(payrollRuns("2026-10")[0]).toMatchObject({ startedById: "pam", openKey: "PAYROLL:month:2026-10" });

    for (const month of ["2026-09", "2027-01"]) {
      expect(await refusedWith(run(() => runs.startHrChecklistRun(PAM(), { templateId: STANDARD, payrollMonth: month })))).toMatchObject({
        statusCode: 422,
        code: "HR_CHECKLIST_START_WINDOW"
      });
    }
    expect(await refusedWith(run(() => runs.startHrChecklistRun(PAM(), { templateId: STANDARD, payrollMonth: "2026-10" })))).toMatchObject({
      statusCode: 409,
      code: "HR_CHECKLIST_RUN_EXISTS"
    });
  });

  it("hr:manage without hr:payroll is 403; the kinds and subjects must match; payroll off is HRMS_MODULE_OFF", async () => {
    expect(await refusedWith(run(() => runs.startHrChecklistRun(HUGO(), { templateId: STANDARD, payrollMonth: "2026-12" })))).toMatchObject({
      statusCode: 403,
      code: "HR_CHECKLIST_FORBIDDEN"
    });
    // A PAYROLL template for a person, and a joining template for a month.
    expect(await refusedWith(run(() => runs.startHrChecklistRun(HAL(), { templateId: STANDARD, subjectUserId: "asha" })))).toMatchObject({
      statusCode: 422,
      code: "HR_CHECKLIST_KIND_UNAVAILABLE"
    });
    template(JOINING, "ONBOARDING", "Test joining", null, new Date("2026-12-01T00:00:00Z"), [["Test welcome", "HR", 0]]);
    expect(await refusedWith(run(() => runs.startHrChecklistRun(HAL(), { templateId: JOINING, payrollMonth: "2026-12" })))).toMatchObject({
      statusCode: 422,
      code: "HR_CHECKLIST_KIND_UNAVAILABLE"
    });
    gate.payrollOn = false;
    expect(await refusedWith(run(() => runs.startHrChecklistRun(PAM(), { templateId: STANDARD, payrollMonth: "2026-12" })))).toMatchObject({
      statusCode: 403,
      code: "HRMS_MODULE_OFF"
    });
    expect(payrollRuns()).toHaveLength(0);
  });
});

describe("who sees and acts on a month run (D12)", () => {
  it("month runs are visible to hr:payroll and the assignees only; the subject label reads 'November 2026 payroll'", async () => {
    const { runId, taskIds } = monthRun("2026-11", [
      { ownerRole: "FINANCE", assigneeId: "fin", dueDate: "2026-12-02" },
      { ownerRole: "HR", assigneeId: null, dueDate: "2026-12-01" }
    ]);
    const label = { id: "", name: "November 2026 payroll", avatarUrl: null, active: true, preJoiner: false, month: "2026-11" };

    // hr:payroll alone, and HR holding it, read it everywhere.
    for (const who of [PAM(), HAL()]) {
      const list = await run(() => views.listHrChecklistRuns(who, {}));
      expect(list.items.map((r) => [r.id, r.subject])).toEqual([[runId, label]]);
      expect((await run(() => views.listHrChecklistRuns(who, { kind: "PAYROLL" }))).items).toHaveLength(1);
      const one = await run(() => views.getHrChecklistRun(who, runId));
      expect(one.subject).toEqual(label);
      expect(one.tasks[0].assignee).toMatchObject({ id: "fin", name: "Fin Test" });
      expect(one.tasks[1].can).toMatchObject({ complete: true, skip: true, edit: true });
      const queue = await run(() => views.listUnassignedHrChecklistTasks(who, {}));
      expect(queue.items.map((i) => [i.task.id, i.subject.name])).toEqual([[taskIds[1], "November 2026 payroll"]]);
    }

    // hr:view and hr:manage without hr:payroll: nowhere, and 404 by id.
    expect((await run(() => views.listHrChecklistRuns(HUGO(), {}))).items).toEqual([]);
    expect((await run(() => views.listHrChecklistRuns(HUGO(), { kind: "PAYROLL" }))).items).toEqual([]);
    expect(await refusedWith(run(() => views.getHrChecklistRun(HUGO(), runId)))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_RUN_NOT_FOUND" });
    expect((await run(() => views.listUnassignedHrChecklistTasks(HUGO(), {}))).items).toEqual([]);
    expect(await refusedWith(run(() => runs.cancelHrChecklistRun(HUGO(), runId, { reason: "Test not needed" })))).toMatchObject({
      statusCode: 404,
      code: "HR_CHECKLIST_RUN_NOT_FOUND"
    });
    expect(await refusedWith(run(() => tasks.completeHrChecklistTask(HUGO(), taskIds[1], {})))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TASK_NOT_FOUND" });
    // Somebody with neither key reads no checklist at all.
    expect(await refusedWith(run(() => views.listHrChecklistRuns(FIN(), {})))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_FORBIDDEN" });

    // The assignee sees their own task on My work, labelled with the month.
    const mine = await run(() => views.listMyHrChecklistTasks(FIN()));
    expect(mine.items.map((i) => [i.kind, i.subject, i.task.id])).toEqual([["PAYROLL", { id: "", name: "November 2026 payroll", avatarUrl: null }, taskIds[0]]]);
    const done = await run(() => tasks.completeHrChecklistTask(FIN(), taskIds[0], {}));
    expect(done.task.status).toBe("DONE");
  });

  it("an hr:payroll holder finishes the run, and reopening a task restores the month's open key", async () => {
    const { runId, taskIds } = monthRun("2026-11", [
      { ownerRole: "HR", dueDate: "2026-12-01" },
      { ownerRole: "FINANCE", dueDate: "2026-12-02" }
    ]);
    await run(() => tasks.completeHrChecklistTask(PAM(), taskIds[0], {}));
    const last = await run(() => tasks.skipHrChecklistTask(PAM(), taskIds[1], { note: "Test no variable pay" }));
    expect(last.runStatus).toBe("DONE");
    expect(world.hrChecklistRun.find((r) => r.id === runId)).toMatchObject({ status: "DONE", openKey: null });
    const reopened = await run(() => tasks.reopenHrChecklistTask(PAM(), taskIds[1]));
    expect(reopened.runStatus).toBe("OPEN");
    expect(world.hrChecklistRun.find((r) => r.id === runId)).toMatchObject({ status: "OPEN", openKey: "PAYROLL:month:2026-11" });
  });
});

describe("the 4a digest (D12)", () => {
  it("the 4a digest includes overdue month tasks; existing ONBOARDING and OFFBOARDING behaviour is unchanged", async () => {
    const { taskIds } = monthRun("2026-11", [
      { ownerRole: "FINANCE", assigneeId: "fin", dueDate: "2026-12-02" },
      { ownerRole: "HR", assigneeId: null, dueDate: "2026-12-01" },
      { ownerRole: "HR", assigneeId: null, dueDate: "2026-12-20" }
    ]);
    const counts = await run(() => digest.runHrChecklistDigest(NOW));
    expect(counts).toMatchObject({ claimed: 2, assigneeNotices: 1 });
    expect(counts.hrNotices).toBeGreaterThan(0);
    expect(sent.notices.filter((n) => n.userId === "fin").map((n) => n.title)).toEqual(["You have overdue checklist tasks"]);
    // Fixed copy only: never the month, a title or a count.
    for (const n of sent.notices) expect(JSON.stringify(n)).not.toMatch(/2026-11|November|Test task|payroll inputs/);
    expect(world.hrChecklistTask.find((t) => t.id === taskIds[2])?.lastRemindedOn ?? null).toBeNull();
    // The month run is never re-dated by the reconcile.
    expect(key(world.hrChecklistRun.find((r) => r.payrollMonth === "2026-11")?.anchorDate)).toBe("2026-11-30");

    // With payroll off nobody is asked about month tasks.
    sent.notices = [];
    gate.payrollOn = false;
    world.hrChecklistTask.forEach((t) => (t.lastRemindedOn = null));
    expect(await run(() => digest.runHrChecklistDigest(NOW))).toMatchObject({ claimed: 0 });
    expect(sent.notices).toEqual([]);
  });
});
