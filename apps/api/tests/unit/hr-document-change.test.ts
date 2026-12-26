/**
 * HR document changes (docs/superpowers/plans/2026-12-26-hr-document-changes.md R4 to R10): the DOCUMENT_CHANGE handler
 * (services/hr-documents/document-change.handler.ts) through the REAL engine, the REAL document service and the REAL encrypted store,
 * against the in-memory tenant of tests/helpers/hr-change-world.ts. The set-up is hr-document-purge.test.ts's. The locks and the race
 * between two uploads need a real database: tests/integration/hr-documents.integration.test.ts.
 *
 * Invented people, types and files only.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true, fallback: false }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn && gate.docsOn, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 100
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "documents" && !gate.docsOn) throw new Err(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "documents") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: gate.fallback }))
  };
});

vi.mock("../../src/services/storage-quota.service.js", () => ({
  holdWorkspaceStorage: vi.fn(async () => ({ settle: async () => undefined, release: async () => undefined })),
  recordWorkspaceStorage: vi.fn(async () => undefined),
  isStorageLimitReached: () => false
}));
vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/virus-scan.service.js")>()),
  assertUploadIsClean: vi.fn(async () => ({ scanned: true, clean: true }))
}));

/** Every engine notice, as the engine handed it (the rows carry the field label and names only). */
const sent = vi.hoisted(() => ({ notices: [] as unknown[] }));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async (...args: unknown[]) => {
    sent.notices.push(["requested", ...args]);
  }),
  noticeChangeDecided: vi.fn(async (...args: unknown[]) => {
    sent.notices.push(["decided", ...args]);
  }),
  noticeSubject: vi.fn(async (...args: unknown[]) => {
    sent.notices.push(["subject", ...args]);
  })
}));

vi.mock("../../src/services/hr-documents/document-notices.js", () => ({ noticeHrDocumentDecided: vi.fn(async () => undefined) }));

// Loaded BEFORE any reset: the production registration, as app.ts gets it.
await import("../../src/services/hr-change/handlers/index.js");
const registry = await import("../../src/services/hr-change/registry.js");
const registeredAtLoad = registry.hrChangeHandler("DOCUMENT_CHANGE");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const purge = await import("../../src/services/hr-documents/document-purge.handler.js");
const change = await import("../../src/services/hr-documents/document-change.handler.js");
const worker = await import("../../src/workers/hr-change-expiry.worker.js");
const docs = await import("../../src/services/hr-documents/document.service.js");
const { setHrDocumentsDirForTests, writeHrDocumentFile } = await import("../../src/services/hr-documents/document-store.js");

const ORG = "5b7c9d1e-2f3a-4b5c-8d6e-7f8a9b0c1d2e";
const REASON = "The first scan is hard to read";
const LABEL = "Test masters";
const T_PAN = "b1000000-0000-4000-8000-000000000001";
const T_DEGREE = "b1000000-0000-4000-8000-000000000002";
const T_MEDICAL = "b1000000-0000-4000-8000-000000000003";
const MEDICAL_NAME = "Test fitness certificate";
const SENS = "hr:documents:sensitive";

let world: HrChangeWorld;
let client: Record<string, any>;
let storeDir: string;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const ASHA = () => actor("asha", permissionsOf("EMPLOYEE"));
const HAL = () => actor("hal", permissionsOf("HR"));
const HUGO_NO_SENS = () => actor("hugo", ["hr:view", "hr:manage"]);
const HOPE_VIEW_ONLY = () => actor("hope", ["hr:view"]);
const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
const HUGH = () => actor("hugh", permissionsOf("HR_ADMIN"));
const EVE = () => actor("eve", permissionsOf("EMPLOYEE"));
const MONA_MANAGER = () => actor("mona", permissionsOf("MANAGER"));
/** An approver whose (custom) role lacks the documents key. */
const HANA_NO_SENS = () => actor("hana", ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view"]);
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% TS-PLAINTEXT-MARKER ${tag}\n%%EOF\n`, "latin1");
const docRow = (id: string) => world.hrDocument.find((d) => d.id === id)!;
const requestRow = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
type Who = ReturnType<typeof actor>;
/** What the audit rows, notices and logs must never hold: the file's own name, its words, the label, the type. */
const ORIGINAL_NAME = "DEGREE_ABCDE1234F.pdf";
const replace = (who: Who, documentId: string, tag = "new copy", fields: Record<string, unknown> = {}) =>
  run(() => change.requestHrDocumentReplace(who, documentId, { buffer: pdf(tag), originalName: ORIGINAL_NAME, fields: { reason: REASON, ...fields } }));
const remove = (who: Who, documentId: string) => run(() => change.requestHrDocumentRemoval(who, documentId, { reason: REASON }));
const behind = (who: Who, requestId: string) => run(() => change.getHrDocumentChange(who, requestId));
const proposals = () => world.hrDocument.filter((d) => typeof d.proposedFor === "string");
const mine = () => run(() => docs.listHrDocuments(ASHA(), "asha", "self", {}));
const approve = (who: ReturnType<typeof actor>, id: string) => run(() => engine.approveHrChangeRequest(who, id, { payloadHash: requestRow(id).payloadHash }));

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

/** A document with a REAL encrypted file in the store (the env ring), as an upload leaves it. */
async function addStoredDoc(over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  const sealed = await run(() => writeHrDocumentFile(id, pdf(id)));
  world.hrDocument.push({
    id,
    userId: "asha",
    preJoinerId: null,
    typeId: T_DEGREE,
    fileName: `degree-certificate-2026-12-01.pdf`,
    mime: "application/pdf",
    sizeBytes: sealed.sizeBytes,
    sha256: sealed.sha256,
    storageKey: sealed.storageKey,
    dataKeyEnc: sealed.dataKeyEnc,
    status: "VERIFIED",
    rejectReason: null,
    expiresOn: null,
    label: null,
    proposedFor: null,
    version: 1,
    isCurrent: true,
    versionGroupId: id,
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

const fileOf = (id: string) => path.join(storeDir, ORG, `${id}.bin`);

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-doc-change-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(async () => {
  gate.coreOn = true;
  gate.docsOn = true;
  gate.fallback = false;
  sent.notices = [];
  await fsp.rm(path.join(storeDir, ORG), { recursive: true, force: true });
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hugo", role: "HR", name: "Hugo Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "hugh", role: "HR_ADMIN", name: "Hugh Test" });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test" });
  addHrUser(world, { id: "mona", role: "MANAGER", name: "Mona Test" });
  world.user.find((u) => u.id === "asha")!.managerId = "mona";
  addType(T_PAN, "PAN card", { category: "IDENTITY", sensitive: true });
  addType(T_DEGREE, "Degree certificate", { category: "EDUCATION" });
  addType(T_MEDICAL, MEDICAL_NAME, { category: "MEDICAL", sensitive: true });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(purge.DOCUMENT_PURGE_HANDLER);
  registry.registerHrChangeHandler(change.DOCUMENT_CHANGE_HANDLER);
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  registry.resetHrChangeHandlersForTests();
});

describe("asking for a replacement (R4, R5, R6)", () => {
  it("the new file is stored at once as a proposal and the document stays as it was; the inbox has fixed words and ids only", async () => {
    const id = await addStoredDoc({ label: LABEL });
    const view = await replace(ASHA(), id);
    expect(view).toMatchObject({ kind: "DOCUMENT_CHANGE", status: "PENDING", field: id, fieldLabel: "HR document", beforeMasked: "Document on file", afterMasked: "New copy", subject: { id: "asha" }, maker: { id: "asha" } });
    expect(proposals()).toHaveLength(1);
    const [p] = proposals();
    expect(p).toMatchObject({ proposedFor: id, isCurrent: false, versionGroupId: null, status: "PENDING", userId: "asha", uploadedById: "asha", typeId: T_DEGREE });
    expect(p.label ?? null).toBeNull();
    expect(fs.existsSync(fileOf(p.id as string))).toBe(true);
    expect(docRow(id)).toMatchObject({ isCurrent: true, status: "VERIFIED", deletedAt: null });

    // Revealed: ids only.
    expect(await run(() => engine.revealHrChangeRequest(HANA(), view.id))).toEqual({ before: `document ${id}`, after: `replace ${id} ${p.id}` });
    const row = Object.fromEntries(Object.entries(requestRow(view.id)).filter(([key]) => key !== "payloadEnc" && key !== "beforeEnc" && key !== "reasonEnc"));
    const everything = JSON.stringify([view, row, world.auditLog, sent.notices, logged]);
    for (const leak of [LABEL, ORIGINAL_NAME, "Degree certificate", "EDUCATION", "TS-PLAINTEXT-MARKER", T_DEGREE]) expect(everything).not.toContain(leak);
    expect(sent.notices.length).toBeGreaterThan(0);
    expect(world.auditLog.filter((a) => a.action === "hr.document_change_proposed").map((a) => [a.entityId, a.actorId, a.metadata])).toEqual([[p.id, "asha", { subjectUserId: "asha", documentId: p.id }]]);
    expect(registeredAtLoad).toMatchObject({ kind: "DOCUMENT_CHANGE" });
    expect(change.DOCUMENT_CHANGE_HANDLER).toMatchObject({ module: "documents", sensitive: false, viewPermission: SENS });
  });

  it("the proposal is in no list, queue, count or history; the document says what waits and who may cancel it", async () => {
    const id = await addStoredDoc();
    const queued = await run(() => docs.countHrDocumentQueue(HAL()));
    const view = await replace(ASHA(), id);
    const [p] = proposals();
    const [own, ...others] = await mine();
    expect(others).toEqual([]);
    expect(own).toMatchObject({ id, changeRequest: { id: view.id, action: "REPLACE", proposedDocumentId: p.id, canCancel: true }, can: { newVersion: false, requestReplace: false, requestRemoval: false } });
    const forHr = await run(() => docs.listHrDocuments(HAL(), "asha", "hr", { includeDeleted: "true" }));
    expect(forHr.map((d) => d.id)).toEqual([id]);
    expect(forHr[0]).toMatchObject({ changeRequest: { id: view.id, canCancel: false }, can: { newVersion: true, delete: true } });
    // Without the documents key nobody learns that a change waits.
    expect((await run(() => docs.listHrDocuments(HUGO_NO_SENS(), "asha", "hr", {})))[0].changeRequest).toBeNull();
    expect((await run(() => docs.listHrDocumentQueue(HAL(), {}))).items).toEqual([]);
    expect(await run(() => docs.countHrDocumentQueue(HAL()))).toBe(queued);
    expect((await run(() => docs.listHrDocumentVersions(HAL(), id))).map((v) => v.id)).toEqual([id]);
  });

  it("its owner and whoever may see and decide the request open it, audited; another employee, the manager and hr:view alone get 404 for both", async () => {
    const id = await addStoredDoc();
    const view = await replace(ASHA(), id, "for review");
    const proposedId = proposals()[0].id as string;
    for (const who of [ASHA(), HAL(), HANA()]) {
      expect((await run(() => docs.downloadHrDocument(who, proposedId))).bytes.equals(pdf("for review")), who.id).toBe(true);
      const both = await behind(who, view.id);
      expect([both.action, both.current?.id, both.proposed?.id, both.proposed?.can.download], who.id).toEqual(["REPLACE", id, proposedId, true]);
      // Opening is all a proposal allows.
      expect(Object.entries(both.proposed!.can).filter(([, on]) => on)).toEqual([["download", true]]);
    }
    expect(world.auditLog.filter((a) => a.action === "hr.document_viewed" && a.entityId === proposedId)).toHaveLength(3);
    for (const who of [EVE(), MONA_MANAGER(), actor("adam", permissionsOf("ADMIN"))]) {
      expect((await refusedWith(run(() => docs.downloadHrDocument(who, proposedId)))).code, who.id).toBe("HR_DOCUMENT_NOT_FOUND");
      const e = await refusedWith(behind(who, view.id));
      expect([e.statusCode, e.code], who.id).toEqual([404, "HR_REQUEST_NOT_FOUND"]);
    }
    expect((await refusedWith(run(() => docs.downloadHrDocument(HOPE_VIEW_ONLY(), proposedId)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // A request of another kind has no documents.
    const purgeRequest = await run(() => purge.requestHrDocumentPurge(HAL(), id, { reason: REASON }));
    expect((await refusedWith(behind(HANA(), purgeRequest.id))).code).toBe("HR_REQUEST_NOT_FOUND");
  });

  it("no ordinary action works on a proposal: 404, and it stays as it was", async () => {
    const id = await addStoredDoc();
    await replace(ASHA(), id);
    const proposedId = proposals()[0].id as string;
    const before = { ...docRow(proposedId) };
    const attempts = [
      () => docs.verifyHrDocument(HAL(), proposedId),
      () => docs.rejectHrDocument(HAL(), proposedId, { reason: REASON }),
      () => docs.deleteHrDocument(HAL(), proposedId),
      () => docs.undeleteHrDocument(HAL(), proposedId),
      () => docs.restoreHrDocumentVersion(HAL(), proposedId),
      () => docs.listHrDocumentVersions(HAL(), proposedId),
      () => docs.uploadHrDocumentVersion(HAL(), proposedId, { buffer: pdf("x"), originalName: ORIGINAL_NAME, fields: {} }),
      () => purge.requestHrDocumentPurge(HAL(), proposedId, { reason: REASON }),
      () => change.requestHrDocumentRemoval(ASHA(), proposedId, { reason: REASON })
    ];
    for (const attempt of attempts) expect((await refusedWith(run(attempt as () => Promise<unknown>))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect(docRow(proposedId)).toEqual(before);
  });

  it("who may ask: the owner, of a live document employees may upload, that is not rejected, once; refused before any file is written", async () => {
    const id = await addStoredDoc();
    const files = () => fs.readdirSync(path.join(storeDir, ORG)).length;
    const stored = files();
    const answers = async (who: Who, documentId: string) => [(await refusedWith(replace(who, documentId))).code, (await refusedWith(remove(who, documentId))).code];
    expect(await answers(EVE(), id)).toEqual(["HR_DOCUMENT_NOT_FOUND", "HR_DOCUMENT_NOT_FOUND"]);
    expect(await answers(MONA_MANAGER(), id)).toEqual(["HR_DOCUMENT_NOT_FOUND", "HR_DOCUMENT_NOT_FOUND"]);
    expect(await answers(HAL(), id)).toEqual(["HR_DOCUMENT_FORBIDDEN", "HR_DOCUMENT_FORBIDDEN"]);
    expect(await answers(ASHA(), randomUUID())).toEqual(["HR_DOCUMENT_NOT_FOUND", "HR_DOCUMENT_NOT_FOUND"]);
    docRow(id).status = "REJECTED";
    expect(await answers(ASHA(), id)).toEqual(["HR_DOCUMENT_FORBIDDEN", "HR_DOCUMENT_FORBIDDEN"]);
    docRow(id).status = "PENDING";
    const type = world.hrDocumentType.find((t) => t.id === T_DEGREE)!;
    type.employeeCanUpload = false;
    expect(await answers(ASHA(), id)).toEqual(["HR_DOCUMENT_FORBIDDEN", "HR_DOCUMENT_FORBIDDEN"]);
    type.employeeCanUpload = true;
    gate.docsOn = false;
    expect(await answers(ASHA(), id)).toEqual(["HRMS_MODULE_OFF", "HRMS_MODULE_OFF"]);
    gate.docsOn = true;
    await expect(replace(ASHA(), id, "x", { reason: "a" })).rejects.toMatchObject({ name: "ZodError" });
    // Nobody could decide: said before the file is stored.
    for (const u of world.user) if (["hana", "hugh"].includes(u.id as string)) u.status = "INACTIVE";
    expect((await refusedWith(replace(ASHA(), id))).code).toBe("HR_NO_CHECKER");
    for (const u of world.user) u.status = "ACTIVE";
    expect([files(), proposals().length, world.hrChangeRequest.length]).toEqual([stored, 0, 0]);

    await remove(ASHA(), id);
    expect(await answers(ASHA(), id)).toEqual(["HR_REQUEST_PENDING", "HR_REQUEST_PENDING"]);
    // The rejected-document route is closed too while a change waits.
    docRow(id).status = "REJECTED";
    expect((await refusedWith(run(() => docs.uploadHrDocumentVersion(ASHA(), id, { buffer: pdf("x"), originalName: ORIGINAL_NAME, fields: {} })))).code).toBe("HR_REQUEST_PENDING");
    expect([files(), proposals().length]).toEqual([stored, 0]);
  });

  it("a request that is refused after the file was stored takes the file with it", async () => {
    const id = await addStoredDoc();
    const create = client.hrDocument.create;
    client.hrDocument.create = async (args: unknown) => {
      const made = await create(args);
      docRow(id).deletedAt = new Date(); // HR deletes the document between the two steps
      return made;
    };
    expect((await refusedWith(replace(ASHA(), id))).code).toBe("HR_BEFORE_CHANGED");
    client.hrDocument.create = create;
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(proposals()).toHaveLength(1);
    expect(proposals()[0]).toMatchObject({ dataKeyEnc: null, sha256: null, purgedAt: expect.any(Date) });
  });
});

describe("the decision (R7, R8)", () => {
  it("approve: the new copy is the next version, checked by the approver, with the same label; the old one stays in the history", async () => {
    const id = await addStoredDoc({ label: LABEL });
    const view = await replace(ASHA(), id, "approved");
    const proposedId = proposals()[0].id as string;
    expect((await approve(HANA(), view.id)).status).toBe("APPROVED");
    expect(docRow(proposedId)).toMatchObject({ proposedFor: null, isCurrent: true, version: 2, versionGroupId: id, label: LABEL, status: "VERIFIED", decidedById: "hana", decidedAt: expect.any(Date) });
    expect(docRow(id)).toMatchObject({ isCurrent: false, deletedAt: null });
    expect((await mine()).map((d) => [d.id, d.label, d.changeRequest])).toEqual([[proposedId, LABEL, null]]);
    expect((await run(() => docs.listHrDocumentVersions(HAL(), proposedId))).map((v) => v.version)).toEqual([2, 1]);
    expect(world.auditLog.filter((a) => a.action === "hr.document_replaced").map((a) => [a.actorId, a.metadata])).toEqual([["hana", { subjectUserId: "asha", documentId: proposedId, requestId: view.id }]]);
    expect(JSON.stringify([world.auditLog, sent.notices, logged])).not.toContain(LABEL);
  });

  it("approve: a type that needs no check stays NOT_REQUIRED", async () => {
    world.hrDocumentType.find((t) => t.id === T_DEGREE)!.requiresVerification = false;
    const id = await addStoredDoc({ status: "NOT_REQUIRED" });
    const view = await replace(ASHA(), id);
    expect(proposals()[0].status).toBe("PENDING");
    const proposedId = proposals()[0].id as string;
    await approve(HANA(), view.id);
    expect(docRow(proposedId).status).toBe("NOT_REQUIRED");
  });

  it("the person who asked cannot decide it, even with hr:approve", async () => {
    const id = await addStoredDoc({ userId: "hana", uploadedById: "hana" });
    const view = await run(() => change.requestHrDocumentRemoval(HANA(), id, { reason: REASON }));
    await refusedWith(approve(HANA(), view.id));
    expect(docRow(id).deletedAt).toBeNull();
    await approve(HUGH(), view.id);
    expect(docRow(id).deletedById).toBe("hugh");
  });

  it("reject, cancel and expiry: the new copy is unreadable in the same step, the document is untouched, and they may ask again", async () => {
    const id = await addStoredDoc();
    const before = { ...docRow(id) };
    const closers: Array<[string, (requestId: string) => Promise<unknown>]> = [
      ["REJECTED", (r) => run(() => engine.rejectHrChangeRequest(HANA(), r, { note: "The scan is cut off" }))],
      ["CANCELLED", (r) => run(() => engine.cancelHrChangeRequest(ASHA(), r, {}))],
      ["EXPIRED", (r) => run(() => engine.expireDueHrChangeRequests(new Date(requestRow(r).expiresAt.getTime() + 1000)))]
    ];
    for (const [status, close] of closers) {
      const view = await replace(ASHA(), id, status);
      const proposedId = proposals().find((p) => p.purgedAt === null)!.id as string;
      await close(view.id);
      expect(requestRow(view.id).status, status).toBe(status);
      expect(docRow(proposedId), status).toMatchObject({ dataKeyEnc: null, sha256: null, label: null, purgedAt: expect.any(Date) });
      expect(docRow(id), status).toEqual(before);
      for (const who of [ASHA(), HANA()]) expect((await refusedWith(run(() => docs.downloadHrDocument(who, proposedId)))).code, status).toBe("HR_DOCUMENT_NOT_FOUND");
      expect(await behind(ASHA(), view.id), status).toMatchObject({ action: "REPLACE", current: { id }, proposed: null });
      // The daily sweep takes the bytes.
      await run(() => worker.sweepPurgedDocumentFiles());
      expect(fs.existsSync(fileOf(proposedId)), status).toBe(false);
    }
    expect(fs.existsSync(fileOf(id))).toBe(true);
    expect((await mine())[0]).toMatchObject({ id, changeRequest: null, can: { requestReplace: true, requestRemoval: true } });
  });

  it("a new request that finds a lapsed one closes it and takes only the lapsed one's file", async () => {
    const id = await addStoredDoc();
    const first = await replace(ASHA(), id, "first");
    const old = proposals()[0].id as string;
    // Lapsed, and the hourly sweep has not come by.
    const past = Date.now() - 60_000;
    requestRow(first.id).createdAt = new Date(past - 1000);
    docRow(old).createdAt = new Date(past - 2000);
    requestRow(first.id).expiresAt = new Date(past);
    const second = await replace(ASHA(), id, "second");
    expect(requestRow(first.id).status).toBe("EXPIRED");
    expect(docRow(old).purgedAt).toBeInstanceOf(Date);
    const fresh = proposals().find((p) => p.id !== old)!;
    expect(fresh).toMatchObject({ purgedAt: null, dataKeyEnc: expect.any(String) });
    expect((await mine())[0].changeRequest).toMatchObject({ id: second.id, proposedDocumentId: fresh.id });
    await approve(HANA(), second.id);
    expect((await mine()).map((d) => d.id)).toEqual([fresh.id]);
  });

  it("remove: approval deletes every version, HR can bring them back; a rejection leaves them", async () => {
    const id = await addStoredDoc();
    const v2 = await run(() => docs.uploadHrDocumentVersion(HAL(), id, { buffer: pdf("v2"), originalName: ORIGINAL_NAME, fields: {} }));
    const asked = await remove(ASHA(), v2.id);
    expect(asked).toMatchObject({ afterMasked: "Removed" });
    expect((await mine())[0].changeRequest).toMatchObject({ action: "REMOVE", proposedDocumentId: null });
    expect(await behind(HANA(), asked.id)).toMatchObject({ action: "REMOVE", current: { id: v2.id }, proposed: null });
    await run(() => engine.rejectHrChangeRequest(HANA(), asked.id, { note: "Needed for the audit" }));
    expect(docRow(v2.id).deletedAt).toBeNull();

    const again = await remove(ASHA(), v2.id);
    await approve(HANA(), again.id);
    for (const d of [id, v2.id]) expect(docRow(d)).toMatchObject({ deletedById: "hana", deletedAt: expect.any(Date), purgedAt: null });
    expect(await mine()).toEqual([]);
    expect(world.auditLog.filter((a) => a.action === "hr.document_deleted").map((a) => a.metadata)).toEqual([{ subjectUserId: "asha", documentId: v2.id, requestId: again.id }]);
    await run(() => docs.undeleteHrDocument(HAL(), v2.id));
    expect((await mine()).map((d) => d.id)).toEqual([v2.id]);
  });

  it("HR replaced or deleted the document meanwhile: approving is 409 HR_BEFORE_CHANGED and writes nothing; it can still be rejected", async () => {
    const id = await addStoredDoc();
    const stale = await replace(ASHA(), id, "asha's");
    const proposedId = proposals()[0].id as string;
    const byHr = await run(() => docs.uploadHrDocumentVersion(HAL(), id, { buffer: pdf("hr's"), originalName: ORIGINAL_NAME, fields: {} }));
    const e = await refusedWith(approve(HANA(), stale.id));
    expect([e.statusCode, e.code]).toEqual([409, "HR_BEFORE_CHANGED"]);
    expect(docRow(proposedId)).toMatchObject({ proposedFor: id, purgedAt: null });
    expect((await mine()).map((d) => d.id)).toEqual([byHr.id]);
    await run(() => engine.rejectHrChangeRequest(HANA(), stale.id, { note: "HR already replaced it" }));
    expect(docRow(proposedId).purgedAt).toBeInstanceOf(Date);

    const removal = await remove(ASHA(), byHr.id);
    await run(() => docs.deleteHrDocument(HAL(), byHr.id));
    expect((await refusedWith(approve(HANA(), removal.id))).code).toBe("HR_BEFORE_CHANGED");
  });

  it("a medical document's request is hidden from an approver without hr:documents:sensitive", async () => {
    const id = await addStoredDoc({ typeId: T_MEDICAL });
    const view = await remove(ASHA(), id);
    const blind = HANA_NO_SENS();
    for (const attempt of [() => engine.getHrChangeRequestView(blind, view.id), () => engine.approveHrChangeRequest(blind, view.id, { payloadHash: requestRow(view.id).payloadHash }), () => change.getHrDocumentChange(blind, view.id)]) {
      expect((await refusedWith(run(attempt as () => Promise<unknown>))).code).toBe("HR_REQUEST_NOT_FOUND");
    }
    for (const scope of ["waiting", "mine"]) expect(JSON.stringify(await run(() => engine.listHrChangeRequests(blind, { scope })))).not.toContain(view.id);
    expect((await behind(HUGH(), view.id)).current?.id).toBe(id);
  });
});

describe("the daily sweep of proposals nobody asked about (R8)", () => {
  it("shreds one that is an hour old with no waiting request, and leaves a young one, a waiting one and an approved one", async () => {
    const id = await addStoredDoc();
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const crash = await addStoredDoc({ proposedFor: id, isCurrent: false, versionGroupId: null, status: "PENDING", createdAt: old });
    const young = await addStoredDoc({ proposedFor: id, isCurrent: false, versionGroupId: null, status: "PENDING", createdAt: new Date() });
    const other = await addStoredDoc();
    await replace(ASHA(), other, "waits");
    const waiting = proposals().find((p) => p.proposedFor === other)!;
    waiting.createdAt = old;
    expect(await run(() => worker.sweepUnrequestedProposals())).toBe(1);
    expect(docRow(crash)).toMatchObject({ dataKeyEnc: null, purgedAt: expect.any(Date) });
    for (const kept of [young, waiting.id as string, id, other]) expect(docRow(kept).purgedAt).toBeNull();
    // Nothing left to do.
    expect(await run(() => worker.sweepUnrequestedProposals())).toBe(0);
    // One that an approval turned into a version meanwhile is never touched.
    const raced = await addStoredDoc({ proposedFor: id, isCurrent: false, versionGroupId: null, status: "PENDING", createdAt: old });
    const findFirst = client.hrChangeRequest.findFirst;
    client.hrChangeRequest.findFirst = async (args: unknown) => {
      Object.assign(docRow(raced), { proposedFor: null, isCurrent: true });
      return findFirst(args);
    };
    expect(await run(() => worker.sweepUnrequestedProposals())).toBe(0);
    client.hrChangeRequest.findFirst = findFirst;
    expect(docRow(raced)).toMatchObject({ isCurrent: true, purgedAt: null });
  });

  it("a failure is logged by code, never thrown", async () => {
    client.hrDocument.findMany = async () => {
      throw Object.assign(new Error("driver said TS-PLAINTEXT-MARKER"), { code: "ECONNRESET" });
    };
    expect(await run(() => worker.sweepUnrequestedProposals())).toBe(0);
    expect(logged.join("\n")).toContain("ECONNRESET");
    expect(logged.join("\n")).not.toContain("TS-PLAINTEXT-MARKER");
  });
});
