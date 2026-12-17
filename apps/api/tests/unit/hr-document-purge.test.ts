/**
 * HRMS phase 3a (plan 3a Task 7; D10, D7, D8): the DOCUMENT_PURGE maker-checker handler
 * (services/hr-documents/document-purge.handler.ts), driven through the REAL engine
 * (services/hr-change/hr-change.service.ts) against the in-memory tenant of
 * tests/helpers/hr-change-world.ts, through the REAL tenant context and the REAL encrypted store (a
 * temp directory, the throwaway HR_DATA_KEYS ring of vitest.config.ts). Also the purged-file sweep, and
 * the engine's view rule for this kind: a viewer without hr:documents:sensitive never sees a purge
 * request (its field is a document id, and a MEDICAL document's very existence is hidden from them).
 *
 * The production handler is registered after resetHrChangeHandlersForTests(), as every engine test
 * resets first. The HRMS gate is mocked with mutable switches; the engine's notices are captured, not
 * sent. Invented people, types and files only.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, roleId, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { makeTestHandler } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true, fallback: false }));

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
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: gate.fallback }))
  };
});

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
const registeredAtLoad = registry.hrChangeHandler("DOCUMENT_PURGE");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const purge = await import("../../src/services/hr-documents/document-purge.handler.js");
const docs = await import("../../src/services/hr-documents/document.service.js");
const { setHrDocumentsDirForTests, writeHrDocumentFile } = await import("../../src/services/hr-documents/document-store.js");

const ORG = "5b7c9d1e-2f3a-4b5c-8d6e-7f8a9b0c1d2e";
const REASON = "Unmasked copy uploaded by mistake";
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
/** An approver whose (custom) role lacks the documents key. */
const HANA_NO_SENS = () => actor("hana", ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view"]);
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% TS-PLAINTEXT-MARKER ${tag}\n%%EOF\n`, "latin1");
const docRow = (id: string) => world.hrDocument.find((d) => d.id === id)!;
const requestRow = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const ask = (who: ReturnType<typeof actor>, documentId: string, reason = REASON) => run(() => purge.requestHrDocumentPurge(who, documentId, { reason }));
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
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, world.hrDocument.length)),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...over
  });
  return id;
}

const fileOf = (id: string) => path.join(storeDir, ORG, `${id}.bin`);

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-doc-purge-"));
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
  addType(T_PAN, "PAN card", { category: "IDENTITY", sensitive: true });
  addType(T_DEGREE, "Degree certificate", { category: "EDUCATION" });
  addType(T_MEDICAL, MEDICAL_NAME, { category: "MEDICAL", sensitive: true });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(purge.DOCUMENT_PURGE_HANDLER);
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

describe("DOCUMENT_PURGE: request and apply", () => {
  it("HR requests a purge with a reason; an HR admin approves; dataKeyEnc and sha256 are null, purgedAt set, deletedAt set (Review Focus 2)", async () => {
    const id = await addStoredDoc();
    const view = await ask(HAL(), id);
    expect(view).toMatchObject({ kind: "DOCUMENT_PURGE", status: "PENDING", field: id, fieldLabel: "Document file", subject: { id: "asha" }, maker: { id: "hal" } });
    expect(docRow(id).dataKeyEnc).toEqual(expect.any(String));
    // A free-text reject reason HR may have typed an ID number into goes with the purge.
    docRow(id).rejectReason = "Unmasked copy, number 1234 5678 9012";

    const decided = await approve(HANA(), view.id);
    expect(decided).toMatchObject({ status: "APPROVED", checker: { id: "hana" } });
    const row = docRow(id);
    expect(row).toMatchObject({ dataKeyEnc: null, sha256: null, rejectReason: null, purgedById: "hana", deletedById: "hana" });
    expect(row.purgedAt).toBeInstanceOf(Date);
    expect(row.deletedAt).toBeInstanceOf(Date);
    // The bytes stay until the daily sweep (the engine has no after-commit hook), unreadable from now on.
    expect(row.storageKey).toBe(`${ORG}/${id}.bin`);
    expect(fs.existsSync(fileOf(id))).toBe(true);
    const audits = world.auditLog.filter((a) => a.action === "hr.document_purged");
    expect(audits.map((a) => [a.entity, a.entityId, a.actorId])).toEqual([["HrDocument", id, "hana"]]);
    expect(audits[0].metadata).toEqual({ subjectUserId: "asha", documentId: id, requestId: view.id });

    // An already deleted document keeps who deleted it and when.
    const deletedAt = new Date("2026-12-05T00:00:00Z");
    const gone = await addStoredDoc({ deletedAt, deletedById: "hal" });
    const second = await ask(HAL(), gone);
    await approve(HANA(), second.id);
    expect(docRow(gone)).toMatchObject({ dataKeyEnc: null, sha256: null, purgedById: "hana", deletedAt, deletedById: "hal" });
  });

  it("after the approval the download is 404 and the document is gone from every list, for the owner too", async () => {
    const id = await addStoredDoc();
    expect((await run(() => docs.downloadHrDocument(ASHA(), id))).bytes.equals(pdf(id))).toBe(true);
    const view = await ask(HAL(), id);
    await approve(HANA(), view.id);
    for (const who of [ASHA(), HAL(), HANA()]) {
      const e = await refusedWith(run(() => docs.downloadHrDocument(who, id)));
      expect([e.statusCode, e.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    }
    expect(await run(() => docs.listHrDocuments(ASHA(), "asha", "self", {}))).toEqual([]);
    expect(await run(() => docs.listHrDocuments(HAL(), "asha", "hr", { includeDeleted: "true" }))).toEqual([]);
    expect((await run(() => docs.listHrDocumentQueue(HAL(), {}))).items).toEqual([]);
  });

  it("the subject cannot be the maker (HR_NOT_MAKER), even holding hr:manage; the 1b checker rules apply unchanged", async () => {
    const halsOwn = await addStoredDoc({ userId: "hal", uploadedById: "hal" });
    const self = await refusedWith(ask(HAL(), halsOwn));
    expect([self.statusCode, self.code]).toEqual([403, "HR_NOT_MAKER"]);
    expect(world.hrChangeRequest).toHaveLength(0);

    // Without hr:manage: 403; without hr:view the document is the 404 of an unknown id.
    const id = await addStoredDoc();
    expect((await refusedWith(ask(HOPE_VIEW_ONLY(), id))).code).toBe("HR_DOCUMENT_FORBIDDEN");
    expect((await refusedWith(ask(ASHA(), id))).code).toBe("HR_DOCUMENT_NOT_FOUND");

    // An HR admin asks: they cannot decide it themselves, the subject cannot see it, another HR admin decides.
    const view = await ask(HANA(), id);
    expect((await refusedWith(approve(HANA(), view.id))).code).toBe("HR_SELF_MAKER");
    expect((await refusedWith(approve(ASHA(), view.id))).code).toBe("HR_REQUEST_NOT_FOUND");
    expect((await refusedWith(approve(HAL(), view.id))).code).toBe("HR_NOT_CHECKER");
    await approve(HUGH(), view.id);
    expect(docRow(id).purgedById).toBe("hugh");
  });

  it("a second purge request for the same document is 409 HR_REQUEST_PENDING; a purge of an already purged document is 404 at create", async () => {
    const id = await addStoredDoc();
    const first = await ask(HAL(), id);
    const twice = await refusedWith(ask(HANA(), id));
    expect([twice.statusCode, twice.code]).toEqual([409, "HR_REQUEST_PENDING"]);
    await approve(HANA(), first.id);
    for (const who of [HAL(), HANA()]) {
      const again = await refusedWith(ask(who, id));
      expect([again.statusCode, again.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    }
    expect(world.hrChangeRequest).toHaveLength(1);
    // An unknown or malformed id is the same 404.
    for (const bad of [randomUUID(), "not-a-document", ""]) expect((await refusedWith(ask(HAL(), bad))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    // The reason is checked first and says nothing about any document.
    await expect(ask(HAL(), id, "x")).rejects.toMatchObject({ name: "ZodError" });
  });

  it("an approval that meets a document purged since the request is refused and writes nothing", async () => {
    const id = await addStoredDoc();
    const view = await ask(HAL(), id);
    // Something shredded it behind the engine's back (no second request can: the pending key holds).
    Object.assign(docRow(id), { purgedAt: new Date(), purgedById: "hugh", dataKeyEnc: null, sha256: null });
    const e = await refusedWith(approve(HANA(), view.id));
    expect([e.statusCode, e.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    expect(requestRow(view.id).status).toBe("PENDING");
    expect(world.auditLog.filter((a) => a.action === "hr.document_purged")).toHaveLength(0);
    // The apply's own conditional update is the last word: a row it cannot claim is 409 HR_DOCUMENT_DECIDED.
    Object.assign(docRow(id), { purgedAt: null, purgedById: null });
    const realUpdateMany = client.hrDocument.updateMany;
    client.hrDocument.updateMany = vi.fn(async () => ({ count: 0 }));
    const lost = await refusedWith(approve(HANA(), view.id));
    expect([lost.statusCode, lost.code]).toEqual([409, "HR_DOCUMENT_DECIDED"]);
    client.hrDocument.updateMany = realUpdateMany;
    expect(requestRow(view.id).status).toBe("PENDING");
  });

  it("the request's masks are 'Document file' and 'Deleted for good'; no type name, category or file name in the row, view, audit or notices", async () => {
    const id = await addStoredDoc({ typeId: T_MEDICAL, fileName: "test-fitness-certificate-2026-12-01.pdf" });
    const view = await ask(HAL(), id);
    expect(view).toMatchObject({ fieldLabel: "Document file", beforeMasked: "Document file", afterMasked: "Deleted for good" });
    await approve(HANA(), view.id);
    // The revealed values are ids only, too.
    const revealed = await run(() => engine.revealHrChangeRequest(HANA(), view.id));
    expect(revealed).toEqual({ before: `document ${id}`, after: `purge ${id}` });
    const decidedView = await run(() => engine.getHrChangeRequestView(HANA(), view.id));
    // The row as stored, minus its two sealed columns (ciphertext).
    const row = Object.fromEntries(Object.entries(requestRow(view.id)).filter(([key]) => key !== "payloadEnc" && key !== "beforeEnc"));
    const everything = JSON.stringify([view, decidedView, row, world.auditLog, sent.notices, logged]);
    for (const leak of [MEDICAL_NAME, "MEDICAL", "fitness", "test-fitness-certificate", "TS-PLAINTEXT-MARKER", T_MEDICAL]) expect(everything).not.toContain(leak);
    expect(sent.notices.length).toBeGreaterThan(0);
    // sensitive: false: no subject notice at request or approval (D10).
    expect(sent.notices.filter((n) => (n as unknown[])[0] === "subject")).toEqual([]);
    expect(purge.DOCUMENT_PURGE_HANDLER).toMatchObject({ kind: "DOCUMENT_PURGE", module: "documents", sensitive: false });
  });

  it("a purge of a locked restricted document by HR without hr:documents:sensitive is 403; of a hidden MEDICAL one is 404", async () => {
    const pan = await addStoredDoc({ typeId: T_PAN });
    const medical = await addStoredDoc({ typeId: T_MEDICAL });
    const locked = await refusedWith(ask(HUGO_NO_SENS(), pan));
    expect([locked.statusCode, locked.code]).toEqual([403, "HR_DOCUMENT_RESTRICTED"]);
    const hidden = await refusedWith(ask(HUGO_NO_SENS(), medical));
    expect([hidden.statusCode, hidden.code, hidden.message]).toEqual([404, "HR_DOCUMENT_NOT_FOUND", "Document not found."]);
    expect(world.hrChangeRequest).toHaveLength(0);
    // An ordinary document: HR without the documents key may ask.
    const degree = await addStoredDoc();
    expect((await ask(HUGO_NO_SENS(), degree)).status).toBe("PENDING");
  });

  it("documents off: the purge request and the approval are refused with the module code (Review Focus 3)", async () => {
    const id = await addStoredDoc();
    const view = await ask(HAL(), id);
    gate.docsOn = false;
    const make = await refusedWith(ask(HANA(), await addStoredDoc()));
    expect([make.statusCode, make.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    const decide = await refusedWith(approve(HANA(), view.id));
    expect([decide.statusCode, decide.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(docRow(id)).toMatchObject({ purgedAt: null, dataKeyEnc: expect.any(String) });
    // A request stays closable after a downgrade (1b D9).
    expect((await run(() => engine.rejectHrChangeRequest(HANA(), view.id, { note: "Module switched off" }))).status).toBe("REJECTED");
  });

  it("K1: a deactivated subject's document is purged end to end (request, approve, crypto-shred, sweep); an unverified subject's may be asked about too", async () => {
    world.user.find((u) => u.id === "asha")!.status = "INACTIVE";
    const id = await addStoredDoc();
    const view = await ask(HAL(), id);
    expect(view).toMatchObject({ kind: "DOCUMENT_PURGE", status: "PENDING", subject: { id: "asha" } });
    expect((await approve(HANA(), view.id)).status).toBe("APPROVED");
    expect(docRow(id)).toMatchObject({ dataKeyEnc: null, sha256: null, purgedById: "hana", deletedById: "hana" });
    expect(await run(() => purge.sweepPurgedHrDocumentFiles())).toBe(1);
    expect(fs.existsSync(fileOf(id))).toBe(false);
    expect(docRow(id).storageKey).toBeNull();

    addHrUser(world, { id: "pia", role: "EMPLOYEE", name: "Pia Test", status: "PENDING_VERIFICATION" });
    const pias = await addStoredDoc({ userId: "pia", uploadedById: "pia" });
    expect((await ask(HAL(), pias)).status).toBe("PENDING");
  });

  it("K1: a deleted user's or an agent's document is still refused at create (HR_NOT_MAKER), writing nothing", async () => {
    addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", deletedAt: new Date() });
    addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Bot Test", isAgent: true });
    for (const userId of ["gone", "bot"]) {
      const id = await addStoredDoc({ userId, uploadedById: userId });
      const e = await refusedWith(ask(HAL(), id));
      expect([e.statusCode, e.code], userId).toEqual([403, "HR_NOT_MAKER"]);
    }
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("NIT 3: the apply's deletedAt update is pinned to the subject too", async () => {
    const id = await addStoredDoc();
    const view = await ask(HAL(), id);
    const realUpdateMany = client.hrDocument.updateMany;
    const wheres: Array<Record<string, unknown>> = [];
    client.hrDocument.updateMany = vi.fn(async (args: { where: Record<string, unknown> }) => {
      wheres.push(args.where);
      return realUpdateMany(args);
    });
    await approve(HANA(), view.id);
    client.hrDocument.updateMany = realUpdateMany;
    expect(wheres).toHaveLength(2);
    for (const where of wheres) expect(where).toMatchObject({ id, userId: "asha" });
  });

  it("view.purgePending is true while the request is PENDING and false after a reject or cancel", async () => {
    const id = await addStoredDoc();
    const pending = async () => (await run(() => docs.listHrDocuments(HAL(), "asha", "hr", {}))).find((d) => d.id === id)!;
    expect(await pending()).toMatchObject({ purgePending: false, can: { requestPurge: true } });
    const first = await ask(HAL(), id);
    expect(await pending()).toMatchObject({ purgePending: true, can: { requestPurge: false } });
    await run(() => engine.rejectHrChangeRequest(HANA(), first.id, { note: "Keep this copy" }));
    expect(await pending()).toMatchObject({ purgePending: false, can: { requestPurge: true } });
    const second = await ask(HAL(), id);
    expect((await pending()).purgePending).toBe(true);
    await run(() => engine.cancelHrChangeRequest(HAL(), second.id, {}));
    expect((await pending()).purgePending).toBe(false);
    expect(docRow(id).purgedAt).toBeNull();
  });
});

describe("DOCUMENT_PURGE: who sees the requests (carry-over A)", () => {
  it("an approver without hr:documents:sensitive sees no purge request: not in any scope, not in any count, 404 on its id, nothing to reveal or decide", async () => {
    const medical = await addStoredDoc({ typeId: T_MEDICAL });
    const view = await ask(HAL(), medical);
    for (const scope of ["waiting", "pending", "mine", "decided"]) {
      const list = await run(() => engine.listHrChangeRequests(HANA_NO_SENS(), { scope }));
      expect(list.items, scope).toEqual([]);
      expect(list.counts, scope).toEqual({ waiting: 0, pending: 0, mine: 0 });
    }
    for (const attempt of [
      () => engine.getHrChangeRequestView(HANA_NO_SENS(), view.id),
      () => engine.revealHrChangeRequest(HANA_NO_SENS(), view.id),
      () => engine.approveHrChangeRequest(HANA_NO_SENS(), view.id, { payloadHash: requestRow(view.id).payloadHash }),
      () => engine.rejectHrChangeRequest(HANA_NO_SENS(), view.id, { note: "Not mine to see" })
    ]) {
      const e = await refusedWith(run(attempt));
      expect([e.statusCode, e.code]).toEqual([404, "HR_REQUEST_NOT_FOUND"]);
    }
    expect(await run(() => engine.listSubjectHrChanges(HANA_NO_SENS(), "asha", ["DOCUMENT_PURGE"]))).toEqual([]);
    expect(await run(() => engine.hasVisibleHrChangeRequests(HANA_NO_SENS()))).toBe(false);
    // The same person holding the key sees it, counts it and may decide it.
    const full = await run(() => engine.listHrChangeRequests(HANA(), { scope: "waiting" }));
    expect(full.items.map((i) => i.id)).toEqual([view.id]);
    expect(full.counts).toEqual({ waiting: 1, pending: 1, mine: 0 });
    expect(await run(() => engine.hasVisibleHrChangeRequests(HANA()))).toBe(true);
    expect(requestRow(view.id).status).toBe("PENDING");
  });

  it("the maker without the key still sees and may cancel their own request (an ordinary document's)", async () => {
    const degree = await addStoredDoc();
    const view = await ask(HUGO_NO_SENS(), degree);
    const mine = await run(() => engine.listHrChangeRequests(HUGO_NO_SENS(), { scope: "mine" }));
    expect(mine.items.map((i) => i.id)).toEqual([view.id]);
    expect(mine.counts).toMatchObject({ pending: 1, mine: 1 });
    expect((await run(() => engine.cancelHrChangeRequest(HUGO_NO_SENS(), view.id, {}))).status).toBe("CANCELLED");
  });

  it("the requested notice goes only to checkers whose roles hold the documents key", async () => {
    // A custom approver role without the documents key: a checker by the 1b rules, but never told.
    world.role.push({ id: "role-APPROVER_NO_DOCS", name: "APPROVER_NO_DOCS" });
    for (const key of ["hr:view", "hr:approve"]) world.rolePermission.push({ roleId: "role-APPROVER_NO_DOCS", permissionId: `perm-${key}` });
    addHrUser(world, { id: "ann", role: "APPROVER_NO_DOCS", name: "Ann Test" });
    const id = await addStoredDoc();
    await ask(HAL(), id);
    await vi.waitFor(() => expect(sent.notices.some((n) => (n as unknown[])[0] === "requested")).toBe(true));
    const requested = sent.notices.find((n) => (n as unknown[])[0] === "requested") as unknown[];
    expect([...(requested[2] as string[])].sort()).toEqual(["hana", "hugh"]);
  });

  /** Hana and Hugh (HR_ADMIN: approve AND the documents key) leave; Ann's role (ADMIN, here granted
   *  hr:view, hr:manage and hr:approve) approves but lacks the key. */
  function onlyApproverLacksTheKey() {
    for (const u of world.user) if (u.id === "hana" || u.id === "hugh") u.status = "INACTIVE";
    for (const key of ["hr:view", "hr:manage", "hr:approve"]) world.rolePermission.push({ roleId: roleId("ADMIN"), permissionId: `perm-${key}` });
    addHrUser(world, { id: "ann", role: "ADMIN", name: "Ann Test" });
  }
  const BEA = () => actor("bea", permissionsOf("SUPER_ADMIN"));

  it("K2: a checker whose role lacks the documents key is no checker for a purge: the only one is 409 HR_NO_CHECKER", async () => {
    onlyApproverLacksTheKey();
    const id = await addStoredDoc();
    const e = await refusedWith(ask(HAL(), id));
    expect([e.statusCode, e.code]).toEqual([409, "HR_NO_CHECKER"]);
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("K2: with the fallback on, the super admin is the purge's checker: notified, canDecide, in waiting, and approves via the fallback", async () => {
    onlyApproverLacksTheKey();
    addHrUser(world, { id: "bea", role: "SUPER_ADMIN", name: "Bea Test" });
    gate.fallback = true;
    setFallback(world, true);
    const id = await addStoredDoc();
    const view = await ask(HAL(), id);
    await vi.waitFor(() => expect(sent.notices.some((n) => (n as unknown[])[0] === "requested")).toBe(true));
    const requested = sent.notices.find((n) => (n as unknown[])[0] === "requested") as unknown[];
    expect(requested[2]).toEqual(["bea"]);

    const waiting = await run(() => engine.listHrChangeRequests(BEA(), { scope: "waiting" }));
    expect(waiting.items.map((i) => [i.id, i.canDecide])).toEqual([[view.id, true]]);
    expect(waiting.counts).toMatchObject({ waiting: 1, pending: 1 });
    expect((await run(() => engine.getHrChangeRequestView(BEA(), view.id))).canDecide).toBe(true);
    // A kind WITHOUT a viewPermission keeps the hr:approve pool: Ann is its checker, so it is not the
    // super admin's (fallback not needed) and is Ann's.
    registry.registerHrChangeHandler(makeTestHandler());
    const profile = await run(() =>
      engine.createHrChangeRequest(HAL(), { kind: "PROFILE_SENSITIVE", subjectUserId: "asha", payload: { field: "designation", value: "Analyst" }, reason: REASON } as never)
    );
    const mixed = await run(() => engine.listHrChangeRequests(BEA(), { scope: "waiting" }));
    expect(mixed.items.map((i) => i.id)).toEqual([view.id]);
    expect(mixed.counts.waiting).toBe(1);
    expect((await run(() => engine.getHrChangeRequestView(BEA(), profile.id))).blockedReason).toMatch(/HR admin can decide/);
    const ANN = () => actor("ann", ["hr:view", "hr:manage", "hr:approve"]);
    expect((await run(() => engine.listHrChangeRequests(ANN(), { scope: "waiting" }))).items.map((i) => i.id)).toEqual([profile.id]);

    expect(await approve(BEA(), view.id)).toMatchObject({ status: "APPROVED", viaFallback: true, checker: { id: "bea" } });
    expect(docRow(id)).toMatchObject({ dataKeyEnc: null, purgedById: "bea" });
  });

  it("NIT 1: purgePending shows only to a holder of the documents key or the request's maker, and never for an expired request", async () => {
    const id = await addStoredDoc();
    const pendingFor = async (who: ReturnType<typeof actor>) => (await run(() => docs.listHrDocuments(who, "asha", "hr", {}))).find((d) => d.id === id)!.purgePending;
    const view = await ask(HAL(), id);
    expect(await pendingFor(HAL())).toBe(true);
    // Hugo (hr:view + hr:manage, no documents key) cannot see the request, so the document does not say it has one.
    expect(await pendingFor(HUGO_NO_SENS())).toBe(false);
    await run(() => engine.cancelHrChangeRequest(HAL(), view.id, {}));
    // Hugo's own request: he made it, so he is told.
    const own = await ask(HUGO_NO_SENS(), id);
    expect(await pendingFor(HUGO_NO_SENS())).toBe(true);
    expect(await pendingFor(HAL())).toBe(true);
    // Past expiresAt (not yet swept): no longer pending for anyone.
    requestRow(own.id).expiresAt = new Date(Date.now() - 1000);
    expect(await pendingFor(HAL())).toBe(false);
    expect(await pendingFor(HUGO_NO_SENS())).toBe(false);
  });
});

describe("sweepPurgedHrDocumentFiles", () => {
  it("sweepPurgedHrDocumentFiles unlinks the file, clears storageKey, is idempotent, and leaves un-purged files alone", async () => {
    const kept = await addStoredDoc();
    const purged = await addStoredDoc();
    const alsoPurged = await addStoredDoc({ deletedAt: new Date("2026-12-02T00:00:00Z"), deletedById: "hal" });
    for (const id of [purged, alsoPurged]) await approve(HANA(), (await ask(HAL(), id)).id);
    // A purged row whose file is already gone (an earlier run that failed after the unlink) is still cleared.
    await fsp.rm(fileOf(alsoPurged));
    // A purged row whose storage record is invalid is logged by id and code and skipped; the rest go on.
    const broken = await addStoredDoc();
    await approve(HANA(), (await ask(HAL(), broken)).id);
    docRow(broken).storageKey = "not-a-real-key";
    logged = [];

    expect(await run(() => purge.sweepPurgedHrDocumentFiles())).toBe(2);
    expect(fs.existsSync(fileOf(purged))).toBe(false);
    expect(docRow(purged).storageKey).toBeNull();
    expect(docRow(alsoPurged).storageKey).toBeNull();
    expect(docRow(broken).storageKey).toBe("not-a-real-key");
    expect(fs.existsSync(fileOf(broken))).toBe(true);
    expect(fs.existsSync(fileOf(kept))).toBe(true);
    expect(docRow(kept).storageKey).toBe(`${ORG}/${kept}.bin`);
    expect(logged.some((l) => l.includes(broken) && l.includes("HR_DOCUMENT_STORAGE_MISMATCH"))).toBe(true);
    expect(logged.join("\n")).not.toMatch(/degree-certificate|TS-PLAINTEXT-MARKER|hr-doc-purge-/);

    // Idempotent: nothing left to do but the broken row, which fails again the same way.
    expect(await run(() => purge.sweepPurgedHrDocumentFiles())).toBe(0);
    expect((await run(() => docs.downloadHrDocument(ASHA(), kept))).bytes.equals(pdf(kept))).toBe(true);
  });

  it("pages through more purged rows than one batch, keyset by id", async () => {
    // 101 purged rows (no files: ENOENT is success), shredded directly, so the batch boundary is crossed.
    for (let i = 0; i < 101; i++) {
      const id = randomUUID();
      world.hrDocument.push({
        id,
        userId: "asha",
        typeId: T_DEGREE,
        fileName: "x.pdf",
        mime: "application/pdf",
        sizeBytes: 1,
        sha256: null,
        dataKeyEnc: null,
        storageKey: `${ORG}/${id}.bin`,
        status: "PENDING",
        uploadedById: "asha",
        purgedAt: new Date(),
        purgedById: "hana",
        deletedAt: new Date(),
        deletedById: "hana",
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    expect(await run(() => purge.sweepPurgedHrDocumentFiles())).toBe(101);
    expect(world.hrDocument.filter((d) => d.storageKey !== null)).toEqual([]);
  });
});

describe("the daily tick", () => {
  it("sweeps purged files per org after forgetting work-email swaps and before the expiry, and never throws", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = await fsp.readFile(path.resolve(here, "../../src/workers/hr-change-expiry.worker.ts"), "utf8");
    const forget = src.indexOf("await forgetWorkEmailSwaps();");
    const sweepAt = src.indexOf("await sweepPurgedDocumentFiles();");
    const expire = src.indexOf("await runHrChangeExpiry();");
    expect(forget).toBeGreaterThan(-1);
    expect(sweepAt).toBeGreaterThan(forget);
    expect(expire).toBeGreaterThan(sweepAt);

    const { sweepPurgedDocumentFiles } = await import("../../src/workers/hr-change-expiry.worker.js");
    const id = await addStoredDoc();
    await approve(HANA(), (await ask(HAL(), id)).id);
    expect(await run(() => sweepPurgedDocumentFiles())).toBe(1);
    expect(logged.some((l) => /removed 1 purged HR document file/.test(l))).toBe(true);
    // A failing read is logged by code and swallowed: the rest of the tick goes on.
    client.hrDocument.findMany = vi.fn(async () => {
      throw Object.assign(new Error("connection lost to /var/lib/secret"), { code: "P1017" });
    });
    logged = [];
    expect(await run(() => sweepPurgedDocumentFiles())).toBe(0);
    expect(logged.join("\n")).toContain("P1017");
    expect(logged.join("\n")).not.toContain("/var/lib/secret");
  });
});

describe("registration", () => {
  it("handlers/index.ts registers DOCUMENT_PURGE exactly once", async () => {
    expect(registeredAtLoad).toMatchObject({ kind: "DOCUMENT_PURGE", module: "documents", sensitive: false, viewPermission: SENS });
    const here = path.dirname(fileURLToPath(import.meta.url));
    const index = await fsp.readFile(path.resolve(here, "../../src/services/hr-change/handlers/index.ts"), "utf8");
    expect(index.match(/^import "\.\.\/\.\.\/hr-documents\/document-purge\.handler\.js";$/gm)).toHaveLength(1);
    const handler = await fsp.readFile(path.resolve(here, "../../src/services/hr-documents/document-purge.handler.ts"), "utf8");
    expect(handler.match(/registerHrChangeHandler\(/g)).toHaveLength(1);
    // Registering it twice is refused by the registry.
    expect(() => registry.registerHrChangeHandler(purge.DOCUMENT_PURGE_HANDLER)).toThrow(/already registered/);
  });
});
