/**
 * HRMS phase 3a (plan 3a Task 4, D5, D8, D11): services/hr-documents/document-type.service.ts against
 * the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context
 * (runInTenant). The HRMS gate and status are mocked with mutable switches (1a's gate has its own
 * tests). Invented type names and ids only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn && gate.docsOn, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "documents" && !gate.docsOn) throw new Err(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "documents") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

const svc = await import("../../src/services/hr-documents/document-type.service.js");

const ORG = "org-1";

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

function addType(id: string, over: Record<string, unknown> = {}) {
  const row = {
    id,
    code: null,
    name: `Type ${id}`,
    category: "OTHER",
    description: null,
    uploadNotice: null,
    employeeCanUpload: true,
    requiresVerification: true,
    hasExpiry: false,
    maskedCopyOnly: false,
    allowSeveral: false,
    sensitive: false,
    retentionYearsAfterExit: 8,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  };
  world.hrDocumentType.push(row);
  return row;
}

function addDocument(typeId: string, over: Record<string, unknown> = {}) {
  world.hrDocument.push({
    id: `doc-${world.hrDocument.length + 1}`,
    userId: "asha",
    preJoinerId: null,
    typeId,
    fileName: "test-2026-12-14.pdf",
    mime: "application/pdf",
    sizeBytes: 10,
    sha256: "0".repeat(64),
    storageKey: `${ORG}/doc.bin`,
    dataKeyEnc: "wrapped",
    status: "PENDING",
    rejectReason: null,
    expiresOn: null,
    uploadedById: "asha",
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
}

const INPUT = {
  name: "Test certificate",
  category: "EDUCATION",
  description: "An invented type.",
  uploadNotice: null,
  employeeCanUpload: true,
  requiresVerification: true,
  hasExpiry: false,
  maskedCopyOnly: false,
  allowSeveral: false,
  sensitive: false,
  retentionYearsAfterExit: 8
};

/** The editable input of an existing row, with overrides: what the type editor sends back. */
function inputOf(id: string, over: Record<string, unknown> = {}) {
  const t = world.hrDocumentType.find((r) => r.id === id)!;
  return {
    name: t.name,
    category: t.category,
    description: t.description,
    uploadNotice: t.uploadNotice,
    employeeCanUpload: t.employeeCanUpload,
    requiresVerification: t.requiresVerification,
    hasExpiry: t.hasExpiry,
    maskedCopyOnly: t.maskedCopyOnly,
    allowSeveral: t.allowSeveral,
    sensitive: t.sensitive,
    retentionYearsAfterExit: t.retentionYearsAfterExit,
    ...over
  };
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE" });
  addHrUser(world, { id: "hal", role: "HR" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN" });
  addHrUser(world, { id: "adam", role: "ADMIN" });
  addType("t-pan", { code: "PAN_CARD", name: "Test PAN card", category: "IDENTITY", sensitive: true, sortOrder: 10 });
  addType("t-degree", { code: "DEGREE", name: "Test degree", category: "EDUCATION", sortOrder: 20 });
  addType("t-medical", { code: "MEDICAL", name: "Test medical certificate", category: "MEDICAL", sensitive: true, sortOrder: 30 });
  addType("t-hr-only", { name: "Test offer letter", category: "EMPLOYMENT", employeeCanUpload: false, sortOrder: 40 });
  addType("t-archived", { name: "Test old form", archivedAt: new Date("2026-12-05T00:00:00Z"), sortOrder: 50 });
  // Same sortOrder as the degree: name breaks the tie.
  addType("t-another", { name: "Test another", category: "OTHER", sortOrder: 20 });
  ({ client, calls, raw } = hrWorldClient(world));
  gate.coreOn = true;
  gate.docsOn = true;
});

describe("listHrDocumentTypes", () => {
  it("an employee lists only active employeeCanUpload types; hr:view lists all active; includeArchived works only for hr:config", async () => {
    const mine = await run(() => svc.listHrDocumentTypes(EMPLOYEE(), {}));
    expect(mine.map((t) => t.id)).toEqual(["t-pan", "t-another", "t-degree", "t-medical"]);
    // An employee asking for archived ones is ignored, not an error.
    expect((await run(() => svc.listHrDocumentTypes(EMPLOYEE(), { includeArchived: "true" }))).map((t) => t.id)).toEqual(mine.map((t) => t.id));
    expect((await run(() => svc.listHrDocumentTypes(ADMIN(), {}))).map((t) => t.id)).toEqual(mine.map((t) => t.id));

    const hr = await run(() => svc.listHrDocumentTypes(HR(), {}));
    expect(hr.map((t) => t.id)).toEqual(["t-pan", "t-another", "t-degree", "t-medical", "t-hr-only"]);
    // HR holds hr:view but not hr:config: archived ones stay out.
    expect((await run(() => svc.listHrDocumentTypes(HR(), { includeArchived: "true" }))).map((t) => t.id)).toEqual(hr.map((t) => t.id));

    const all = await run(() => svc.listHrDocumentTypes(HR_ADMIN(), { includeArchived: "true" }));
    expect(all.map((t) => t.id)).toEqual(["t-pan", "t-another", "t-degree", "t-medical", "t-hr-only", "t-archived"]);
    expect((await run(() => svc.listHrDocumentTypes(HR_ADMIN(), { includeArchived: "false" }))).map((t) => t.id)).toEqual(hr.map((t) => t.id));

    // The view: restricted computed, archived as a flag, no internal columns.
    const pan = all.find((t) => t.id === "t-pan")!;
    expect(pan).toEqual({
      id: "t-pan",
      code: "PAN_CARD",
      name: "Test PAN card",
      category: "IDENTITY",
      description: null,
      uploadNotice: null,
      employeeCanUpload: true,
      requiresVerification: true,
      hasExpiry: false,
      maskedCopyOnly: false,
      allowSeveral: false,
      sensitive: true,
      restricted: true,
      retentionYearsAfterExit: 8,
      archived: false
    });
    expect(all.find((t) => t.id === "t-archived")!.archived).toBe(true);
    expect(all.find((t) => t.id === "t-degree")!.restricted).toBe(false);

    // A strict query: an unknown key or value is refused.
    await expect(run(() => svc.listHrDocumentTypes(HR_ADMIN(), { includeArchived: "yes" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.listHrDocumentTypes(HR_ADMIN(), { other: "1" }))).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("createHrDocumentType", () => {
  it("create needs hr:config and the documents module; refuses MEDICAL without sensitive and POLICY_ACK; a duplicate name is 409", async () => {
    for (const who of [EMPLOYEE(), HR(), ADMIN()]) {
      const e = await refusedWith(run(() => svc.createHrDocumentType(who, INPUT)));
      expect(e.statusCode).toBe(403);
      expect(e.code).toBe("HR_CONFIG_FORBIDDEN");
      expect(e.message).toBe("You can't change HR document types.");
    }

    gate.docsOn = false;
    const off = await refusedWith(run(() => svc.createHrDocumentType(HR_ADMIN(), INPUT)));
    expect(off.statusCode).toBe(403);
    expect(off.code).toBe("HRMS_MODULE_OFF");
    gate.docsOn = true;

    await expect(run(() => svc.createHrDocumentType(HR_ADMIN(), { ...INPUT, category: "MEDICAL", sensitive: false }))).rejects.toMatchObject({
      name: "ZodError"
    });
    await expect(run(() => svc.createHrDocumentType(HR_ADMIN(), { ...INPUT, category: "POLICY_ACK" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.createHrDocumentType(HR_ADMIN(), { ...INPUT, code: "SNEAKY" }))).rejects.toMatchObject({ name: "ZodError" });

    // Unique forever: an active name (another case, trailing space) and an archived one are both taken.
    for (const name of ["test degree", "Test degree ", "Test old form"]) {
      const e = await refusedWith(run(() => svc.createHrDocumentType(HR_ADMIN(), { ...INPUT, name })));
      expect(e.statusCode).toBe(409);
      expect(e.code).toBe("HR_DOCUMENT_TYPE_EXISTS");
      expect(e.message).toBe("A document type with this name already exists.");
    }
    expect(world.hrDocumentType).toHaveLength(6);
    expect(world.auditLog).toHaveLength(0);

    const created = await run(() => svc.createHrDocumentType(HR_ADMIN(), INPUT));
    expect(created).toMatchObject({ code: null, name: "Test certificate", category: "EDUCATION", restricted: false, archived: false });
    const row = world.hrDocumentType.find((r) => r.id === created.id)!;
    expect(row.updatedById).toBe("hana");
    // Appended after every existing type.
    expect(row.sortOrder).toBeGreaterThan(50);
    expect(world.auditLog).toHaveLength(1);
    expect(world.auditLog[0]).toMatchObject({ actorId: "hana", action: "hr.document_type_created", entity: "HrDocumentType", entityId: created.id });
    expect(world.auditLog[0].metadata).toEqual({ typeId: created.id });

    const medical = await run(() => svc.createHrDocumentType(HR_ADMIN(), { ...INPUT, name: "Test fitness note", category: "MEDICAL", sensitive: true }));
    expect(medical.restricted).toBe(true);
  });

  it("a name taken between the check and the insert (P2002) is the same 409", async () => {
    const realCreate = client.hrDocumentType.create;
    client.hrDocumentType.create = async (args: { data: Record<string, unknown> }) => {
      // Someone else commits the same name first.
      world.hrDocumentType.push({ ...world.hrDocumentType[0], id: "t-race", code: null, name: args.data.name });
      return realCreate(args);
    };
    const e = await refusedWith(run(() => svc.createHrDocumentType(HR_ADMIN(), INPUT)));
    expect(e.statusCode).toBe(409);
    expect(e.code).toBe("HR_DOCUMENT_TYPE_EXISTS");
  });

  it("a transaction lost to lock contention is 409 HR_REQUEST_BUSY", async () => {
    client.$transaction = () => Promise.reject(Object.assign(new Error("deadlock"), { code: "P2034" }));
    const e = await refusedWith(run(() => svc.createHrDocumentType(HR_ADMIN(), INPUT)));
    expect(e.statusCode).toBe(409);
    expect(e.code).toBe("HR_REQUEST_BUSY");
    const u = await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-degree", inputOf("t-degree", { name: "Test diploma" }))));
    expect(u.code).toBe("HR_REQUEST_BUSY");
  });
});

describe("updateHrDocumentType", () => {
  it("update refuses lowering protection while an un-purged document exists, and allows it when none (or only purged ones) exist", async () => {
    // Gates first.
    expect((await refusedWith(run(() => svc.updateHrDocumentType(HR(), "t-pan", inputOf("t-pan"))))).code).toBe("HR_CONFIG_FORBIDDEN");
    gate.docsOn = false;
    expect((await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-pan", inputOf("t-pan"))))).code).toBe("HRMS_MODULE_OFF");
    gate.docsOn = true;
    const missing = await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-nope", inputOf("t-pan"))));
    expect(missing.statusCode).toBe(404);
    expect(missing.code).toBe("HR_DOCUMENT_TYPE_NOT_FOUND");
    expect(missing.message).toBe("Document type not found.");

    // A deleted (not purged) document still counts: its bytes are still on file.
    addDocument("t-pan", { deletedAt: new Date(), deletedById: "hal" });
    const lowered = await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-pan", inputOf("t-pan", { sensitive: false }))));
    expect(lowered.statusCode).toBe(409);
    expect(lowered.code).toBe("HR_DOCUMENT_TYPE_IN_USE");
    expect(lowered.message).toBe("Documents of this type are already on file, so its protection can't be lowered. Create a new type instead.");
    expect(world.hrDocumentType.find((r) => r.id === "t-pan")!.sensitive).toBe(true);

    // MEDICAL to another category (still sensitive) is lowering too: the documents would stop being hidden.
    addDocument("t-medical");
    const away = await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-medical", inputOf("t-medical", { category: "IDENTITY" }))));
    expect(away.code).toBe("HR_DOCUMENT_TYPE_IN_USE");
    expect(world.hrDocumentType.find((r) => r.id === "t-medical")!.category).toBe("MEDICAL");

    // Raising protection, and changes that keep it, are allowed while documents exist.
    addDocument("t-degree");
    const raised = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-degree", inputOf("t-degree", { sensitive: true })));
    expect(raised.restricted).toBe(true);
    const toMedical = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-degree", inputOf("t-degree", { category: "MEDICAL" })));
    expect(toMedical.category).toBe("MEDICAL");
    const renamed = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-pan", inputOf("t-pan", { name: "Test PAN", category: "ADDRESS" })));
    expect(renamed).toMatchObject({ name: "Test PAN", category: "ADDRESS", sensitive: true, code: "PAN_CARD" });

    // Only purged documents: the type can be lowered.
    addDocument("t-hr-only");
    world.hrDocumentType.find((r) => r.id === "t-hr-only")!.sensitive = true;
    world.hrDocument[world.hrDocument.length - 1].purgedAt = new Date();
    world.hrDocument[world.hrDocument.length - 1].deletedAt = new Date();
    const ok = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-hr-only", inputOf("t-hr-only", { sensitive: false })));
    expect(ok.restricted).toBe(false);
    // And with none at all.
    const none = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-another", inputOf("t-another", { category: "MEDICAL", sensitive: true })));
    expect(none.restricted).toBe(true);
    const back = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-another", inputOf("t-another", { category: "OTHER", sensitive: false })));
    expect(back.restricted).toBe(false);

    // A rename onto a taken name (another type's, archived included) is 409; MEDICAL without sensitive is refused.
    const taken = await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-another", inputOf("t-another", { name: "TEST OLD FORM" }))));
    expect(taken.code).toBe("HR_DOCUMENT_TYPE_EXISTS");
    await expect(
      run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-another", inputOf("t-another", { category: "MEDICAL", sensitive: false })))
    ).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-another", inputOf("t-another", { category: "POLICY_ACK" })))).rejects.toMatchObject({
      name: "ZodError"
    });
    // A POLICY_ACK type (3b's policy library) cannot be edited here at all.
    addType("t-policy", { name: "Test policy acknowledgement", category: "POLICY_ACK", sortOrder: 60 });
    const policy = await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-policy", inputOf("t-policy", { category: "OTHER" }))));
    expect(policy.statusCode).toBe(422);
    expect(policy.code).toBe("HR_DOCUMENT_TYPE_POLICY_ACK");
    // Keeping its own name (another case) is not a clash.
    const own = await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-another", inputOf("t-another", { name: "TEST ANOTHER" })));
    expect(own.name).toBe("TEST ANOTHER");
  });

  it("update locks the type row FOR UPDATE before counting documents", async () => {
    addDocument("t-pan");
    calls.length = 0;
    raw.length = 0;
    await refusedWith(run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-pan", inputOf("t-pan", { sensitive: false }))));
    const lockAt = calls.indexOf("$queryRaw");
    const countAt = calls.findIndex((c) => c.startsWith("hrDocument."));
    expect(lockAt).toBeGreaterThan(calls.indexOf("$transaction"));
    expect(lockAt).toBeGreaterThan(-1);
    expect(countAt).toBeGreaterThan(lockAt);
    expect(raw[0].sql).toMatch(/^SELECT id FROM `HrDocumentType` WHERE id = \? FOR UPDATE$/);
    expect(raw[0].values).toEqual(["t-pan"]);
  });
});

describe("setHrDocumentTypeArchived and lockHrDocumentTypeForUpload", () => {
  it("archive and restore are audited with the type id only; an archived type is refused by lockHrDocumentTypeForUpload", async () => {
    expect((await refusedWith(run(() => svc.setHrDocumentTypeArchived(HR(), "t-degree", { archived: true })))).code).toBe("HR_CONFIG_FORBIDDEN");
    gate.docsOn = false;
    expect((await refusedWith(run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: true })))).code).toBe("HRMS_MODULE_OFF");
    gate.docsOn = true;
    expect((await refusedWith(run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-nope", { archived: true })))).code).toBe("HR_DOCUMENT_TYPE_NOT_FOUND");
    await expect(run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: "true" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: true, name: "x" }))).rejects.toMatchObject({
      name: "ZodError"
    });

    // Before: lockHrDocumentTypeForUpload hands back the row, under a share lock.
    raw.length = 0;
    const row = await run(() => svc.lockHrDocumentTypeForUpload(client as never, "t-degree"));
    expect(row).toMatchObject({ id: "t-degree", name: "Test degree", category: "EDUCATION", sensitive: false, archivedAt: null });
    // A share lock, spelled LOCK IN SHARE MODE: MariaDB 10.4 (the dev box) has no FOR SHARE, and MySQL 8 accepts both.
    expect(raw[0].sql).toMatch(/^SELECT id FROM `HrDocumentType` WHERE id = \? LOCK IN SHARE MODE$/);

    const archived = await run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: true }));
    expect(archived.archived).toBe(true);
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.document_type_archived", entity: "HrDocumentType", entityId: "t-degree", actorId: "hana" });
    expect(world.auditLog.at(-1)!.metadata).toEqual({ typeId: "t-degree" });

    for (const id of ["t-degree", "t-nope"]) {
      const e = await refusedWith(run(() => svc.lockHrDocumentTypeForUpload(client as never, id)));
      expect(e.statusCode).toBe(422);
      expect(e.code).toBe("HR_DOCUMENT_TYPE_UNAVAILABLE");
      expect(e.message).toBe("This document type isn't available for uploads.");
    }

    // Archiving again changes nothing and writes no second row.
    const audits = world.auditLog.length;
    await run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: true }));
    expect(world.auditLog).toHaveLength(audits);

    const restored = await run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: false }));
    expect(restored.archived).toBe(false);
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.document_type_restored", entityId: "t-degree" });
    expect(world.auditLog.at(-1)!.metadata).toEqual({ typeId: "t-degree" });
    expect(await run(() => svc.lockHrDocumentTypeForUpload(client as never, "t-degree"))).toMatchObject({ id: "t-degree" });
    // Archive locks the row FOR UPDATE inside the transaction.
    expect(raw.some((r) => /FROM `HrDocumentType` WHERE id = \? FOR UPDATE$/.test(r.sql))).toBe(true);
  });

  it("archiving or restoring a POLICY_ACK type is 422 HR_DOCUMENT_TYPE_POLICY_ACK, as on edit, and writes nothing", async () => {
    addType("t-policy-archive", { name: "Test policy archive", category: "POLICY_ACK", sortOrder: 70 });
    const audits = world.auditLog.length;
    for (const archived of [true, false]) {
      const e = await refusedWith(run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-policy-archive", { archived })));
      expect(e.statusCode).toBe(422);
      expect(e.code).toBe("HR_DOCUMENT_TYPE_POLICY_ACK");
    }
    expect(world.hrDocumentType.find((t) => t.id === "t-policy-archive")!.archivedAt).toBeNull();
    expect(world.auditLog).toHaveLength(audits);
  });

  it("an unknown key in the archive body or the list query is refused with a fixed message that never names the key", async () => {
    const { HR_UNKNOWN_KEY_MESSAGE } = await import("@timesheet/shared");
    const messages = async (p: Promise<unknown>) => {
      const error = (await p.then(
        () => null,
        (e: unknown) => e
      )) as { name?: string; issues?: Array<{ message: string }> } | null;
      expect(error?.name).toBe("ZodError");
      return (error?.issues ?? []).map((i) => i.message);
    };
    const archive = await messages(run(() => svc.setHrDocumentTypeArchived(HR_ADMIN(), "t-degree", { archived: true, secretKeyName: "x" })));
    const list = await messages(run(() => svc.listHrDocumentTypes(HR_ADMIN(), { includeArchived: "true", secretKeyName: "x" })));
    for (const m of [archive, list]) {
      expect(m).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
      expect(JSON.stringify(m)).not.toContain("secretKeyName");
    }
  });

  it("audit metadata for type changes carries the type id and changed field NAMES only", async () => {
    const before = world.auditLog.length;
    await run(() =>
      svc.updateHrDocumentType(
        HR_ADMIN(),
        "t-medical",
        inputOf("t-medical", { name: "Test secret diagnosis", description: "Invented detail", retentionYearsAfterExit: 10 })
      )
    );
    expect(world.auditLog).toHaveLength(before + 1);
    const row = world.auditLog.at(-1)!;
    expect(row).toMatchObject({ action: "hr.document_type_updated", entity: "HrDocumentType", entityId: "t-medical", actorId: "hana" });
    // 3b D14: a retention period is a compliance decision with no PII in it, so its values are audited too.
    expect(row.metadata).toEqual({ typeId: "t-medical", fields: ["description", "name", "retentionYearsAfterExit"], retention: { from: 8, to: 10 } });
    const text = JSON.stringify(world.auditLog);
    for (const leaked of ["secret diagnosis", "Invented detail", "MEDICAL", "Test medical certificate"]) expect(text).not.toContain(leaked);

    // Nothing changed: no write, no audit row.
    await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-medical", inputOf("t-medical")));
    expect(world.auditLog).toHaveLength(before + 1);
  });

  it("a retention change audits retention { from, to }; other changes keep field names only", async () => {
    const before = world.auditLog.length;
    await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-degree", inputOf("t-degree", { retentionYearsAfterExit: 3 })));
    // Another edit that leaves the retention alone: field names only, no retention key at all.
    await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-degree", inputOf("t-degree", { description: "Invented note", uploadNotice: "Invented notice" })));
    // Back to the default, together with a name change.
    await run(() => svc.updateHrDocumentType(HR_ADMIN(), "t-degree", inputOf("t-degree", { name: "Test degree renamed", retentionYearsAfterExit: 8 })));
    const rows = world.auditLog.slice(before);
    expect(rows.map((r) => r.action)).toEqual(["hr.document_type_updated", "hr.document_type_updated", "hr.document_type_updated"]);
    expect(rows.map((r) => r.metadata)).toEqual([
      { typeId: "t-degree", fields: ["retentionYearsAfterExit"], retention: { from: 8, to: 3 } },
      { typeId: "t-degree", fields: ["description", "uploadNotice"] },
      { typeId: "t-degree", fields: ["name", "retentionYearsAfterExit"], retention: { from: 3, to: 8 } }
    ]);
    const text = JSON.stringify(rows);
    for (const leaked of ["Invented note", "Invented notice", "Test degree renamed"]) expect(text).not.toContain(leaked);
    expect(world.hrDocumentType.find((t) => t.id === "t-degree")!.retentionYearsAfterExit).toBe(8);
  });
});
