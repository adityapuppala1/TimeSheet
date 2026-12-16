/**
 * HRMS phase 4b (plan 4b Task 7; D3, D4, D8, D12, D15): the pre-joiner routes at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers, statuses,
 * codes). `requireAuth` is mocked with a mutable user; the pre-joiner and document services are mocked, so these tests are
 * about the gates, the parsing, the limiters and the multipart chain. The rules themselves live in the hr-pre-joiner*
 * service tests.
 *   GET    /pre-joiners?status=&cursor=&take=            hr:view
 *   GET    /pre-joiners/seats                            hr:view (before /:preJoinerId)
 *   GET    /pre-joiners/:preJoinerId                     hr:view
 *   POST   /pre-joiners                                  hr:manage, write limiter
 *   PATCH  /pre-joiners/:preJoinerId                     hr:manage, write limiter
 *   POST   /pre-joiners/:preJoinerId/accept              hr:manage, write limiter
 *   POST   /pre-joiners/:preJoinerId/withdraw            hr:manage, write limiter
 *   POST   /pre-joiners/:preJoinerId/convert             hr:manage, conversion limiter (10 a minute)
 *   GET    /pre-joiners/:preJoinerId/documents           hr:view
 *   POST   /pre-joiners/:preJoinerId/documents           hr:manage, the 3a upload chain (multipart)
 * Permission keys only, never role names. Invented data only (Asha Test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_DOCUMENT_MAX_BYTES, HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-5555-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const PJ = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const TYPE_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const TEMPLATE_ID = "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17";
const NEW_USER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n", "latin1");

const SUMMARY = {
  id: PJ,
  name: "Asha Test",
  status: "OFFERED",
  plannedJoinDate: "2027-01-21",
  joinState: "upcoming",
  daysToJoin: 37,
  designation: null,
  department: null,
  employmentType: null,
  manager: null,
  site: null,
  checklist: null,
  documentsToCheck: 0,
  userId: null
};
const VIEW = {
  ...SUMMARY,
  personalEmail: "asha.personal@example.com",
  phone: "+91 90000 00000",
  acceptedAt: null,
  joinedAt: null,
  withdrawnAt: null,
  withdrawReason: null,
  retainUntil: null,
  seats: null,
  can: { edit: true, accept: true, withdraw: true, convert: false, startChecklist: true, uploadDocuments: true }
};
const SEATS = { limit: 10, used: 8, free: 2, acceptedWaiting: 1 };
const DOC_VIEW = { id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", userId: null, preJoinerId: PJ, status: "PENDING" };
const CONVERT_RESULT = { preJoiner: { ...VIEW, status: "JOINED" }, userId: NEW_USER, checklistRunId: null, checklistStarted: false, documentsMoved: 0, inviteEmail: { sent: true } };

const CREATE_BODY = { name: "Asha Test", plannedJoinDate: "2027-01-21" };
const CONVERT_BODY = { workEmail: "Asha.Test@Example.com", employeeCode: "EMP-0042", joinDate: "2027-01-21" };

const listHrPreJoiners = vi.fn(async (_a: unknown, _q: unknown) => ({ items: [{ ...SUMMARY }], nextCursor: null }));
const getHrSeatHeadroom = vi.fn(async (_a: unknown) => ({ ...SEATS }));
const getHrPreJoiner = vi.fn(async (_a: unknown, _id: string) => ({ ...VIEW }));
const createHrPreJoiner = vi.fn(async (_a: unknown, _b: unknown) => ({ ...VIEW }));
const updateHrPreJoiner = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...VIEW }));
const acceptHrPreJoiner = vi.fn(async (_a: unknown, _id: string) => ({ ...VIEW, status: "ACCEPTED", seats: SEATS }));
const withdrawHrPreJoiner = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...VIEW, status: "WITHDRAWN" }));
const convertHrPreJoiner = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...CONVERT_RESULT }));
const listHrPreJoinerDocuments = vi.fn(async (_a: unknown, _id: string, _q: unknown) => [{ ...DOC_VIEW }]);
const uploadHrPreJoinerDocument = vi.fn(async (_a: unknown, _id: string, _u: { buffer: Buffer; originalName: string; fields: unknown }) => ({ ...DOC_VIEW }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: currentUserId, name: "U", email: "u@x.io", role: currentRole, permissions: currentPermissions ? [...currentPermissions] : undefined } as never;
      next();
    }
  };
});

// Gap fix A2: opening a record writes a deduplicated "viewed" access log row; its own tests are hr-record-views.test.ts.
vi.mock("../../src/services/hr-access-report/record-views.js", () => ({ recordHrRecordView: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: vi.fn(async () => undefined),
  getHrmsStatus: vi.fn()
}));

vi.mock("../../src/services/hr-pre-joiners/pre-joiner-views.js", () => ({
  listHrPreJoiners: (a: unknown, q: unknown) => listHrPreJoiners(a, q),
  getHrSeatHeadroom: (a: unknown) => getHrSeatHeadroom(a),
  getHrPreJoiner: (a: unknown, id: string) => getHrPreJoiner(a, id)
}));
vi.mock("../../src/services/hr-pre-joiners/pre-joiner.service.js", () => ({
  createHrPreJoiner: (a: unknown, b: unknown) => createHrPreJoiner(a, b),
  updateHrPreJoiner: (a: unknown, id: string, b: unknown) => updateHrPreJoiner(a, id, b),
  acceptHrPreJoiner: (a: unknown, id: string) => acceptHrPreJoiner(a, id),
  withdrawHrPreJoiner: (a: unknown, id: string, b: unknown) => withdrawHrPreJoiner(a, id, b)
}));
vi.mock("../../src/services/hr-pre-joiners/pre-joiner-convert.js", () => ({
  convertHrPreJoiner: (a: unknown, id: string, b: unknown) => convertHrPreJoiner(a, id, b)
}));
vi.mock("../../src/services/hr-documents/document.service.js", () => ({
  listHrPreJoinerDocuments: (a: unknown, id: string, q: unknown) => listHrPreJoinerDocuments(a, id, q),
  uploadHrPreJoinerDocument: (a: unknown, id: string, u: { buffer: Buffer; originalName: string; fields: unknown }) => uploadHrPreJoinerDocument(a, id, u)
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");
const { HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES, HR_PRE_JOINER_CONVERTS_PER_MINUTE } = await import("../../src/middleware/hr-document-rate-limit.js");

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
const VIEW_ONLY = [...EMPLOYEE_BASELINE, "hr:view"];

let userSeq = 0;
function as(role: string, perms: string[] | undefined) {
  currentRole = role;
  currentPermissions = perms;
}
/** Each test gets its own user id, so the per-user limiter buckets never carry over between tests. */
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-5555-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

const P = `/api/hr/pre-joiners/${PJ}`;
const ROUTES = {
  list: () => request(app()).get("/api/hr/pre-joiners"),
  seats: () => request(app()).get("/api/hr/pre-joiners/seats"),
  get: () => request(app()).get(P),
  create: () => request(app()).post("/api/hr/pre-joiners").send(CREATE_BODY),
  update: () => request(app()).patch(P).send({ designation: "Engineer" }),
  accept: () => request(app()).post(`${P}/accept`),
  withdraw: () => request(app()).post(`${P}/withdraw`).send({ reason: "DECLINED_OFFER" }),
  convert: () => request(app()).post(`${P}/convert`).send(CONVERT_BODY),
  documents: () => request(app()).get(`${P}/documents`),
  upload: () => request(app()).post(`${P}/documents`).field("typeId", TYPE_ID).attach("file", PDF, "pan.pdf")
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  list: listHrPreJoiners,
  seats: getHrSeatHeadroom,
  get: getHrPreJoiner,
  create: createHrPreJoiner,
  update: updateHrPreJoiner,
  accept: acceptHrPreJoiner,
  withdraw: withdrawHrPreJoiner,
  convert: convertHrPreJoiner,
  documents: listHrPreJoinerDocuments,
  upload: uploadHrPreJoinerDocument
};
const ALL = Object.keys(ROUTES) as RouteName[];
const MOCKS = [...new Set(Object.values(SERVICE))];
const READS: RouteName[] = ["list", "seats", "get", "documents"];
const WRITES: RouteName[] = ["create", "update", "accept", "withdraw", "convert", "upload"];

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of MOCKS) fn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/api/hr/pre-joiners: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an EMPLOYEE and an ADMIN (no hr:*) get 403 on every pre-joiner route (Review Focus 5)", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["ADMIN", ADMIN],
      ["SUPER_ADMIN", undefined]
    ] as const) {
      as(role, perms as string[] | undefined);
      for (const name of ALL) {
        const res = await ROUTES[name]();
        expect(res.status, `${role} ${name}`).toBe(403);
      }
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("HR reads, creates, edits, accepts, withdraws, uploads and converts; an hr:view-only holder reads and gets 403 on every write", async () => {
    as("HR", HR);
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of ALL) expect(SERVICE[name], name).toHaveBeenCalledTimes(1);
    for (const fn of MOCKS) fn.mockClear();

    as("VIEW_ONLY", VIEW_ONLY);
    for (const name of READS) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of WRITES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("GET /pre-joiners/seats is not swallowed by /:preJoinerId", async () => {
    as("HR", HR);
    const res = await ROUTES.seats();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(SEATS);
    expect(getHrSeatHeadroom).toHaveBeenCalledTimes(1);
    expect(getHrPreJoiner).not.toHaveBeenCalled();
  });

  it("a 192-character :preJoinerId is the 404 not-found code, before any gate", async () => {
    as("HR_ADMIN", HR_ADMIN);
    getHrPreJoiner.mockRejectedValueOnce(new AppError(404, "Joiner not found.", { code: "HR_PRE_JOINER_NOT_FOUND" }));
    const unknown = (await ROUTES.get()).body;
    expect(unknown).toEqual({ message: "Joiner not found.", code: "HR_PRE_JOINER_NOT_FOUND" });
    for (const fn of MOCKS) fn.mockClear();

    const long = "a".repeat(192);
    const cases: Array<[string, () => request.Test]> = [
      ["get", () => request(app()).get(`/api/hr/pre-joiners/${long}`)],
      ["update", () => request(app()).patch(`/api/hr/pre-joiners/${long}`).send({ designation: "Engineer" })],
      ["accept", () => request(app()).post(`/api/hr/pre-joiners/${long}/accept`)],
      ["withdraw", () => request(app()).post(`/api/hr/pre-joiners/${long}/withdraw`).send({ reason: "DECLINED_OFFER" })],
      ["convert", () => request(app()).post(`/api/hr/pre-joiners/${long}/convert`).send(CONVERT_BODY)],
      ["documents", () => request(app()).get(`/api/hr/pre-joiners/${long}/documents`)],
      ["upload", () => request(app()).post(`/api/hr/pre-joiners/${long}/documents`).field("typeId", TYPE_ID).attach("file", PDF, "a.pdf")]
    ];
    for (const [name, call] of cases) {
      const res = await call();
      expect(res.status, name).toBe(404);
      expect(res.body, name).toEqual(unknown);
    }
    // Even a caller with no hr:* key gets the not-found answer for a malformed id (no oracle on the gate).
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    expect((await request(app()).get(`/api/hr/pre-joiners/${long}`)).body).toEqual(unknown);
    expect((await request(app()).get(`/api/hr/pre-joiners/${long}/documents`)).body).toEqual(unknown);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    // 191 characters is an id the service judges.
    as("HR", HR);
    expect((await request(app()).get(`/api/hr/pre-joiners/${"a".repeat(191)}`)).status).toBe(200);
    expect(getHrPreJoiner.mock.calls[0][1]).toBe("a".repeat(191));
  });
});

describe("bodies, queries and the actor", () => {
  it("the actor passed to every service is req.user's id and req.ip; a body userId, actorId or createdById is 422 with HR_UNKNOWN_KEY_MESSAGE", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) {
      expect((await ROUTES[name]()).status, name).toBe(200);
      const actor = SERVICE[name].mock.calls[0][0] as Record<string, unknown>;
      expect(actor, name).toEqual({ id: currentUserId, role: "HR_ADMIN", permissions: HR_ADMIN, ip: expect.any(String) });
    }
    // What reaches each service: the route id and the PARSED body (validate() discards its parse).
    expect(getHrPreJoiner.mock.calls[0][1]).toBe(PJ);
    expect(createHrPreJoiner.mock.calls[0][1]).toEqual({
      name: "Asha Test",
      personalEmail: null,
      phone: null,
      plannedJoinDate: "2027-01-21",
      designation: null,
      department: null,
      managerId: null,
      siteId: null,
      employmentType: null
    });
    expect(updateHrPreJoiner.mock.calls[0].slice(1)).toEqual([PJ, { designation: "Engineer" }]);
    expect(acceptHrPreJoiner.mock.calls[0].slice(1)).toEqual([PJ]);
    expect(withdrawHrPreJoiner.mock.calls[0].slice(1)).toEqual([PJ, { reason: "DECLINED_OFFER" }]);
    expect(convertHrPreJoiner.mock.calls[0].slice(1)).toEqual([PJ, { workEmail: "asha.test@example.com", employeeCode: "EMP-0042", joinDate: "2027-01-21", workPhone: null }]);
    expect(listHrPreJoinerDocuments.mock.calls[0].slice(1)).toEqual([PJ, {}]);
    const upload = uploadHrPreJoinerDocument.mock.calls[0];
    expect(upload[1]).toBe(PJ);
    expect(upload[2].fields).toEqual({ typeId: TYPE_ID });
    expect(upload[2].originalName).toBe("pan.pdf");
    for (const fn of MOCKS) fn.mockClear();

    const extra = [
      request(app()).post("/api/hr/pre-joiners").send({ ...CREATE_BODY, createdById: currentUserId }),
      request(app()).post("/api/hr/pre-joiners").send({ ...CREATE_BODY, userId: NEW_USER }),
      request(app()).patch(P).send({ designation: "Engineer", actorId: currentUserId }),
      request(app()).post(`${P}/accept`).send({ userId: NEW_USER }),
      request(app()).post(`${P}/withdraw`).send({ reason: "DECLINED_OFFER", actorId: currentUserId }),
      request(app()).post(`${P}/convert`).send({ ...CONVERT_BODY, userId: NEW_USER }),
      request(app()).post(`${P}/convert`).send({ ...CONVERT_BODY, role: "ADMIN" })
    ];
    for (const pending of extra) {
      const res = await pending;
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_PRE_JOINER_INVALID" });
    }
    // The multipart fields are strict too: an extra field is the 3a fixed answer.
    const field = await request(app()).post(`${P}/documents`).field("typeId", TYPE_ID).field("userId", NEW_USER).attach("file", PDF, "a.pdf");
    expect(field.status).toBe(422);
    expect(field.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_DOCUMENT_INVALID" });
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("validates bodies strictly before the services, with one fixed 422 and no issue list or input", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const res of [
      await request(app()).post("/api/hr/pre-joiners").send({ plannedJoinDate: "2027-01-21" }),
      await request(app()).post("/api/hr/pre-joiners").send({ ...CREATE_BODY, plannedJoinDate: "2027-02-30" }),
      await request(app()).post("/api/hr/pre-joiners").send({ ...CREATE_BODY, personalEmail: "not-an-email-MARKER" }),
      await request(app()).patch(P).send({}),
      await request(app()).post(`${P}/withdraw`).send({ reason: "Changed their mind MARKER" }),
      await request(app()).post(`${P}/convert`).send({ ...CONVERT_BODY, employeeCode: "X".repeat(65) }),
      await request(app()).post(`${P}/convert`).send({ ...CONVERT_BODY, workEmail: "MARKER" })
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("HR_PRE_JOINER_INVALID");
      expect(JSON.stringify(res.body)).not.toContain("issues");
      expect(JSON.stringify(res.body)).not.toContain("MARKER");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("passes the bounded list query on, and refuses an unknown, repeated, nested or overlong query key before the service", async () => {
    as("HR", HR);
    await request(app()).get(`/api/hr/pre-joiners?status=joined&cursor=${PJ}&take=10`);
    expect(listHrPreJoiners.mock.calls[0][1]).toEqual({ status: "joined", cursor: PJ, take: "10" });
    await request(app()).get(`${P}/documents?includeDeleted=true`);
    expect(listHrPreJoinerDocuments.mock.calls[0][2]).toEqual({ includeDeleted: "true" });
    for (const fn of MOCKS) fn.mockClear();

    for (const path of [
      "/api/hr/pre-joiners?userId=x",
      "/api/hr/pre-joiners?status=joined&status=withdrawn",
      "/api/hr/pre-joiners?status[a]=joined",
      `/api/hr/pre-joiners?cursor=${"a".repeat(300)}`,
      "/api/hr/pre-joiners/seats?x=1",
      `${P}?x=1`,
      `${P}/documents?includeDeleted=yes`,
      `${P}/documents?userId=x`
    ]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(422);
      expect(["HR_PRE_JOINER_INVALID", "HR_DOCUMENT_INVALID"], path).toContain(res.body.code);
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("the upload (the 3a multipart chain)", () => {
  it("the upload goes through the 3a multipart chain: no file, a 10 MB+ file and a wrong type get the 3a fixed answers", async () => {
    as("HR", HR);
    const path = `${P}/documents`;
    const noFile = await request(app()).post(path).field("typeId", TYPE_ID);
    expect(noFile.status).toBe(422);
    expect(noFile.body).toEqual({ message: "Choose a file to upload.", code: "HR_DOCUMENT_NO_FILE" });

    // A JSON body (the wrong content type) is refused, never read as the fields.
    const json = await request(app()).post(path).send({ typeId: TYPE_ID });
    expect(json.status).toBe(415);
    expect(json.body).toEqual({ message: "Send the document as a file upload form.", code: "HR_DOCUMENT_MULTIPART_ONLY" });

    const big = Buffer.alloc(HR_DOCUMENT_MAX_BYTES + HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES + 1, 0x41);
    let tooLarge: request.Response | undefined;
    try {
      tooLarge = await request(app()).post(path).field("typeId", TYPE_ID).attach("file", big, "big.pdf");
    } catch (error) {
      // Node may reset the connection while supertest is still sending; either way the service never runs.
      expect(String((error as { code?: string }).code)).toMatch(/EPIPE|ECONNRESET/);
    }
    if (tooLarge) {
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body).toEqual({ message: "Files can be at most 10 MB.", code: "HR_DOCUMENT_TOO_LARGE" });
      expect(tooLarge.headers["cache-control"]).toBe("no-store");
    }

    // A second file is the fixed one-file answer.
    const two = await request(app()).post(path).field("typeId", TYPE_ID).attach("file", PDF, "a.pdf").attach("file", PDF, "b.pdf");
    expect(two.status).toBe(422);
    expect(two.body.code).toBe("HR_DOCUMENT_ONE_FILE");
    expect(uploadHrPreJoinerDocument).not.toHaveBeenCalled();

    // A file type the service refuses passes through with its fixed answer, never the file name.
    uploadHrPreJoinerDocument.mockRejectedValueOnce(new AppError(422, "Upload a PDF, PNG, JPEG or WebP file.", { code: "HR_DOCUMENT_UNSUPPORTED" }));
    const refused = await request(app()).post(path).field("typeId", TYPE_ID).attach("file", PDF, "Asha_Test_PAN.exe");
    expect(refused.status).toBe(422);
    expect(refused.body).toEqual({ message: "Upload a PDF, PNG, JPEG or WebP file.", code: "HR_DOCUMENT_UNSUPPORTED" });
    expect(JSON.stringify(refused.body)).not.toContain("Asha_Test_PAN");
    // The buffer handed to the service is zeroed once it is done (the 3a best effort).
    expect(uploadHrPreJoinerDocument.mock.calls[0][2].buffer.every((b: number) => b === 0)).toBe(true);
  });

  it("the documents module switched off refuses the upload before the body is parsed", async () => {
    as("HR", HR);
    const settings = await import("../../src/services/hrms-settings.service.js");
    vi.mocked(settings.assertHrmsModuleEnabled).mockRejectedValueOnce(new AppError(403, "This HR module is switched off.", { code: "HRMS_MODULE_OFF" }));
    const res = await ROUTES.upload();
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("HRMS_MODULE_OFF");
    expect(uploadHrPreJoinerDocument).not.toHaveBeenCalled();
  });
});

describe("limits, errors and what leaves", () => {
  it("maps every HR_PRE_JOINER_* code, HR_DOCUMENT_NOT_JOINED, HR_REQUEST_BUSY and HRMS_MODULE_OFF with its status and code", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string]> = [
      ["get", 404, "HR_PRE_JOINER_NOT_FOUND"],
      ["documents", 404, "HR_PRE_JOINER_NOT_FOUND"],
      ["create", 403, "HR_PRE_JOINER_FORBIDDEN"],
      ["list", 403, "HR_PRE_JOINER_FORBIDDEN"],
      ["accept", 409, "HR_PRE_JOINER_CHANGED"],
      ["withdraw", 409, "HR_PRE_JOINER_CLOSED"],
      ["upload", 409, "HR_PRE_JOINER_CLOSED"],
      ["create", 409, "HR_PRE_JOINER_DUPLICATE"],
      ["update", 409, "HR_PRE_JOINER_DUPLICATE"],
      ["convert", 409, "HR_PRE_JOINER_NOT_ACCEPTED"],
      ["convert", 409, "HR_PRE_JOINER_EMAIL_TAKEN"],
      ["convert", 409, "HR_PRE_JOINER_CODE_TAKEN"],
      ["convert", 409, "HR_PRE_JOINER_CHANGED"],
      ["convert", 409, "HR_CHECKLIST_RUN_EXISTS"],
      ["upload", 409, "HR_DOCUMENT_NOT_JOINED"],
      ["update", 409, "HR_REQUEST_BUSY"],
      ["convert", 409, "HR_REQUEST_BUSY"],
      ["create", 422, "HR_PRE_JOINER_PLANNED_DATE_RANGE"],
      ["update", 422, "HR_PRE_JOINER_PLANNED_DATE_RANGE"],
      ["convert", 422, "HR_PRE_JOINER_JOIN_DATE_RANGE"],
      ["create", 422, "HR_PRE_JOINER_MANAGER_INVALID"],
      ["convert", 422, "HR_PRE_JOINER_MANAGER_INVALID"],
      ["update", 422, "HR_PRE_JOINER_SITE_INVALID"],
      ["convert", 422, "HR_PRE_JOINER_SITE_INVALID"],
      ["convert", 422, "HR_PRE_JOINER_HAS_CHECKLIST"],
      ["convert", 422, "HR_PRE_JOINER_CODE_INVALID"],
      ["convert", 422, "HR_PRE_JOINER_PHONE_INVALID"],
      ["convert", 402, "HR_PRE_JOINER_NO_SEAT"],
      ["convert", 404, "HR_CHECKLIST_TEMPLATE_NOT_FOUND"],
      ["convert", 409, "HR_CHECKLIST_TEMPLATE_ARCHIVED"],
      ["create", 403, "HRMS_MODULE_OFF"],
      ["accept", 403, "HRMS_MODULE_OFF"],
      ["convert", 403, "HRMS_MODULE_OFF"],
      ["upload", 403, "HRMS_MODULE_OFF"],
      ["list", 422, "HR_CURSOR_INVALID"]
    ];
    for (const [route, status, code] of cases) {
      // A new caller per case, so the conversion allowance (10 a minute) never answers instead of the service.
      freshUser();
      SERVICE[route].mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await ROUTES[route]();
      expect(res.status, `${route} ${code}`).toBe(status);
      expect(res.body, `${route} ${code}`).toEqual({ message: "Fixed text.", code });
      expect(res.headers["cache-control"], `${route} ${code}`).toBe("no-store");
    }
    // A service's own ZodError (it parses again) is the same fixed 422.
    const { ZodError } = await import("zod");
    listHrPreJoiners.mockRejectedValueOnce(new ZodError([{ code: "custom", message: "Choose which joiners to list.", path: ["status"], input: "x" }]));
    const zod = await ROUTES.list();
    expect(zod.status).toBe(422);
    expect(zod.body).toEqual({ message: "Choose which joiners to list.", code: "HR_PRE_JOINER_INVALID" });
    // Escaped lock contention is 409 HR_REQUEST_BUSY; anything else a generic 500 logged by code only.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    convertHrPreJoiner.mockRejectedValueOnce(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    const busy = await ROUTES.convert();
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("HR_REQUEST_BUSY");
    getHrPreJoiner.mockRejectedValueOnce(new Error("Duplicate entry 'asha.personal@example.com' for key"));
    const fault = await ROUTES.get();
    expect(fault.status).toBe(500);
    expect(fault.body.code).toBe("HR_INTERNAL");
    expect(JSON.stringify(fault.body)).not.toContain("asha.personal");
    expect(JSON.stringify(errors.mock.calls)).not.toContain("asha.personal");
    expect(JSON.stringify(errors.mock.calls)).toContain("[hr-pre-joiners]");
  });

  it("conversion is rate-limited at 10 a minute", async () => {
    expect(HR_PRE_JOINER_CONVERTS_PER_MINUTE).toBe(10);
    as("HR", HR);
    for (let i = 0; i < HR_PRE_JOINER_CONVERTS_PER_MINUTE; i += 1) expect((await ROUTES.convert()).status).toBe(200);
    convertHrPreJoiner.mockClear();
    const limited = await ROUTES.convert();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ message: "Too many conversions in a minute. Wait a moment, then try again.", code: "HR_PRE_JOINER_RATE_LIMITED" });
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(convertHrPreJoiner).not.toHaveBeenCalled();
    // Its own bucket: the other writes still answer for the same person.
    expect((await ROUTES.accept()).status).toBe(200);
    // Another person is not held up.
    freshUser();
    expect((await ROUTES.convert()).status).toBe(200);
    // A refused caller spends no allowance: the limiter sits after the gate.
    as("VIEW_ONLY", VIEW_ONLY);
    freshUser();
    for (let i = 0; i < HR_PRE_JOINER_CONVERTS_PER_MINUTE + 2; i += 1) expect((await ROUTES.convert()).status).toBe(403);
    as("HR", HR);
    expect((await ROUTES.convert()).status).toBe(200);
  });

  it("the other writes spend the checklist write allowance (60 a minute), after the gate", async () => {
    as("HR", HR);
    for (let i = 0; i < 60; i += 1) expect((await ROUTES.accept()).status).toBe(200);
    acceptHrPreJoiner.mockClear();
    for (const name of ["create", "update", "accept", "withdraw"] as const) {
      const limited = await ROUTES[name]();
      expect(limited.status, name).toBe(429);
      expect(limited.body.code, name).toBe("HR_CHECKLIST_RATE_LIMITED");
      expect(SERVICE[name], name).not.toHaveBeenCalled();
    }
    // Reads spend nothing.
    expect((await ROUTES.get()).status).toBe(200);
  });

  it("every response, refusals included, is Cache-Control: no-store", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.headers["cache-control"], name).toBe("no-store");
      expect(res.headers.pragma, name).toBe("no-cache");
    }
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    for (const name of ALL) expect((await ROUTES[name]()).headers["cache-control"], name).toBe("no-store");
    for (const path of [`/api/hr/pre-joiners/${"a".repeat(192)}`, `/api/hr/pre-joiners/${"a".repeat(192)}/documents`, "/api/hr/pre-joiners?x=1"]) {
      expect((await request(app()).get(path)).headers["cache-control"], path).toBe("no-store");
    }
  });
});

describe("gap fix A2: opening a candidate writes a viewed row", () => {
  it("logs against the LOADED pre-joiner id", async () => {
    const { recordHrRecordView } = await import("../../src/services/hr-access-report/record-views.js");
    const record = vi.mocked(recordHrRecordView);
    record.mockClear();
    as("HR", HR);
    getHrPreJoiner.mockResolvedValueOnce({ ...VIEW, id: "loaded-pj" });
    expect((await ROUTES.get()).status).toBe(200);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][1]).toEqual({ area: "pre_joiner", preJoinerId: "loaded-pj" });
  });
});
