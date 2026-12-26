/**
 * HRMS phase 4a, Task 2: services/hr-checklists/template.service.ts (plan 4a D1, D3, D4, D9, D11, D12)
 * against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context
 * (runInTenant). The HRMS gate and status are mocked with mutable switches (1a's gate has its own
 * tests). Invented names and ids only.
 */
import { hrChecklistActions } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, onboardingOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: gate.coreOn, documents: gate.coreOn, onboarding: gate.coreOn && gate.onboardingOn, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "onboarding" && !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "offboarding" || module === "payroll") throw new Err(403, "Not switched on.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "onboarding") => status().enabled[module])
  };
});

const svc = await import("../../src/services/hr-checklists/template.service.js");

const ORG = "org-1";
const SEED_ID = "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17";

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let raw: Array<{ sql: string; values: unknown[] }>;

const actor = (id: string, role: string, extra: string[] = []) => ({ id, role, permissions: [...permissionsOf(role), ...extra], ip: "10.0.0.9" });
const EMPLOYEE = () => actor("asha", "EMPLOYEE");
const HR = () => actor("hal", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const ADMIN = () => actor("adam", "ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function addType(id: string, code: string | null, category: string) {
  world.hrDocumentType.push({
    id,
    code,
    name: `Test ${id}`,
    category,
    description: null,
    uploadNotice: null,
    employeeCanUpload: true,
    requiresVerification: true,
    hasExpiry: false,
    maskedCopyOnly: false,
    sensitive: category === "MEDICAL",
    retentionYearsAfterExit: 8,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z")
  });
}

const SEEDED_TASKS: Array<[string, string, number, boolean, string | null]> = [
  ["Send the welcome email and first-day plan", "HR", -3, true, null],
  ["Prepare the laptop and work accounts", "IT", -2, true, null],
  ["Set up building access and the ID card", "ADMIN", 0, true, null],
  ["Share your PAN card", "EMPLOYEE", 0, true, "t-pan"],
  ["Fill in your bank and emergency contact details in My HR profile", "EMPLOYEE", 3, true, null],
  ["First-week check-in", "MANAGER", 5, true, null],
  ["Share your address proof", "EMPLOYEE", 7, true, "t-addr"],
  ["Read and accept the company policies", "EMPLOYEE", 7, true, null],
  ["Add to payroll and statutory registrations (PF and ESI where they apply)", "FINANCE", 7, true, null],
  ["Share your degree certificate", "EMPLOYEE", 14, false, "t-degree"],
  ["30-day check-in", "MANAGER", 30, false, null]
];

/** What the migration seeds: the template under its fixed id and its eleven tasks. */
function seedStandardJoining() {
  world.hrChecklistTemplate.push({
    id: SEED_ID,
    code: "STANDARD_JOINING",
    kind: "ONBOARDING",
    name: "Standard joining",
    description: "The usual steps for a new employee's first month.",
    version: 1,
    archivedAt: null,
    createdById: null,
    updatedById: null,
    createdAt: new Date("2026-12-15T00:00:00Z"),
    updatedAt: new Date("2026-12-15T00:00:00Z")
  });
  SEEDED_TASKS.forEach(([title, ownerRole, offsetDays, required, requiresDocumentTypeId], i) =>
    world.hrChecklistTemplateTask.push({
      id: `seed-task-${i + 1}`,
      templateId: SEED_ID,
      title,
      description: null,
      ownerRole,
      ownerUserId: null,
      offsetDays,
      required,
      requiresDocumentTypeId,
      sortOrder: i + 1
    })
  );
}

const task = (over: Record<string, unknown> = {}) => ({
  title: "Prepare a test laptop",
  description: null,
  ownerRole: "IT",
  ownerUserId: null,
  offsetDays: -2,
  required: true,
  requiresDocumentTypeId: null,
  ...over
});

const INPUT = {
  kind: "ONBOARDING",
  name: "Test joining",
  description: "An invented template.",
  tasks: [task(), task({ title: "Share a test PAN card", ownerRole: "EMPLOYEE", offsetDays: 0, requiresDocumentTypeId: "t-pan" }), task({ title: "Test check-in", ownerRole: "MANAGER", offsetDays: 5 })]
};

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  addHrUser(world, { id: "hal", role: "HR" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN" });
  addHrUser(world, { id: "adam", role: "ADMIN" });
  addHrUser(world, { id: "ivan", role: "EMPLOYEE", name: "Ivan Test" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", status: "INACTIVE" });
  addHrUser(world, { id: "pending", role: "EMPLOYEE", status: "PENDING_VERIFICATION" });
  addHrUser(world, { id: "deleted", role: "EMPLOYEE", deletedAt: new Date("2026-12-01T00:00:00Z") });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
  // The uuid-shaped ids the shared schema needs for a required document type.
  addType("t-pan", "PAN_CARD", "IDENTITY");
  addType("t-addr", "ADDRESS_PROOF", "ADDRESS");
  addType("t-degree", "DEGREE_CERTIFICATE", "EDUCATION");
  addType("t-medical", null, "MEDICAL");
  addType("t-ack", "COMPANY_POLICY", "POLICY_ACK");
  seedStandardJoining();
  ({ client, calls, raw } = hrWorldClient(world));
  gate.coreOn = true;
  gate.onboardingOn = true;
});

// The shared schema needs a UUID for a document type id: map the readable test ids to fixed UUIDs.
const TYPE_UUID: Record<string, string> = {
  "t-pan": "11111111-1111-4111-8111-111111111111",
  "t-addr": "22222222-2222-4222-8222-222222222222",
  "t-degree": "33333333-3333-4333-8333-333333333333",
  "t-medical": "44444444-4444-4444-8444-444444444444",
  "t-ack": "55555555-5555-4555-8555-555555555555",
  "t-unknown": "66666666-6666-4666-8666-666666666666"
};
beforeEach(() => {
  for (const t of world.hrDocumentType) t.id = TYPE_UUID[t.id] ?? t.id;
  for (const t of world.hrChecklistTemplateTask) if (t.requiresDocumentTypeId) t.requiresDocumentTypeId = TYPE_UUID[t.requiresDocumentTypeId];
});
/** INPUT with its readable document type ids swapped for the UUIDs. */
function body(over: Record<string, unknown> = {}) {
  const b = structuredClone({ ...INPUT, ...over }) as typeof INPUT;
  b.tasks = b.tasks.map((t) => ({ ...t, requiresDocumentTypeId: t.requiresDocumentTypeId ? (TYPE_UUID[t.requiresDocumentTypeId as string] ?? t.requiresDocumentTypeId) : null }));
  return b;
}

const audits = (prefix = "hr.checklist_template") => world.auditLog.filter((a) => String(a.action).startsWith(prefix));

describe("template writes", () => {
  it("HR_ADMIN creates a template, edits it to version 2 with reordered tasks, archives and restores it; audits carry ids and field names only", async () => {
    const created = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body()));
    expect(created).toMatchObject({ kind: "ONBOARDING", name: "Test joining", version: 1, archived: false, seeded: false, taskCount: 3 });
    expect(created.can).toEqual({ edit: true, archive: true, start: true });
    expect(created.tasks.map((t) => t.title)).toEqual(["Prepare a test laptop", "Share a test PAN card", "Test check-in"]);
    expect(created.tasks[1].requiresDocumentType).toEqual({ id: TYPE_UUID["t-pan"], name: "Test t-pan" });
    const row = world.hrChecklistTemplate.find((t) => t.id === created.id)!;
    expect(row).toMatchObject({ createdById: "hana", updatedById: "hana", code: null });
    expect(world.hrChecklistTemplateTask.filter((t) => t.templateId === created.id).map((t) => t.sortOrder)).toEqual([1, 2, 3]);

    // Version 2: renamed, a task moved to the top, one changed, the owner named (canonical id stored).
    const edited = body({ name: "Test joining v2" });
    edited.tasks = [edited.tasks[2], { ...edited.tasks[0], ownerUserId: "IVAN" }, edited.tasks[1]];
    const v2 = await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, edited));
    expect(v2).toMatchObject({ name: "Test joining v2", version: 2, taskCount: 3 });
    expect(v2.tasks.map((t) => t.title)).toEqual(["Test check-in", "Prepare a test laptop", "Share a test PAN card"]);
    expect(v2.tasks[1].owner).toEqual({ id: "ivan", name: "Ivan Test", avatarUrl: null });
    const rows = world.hrChecklistTemplateTask.filter((t) => t.templateId === created.id);
    expect(rows).toHaveLength(3);
    expect(rows.find((t) => t.title === "Prepare a test laptop")!.ownerUserId).toBe("ivan");

    // The same body again changes nothing: no version, no audit row, the task rows untouched.
    const taskIds = world.hrChecklistTemplateTask.filter((t) => t.templateId === created.id).map((t) => t.id);
    const again = await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, { ...edited, tasks: edited.tasks.map((t) => ({ ...t, ownerUserId: t.ownerUserId ? "ivan" : null })) }));
    expect(again.version).toBe(2);
    expect(world.hrChecklistTemplateTask.filter((t) => t.templateId === created.id).map((t) => t.id)).toEqual(taskIds);

    const archived = await run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), created.id, { archived: true }));
    expect(archived).toMatchObject({ archived: true, can: { edit: true, archive: true, start: false } });
    // Already archived: nothing written.
    await run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), created.id, { archived: true }));
    const restored = await run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), created.id, { archived: false }));
    expect(restored.archived).toBe(false);

    expect(audits().map((a) => [a.action, a.entity, a.entityId, a.metadata, a.actorId])).toEqual([
      ["hr.checklist_template_created", "HrChecklistTemplate", created.id, { templateId: created.id }, "hana"],
      ["hr.checklist_template_updated", "HrChecklistTemplate", created.id, { templateId: created.id, version: 2, fields: ["name", "tasks"] }, "hana"],
      ["hr.checklist_template_archived", "HrChecklistTemplate", created.id, { templateId: created.id }, "hana"],
      ["hr.checklist_template_restored", "HrChecklistTemplate", created.id, { templateId: created.id }, "hana"]
    ]);
    // No name, title, description or other free text anywhere in an audit row.
    const text = JSON.stringify(audits());
    for (const words of ["Test joining", "laptop", "invented", "check-in", "PAN"]) expect(text).not.toContain(words);
    expect(audits().every((a) => a.ipAddress === "10.0.0.9")).toBe(true);
  });

  it("an edit that only changes the description audits that field name; the kind cannot change", async () => {
    const created = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body()));
    const v2 = await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, body({ description: "  " })));
    expect(v2).toMatchObject({ version: 2, description: null });
    expect(audits().at(-1)!.metadata).toEqual({ templateId: created.id, version: 2, fields: ["description"] });

    // Every kind is live since phase 7: turning a joining template into a payroll one is the kind-change refusal.
    const payroll = await refusedWith(run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, body({ kind: "PAYROLL" }))));
    expect(payroll).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_TEMPLATE_KIND" });

    // A template of a kind that is not live (a hand-inserted retired kind) cannot be turned into a joining one either: it is not found.
    world.hrChecklistTemplate.push({ id: "tpl-exit", code: null, kind: "RETIRED", name: "Test exit", description: null, version: 1, archivedAt: null, createdById: null, updatedById: null, createdAt: new Date(), updatedAt: new Date() });
    const exit = await refusedWith(run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), "tpl-exit", body({ name: "Test exit" }))));
    expect(exit).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
  });

  it("an unknown template id is 404 on read, edit and archive", async () => {
    for (const id of ["nope", "", "x".repeat(192)]) {
      expect(await refusedWith(run(() => svc.getHrChecklistTemplate(HR(), id)))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND", message: "Checklist template not found." });
      expect(await refusedWith(run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), id, body())))).toMatchObject({ statusCode: 404 });
      expect(await refusedWith(run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), id, { archived: true })))).toMatchObject({ statusCode: 404 });
    }
  });

  it("HR (no hr:config) reads templates and gets 403 on every write; an EMPLOYEE gets 403 on reads", async () => {
    const list = await run(() => svc.listHrChecklistTemplates(HR(), {}));
    expect(list.map((t) => t.id)).toEqual([SEED_ID]);
    // HR may start but not edit.
    expect(list[0].can).toEqual({ edit: false, archive: false, start: true });
    expect((await run(() => svc.getHrChecklistTemplate(HR(), SEED_ID))).tasks).toHaveLength(11);

    for (const write of [
      () => svc.createHrChecklistTemplate(HR(), body()),
      () => svc.updateHrChecklistTemplate(HR(), SEED_ID, body()),
      () => svc.setHrChecklistTemplateArchived(HR(), SEED_ID, { archived: true })
    ]) {
      expect(await refusedWith(run(write))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_TEMPLATE_FORBIDDEN", message: "You can't change checklist templates." });
    }
    for (const who of [EMPLOYEE(), ADMIN()]) {
      expect(await refusedWith(run(() => svc.listHrChecklistTemplates(who, {})))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_TEMPLATE_FORBIDDEN" });
      expect(await refusedWith(run(() => svc.getHrChecklistTemplate(who, SEED_ID)))).toMatchObject({ statusCode: 403, code: "HR_CHECKLIST_TEMPLATE_FORBIDDEN" });
    }
    // hr:config alone (a custom role) reads and writes, but may not start.
    const configOnly = { id: "adam", role: "ADMIN", permissions: ["hr:config"], ip: undefined };
    const [seeded] = await run(() => svc.listHrChecklistTemplates(configOnly, {}));
    expect(seeded.can).toEqual({ edit: true, archive: true, start: false });
    // can.start needs hr:view as well as hr:manage, as the start service does: hr:manage + hr:config without hr:view
    // reads the template (through hr:config) but is never offered a start it would be refused.
    const manageNoView = { id: "adam", role: "ADMIN", permissions: ["hr:manage", "hr:config"], ip: undefined };
    const [noView] = await run(() => svc.listHrChecklistTemplates(manageNoView, {}));
    expect(noView.can).toEqual({ edit: true, archive: true, start: false });
    expect((await run(() => svc.getHrChecklistTemplate(manageNoView, SEED_ID))).can.start).toBe(false);
    expect(world.hrChecklistTemplate).toHaveLength(1);
    expect(audits()).toHaveLength(0);
  });

  it("onboarding switched off: writes are 403 HRMS_MODULE_OFF, reads still answer (D12)", async () => {
    gate.onboardingOn = false;
    for (const write of [
      () => svc.createHrChecklistTemplate(HR_ADMIN(), body()),
      () => svc.updateHrChecklistTemplate(HR_ADMIN(), SEED_ID, body()),
      () => svc.setHrChecklistTemplateArchived(HR_ADMIN(), SEED_ID, { archived: true })
    ]) {
      expect(await refusedWith(run(write))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    }
    const [seeded] = await run(() => svc.listHrChecklistTemplates(HR_ADMIN(), {}));
    expect(seeded.can).toEqual({ edit: false, archive: false, start: false });
    expect((await run(() => svc.getHrChecklistTemplate(HR(), SEED_ID))).can.start).toBe(false);
    expect(audits()).toHaveLength(0);
    expect(world.hrChecklistTemplate[0].archivedAt).toBeNull();
  });

  it("a kind that is not live is refused with HR_CHECKLIST_KIND_UNAVAILABLE on the list filter, and is invisible to list and read (D1; every enum kind is live since phase 7)", async () => {
    expect(await refusedWith(run(() => svc.listHrChecklistTemplates(HR(), { kind: "RETIRED" })))).toMatchObject({
      statusCode: 422,
      code: "HR_CHECKLIST_KIND_UNAVAILABLE",
      message: "This kind of checklist isn't available yet."
    });
    expect(await refusedWith(run(() => svc.listHrChecklistTemplates(HR(), { kind: "SOMETHING" })))).toMatchObject({ code: "HR_CHECKLIST_KIND_UNAVAILABLE" });
    expect((await run(() => svc.listHrChecklistTemplates(HR(), { kind: "ONBOARDING" }))).map((t) => t.id)).toEqual([SEED_ID]);

    // A hand-inserted template of a kind that is not live (a retired kind; every enum kind is live since phase 7) is nowhere to be seen.
    world.hrChecklistTemplate.push({ id: "tpl-exit", code: null, kind: "RETIRED", name: "Test exit", description: null, version: 1, archivedAt: null, createdById: null, updatedById: null, createdAt: new Date(), updatedAt: new Date() });
    expect((await run(() => svc.listHrChecklistTemplates(HR_ADMIN(), { includeArchived: "true" }))).map((t) => t.id)).toEqual([SEED_ID]);
    expect(await refusedWith(run(() => svc.getHrChecklistTemplate(HR_ADMIN(), "tpl-exit")))).toMatchObject({ statusCode: 404, code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" });
    expect(await refusedWith(run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), "tpl-exit", { archived: true })))).toMatchObject({ statusCode: 404 });
    expect(world.hrChecklistTemplate.find((t) => t.id === "tpl-exit")!.archivedAt).toBeNull();

    // A strict query: an unknown key is refused.
    await expect(run(() => svc.listHrChecklistTemplates(HR(), { archived: "true" }))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("a MEDICAL or POLICY_ACK required document type is 422 HR_CHECKLIST_DOCUMENT_TYPE (Review Focus 4)", async () => {
    for (const typeId of ["t-medical", "t-ack", "t-unknown"]) {
      const b = body();
      b.tasks[1].requiresDocumentTypeId = TYPE_UUID[typeId];
      expect(await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), b)))).toMatchObject({
        statusCode: 422,
        code: "HR_CHECKLIST_DOCUMENT_TYPE",
        message: "Choose a document type from the list."
      });
      expect(await refusedWith(run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), SEED_ID, { ...b, name: "Standard joining" })))).toMatchObject({ code: "HR_CHECKLIST_DOCUMENT_TYPE" });
    }
    expect(world.hrChecklistTemplate).toHaveLength(1);
    expect(world.hrChecklistTemplate[0].version).toBe(1);
    expect(world.hrChecklistTemplateTask).toHaveLength(11);
    expect(audits()).toHaveLength(0);
  });

  it("keeps the action of a task, and refuses one that is not in the list", async () => {
    const b = body();
    Object.assign(b.tasks[0], { action: hrChecklistActions[0] });
    const saved = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), b));
    expect(world.hrChecklistTemplateTask.filter((t) => t.templateId === saved.id).map((t) => t.action ?? null).filter(Boolean)).toEqual([hrChecklistActions[0]]);
    const wrong = { ...body(), name: "Another" };
    Object.assign(wrong.tasks[0], { action: "DELETE_EVERYTHING" });
    await expect(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), wrong))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("an archived document type is refused on create, but a template already requiring it still saves an edit", async () => {
    const pan = world.hrDocumentType.find((t) => t.id === TYPE_UUID["t-pan"])!;
    pan.archivedAt = new Date("2026-12-10T00:00:00Z");
    // INPUT's second task requires the PAN card type.
    expect(await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body())))).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_DOCUMENT_TYPE" });
    // The seeded template requires it already: an edit of something else saves and keeps the requirement.
    const detail = await run(() => svc.getHrChecklistTemplate(HR_ADMIN(), SEED_ID));
    const edit = {
      kind: "ONBOARDING",
      name: detail.name,
      description: "A new test description.",
      tasks: detail.tasks.map((t) => ({
        title: t.title,
        description: t.description,
        ownerRole: t.ownerRole,
        ownerUserId: null,
        offsetDays: t.offsetDays,
        required: t.required,
        requiresDocumentTypeId: t.requiresDocumentType?.id ?? null
      }))
    };
    const v2 = await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), SEED_ID, edit));
    expect(v2.version).toBe(2);
    expect(v2.tasks[3].requiresDocumentType).toEqual({ id: TYPE_UUID["t-pan"], name: "Test t-pan" });
    // A template that did not already require an archived type may not start to.
    world.hrDocumentType.find((t) => t.id === TYPE_UUID["t-degree"])!.archivedAt = new Date("2026-12-10T00:00:00Z");
    const created = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body({ tasks: [task()] })));
    const b = body({ tasks: [task({ title: "Share a test degree", ownerRole: "EMPLOYEE", requiresDocumentTypeId: TYPE_UUID["t-degree"] })] });
    expect(await refusedWith(run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, b)))).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_DOCUMENT_TYPE" });
  });

  it("a type that became MEDICAL after the template was saved is not named to a reader without hr:documents:sensitive", async () => {
    world.hrDocumentType.find((t) => t.id === TYPE_UUID["t-pan"])!.category = "MEDICAL";
    const hidden = await run(() => svc.getHrChecklistTemplate({ id: "adam", role: "ADMIN", permissions: ["hr:view"] }, SEED_ID));
    expect(hidden.tasks[3].requiresDocumentType).toBeNull();
    const shown = await run(() => svc.getHrChecklistTemplate(HR_ADMIN(), SEED_ID));
    expect(shown.tasks[3].requiresDocumentType).toEqual({ id: TYPE_UUID["t-pan"], name: "Test t-pan" });
  });

  it("an inactive, deleted or agent owner is 422 HR_CHECKLIST_OWNER_INVALID", async () => {
    for (const owner of ["gone", "pending", "deleted", "bot", "nobody"]) {
      const b = body();
      b.tasks[0].ownerUserId = owner;
      expect(await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), b)))).toMatchObject({
        statusCode: 422,
        code: "HR_CHECKLIST_OWNER_INVALID",
        message: "Choose an active person as the owner."
      });
    }
    // A MANAGER or EMPLOYEE task cannot name anyone (the shared schema's fixed message).
    const b = body();
    b.tasks[2].ownerUserId = "ivan";
    await expect(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), b))).rejects.toMatchObject({ name: "ZodError" });
    expect(world.hrChecklistTemplate).toHaveLength(1);
  });

  it("a duplicate (kind, name), case-insensitive, is 409 HR_CHECKLIST_TEMPLATE_EXISTS", async () => {
    const taken = await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body({ name: "STANDARD JOINING" }))));
    expect(taken).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_TEMPLATE_EXISTS", message: "A checklist template with this name already exists." });
    const created = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body()));
    expect(await refusedWith(run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, body({ name: "standard joining" }))))).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_TEMPLATE_EXISTS" });
    // Archived ones still hold their name.
    await run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), SEED_ID, { archived: true }));
    expect(await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body({ name: "Standard joining" }))))).toMatchObject({ code: "HR_CHECKLIST_TEMPLATE_EXISTS" });
    // Renaming to its own name in another case is fine.
    const recased = await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), created.id, body({ name: "TEST JOINING" })));
    expect(recased.name).toBe("TEST JOINING");
  });

  it.each([
    ["meta.target", { target: ["kind", "name"] }],
    ["the adapter's index name", { driverAdapterError: { cause: { constraint: { index: "HrChecklistTemplate_kind_name_key" } } } }]
  ])("a (kind, name) unique-index loss (P2002, %s) inside the write is the same 409", async (_label, meta) => {
    const realCreate = client.hrChecklistTemplate.create;
    client.hrChecklistTemplate.create = async () => {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta });
    };
    try {
      expect(await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body())))).toMatchObject({ statusCode: 409, code: "HR_CHECKLIST_TEMPLATE_EXISTS" });
    } finally {
      client.hrChecklistTemplate.create = realCreate;
    }
    expect(audits()).toHaveLength(0);
  });

  it.each([
    ["no meta", undefined],
    ["the code key", { driverAdapterError: { cause: { constraint: { index: "HrChecklistTemplate_code_key" } } } }],
    ["a primary key", { target: ["PRIMARY"] }]
  ])("any other unique-index loss (P2002, %s) is 409 HR_REQUEST_BUSY, never 'name taken'", async (_label, meta) => {
    const realCreate = client.hrChecklistTemplate.create;
    client.hrChecklistTemplate.create = async () => {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta });
    };
    try {
      expect(await refusedWith(run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body())))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    } finally {
      client.hrChecklistTemplate.create = realCreate;
    }
    expect(audits()).toHaveLength(0);
  });

  it("lock contention is 409 HR_REQUEST_BUSY, never a 500", async () => {
    const realRaw = client.$queryRaw;
    client.$queryRaw = async () => {
      throw Object.assign(new Error("Lock wait timeout"), { code: "P2034" });
    };
    try {
      expect(await refusedWith(run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), SEED_ID, { archived: true })))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    } finally {
      client.$queryRaw = realRaw;
    }
  });
});

describe("the seeded template", () => {
  it("the seeded Standard joining template lists as seeded with 11 tasks and can be edited like any other", async () => {
    const [seeded] = await run(() => svc.listHrChecklistTemplates(HR_ADMIN(), {}));
    expect(seeded).toMatchObject({ id: SEED_ID, kind: "ONBOARDING", name: "Standard joining", version: 1, seeded: true, archived: false, taskCount: 11 });
    const detail = await run(() => svc.getHrChecklistTemplate(HR_ADMIN(), SEED_ID));
    expect(detail.tasks.map((t) => [t.ownerRole, t.offsetDays, t.required])).toEqual(SEEDED_TASKS.map(([, owner, offset, required]) => [owner, offset, required]));
    expect(detail.tasks.filter((t) => t.requiresDocumentType).map((t) => t.requiresDocumentType!.name)).toEqual(["Test t-pan", "Test t-addr", "Test t-degree"]);
    expect(detail.tasks.every((t) => t.owner === null)).toBe(true);

    // HR names an owner for the IT task and drops the degree certificate task.
    const edit = {
      kind: "ONBOARDING",
      name: detail.name,
      description: detail.description,
      tasks: detail.tasks
        .filter((t) => t.title !== "Share your degree certificate")
        .map((t) => ({
          title: t.title,
          description: t.description,
          ownerRole: t.ownerRole,
          ownerUserId: t.ownerRole === "IT" ? "ivan" : null,
          offsetDays: t.offsetDays,
          required: t.required,
          requiresDocumentTypeId: t.requiresDocumentType?.id ?? null
        }))
    };
    const v2 = await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), SEED_ID, edit));
    expect(v2).toMatchObject({ seeded: true, version: 2, taskCount: 10 });
    expect(world.hrChecklistTemplate[0].code).toBe("STANDARD_JOINING");
    expect(v2.tasks.find((t) => t.ownerRole === "IT")!.owner).toEqual({ id: "ivan", name: "Ivan Test", avatarUrl: null });
    expect(audits().map((a) => a.metadata)).toEqual([{ templateId: SEED_ID, version: 2, fields: ["tasks"] }]);
  });

  it("lists in kind, name order and hides archived ones unless asked", async () => {
    const b = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body({ name: "A test joining" })));
    await run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), b.id, { archived: true }));
    const c = await run(() => svc.createHrChecklistTemplate(HR_ADMIN(), body({ name: "Z test joining" })));
    expect((await run(() => svc.listHrChecklistTemplates(HR(), {}))).map((t) => t.id)).toEqual([SEED_ID, c.id]);
    expect((await run(() => svc.listHrChecklistTemplates(HR(), { includeArchived: "true" }))).map((t) => t.id)).toEqual([b.id, SEED_ID, c.id]);
    expect((await run(() => svc.listHrChecklistTemplates(HR(), { includeArchived: "false" }))).map((t) => t.id)).toEqual([SEED_ID, c.id]);
    // No N+1: one template read and one grouped task count, however many templates.
    calls.length = 0;
    const listed = await run(() => svc.listHrChecklistTemplates(HR(), { includeArchived: "true" }));
    expect(calls.filter((c) => c.startsWith("hrChecklistTemplate"))).toEqual(["hrChecklistTemplate.findMany", "hrChecklistTemplateTask.groupBy"]);
    expect(listed.map((t) => t.taskCount)).toEqual([3, 11, 3]);
  });
});

describe("lock order (D11)", () => {
  it("an edit locks the template row FOR UPDATE before anything else", async () => {
    raw.length = 0;
    calls.length = 0;
    await run(() => svc.updateHrChecklistTemplate(HR_ADMIN(), SEED_ID, { ...body(), name: "Standard joining" }));
    const inTx = calls.slice(calls.indexOf("$transaction") + 1);
    expect(inTx[0]).toBe("$queryRaw");
    expect(raw[0].sql).toMatch(/FROM `HrChecklistTemplate` WHERE id = \? FOR UPDATE/);
    expect(raw[0].values).toEqual([SEED_ID]);
    // Never a User row FOR UPDATE on a 4a path.
    expect(raw.some((s) => /`User`/.test(s.sql))).toBe(false);

    raw.length = 0;
    calls.length = 0;
    await run(() => svc.setHrChecklistTemplateArchived(HR_ADMIN(), SEED_ID, { archived: true }));
    expect(calls.slice(calls.indexOf("$transaction") + 1)[0]).toBe("$queryRaw");
    expect(raw.map((s) => s.sql)).toEqual(["SELECT id FROM `HrChecklistTemplate` WHERE id = ? FOR UPDATE"]);
  });
});
