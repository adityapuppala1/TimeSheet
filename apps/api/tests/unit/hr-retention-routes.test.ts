/**
 * HRMS phase 6 (plan 6 Task 5; D10, D13): the retention routes at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers, statuses,
 * codes). `requireAuth` is mocked with a mutable user; the retention services are mocked, so these tests are about the
 * gates, the parsing and the error map. The rules themselves live in hr-retention-cases.test.ts and hr-anonymiser.test.ts.
 * Permission keys only, never role names. Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let signedIn = true;
let currentUserId = "8b3f1c2e-6666-4a5b-9c8d-000000000001";
let currentPermissions: string[] | undefined = [];

const CASE = "e3000000-0000-4000-8000-000000000001";
const HASH = "a".repeat(64);
const VIEW = { id: CASE, subjectKind: "USER", label: "Ravi Test", employeeCode: null, exitDay: "2018-12-25", nextDueOn: "2026-12-25", state: "coming_up", hold: null, pendingErase: false };
const PREVIEW = { caseId: CASE, previewHash: HASH, dueNow: [], keptUntil: [], blockers: [] };

const listHrRetentionQueue = vi.fn(async (_a: unknown, _q: unknown) => ({ items: [{ ...VIEW }], noExitDateCount: 0 }));
const previewHrRetentionCase = vi.fn(async (_a: unknown, _id: string) => ({ ...PREVIEW }));
const holdHrRetentionCase = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...VIEW, state: "held" }));
const releaseHrRetentionCase = vi.fn(async (_a: unknown, _id: string) => ({ ...VIEW }));
const requestHrRetentionErase = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ id: "req-1", status: "PENDING" }));
const eraseHrPreJoinerNow = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...VIEW, subjectKind: "PRE_JOINER" }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: currentUserId, name: "U", email: "u@x.io", role: "X", permissions: currentPermissions ? [...currentPermissions] : undefined } as never;
      next();
    }
  };
});
vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: vi.fn(async () => undefined),
  isHrmsModuleOn: vi.fn(async () => true),
  getHrmsStatus: vi.fn()
}));
vi.mock("../../src/services/hr-retention/retention-cases.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hr-retention/retention-cases.js")>()),
  listHrRetentionQueue: (a: unknown, q: unknown) => listHrRetentionQueue(a, q),
  holdHrRetentionCase: (a: unknown, id: string, b: unknown) => holdHrRetentionCase(a, id, b),
  releaseHrRetentionCase: (a: unknown, id: string) => releaseHrRetentionCase(a, id)
}));
vi.mock("../../src/services/hr-retention/retention-preview.js", () => ({
  previewHrRetentionCase: (a: unknown, id: string) => previewHrRetentionCase(a, id)
}));
vi.mock("../../src/services/hr-retention/retention-erase.handler.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hr-retention/retention-erase.handler.js")>()),
  requestHrRetentionErase: (a: unknown, id: string, b: unknown) => requestHrRetentionErase(a, id, b)
}));
vi.mock("../../src/services/hr-retention/pre-joiner-erase.js", () => ({
  eraseHrPreJoinerNow: (a: unknown, id: string, b: unknown) => eraseHrPreJoinerNow(a, id, b)
}));
const listHrRetentionNeedsExitDate = vi.fn(async (_a: unknown) => ({ items: [], total: 0 }));
const setHrFormerEmployeeExitDate = vi.fn(async (_a: unknown, id: string, b: { lastWorkingDate: string }) => ({ userId: id, lastWorkingDate: b.lastWorkingDate }));
vi.mock("../../src/services/hr-retention/retention-exit-date.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hr-retention/retention-exit-date.js")>()),
  listHrRetentionNeedsExitDate: (a: unknown) => listHrRetentionNeedsExitDate(a),
  setHrFormerEmployeeExitDate: (a: unknown, id: string, b: { lastWorkingDate: string }) => setHrFormerEmployeeExitDate(a, id, b)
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
const HR = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const ADMIN = ["users:manage", "audit:view", "settings:manage", ...EMPLOYEE_BASELINE];

let userSeq = 0;
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-6666-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

const P = `/api/hr/retention/cases/${CASE}`;
const ROUTES = {
  queue: () => request(app()).get("/api/hr/retention/cases?view=due"),
  preview: () => request(app()).get(`${P}/preview`),
  hold: () => request(app()).post(`${P}/hold`).send({ reason: "LEGAL_CLAIM", until: "2027-03-31" }),
  release: () => request(app()).post(`${P}/release`),
  eraseRequest: () => request(app()).post(`${P}/erase-requests`).send({ previewHash: HASH, reason: "Retention period ended" }),
  eraseNow: () => request(app()).post(`${P}/erase-now`).send({ previewHash: HASH, confirm: "ERASE" })
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  queue: listHrRetentionQueue,
  preview: previewHrRetentionCase,
  hold: holdHrRetentionCase,
  release: releaseHrRetentionCase,
  eraseRequest: requestHrRetentionErase,
  eraseNow: eraseHrPreJoinerNow
};
const ALL = Object.keys(ROUTES) as RouteName[];
const MOCKS = Object.values(SERVICE);

beforeEach(() => {
  signedIn = true;
  freshUser();
  currentPermissions = HR_ADMIN;
  for (const fn of MOCKS) fn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/api/hr/retention: who reaches what", () => {
  it("401 to a caller who is not signed in; no service runs", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("403 to HR without hr:config, to an ADMIN and to an employee; no service runs; every answer is no-store", async () => {
    for (const perms of [HR, ADMIN, EMPLOYEE_BASELINE]) {
      currentPermissions = perms;
      for (const name of ALL) {
        const res = await ROUTES[name]();
        expect(res.status, name).toBe(403);
        expect(res.headers["cache-control"], name).toContain("no-store");
      }
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an hr:config holder reaches every route; the actor is req.user and the parsed body reaches the service", async () => {
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(200);
      expect(res.headers["cache-control"], name).toContain("no-store");
      expect(res.headers.pragma, name).toBe("no-cache");
      const [actor, second] = SERVICE[name].mock.calls[0] as [Record<string, unknown>, unknown, unknown];
      expect(actor).toMatchObject({ id: currentUserId });
      if (name !== "queue") expect(second, name).toBe(CASE);
    }
    expect(listHrRetentionQueue.mock.calls[0][1]).toEqual({ view: "due" });
    expect(holdHrRetentionCase.mock.calls[0][2]).toEqual({ reason: "LEGAL_CLAIM", until: "2027-03-31" });
    expect(requestHrRetentionErase.mock.calls[0][2]).toEqual({ previewHash: HASH, reason: "Retention period ended" });
    expect(eraseHrPreJoinerNow.mock.calls[0][2]).toEqual({ previewHash: HASH, confirm: "ERASE" });
  });

  it("a case id over 191 characters is the not-found 404 before any gate", async () => {
    currentPermissions = EMPLOYEE_BASELINE;
    const res = await request(app()).get(`/api/hr/retention/cases/${"x".repeat(192)}/preview`);
    expect([res.status, res.body.code]).toEqual([404, "HR_RETENTION_CASE_NOT_FOUND"]);
    expect(previewHrRetentionCase).not.toHaveBeenCalled();
  });
});

describe("/api/hr/retention: parsing and errors", () => {
  it("unknown keys, a bad hold, a missing ERASE and a query on the preview are 422 HR_RETENTION_INVALID; no service runs", async () => {
    const cases = [
      request(app()).post(`${P}/hold`).send({ reason: "LEGAL_CLAIM", until: null, note: "Ravi's lawyer" }),
      request(app()).post(`${P}/hold`).send({ reason: "BECAUSE" }),
      request(app()).post(`${P}/release`).send({ actorId: "someone" }),
      request(app()).post(`${P}/erase-requests`).send({ previewHash: "short", reason: "Retention period ended" }),
      request(app()).post(`${P}/erase-requests`).send({ previewHash: HASH, reason: "Retention period ended", makerId: "x" }),
      request(app()).post(`${P}/erase-now`).send({ previewHash: HASH }),
      request(app()).get(`${P}/preview?debug=1`),
      request(app()).get("/api/hr/retention/cases?view=due&take=5")
    ];
    for (const pending of cases) {
      const res = await pending;
      expect([res.status, res.body.code]).toEqual([422, "HR_RETENTION_INVALID"]);
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("service AppErrors pass through with their code; anything else is a generic 500", async () => {
    const pass = [
      new AppError(409, "This person is active again, so their record is kept.", { code: "HR_RETENTION_BLOCKED" }),
      new AppError(409, "The records changed since the preview. Preview again.", { code: "HR_RETENTION_CHANGED" }),
      new AppError(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" }),
      new AppError(404, "Retention case not found.", { code: "HR_RETENTION_CASE_NOT_FOUND" })
    ];
    for (const error of pass) {
      requestHrRetentionErase.mockRejectedValueOnce(error);
      const res = await ROUTES.eraseRequest();
      expect([res.status, res.body.code]).toEqual([error.statusCode, error.code]);
    }
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    eraseHrPreJoinerNow.mockRejectedValueOnce(new Error("Ravi Test MARKER internal"));
    const res = await ROUTES.eraseNow();
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("MARKER");
  });
});

describe("gap fix C2: Needs an exit date", () => {
  const PERSON = "8b3f1c2e-7777-4a5b-9c8d-000000000001";
  const list = () => request(app()).get("/api/hr/retention/needs-exit-date");
  const setDay = (body: unknown = { lastWorkingDate: "2019-06-30" }, id = PERSON) => request(app()).post(`/api/hr/retention/people/${id}/exit-date`).send(body as object);

  beforeEach(() => {
    listHrRetentionNeedsExitDate.mockClear();
    setHrFormerEmployeeExitDate.mockClear();
  });

  it("the list is hr:config (HR without it, an ADMIN, an employee: 403); the write is hr:manage (an ADMIN, an employee: 403)", async () => {
    for (const perms of [HR, ADMIN, EMPLOYEE_BASELINE]) {
      currentPermissions = perms;
      expect((await list()).status).toBe(403);
    }
    for (const perms of [ADMIN, EMPLOYEE_BASELINE]) {
      currentPermissions = perms;
      expect((await setDay()).status).toBe(403);
    }
    expect(listHrRetentionNeedsExitDate).not.toHaveBeenCalled();
    expect(setHrFormerEmployeeExitDate).not.toHaveBeenCalled();

    currentPermissions = HR;
    const res = await setDay();
    expect([res.status, res.body]).toEqual([200, { userId: PERSON, lastWorkingDate: "2019-06-30" }]);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(setHrFormerEmployeeExitDate.mock.calls[0][0]).toMatchObject({ id: currentUserId });

    currentPermissions = HR_ADMIN;
    expect((await list()).body).toEqual({ items: [], total: 0 });
  });

  it("a bad body or an unknown key is 422 HR_RETENTION_INVALID; a malformed id is 404; no service runs", async () => {
    for (const body of [{}, { lastWorkingDate: "2019-02-30" }, { lastWorkingDate: "2019-06-30", userId: "x" }]) {
      const res = await setDay(body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([422, "HR_RETENTION_INVALID"]);
    }
    expect((await request(app()).get("/api/hr/retention/needs-exit-date?take=5")).status).toBe(422);
    const long = await setDay(undefined, "x".repeat(192));
    expect([long.status, long.body.code]).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    expect(setHrFormerEmployeeExitDate).not.toHaveBeenCalled();
    expect(listHrRetentionNeedsExitDate).not.toHaveBeenCalled();
  });
});
