/**
 * HRMS phase 3a (plan 3a Task 8; D3, D7, D11, D13): /api/hr document routes at the boundary, through the
 * real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves
 * (headers, statuses, codes). `requireAuth` is mocked with a mutable user; the document services are
 * mocked, so these tests are about the gates, the parsing, the multipart middleware, the limiters and
 * the download response. The rules themselves live in the hr-document-* service tests.
 *   GET    /documents/types?includeArchived=        signed in
 *   POST   /documents/types                         hr:config
 *   PATCH  /documents/types/:typeId                 hr:config
 *   POST   /documents/types/:typeId/archive         hr:config
 *   GET    /documents/queue?cursor=&take=           hr:view
 *   GET    /documents/:documentId/download          signed in, download limiter
 *   POST   /documents/:documentId/verify            hr:manage
 *   POST   /documents/:documentId/reject            hr:manage
 *   POST   /documents/:documentId/purge             hr:manage
 *   DELETE /documents/:documentId                   signed in (the service decides)
 *   GET    /profile/me/documents                    signed in
 *   POST   /profile/me/documents                    signed in, upload limiter, multipart
 *   GET    /people/:userId/documents?includeDeleted= hr:view
 *   POST   /people/:userId/documents                hr:manage, upload limiter, multipart
 * Permission keys only, never role names. Invented data only (Asha Test, ABCDE1234F).
 */
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_DOCUMENT_MAX_BYTES, HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-3333-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const PERSON = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const DOC_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TYPE_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const PDF = Buffer.from("%PDF-1.4\n% TS-PLAINTEXT-MARKER\n1 0 obj << >> endobj\n%%EOF\n", "latin1");
/** A file name that carries an ID number (Review Focus 1): it must never be echoed or logged. */
const ID_FILE_NAME = "PAN_ABCDE1234F.pdf";

const DOC_VIEW = {
  id: DOC_ID,
  userId: PERSON,
  type: { id: TYPE_ID, name: "PAN card", category: "IDENTITY", restricted: true, maskedCopyOnly: false },
  status: "PENDING",
  fileName: "pan-card-2026-12-14.pdf",
  mime: "application/pdf",
  sizeBytes: PDF.length,
  expiresOn: null,
  uploadedAt: "2026-12-14T09:00:00.000Z",
  uploadedBy: null,
  decidedAt: null,
  decidedBy: null,
  rejectReason: null,
  deleted: false,
  purgePending: false,
  locked: false,
  can: { download: true, verify: false, reject: false, delete: true, requestPurge: false }
};
const TYPE_VIEW = {
  id: TYPE_ID,
  code: "PAN",
  name: "PAN card",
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
};
const TYPE_INPUT = {
  name: "Visa copy",
  category: "IDENTITY",
  description: null,
  uploadNotice: null,
  employeeCanUpload: true,
  requiresVerification: true,
  hasExpiry: true,
  maskedCopyOnly: false,
  allowSeveral: false,
  sensitive: true,
  retentionYearsAfterExit: 8
};
const CHANGE_VIEW = { id: "3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f", status: "PENDING", kind: "DOCUMENT_PURGE" };

/** The bytes the mocked download hands over: a fresh buffer per call, so the wipe can be checked on it. */
let lastDownloadBytes: Buffer | null = null;

const listHrDocuments = vi.fn(async (_a: unknown, _id: string, _via: string, _q: unknown) => [{ ...DOC_VIEW }]);
const listHrDocumentQueue = vi.fn(async (_a: unknown, _q: unknown) => ({ items: [], nextCursor: null }));
const uploadHrDocument = vi.fn(async (_a: unknown, _id: string, _via: string, _u: { buffer: Buffer; originalName: string; fields: unknown }) => ({ ...DOC_VIEW }));
const downloadHrDocument = vi.fn(async (_a: unknown, _id: string) => {
  lastDownloadBytes = Buffer.from(PDF);
  return { bytes: lastDownloadBytes, mime: "application/pdf", fileName: "pan-card-2026-12-14.pdf" };
});
const verifyHrDocument = vi.fn(async (_a: unknown, _id: string) => ({ ...DOC_VIEW, status: "VERIFIED" }));
const rejectHrDocument = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...DOC_VIEW, status: "REJECTED" }));
const deleteHrDocument = vi.fn(async (_a: unknown, _id: string) => undefined);
const listHrDocumentTypes = vi.fn(async (_a: unknown, _q: unknown) => [{ ...TYPE_VIEW }]);
const createHrDocumentType = vi.fn(async (_a: unknown, _b: unknown) => ({ ...TYPE_VIEW }));
const updateHrDocumentType = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TYPE_VIEW }));
const setHrDocumentTypeArchived = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TYPE_VIEW, archived: true }));
const requestHrDocumentPurge = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...CHANGE_VIEW }));
const requestHrDocumentReplace = vi.fn(async (_a: unknown, _id: string, _u: { buffer: Buffer; originalName: string; fields: unknown }) => ({ ...CHANGE_VIEW, kind: "DOCUMENT_CHANGE" }));
const requestHrDocumentRemoval = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...CHANGE_VIEW, kind: "DOCUMENT_CHANGE" }));
const getHrDocumentChange = vi.fn(async (_a: unknown, _id: string) => ({ action: "REPLACE", current: { ...DOC_VIEW }, proposed: { ...DOC_VIEW } }));
const revealHrProfileField = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ field: "pan", value: "ABCDE1234F" }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      // A request that names its user (x-test-user) keeps it even when the shared id moved on before it arrived.
      const named = req.headers["x-test-user"];
      req.user = {
        id: typeof named === "string" ? named : currentUserId,
        name: "U",
        email: "u@x.io",
        role: currentRole,
        permissions: currentPermissions ? [...currentPermissions] : undefined
      } as never;
      next();
    }
  };
});

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: vi.fn(async () => undefined),
  getHrmsStatus: vi.fn()
}));

vi.mock("../../src/services/hr-profile/profile.service.js", () => ({
  getHrProfileView: vi.fn(async () => ({ userId: PERSON })),
  updateHrProfile: vi.fn(),
  revealHrProfileField: (a: unknown, id: string, b: unknown) => revealHrProfileField(a, id, b),
  listHrDirectory: vi.fn()
}));

vi.mock("../../src/services/hr-profile/profile-request.service.js", () => ({
  parseHrProfileRequest: vi.fn(),
  requestHrProfileChange: vi.fn()
}));

vi.mock("../../src/services/hr-change/hr-change.service.js", async (importOriginal) => ({
  isHrLockContention: (await importOriginal<typeof import("../../src/services/hr-change/hr-change.service.js")>()).isHrLockContention,
  hasVisibleHrChangeRequests: vi.fn(async () => false),
  listSubjectHrChanges: vi.fn(),
  revealHrChangeRequest: vi.fn(),
  listHrChangeRequests: vi.fn(),
  getHrChangeRequestView: vi.fn(),
  approveHrChangeRequest: vi.fn(),
  rejectHrChangeRequest: vi.fn(),
  cancelHrChangeRequest: vi.fn(),
  createHrChangeRequest: vi.fn()
}));

vi.mock("../../src/services/hr-documents/document.service.js", () => ({
  listHrDocuments: (a: unknown, id: string, via: string, q: unknown) => listHrDocuments(a, id, via, q),
  listHrDocumentQueue: (a: unknown, q: unknown) => listHrDocumentQueue(a, q),
  uploadHrDocument: (a: unknown, id: string, via: string, u: { buffer: Buffer; originalName: string; fields: unknown }) => uploadHrDocument(a, id, via, u),
  downloadHrDocument: (a: unknown, id: string) => downloadHrDocument(a, id),
  verifyHrDocument: (a: unknown, id: string) => verifyHrDocument(a, id),
  rejectHrDocument: (a: unknown, id: string, b: unknown) => rejectHrDocument(a, id, b),
  deleteHrDocument: (a: unknown, id: string) => deleteHrDocument(a, id)
}));

vi.mock("../../src/services/hr-documents/document-type.service.js", () => ({
  listHrDocumentTypes: (a: unknown, q: unknown) => listHrDocumentTypes(a, q),
  createHrDocumentType: (a: unknown, b: unknown) => createHrDocumentType(a, b),
  updateHrDocumentType: (a: unknown, id: string, b: unknown) => updateHrDocumentType(a, id, b),
  setHrDocumentTypeArchived: (a: unknown, id: string, b: unknown) => setHrDocumentTypeArchived(a, id, b)
}));

vi.mock("../../src/services/hr-documents/document-purge.handler.js", () => ({
  requestHrDocumentPurge: (a: unknown, id: string, b: unknown) => requestHrDocumentPurge(a, id, b)
}));

vi.mock("../../src/services/hr-documents/document-change.handler.js", () => ({
  requestHrDocumentReplace: (a: unknown, id: string, u: { buffer: Buffer; originalName: string; fields: unknown }) => requestHrDocumentReplace(a, id, u),
  requestHrDocumentRemoval: (a: unknown, id: string, b: unknown) => requestHrDocumentRemoval(a, id, b),
  getHrDocumentChange: (a: unknown, id: string) => getHrDocumentChange(a, id)
}));

// Plan 3b Task 6: the storage meter and the Expiring view on the same router.
const getHrDocumentStorage = vi.fn(async (_a: unknown) => ({ usedBytes: 0, quotaBytes: 2048 * 1024 * 1024 }));
const listExpiringHrDocuments = vi.fn(async (_a: unknown, _q: unknown) => ({ within: 30, items: [], truncated: false }));
vi.mock("../../src/services/hr-documents/document-quota.js", () => ({ getHrDocumentStorage: (a: unknown) => getHrDocumentStorage(a) }));
vi.mock("../../src/services/hr-documents/document-expiry.js", () => ({ listExpiringHrDocuments: (a: unknown, q: unknown) => listExpiringHrDocuments(a, q) }));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const {
  HR_DOCUMENT_DOWNLOADS_PER_MINUTE,
  HR_DOCUMENT_UPLOADS_PER_MINUTE,
  HR_DOCUMENT_UPLOADS_IN_FLIGHT,
  HR_DOCUMENT_UPLOADS_QUEUED,
  HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT,
  HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES,
  hrDocumentUploadLoad
} = await import("../../src/middleware/hr-document-rate-limit.js");
const { HR_REVEALS_PER_MINUTE } = await import("../../src/middleware/hr-reveal-rate-limit.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { hrDocumentUpload } = await import("../../src/middleware/upload.js");
const hrmsSettings = await import("../../src/services/hrms-settings.service.js");
const assertModule = vi.mocked(hrmsSettings.assertHrmsModuleEnabled);

function app() {
  const a = express();
  a.set("trust proxy", false);
  a.use(express.json());
  a.use("/api/hr", hrmsRouter);
  a.use(errorHandler);
  return a;
}

const EMPLOYEE_BASELINE = ["timesheets:write", "tickets:view", "tickets:write", "changes:write"];
const HR = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const ADMIN = ["users:manage", "audit:view", "settings:manage", ...EMPLOYEE_BASELINE];

let userSeq = 0;
function as(role: string, perms: string[] | undefined) {
  currentRole = role;
  currentPermissions = perms;
}
/** Each test gets its own user id, so the per-user buckets never carry over between tests. */
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-3333-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

/** superagent leaves an application/pdf body unparsed: collect it as bytes. */
function binary(res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
}

const upload = (path: string) => request(app()).post(path).field("typeId", TYPE_ID).attach("file", PDF, ID_FILE_NAME);

/* ---- a raw HTTP client: for what supertest cannot do (a declared length, a chunked body, a client that hangs up) ---- */

const BOUNDARY = "ts-hr-doc-boundary";
const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`;
function multipartBody(file: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="typeId"\r\n\r\n${TYPE_ID}\r\n`),
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`)
  ]);
}

type RawAnswer = { status: number; headers: http.IncomingHttpHeaders; body: string } | { error: string };
interface RawRequest {
  client: http.ClientRequest;
  answer: Promise<RawAnswer>;
  close: () => Promise<void>;
}

/** One request against its own listening server. `body` is written (and the request ended) unless `end` is false. */
async function raw(
  method: string,
  path: string,
  opts: { user?: string; headers?: Record<string, string | number>; body?: Buffer; end?: boolean } = {}
): Promise<RawRequest> {
  const server = app().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const client = http.request({
    host: "127.0.0.1",
    port,
    path,
    method,
    headers: { ...(opts.user ? { "x-test-user": opts.user } : {}), ...opts.headers }
  });
  const answer = new Promise<RawAnswer>((resolve) => {
    client.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? e.message }));
    });
    client.on("error", (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? e.message }));
  });
  if (opts.body) client.write(opts.body);
  if (opts.end !== false) client.end();
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return { client, answer, close };
}

function answered(a: RawAnswer): { status: number; headers: http.IncomingHttpHeaders; body: string } {
  if ("error" in a) throw new Error(`no answer: ${a.error}`);
  return a;
}

const idle = { admitted: 0, running: 0, waiting: 0, users: 0 };
const settle = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));

/** A service that waits for the test to let each call finish (FIFO). */
function gateUploads() {
  const gates: Array<() => void> = [];
  const state = { running: 0, peak: 0 };
  uploadHrDocument.mockImplementation(async () => {
    state.running += 1;
    state.peak = Math.max(state.peak, state.running);
    await new Promise<void>((resolve) => gates.push(resolve));
    state.running -= 1;
    return { ...DOC_VIEW };
  });
  return { gates, state };
}

function restoreUploadMock() {
  uploadHrDocument.mockReset();
  uploadHrDocument.mockImplementation(async () => ({ ...DOC_VIEW }));
}

const ROUTES = {
  types: () => request(app()).get("/api/hr/documents/types"),
  typeCreate: () => request(app()).post("/api/hr/documents/types").send(TYPE_INPUT),
  typeUpdate: () => request(app()).patch(`/api/hr/documents/types/${TYPE_ID}`).send(TYPE_INPUT),
  typeArchive: () => request(app()).post(`/api/hr/documents/types/${TYPE_ID}/archive`).send({ archived: true }),
  queue: () => request(app()).get("/api/hr/documents/queue"),
  download: () => request(app()).get(`/api/hr/documents/${DOC_ID}/download`).buffer(true).parse(binary),
  verify: () => request(app()).post(`/api/hr/documents/${DOC_ID}/verify`).send({}),
  reject: () => request(app()).post(`/api/hr/documents/${DOC_ID}/reject`).send({ reason: "Blurred copy" }),
  purge: () => request(app()).post(`/api/hr/documents/${DOC_ID}/purge`).send({ reason: "Full number visible" }),
  askReplace: () => request(app()).post(`/api/hr/documents/${DOC_ID}/change-requests/replace`).field("reason", "A clearer copy").attach("file", PDF, ID_FILE_NAME),
  askRemove: () => request(app()).post(`/api/hr/documents/${DOC_ID}/change-requests/remove`).send({ reason: "Filed twice" }),
  behindRequest: () => request(app()).get(`/api/hr/approvals/${CHANGE_VIEW.id}/document`),
  remove: () => request(app()).delete(`/api/hr/documents/${DOC_ID}`),
  myList: () => request(app()).get("/api/hr/profile/me/documents"),
  myUpload: () => upload("/api/hr/profile/me/documents"),
  personList: () => request(app()).get(`/api/hr/people/${PERSON}/documents`),
  personUpload: () => upload(`/api/hr/people/${PERSON}/documents`)
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  types: listHrDocumentTypes,
  typeCreate: createHrDocumentType,
  typeUpdate: updateHrDocumentType,
  typeArchive: setHrDocumentTypeArchived,
  queue: listHrDocumentQueue,
  download: downloadHrDocument,
  verify: verifyHrDocument,
  reject: rejectHrDocument,
  purge: requestHrDocumentPurge,
  askReplace: requestHrDocumentReplace,
  askRemove: requestHrDocumentRemoval,
  behindRequest: getHrDocumentChange,
  remove: deleteHrDocument,
  myList: listHrDocuments,
  myUpload: uploadHrDocument,
  personList: listHrDocuments,
  personUpload: uploadHrDocument
};
const ALL = Object.keys(ROUTES) as RouteName[];
const OK_STATUS: Partial<Record<RouteName, number>> = { remove: 204 };
const okStatus = (name: RouteName) => OK_STATUS[name] ?? 200;
const MOCKS = [...new Set(Object.values(SERVICE)), revealHrProfileField];

/** Who reaches what: every other route is a 403 for that caller. */
const SIGNED_IN_ROUTES: RouteName[] = ["types", "download", "remove", "myList", "myUpload", "askReplace", "askRemove", "behindRequest"];
const HR_ROUTES: RouteName[] = ["queue", "verify", "reject", "purge", "personList", "personUpload"];
const CONFIG_ROUTES: RouteName[] = ["typeCreate", "typeUpdate", "typeArchive"];

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of MOCKS) fn.mockClear();
  assertModule.mockClear();
  lastDownloadBytes = null;
});

afterEach(async () => {
  restoreUploadMock();
  vi.restoreAllMocks();
  // Every path through an upload gives its admission back: nothing is left counted after a test.
  await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual(idle));
});

describe("/api/hr document routes: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an EMPLOYEE reaches /profile/me/documents, /documents/types and download, and gets 403 on queue, verify, reject, purge, type writes and /people/:id/documents", async () => {
    for (const name of SIGNED_IN_ROUTES) expect((await ROUTES[name]()).status, name).toBe(okStatus(name));
    for (const fn of MOCKS) fn.mockClear();
    for (const name of [...HR_ROUTES, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an ADMIN (no hr:*) reaches only their own /profile/me/documents and download (S8)", async () => {
    as("ADMIN", ADMIN);
    for (const name of SIGNED_IN_ROUTES) expect((await ROUTES[name]()).status, name).toBe(okStatus(name));
    for (const fn of MOCKS) fn.mockClear();
    for (const name of [...HR_ROUTES, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("HR reaches the queue, person lists, uploads, verify, reject and purge, and gets 403 on type writes; HR_ADMIN reaches type writes", async () => {
    as("HR", HR);
    for (const name of [...SIGNED_IN_ROUTES, ...HR_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(okStatus(name));
    for (const fn of MOCKS) fn.mockClear();
    for (const name of CONFIG_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();

    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(okStatus(name));
    // hr:view alone reads the queue and the person list, but cannot act.
    as("VIEWER", [...EMPLOYEE_BASELINE, "hr:view"]);
    for (const name of ["queue", "personList"] as const) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of ["verify", "reject", "purge", "personUpload"] as const) expect((await ROUTES[name]()).status, name).toBe(403);
  });

  it("a non-UUID :documentId, :typeId or :userId is 404 with the not-found code, the same answer as an unknown id", async () => {
    as("HR_ADMIN", HR_ADMIN);
    downloadHrDocument.mockRejectedValueOnce(new AppError(404, "Document not found.", { code: "HR_DOCUMENT_NOT_FOUND" }));
    const unknownDoc = await ROUTES.download();
    updateHrDocumentType.mockRejectedValueOnce(new AppError(404, "Document type not found.", { code: "HR_DOCUMENT_TYPE_NOT_FOUND" }));
    const unknownType = await ROUTES.typeUpdate();
    for (const fn of MOCKS) fn.mockClear();

    for (const bad of ["not-a-uuid", "1", `${DOC_ID}x`, "' OR 1=1 --", "types"]) {
      const id = encodeURIComponent(bad);
      for (const [method, path] of [
        ["get", `/api/hr/documents/${id}/download`],
        ["post", `/api/hr/documents/${id}/verify`],
        ["post", `/api/hr/documents/${id}/reject`],
        ["post", `/api/hr/documents/${id}/purge`],
        ["post", `/api/hr/documents/${id}/change-requests/remove`],
        ["post", `/api/hr/documents/${id}/change-requests/replace`],
        ["delete", `/api/hr/documents/${id}`]
      ] as const) {
        if (bad === "types" && method === "get") continue; // GET /documents/types/download is not a document route
        const res = await request(app())[method](path).send({ reason: "Blurred copy" });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body, `${method} ${path}`).toEqual(JSON.parse((unknownDoc.body as Buffer).toString("utf8")));
      }
      for (const [method, path] of [
        ["patch", `/api/hr/documents/types/${id}`],
        ["post", `/api/hr/documents/types/${id}/archive`]
      ] as const) {
        const res = await request(app())[method](path).send(TYPE_INPUT);
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body, `${method} ${path}`).toEqual(unknownType.body);
      }
      for (const [method, path] of [
        ["get", `/api/hr/people/${id}/documents`],
        ["post", `/api/hr/people/${id}/documents`]
      ] as const) {
        const res = await request(app())[method](path).send({});
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body.code, `${method} ${path}`).toBe("HR_PERSON_NOT_FOUND");
      }
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("plan 3b: the storage meter and the Expiring view", () => {
  it("GET /documents/storage and /documents/expiring need hr:view and are not swallowed by /:documentId", async () => {
    // An EMPLOYEE and an ADMIN (no hr:*) are refused at the gate; no service runs.
    for (const [role, perms] of [["EMPLOYEE", EMPLOYEE_BASELINE], ["ADMIN", ADMIN]] as const) {
      as(role, [...perms]);
      for (const path of ["/api/hr/documents/storage", "/api/hr/documents/expiring"]) {
        const res = await request(app()).get(path);
        expect(res.status, `${role} ${path}`).toBe(403);
        expect(res.headers["cache-control"]).toBe("no-store");
      }
    }
    expect(getHrDocumentStorage).not.toHaveBeenCalled();
    expect(listExpiringHrDocuments).not.toHaveBeenCalled();

    as("VIEWER", [...EMPLOYEE_BASELINE, "hr:view"]);
    const storage = await request(app()).get("/api/hr/documents/storage");
    expect(storage.status).toBe(200);
    expect(storage.body).toEqual({ usedBytes: 0, quotaBytes: 2048 * 1024 * 1024 });
    expect(storage.headers["cache-control"]).toBe("no-store");
    expect(getHrDocumentStorage.mock.calls[0][0]).toMatchObject({ id: currentUserId, permissions: [...EMPLOYEE_BASELINE, "hr:view"] });
    const expiring = await request(app()).get("/api/hr/documents/expiring?within=60");
    expect(expiring.status).toBe(200);
    expect(expiring.body).toEqual({ within: 30, items: [], truncated: false });
    expect(listExpiringHrDocuments.mock.calls[0][1]).toEqual({ within: "60" });
    // A query on the storage meter is refused (strict); the Expiring view's own schema parses ?within=.
    const strict = await request(app()).get("/api/hr/documents/storage?userId=x");
    expect(strict.status).toBe(422);
    expect(strict.body.code).toBe("HR_DOCUMENT_INVALID");
    // Neither path reached a document route (no 404 HR_DOCUMENT_NOT_FOUND, no document service).
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    getHrDocumentStorage.mockClear();
    listExpiringHrDocuments.mockClear();
  });
});

describe("the download response (D13)", () => {
  it("download: the exact header set of D13, the body is the service's bytes, and no Set-Cookie/ETag caching header leaks", async () => {
    const res = await ROUTES.download();
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, PDF)).toBe(0);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="pan-card-2026-12-14.pdf"; filename*=UTF-8''pan-card-2026-12-14.pdf`);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers.pragma).toBe("no-cache");
    expect(res.headers["content-length"]).toBe(String(PDF.length));
    for (const h of ["set-cookie", "etag", "last-modified", "location", "expires"]) expect(res.headers[h], h).toBeUndefined();
    // The plaintext is wiped from memory once the response has been handed off.
    await vi.waitFor(() => expect(lastDownloadBytes?.every((b) => b === 0)).toBe(true));
  });

  it("the Content-Type is the service's sniffed type, and an odd stored name is encoded (RFC 5987), never raw", async () => {
    downloadHrDocument.mockImplementationOnce(async () => ({ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), mime: "image/jpeg", fileName: 'ünï "x";\r\n.jpg' }));
    const res = await request(app()).get(`/api/hr/documents/${DOC_ID}/download`).set("Accept", "text/html").buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    const disposition = String(res.headers["content-disposition"]);
    expect(disposition.startsWith('attachment; filename="')).toBe(true);
    expect(disposition).toContain("filename*=UTF-8''%C3%BCn%C3%AF%20%22x%22%3B%0D%0A.jpg");
    expect(disposition).not.toMatch(/[\r\n]/);
    // The quoted fallback carries no quote, backslash or non-ASCII character of its own.
    const quoted = /filename="([^"]*)"/.exec(disposition)?.[1] ?? "";
    expect(quoted).toMatch(/^[\x20-\x7e]*$/);
  });

  it("a query string on the download is refused (strict), before the service", async () => {
    const res = await request(app()).get(`/api/hr/documents/${DOC_ID}/download?inline=1`);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("HR_DOCUMENT_INVALID");
    expect(downloadHrDocument).not.toHaveBeenCalled();
  });

  it("HEAD on the download is 405 with Allow: GET: it never decrypts, audits or spends the allowance", async () => {
    const res = await request(app()).head(`/api/hr/documents/${DOC_ID}/download`);
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe("GET");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(downloadHrDocument).not.toHaveBeenCalled();
    // A malformed id is still the not-found answer.
    expect((await request(app()).head("/api/hr/documents/nope/download")).status).toBe(404);
  });

  it("the plaintext is wiped even when the client hung up while it was being decrypted", async () => {
    let release: () => void = () => undefined;
    const reached = new Promise<void>((resolveReached) => {
      downloadHrDocument.mockImplementationOnce(async () => {
        resolveReached();
        await new Promise<void>((resolve) => (release = resolve));
        lastDownloadBytes = Buffer.from(PDF);
        return { bytes: lastDownloadBytes, mime: "application/pdf", fileName: "pan-card-2026-12-14.pdf" };
      });
    });
    const req = await raw("GET", `/api/hr/documents/${DOC_ID}/download`, { user: currentUserId });
    try {
      await reached;
      req.client.destroy();
      await settle();
      release();
      await vi.waitFor(() => expect(lastDownloadBytes?.every((b) => b === 0)).toBe(true));
    } finally {
      await req.close();
    }
  });
});

describe("uploads (multipart)", () => {
  it("an upload over 10 MB is 413 before the service runs; a request without a file is 422 HR_DOCUMENT_NO_FILE (Review Focus 4)", async () => {
    const big = Buffer.alloc(HR_DOCUMENT_MAX_BYTES + HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES + 1, 0x41);
    big.write("%PDF-1.4\n", 0, "latin1");
    // supertest declares the Content-Length, so this is refused from the header before the body is read. Node may
    // then reset the connection while supertest is still sending (the next test reads the 413 itself); either way
    // the service never runs.
    let tooLarge: request.Response | undefined;
    try {
      tooLarge = await request(app()).post("/api/hr/profile/me/documents").field("typeId", TYPE_ID).attach("file", big, ID_FILE_NAME);
    } catch (error) {
      expect(String((error as { code?: string }).code)).toMatch(/EPIPE|ECONNRESET/);
    }
    if (tooLarge) {
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body).toEqual({ message: "Files can be at most 10 MB.", code: "HR_DOCUMENT_TOO_LARGE" });
      expect(tooLarge.headers["cache-control"]).toBe("no-store");
    }
    expect(uploadHrDocument).not.toHaveBeenCalled();
    // Exactly the limit is accepted by the middleware (the service judges the rest).
    const atLimit = Buffer.alloc(HR_DOCUMENT_MAX_BYTES, 0x41);
    expect((await request(app()).post("/api/hr/profile/me/documents").field("typeId", TYPE_ID).attach("file", atLimit, "a.pdf")).status).toBe(200);
    expect(uploadHrDocument).toHaveBeenCalledTimes(1);
    uploadHrDocument.mockClear();

    const noFile = await request(app()).post("/api/hr/profile/me/documents").field("typeId", TYPE_ID);
    expect(noFile.status).toBe(422);
    expect(noFile.body).toEqual({ message: "Choose a file to upload.", code: "HR_DOCUMENT_NO_FILE" });
    // Only multipart: a JSON body is refused, never read as the fields.
    const json = await request(app()).post("/api/hr/profile/me/documents").send({ typeId: TYPE_ID });
    expect(json.status).toBe(415);
    expect(json.body.code).toBe("HR_DOCUMENT_MULTIPART_ONLY");
    expect(uploadHrDocument).not.toHaveBeenCalled();
  });

  it("a declared Content-Length over the limit is 413 before the module check, the admission and the parser", async () => {
    const parse = vi.spyOn(hrDocumentUpload, "single");
    const declared = HR_DOCUMENT_MAX_BYTES + HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES + 1;
    // Only the start of the body is ever sent: the answer must not wait for the rest.
    const req = await raw("POST", "/api/hr/profile/me/documents", {
      user: currentUserId,
      headers: { "content-type": MULTIPART, "content-length": declared },
      body: multipartBody(PDF),
      end: false
    });
    try {
      const res = answered(await req.answer);
      expect(res.status).toBe(413);
      expect(JSON.parse(res.body)).toEqual({ message: "Files can be at most 10 MB.", code: "HR_DOCUMENT_TOO_LARGE" });
      expect(res.headers["cache-control"]).toBe("no-store");
    } finally {
      req.client.destroy();
      await req.close();
    }
    expect(parse).not.toHaveBeenCalled();
    expect(assertModule).not.toHaveBeenCalled();
    expect(uploadHrDocument).not.toHaveBeenCalled();
  });

  it("a chunked body (no Content-Length) over the limit is still 413, from the parser's own file limit", async () => {
    const big = Buffer.alloc(HR_DOCUMENT_MAX_BYTES + 1, 0x41);
    const req = await raw("POST", "/api/hr/profile/me/documents", { user: currentUserId, headers: { "content-type": MULTIPART }, body: multipartBody(big) });
    try {
      const res = await req.answer;
      // The server may answer while the client is still sending; then the client sees the reset, not the 413.
      if ("error" in res) expect(res.error).toMatch(/EPIPE|ECONNRESET/);
      else {
        expect(res.status).toBe(413);
        expect(JSON.parse(res.body).code).toBe("HR_DOCUMENT_TOO_LARGE");
      }
    } finally {
      await req.close();
    }
    expect(uploadHrDocument).not.toHaveBeenCalled();
  });

  it("with the documents module off, an upload is 403 before its body is parsed, and holds no admission", async () => {
    const parse = vi.spyOn(hrDocumentUpload, "single");
    assertModule.mockRejectedValueOnce(new AppError(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" }));
    const res = await ROUTES.myUpload();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: "HR documents is switched off for this workspace.", code: "HRMS_MODULE_OFF" });
    expect(assertModule).toHaveBeenCalledWith("documents");
    expect(parse).not.toHaveBeenCalled();
    expect(uploadHrDocument).not.toHaveBeenCalled();
    expect(hrDocumentUploadLoad()).toEqual(idle);
    // Lists keep working: only the upload routes run the module check.
    assertModule.mockClear();
    expect((await ROUTES.myList()).status).toBe(200);
    expect(assertModule).not.toHaveBeenCalled();
  });

  it("an unknown multipart field, a second file, or a fields object over the limits is 422", async () => {
    const path = "/api/hr/profile/me/documents";
    const cases: Array<[string, () => request.Test, string]> = [
      ["unknown text field", () => request(app()).post(path).field("typeId", TYPE_ID).field("userId", PERSON).attach("file", PDF, "a.pdf"), "HR_DOCUMENT_INVALID"],
      ["second file", () => request(app()).post(path).field("typeId", TYPE_ID).attach("file", PDF, "a.pdf").attach("file", PDF, "b.pdf"), "HR_DOCUMENT_ONE_FILE"],
      ["file under another field", () => request(app()).post(path).field("typeId", TYPE_ID).attach("upload", PDF, "a.pdf"), "HR_DOCUMENT_ONE_FILE"],
      [
        "too many fields",
        () => request(app()).post(path).field("typeId", TYPE_ID).field("a", "1").field("b", "1").field("c", "1").field("d", "1").attach("file", PDF, "a.pdf"),
        "HR_DOCUMENT_FORM_INVALID"
      ],
      ["a field value over 240 bytes", () => request(app()).post(path).field("typeId", "x".repeat(241)).attach("file", PDF, "a.pdf"), "HR_DOCUMENT_FORM_INVALID"],
      ["a repeated field", () => request(app()).post(path).field("typeId", TYPE_ID).field("typeId", TYPE_ID).attach("file", PDF, "a.pdf"), "HR_DOCUMENT_INVALID"],
      ["a malformed typeId", () => request(app()).post(path).field("typeId", "not-a-type").attach("file", PDF, "a.pdf"), "HR_DOCUMENT_INVALID"]
    ];
    for (const [what, send, code] of cases) {
      const res = await send();
      expect(res.status, what).toBe(422);
      expect(res.body.code, what).toBe(code);
      // Never the issue list, a field name the client chose, or the file name.
      expect(res.body.issues, what).toBeUndefined();
      expect(JSON.stringify(res.body), what).not.toMatch(/userId|upload"|a\.pdf|b\.pdf|Unexpected field/);
    }
    expect(uploadHrDocument).not.toHaveBeenCalled();
  });

  it("HR document changes R10: a replacement passes the file, the reason and the actor on; a reason of 500 characters fits the form; the refusals are the upload's", async () => {
    const path = `/api/hr/documents/${DOC_ID}/change-requests/replace`;
    const reason = "é".repeat(500);
    const ok = await request(app()).post(path).field("reason", reason).field("expiresOn", "2031-02-28").attach("file", PDF, ID_FILE_NAME);
    expect([ok.status, ok.body.kind]).toEqual([200, "DOCUMENT_CHANGE"]);
    const [who, id, passed] = requestHrDocumentReplace.mock.calls[0];
    expect(who).toMatchObject({ id: currentUserId });
    expect(id).toBe(DOC_ID);
    expect(passed.fields).toEqual({ reason, expiresOn: "2031-02-28" });
    expect(JSON.stringify(ok.body)).not.toContain(ID_FILE_NAME);
    requestHrDocumentReplace.mockClear();

    const bad: Array<[() => request.Test, number, string]> = [
      [() => request(app()).post(path).attach("file", PDF, "a.pdf"), 422, "HR_DOCUMENT_INVALID"],
      [() => request(app()).post(path).field("reason", "A clearer copy").field("typeId", TYPE_ID).attach("file", PDF, "a.pdf"), 422, "HR_DOCUMENT_INVALID"],
      [() => request(app()).post(path).field("reason", "A clearer copy"), 422, "HR_DOCUMENT_NO_FILE"],
      [() => request(app()).post(path).send({ reason: "A clearer copy" }), 415, "HR_DOCUMENT_MULTIPART_ONLY"]
    ];
    for (const [send, status, code] of bad) {
      const res = await send();
      expect([res.status, res.body.code]).toEqual([status, code]);
    }
    expect(requestHrDocumentReplace).not.toHaveBeenCalled();
    const noReason = await request(app()).post(`/api/hr/documents/${DOC_ID}/change-requests/remove`).send({});
    expect([noReason.status, noReason.body.code]).toEqual([422, "HR_DOCUMENT_INVALID"]);
    expect(requestHrDocumentRemoval).not.toHaveBeenCalled();
  });

  it("a validation failure anywhere on these routes is a fixed 422 HR_DOCUMENT_INVALID, never the issue list or a key the client chose", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[string, () => request.Test]> = [
      ["reject extra key", () => request(app()).post(`/api/hr/documents/${DOC_ID}/reject`).send({ reason: "Blurred copy", PAN_ABCDE1234F: "x" })],
      ["verify extra key", () => request(app()).post(`/api/hr/documents/${DOC_ID}/verify`).send({ subjectUserId: PERSON })],
      ["purge short reason", () => request(app()).post(`/api/hr/documents/${DOC_ID}/purge`).send({ reason: "x" })],
      ["type create extra key", () => request(app()).post("/api/hr/documents/types").send({ ...TYPE_INPUT, secretKeyName: true })],
      ["archive missing flag", () => request(app()).post(`/api/hr/documents/types/${TYPE_ID}/archive`).send({})],
      ["types query", () => request(app()).get("/api/hr/documents/types?includeArchived=yes")],
      ["queue take", () => request(app()).get("/api/hr/documents/queue?take=51")],
      ["queue extra", () => request(app()).get("/api/hr/documents/queue?ABCDE1234F=1")],
      ["person list query", () => request(app()).get(`/api/hr/people/${PERSON}/documents?includeDeleted=1`)]
    ];
    for (const [what, send] of cases) {
      const res = await send();
      expect(res.status, what).toBe(422);
      expect(res.body.code, what).toBe("HR_DOCUMENT_INVALID");
      expect(Object.keys(res.body).sort(), what).toEqual(["code", "message"]);
      expect(res.body.message, what).not.toMatch(/PAN_ABCDE1234F|ABCDE1234F|secretKeyName|subjectUserId/);
    }
    const unknownKey = await request(app()).post(`/api/hr/documents/${DOC_ID}/reject`).send({ reason: "Blurred copy", PAN_ABCDE1234F: "x" });
    expect(unknownKey.body.message).toBe(HR_UNKNOWN_KEY_MESSAGE);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("passes the canonical actor and req.ip; the subject of /profile/me routes is req.user.id, never a body or field value", async () => {
    as("HR", HR);
    expect((await ROUTES.myUpload()).status).toBe(200);
    const [actor, subject, via, payload] = uploadHrDocument.mock.calls[0];
    expect(actor).toEqual({ id: currentUserId, role: "HR", permissions: HR, ip: expect.any(String) });
    expect(subject).toBe(currentUserId);
    expect(via).toBe("self");
    expect(payload.originalName).toBe(ID_FILE_NAME);
    expect(payload.fields).toEqual({ typeId: TYPE_ID });
    // The plaintext upload buffer is wiped once the service is done with it.
    expect(payload.buffer.every((b: number) => b === 0)).toBe(true);

    await ROUTES.personUpload();
    expect(uploadHrDocument.mock.calls[1].slice(1, 3)).toEqual([PERSON, "hr"]);
    await request(app())
      .post(`/api/hr/people/${PERSON}/documents`)
      .field("typeId", TYPE_ID)
      .field("expiresOn", "2030-01-31")
      .field("maskedCopyConfirmed", "true")
      .attach("file", PDF, "scan.pdf");
    expect(uploadHrDocument.mock.calls[2][3].fields).toEqual({ typeId: TYPE_ID, expiresOn: "2030-01-31", maskedCopyConfirmed: "true" });

    await ROUTES.myList();
    expect(listHrDocuments.mock.calls[0].slice(1)).toEqual([currentUserId, "self", {}]);
    await request(app()).get(`/api/hr/people/${PERSON}/documents?includeDeleted=true`);
    expect(listHrDocuments.mock.calls[1].slice(1)).toEqual([PERSON, "hr", { includeDeleted: "true" }]);

    for (const name of ["download", "verify", "remove"] as const) {
      await ROUTES[name]();
      expect(SERVICE[name].mock.calls[0].slice(0, 2), name).toEqual([{ id: currentUserId, role: "HR", permissions: HR, ip: expect.any(String) }, DOC_ID]);
    }
    await ROUTES.reject();
    expect(rejectHrDocument.mock.calls[0].slice(1)).toEqual([DOC_ID, { reason: "Blurred copy" }]);
    await ROUTES.purge();
    expect(requestHrDocumentPurge.mock.calls[0].slice(1)).toEqual([DOC_ID, { reason: "Full number visible" }]);

    as("HR_ADMIN", HR_ADMIN);
    await request(app()).get("/api/hr/documents/types?includeArchived=true");
    expect(listHrDocumentTypes.mock.calls[0][1]).toEqual({ includeArchived: "true" });
    const cursor = "11111111-2222-4333-8444-555555555555";
    await request(app()).get(`/api/hr/documents/queue?cursor=${cursor}&take=10`);
    expect(listHrDocumentQueue.mock.calls[0][1]).toEqual({ cursor, take: "10" });
    await ROUTES.typeCreate();
    expect(createHrDocumentType.mock.calls[0][1]).toEqual(TYPE_INPUT);
    await ROUTES.typeUpdate();
    expect(updateHrDocumentType.mock.calls[0].slice(1)).toEqual([TYPE_ID, TYPE_INPUT]);
    await ROUTES.typeArchive();
    expect(setHrDocumentTypeArchived.mock.calls[0].slice(1)).toEqual([TYPE_ID, { archived: true }]);
  });

  it("the uploader's file name appears in no response and no log line (Review Focus 1)", async () => {
    const spies = (["error", "warn", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    uploadHrDocument.mockRejectedValueOnce(new Error(`disk failed for ${ID_FILE_NAME}`));
    const failed = await ROUTES.myUpload();
    expect(failed.status).toBe(500);
    const ok = await ROUTES.myUpload();
    expect(ok.status).toBe(200);
    for (const res of [failed, ok]) expect(JSON.stringify(res.body) + JSON.stringify(res.headers)).not.toContain("ABCDE1234F");
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join("\n");
    expect(logged).not.toContain("ABCDE1234F");
    for (const s of spies) s.mockRestore();
  });
});

describe("the limiters", () => {
  it("the download limiter trips at 61 in a minute (429 HR_DOCUMENT_RATE_LIMITED) and is a different bucket from the reveal allowance", async () => {
    expect(HR_DOCUMENT_DOWNLOADS_PER_MINUTE).toBe(60);
    for (let i = 0; i < HR_DOCUMENT_DOWNLOADS_PER_MINUTE; i++) expect((await ROUTES.download()).status, `download ${i}`).toBe(200);
    const limited = await ROUTES.download();
    expect(limited.status).toBe(429);
    expect(JSON.parse(limited.body.toString("utf8"))).toEqual({
      message: "Too many documents opened in a minute. Wait a moment and try again.",
      code: "HR_DOCUMENT_RATE_LIMITED"
    });
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(downloadHrDocument).toHaveBeenCalledTimes(HR_DOCUMENT_DOWNLOADS_PER_MINUTE);
    // The reveal allowance is untouched by the downloads, and spending it does not touch the download bucket.
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await request(app()).post("/api/hr/profile/me/reveal").send({ field: "pan" })).status).toBe(200);
    expect((await request(app()).post("/api/hr/profile/me/reveal").send({ field: "pan" })).status).toBe(429);
    freshUser();
    for (let i = 0; i < HR_REVEALS_PER_MINUTE + 1; i++) await request(app()).post("/api/hr/profile/me/reveal").send({ field: "pan" });
    expect((await ROUTES.download()).status).toBe(200);
    // Another user keeps their own allowance.
    freshUser();
    expect((await ROUTES.download()).status).toBe(200);
  });

  it("the upload limiter trips at 21 in a minute, per user per workspace, and a refused caller spends none of it", async () => {
    expect(HR_DOCUMENT_UPLOADS_PER_MINUTE).toBe(20);
    // An EMPLOYEE refused at the /people gate spends nothing.
    for (let i = 0; i < 3; i++) expect((await ROUTES.personUpload()).status).toBe(403);
    for (let i = 0; i < HR_DOCUMENT_UPLOADS_PER_MINUTE; i++) expect((await ROUTES.myUpload()).status, `upload ${i}`).toBe(200);
    const limited = await ROUTES.myUpload();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ message: "Too many uploads in a minute. Wait a moment and try again.", code: "HR_DOCUMENT_RATE_LIMITED" });
    expect(uploadHrDocument).toHaveBeenCalledTimes(HR_DOCUMENT_UPLOADS_PER_MINUTE);
    // Downloads are their own bucket.
    expect((await ROUTES.download()).status).toBe(200);

    // The same user id in another workspace has a full allowance of its own.
    const inOrg = (orgId: string) => {
      const a = express();
      a.set("trust proxy", false);
      a.use((_req, _res, next) => tenantContext.run({ orgId, orgSlug: orgId, client: {} as never }, next));
      a.use("/api/hr", hrmsRouter);
      a.use(errorHandler);
      return () => request(a).post("/api/hr/profile/me/documents").field("typeId", TYPE_ID).attach("file", PDF, "a.pdf");
    };
    const orgA = inOrg("org-docs-a");
    const orgB = inOrg("org-docs-b");
    for (let i = 0; i < HR_DOCUMENT_UPLOADS_PER_MINUTE; i++) expect((await orgA()).status, `org A ${i}`).toBe(200);
    expect((await orgA()).status).toBe(429);
    expect((await orgB()).status).toBe(200);
  });

  it("the limiter runs before the parser: the 21st upload is 429 even with a malformed or oversized body", async () => {
    const parse = vi.spyOn(hrDocumentUpload, "single");
    for (let i = 0; i < HR_DOCUMENT_UPLOADS_PER_MINUTE; i++) expect((await ROUTES.myUpload()).status, `upload ${i}`).toBe(200);
    expect(parse).toHaveBeenCalledTimes(HR_DOCUMENT_UPLOADS_PER_MINUTE);
    const malformed = await request(app()).post("/api/hr/profile/me/documents").set("Content-Type", MULTIPART).send("--not-the-boundary\r\ngarbage");
    expect(malformed.status).toBe(429);
    expect(malformed.body.code).toBe("HR_DOCUMENT_RATE_LIMITED");
    const declared = HR_DOCUMENT_MAX_BYTES * 3;
    const oversized = await raw("POST", "/api/hr/profile/me/documents", {
      user: currentUserId,
      headers: { "content-type": MULTIPART, "content-length": declared },
      body: multipartBody(PDF),
      end: false
    });
    try {
      expect(answered(await oversized.answer).status).toBe(429);
    } finally {
      oversized.client.destroy();
      await oversized.close();
    }
    expect(parse).toHaveBeenCalledTimes(HR_DOCUMENT_UPLOADS_PER_MINUTE);
  });

  it(`one person has at most ${2} uploads in flight; the next is 429 before its body is parsed, and others are not held up`, async () => {
    expect(HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT).toBe(2);
    const { gates } = gateUploads();
    const parse = vi.spyOn(hrDocumentUpload, "single");
    const me = currentUserId;
    const mine = (user: string) => request(app()).post("/api/hr/profile/me/documents").set("x-test-user", user).field("typeId", TYPE_ID).attach("file", PDF, "a.pdf");
    const pending: Array<Promise<request.Response>> = [];
    for (let i = 0; i < HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT; i++) pending.push(mine(me).then((r) => r));
    await vi.waitFor(() => expect(gates).toHaveLength(HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT));
    const third = await mine(me);
    expect(third.status).toBe(429);
    expect(third.body).toEqual({ message: "Wait for your other uploads to finish, then try again.", code: "HR_DOCUMENT_RATE_LIMITED" });
    expect(third.headers["retry-after"]).toBe("5");
    expect(parse).toHaveBeenCalledTimes(HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT);
    // Someone else is not held up by it.
    freshUser();
    pending.push(mine(currentUserId).then((r) => r));
    await vi.waitFor(() => expect(gates).toHaveLength(HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT + 1));
    while (gates.length > 0) gates.shift()?.();
    for (const r of await Promise.all(pending)) expect(r.status).toBe(200);
    // Once the first two are answered, the person can upload again.
    restoreUploadMock();
    expect((await mine(me)).status).toBe(200);
  });

  it(`at most ${4} uploads run at once; ${8} more are admitted and wait; past that it is 503 HR_DOCUMENT_BUSY with Retry-After before the body is parsed, and not logged as a fault`, async () => {
    expect(HR_DOCUMENT_UPLOADS_IN_FLIGHT).toBe(4);
    expect(HR_DOCUMENT_UPLOADS_QUEUED).toBe(8);
    const { gates, state } = gateUploads();
    const total = HR_DOCUMENT_UPLOADS_IN_FLIGHT + HR_DOCUMENT_UPLOADS_QUEUED;
    // Each from its own user (the per-user caps are not what is tested here).
    const pending: Array<Promise<request.Response>> = [];
    for (let i = 0; i < total; i++) {
      freshUser();
      pending.push(ROUTES.myUpload().set("x-test-user", currentUserId).then((r) => r));
    }
    await vi.waitFor(() => expect(gates).toHaveLength(HR_DOCUMENT_UPLOADS_IN_FLIGHT));
    await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual({ admitted: total, running: HR_DOCUMENT_UPLOADS_IN_FLIGHT, waiting: HR_DOCUMENT_UPLOADS_QUEUED, users: total }));
    const parse = vi.spyOn(hrDocumentUpload, "single");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    freshUser();
    // A body the parser would refuse: the busy answer comes first, so it is never read.
    const busy = await request(app()).post("/api/hr/profile/me/documents").set("x-test-user", currentUserId).set("Content-Type", MULTIPART).send("garbage");
    expect(busy.status).toBe(503);
    expect(busy.body).toEqual({ message: "Many documents are being uploaded right now. Try again in a few seconds.", code: "HR_DOCUMENT_BUSY" });
    expect(busy.headers["retry-after"]).toBe("5");
    expect(busy.headers["cache-control"]).toBe("no-store");
    expect(parse).not.toHaveBeenCalled();
    // A deliberate refusal, not a fault: no stack trace in the log.
    expect(errors).not.toHaveBeenCalled();
    // Release them one at a time: every queued one runs, never more than the cap at once.
    while (uploadHrDocument.mock.calls.length < total || gates.length > 0) {
      await vi.waitFor(() => expect(gates.length).toBeGreaterThan(0));
      gates.shift()?.();
    }
    for (const r of await Promise.all(pending)) expect(r.status).toBe(200);
    expect(state.peak).toBe(HR_DOCUMENT_UPLOADS_IN_FLIGHT);
    expect(uploadHrDocument).toHaveBeenCalledTimes(total);
  });

  it("an upload that fails (the service rejects or throws, the parser refuses) gives its admission back", async () => {
    const over = HR_DOCUMENT_UPLOADS_IN_FLIGHT + HR_DOCUMENT_UPLOADS_QUEUED + 1;
    const me = currentUserId;
    const mine = () => request(app()).post("/api/hr/profile/me/documents").set("x-test-user", me).field("typeId", TYPE_ID).attach("file", PDF, "a.pdf");
    for (let i = 0; i < over; i++) {
      if (i % 2 === 0) uploadHrDocument.mockRejectedValueOnce(new AppError(409, "This file is already on this person's record.", { code: "HR_DOCUMENT_DUPLICATE" }));
      else
        uploadHrDocument.mockImplementationOnce(() => {
          throw new AppError(409, "This file is already on this person's record.", { code: "HR_DOCUMENT_DUPLICATE" });
        });
      expect((await mine()).status, `failure ${i}`).toBe(409);
    }
    expect(hrDocumentUploadLoad()).toEqual(idle);
    // Parser refusals, past both caps (another person: the per-minute allowance is not what is tested).
    freshUser();
    for (let i = 0; i < over; i++) {
      const res = await request(app()).post("/api/hr/profile/me/documents").field("typeId", TYPE_ID).attach("file", PDF, "a.pdf").attach("file", PDF, "b.pdf");
      expect(res.status, `parser refusal ${i}`).toBe(422);
    }
    expect(hrDocumentUploadLoad()).toEqual(idle);
    expect((await mine()).status).toBe(200);
  });

  it("a client that hangs up gives its admission back: while sending, while queued (the service is skipped), and while running", async () => {
    // 1. While the body is still arriving.
    const body = multipartBody(PDF);
    const sending = await raw("POST", "/api/hr/profile/me/documents", {
      user: currentUserId,
      headers: { "content-type": MULTIPART, "content-length": body.length + 1000 },
      body,
      end: false
    });
    await vi.waitFor(() => expect(hrDocumentUploadLoad().admitted).toBe(1));
    sending.client.destroy();
    await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual(idle));
    await sending.close();
    expect(uploadHrDocument).not.toHaveBeenCalled();

    // 2. While waiting for a running slot: the service is never called for it.
    const { gates } = gateUploads();
    const pending: Array<Promise<request.Response>> = [];
    for (let i = 0; i < HR_DOCUMENT_UPLOADS_IN_FLIGHT; i++) {
      freshUser();
      pending.push(ROUTES.myUpload().set("x-test-user", currentUserId).then((r) => r));
    }
    await vi.waitFor(() => expect(gates).toHaveLength(HR_DOCUMENT_UPLOADS_IN_FLIGHT));
    freshUser();
    const queued = await raw("POST", "/api/hr/profile/me/documents", { user: currentUserId, headers: { "content-type": MULTIPART }, body });
    await vi.waitFor(() => expect(hrDocumentUploadLoad().waiting).toBe(1));
    queued.client.destroy();
    await settle();
    while (gates.length > 0) gates.shift()?.();
    for (const r of await Promise.all(pending)) expect(r.status).toBe(200);
    await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual(idle));
    await queued.close();
    expect(uploadHrDocument).toHaveBeenCalledTimes(HR_DOCUMENT_UPLOADS_IN_FLIGHT);

    // 3. While the service runs: still counted until the service is done with the bytes, then given back.
    freshUser();
    const running = await raw("POST", "/api/hr/profile/me/documents", { user: currentUserId, headers: { "content-type": MULTIPART }, body });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    running.client.destroy();
    await settle();
    expect(hrDocumentUploadLoad().admitted).toBe(1);
    gates.shift()?.();
    await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual(idle));
    await running.close();
  });
});

describe("what leaves", () => {
  it("maps HRMS_MODULE_OFF, HR_DOCUMENT_RESTRICTED, HR_DOCUMENT_DECIDED, HR_KEYS_MISSING with their status and code (Review Focus 3)", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string, string]> = [
      ["personUpload", 403, "HRMS_MODULE_OFF", "HR documents is switched off for this workspace."],
      ["myUpload", 403, "HRMS_NOT_IN_PLAN", "HR documents is not included in this plan."],
      ["verify", 403, "HRMS_MODULE_OFF", "HR documents is switched off for this workspace."],
      ["download", 403, "HR_DOCUMENT_RESTRICTED", "You can't open documents of this type."],
      ["verify", 409, "HR_DOCUMENT_DECIDED", "This document was already checked or removed."],
      ["reject", 403, "HR_DOCUMENT_SELF_CHECK", "Someone other than the uploader or the person it belongs to must check this document."],
      ["download", 503, "HR_KEYS_MISSING", "HR data keys are not set on this server."],
      ["myUpload", 409, "HR_DOCUMENT_DUPLICATE", "This file is already on this person's record."],
      ["remove", 409, "HR_REQUEST_BUSY", "Someone else is changing HR documents right now. Try again."]
    ];
    for (const [name, status, code, message] of cases) {
      SERVICE[name].mockRejectedValueOnce(new AppError(status, message, { code }));
      const res = await ROUTES[name]();
      const body = name === "download" ? JSON.parse((res.body as Buffer).toString("utf8")) : res.body;
      expect(res.status, `${name} ${code}`).toBe(status);
      expect(body, `${name} ${code}`).toEqual({ message, code });
      expect(res.headers["cache-control"], `${name} ${code}`).toBe("no-store");
      // A refusal never carries the file's attachment headers.
      expect(res.headers["content-disposition"], `${name} ${code}`).toBeUndefined();
    }
    // Delete keeps working with the module off: the route has no module gate of its own (D11).
    expect((await ROUTES.remove()).status).toBe(204);
  });

  it("an unexpected error is a generic 500 HR_INTERNAL logged by code only, without the URL's query or any file name", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fault = Object.assign(new Error(`Duplicate entry 'ABCDE1234F' for ${ID_FILE_NAME}`), { code: "ER_DUP_ENTRY" });
    listHrDocumentQueue.mockRejectedValueOnce(fault);
    const cursor = "99999999-8888-4777-8666-555555555555";
    const res = await request(app()).get(`/api/hr/documents/queue?cursor=${cursor}&take=10`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Something went wrong with this HR request. Try again.", code: "HR_INTERNAL" });
    uploadHrDocument.mockRejectedValueOnce(fault);
    expect((await ROUTES.personUpload()).status).toBe(500);
    const logged = errors.mock.calls.flat().map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join("\n");
    expect(logged).toContain("ER_DUP_ENTRY");
    // No query value (only strict, known keys can reach a service at all), no file name, no driver text.
    expect(logged).not.toMatch(/ABCDE1234F|PAN_|Duplicate entry|99999999|take=10/);
    errors.mockRestore();
  });

  it("every response, refusals included, is Cache-Control: no-store", async () => {
    for (const role of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["HR_ADMIN", HR_ADMIN]
    ] as const) {
      as(role[0], role[1]);
      for (const name of ALL) {
        const res = await ROUTES[name]();
        expect(res.headers["cache-control"], `${role[0]} ${name}`).toBe("no-store");
        expect(res.headers.pragma, `${role[0]} ${name}`).toBe("no-cache");
      }
    }
    expect((await request(app()).get("/api/hr/documents/nope/download")).headers["cache-control"]).toBe("no-store");
    expect((await request(app()).get("/api/hr/people/nope/documents")).headers["cache-control"]).toBe("no-store");
    expect((await request(app()).post("/api/hr/profile/me/documents").send({})).headers["cache-control"]).toBe("no-store");
  });
});
