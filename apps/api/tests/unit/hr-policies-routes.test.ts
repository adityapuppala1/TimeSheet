/**
 * HRMS phase 3b (plan 3b Task 6; D4, D7, D8, D17): the policy library routes at the boundary, through the real
 * hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers,
 * statuses, codes). `requireAuth` is mocked with a mutable user; the policy services are mocked, so these tests are
 * about the gates, the parsing, the multipart middleware and the download response. The rules themselves live in the
 * hr-policy-* service tests.
 *   GET    /policies?includeArchived=                       hr:view or hr:config
 *   POST   /policies                                        hr:config
 *   GET    /policies/scope-options                          hr:config
 *   GET    /policies/:policyId                              hr:view or hr:config
 *   PATCH  /policies/:policyId                              hr:config
 *   POST   /policies/:policyId/archive                      hr:config
 *   POST   /policies/:policyId/versions                     hr:config, upload limiter, multipart
 *   GET    /policies/:policyId/people?status=&cursor=&take= hr:view
 *   GET    /policies/:policyId/versions/:versionId/download signed in, download limiter
 *   POST   /policies/:policyId/acknowledge                  signed in, download limiter
 *   GET    /privacy-notice                                  hr:view or hr:config
 *   POST   /privacy-notice/versions                         hr:config
 *   GET    /profile/me/policies                             signed in
 *   GET    /people/:userId/policies                         hr:view
 * Permission keys only, never role names. Invented data only (Asha Test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_DOCUMENT_MAX_BYTES, HR_POLICY_TEXT_MAX, HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-4444-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const PERSON = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const POLICY_ID = "4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a";
const VERSION_ID = "5e6f7a8b-9c0d-4e1f-9a2b-3c4d5e6f7a8b";
const PDF = Buffer.from("%PDF-1.4\n% TS-PLAINTEXT-MARKER\n1 0 obj << >> endobj\n%%EOF\n", "latin1");

const POLICY_VIEW = {
  id: POLICY_ID,
  kind: "POLICY",
  title: "Code of conduct",
  description: null,
  scope: { employmentTypes: [], siteIds: [] },
  archived: false,
  currentVersion: null,
  counts: { inScope: 0, acknowledged: 0, pending: 0 },
  can: { edit: true, publish: true, archive: true }
};
const DETAIL_VIEW = { ...POLICY_VIEW, versions: [] };
const MY_ITEM = {
  policyId: POLICY_ID,
  kind: "POLICY",
  title: "Code of conduct",
  description: null,
  version: { id: VERSION_ID, number: 1, publishedAt: "2026-12-14T09:00:00.000Z", publishedBy: null, changeNote: null, file: null, body: null },
  status: "ACKNOWLEDGED",
  acknowledgedAt: "2026-12-14T10:00:00.000Z",
  acknowledgedVersion: 1,
  requested: true
};
const POLICY_INPUT = { title: "Code of conduct", description: null, scope: { employmentTypes: [], siteIds: [] } };

let lastDownloadBytes: Buffer | null = null;

const listHrPolicies = vi.fn(async (_a: unknown, _q: unknown) => [{ ...POLICY_VIEW }]);
const getHrPolicy = vi.fn(async (_a: unknown, _id: string) => ({ ...DETAIL_VIEW }));
const createHrPolicy = vi.fn(async (_a: unknown, _b: unknown) => ({ ...POLICY_VIEW }));
const updateHrPolicy = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...POLICY_VIEW }));
const setHrPolicyArchived = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...POLICY_VIEW, archived: true }));
const publishHrPolicyVersion = vi.fn(async (_a: unknown, _id: string, _u: { buffer: Buffer; originalName: string; fields: unknown }) => ({ ...DETAIL_VIEW }));
const listHrPolicyPeople = vi.fn(async (_a: unknown, _id: string, _q: unknown) => ({ items: [], nextCursor: null }));
const downloadHrPolicyVersion = vi.fn(async (_a: unknown, _p: string, _v: string) => {
  lastDownloadBytes = Buffer.from(PDF);
  return { bytes: lastDownloadBytes, mime: "application/pdf", fileName: "code-of-conduct-2026-12-14.pdf" };
});
const hrPolicyScopeOptions = vi.fn(async (_a: unknown) => ({ sites: [{ id: "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c", name: "Head office" }] }));
const listMyHrPolicies = vi.fn(async (_a: unknown) => ({ privacyNotice: null, policies: [{ ...MY_ITEM }], pendingCount: 0 }));
const acknowledgeHrPolicy = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...MY_ITEM }));
const listPersonHrPolicies = vi.fn(async (_a: unknown, _id: string) => [{ ...MY_ITEM }]);
const getHrPrivacyNoticeAdmin = vi.fn(async (_a: unknown) => ({ notice: null, starter: "Starter text" }));
const publishHrPrivacyNotice = vi.fn(async (_a: unknown, _b: unknown) => ({ ...DETAIL_VIEW, kind: "PRIVACY_NOTICE" }));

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

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: vi.fn(async () => undefined),
  getHrmsStatus: vi.fn()
}));

vi.mock("../../src/services/hr-policy-library/policy.service.js", async () => {
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    hrPolicyNotFound: () => new AppError(404, "Policy not found.", { code: "HR_POLICY_NOT_FOUND" }),
    listHrPolicies: (a: unknown, q: unknown) => listHrPolicies(a, q),
    getHrPolicy: (a: unknown, id: string) => getHrPolicy(a, id),
    createHrPolicy: (a: unknown, b: unknown) => createHrPolicy(a, b),
    updateHrPolicy: (a: unknown, id: string, b: unknown) => updateHrPolicy(a, id, b),
    setHrPolicyArchived: (a: unknown, id: string, b: unknown) => setHrPolicyArchived(a, id, b),
    publishHrPolicyVersion: (a: unknown, id: string, u: { buffer: Buffer; originalName: string; fields: unknown }) => publishHrPolicyVersion(a, id, u),
    listHrPolicyPeople: (a: unknown, id: string, q: unknown) => listHrPolicyPeople(a, id, q),
    downloadHrPolicyVersion: (a: unknown, p: string, v: string) => downloadHrPolicyVersion(a, p, v),
    hrPolicyScopeOptions: (a: unknown) => hrPolicyScopeOptions(a)
  };
});
vi.mock("../../src/services/hr-policy-library/acknowledgement.service.js", () => ({
  listMyHrPolicies: (a: unknown) => listMyHrPolicies(a),
  acknowledgeHrPolicy: (a: unknown, id: string, b: unknown) => acknowledgeHrPolicy(a, id, b),
  listPersonHrPolicies: (a: unknown, id: string) => listPersonHrPolicies(a, id)
}));
vi.mock("../../src/services/hr-policy-library/privacy-notice.service.js", () => ({
  getHrPrivacyNoticeAdmin: (a: unknown) => getHrPrivacyNoticeAdmin(a),
  publishHrPrivacyNotice: (a: unknown, b: unknown) => publishHrPrivacyNotice(a, b)
}));

const draftHrPolicyFromFile = vi.fn(async (_a: unknown, _u: { buffer: Buffer; originalName: string }) => ({ ready: false as const, result: { aiUsed: false, message: "off", title: "", sections: {}, notFound: [] } }));
const draftHrPolicyFromText = vi.fn(async (read: { ready: boolean; result?: unknown }, _o: { signal?: AbortSignal }) => read.result);
const publishHrPolicyDraftVersion = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...DETAIL_VIEW }));
vi.mock("../../src/services/company-policy-draft.service.js", () => ({
  readHrPolicyDraftFile: (a: unknown, u: { buffer: Buffer; originalName: string }) => draftHrPolicyFromFile(a, u),
  draftHrPolicyFromText: (r: { ready: boolean; result?: unknown }, o: { signal?: AbortSignal }) => draftHrPolicyFromText(r, o)
}));
vi.mock("../../src/services/hr-policy-library/policy-draft.service.js", () => ({
  publishHrPolicyDraftVersion: (a: unknown, id: string, b: unknown) => publishHrPolicyDraftVersion(a, id, b)
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");
const { hrDocumentUploadLoad, hrDocumentUploadAdmission, hrDocumentUploadRateLimit } = await import("../../src/middleware/hr-document-rate-limit.js");
const { aiRateLimit } = await import("../../src/middleware/ai-rate-limit.js");
const { hrPoliciesRouter } = await import("../../src/controllers/hr-policy-library.controller.js");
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
/** Each test gets its own user id, so the per-user limiter buckets never carry over between tests. */
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-4444-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

/** superagent leaves an application/pdf body unparsed: collect it as bytes. */
function binary(res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
}

const P = `/api/hr/policies/${POLICY_ID}`;
const ROUTES = {
  list: () => request(app()).get("/api/hr/policies"),
  create: () => request(app()).post("/api/hr/policies").send(POLICY_INPUT),
  scopeOptions: () => request(app()).get("/api/hr/policies/scope-options"),
  get: () => request(app()).get(P),
  update: () => request(app()).patch(P).send(POLICY_INPUT),
  archive: () => request(app()).post(`${P}/archive`).send({ archived: true }),
  publish: () => request(app()).post(`${P}/versions`).field("changeNote", "Clearer wording").attach("file", PDF, "policy.pdf"),
  people: () => request(app()).get(`${P}/people?status=pending`),
  download: () => request(app()).get(`${P}/versions/${VERSION_ID}/download`).buffer(true).parse(binary),
  accept: () => request(app()).post(`${P}/acknowledge`).send({ versionId: VERSION_ID }),
  notice: () => request(app()).get("/api/hr/privacy-notice"),
  noticePublish: () => request(app()).post("/api/hr/privacy-notice/versions").send({ body: "x".repeat(60), changeNote: null }),
  mine: () => request(app()).get("/api/hr/profile/me/policies"),
  person: () => request(app()).get(`/api/hr/people/${PERSON}/policies`)
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  list: listHrPolicies,
  create: createHrPolicy,
  scopeOptions: hrPolicyScopeOptions,
  get: getHrPolicy,
  update: updateHrPolicy,
  archive: setHrPolicyArchived,
  publish: publishHrPolicyVersion,
  people: listHrPolicyPeople,
  download: downloadHrPolicyVersion,
  accept: acknowledgeHrPolicy,
  notice: getHrPrivacyNoticeAdmin,
  noticePublish: publishHrPrivacyNotice,
  mine: listMyHrPolicies,
  person: listPersonHrPolicies
};
const ALL = Object.keys(ROUTES) as RouteName[];
const MOCKS = [...new Set(Object.values(SERVICE))];

const SIGNED_IN_ROUTES: RouteName[] = ["mine", "accept", "download"];
const VIEW_ROUTES: RouteName[] = ["list", "get", "people", "notice", "person"];
const CONFIG_ROUTES: RouteName[] = ["create", "update", "archive", "publish", "scopeOptions", "noticePublish"];

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of MOCKS) fn.mockClear();
  assertModule.mockClear();
  lastDownloadBytes = null;
});

afterEach(async () => {
  vi.restoreAllMocks();
  // Every path through an upload gives its admission back.
  await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual({ admitted: 0, running: 0, waiting: 0, users: 0 }));
});

describe("/api/hr policy routes: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an EMPLOYEE reaches /profile/me/policies, acknowledge and download, and gets 403 on every /policies admin route, /privacy-notice and /people/:id/policies", async () => {
    for (const name of SIGNED_IN_ROUTES) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of [...VIEW_ROUTES, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an ADMIN (no hr:*) reaches only the signed-in routes (S8)", async () => {
    as("ADMIN", ADMIN);
    for (const name of SIGNED_IN_ROUTES) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of [...VIEW_ROUTES, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    // A principal with no resolved permission list is refused, not crashed.
    as("SUPER_ADMIN", undefined);
    expect((await ROUTES.list()).status).toBe(403);
  });

  it("HR reaches the reads and gets 403 on create, patch, archive, versions, scope-options and the privacy notice publish; HR_ADMIN reaches them", async () => {
    as("HR", HR);
    for (const name of [...SIGNED_IN_ROUTES, ...VIEW_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of CONFIG_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();

    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of ALL) expect(SERVICE[name], name).toHaveBeenCalled();
  });

  it("hr:config alone (no hr:view) lists policies, reads one and reads the privacy notice, but gets 403 on the people lists", async () => {
    as("CONFIG_ONLY", [...EMPLOYEE_BASELINE, "hr:config"]);
    for (const name of ["list", "get", "notice"] as const) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of ["people", "person"] as const) expect((await ROUTES[name]()).status, name).toBe(403);
    expect(listHrPolicyPeople).not.toHaveBeenCalled();
    expect(listPersonHrPolicies).not.toHaveBeenCalled();
    // Still none of these without either key.
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    for (const name of ["list", "get", "notice"] as const) expect((await ROUTES[name]()).status, name).toBe(403);
  });

  it("acknowledge is rate limited per person (the 3a download allowance): the 61st in a minute is 429 before the service", async () => {
    const { HR_DOCUMENT_DOWNLOADS_PER_MINUTE } = await import("../../src/middleware/hr-document-rate-limit.js");
    for (let i = 0; i < HR_DOCUMENT_DOWNLOADS_PER_MINUTE; i += 1) expect((await ROUTES.accept()).status).toBe(200);
    acknowledgeHrPolicy.mockClear();
    const limited = await ROUTES.accept();
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("HR_DOCUMENT_RATE_LIMITED");
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(acknowledgeHrPolicy).not.toHaveBeenCalled();
    // Another person is not held up.
    freshUser();
    expect((await ROUTES.accept()).status).toBe(200);
  });

  it("a non-UUID :policyId or :versionId is the 404 not-found code, the same answer as an unknown id; a non-UUID :userId is HR_PERSON_NOT_FOUND", async () => {
    as("HR_ADMIN", HR_ADMIN);
    getHrPolicy.mockRejectedValueOnce(new AppError(404, "Policy not found.", { code: "HR_POLICY_NOT_FOUND" }));
    const unknown = await ROUTES.get();
    expect(unknown.status).toBe(404);
    for (const fn of MOCKS) fn.mockClear();

    for (const bad of ["not-a-uuid", "1", `${POLICY_ID}x`, "' OR 1=1 --"]) {
      const id = encodeURIComponent(bad);
      for (const [method, path] of [
        ["get", `/api/hr/policies/${id}`],
        ["patch", `/api/hr/policies/${id}`],
        ["post", `/api/hr/policies/${id}/archive`],
        ["post", `/api/hr/policies/${id}/versions`],
        ["get", `/api/hr/policies/${id}/people?status=pending`],
        ["post", `/api/hr/policies/${id}/acknowledge`],
        ["get", `/api/hr/policies/${id}/versions/${VERSION_ID}/download`],
        ["get", `/api/hr/policies/${POLICY_ID}/versions/${id}/download`]
      ] as const) {
        const res = await request(app())[method](path).send({ versionId: VERSION_ID });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body, `${method} ${path}`).toEqual(unknown.body);
      }
      const person = await request(app()).get(`/api/hr/people/${id}/policies`);
      expect(person.status).toBe(404);
      expect(person.body.code).toBe("HR_PERSON_NOT_FOUND");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("passes the parsed queries on: includeArchived to the list, status/cursor/take to the people list", async () => {
    as("HR", HR);
    await request(app()).get("/api/hr/policies?includeArchived=true");
    expect(listHrPolicies.mock.calls[0][1]).toEqual({ includeArchived: "true" });
    await request(app()).get(`${P}/people?status=acknowledged&cursor=${PERSON}&take=10`);
    expect(listHrPolicyPeople.mock.calls[0][1]).toBe(POLICY_ID);
    expect(listHrPolicyPeople.mock.calls[0][2]).toEqual({ status: "acknowledged", cursor: PERSON, take: "10" });
    expect(listPersonHrPolicies).not.toHaveBeenCalled();
    await ROUTES.person();
    expect(listPersonHrPolicies.mock.calls[0][1]).toBe(PERSON);
  });
});

describe("the policy download (3a D13)", () => {
  it("sends the exact 3a D13 header set and the service's bytes", async () => {
    const res = await ROUTES.download();
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, PDF)).toBe(0);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="code-of-conduct-2026-12-14.pdf"; filename*=UTF-8''code-of-conduct-2026-12-14.pdf`);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers.pragma).toBe("no-cache");
    expect(res.headers["content-length"]).toBe(String(PDF.length));
    for (const h of ["set-cookie", "etag", "last-modified", "location", "expires"]) expect(res.headers[h], h).toBeUndefined();
    expect(downloadHrPolicyVersion.mock.calls[0].slice(1)).toEqual([POLICY_ID, VERSION_ID]);
    await vi.waitFor(() => expect(lastDownloadBytes?.every((b) => b === 0)).toBe(true));
  });

  it("a query string is refused (strict) before the service; HEAD is 405 with Allow: GET", async () => {
    const q = await request(app()).get(`${P}/versions/${VERSION_ID}/download?inline=1`);
    expect(q.status).toBe(422);
    expect(q.body.code).toBe("HR_POLICY_INVALID");
    const head = await request(app()).head(`${P}/versions/${VERSION_ID}/download`);
    expect(head.status).toBe(405);
    expect(head.headers.allow).toBe("GET");
    expect(downloadHrPolicyVersion).not.toHaveBeenCalled();
  });
});

describe("the version upload (multipart)", () => {
  beforeEach(() => as("HR_ADMIN", HR_ADMIN));

  it("a version upload over 10 MB is 413 before the service; no file is 422 HR_DOCUMENT_NO_FILE; an unknown multipart field is 422", async () => {
    const big = Buffer.alloc(HR_DOCUMENT_MAX_BYTES + 64 * 1024 + 1, 0x41);
    big.write("%PDF-1.4\n", 0, "latin1");
    let tooLarge: request.Response | undefined;
    try {
      tooLarge = await request(app()).post(`${P}/versions`).attach("file", big, "policy.pdf");
    } catch (error) {
      expect(String((error as { code?: string }).code)).toMatch(/EPIPE|ECONNRESET/);
    }
    if (tooLarge) {
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body.code).toBe("HR_DOCUMENT_TOO_LARGE");
    }
    expect(publishHrPolicyVersion).not.toHaveBeenCalled();

    const noFile = await request(app()).post(`${P}/versions`).field("changeNote", "Clearer wording");
    expect(noFile.status).toBe(422);
    expect(noFile.body).toEqual({ message: "Choose a file to upload.", code: "HR_DOCUMENT_NO_FILE" });

    const unknownField = await request(app()).post(`${P}/versions`).field("userId", PERSON).attach("file", PDF, "policy.pdf");
    expect(unknownField.status).toBe(422);
    expect(unknownField.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_POLICY_INVALID" });

    const json = await request(app()).post(`${P}/versions`).send({ changeNote: "x" });
    expect(json.status).toBe(415);
    expect(json.body.code).toBe("HR_DOCUMENT_MULTIPART_ONLY");
    expect(publishHrPolicyVersion).not.toHaveBeenCalled();
  });

  it("a full-length change note fits the form (the 3a document field limit would refuse it) and reaches the service with the file", async () => {
    const note = "é".repeat(HR_POLICY_TEXT_MAX);
    const res = await request(app()).post(`${P}/versions`).field("changeNote", note).attach("file", PDF, "policy.pdf");
    expect(res.status).toBe(200);
    const [actor, policyId, upload] = publishHrPolicyVersion.mock.calls[0];
    expect(actor).toMatchObject({ id: currentUserId, role: "HR_ADMIN" });
    expect(policyId).toBe(POLICY_ID);
    expect(upload.fields).toEqual({ changeNote: note });
    expect(upload.originalName).toBe("policy.pdf");
    // The buffer handed to the service is wiped once it is done.
    expect(upload.buffer.every((b) => b === 0)).toBe(true);
    expect(assertModule).toHaveBeenCalledWith("documents");
  });

  it("with the documents module off, a version upload is 403 before its body is parsed", async () => {
    assertModule.mockRejectedValueOnce(new AppError(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" }));
    const res = await ROUTES.publish();
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("HRMS_MODULE_OFF");
    expect(publishHrPolicyVersion).not.toHaveBeenCalled();
  });
});

describe("bodies and what leaves", () => {
  it("acknowledge passes req.user.id and req.ip, never a body userId; an extra body key is 422 with HR_UNKNOWN_KEY_MESSAGE", async () => {
    expect((await ROUTES.accept()).status).toBe(200);
    const [actor, policyId, body] = acknowledgeHrPolicy.mock.calls[0];
    expect(actor).toMatchObject({ id: currentUserId, role: "EMPLOYEE", permissions: EMPLOYEE_BASELINE });
    expect(typeof (actor as { ip?: unknown }).ip).toBe("string");
    expect(policyId).toBe(POLICY_ID);
    expect(body).toEqual({ versionId: VERSION_ID });
    acknowledgeHrPolicy.mockClear();

    const extra = await request(app()).post(`${P}/acknowledge`).send({ versionId: VERSION_ID, userId: PERSON });
    expect(extra.status).toBe(422);
    expect(extra.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_POLICY_INVALID" });
    const missing = await request(app()).post(`${P}/acknowledge`).send({});
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe("HR_POLICY_INVALID");
    expect(JSON.stringify(missing.body)).not.toContain("issues");
    expect(acknowledgeHrPolicy).not.toHaveBeenCalled();

    // /profile/me/policies is the caller's own list; a query is refused.
    expect((await ROUTES.mine()).status).toBe(200);
    expect(listMyHrPolicies.mock.calls[0][0]).toMatchObject({ id: currentUserId });
    expect((await request(app()).get(`/api/hr/profile/me/policies?userId=${PERSON}`)).status).toBe(422);
  });

  it("validates bodies strictly before the services: create, patch, archive and the privacy notice", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const res of [
      await request(app()).post("/api/hr/policies").send({ ...POLICY_INPUT, extra: 1 }),
      await request(app()).patch(P).send({ ...POLICY_INPUT, kind: "PRIVACY_NOTICE" }),
      await request(app()).post(`${P}/archive`).send({ archived: "yes" }),
      await request(app()).post("/api/hr/privacy-notice/versions").send({ body: "too short", changeNote: null })
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("HR_POLICY_INVALID");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("maps HR_POLICY_VERSION_STALE, HR_STORAGE_FULL, HR_STORAGE_NONE, HR_POLICY_ARCHIVED and HRMS_MODULE_OFF with their status and code", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[ReturnType<typeof vi.fn>, RouteName, number, string]> = [
      [acknowledgeHrPolicy, "accept", 409, "HR_POLICY_VERSION_STALE"],
      [publishHrPolicyVersion, "publish", 409, "HR_STORAGE_FULL"],
      [publishHrPolicyVersion, "publish", 409, "HR_STORAGE_NONE"],
      [publishHrPolicyVersion, "publish", 409, "HR_POLICY_ARCHIVED"],
      [createHrPolicy, "create", 403, "HRMS_MODULE_OFF"],
      [publishHrPrivacyNotice, "noticePublish", 403, "HRMS_MODULE_OFF"],
      [createHrPolicy, "create", 409, "HR_POLICY_EXISTS"],
      [updateHrPolicy, "update", 422, "HR_POLICY_KIND"],
      [createHrPolicy, "create", 422, "UNKNOWN_SITE"],
      [listPersonHrPolicies, "person", 404, "HR_PERSON_NOT_FOUND"]
    ];
    for (const [fn, route, status, code] of cases) {
      fn.mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await ROUTES[route]();
      expect(res.status, code).toBe(status);
      expect(res.body, code).toEqual({ message: "Fixed text.", code });
    }
    // Escaped lock contention is 409 HR_REQUEST_BUSY; anything else a generic 500 logged by code only.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    acknowledgeHrPolicy.mockRejectedValueOnce(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    const busy = await ROUTES.accept();
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("HR_REQUEST_BUSY");
    listHrPolicies.mockRejectedValueOnce(new Error("Duplicate entry 'Asha Test' for key"));
    const fault = await ROUTES.list();
    expect(fault.status).toBe(500);
    expect(fault.body.code).toBe("HR_INTERNAL");
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Asha Test");
  });

  it("every response, refusals included, is Cache-Control: no-store", async () => {
    // 200s for HR_ADMIN, 403s for an EMPLOYEE, 404s for a malformed id, 401 signed out.
    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) expect((await ROUTES[name]()).headers["cache-control"], name).toBe("no-store");
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    for (const name of [...VIEW_ROUTES, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).headers["cache-control"], name).toBe("no-store");
    expect((await request(app()).get("/api/hr/policies/nope")).headers["cache-control"]).toBe("no-store");
    expect((await request(app()).get("/api/hr/people/nope/policies")).headers["cache-control"]).toBe("no-store");
  });
});

describe("round 3 phase 3: AI draft and draft -> version routes (hr:config only)", () => {
  const SECTIONS = { purpose: "", scope: "", policy: "Twelve days.", procedure: "", responsibilities: "", exceptions: "", review: "" };
  const draft = () => request(app()).post("/api/hr/policies/draft").attach("file", PDF, "policy.pdf");
  const fromDraft = () => request(app()).post(`${P}/versions/draft`).send({ sections: SECTIONS });

  beforeEach(() => {
    draftHrPolicyFromFile.mockClear();
    draftHrPolicyFromText.mockClear();
    publishHrPolicyDraftVersion.mockClear();
  });

  type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
  const handlersOf = (path: string) =>
    (hrPoliciesRouter.stack as unknown as Layer[]).find((l) => l.route?.path === path && l.route.methods.post)!.route!.stack.map((s) => s.handle);

  it("/draft: the AI rate limit runs after the permission gate and before the upload chain", () => {
    const h = handlersOf("/draft");
    const ai = h.indexOf(aiRateLimit);
    expect(ai).toBe(1);
    expect(h.indexOf(hrDocumentUploadRateLimit)).toBeGreaterThan(ai);
    expect(h.indexOf(hrDocumentUploadAdmission)).toBeGreaterThan(ai);
  });

  it("/:policyId/versions/draft: the upload rate limit, then admission, like the multipart version upload", () => {
    const h = handlersOf("/:policyId/versions/draft");
    expect(h.indexOf(hrDocumentUploadRateLimit)).toBe(1);
    expect(h.indexOf(hrDocumentUploadAdmission)).toBe(2);
  });

  it("the draft's running slot is given back before the AI call, and the AI call gets an abort signal", async () => {
    as("HR_ADMIN", HR_ADMIN);
    let runningAtAi = -1;
    let signal: AbortSignal | undefined;
    draftHrPolicyFromFile.mockImplementationOnce(async () => ({ ready: true, result: { aiUsed: true } }) as never);
    draftHrPolicyFromText.mockImplementationOnce(async (_r, o) => {
      runningAtAi = hrDocumentUploadLoad().running;
      signal = o.signal;
      return { aiUsed: true };
    });
    expect((await draft()).status).toBe(200);
    expect(runningAtAi).toBe(0);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(false);
  });

  it("a client that hangs up during the AI call aborts its signal", async () => {
    as("HR_ADMIN", HR_ADMIN);
    let signal: AbortSignal | undefined;
    let release!: () => void;
    draftHrPolicyFromFile.mockImplementationOnce(async () => ({ ready: true }) as never);
    draftHrPolicyFromText.mockImplementationOnce(async (_r, o) => {
      signal = o.signal;
      await new Promise<void>((r) => (release = r));
      return {};
    });
    const pending = draft().timeout(300).catch(() => null);
    await vi.waitFor(() => expect(signal).toBeDefined());
    await pending;
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
    release();
    await vi.waitFor(() => expect(hrDocumentUploadLoad()).toEqual({ admitted: 0, running: 0, waiting: 0, users: 0 }));
  });

  for (const [who, role, perms] of [
    ["employee", "EMPLOYEE", EMPLOYEE_BASELINE],
    ["HR (hr:view, no hr:config)", "HR", HR],
    ["workspace admin without HR keys", "ADMIN", ADMIN]
  ] as const) {
    it(`${who} is refused on both routes and no service runs`, async () => {
      as(role, [...perms]);
      expect((await draft()).status).toBe(403);
      expect((await fromDraft()).status).toBe(403);
      expect(draftHrPolicyFromFile).not.toHaveBeenCalled();
      expect(publishHrPolicyDraftVersion).not.toHaveBeenCalled();
    });
  }

  it("HR admin reaches both; the draft upload is multipart only and takes no extra fields", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const res = await draft();
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(draftHrPolicyFromFile.mock.calls[0][1].buffer.length).toBe(PDF.length);
    expect(draftHrPolicyFromText).toHaveBeenCalledTimes(1);
    expect(assertModule).toHaveBeenCalledWith("documents");
    expect((await request(app()).post("/api/hr/policies/draft").send({})).status).toBe(415);
    expect((await request(app()).post("/api/hr/policies/draft").field("x", "y").attach("file", PDF, "policy.pdf")).status).toBe(422);
    expect((await fromDraft()).status).toBe(200);
    expect(publishHrPolicyDraftVersion.mock.calls[0][1]).toBe(POLICY_ID);
  });

  it("an oversize draft upload is 413 before the service", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const res = await request(app()).post("/api/hr/policies/draft").attach("file", Buffer.alloc(HR_DOCUMENT_MAX_BYTES + 1, 0x41), "policy.pdf");
    expect(res.status).toBe(413);
    expect(draftHrPolicyFromFile).not.toHaveBeenCalled();
  });
});
