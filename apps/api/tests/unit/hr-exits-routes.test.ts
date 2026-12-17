/**
 * HRMS phase 6, Task 2 (plan 6 D1-D6, D13): the exit lifecycle routes at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers, statuses,
 * codes). `requireAuth` is mocked with a mutable user; the exit service is mocked, so these tests are about the gates, the
 * parsing, the limiter and the error mapping. The rules themselves live in hr-exits.test.ts. Permission keys only, never role
 * names. Invented data only (Asha Test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-6666-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const ASHA = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const EXIT = "c0ffee00-2222-4333-8444-555566667777";
const RESIGN_BODY = { proposedLastDay: "2027-02-13", reason: "Moving cities" };
const RECORD_BODY = { submittedOn: "2026-12-10", proposedLastDay: "2027-02-13", reason: null };
const ACCEPT_BODY = { lastWorkingDate: "2027-02-13", withoutManager: true, rehireEligible: null };
const INTERVIEW_BODY = { mainReason: "RELOCATION", wentWell: "The team", improve: null, managerSupport: 4, wouldReturn: "YES" };
// subject and interview: the detail route logs the opened record against the loaded subject (gap fix A2).
const VIEW = { id: EXIT, status: "SUBMITTED", subject: { id: "u-subject" }, interview: null };

const svc = {
  getMyExitState: vi.fn(async (..._a: unknown[]) => ({ exit: null, canResign: true, noticeDays: 60, policyLastDayIfToday: "2027-02-13" })),
  submitResignation: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  withdrawMyResignation: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  listTeamExits: vi.fn(async (..._a: unknown[]) => ({ items: [] })),
  managerAcceptExit: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  listHrExits: vi.fn(async (..._a: unknown[]) => ({ items: [], nextCursor: null })),
  getHrExit: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  getHrExitByPerson: vi.fn(async (..._a: unknown[]) => ({ exit: null })),
  recordResignation: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  acceptExit: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  withdrawExit: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  rescindExit: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  recordExitInterview: vi.fn(async (..._a: unknown[]) => ({ ...VIEW })),
  handOffExitFnf: vi.fn(async (..._a: unknown[]) => ({ ...VIEW }))
};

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
  getHrmsStatus: vi.fn(),
  isHrmsModuleOn: vi.fn(async () => true)
}));

vi.mock("../../src/services/hr-offboarding/exit.service.js", () =>
  Object.fromEntries(Object.entries(svc).map(([name, fn]) => [name, (...a: unknown[]) => fn(...a)]))
);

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
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-6666-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

const E = `/api/hr/exits`;
const ROUTES = {
  mine: () => request(app()).get(`${E}/me`),
  resign: () => request(app()).post(`${E}/me`).send(RESIGN_BODY),
  withdrawMine: () => request(app()).post(`${E}/me/withdraw`).send({}),
  team: () => request(app()).get(`${E}/team`),
  managerAccept: () => request(app()).post(`${E}/${EXIT}/manager-accept`).send({}),
  list: () => request(app()).get(`${E}?view=open`),
  detail: () => request(app()).get(`${E}/${EXIT}`),
  byPerson: () => request(app()).get(`${E}/by-person/${ASHA}`),
  record: () => request(app()).post(`${E}/people/${ASHA}`).send(RECORD_BODY),
  accept: () => request(app()).post(`${E}/${EXIT}/accept`).send(ACCEPT_BODY),
  withdraw: () => request(app()).post(`${E}/${EXIT}/withdraw`).send({}),
  rescind: () => request(app()).post(`${E}/${EXIT}/rescind`).send({}),
  interview: () => request(app()).post(`${E}/${EXIT}/interview`).send(INTERVIEW_BODY),
  fnf: () => request(app()).post(`${E}/${EXIT}/fnf-handoff`).send({})
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  mine: svc.getMyExitState,
  resign: svc.submitResignation,
  withdrawMine: svc.withdrawMyResignation,
  team: svc.listTeamExits,
  managerAccept: svc.managerAcceptExit,
  list: svc.listHrExits,
  detail: svc.getHrExit,
  byPerson: svc.getHrExitByPerson,
  record: svc.recordResignation,
  accept: svc.acceptExit,
  withdraw: svc.withdrawExit,
  rescind: svc.rescindExit,
  interview: svc.recordExitInterview,
  fnf: svc.handOffExitFnf
};
const ALL = Object.keys(ROUTES) as RouteName[];
const SIGNED_IN: RouteName[] = ["mine", "resign", "withdrawMine", "team", "managerAccept"];
const VIEWS: RouteName[] = ["list", "detail", "byPerson"];
const MANAGES: RouteName[] = ["record", "accept", "withdraw", "rescind", "interview", "fnf"];
const WRITES: RouteName[] = ["resign", "withdrawMine", "managerAccept", ...MANAGES];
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

describe("/api/hr/exits: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("the signed-in routes answer any user and pass req.user's id, role, permissions and req.ip", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", MANAGER],
      ["ADMIN", ADMIN]
    ] as const) {
      as(role, [...perms]);
      for (const name of SIGNED_IN) {
        SERVICE[name].mockClear();
        const res = await ROUTES[name]();
        expect(res.status, `${role} ${name}`).toBe(200);
        expect(SERVICE[name].mock.calls[0][0], `${role} ${name}`).toEqual({ id: currentUserId, role, permissions: [...perms], ip: expect.any(String) });
      }
    }
    expect(svc.managerAcceptExit.mock.calls[0][1]).toBe(EXIT);
    // The PARSED body reaches the service (validate() discards its parse): trimmed, defaults filled.
    expect(svc.submitResignation.mock.calls[0][1]).toEqual(RESIGN_BODY);
  });

  it("the list and the detail need hr:view; the HR writes need hr:manage", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", MANAGER],
      ["ADMIN", ADMIN],
      ["SUPER_ADMIN", undefined]
    ] as const) {
      as(role, perms ? [...perms] : undefined);
      for (const name of [...VIEWS, ...MANAGES]) expect((await ROUTES[name]()).status, `${role} ${name}`).toBe(403);
    }
    as("VIEW_ONLY", VIEW_ONLY);
    for (const name of VIEWS) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of MANAGES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const name of MANAGES) expect(SERVICE[name], name).not.toHaveBeenCalled();

    as("HR", HR);
    for (const name of MANAGES) expect((await ROUTES[name]()).status, name).toBe(200);
    expect(svc.recordResignation.mock.calls[0].slice(1)).toEqual([ASHA, RECORD_BODY]);
    expect(svc.acceptExit.mock.calls[0].slice(1)).toEqual([EXIT, ACCEPT_BODY]);
    expect(svc.recordExitInterview.mock.calls[0].slice(1)).toEqual([EXIT, INTERVIEW_BODY]);
    expect(svc.listHrExits.mock.calls[0][1]).toEqual({ view: "open" });
  });

  it("D13: rescind also admits hr:approve alone (the service picks per exit); the other HR writes still need hr:manage", async () => {
    as("APPROVER", [...EMPLOYEE_BASELINE, "hr:view", "hr:approve"]);
    expect((await ROUTES.rescind()).status).toBe(200);
    expect(svc.rescindExit.mock.calls[0][1]).toBe(EXIT);
    for (const name of MANAGES.filter((n) => n !== "rescind")) expect((await ROUTES[name]()).status, name).toBe(403);
  });

  it("the interview takes an optional rehireEligible (true, false or null) and refuses anything else as 422 HR_EXIT_INVALID", async () => {
    as("HR", HR);
    for (const rehireEligible of [true, false, null]) {
      const res = await request(app()).post(`${E}/${EXIT}/interview`).send({ ...INTERVIEW_BODY, rehireEligible });
      expect(res.status, String(rehireEligible)).toBe(200);
    }
    expect(svc.recordExitInterview.mock.calls[0][2]).toEqual({ ...INTERVIEW_BODY, rehireEligible: true });
    const bad = await request(app()).post(`${E}/${EXIT}/interview`).send({ ...INTERVIEW_BODY, rehireEligible: "yes" });
    expect(bad.status).toBe(422);
    expect(bad.body).toEqual({ message: "Choose yes or no.", code: "HR_EXIT_INVALID" });
    expect(svc.recordExitInterview).toHaveBeenCalledTimes(3);
  });

  it("a 192-character id is the 404 before any gate; 191 reaches the service", async () => {
    const long = "a".repeat(192);
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["HR_ADMIN", HR_ADMIN]
    ] as const) {
      as(role, [...perms]);
      for (const call of [
        () => request(app()).get(`${E}/${long}`),
        () => request(app()).post(`${E}/${long}/accept`).send(ACCEPT_BODY),
        () => request(app()).post(`${E}/${long}/manager-accept`).send({}),
        () => request(app()).post(`${E}/${long}/rescind`).send({})
      ]) {
        const res = await call();
        expect(res.status, role).toBe(404);
        expect(res.body).toEqual({ message: "Exit not found.", code: "HR_EXIT_NOT_FOUND" });
        expect(res.headers["cache-control"]).toBe("no-store");
      }
      const person = await request(app()).post(`${E}/people/${long}`).send(RECORD_BODY);
      expect(person.status).toBe(404);
      expect(person.body).toEqual({ message: "Person not found", code: "HR_PERSON_NOT_FOUND" });
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    as("HR", HR);
    expect((await request(app()).get(`${E}/${"a".repeat(191)}`)).status).toBe(200);
    expect(svc.getHrExit.mock.calls[0][1]).toBe("a".repeat(191));
  });

  it("an id outside the shared HR id charset (a trailing space, a full-width digit, a dot) is the 404 before any read (isHrRouteId)", async () => {
    as("HR", HR);
    for (const id of ["e-1%20", "e-%EF%BC%91", "e.1", "e-1%00"]) {
      const res = await request(app()).get(`${E}/${id}`);
      expect(res.status, id).toBe(404);
      expect(res.body).toEqual({ message: "Exit not found.", code: "HR_EXIT_NOT_FOUND" });
      const person = await request(app()).post(`${E}/people/${id}`).send(RECORD_BODY);
      expect(person.status, id).toBe(404);
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("GET /exits/by-person/:userId (plan 8 R1)", () => {
  it("needs hr:view (403 before any read), passes the route's person and the actor, and answers the service's { exit }", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", MANAGER],
      ["ADMIN", ADMIN],
      ["HR_MANAGE_ONLY", [...EMPLOYEE_BASELINE, "hr:manage"]]
    ] as const) {
      as(role, [...perms]);
      const refused = await ROUTES.byPerson();
      expect(refused.status, role).toBe(403);
      expect(refused.headers["cache-control"], role).toBe("no-store");
    }
    expect(svc.getHrExitByPerson).not.toHaveBeenCalled();
    as("VIEW_ONLY", VIEW_ONLY);
    svc.getHrExitByPerson.mockResolvedValueOnce({ exit: { id: EXIT, status: "ACCEPTED" } });
    const res = await ROUTES.byPerson();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exit: { id: EXIT, status: "ACCEPTED" } });
    expect(svc.getHrExitByPerson.mock.calls[0]).toEqual([{ id: currentUserId, role: "VIEW_ONLY", permissions: VIEW_ONLY, ip: expect.any(String) }, ASHA]);
  });

  it("a bad person id is the 404 before any gate or read; it takes no query; it is never read as an :exitId", async () => {
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["HR", HR]
    ] as const) {
      as(role, [...perms]);
      for (const id of ["a".repeat(192), "e-1%20", "e.1"]) {
        const res = await request(app()).get(`${E}/by-person/${id}`);
        expect(res.status, `${role} ${id}`).toBe(404);
        expect(res.body).toEqual({ message: "Person not found", code: "HR_PERSON_NOT_FOUND" });
      }
    }
    as("HR", HR);
    const query = await request(app()).get(`${E}/by-person/${ASHA}?status=open`);
    expect(query.status).toBe(422);
    expect(query.body.code).toBe("HR_EXIT_INVALID");
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    expect((await ROUTES.byPerson()).status).toBe(200);
    expect(svc.getHrExit).not.toHaveBeenCalled();
  });
});

describe("bodies, queries and the actor", () => {
  it("a body userId, actorId or exitId is 422 with HR_UNKNOWN_KEY_MESSAGE", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const pending of [
      request(app()).post(`${E}/me`).send({ ...RESIGN_BODY, userId: ASHA }),
      request(app()).post(`${E}/me/withdraw`).send({ userId: ASHA }),
      request(app()).post(`${E}/${EXIT}/manager-accept`).send({ actorId: currentUserId }),
      request(app()).post(`${E}/people/${ASHA}`).send({ ...RECORD_BODY, userId: ASHA }),
      request(app()).post(`${E}/${EXIT}/accept`).send({ ...ACCEPT_BODY, exitId: EXIT }),
      request(app()).post(`${E}/${EXIT}/rescind`).send({ actorId: currentUserId }),
      request(app()).post(`${E}/${EXIT}/interview`).send({ ...INTERVIEW_BODY, userId: ASHA }),
      request(app()).post(`${E}/${EXIT}/fnf-handoff`).send({ userId: ASHA })
    ]) {
      const res = await pending;
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_EXIT_INVALID" });
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("validates bodies strictly before the services, with one fixed 422 and no input in it", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const res of [
      await request(app()).post(`${E}/me`).send({}),
      await request(app()).post(`${E}/me`).send({ proposedLastDay: "2027-02-30" }),
      await request(app()).post(`${E}/me`).send({ proposedLastDay: "2027-02-13", reason: `MARKER${"x".repeat(1001)}` }),
      await request(app()).post(`${E}/${EXIT}/accept`).send({ lastWorkingDate: "MARKER" }),
      await request(app()).post(`${E}/${EXIT}/interview`).send({ ...INTERVIEW_BODY, managerSupport: 6 }),
      await request(app()).post(`${E}/${EXIT}/interview`).send({ ...INTERVIEW_BODY, mainReason: "MARKER_HEALTH" }),
      await request(app()).post(`${E}/people/${ASHA}`).send({ ...RECORD_BODY, submittedOn: "MARKER" })
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("HR_EXIT_INVALID");
      expect(Object.keys(res.body).sort()).toEqual(["code", "message"]);
      expect(JSON.stringify(res.body)).not.toContain("MARKER");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("the reads other than the list take no query", async () => {
    as("HR", HR);
    for (const path of [`${E}/me?userId=x`, `${E}/team?x=1`, `${E}/${EXIT}?a=1`]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(422);
      expect(res.body.code, path).toBe("HR_EXIT_INVALID");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("limits, errors and what leaves", () => {
  it("maps every listed code with its status and code", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string]> = [
      ["detail", 404, "HR_EXIT_NOT_FOUND"],
      ["record", 404, "HR_PERSON_NOT_FOUND"],
      ["accept", 403, "HR_EXIT_SELF"],
      ["resign", 403, "HRMS_MODULE_OFF"],
      ["rescind", 403, "HR_EXIT_FORBIDDEN"],
      ["resign", 409, "HR_EXIT_OPEN"],
      ["accept", 409, "HR_EXIT_DECIDED"],
      ["accept", 409, "HR_EXIT_NOTICE_SHORT"],
      ["accept", 409, "HR_EXIT_MANAGER_PENDING"],
      ["record", 409, "HR_EXIT_REQUEST_PENDING"],
      ["withdraw", 409, "HR_REQUEST_BUSY"],
      ["resign", 422, "HR_EXIT_DAY_INVALID"],
      ["list", 422, "HR_CURSOR_INVALID"]
    ];
    for (const [route, status, code] of cases) {
      freshUser();
      SERVICE[route].mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await ROUTES[route]();
      expect(res.status, `${route} ${code}`).toBe(status);
      expect(res.body, `${route} ${code}`).toEqual({ message: "Fixed text.", code });
      expect(res.headers["cache-control"], `${route} ${code}`).toBe("no-store");
    }
    // A service's own ZodError (the list query) is the same fixed 422.
    const { ZodError } = await import("zod");
    svc.listHrExits.mockRejectedValueOnce(new ZodError([{ code: "custom", message: "Choose Open, Left or Withdrawn.", path: ["view"], input: "x" }]));
    const zod = await ROUTES.list();
    expect(zod.status).toBe(422);
    expect(zod.body).toEqual({ message: "Choose Open, Left or Withdrawn.", code: "HR_EXIT_INVALID" });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    svc.acceptExit.mockRejectedValueOnce(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    const busy = await ROUTES.accept();
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("HR_REQUEST_BUSY");
    svc.getHrExit.mockRejectedValueOnce(new Error("Duplicate entry 'Asha Test MARKER' for key"));
    const fault = await ROUTES.detail();
    expect(fault.status).toBe(500);
    expect(fault.body.code).toBe("HR_INTERNAL");
    expect(JSON.stringify(fault.body)).not.toContain("MARKER");
    expect(JSON.stringify(errors.mock.calls)).not.toContain("MARKER");
    expect(JSON.stringify(errors.mock.calls)).toContain("[hr-exits]");
  });

  it("writes are rate-limited at 60 a minute, after the gate; reads spend nothing", async () => {
    as("HR", HR);
    for (let i = 0; i < 60; i += 1) expect((await ROUTES.accept()).status).toBe(200);
    for (const name of WRITES) {
      SERVICE[name].mockClear();
      const limited = await ROUTES[name]();
      expect(limited.status, name).toBe(429);
      expect(limited.body.code, name).toBe("HR_CHECKLIST_RATE_LIMITED");
      // Plan 8 R7: the shared allowance's 429 names exits, not checklist updates.
      expect(limited.body.message, name).toBe("Too many exit changes in a minute. Wait a moment, then try again.");
      expect(limited.headers["cache-control"], name).toBe("no-store");
      expect(SERVICE[name], name).not.toHaveBeenCalled();
    }
    for (const name of ["mine", "team", "list", "detail", "byPerson"] as const) expect((await ROUTES[name]()).status, name).toBe(200);
    // A refused caller spends no allowance: the limiter sits after the hr:manage gate.
    freshUser();
    as("VIEW_ONLY", VIEW_ONLY);
    for (let i = 0; i < 62; i += 1) expect((await ROUTES.accept()).status).toBe(403);
    as("HR", HR);
    expect((await ROUTES.accept()).status).toBe(200);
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
  });
});

describe("gap fix A2: opening an exit writes a viewed row", () => {
  it("logs against the LOADED exit and subject ids, with whether the interview was in the view; the list logs nothing", async () => {
    const { recordHrRecordView } = await import("../../src/services/hr-access-report/record-views.js");
    const record = vi.mocked(recordHrRecordView);
    record.mockClear();
    as("VIEW_ONLY", VIEW_ONLY);
    svc.getHrExit.mockResolvedValueOnce({ ...VIEW, id: "loaded-exit", subject: { id: "loaded-subject" }, interview: { mainReason: "RELOCATION" } } as never);
    expect((await ROUTES.detail()).status).toBe(200);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ id: currentUserId });
    expect(record.mock.calls[0][1]).toEqual({ area: "exit", exitId: "loaded-exit", subjectUserId: "loaded-subject", interview: true });
    expect((await ROUTES.list()).status).toBe(200);
    expect(record).toHaveBeenCalledTimes(1);
  });
});
