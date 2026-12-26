/**
 * HRMS phase 3a (plan 3a Task 5; D3, D4, D7, D8, D11, D13, D14, D15): services/hr-documents/
 * document.service.ts against the in-memory tenant of tests/helpers/hr-change-world.ts, through the
 * REAL tenant context (runInTenant) and the REAL encrypted store (a temp directory, the throwaway
 * HR_DATA_KEYS ring of vitest.config.ts). The HRMS gate and status are mocked with mutable switches,
 * and the virus scanner is mocked to pass (and to refuse in one test).
 *
 * Invented people, types and files only: a minimal `%PDF-1.4` body carrying TS-PLAINTEXT-MARKER, and
 * the original name `PAN_ABCDE1234F.pdf`, which must never appear anywhere (Review Focus 1).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true, quotaMb: 100 }));
const scan = vi.hoisted(() => ({ refuse: false, labels: [] as string[] }));

// Storage phase B: the workspace storage meter lives in the control plane (storage-quota.test.ts covers it);
// these tests are about the write path, so every hold is granted.
vi.mock("../../src/services/storage-quota.service.js", () => ({
  holdWorkspaceStorage: vi.fn(async () => ({ settle: async () => undefined, release: async () => undefined })),
  recordWorkspaceStorage: vi.fn(async () => undefined),
  isStorageLimitReached: () => false
}));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn && gate.docsOn, onboarding: false, offboarding: false, payroll: false },
    // 3b D12: the plan's quota (the upload refuses everything at 0).
    documentStorageMb: gate.quotaMb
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

vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/virus-scan.service.js")>();
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...actual,
    assertUploadIsClean: vi.fn(async (_buffer: Buffer, label: string) => {
      scan.labels.push(label);
      if (scan.refuse) throw new Err(422, "This file was flagged by the virus scanner.", { code: "UPLOAD_INFECTED" });
      return { scanned: true, clean: true };
    })
  };
});

/** Every Buffer the real store's readHrDocumentFile handed the service, so a test can look at it afterwards. */
const reads = vi.hoisted(() => ({ buffers: [] as Buffer[] }));
/** Gap fix D1: a file write that fails (a full disk), to prove the reservation is released. */
const writes = vi.hoisted(() => ({ fail: false }));

vi.mock("../../src/services/hr-documents/document-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hr-documents/document-store.js")>();
  return {
    ...actual,
    readHrDocumentFile: vi.fn(async (...args: Parameters<typeof actual.readHrDocumentFile>) => {
      const bytes = await actual.readHrDocumentFile(...args);
      reads.buffers.push(bytes);
      return bytes;
    }),
    writeHrDocumentFile: vi.fn(async (...args: Parameters<typeof actual.writeHrDocumentFile>) => {
      if (writes.fail) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return actual.writeHrDocumentFile(...args);
    })
  };
});

/** Every decided notice the service queued (Task 6): (subjectUserId, documentId, outcome) only. */
const notices = vi.hoisted(() => ({ sent: [] as Array<[string, string, string]>, fail: false }));

vi.mock("../../src/services/hr-documents/document-notices.js", () => ({
  noticeHrDocumentDecided: vi.fn(async (subjectUserId: string, documentId: string, outcome: string) => {
    notices.sent.push([subjectUserId, documentId, outcome]);
    if (notices.fail) throw new Error("notice failed");
  })
}));

const svc = await import("../../src/services/hr-documents/document.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const MARKER = "TS-PLAINTEXT-MARKER";
const ORIGINAL_NAME = "PAN_ABCDE1234F.pdf";
const T_PAN = "a1000000-0000-4000-8000-000000000001";
const T_DEGREE = "a1000000-0000-4000-8000-000000000002";
const T_MEDICAL = "a1000000-0000-4000-8000-000000000003";
const T_AADHAAR = "a1000000-0000-4000-8000-000000000004";
const T_PASSPORT = "a1000000-0000-4000-8000-000000000005";
const T_HR_ONLY = "a1000000-0000-4000-8000-000000000006";
const T_ON_FILE = "a1000000-0000-4000-8000-000000000007";

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let storeDir: string;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const EMPLOYEE = () => actor("asha", permissionsOf("EMPLOYEE"));
const OTHER = () => actor("eve", permissionsOf("EMPLOYEE"));
const HR = () => actor("hal", permissionsOf("HR"));
const HR_NO_SENS = () => actor("hugo", ["hr:view", "hr:manage"]);
const HR_VIEW_ONLY = () => actor("hope", ["hr:view"]);
const HR_ADMIN = () => actor("hana", permissionsOf("HR_ADMIN"));
const ADMIN = () => actor("adam", permissionsOf("ADMIN"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const today = () => todayKeyFor(new Date(), null, serverTimezone);

const pdf = (tag = "one") => Buffer.from(`%PDF-1.4\n% ${MARKER} ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const upload = (fields: Record<string, unknown>, buffer = pdf(), originalName = ORIGINAL_NAME) => ({ buffer, originalName, fields });

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function addType(id: string, name: string, over: Record<string, unknown> = {}) {
  world.hrDocumentType.push({
    id,
    code: null,
    name,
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
  });
}

/** A metadata-only row (no file): for the list, queue and refusal tests that never open bytes. */
function addDoc(over: Record<string, unknown> = {}) {
  const id = randomUUID();
  world.hrDocument.push({
    id,
    userId: "asha",
    preJoinerId: null,
    typeId: T_DEGREE,
    fileName: `doc-${world.hrDocument.length + 1}.pdf`,
    mime: "application/pdf",
    sizeBytes: 10,
    sha256: "0".repeat(64),
    // A key that does not match this org and id: any path that touched the store would 500, not 404.
    storageKey: "not-a-real-key",
    dataKeyEnc: "not-a-real-wrapped-key",
    status: "PENDING",
    rejectReason: null,
    expiresOn: null,
    label: null,
    proposedFor: null,
    uploadedById: "asha",
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, world.hrDocument.length)),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...over
  });
  return id;
}

async function storedFiles(): Promise<string[]> {
  const dir = path.join(storeDir, ORG);
  if (!fs.existsSync(dir)) return [];
  return fsp.readdir(dir);
}

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-doc-service-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(async () => {
  gate.coreOn = true;
  gate.docsOn = true;
  gate.quotaMb = 100;
  writes.fail = false;
  scan.refuse = false;
  scan.labels = [];
  notices.sent = [];
  notices.fail = false;
  await fsp.rm(path.join(storeDir, ORG), { recursive: true, force: true });
  world = emptyHrWorld();
  seedHrRoles(world);
  ({ client, calls } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hugo", role: "HR", name: "Hugo Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  addType(T_PAN, "PAN card", { category: "IDENTITY", sensitive: true, sortOrder: 10 });
  addType(T_DEGREE, "Degree certificate", { category: "EDUCATION", sortOrder: 20 });
  addType(T_MEDICAL, "Test fitness certificate", { category: "MEDICAL", sensitive: true, sortOrder: 30 });
  addType(T_AADHAAR, "Aadhaar (masked)", { category: "IDENTITY", sensitive: true, maskedCopyOnly: true, sortOrder: 40 });
  addType(T_PASSPORT, "Test passport", { category: "IDENTITY", hasExpiry: true, sortOrder: 50 });
  addType(T_HR_ONLY, "Offer letter", { category: "EMPLOYMENT", employeeCanUpload: false, sortOrder: 60 });
  addType(T_ON_FILE, "Test photo", { category: "OTHER", requiresVerification: false, sortOrder: 70 });
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("uploadHrDocument", () => {
  it("an employee uploads a PAN card to their own record: PENDING, generated fileName, uploader = self, audit { subjectUserId, documentId } only", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PAN })));
    expect(view).toMatchObject({
      userId: "asha",
      type: { id: T_PAN, name: "PAN card", category: "IDENTITY", restricted: true, maskedCopyOnly: false },
      status: "PENDING",
      fileName: `pan-card-${today()}.pdf`,
      mime: "application/pdf",
      sizeBytes: pdf().length,
      expiresOn: null,
      uploadedBy: { id: "asha", name: "Asha Test", avatarUrl: null },
      decidedAt: null,
      decidedBy: null,
      rejectReason: null,
      deleted: false,
      purgePending: false,
      locked: false
    });
    // Round 3: the owner never deletes and never sees the history; while the document is not rejected they ask HR for a change.
    expect(view.can).toEqual({
      download: true,
      verify: false,
      reject: false,
      delete: false,
      requestPurge: false,
      newVersion: false,
      history: false,
      restoreVersion: false,
      undelete: false,
      requestReplace: true,
      requestRemoval: true
    });
    expect([view.version, view.isCurrent, view.originalSizeBytes]).toEqual([1, true, pdf().length]);
    expect(Object.keys(view)).not.toContain("sha256");
    expect(Object.keys(view)).not.toContain("storageKey");
    expect(Object.keys(view)).not.toContain("dataKeyEnc");

    const row = world.hrDocument.find((d) => d.id === view.id)!;
    expect(row).toMatchObject({ userId: "asha", typeId: T_PAN, uploadedById: "asha", status: "PENDING", storageKey: `${ORG}/${view.id}.bin` });
    expect(row.dataKeyEnc).toEqual(expect.any(String));
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await storedFiles()).toEqual([`${view.id}.bin`]);

    const audits = world.auditLog.filter((a) => a.action.startsWith("hr.document_"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "hr.document_uploaded", entity: "HrDocument", entityId: view.id, actorId: "asha" });
    expect(audits[0].metadata).toEqual({ subjectUserId: "asha", documentId: view.id });
    // The fixed scan label, never the real name (D3).
    expect(scan.labels).toEqual(["HR document"]);
  });

  it("the original file name (PAN_ABCDE1234F.pdf) appears nowhere: not in the row, the view, the audit row or any console line (Review Focus 1)", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PAN })));
    // A refused upload too (its error must not quote the name either).
    const refused = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PAN }, Buffer.from("not a document"), "PAN_ABCDE1234F.exe"))));
    const everything = JSON.stringify({ view, world, logged, refused: refused.message, scan: scan.labels });
    for (const leak of ["PAN_ABCDE1234F", "ABCDE1234F", ORIGINAL_NAME]) expect(everything).not.toContain(leak);
    expect(JSON.stringify(world)).not.toContain(MARKER);
  });

  it("an employee cannot upload to a type without employeeCanUpload, nor to someone else's record", async () => {
    const hrOnly = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_HR_ONLY }))));
    expect(hrOnly.statusCode).toBe(403);
    expect(hrOnly.code).toBe("HR_DOCUMENT_FORBIDDEN");
    for (const via of ["self", "hr"] as const) {
      const other = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "eve", via, upload({ typeId: T_DEGREE }))));
      expect([other.statusCode, other.code]).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    }
    // Via hr, the owner has no shortcut (no hr:view): their own record is the same 404.
    const ownViaHr = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "hr", upload({ typeId: T_DEGREE }))));
    expect([ownViaHr.statusCode, ownViaHr.code]).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    // ADMIN holds no hr:* key.
    const admin = await refusedWith(run(() => svc.uploadHrDocument(ADMIN(), "asha", "hr", upload({ typeId: T_DEGREE }))));
    expect([admin.statusCode, admin.code]).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    expect(world.hrDocument).toHaveLength(0);
    expect(await storedFiles()).toEqual([]);
  });

  it("HR uploads for another person; a restricted type needs hr:documents:sensitive (403 HR_DOCUMENT_RESTRICTED)", async () => {
    const viewOnly = await refusedWith(run(() => svc.uploadHrDocument(HR_VIEW_ONLY(), "asha", "hr", upload({ typeId: T_DEGREE }))));
    expect([viewOnly.statusCode, viewOnly.code, viewOnly.message]).toEqual([403, "HR_DOCUMENT_FORBIDDEN", "You can't upload documents for this person."]);
    for (const typeId of [T_PAN, T_MEDICAL]) {
      const e = await refusedWith(run(() => svc.uploadHrDocument(HR_NO_SENS(), "asha", "hr", upload({ typeId }))));
      expect([e.statusCode, e.code]).toEqual([403, "HR_DOCUMENT_RESTRICTED"]);
    }
    expect(await storedFiles()).toEqual([]);

    const ordinary = await run(() => svc.uploadHrDocument(HR_NO_SENS(), "asha", "hr", upload({ typeId: T_DEGREE })));
    expect(ordinary).toMatchObject({ userId: "asha", status: "PENDING", uploadedBy: { id: "hugo" } });
    // HR may upload a type employees cannot (employeeCanUpload is a self-route rule).
    const pan = await run(() => svc.uploadHrDocument(HR(), "ASHA ", "hr", upload({ typeId: T_HR_ONLY })));
    // The canonical subject id, never the caller's spelling (1b B1).
    expect(world.hrDocument.find((d) => d.id === pan.id)).toMatchObject({ userId: "asha", uploadedById: "hal" });
    expect(world.auditLog.at(-1)!.metadata).toEqual({ subjectUserId: "asha", documentId: pan.id });
  });

  it("HR cannot file a document onto their OWN record through the HR route (D7: hr:manage uploads for others), nothing is written", async () => {
    const before = world.hrDocument.length;
    for (const typeId of [T_HR_ONLY, T_ON_FILE, T_DEGREE]) {
      const e = await refusedWith(run(() => svc.uploadHrDocument(HR(), "hal", "hr", upload({ typeId }))));
      expect([e.statusCode, e.code, e.message]).toEqual([403, "HR_DOCUMENT_FORBIDDEN", "You can't upload documents for this person."]);
    }
    expect(world.hrDocument).toHaveLength(before);
    expect(await storedFiles()).toEqual([]);
  });

  it("a maskedCopyOnly type without the confirmation is 422 HR_DOCUMENT_MASK_CONFIRM, and nothing is written (Review Focus 2)", async () => {
    const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_AADHAAR }))));
    expect([e.statusCode, e.code, e.message]).toEqual([422, "HR_DOCUMENT_MASK_CONFIRM", "Confirm this is a masked copy that shows only the last 4 digits."]);
    expect(world.hrDocument).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
    expect(await storedFiles()).toEqual([]);
    expect(scan.labels).toEqual([]);
    const ok = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_AADHAAR, maskedCopyConfirmed: "true" })));
    expect(ok.type).toMatchObject({ maskedCopyOnly: true, restricted: true });
  });

  it("hasExpiry requires expiresOn and other types refuse it", async () => {
    const missing = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PASSPORT }))));
    expect([missing.statusCode, missing.code, missing.message]).toEqual([422, "HR_DOCUMENT_EXPIRY_REQUIRED", "Enter the date this document expires."]);
    const unused = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE, expiresOn: "2030-01-31" }))));
    expect([unused.statusCode, unused.code, unused.message]).toEqual([422, "HR_DOCUMENT_EXPIRY_NOT_USED", "This document type has no expiry date."]);
    expect(await storedFiles()).toEqual([]);
    const ok = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PASSPORT, expiresOn: "2030-01-31" })));
    expect(ok.expiresOn).toBe("2030-01-31");
    // A malformed field set is the shared schema's refusal (fixed text), before anything else.
    await expect(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PASSPORT, expiresOn: "31/01/2030" })))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE, fileName: ORIGINAL_NAME })))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("a type requiresVerification false is stored NOT_REQUIRED (\"On file\")", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE })));
    expect(view.status).toBe("NOT_REQUIRED");
  });

  it("an archived or unknown type is 422 HR_DOCUMENT_TYPE_UNAVAILABLE before anything is written", async () => {
    world.hrDocumentType.find((t) => t.id === T_DEGREE)!.archivedAt = new Date();
    for (const typeId of [T_DEGREE, randomUUID()]) {
      const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId }))));
      expect([e.statusCode, e.code]).toEqual([422, "HR_DOCUMENT_TYPE_UNAVAILABLE"]);
    }
    expect(await storedFiles()).toEqual([]);
  });

  it("documents off: upload is 403 HRMS_MODULE_OFF and no file is written; list and download still work (Review Focus 3)", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    gate.docsOn = false;
    const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, pdf("two")))));
    expect([e.statusCode, e.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(await storedFiles()).toEqual([`${view.id}.bin`]);
    const hrList = await run(() => svc.listHrDocuments(HR(), "asha", "hr", {}));
    expect(hrList.map((d) => d.id)).toEqual([view.id]);
    // Verify and purge are module-gated; download and delete are not (D11).
    expect(hrList[0].can).toMatchObject({ download: true, verify: false, reject: false, delete: true, requestPurge: false });
    const own = await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}));
    expect(own.map((d) => d.id)).toEqual([view.id]);
    expect((await run(() => svc.listHrDocumentQueue(HR(), {}))).items.map((d) => d.id)).toEqual([view.id]);
    const file = await run(() => svc.downloadHrDocument(EMPLOYEE(), view.id));
    expect(file.bytes.equals(pdf())).toBe(true);
  });

  it("a second document of a type that allows one is 409 HR_DOCUMENT_TYPE_ON_FILE, the same file or not; a deleted one frees the place, a rejected one does not (R1)", async () => {
    await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    for (const file of [pdf(), pdf("another")]) {
      const e = await refusedWith(run(() => svc.uploadHrDocument(HR(), "asha", "hr", upload({ typeId: T_DEGREE }, file))));
      expect([e.statusCode, e.code, e.message]).toEqual([409, "HR_DOCUMENT_TYPE_ON_FILE", "This person already has a document of this type. Upload a new version of it instead."]);
    }
    expect(await storedFiles()).toHaveLength(1);
    // Another type, or another person, is not affected.
    await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE })));
    await run(() => svc.uploadHrDocument(OTHER(), "eve", "self", upload({ typeId: T_DEGREE })));
    // A deleted (or purged) copy no longer blocks it.
    const first = world.hrDocument.find((d) => d.userId === "asha" && d.typeId === T_DEGREE)!;
    first.deletedAt = new Date();
    await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    expect(world.hrDocument).toHaveLength(4);
    // A REJECTED copy counts: after a rejection the way forward is a new version of it, even with the same file.
    const second = world.hrDocument.find((d) => d.userId === "asha" && d.typeId === T_DEGREE && d.deletedAt === null)!;
    second.status = "REJECTED";
    expect((await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }))))).code).toBe("HR_DOCUMENT_TYPE_ON_FILE");
    expect(world.hrDocument).toHaveLength(4);
    await run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), second.id as string, upload({})));
    expect(world.hrDocument).toHaveLength(5);
  });

  it("a type that allows several: each needs its own label, unique whatever its case; the same file is still 409 HR_DOCUMENT_DUPLICATE (R2)", async () => {
    world.hrDocumentType.find((t) => t.id === T_DEGREE)!.allowSeveral = true;
    const up = (label: string | undefined, file: Buffer) => run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE, ...(label === undefined ? {} : { label }) }, file)));
    const none = await refusedWith(up(undefined, pdf("b")));
    expect([none.statusCode, none.code]).toEqual([422, "HR_DOCUMENT_LABEL_REQUIRED"]);
    const bachelors = await up("  Test bachelors  ", pdf("b"));
    expect(bachelors.label).toBe("Test bachelors");
    const masters = await up("Test masters", pdf("m"));
    const taken = await refusedWith(up("test BACHELORS", pdf("c")));
    expect([taken.statusCode, taken.code]).toEqual([409, "HR_DOCUMENT_LABEL_TAKEN"]);
    expect((await refusedWith(up("Test copy", pdf("b")))).code).toBe("HR_DOCUMENT_DUPLICATE");
    expect(await storedFiles()).toHaveLength(2);
    // Another person may use the same label.
    await run(() => svc.uploadHrDocument(OTHER(), "eve", "self", upload({ typeId: T_DEGREE, label: "Test bachelors" })));
    // Switching it off later deletes nothing and refuses the next.
    world.hrDocumentType.find((t) => t.id === T_DEGREE)!.allowSeveral = false;
    expect((await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}))).map((d) => d.label).sort()).toEqual(["Test bachelors", "Test masters"]);
    expect((await refusedWith(up(undefined, pdf("d")))).code).toBe("HR_DOCUMENT_TYPE_ON_FILE");
    // No label in an audit row or a log line.
    expect(JSON.stringify(world.auditLog) + logged.join("\n")).not.toMatch(/bachelors|masters/i);
    // A new version keeps the label and may not bring one.
    const bring = await refusedWith(run(() => svc.uploadHrDocumentVersion(HR(), masters.id, upload({ label: "Other" }, pdf("m2")))));
    expect([bring.statusCode, bring.code]).toEqual([422, "HR_DOCUMENT_LABEL_NOT_USED"]);
    expect((await run(() => svc.uploadHrDocumentVersion(HR(), masters.id, upload({}, pdf("m2"))))).label).toBe("Test masters");
  });

  it("a label on a type that allows one is 422 HR_DOCUMENT_LABEL_NOT_USED, and nothing is written", async () => {
    const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE, label: "Test bachelors" }))));
    expect([e.statusCode, e.code]).toEqual([422, "HR_DOCUMENT_LABEL_NOT_USED"]);
    expect(await storedFiles()).toEqual([]);
  });

  it("a scanner refusal writes nothing", async () => {
    scan.refuse = true;
    const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }))));
    expect(e.code).toBe("UPLOAD_INFECTED");
    expect(world.hrDocument).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
    expect(await storedFiles()).toEqual([]);
  });

  it("a file that is not a PDF, PNG, JPEG or WebP is refused before the scan and before any write", async () => {
    const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, Buffer.from("<html></html>"), "x.pdf"))));
    expect(e.code).toBe("HR_DOCUMENT_UNSUPPORTED");
    expect(scan.labels).toEqual([]);
    expect(await storedFiles()).toEqual([]);
  });

  it("a failed insert removes the written file, and the log carries the document id and an error code only", async () => {
    const create = client.hrDocument.create;
    client.hrDocument.create = vi.fn(async () => {
      throw Object.assign(new Error(`insert failed for ${ORIGINAL_NAME}`), { code: "P2000" });
    });
    await expect(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })))).rejects.toMatchObject({ code: "P2000" });
    client.hrDocument.create = create;
    expect(await storedFiles()).toEqual([]);
    expect(world.hrDocument).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
  });

  it("a lost lock wait in the upload transaction is 409 HR_REQUEST_BUSY and the file is removed", async () => {
    const create = client.hrDocument.create;
    client.hrDocument.create = vi.fn(async () => {
      throw Object.assign(new Error("Lock wait timeout exceeded"), { errno: 1205 });
    });
    const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }))));
    client.hrDocument.create = create;
    expect([e.statusCode, e.code]).toEqual([409, "HR_REQUEST_BUSY"]);
    expect(await storedFiles()).toEqual([]);
  });

  describe("the uploader's view after the commit: a committed upload is never turned into a 500 or a 404", () => {
    const NO_ACTIONS = {
      download: false,
      verify: false,
      reject: false,
      delete: false,
      requestPurge: false,
      newVersion: false,
      history: false,
      restoreVersion: false,
      undelete: false,
      requestReplace: false,
      requestRemoval: false
    };

    it("a failure while building the view returns a minimal view of the stored row; the log carries the id and a code only", async () => {
      const findMany = client.user.findMany;
      client.user.findMany = vi.fn(async () => {
        throw Object.assign(new Error(`names failed for ${ORIGINAL_NAME}`), { code: "P1001" });
      });
      const view = await run(() => svc.uploadHrDocument(HR_NO_SENS(), "asha", "hr", upload({ typeId: T_DEGREE })));
      client.user.findMany = findMany;
      const row = world.hrDocument.find((d) => d.id === view.id)!;
      expect(row).toBeDefined();
      expect(await storedFiles()).toEqual([`${view.id}.bin`]);
      expect(world.auditLog.filter((a) => a.action === "hr.document_uploaded")).toHaveLength(1);
      expect(view).toMatchObject({
        id: row.id,
        userId: "asha",
        type: { id: T_DEGREE, name: "Degree certificate", category: "EDUCATION", restricted: false, maskedCopyOnly: false },
        status: "PENDING",
        fileName: row.fileName,
        uploadedBy: null,
        decidedBy: null,
        rejectReason: null,
        deleted: false,
        purgePending: false,
        locked: false
      });
      // Actions are re-derived on the next list; the fallback offers none.
      expect(view.can).toEqual(NO_ACTIONS);
      for (const k of ["sha256", "storageKey", "dataKeyEnc"]) expect(Object.keys(view)).not.toContain(k);
      const lines = logged.filter((l) => l.includes(view.id));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("P1001");
      expect(logged.join("\n")).not.toContain("names failed");
      expect(logged.join("\n")).not.toContain(ORIGINAL_NAME);
    });

    it("a type raised to MEDICAL right after the commit (the view would now be hidden from this uploader) still returns the view of what they stored", async () => {
      const findMany = client.hrDocumentType.findMany;
      // The type edit was waiting on the upload's share lock; it commits right after the upload does.
      client.hrDocumentType.findMany = vi.fn(async (args: unknown) => {
        Object.assign(world.hrDocumentType.find((t) => t.id === T_DEGREE)!, { category: "MEDICAL", sensitive: true });
        return findMany(args);
      });
      const view = await run(() => svc.uploadHrDocument(HR_NO_SENS(), "asha", "hr", upload({ typeId: T_DEGREE })));
      client.hrDocumentType.findMany = findMany;
      expect(world.hrDocument.map((d) => d.id)).toEqual([view.id]);
      // The type as it was under the upload's lock, never as it is now.
      expect(view.type).toMatchObject({ id: T_DEGREE, category: "EDUCATION", restricted: false });
      expect(view.can).toEqual(NO_ACTIONS);
      expect(JSON.stringify(view)).not.toContain("MEDICAL");
      expect(logged.filter((l) => l.includes(view.id))).toHaveLength(1);
      // The next list, under the type as it is now, hides it (D7).
      expect(await run(() => svc.listHrDocuments(HR_NO_SENS(), "asha", "hr", {}))).toEqual([]);
    });
  });

  it("the type is share-locked FIRST in the upload transaction, then the subject's User row FOR UPDATE, then the duplicate check and the insert (D14)", async () => {
    const { raw } = (() => {
      const w = hrWorldClient(world);
      client = w.client;
      calls = w.calls;
      return w;
    })();
    await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    // Gap fix D1: the storage reservation's meter lock is its OWN earlier transaction, before the file is written; the
    // storing transaction's order below is unchanged by it.
    const meterAt = raw.findIndex((r) => r.sql.includes("`HrStorageMeter`"));
    expect(meterAt).toBe(0);
    expect(raw[meterAt].sql).toMatch(/FOR UPDATE$/);
    const storing = raw.filter((r) => !r.sql.includes("`HrStorageMeter`"));
    expect(storing).toHaveLength(2);
    expect(storing[0].sql).toMatch(/^SELECT id FROM `HrDocumentType` WHERE id = \? LOCK IN SHARE MODE$/);
    expect(storing[0].values).toEqual([T_DEGREE]);
    // The owner's own upload: the subject alone (the actor is the subject).
    expect(storing[1].sql).toMatch(/^SELECT id FROM `User` WHERE id = \? FOR UPDATE$/);
    expect(storing[1].values).toEqual(["asha"]);
    expect(calls.filter((c) => c === "$transaction")).toHaveLength(2);
    const txAt = calls.lastIndexOf("$transaction");
    expect(calls.indexOf("hrStorageReservation.create")).toBeLessThan(txAt);
    const typeLockAt = calls.indexOf("$queryRaw", txAt);
    const userLockAt = calls.indexOf("$queryRaw", typeLockAt + 1);
    expect(typeLockAt).toBeGreaterThan(txAt);
    expect(userLockAt).toBeGreaterThan(typeLockAt);
    // The in-transaction duplicate check runs under the subject lock, before the insert.
    const dupCheckAt = calls.indexOf("hrDocument.findFirst", userLockAt);
    expect(dupCheckAt).toBeGreaterThan(userLockAt);
    expect(calls.indexOf("hrDocument.create")).toBeGreaterThan(dupCheckAt);
    // The reservation is deleted inside the storing transaction, and nothing is left reserved.
    expect(calls.indexOf("hrStorageReservation.deleteMany", txAt)).toBeGreaterThan(userLockAt);
    expect(world.hrStorageReservation).toEqual([]);
  });

  it("HR's upload for someone else locks the subject's and the uploader's User rows together, ascending, in one statement (the D10/D12 order)", async () => {
    const { raw } = (() => {
      const w = hrWorldClient(world);
      client = w.client;
      calls = w.calls;
      return w;
    })();
    await run(() => svc.uploadHrDocument(HR(), "asha", "hr", upload({ typeId: T_DEGREE })));
    // The storing transaction's statements (gap fix D1's meter lock is its own earlier transaction).
    const storing = raw.filter((r) => !r.sql.includes("`HrStorageMeter`"));
    expect(storing).toHaveLength(2);
    expect(storing[0].sql).toMatch(/LOCK IN SHARE MODE$/);
    expect(storing[1].sql).toMatch(/^SELECT id FROM `User` WHERE id IN \(\?(, \?)*\) ORDER BY id FOR UPDATE$/);
    expect(storing[1].values).toEqual(["asha", "hal"]);
  });

  describe("a type edited between the early check and the lock: the locked row is re-checked in full (carry-over A)", () => {
    /** Applies `edit` to the type row at the moment the upload takes its share lock (an edit that committed in between). */
    function editAtLock(typeId: string, edit: Record<string, unknown>) {
      const original = client.$queryRaw;
      client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join("?").includes("LOCK IN SHARE MODE")) Object.assign(world.hrDocumentType.find((t) => t.id === typeId)!, edit);
        return original(strings, ...values);
      };
    }

    const cases: Array<[string, () => ReturnType<typeof actor>, "self" | "hr", string, Record<string, unknown>, Record<string, unknown>, string]> = [
      ["raised to sensitive (via hr, no documents key)", HR_NO_SENS, "hr", T_DEGREE, {}, { sensitive: true }, "HR_DOCUMENT_RESTRICTED"],
      ["raised to MEDICAL (via hr, no documents key)", HR_NO_SENS, "hr", T_DEGREE, {}, { category: "MEDICAL", sensitive: true }, "HR_DOCUMENT_RESTRICTED"],
      ["employees no longer upload it (via self)", EMPLOYEE, "self", T_DEGREE, {}, { employeeCanUpload: false }, "HR_DOCUMENT_FORBIDDEN"],
      ["now has an expiry", EMPLOYEE, "self", T_DEGREE, {}, { hasExpiry: true }, "HR_DOCUMENT_EXPIRY_REQUIRED"],
      ["no longer has an expiry", EMPLOYEE, "self", T_PASSPORT, { expiresOn: "2030-01-31" }, { hasExpiry: false }, "HR_DOCUMENT_EXPIRY_NOT_USED"],
      ["now masked-copy only", EMPLOYEE, "self", T_DEGREE, {}, { maskedCopyOnly: true }, "HR_DOCUMENT_MASK_CONFIRM"],
      ["now allows several", EMPLOYEE, "self", T_DEGREE, {}, { allowSeveral: true }, "HR_DOCUMENT_LABEL_REQUIRED"],
      ["archived", EMPLOYEE, "self", T_DEGREE, {}, { archivedAt: new Date() }, "HR_DOCUMENT_TYPE_UNAVAILABLE"]
    ];
    for (const [label, who, via, typeId, extra, edit, code] of cases) {
      it(label, async () => {
        editAtLock(typeId, edit);
        const e = await refusedWith(run(() => svc.uploadHrDocument(who(), "asha", via, upload({ typeId, ...extra }))));
        expect(e.code).toBe(code);
        expect(world.hrDocument).toHaveLength(0);
        expect(world.auditLog).toHaveLength(0);
        // The file written before the transaction is removed again (D15).
        expect(await storedFiles()).toEqual([]);
      });
    }
  });

  describe("the workspace quota and the self-upload cap (3b Task 2: D12, D13)", () => {
    const MB = 1024 * 1024;

    it("an employee upload over the workspace quota writes no file and no row (HR_STORAGE_FULL) (Review Focus 4)", async () => {
      const kept = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
      const auditsBefore = world.auditLog.length;
      // A lowered override: the workspace is now over its quota (someone else's documents fill it).
      gate.quotaMb = 1;
      addDoc({ userId: "eve", uploadedById: "eve", sizeBytes: MB });
      const rowsBefore = world.hrDocument.length;
      const full = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE }, pdf("two")))));
      expect([full.statusCode, full.code]).toEqual([409, "HR_STORAGE_FULL"]);
      expect(full.message).toContain("A deleted document frees space only once it is deleted for good.");
      expect(world.hrDocument).toHaveLength(rowsBefore);
      expect(world.auditLog).toHaveLength(auditsBefore);
      expect(await storedFiles()).toEqual([`${kept.id}.bin`]);
      // A plan with no storage refuses every upload (fails closed).
      gate.quotaMb = 0;
      const none = await refusedWith(run(() => svc.uploadHrDocument(HR(), "asha", "hr", upload({ typeId: T_ON_FILE }, pdf("three")))));
      expect([none.statusCode, none.code]).toEqual([409, "HR_STORAGE_NONE"]);
      expect(await storedFiles()).toEqual([`${kept.id}.bin`]);
      // Everything on file still lists and downloads.
      expect((await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}))).map((d) => d.id)).toEqual([kept.id]);
      expect((await run(() => svc.downloadHrDocument(EMPLOYEE(), kept.id))).bytes.equals(pdf())).toBe(true);
    });

    it("an HR upload for a person ignores the person's self cap but not the workspace quota", async () => {
      gate.quotaMb = 10_000;
      // Asha's own uploads to her own record are at her cap.
      addDoc({ typeId: T_PAN, sizeBytes: 200 * MB - 10 });
      const capped = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }))));
      expect([capped.statusCode, capped.code]).toEqual([409, "HR_DOCUMENT_PERSON_CAP"]);
      expect(await storedFiles()).toEqual([]);
      // HR's upload to her record is not hers.
      const byHr = await run(() => svc.uploadHrDocument(HR(), "asha", "hr", upload({ typeId: T_DEGREE })));
      expect(world.hrDocument.find((d) => d.id === byHr.id)).toMatchObject({ userId: "asha", uploadedById: "hal" });
      // Her cap is still reached, and HR's upload did not count against it either way.
      expect((await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE }))))).code).toBe("HR_DOCUMENT_PERSON_CAP");
      // The workspace quota binds HR too.
      gate.quotaMb = 200;
      const full = await refusedWith(run(() => svc.uploadHrDocument(HR(), "asha", "hr", upload({ typeId: T_ON_FILE }, pdf("hr-two")))));
      expect([full.statusCode, full.code]).toEqual([409, "HR_STORAGE_FULL"]);
      expect(await storedFiles()).toEqual([`${byHr.id}.bin`]);
    });

    it("the in-transaction re-check runs after the subject lock and refuses when usage grew meanwhile", async () => {
      const w = hrWorldClient(world);
      client = w.client;
      calls = w.calls;
      // The ordering on a successful upload: the quota is read under the subject's lock, before the duplicate check.
      await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
      const storingAt = calls.lastIndexOf("$transaction");
      const userLockAt = calls.indexOf("$queryRaw", calls.indexOf("$queryRaw", storingAt) + 1);
      expect(w.raw.filter((r) => !r.sql.includes("`HrStorageMeter`"))[1].sql).toMatch(/FROM `User` .*FOR UPDATE$/);
      const quotaAt = calls.indexOf("hrDocument.aggregate", userLockAt);
      expect(quotaAt).toBeGreaterThan(userLockAt);
      expect(calls.indexOf("hrDocument.findFirst", userLockAt)).toBeGreaterThan(quotaAt);
      // An early read happened too, before the storing transaction: the reservation's (gap fix D1).
      expect(calls.indexOf("hrDocument.aggregate")).toBeLessThan(storingAt);
      const stored = await storedFiles();
      expect(stored).toHaveLength(1);

      // Another upload commits between this one's early check and its lock: the workspace is now full.
      gate.quotaMb = 1;
      const original = client.$queryRaw;
      client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const result = await original(strings, ...values);
        if (strings.join("?").includes("FROM `User`")) addDoc({ userId: "eve", uploadedById: "eve", sizeBytes: MB });
        return result;
      };
      const rowsBefore = world.hrDocument.length;
      const auditsBefore = world.auditLog.length;
      const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE }, pdf("raced")))));
      client.$queryRaw = original;
      expect([e.statusCode, e.code]).toEqual([409, "HR_STORAGE_FULL"]);
      // Rolled back (the filler was inside the same simulated transaction), and the new file is gone again.
      expect(world.hrDocument).toHaveLength(rowsBefore);
      expect(world.auditLog).toHaveLength(auditsBefore);
      expect(await storedFiles()).toEqual(stored);
    });

    it("gap fix D1: every failure path releases the reservation, and a success leaves none behind", async () => {
      // Refused at the reservation: nothing reserved, no file.
      gate.quotaMb = 1;
      addDoc({ userId: "eve", uploadedById: "eve", sizeBytes: MB });
      expect((await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }))))).code).toBe("HR_STORAGE_FULL");
      expect(world.hrStorageReservation).toEqual([]);
      gate.quotaMb = 100;
      // The file write fails after the reservation: released, the write's error stands.
      writes.fail = true;
      await expect(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })))).rejects.toMatchObject({ code: "ENOSPC" });
      writes.fail = false;
      expect(world.hrDocument.filter((d) => d.userId === "asha")).toEqual([]);
      expect(world.hrStorageReservation).toEqual([]);
      expect(await storedFiles()).toEqual([]);
      // The storing transaction refuses (another of the type stored meanwhile): its file is removed and the reservation released.
      const kept = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
      expect(world.hrStorageReservation).toEqual([]);
      const original = client.$queryRaw;
      client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        // The kept row is soft-deleted before the early check and restored at the lock: only the in-tx check refuses.
        if (strings.join("?").includes("FROM `User`")) world.hrDocument.find((d) => d.id === kept.id)!.deletedAt = null;
        return original(strings, ...values);
      };
      world.hrDocument.find((d) => d.id === kept.id)!.deletedAt = new Date();
      const dup = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }))));
      client.$queryRaw = original;
      expect(dup.code).toBe("HR_DOCUMENT_TYPE_ON_FILE");
      expect(world.hrStorageReservation).toEqual([]);
      expect(await storedFiles()).toEqual([`${kept.id}.bin`]);
      // A reservation that is gone by the time the row is stored (the sweep took a dead one): 409 HR_REQUEST_BUSY, no row, no file.
      const originalDelete = client.hrStorageReservation.deleteMany;
      client.hrStorageReservation.deleteMany = async () => ({ count: 0 });
      const lost = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE }, pdf("lost")))));
      client.hrStorageReservation.deleteMany = originalDelete;
      expect([lost.statusCode, lost.code]).toEqual([409, "HR_REQUEST_BUSY"]);
      expect(await storedFiles()).toEqual([`${kept.id}.bin`]);
      expect(world.hrDocument.filter((d) => d.userId === "asha").map((d) => d.id)).toEqual([kept.id]);
    });

    it("a refused upload removes nothing it did not write, and a written file is removed when the in-tx check refuses (3a D15)", async () => {
      const first = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
      const second = await run(() => svc.uploadHrDocument(HR(), "asha", "hr", upload({ typeId: T_ON_FILE }, pdf("second"))));
      const onDisk = [`${first.id}.bin`, `${second.id}.bin`].sort((a, b) => a.localeCompare(b));
      // Refused early (no file was ever written for it): the files already on disk stay.
      gate.quotaMb = 0;
      await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_ON_FILE }, pdf("early")))));
      expect((await storedFiles()).sort((a, b) => a.localeCompare(b))).toEqual(onDisk);
      // Refused under the lock (its file WAS written): only that file is removed.
      gate.quotaMb = 100;
      const original = client.$queryRaw;
      client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join("?").includes("FROM `User`")) gate.quotaMb = 0;
        return original(strings, ...values);
      };
      // The re-check reuses the status read before the transaction (no control-plane call under the locks), so a
      // quota lowered mid-flight is the next upload's business: this one passes, judged on the status it read.
      const passed = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PAN }, pdf("mid-flight"))));
      client.$queryRaw = original;
      onDisk.push(`${passed.id}.bin`);
      onDisk.sort((a, b) => a.localeCompare(b));
      expect((await storedFiles()).sort((a, b) => a.localeCompare(b))).toEqual(onDisk);
      // Usage that grows under the lock is what the re-check refuses on.
      gate.quotaMb = 1;
      client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join("?").includes("FROM `User`")) addDoc({ userId: "eve", uploadedById: "eve", sizeBytes: MB });
        return original(strings, ...values);
      };
      const e = await refusedWith(run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PASSPORT, expiresOn: "2030-01-31" }, pdf("late")))));
      client.$queryRaw = original;
      expect(e.code).toBe("HR_STORAGE_FULL");
      expect((await storedFiles()).sort((a, b) => a.localeCompare(b))).toEqual(onDisk);
      expect(logged.join("\n")).not.toContain("bytes");
    });
  });
});

describe("listHrDocuments and listHrDocumentQueue", () => {
  it("expiryState is computed from the SERVER day: none, expired, soon, ok", async () => {
    const shift = (days: number) => {
      const t = new Date(`${today()}T00:00:00Z`);
      t.setUTCDate(t.getUTCDate() + days);
      return t;
    };
    const none = addDoc();
    const past = addDoc({ expiresOn: shift(-1) });
    const todayId = addDoc({ expiresOn: shift(0) });
    const soon = addDoc({ expiresOn: shift(30) });
    const ok = addDoc({ expiresOn: shift(31) });
    const list = await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}));
    const state = (id: string) => list.find((d) => d.id === id)!.expiryState;
    expect([state(none), state(past), state(todayId), state(soon), state(ok)]).toEqual(["none", "expired", "soon", "soon", "ok"]);
    const days = (id: string) => list.find((d) => d.id === id)!.expiryDaysLeft;
    expect([days(none), days(past), days(todayId), days(soon), days(ok)]).toEqual([null, -1, 0, 30, 31]);
  });

  it("lists: hr:view without hr:documents:sensitive gets no MEDICAL row (not in items, not in JSON at all: no id, no type name) and a locked PAN row with can.download false", async () => {
    const medical = addDoc({ typeId: T_MEDICAL, rejectReason: null });
    const pan = addDoc({ typeId: T_PAN, status: "REJECTED", rejectReason: "Shows the full number ABCDE1234F", decidedById: "hal", decidedAt: new Date() });
    const degree = addDoc({ typeId: T_DEGREE });
    const list = await run(() => svc.listHrDocuments(HR_NO_SENS(), "asha", "hr", {}));
    expect(list.map((d) => d.id).sort()).toEqual([pan, degree].sort());
    const text = JSON.stringify(list);
    expect(text).not.toContain(medical);
    expect(text).not.toContain("Test fitness certificate");
    expect(text).not.toContain("MEDICAL");
    const locked = list.find((d) => d.id === pan)!;
    expect(locked.locked).toBe(true);
    expect(Object.values(locked.can).every((v) => v === false)).toBe(true);
    // A locked row is type, status and dates only: never the reason text.
    expect(locked.rejectReason).toBeNull();
    expect(text).not.toContain("ABCDE1234F");
    expect(list.find((d) => d.id === degree)!.locked).toBe(false);

    // With the key, everything is open and the reason is shown.
    const full = await run(() => svc.listHrDocuments(HR(), "asha", "hr", {}));
    expect(full.map((d) => d.id).sort()).toEqual([medical, pan, degree].sort());
    expect(full.find((d) => d.id === pan)!.rejectReason).toBe("Shows the full number ABCDE1234F");
    // The owner sees their own MEDICAL document.
    const own = await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}));
    expect(own.map((d) => d.id).sort()).toEqual([medical, pan, degree].sort());
    expect(own.every((d) => !d.locked)).toBe(true);
  });

  it("lists: newest first, never purged, deleted only via hr with includeDeleted and hr:manage", async () => {
    const older = addDoc({ createdAt: new Date("2026-12-01T00:00:00Z") });
    const newer = addDoc({ createdAt: new Date("2026-12-05T00:00:00Z") });
    const deleted = addDoc({ deletedAt: new Date(), deletedById: "asha" });
    addDoc({ purgedAt: new Date(), deletedAt: new Date(), dataKeyEnc: null, sha256: null });
    addDoc({ userId: "eve" });
    expect((await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}))).map((d) => d.id)).toEqual([newer, older]);
    expect((await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", { includeDeleted: "true" }))).map((d) => d.id)).toEqual([newer, older]);
    expect((await run(() => svc.listHrDocuments(HR(), "asha", "hr", {}))).map((d) => d.id)).toEqual([newer, older]);
    const withDeleted = await run(() => svc.listHrDocuments(HR(), "asha", "hr", { includeDeleted: "true" }));
    expect(withDeleted.map((d) => d.id).sort()).toEqual([newer, older, deleted].sort());
    const del = withDeleted.find((d) => d.id === deleted)!;
    expect(del).toMatchObject({ deleted: true, can: { download: false, delete: false, requestPurge: true } });
    // hr:view without hr:manage: includeDeleted is ignored.
    expect((await run(() => svc.listHrDocuments(HR_VIEW_ONLY(), "asha", "hr", { includeDeleted: "true" }))).map((d) => d.id)).toEqual([newer, older]);
    await expect(run(() => svc.listHrDocuments(HR(), "asha", "hr", { includeDeleted: "yes" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.listHrDocuments(HR(), "asha", "hr", { other: "1" }))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("lists: the queue applies the same rule; an employee gets 404 on someone else's list, the same as an unknown id", async () => {
    const medical = addDoc({ typeId: T_MEDICAL });
    const pan = addDoc({ typeId: T_PAN });
    const degree = addDoc({ typeId: T_DEGREE, userId: "eve", uploadedById: "eve" });
    addDoc({ typeId: T_DEGREE, status: "VERIFIED" });
    addDoc({ typeId: T_DEGREE, deletedAt: new Date() });
    const queue = await run(() => svc.listHrDocumentQueue(HR_NO_SENS(), {}));
    expect(queue.items.map((d) => d.id)).toEqual([pan, degree]);
    expect(JSON.stringify(queue)).not.toContain(medical);
    expect(queue.items[1].subject).toEqual({ id: "eve", name: "Eve Test", avatarUrl: null });
    expect((await run(() => svc.listHrDocumentQueue(HR(), {}))).items.map((d) => d.id)).toEqual([medical, pan, degree]);

    const someoneElse = await refusedWith(run(() => svc.listHrDocuments(EMPLOYEE(), "eve", "self", {})));
    const unknown = await refusedWith(run(() => svc.listHrDocuments(EMPLOYEE(), "nobody", "self", {})));
    const viaHr = await refusedWith(run(() => svc.listHrDocuments(EMPLOYEE(), "eve", "hr", {})));
    for (const e of [someoneElse, viaHr]) expect([e.statusCode, e.code, e.message]).toEqual([unknown.statusCode, unknown.code, unknown.message]);
    expect(unknown.statusCode).toBe(404);
    // The queue needs hr:view.
    for (const who of [EMPLOYEE(), ADMIN(), actor("cleo", ["hr:config"])]) {
      const e = await refusedWith(run(() => svc.listHrDocumentQueue(who, {})));
      expect(e.statusCode).toBe(403);
    }
  });

  it("the queue filtered by a MEDICAL type id, as a viewer without the documents key, returns nothing (carry-over B)", async () => {
    addDoc({ typeId: T_MEDICAL });
    addDoc({ typeId: T_MEDICAL, userId: "eve" });
    const degree = addDoc({ typeId: T_DEGREE });
    const findMany = client.hrDocument.findMany;
    const wheres: unknown[] = [];
    client.hrDocument.findMany = vi.fn(async (args: { where?: unknown }) => (wheres.push(args.where), findMany(args)));
    expect((await run(() => svc.listHrDocumentQueue(HR_NO_SENS(), { typeId: T_MEDICAL }))).items).toEqual([]);
    client.hrDocument.findMany = findMany;
    // In the QUERY: the caller's typeId and the health notIn are separate AND clauses (never one spread object).
    const clauses = (wheres[0] as { AND: Array<Record<string, unknown>> }).AND;
    expect(clauses).toContainEqual({ typeId: { notIn: [T_MEDICAL] } });
    expect(clauses).toContainEqual({ typeId: T_MEDICAL });
    expect((await run(() => svc.listHrDocumentQueue(HR_NO_SENS(), { typeId: T_DEGREE }))).items.map((d) => d.id)).toEqual([degree]);
    expect((await run(() => svc.listHrDocumentQueue(HR(), { typeId: T_MEDICAL }))).items).toHaveLength(2);
  });

  it("a type raised to MEDICAL after the health-type read is still dropped by the view builder (defence in depth, carry-over B)", async () => {
    const medical = addDoc({ typeId: T_MEDICAL });
    const degree = addDoc({ typeId: T_DEGREE });
    // The race: healthHrDocumentTypeIds reads no MEDICAL type (the type became MEDICAL just after).
    const findMany = client.hrDocumentType.findMany;
    client.hrDocumentType.findMany = vi.fn(async (args: { where?: { category?: unknown } }) =>
      args?.where?.category === "MEDICAL" ? [] : findMany(args)
    );
    const list = await run(() => svc.listHrDocuments(HR_NO_SENS(), "asha", "hr", {}));
    const queue = await run(() => svc.listHrDocumentQueue(HR_NO_SENS(), {}));
    // A one-item page whose only row is the dropped one: the cursor must not carry its id.
    const firstPage = await run(() => svc.listHrDocumentQueue(HR_NO_SENS(), { take: "1" }));
    client.hrDocumentType.findMany = findMany;
    expect(firstPage.items).toEqual([]);
    expect(firstPage.nextCursor).not.toBe(medical);
    expect(JSON.stringify(firstPage)).not.toContain(medical);
    expect(list.map((d) => d.id)).toEqual([degree]);
    expect(queue.items.map((d) => d.id)).toEqual([degree]);
    expect(JSON.stringify({ list, queue })).not.toContain(medical);
    // The cursor never names a dropped row.
    expect(queue.nextCursor).toBeNull();
  });

  it("the queue pages oldest first by a cursor of the last item's id; take is 1-50", async () => {
    const ids = [1, 2, 3, 4, 5].map((n) => addDoc({ createdAt: new Date(Date.UTC(2026, 11, n)) }));
    const first = await run(() => svc.listHrDocumentQueue(HR(), { take: "2" }));
    expect(first.items.map((d) => d.id)).toEqual(ids.slice(0, 2));
    expect(first.nextCursor).toBe(ids[1]);
    const second = await run(() => svc.listHrDocumentQueue(HR(), { take: "2", cursor: first.nextCursor! }));
    expect(second.items.map((d) => d.id)).toEqual(ids.slice(2, 4));
    const last = await run(() => svc.listHrDocumentQueue(HR(), { take: "2", cursor: second.nextCursor! }));
    expect(last).toEqual({ items: [expect.objectContaining({ id: ids[4] })], nextCursor: null });
    for (const take of ["0", "51", "-1", "x"]) {
      await expect(run(() => svc.listHrDocumentQueue(HR(), { take }))).rejects.toMatchObject({ name: "ZodError" });
    }
    // An unknown cursor, or one naming a document the viewer may not see, is the same 422.
    const medical = addDoc({ typeId: T_MEDICAL });
    for (const cursor of [randomUUID(), medical]) {
      const e = await refusedWith(run(() => svc.listHrDocumentQueue(HR_NO_SENS(), { cursor })));
      expect([e.statusCode, e.code]).toEqual([422, "HR_CURSOR_INVALID"]);
    }
  });

  it("purgePending is read in one query for the whole list", async () => {
    const ids = [addDoc(), addDoc(), addDoc({ typeId: T_PAN }), addDoc({ uploadedById: "hal", decidedById: "hana", status: "VERIFIED", decidedAt: new Date() })];
    const later = new Date(Date.now() + 86_400_000);
    world.hrChangeRequest.push({ id: "req-1", kind: "DOCUMENT_PURGE", status: "PENDING", field: ids[1], subjectUserId: "asha", makerId: "hal", expiresAt: later });
    world.hrChangeRequest.push({ id: "req-2", kind: "DOCUMENT_PURGE", status: "REJECTED", field: ids[0], subjectUserId: "asha", makerId: "hal", expiresAt: later });
    // Past expiresAt but not yet swept: no longer pending (NIT 1).
    world.hrChangeRequest.push({ id: "req-3", kind: "DOCUMENT_PURGE", status: "PENDING", field: ids[2], subjectUserId: "asha", makerId: "hal", expiresAt: new Date(Date.now() - 1000) });
    calls.length = 0;
    const list = await run(() => svc.listHrDocuments(HR(), "asha", "hr", {}));
    expect(calls.filter((c) => c === "hrChangeRequest.findMany")).toHaveLength(1);
    // No N+1: one read each for the documents, their types and the people.
    expect(calls.filter((c) => c === "hrDocument.findMany")).toHaveLength(1);
    expect(calls.filter((c) => c === "hrDocumentType.findMany")).toHaveLength(2); // the health ids + the view's types
    expect(calls.filter((c) => c === "user.findMany")).toHaveLength(1);
    expect(calls.filter((c) => c.endsWith(".findUnique") || c.endsWith(".findFirst")).length).toBeLessThanOrEqual(1); // the subject
    const byId = new Map(list.map((d) => [d.id, d]));
    expect(byId.get(ids[1])).toMatchObject({ purgePending: true, can: { requestPurge: false } });
    expect(byId.get(ids[0])).toMatchObject({ purgePending: false, can: { requestPurge: true } });
    expect(byId.get(ids[2])?.purgePending).toBe(false);
    expect(byId.get(ids[3])).toMatchObject({ uploadedBy: { id: "hal", name: "Hal Test" }, decidedBy: { id: "hana", name: "Hana Test" } });
  });
});

describe("downloadHrDocument", () => {
  it("download: owner and HR get the original bytes; locked is 403; hidden MEDICAL is 404 identical to an unknown id; deleted is 404; each success writes hr.document_viewed first", async () => {
    const pan = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_PAN })));
    const medical = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_MEDICAL }, pdf("medical"))));
    const before = world.auditLog.length;

    for (const who of [EMPLOYEE(), HR(), HR_ADMIN()]) {
      const file = await run(() => svc.downloadHrDocument(who, pan.id));
      expect(file.bytes.equals(pdf())).toBe(true);
      expect(file).toMatchObject({ mime: "application/pdf", fileName: `pan-card-${today()}.pdf` });
      const audit = world.auditLog.at(-1)!;
      expect(audit).toMatchObject({ action: "hr.document_viewed", entity: "HrDocument", entityId: pan.id, actorId: who.id });
      expect(audit.metadata).toEqual({ subjectUserId: "asha", documentId: pan.id });
    }
    expect(world.auditLog).toHaveLength(before + 3);

    const locked = await refusedWith(run(() => svc.downloadHrDocument(HR_NO_SENS(), pan.id)));
    expect([locked.statusCode, locked.code, locked.message]).toEqual([403, "HR_DOCUMENT_RESTRICTED", "You can't open documents of this type."]);

    const unknown = await refusedWith(run(() => svc.downloadHrDocument(HR_NO_SENS(), randomUUID())));
    expect([unknown.statusCode, unknown.code, unknown.message]).toEqual([404, "HR_DOCUMENT_NOT_FOUND", "Document not found."]);
    const hidden = await refusedWith(run(() => svc.downloadHrDocument(HR_NO_SENS(), medical.id)));
    expect([hidden.statusCode, hidden.code, hidden.message, Object.keys(hidden)]).toEqual([unknown.statusCode, unknown.code, unknown.message, Object.keys(unknown)]);
    for (const who of [OTHER(), ADMIN(), HR_VIEW_ONLY()]) {
      const e = await refusedWith(run(() => svc.downloadHrDocument(who, who.id === "hope" ? medical.id : pan.id)));
      expect([e.statusCode, e.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    }
    for (const bad of ["", "x".repeat(300), "../../etc/passwd"]) {
      expect((await refusedWith(run(() => svc.downloadHrDocument(HR(), bad)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    }

    world.hrDocument.find((d) => d.id === pan.id)!.deletedAt = new Date();
    for (const who of [EMPLOYEE(), HR()]) expect((await refusedWith(run(() => svc.downloadHrDocument(who, pan.id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // No refusal wrote an audit row.
    expect(world.auditLog).toHaveLength(before + 3);
  });

  it("purged, or missing its key material, is the same 404, decided before the store is touched (carry-over C)", async () => {
    // These rows carry a storage key the store would refuse with a 500: a 404 proves the store was never reached.
    const cases = [
      addDoc({ purgedAt: new Date(), deletedAt: new Date(), dataKeyEnc: null, sha256: null }),
      addDoc({ dataKeyEnc: null }),
      addDoc({ storageKey: null }),
      addDoc({ sha256: null })
    ];
    for (const id of cases) {
      for (const who of [EMPLOYEE(), HR()]) {
        const e = await refusedWith(run(() => svc.downloadHrDocument(who, id)));
        expect([e.statusCode, e.code, e.message]).toEqual([404, "HR_DOCUMENT_NOT_FOUND", "Document not found."]);
      }
    }
    expect(world.auditLog).toHaveLength(0);
  });

  it("the store is read with the database's id, never the caller's spelling of it", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    // The collation matches an upper-cased id to the row; the AAD must still be built from the row's own id.
    const file = await run(() => svc.downloadHrDocument(EMPLOYEE(), view.id.toUpperCase()));
    expect(file.bytes.equals(pdf())).toBe(true);
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.document_viewed", entityId: view.id });
  });

  it("download: an audit write failure returns no bytes", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    const create = client.auditLog.create;
    client.auditLog.create = vi.fn(async () => {
      throw new Error("audit insert failed");
    });
    reads.buffers = [];
    const outcome = await run(() => svc.downloadHrDocument(EMPLOYEE(), view.id)).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e })
    );
    client.auditLog.create = create;
    expect(outcome.ok).toBe(false);
    // The decrypted bytes were read, and are wiped (all zeros) once the view could not be recorded.
    expect(reads.buffers).toHaveLength(1);
    const [bytes] = reads.buffers;
    expect(bytes).toHaveLength(pdf().length);
    expect(bytes.every((b) => b === 0)).toBe(true);
  });

  it("the served mime is the stored (sniffed) one; a row with an unknown mime serves nothing", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    world.hrDocument.find((d) => d.id === view.id)!.mime = "text/html";
    const e = await refusedWith(run(() => svc.downloadHrDocument(EMPLOYEE(), view.id)));
    expect(e.statusCode).toBe(500);
    expect(world.auditLog.filter((a) => a.action === "hr.document_viewed")).toHaveLength(0);
  });

  it("ADMIN (no hr:*) downloads their own document and gets 404 for anyone else's", async () => {
    const own = await run(() => svc.uploadHrDocument(ADMIN(), "adam", "self", upload({ typeId: T_DEGREE })));
    const other = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, pdf("asha"))));
    expect((await run(() => svc.downloadHrDocument(ADMIN(), own.id))).bytes.equals(pdf())).toBe(true);
    expect((await refusedWith(run(() => svc.downloadHrDocument(ADMIN(), other.id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // Their own list works via self; via hr it is the person 404.
    expect((await run(() => svc.listHrDocuments(ADMIN(), "adam", "self", {}))).map((d) => d.id)).toEqual([own.id]);
    expect((await refusedWith(run(() => svc.listHrDocuments(ADMIN(), "adam", "hr", {})))).code).toBe("HR_PERSON_NOT_FOUND");
  });
});

describe("verifyHrDocument, rejectHrDocument and deleteHrDocument (Task 6)", () => {
  const REASON = "The test copy shows every digit; upload a masked copy.";
  const SELF_CHECK = "Someone other than the uploader or the person it belongs to must check this document.";
  const DECIDED = "This document was already checked or removed.";

  /** A fresh world client whose raw statements (the row locks) the test can read. */
  function watchLocks() {
    const w = hrWorldClient(world);
    client = w.client;
    calls = w.calls;
    return w.raw;
  }

  /** Applies `edit` to a row when the transaction takes the lock whose SQL contains `marker` (a write that committed in between). */
  function editAtLock(marker: string, edit: () => void) {
    const original = client.$queryRaw;
    client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes(marker)) edit();
      return original(strings, ...values);
    };
  }

  const docRow = (id: string) => world.hrDocument.find((d) => d.id === id)!;
  const documentAudits = () => world.auditLog.filter((a) => a.action.startsWith("hr.document_"));

  it("HR verifies an employee's upload: VERIFIED, decidedBy set, audit carries ids only, the subject notice is queued", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    const view = await run(() => svc.verifyHrDocument(HR_NO_SENS(), id));
    expect(view).toMatchObject({ id, userId: "asha", status: "VERIFIED", decidedBy: { id: "hugo", name: "Hugo Test" }, rejectReason: null, deleted: false });
    expect(view.decidedAt).toEqual(expect.any(String));
    expect(view.can).toMatchObject({ verify: false, reject: false });
    expect(docRow(id)).toMatchObject({ status: "VERIFIED", decidedById: "hugo", rejectReason: null, deletedAt: null });
    expect(docRow(id).decidedAt).toBeInstanceOf(Date);
    const audits = documentAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "hr.document_verified", entity: "HrDocument", entityId: id, actorId: "hugo" });
    expect(audits[0].metadata).toEqual({ subjectUserId: "asha", documentId: id });
    expect(notices.sent).toEqual([["asha", id, "VERIFIED"]]);
    // A decision is final: a second one is 409, nothing more written.
    const again = await refusedWith(run(() => svc.rejectHrDocument(HR(), id, { reason: REASON })));
    expect([again.statusCode, again.code, again.message]).toEqual([409, "HR_DOCUMENT_DECIDED", DECIDED]);
    expect(documentAudits()).toHaveLength(1);
    expect(notices.sent).toHaveLength(1);
  });

  it("the uploader cannot verify or reject their own upload, even holding hr:manage; the subject cannot either (S5)", async () => {
    const uploadedByHal = addDoc({ typeId: T_DEGREE, uploadedById: "hal" });
    const halsOwn = addDoc({ typeId: T_DEGREE, userId: "hal", uploadedById: "hugo" });
    for (const id of [uploadedByHal, halsOwn]) {
      for (const attempt of [() => svc.verifyHrDocument(HR(), id), () => svc.rejectHrDocument(HR(), id, { reason: REASON })]) {
        const e = await refusedWith(run(attempt));
        expect([e.statusCode, e.code, e.message]).toEqual([403, "HR_DOCUMENT_SELF_CHECK", SELF_CHECK]);
      }
      expect(docRow(id)).toMatchObject({ status: "PENDING", decidedById: null, decidedAt: null, rejectReason: null });
    }
    // The canonical id decides, never the caller's spelling of it (1b B1).
    const spelled = await refusedWith(run(() => svc.verifyHrDocument(actor("HAL", permissionsOf("HR")), uploadedByHal)));
    expect(spelled.code).toBe("HR_DOCUMENT_SELF_CHECK");
    // The owner (an employee) is the subject AND the uploader of their own upload, and has no hr:* key.
    const own = addDoc({ typeId: T_DEGREE });
    expect((await refusedWith(run(() => svc.verifyHrDocument(EMPLOYEE(), own)))).statusCode).toBe(404);
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);
  });

  it("a single-HR workspace: HR's own upload to an employee is verified by the super admin (holds hr:manage)", async () => {
    addHrUser(world, { id: "sara", role: "SUPER_ADMIN", name: "Sara Test" });
    const id = addDoc({ typeId: T_PAN, uploadedById: "hal" });
    expect((await refusedWith(run(() => svc.verifyHrDocument(HR(), id)))).code).toBe("HR_DOCUMENT_SELF_CHECK");
    const view = await run(() => svc.verifyHrDocument(actor("sara", permissionsOf("SUPER_ADMIN")), id));
    expect(view).toMatchObject({ status: "VERIFIED", decidedBy: { id: "sara" }, uploadedBy: { id: "hal" } });
    expect(documentAudits().map((a) => [a.action, a.actorId])).toEqual([["hr.document_verified", "sara"]]);
  });

  it("reject stores the reason on the row, never in the audit row; the reason must be 3-500 characters", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    for (const body of [{}, { reason: "ab" }, { reason: "   ab   " }, { reason: "x".repeat(501) }, { reason: REASON, note: "extra" }, null, "text"]) {
      await expect(run(() => svc.rejectHrDocument(HR(), id, body))).rejects.toMatchObject({ name: "ZodError" });
    }
    expect(docRow(id)).toMatchObject({ status: "PENDING", rejectReason: null });
    expect(documentAudits()).toHaveLength(0);

    const view = await run(() => svc.rejectHrDocument(HR(), id, { reason: `  ${REASON}  ` }));
    expect(view).toMatchObject({ status: "REJECTED", rejectReason: REASON, decidedBy: { id: "hal" } });
    expect(docRow(id)).toMatchObject({ status: "REJECTED", rejectReason: REASON, decidedById: "hal" });
    const audits = documentAudits();
    expect(audits.map((a) => a.action)).toEqual(["hr.document_rejected"]);
    expect(audits[0].metadata).toEqual({ subjectUserId: "asha", documentId: id });
    expect(JSON.stringify(world.auditLog)).not.toContain("masked copy");
    // The notice carries no reason: (subject, document, outcome) only.
    expect(notices.sent).toEqual([["asha", id, "REJECTED"]]);
    // The owner reads the reason on their own row.
    const [own] = await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}));
    expect(own).toMatchObject({ id, status: "REJECTED", rejectReason: REASON });
    // The reason is never logged.
    expect(logged.join("\n")).not.toContain("masked copy");
  });

  it("verify on a locked (restricted) document without hr:documents:sensitive is 403; on a hidden MEDICAL one is 404", async () => {
    const pan = addDoc({ typeId: T_PAN });
    const medical = addDoc({ typeId: T_MEDICAL });
    const unknown = await refusedWith(run(() => svc.verifyHrDocument(HR_NO_SENS(), randomUUID())));
    expect([unknown.statusCode, unknown.code, unknown.message]).toEqual([404, "HR_DOCUMENT_NOT_FOUND", "Document not found."]);
    const attempts = (id: string) => [() => svc.verifyHrDocument(HR_NO_SENS(), id), () => svc.rejectHrDocument(HR_NO_SENS(), id, { reason: REASON }), () => svc.deleteHrDocument(HR_NO_SENS(), id)];
    for (const attempt of attempts(pan)) {
      const e = await refusedWith(run(attempt));
      expect([e.statusCode, e.code]).toEqual([403, "HR_DOCUMENT_RESTRICTED"]);
    }
    for (const attempt of attempts(medical)) {
      const e = await refusedWith(run(attempt));
      // The same answer as an unknown id: status, code and text.
      expect([e.statusCode, e.code, e.message]).toEqual([unknown.statusCode, unknown.code, unknown.message]);
    }
    // Refused before any side effect: no transaction, no lock, no write, no notice.
    expect(calls).not.toContain("$transaction");
    expect(calls).not.toContain("hrDocument.updateMany");
    expect(docRow(pan)).toMatchObject({ status: "PENDING", deletedAt: null });
    expect(docRow(medical)).toMatchObject({ status: "PENDING", deletedAt: null });
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);
    // hr:view without hr:manage may look but not decide; the documents key opens both types.
    expect((await refusedWith(run(() => svc.verifyHrDocument(HR_VIEW_ONLY(), addDoc({ typeId: T_DEGREE }))))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect((await run(() => svc.verifyHrDocument(HR(), pan))).status).toBe("VERIFIED");
    expect((await run(() => svc.rejectHrDocument(HR(), medical, { reason: REASON }))).status).toBe("REJECTED");
  });

  it("verify and reject are 403 HRMS_MODULE_OFF with the module off; delete still works (Review Focus 3)", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    gate.docsOn = false;
    for (const attempt of [() => svc.verifyHrDocument(HR(), id), () => svc.rejectHrDocument(HR(), id, { reason: REASON })]) {
      const e = await refusedWith(run(attempt));
      expect([e.statusCode, e.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    }
    expect(docRow(id)).toMatchObject({ status: "PENDING", decidedById: null });
    await run(() => svc.deleteHrDocument(HR(), id));
    expect(docRow(id).deletedAt).toBeInstanceOf(Date);
    expect(docRow(id).deletedById).toBe("hal");
    // Core off too: delete still works.
    gate.coreOn = false;
    const own = addDoc({ typeId: T_DEGREE });
    await run(() => svc.deleteHrDocument(HR(), own));
    expect(docRow(own).deletedById).toBe("hal");
    expect(notices.sent).toEqual([]);
  });

  it("round 3: the owner can never delete (any status, any uploader); HR deletes; a second delete is 409", async () => {
    const pending = addDoc({ typeId: T_PAN });
    const rejected = addDoc({ typeId: T_DEGREE, status: "REJECTED", decidedById: "hal", decidedAt: new Date(), rejectReason: REASON });
    const verified = addDoc({ typeId: T_DEGREE, status: "VERIFIED", decidedById: "hal", decidedAt: new Date() });
    const byHr = addDoc({ typeId: T_DEGREE, uploadedById: "hal" });
    for (const id of [pending, rejected, verified, byHr]) {
      const e = await refusedWith(run(() => svc.deleteHrDocument(EMPLOYEE(), id)));
      expect([e.statusCode, e.code, e.message]).toEqual([403, "HR_DOCUMENT_FORBIDDEN", "You can't delete this document."]);
      expect(docRow(id).deletedAt).toBeNull();
    }
    // Someone else's document is the same 404 as an unknown id.
    expect((await refusedWith(run(() => svc.deleteHrDocument(OTHER(), verified)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // HR deletes them; a second delete is 409.
    await run(() => svc.deleteHrDocument(HR(), verified));
    expect(docRow(verified).deletedById).toBe("hal");
    const audits = documentAudits();
    expect(audits.map((a) => [a.action, a.entity, a.entityId, a.actorId])).toEqual([["hr.document_deleted", "HrDocument", verified, "hal"]]);
    expect(audits[0].metadata).toEqual({ subjectUserId: "asha", documentId: verified });
    const twice = await refusedWith(run(() => svc.deleteHrDocument(HR(), verified)));
    expect([twice.statusCode, twice.code, twice.message]).toEqual([409, "HR_DOCUMENT_DECIDED", DECIDED]);
    // The owner now gets the 404 of a deleted document.
    expect((await refusedWith(run(() => svc.deleteHrDocument(EMPLOYEE(), verified)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // An HR holder's own document: never by themselves (another HR holder deletes it).
    const halsOwn = addDoc({ typeId: T_DEGREE, userId: "hal", uploadedById: "hugo" });
    expect((await refusedWith(run(() => svc.deleteHrDocument(HR(), halsOwn)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect(documentAudits().filter((a) => a.action === "hr.document_deleted")).toHaveLength(1);
    expect(notices.sent).toEqual([]);
  });

  it("a deleted document leaves the owner's list and the queue, and its download is 404", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE })));
    expect((await run(() => svc.downloadHrDocument(EMPLOYEE(), view.id))).bytes.equals(pdf())).toBe(true);
    await run(() => svc.deleteHrDocument(HR(), view.id));
    expect(await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}))).toEqual([]);
    expect(await run(() => svc.listHrDocuments(HR(), "asha", "hr", {}))).toEqual([]);
    expect((await run(() => svc.listHrDocumentQueue(HR(), {}))).items).toEqual([]);
    for (const who of [EMPLOYEE(), HR()]) {
      const e = await refusedWith(run(() => svc.downloadHrDocument(who, view.id)));
      expect([e.statusCode, e.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    }
    // hr:manage asks for deleted ones on purpose; the file stays on disk (a purge is Task 7).
    const withDeleted = await run(() => svc.listHrDocuments(HR(), "asha", "hr", { includeDeleted: "true" }));
    expect(withDeleted.map((d) => [d.id, d.deleted, d.can.download, d.can.verify, d.can.delete, d.can.undelete])).toEqual([[view.id, true, false, false, false, true]]);
    expect(await storedFiles()).toEqual([`${view.id}.bin`]);
    // A deleted PENDING document can no longer be decided.
    expect((await refusedWith(run(() => svc.verifyHrDocument(HR(), view.id)))).code).toBe("HR_DOCUMENT_DECIDED");
  });

  it("the type is share-locked first, then the subject's and the decider's User rows in one ascending statement, then the conditional update", async () => {
    const raw = watchLocks();
    const id = addDoc({ typeId: T_DEGREE });
    await run(() => svc.verifyHrDocument(HR(), id));
    expect(raw).toHaveLength(2);
    expect(raw[0].sql).toMatch(/^SELECT id FROM `HrDocumentType` WHERE id = \? LOCK IN SHARE MODE$/);
    expect(raw[0].values).toEqual([T_DEGREE]);
    expect(raw[1].sql).toMatch(/^SELECT id FROM `User` WHERE id IN \(\?(, \?)*\) ORDER BY id FOR UPDATE$/);
    expect(raw[1].values).toEqual(["asha", "hal"]);
    const txAt = calls.indexOf("$transaction");
    const typeLockAt = calls.indexOf("$queryRaw", txAt);
    const userLockAt = calls.indexOf("$queryRaw", typeLockAt + 1);
    expect(typeLockAt).toBeGreaterThan(txAt);
    expect(calls.indexOf("hrDocument.updateMany", userLockAt)).toBeGreaterThan(userLockAt);

    // Round 3: the owner's delete is refused before any lock is taken.
    const rawDelete = watchLocks();
    const own = addDoc({ typeId: T_DEGREE });
    expect((await refusedWith(run(() => svc.deleteHrDocument(EMPLOYEE(), own)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect(rawDelete).toEqual([]);
  });

  it("a decision that committed while this one waited for its locks is 409 HR_DOCUMENT_DECIDED and writes nothing", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    editAtLock("FOR UPDATE", () => Object.assign(docRow(id), { status: "REJECTED", decidedById: "hugo", decidedAt: new Date(), rejectReason: REASON }));
    const e = await refusedWith(run(() => svc.verifyHrDocument(HR(), id)));
    expect([e.statusCode, e.code, e.message]).toEqual([409, "HR_DOCUMENT_DECIDED", DECIDED]);
    // (The world rolls the whole transaction back, the simulated concurrent decision included: what matters is that this one wrote nothing.)
    expect(docRow(id)).toMatchObject({ status: "PENDING", decidedById: null });
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);

    // A delete that committed in between: the same 409 for verify and for a second delete.
    const other = addDoc({ typeId: T_DEGREE });
    ({ client, calls } = hrWorldClient(world));
    editAtLock("FOR UPDATE", () => Object.assign(docRow(other), { deletedAt: new Date(), deletedById: "hugo" }));
    expect((await refusedWith(run(() => svc.rejectHrDocument(HR(), other, { reason: REASON })))).code).toBe("HR_DOCUMENT_DECIDED");
    expect(docRow(other)).toMatchObject({ status: "PENDING", rejectReason: null });

    // The conditional update is the last word even when the re-read saw PENDING.
    const third = addDoc({ typeId: T_DEGREE });
    ({ client, calls } = hrWorldClient(world));
    client.hrDocument.updateMany = vi.fn(async () => ({ count: 0 }));
    expect((await refusedWith(run(() => svc.verifyHrDocument(HR(), third)))).code).toBe("HR_DOCUMENT_DECIDED");
    expect((await refusedWith(run(() => svc.deleteHrDocument(HR(), third)))).code).toBe("HR_DOCUMENT_DECIDED");
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);
  });

  it("the owner's delete loses to a verify that committed while it waited: 403, nothing deleted", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    editAtLock("FOR UPDATE", () => Object.assign(docRow(id), { status: "VERIFIED", decidedById: "hal", decidedAt: new Date() }));
    const e = await refusedWith(run(() => svc.deleteHrDocument(EMPLOYEE(), id)));
    expect([e.statusCode, e.code]).toEqual([403, "HR_DOCUMENT_FORBIDDEN"]);
    expect(docRow(id).deletedAt).toBeNull();
    expect(documentAudits()).toHaveLength(0);
  });

  it("a type raised to MEDICAL while the decision waited for the type lock: the decider without the documents key gets the 404, nothing written", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    editAtLock("LOCK IN SHARE MODE", () => Object.assign(world.hrDocumentType.find((t) => t.id === T_DEGREE)!, { category: "MEDICAL", sensitive: true }));
    const e = await refusedWith(run(() => svc.verifyHrDocument(HR_NO_SENS(), id)));
    expect([e.statusCode, e.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    expect(docRow(id)).toMatchObject({ status: "PENDING", decidedById: null });
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);
  });

  it("a lost lock wait is 409 HR_REQUEST_BUSY, nothing written", async () => {
    const id = addDoc({ typeId: T_DEGREE });
    client.hrDocument.updateMany = vi.fn(async () => {
      throw Object.assign(new Error("Deadlock found when trying to get lock"), { errno: 1213 });
    });
    for (const attempt of [() => svc.verifyHrDocument(HR(), id), () => svc.rejectHrDocument(HR(), id, { reason: REASON }), () => svc.deleteHrDocument(HR(), id)]) {
      const e = await refusedWith(run(attempt));
      expect([e.statusCode, e.code]).toEqual([409, "HR_REQUEST_BUSY"]);
    }
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);
  });

  it("an hr:view-only holder deleting an already deleted document gets 403 HR_DOCUMENT_FORBIDDEN, never the 409 (the permission is checked first)", async () => {
    const id = addDoc({ typeId: T_DEGREE, deletedAt: new Date("2026-12-10T00:00:00Z"), deletedById: "hal" });
    const e = await refusedWith(run(() => svc.deleteHrDocument(HR_VIEW_ONLY(), id)));
    expect([e.statusCode, e.code]).toEqual([403, "HR_DOCUMENT_FORBIDDEN"]);
    // hr:manage still gets the 409 for a second delete.
    expect((await refusedWith(run(() => svc.deleteHrDocument(HR(), id)))).code).toBe("HR_DOCUMENT_DECIDED");
    expect(documentAudits()).toHaveLength(0);
  });

  it("a document whose owner or type changed while the action waited for its locks is 409 HR_REQUEST_BUSY, nothing written", async () => {
    for (const change of [{ userId: "eve" }, { typeId: T_ON_FILE }]) {
      const id = addDoc({ typeId: T_DEGREE });
      ({ client, calls } = hrWorldClient(world));
      editAtLock("FOR UPDATE", () => Object.assign(docRow(id), change));
      for (const attempt of [() => svc.verifyHrDocument(HR(), id), () => svc.rejectHrDocument(HR(), id, { reason: REASON }), () => svc.deleteHrDocument(HR(), id)]) {
        const e = await refusedWith(run(attempt));
        expect([e.statusCode, e.code], JSON.stringify(change)).toEqual([409, "HR_REQUEST_BUSY"]);
      }
      expect(docRow(id)).toMatchObject({ userId: "asha", typeId: T_DEGREE, status: "PENDING", deletedAt: null });
    }
    expect(documentAudits()).toHaveLength(0);
    expect(notices.sent).toEqual([]);
  });

  it("a failing notice never fails the decision", async () => {
    notices.fail = true;
    const id = addDoc({ typeId: T_DEGREE });
    const view = await run(() => svc.verifyHrDocument(HR(), id));
    expect(view.status).toBe("VERIFIED");
    expect(docRow(id).status).toBe("VERIFIED");
    expect(notices.sent).toEqual([["asha", id, "VERIFIED"]]);
  });
});

describe("round 3: versions, history, restore, undelete and who may do what", () => {
  const REASON = "The test copy shows every digit; upload a masked copy.";
  const docRow = (id: string) => world.hrDocument.find((d) => d.id === id)!;
  const documentAudits = () => world.auditLog.filter((a) => a.action.startsWith("hr.document_"));
  /** The owner uploads a file and HR sends it back: since R4 the only document they may replace themselves. */
  async function rejectedV1() {
    const v1 = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, pdf("v1"))));
    await run(() => svc.rejectHrDocument(HR(), v1.id, { reason: REASON }));
    return v1;
  }

  it("R4: the owner cannot add a version of a PENDING, VERIFIED or NOT_REQUIRED document, and nothing is stored", async () => {
    for (const status of ["PENDING", "VERIFIED", "NOT_REQUIRED"]) {
      const id = addDoc({ typeId: T_DEGREE, status });
      const e = await refusedWith(run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), id, upload({}, pdf(status)))));
      expect([e.statusCode, e.code], status).toEqual([403, "HR_DOCUMENT_FORBIDDEN"]);
      docRow(id).deletedAt = new Date();
    }
    expect(await storedFiles()).toEqual([]);
  });

  it("the owner uploads a new version: the old one stays (not current), lists show only v2, the owner can open v2 but never v1", async () => {
    const v1 = await rejectedV1();
    const v2 = await run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), v1.id, upload({}, pdf("v2"))));
    expect([v2.version, v2.isCurrent, v2.type.id, v2.status]).toEqual([2, true, T_DEGREE, "PENDING"]);
    expect(docRow(v1.id)).toMatchObject({ isCurrent: false, versionGroupId: v1.id, deletedAt: null });
    expect(docRow(v2.id)).toMatchObject({ isCurrent: true, versionGroupId: v1.id, version: 2 });
    for (const [who, via] of [[EMPLOYEE(), "self"], [HR(), "hr"]] as const) {
      expect((await run(() => svc.listHrDocuments(who, "asha", via, {}))).map((d) => d.id)).toEqual([v2.id]);
    }
    expect((await run(() => svc.listHrDocumentQueue(HR(), {}))).items.map((d) => d.id)).toEqual([v2.id]);
    expect((await run(() => svc.downloadHrDocument(EMPLOYEE(), v2.id))).bytes.equals(pdf("v2"))).toBe(true);
    expect((await refusedWith(run(() => svc.downloadHrDocument(EMPLOYEE(), v1.id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // HR with hr:manage opens the older one; hr:view alone does not.
    expect((await run(() => svc.downloadHrDocument(HR(), v1.id))).bytes.equals(pdf("v1"))).toBe(true);
    expect((await refusedWith(run(() => svc.downloadHrDocument(HR_VIEW_ONLY(), v1.id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // An older version can't be decided, deleted or replaced.
    expect((await refusedWith(run(() => svc.verifyHrDocument(HR(), v1.id)))).code).toBe("HR_DOCUMENT_DECIDED");
    expect((await refusedWith(run(() => svc.deleteHrDocument(HR(), v1.id)))).code).toBe("HR_DOCUMENT_DECIDED");
    expect((await refusedWith(run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), v1.id, upload({}, pdf("v3")))))).code).toBe("HR_DOCUMENT_DECIDED");
    expect(documentAudits().map((a) => a.action)).toContain("hr.document_version_uploaded");
  });

  it("the type comes from the document, never the form; another employee and hr:view alone cannot add a version", async () => {
    const v1 = await rejectedV1();
    const v2 = await run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), v1.id, upload({ typeId: T_PAN }, pdf("v2"))));
    expect(v2.type.id).toBe(T_DEGREE);
    expect((await refusedWith(run(() => svc.uploadHrDocumentVersion(OTHER(), v2.id, upload({}, pdf("x")))))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.uploadHrDocumentVersion(HR_VIEW_ONLY(), v2.id, upload({}, pdf("x")))))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect((await refusedWith(run(() => svc.uploadHrDocumentVersion(ADMIN(), v2.id, upload({}, pdf("x")))))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // A type employees cannot upload: HR's version only.
    const offer = addDoc({ typeId: T_HR_ONLY, uploadedById: "hal", versionGroupId: null, version: 1, isCurrent: true });
    expect((await refusedWith(run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), offer, upload({}, pdf("x")))))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    // The same bytes as the current version are the duplicate refusal.
    expect((await refusedWith(run(() => svc.uploadHrDocumentVersion(HR(), v2.id, upload({}, pdf("v2")))))).code).toBe("HR_DOCUMENT_DUPLICATE");
  });

  it("history: HR with hr:manage only; the owner, another employee and hr:view alone are refused", async () => {
    const v1 = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, pdf("v1"))));
    await run(() => svc.rejectHrDocument(HR(), v1.id, { reason: REASON }));
    const v2 = await run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), v1.id, upload({}, pdf("v2"))));
    const history = await run(() => svc.listHrDocumentVersions(HR(), v2.id));
    expect(history.map((h) => [h.version, h.isCurrent, h.status, h.uploadedBy?.id, h.decidedBy?.id ?? null, h.rejectReason])).toEqual([
      [2, true, "PENDING", "asha", null, null],
      [1, false, "REJECTED", "asha", "hal", REASON]
    ]);
    // Any version's id reaches the same history.
    expect((await run(() => svc.listHrDocumentVersions(HR(), v1.id))).map((h) => h.id)).toEqual([v2.id, v1.id]);
    expect((await refusedWith(run(() => svc.listHrDocumentVersions(EMPLOYEE(), v2.id)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect((await refusedWith(run(() => svc.listHrDocumentVersions(OTHER(), v2.id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.listHrDocumentVersions(HR_VIEW_ONLY(), v2.id)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    // Restricted stays restricted: a locked type's history is refused without hr:documents:sensitive.
    const pan = addDoc({ typeId: T_PAN, versionGroupId: null, version: 1, isCurrent: true });
    expect((await refusedWith(run(() => svc.listHrDocumentVersions(HR_NO_SENS(), pan)))).code).toBe("HR_DOCUMENT_RESTRICTED");
    const medical = addDoc({ typeId: T_MEDICAL, versionGroupId: null, version: 1, isCurrent: true });
    expect((await refusedWith(run(() => svc.listHrDocumentVersions(HR_NO_SENS(), medical)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
  });

  it("restore: HR makes an older version current again; the owner cannot; a current one is 409", async () => {
    const v1 = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, pdf("v1"))));
    const v2 = await run(() => svc.uploadHrDocumentVersion(HR(), v1.id, upload({}, pdf("v2"))));
    expect((await refusedWith(run(() => svc.restoreHrDocumentVersion(EMPLOYEE(), v1.id)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect((await refusedWith(run(() => svc.restoreHrDocumentVersion(OTHER(), v1.id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.restoreHrDocumentVersion(HR(), v2.id)))).code).toBe("HR_DOCUMENT_DECIDED");
    const restored = await run(() => svc.restoreHrDocumentVersion(HR(), v1.id));
    expect([restored.id, restored.version, restored.isCurrent]).toEqual([v1.id, 1, true]);
    expect([docRow(v1.id).isCurrent, docRow(v2.id).isCurrent]).toEqual([true, false]);
    expect((await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}))).map((d) => d.id)).toEqual([v1.id]);
    expect((await run(() => svc.downloadHrDocument(EMPLOYEE(), v1.id))).bytes.equals(pdf("v1"))).toBe(true);
    expect(documentAudits().filter((a) => a.action === "hr.document_version_restored").map((a) => a.metadata)).toEqual([{ subjectUserId: "asha", documentId: v1.id }]);
    // A third version numbers after the highest, not after the restored one.
    const v3 = await run(() => svc.uploadHrDocumentVersion(HR(), v1.id, upload({}, pdf("v3"))));
    expect(v3.version).toBe(3);
  });

  it("undelete: HR brings back a deleted document; the owner and hr:view alone cannot", async () => {
    const id = addDoc({ typeId: T_DEGREE, versionGroupId: null, version: 1, isCurrent: true });
    await run(() => svc.deleteHrDocument(HR(), id));
    expect((await refusedWith(run(() => svc.undeleteHrDocument(EMPLOYEE(), id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.undeleteHrDocument(HR_VIEW_ONLY(), id)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    const back = await run(() => svc.undeleteHrDocument(HR(), id));
    expect(back.deleted).toBe(false);
    expect(docRow(id)).toMatchObject({ deletedAt: null, deletedById: null });
    expect((await refusedWith(run(() => svc.undeleteHrDocument(HR(), id)))).code).toBe("HR_DOCUMENT_DECIDED");
  });

  it("undelete is held to R1 and R2: refused while another of the type is live, or while its label is in use", async () => {
    const gone = addDoc({ typeId: T_DEGREE, deletedAt: new Date(), deletedById: "hal", label: "Test masters" });
    const live = addDoc({ typeId: T_DEGREE, status: "REJECTED", label: "test MASTERS" });
    expect((await refusedWith(run(() => svc.undeleteHrDocument(HR(), gone)))).code).toBe("HR_DOCUMENT_TYPE_ON_FILE");
    world.hrDocumentType.find((t) => t.id === T_DEGREE)!.allowSeveral = true;
    expect((await refusedWith(run(() => svc.undeleteHrDocument(HR(), gone)))).code).toBe("HR_DOCUMENT_LABEL_TAKEN");
    expect(docRow(gone).deletedAt).not.toBeNull();
    docRow(live).label = "Test bachelors";
    expect((await run(() => svc.undeleteHrDocument(HR(), gone))).label).toBe("Test masters");
  });

  const currentPerGroup = () => {
    const counts = new Map<string, number>();
    for (const d of world.hrDocument) if (d.isCurrent !== false && d.versionGroupId) counts.set(d.versionGroupId, (counts.get(d.versionGroupId) ?? 0) + 1);
    return [...counts.values()].filter((n) => n > 1);
  };

  it("restore of a rejected version puts it back in review (PENDING, no decision, no reason); one current row per group throughout", async () => {
    const v1 = await run(() => svc.uploadHrDocument(EMPLOYEE(), "asha", "self", upload({ typeId: T_DEGREE }, pdf("v1"))));
    await run(() => svc.rejectHrDocument(HR(), v1.id, { reason: REASON }));
    const v2 = await run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), v1.id, upload({}, pdf("v2"))));
    expect(currentPerGroup()).toEqual([]);
    const restored = await run(() => svc.restoreHrDocumentVersion(HR(), v1.id));
    expect(restored.status).toBe("PENDING");
    expect(docRow(v1.id)).toMatchObject({ isCurrent: true, status: "PENDING", decidedById: null, decidedAt: null, rejectReason: null });
    expect(docRow(v2.id).isCurrent).toBe(false);
    expect(currentPerGroup()).toEqual([]);
    expect((await run(() => svc.listHrDocumentQueue(HR(), {}))).items.map((d) => d.id)).toEqual([v1.id]);
  });

  it("delete takes every version of the group (no older version downloadable); undelete brings them all back", async () => {
    const v1 = await rejectedV1();
    const v2 = await run(() => svc.uploadHrDocumentVersion(EMPLOYEE(), v1.id, upload({}, pdf("v2"))));
    await run(() => svc.deleteHrDocument(HR(), v2.id));
    expect([docRow(v1.id).deletedAt, docRow(v2.id).deletedAt].every((d) => d !== null)).toBe(true);
    expect(docRow(v1.id).deletedById).toBe("hal");
    for (const id of [v1.id, v2.id]) expect((await refusedWith(run(() => svc.downloadHrDocument(HR(), id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.restoreHrDocumentVersion(HR(), v1.id)))).statusCode).not.toBe(200);
    await run(() => svc.undeleteHrDocument(HR(), v2.id));
    expect([docRow(v1.id).deletedAt, docRow(v2.id).deletedAt]).toEqual([null, null]);
    expect((await run(() => svc.downloadHrDocument(HR(), v1.id))).bytes.equals(pdf("v1"))).toBe(true);
  });

  it("undelete of a purged document is the 404 of an unknown id, and writes nothing", async () => {
    const id = addDoc({ typeId: T_DEGREE, versionGroupId: null, version: 1, isCurrent: true });
    await run(() => svc.deleteHrDocument(HR(), id));
    docRow(id).purgedAt = new Date();
    const before = documentAudits().length;
    expect((await refusedWith(run(() => svc.undeleteHrDocument(HR(), id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect(docRow(id).deletedAt).not.toBeNull();
    expect(documentAudits()).toHaveLength(before);
  });

  it("a pre-joiner's document versions move to the account on conversion and keep working", async () => {
    world.hrPreJoiner.push({ id: "pj-1", name: "Pia Test", status: "ACCEPTED", erasedAt: null } as never);
    const v1 = addDoc({ userId: null, preJoinerId: "pj-1", typeId: T_DEGREE, uploadedById: "hal", versionGroupId: null, version: 1, isCurrent: false });
    const v2 = addDoc({ userId: null, preJoinerId: "pj-1", typeId: T_DEGREE, uploadedById: "hal", versionGroupId: v1, version: 2, isCurrent: true });
    docRow(v1).versionGroupId = v1;
    await run(() => client.$transaction((tx: never) => svc.moveHrPreJoinerDocumentsTx(tx, "pj-1", "asha")));
    expect([docRow(v1).userId, docRow(v2).userId]).toEqual(["asha", "asha"]);
    expect((await run(() => svc.listHrDocumentVersions(HR(), v2))).map((h) => h.id)).toEqual([v2, v1]);
    expect((await run(() => svc.listHrDocuments(EMPLOYEE(), "asha", "self", {}))).map((d) => d.id)).toEqual([v2]);
  });
});
