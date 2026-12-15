/**
 * HRMS phase 5 (plan 5 Task 5; D3, D4, D6, D14, D15): the probation routes at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers, statuses,
 * codes). `requireAuth` is mocked with a mutable user; the review service and the extension request service are mocked, so
 * these tests are about the gates, the parsing, the limiter and the error mapping. The rules themselves live in the
 * hr-probation-* service tests.
 *   GET    /probation/my-reviews                              signed in        listMyProbationReviews
 *   GET    /probation/people/:userId                          signed in        getHrProbationPerson (the service: hr:view or the manager)
 *   POST   /probation/people/:userId/reviews                  signed in, limit submitHrProbationReview (the service: D3)
 *   POST   /probation/people/:userId/extension-requests       hr:manage, limit requestProbationExtension
 * Permission keys only, never role names. Invented data only (Asha Test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-5555-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const ASHA = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const PERSON_VIEW = {
  subject: { id: ASHA, name: "Asha Test", avatarUrl: null },
  manager: null,
  joinDate: "2026-09-01",
  endDate: "2027-03-01",
  extended: false,
  status: "ON_PROBATION",
  checkpoints: [],
  pendingExtension: false,
  can: { submit: true, requestExtension: false, confirm: false }
};
const REVIEW_BODY = { checkpointDays: 60, rating: 3, recommendation: "EXTEND", improvements: "Own the release checklist." };
const EXTEND_BODY = { endDate: "2027-06-01", reason: "More time on the payments project" };
const REQUEST_VIEW = { id: "c0ffee00-1111-4222-8333-444455556666", kind: "PROBATION_EXTEND", status: "PENDING" };

const listMyProbationReviews = vi.fn(async (_a: unknown) => ({ items: [] }));
const getHrProbationPerson = vi.fn(async (_a: unknown, _id: string) => ({ ...PERSON_VIEW }));
const submitHrProbationReview = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...PERSON_VIEW }));
const requestProbationExtension = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...REQUEST_VIEW }));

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
  getHrmsStatus: vi.fn(),
  isHrmsModuleOn: vi.fn(async () => true)
}));

vi.mock("../../src/services/hr-probation/review.service.js", () => ({
  listMyProbationReviews: (a: unknown) => listMyProbationReviews(a),
  getHrProbationPerson: (a: unknown, id: string) => getHrProbationPerson(a, id),
  submitHrProbationReview: (a: unknown, id: string, b: unknown) => submitHrProbationReview(a, id, b)
}));
vi.mock("../../src/services/hr-probation/probation-extend.handler.js", () => ({
  requestProbationExtension: (a: unknown, id: string, b: unknown) => requestProbationExtension(a, id, b)
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.set("trust proxy", false);
  a.use(express.json());
  a.use("/api/hr", hrmsRouter);
  a.use(errorHandler);
  return a;
}

const EMPLOYEE_BASELINE = ["timesheets:write", "tickets:view", "tickets:write", "changes:write"];
const MANAGER = [...EMPLOYEE_BASELINE, "approvals:manage"];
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

const P = `/api/hr/probation/people/${ASHA}`;
const ROUTES = {
  mine: () => request(app()).get("/api/hr/probation/my-reviews"),
  person: () => request(app()).get(P),
  submit: () => request(app()).post(`${P}/reviews`).send(REVIEW_BODY),
  extend: () => request(app()).post(`${P}/extension-requests`).send(EXTEND_BODY)
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  mine: listMyProbationReviews,
  person: getHrProbationPerson,
  submit: submitHrProbationReview,
  extend: requestProbationExtension
};
const ALL = Object.keys(ROUTES) as RouteName[];
const MOCKS = Object.values(SERVICE);

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of MOCKS) fn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/api/hr/probation: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("my-reviews answers any signed-in user and passes req.user's id, role, permissions and req.ip", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", MANAGER],
      ["ADMIN", ADMIN],
      ["HR", HR]
    ] as const) {
      as(role, [...perms]);
      listMyProbationReviews.mockClear();
      const res = await ROUTES.mine();
      expect(res.status, role).toBe(200);
      expect(res.body, role).toEqual({ items: [] });
      expect(listMyProbationReviews.mock.calls[0][0], role).toEqual({ id: currentUserId, role, permissions: [...perms], ip: expect.any(String) });
    }
    // A caller with no resolved permission list still reaches it, as an empty list (the service decides).
    as("EMPLOYEE", undefined);
    listMyProbationReviews.mockClear();
    expect((await ROUTES.mine()).status).toBe(200);
    expect((listMyProbationReviews.mock.calls[0][0] as { permissions: string[] }).permissions).toEqual([]);
  });

  it("people/:userId and its reviews pass the actor through; a 192-character id is 404 HR_PERSON_NOT_FOUND before any gate", async () => {
    // Signed in is the only route gate: the service decides who may read (hr:view or the current manager) and write (D3).
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", MANAGER],
      ["HR", HR]
    ] as const) {
      as(role, [...perms]);
      for (const fn of MOCKS) fn.mockClear();
      expect((await ROUTES.person()).status, role).toBe(200);
      expect((await ROUTES.submit()).status, role).toBe(200);
      expect(getHrProbationPerson.mock.calls[0], role).toEqual([{ id: currentUserId, role, permissions: [...perms], ip: expect.any(String) }, ASHA]);
      expect(submitHrProbationReview.mock.calls[0].slice(0, 2), role).toEqual([{ id: currentUserId, role, permissions: [...perms], ip: expect.any(String) }, ASHA]);
    }
    // The PARSED body reaches the service (validate() discards its parse): trimmed, absent text as null.
    expect(submitHrProbationReview.mock.calls[0][2]).toEqual({
      checkpointDays: 60,
      rating: 3,
      recommendation: "EXTEND",
      strengths: null,
      improvements: "Own the release checklist."
    });
    for (const fn of MOCKS) fn.mockClear();

    // The service's not-found answer, for comparison.
    getHrProbationPerson.mockRejectedValueOnce(new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" }));
    const unknown = (await ROUTES.person()).body;
    expect(unknown).toEqual({ message: "Person not found", code: "HR_PERSON_NOT_FOUND" });
    for (const fn of MOCKS) fn.mockClear();

    const long = "a".repeat(192);
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["HR_ADMIN", HR_ADMIN]
    ] as const) {
      as(role, [...perms]);
      for (const [name, call] of [
        ["person", () => request(app()).get(`/api/hr/probation/people/${long}`)],
        ["submit", () => request(app()).post(`/api/hr/probation/people/${long}/reviews`).send(REVIEW_BODY)],
        ["extend", () => request(app()).post(`/api/hr/probation/people/${long}/extension-requests`).send(EXTEND_BODY)]
      ] as const) {
        const res = await call();
        expect(res.status, `${role} ${name}`).toBe(404);
        expect(res.body, `${role} ${name}`).toEqual(unknown);
      }
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    // 191 characters is an id the service judges.
    as("HR", HR);
    expect((await request(app()).get(`/api/hr/probation/people/${"a".repeat(191)}`)).status).toBe(200);
    expect(getHrProbationPerson.mock.calls[0][1]).toBe("a".repeat(191));
  });

  it("extension-requests needs hr:manage: an EMPLOYEE, a MANAGER, an ADMIN and an hr:view-only holder get 403; HR reaches the service", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", MANAGER],
      ["ADMIN", ADMIN],
      ["VIEW_ONLY", VIEW_ONLY],
      ["SUPER_ADMIN", undefined]
    ] as const) {
      as(role, perms ? [...perms] : undefined);
      const res = await ROUTES.extend();
      expect(res.status, role).toBe(403);
    }
    expect(requestProbationExtension).not.toHaveBeenCalled();

    as("HR", HR);
    const res = await ROUTES.extend();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(REQUEST_VIEW);
    expect(requestProbationExtension.mock.calls[0]).toEqual([{ id: currentUserId, role: "HR", permissions: HR, ip: expect.any(String) }, ASHA, EXTEND_BODY]);
  });
});

describe("bodies, queries and the actor", () => {
  it("a body userId, actorId or reviewerId is 422 with HR_UNKNOWN_KEY_MESSAGE", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const pending of [
      request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, userId: ASHA }),
      request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, reviewerId: currentUserId }),
      request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, actorId: currentUserId }),
      request(app()).post(`${P}/extension-requests`).send({ ...EXTEND_BODY, userId: ASHA }),
      request(app()).post(`${P}/extension-requests`).send({ ...EXTEND_BODY, actorId: currentUserId }),
      request(app()).post(`${P}/extension-requests`).send({ ...EXTEND_BODY, reviewerId: currentUserId })
    ]) {
      const res = await pending;
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_PROBATION_INVALID" });
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("validates bodies strictly before the services, with one fixed 422 and no issue list or input", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const res of [
      await request(app()).post(`${P}/reviews`).send({}),
      await request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, rating: 6 }),
      await request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, rating: "3" }),
      await request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, recommendation: "MARKER" }),
      await request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, improvements: null }),
      await request(app()).post(`${P}/reviews`).send({ ...REVIEW_BODY, strengths: `MARKER${"x".repeat(2001)}` }),
      await request(app()).post(`${P}/extension-requests`).send({ ...EXTEND_BODY, endDate: "2027-02-30" }),
      await request(app()).post(`${P}/extension-requests`).send({ ...EXTEND_BODY, reason: "MA" }),
      await request(app()).post(`${P}/extension-requests`).send({ endDate: "MARKER" })
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("HR_PROBATION_INVALID");
      expect(Object.keys(res.body).sort()).toEqual(["code", "message"]);
      expect(JSON.stringify(res.body)).not.toContain("MARKER");
    }
    // The fixed message is the first issue's: a missing improvements on EXTEND says what is missing.
    const why = await request(app()).post(`${P}/reviews`).send({ checkpointDays: 60, rating: 2, recommendation: "TERMINATE" });
    expect(why.body).toEqual({ message: "Say what needs to improve.", code: "HR_PROBATION_INVALID" });
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("the reads take no query: an unknown, repeated or nested key is 422 before the service", async () => {
    as("HR", HR);
    for (const path of ["/api/hr/probation/my-reviews?userId=x", `${P}?x=1`, `${P}?a=1&a=2`, `${P}?a[b]=1`]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(422);
      expect(res.body.code, path).toBe("HR_PROBATION_INVALID");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("limits, errors and what leaves", () => {
  it("maps every listed code with its status and code", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string]> = [
      ["person", 404, "HR_PERSON_NOT_FOUND"],
      ["submit", 404, "HR_PERSON_NOT_FOUND"],
      ["extend", 404, "HR_PERSON_NOT_FOUND"],
      ["submit", 403, "HR_PROBATION_REVIEW_FORBIDDEN"],
      ["submit", 403, "HR_PROBATION_SELF_REVIEW"],
      ["extend", 403, "HR_NOT_MAKER"],
      // Submit checks the switches before it looks the person up (Task 4): a peer sees these, not the 404, when they are off.
      ["submit", 403, "HRMS_MODULE_OFF"],
      ["submit", 403, "PROBATION_OFF"],
      ["submit", 403, "PROBATION_NOT_IN_PLAN"],
      ["extend", 403, "HRMS_MODULE_OFF"],
      ["extend", 403, "PROBATION_OFF"],
      ["extend", 403, "PROBATION_NOT_IN_PLAN"],
      ["submit", 409, "HR_PROBATION_REVIEW_EXISTS"],
      ["submit", 409, "PROBATION_ALREADY_CONFIRMED"],
      ["extend", 409, "PROBATION_ALREADY_CONFIRMED"],
      ["extend", 409, "HR_REQUEST_PENDING"],
      ["extend", 409, "HR_NO_CHECKER"],
      ["submit", 409, "HR_REQUEST_BUSY"],
      ["extend", 409, "HR_REQUEST_BUSY"],
      ["submit", 422, "HR_PROBATION_CHECKPOINT_INVALID"],
      ["extend", 422, "PROBATION_NO_JOIN_DATE"],
      ["extend", 422, "PROBATION_END_NOT_LATER"],
      ["extend", 422, "PROBATION_END_TOO_FAR"]
    ];
    for (const [route, status, code] of cases) {
      freshUser();
      SERVICE[route].mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await ROUTES[route]();
      expect(res.status, `${route} ${code}`).toBe(status);
      expect(res.body, `${route} ${code}`).toEqual({ message: "Fixed text.", code });
      expect(res.headers["cache-control"], `${route} ${code}`).toBe("no-store");
    }
    // A service's own ZodError (it parses again; Task 4's submit schema) is the same fixed 422.
    const { ZodError } = await import("zod");
    submitHrProbationReview.mockRejectedValueOnce(new ZodError([{ code: "custom", message: "Choose a review from the list.", path: ["checkpointDays"], input: 0 }]));
    const zod = await ROUTES.submit();
    expect(zod.status).toBe(422);
    expect(zod.body).toEqual({ message: "Choose a review from the list.", code: "HR_PROBATION_INVALID" });
    requestProbationExtension.mockRejectedValueOnce(new ZodError([{ code: "unrecognized_keys", keys: ["MARKER"], message: "Unrecognized key: MARKER", path: [], input: {} }]));
    const unknownKey = await ROUTES.extend();
    expect(unknownKey.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_PROBATION_INVALID" });
    // Escaped lock contention is 409 HR_REQUEST_BUSY; anything else a generic 500 logged by code only.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    submitHrProbationReview.mockRejectedValueOnce(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    const busy = await ROUTES.submit();
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("HR_REQUEST_BUSY");
    getHrProbationPerson.mockRejectedValueOnce(new Error("Duplicate entry 'Asha Test strengths MARKER' for key"));
    const fault = await ROUTES.person();
    expect(fault.status).toBe(500);
    expect(fault.body.code).toBe("HR_INTERNAL");
    expect(JSON.stringify(fault.body)).not.toContain("MARKER");
    expect(JSON.stringify(errors.mock.calls)).not.toContain("MARKER");
    expect(JSON.stringify(errors.mock.calls)).toContain("[hr-probation]");
  });

  it("writes are rate-limited at 60 a minute, after the gate; reads spend nothing", async () => {
    as("HR", HR);
    for (let i = 0; i < 60; i += 1) expect((await ROUTES.submit()).status).toBe(200);
    submitHrProbationReview.mockClear();
    for (const name of ["submit", "extend"] as const) {
      const limited = await ROUTES[name]();
      expect(limited.status, name).toBe(429);
      expect(limited.body.code, name).toBe("HR_CHECKLIST_RATE_LIMITED");
      expect(limited.headers["cache-control"], name).toBe("no-store");
      expect(SERVICE[name], name).not.toHaveBeenCalled();
    }
    expect((await ROUTES.person()).status).toBe(200);
    expect((await ROUTES.mine()).status).toBe(200);
    // A refused caller spends no allowance: the extension limiter sits after the hr:manage gate.
    freshUser();
    as("VIEW_ONLY", VIEW_ONLY);
    for (let i = 0; i < 62; i += 1) expect((await ROUTES.extend()).status).toBe(403);
    as("HR", HR);
    expect((await ROUTES.extend()).status).toBe(200);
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
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    signedIn = true;
    for (const path of [`/api/hr/probation/people/${"a".repeat(192)}`, "/api/hr/probation/my-reviews?x=1"]) {
      expect((await request(app()).get(path)).headers["cache-control"], path).toBe("no-store");
    }
  });
});
