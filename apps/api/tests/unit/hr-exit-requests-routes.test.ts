/**
 * HRMS phase 6, Task 3 (plan 6 D5, D7, D13): the exit maker-checker request routes at the boundary, through the real hrmsRouter.
 *   POST /exits/people/:userId/initiate-requests         hr:manage, limit   requestExitInitiate
 *   POST /exits/:exitId/notice-waiver-requests           hr:manage, limit   requestNoticeWaiver
 *   POST /exits/:exitId/last-day-requests                hr:manage, limit   requestLastDayChange
 *   POST /exits/:exitId/fnf-signoff-requests             hr:manage, limit   requestFnfSignoff
 *   POST /probation/people/:userId/termination-requests  hr:manage, limit   requestProbationTermination
 * `requireAuth` is mocked with a mutable user; the request services are mocked, so these tests are about the gates, the id
 * checks, the parsing, the limiter and the error mapping (the rules live in hr-exit-handlers / hr-probation-terminate tests).
 * Permission keys only, never role names. Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-6666-4a5b-9c8d-000000000001";
let currentPermissions: string[] | undefined = [];

const KIRAN = "0f8e7d6c-5b4a-4321-8fed-cba987650001";
const EXIT = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const REASON = "Contract ends with the project";
const REQUEST_VIEW = { id: "c0ffee00-2222-4222-8333-444455556666", status: "PENDING" };

const requestExitInitiate = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...REQUEST_VIEW, kind: "EXIT_INITIATE" }));
const requestNoticeWaiver = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...REQUEST_VIEW, kind: "NOTICE_WAIVE" }));
const requestLastDayChange = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...REQUEST_VIEW, kind: "LWD_CHANGE" }));
const requestFnfSignoff = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...REQUEST_VIEW, kind: "FNF_SIGNOFF" }));
const requestProbationTermination = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...REQUEST_VIEW, kind: "PROBATION_TERMINATE" }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: currentUserId, name: "U", email: "u@x.io", role: "EMPLOYEE", permissions: currentPermissions ? [...currentPermissions] : undefined } as never;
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
vi.mock("../../src/services/hr-offboarding/exit-handlers.js", () => ({
  requestExitInitiate: (a: unknown, id: string, b: unknown) => requestExitInitiate(a, id, b),
  requestNoticeWaiver: (a: unknown, id: string, b: unknown) => requestNoticeWaiver(a, id, b),
  requestLastDayChange: (a: unknown, id: string, b: unknown) => requestLastDayChange(a, id, b),
  requestFnfSignoff: (a: unknown, id: string, b: unknown) => requestFnfSignoff(a, id, b)
}));
vi.mock("../../src/services/hr-probation/probation-terminate.handler.js", () => ({
  requestProbationTermination: (a: unknown, id: string, b: unknown) => requestProbationTermination(a, id, b)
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

const BASE = ["timesheets:write", "tickets:view"];
const HR = [...BASE, "hr:view", "hr:manage", "hr:documents:sensitive"];
const VIEW_ONLY = [...BASE, "hr:view"];
const ADMIN = [...BASE, "users:manage", "audit:view", "settings:manage"];

let seq = 0;
function freshUser(perms: string[]) {
  seq += 1;
  currentUserId = `8b3f1c2e-6666-4a5b-9c8d-${String(seq).padStart(12, "0")}`;
  currentPermissions = perms;
}

const LAST_DAY = { lastWorkingDate: "2027-01-31", reason: REASON };
const ROUTES = {
  initiate: (id = KIRAN, body: unknown = { type: "TERMINATION", lastWorkingDate: "2027-01-31", rehireEligible: false, reason: REASON }) =>
    request(app()).post(`/api/hr/exits/people/${id}/initiate-requests`).send(body as object),
  waiver: (id = EXIT, body: unknown = LAST_DAY) => request(app()).post(`/api/hr/exits/${id}/notice-waiver-requests`).send(body as object),
  lastDay: (id = EXIT, body: unknown = LAST_DAY) => request(app()).post(`/api/hr/exits/${id}/last-day-requests`).send(body as object),
  fnf: (id = EXIT, body: unknown = { reason: REASON }) => request(app()).post(`/api/hr/exits/${id}/fnf-signoff-requests`).send(body as object),
  terminate: (id = KIRAN, body: unknown = { lastWorkingDate: "2027-01-31", rehireEligible: null, reason: REASON }) =>
    request(app()).post(`/api/hr/probation/people/${id}/termination-requests`).send(body as object)
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  initiate: requestExitInitiate,
  waiver: requestNoticeWaiver,
  lastDay: requestLastDayChange,
  fnf: requestFnfSignoff,
  terminate: requestProbationTermination
};
const ALL = Object.keys(ROUTES) as RouteName[];
const PERSON_ROUTES: RouteName[] = ["initiate", "terminate"];

beforeEach(() => {
  signedIn = true;
  freshUser(BASE);
  for (const fn of Object.values(SERVICE)) fn.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("exit request routes: who reaches what", () => {
  it("not signed in is 401; without hr:manage (an ADMIN, an hr:view holder) is 403; nothing reaches a service", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    signedIn = true;
    for (const perms of [BASE, ADMIN, VIEW_ONLY]) {
      freshUser(perms);
      for (const name of ALL) {
        const res = await ROUTES[name]();
        expect(res.status, name).toBe(403);
        expect(res.headers["cache-control"], name).toBe("no-store");
      }
    }
    for (const fn of Object.values(SERVICE)) expect(fn).not.toHaveBeenCalled();
  });

  it("an hr:manage holder reaches each service with the actor, the route id and the PARSED body", async () => {
    freshUser(HR);
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(200);
      expect(res.headers["cache-control"], name).toBe("no-store");
      const [actor, id, body] = SERVICE[name].mock.calls[0];
      expect(actor, name).toMatchObject({ id: currentUserId, permissions: HR });
      expect(id, name).toBe(PERSON_ROUTES.includes(name) ? KIRAN : EXIT);
      expect(body, name).toMatchObject({ reason: REASON });
    }
    expect(requestExitInitiate.mock.calls[0][2]).toEqual({ type: "TERMINATION", lastWorkingDate: "2027-01-31", rehireEligible: false, reason: REASON });
  });

  it("an id of 192 characters is the same 404 as an unknown one, before any gate", async () => {
    const long = "a".repeat(192);
    for (const perms of [BASE, HR]) {
      freshUser(perms);
      for (const name of ALL) {
        const res = await ROUTES[name](long);
        expect(res.status, name).toBe(404);
        expect(res.body.code, name).toBe(PERSON_ROUTES.includes(name) ? "HR_PERSON_NOT_FOUND" : "HR_EXIT_NOT_FOUND");
        expect(res.headers["cache-control"], name).toBe("no-store");
      }
    }
    for (const fn of Object.values(SERVICE)) expect(fn).not.toHaveBeenCalled();
  });

  it("a body naming a person (subjectUserId, userId) is refused as an unknown key; a bad day is the fixed message", async () => {
    freshUser(HR);
    const initiate = await ROUTES.initiate(KIRAN, { type: "TERMINATION", lastWorkingDate: "2027-01-31", rehireEligible: false, reason: REASON, subjectUserId: KIRAN });
    expect(initiate.status).toBe(422);
    expect(initiate.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_EXIT_INVALID" });
    const waiver = await ROUTES.waiver(EXIT, { ...LAST_DAY, userId: KIRAN });
    expect(waiver.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_EXIT_INVALID" });
    const fnf = await ROUTES.fnf(EXIT, { reason: REASON, exitId: EXIT });
    expect(fnf.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_EXIT_INVALID" });
    const term = await ROUTES.terminate(KIRAN, { lastWorkingDate: "2027-02-30", rehireEligible: null, reason: REASON });
    expect(term.status).toBe(422);
    expect(term.body).toEqual({ message: "Choose a last working day from today to a year ahead.", code: "HR_PROBATION_INVALID" });
    const resign = await ROUTES.initiate(KIRAN, { type: "RESIGNATION", lastWorkingDate: "2027-01-31", rehireEligible: false, reason: REASON });
    expect(resign.body).toEqual({ message: "Choose a type of exit.", code: "HR_EXIT_INVALID" });
    for (const fn of Object.values(SERVICE)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("exit request routes: errors, limits and what leaves", () => {
  it("maps every listed code with its status and code, always no-store", async () => {
    freshUser(HR);
    const cases: Array<[RouteName, number, string]> = [
      ["initiate", 404, "HR_PERSON_NOT_FOUND"],
      ["waiver", 404, "HR_EXIT_NOT_FOUND"],
      ["initiate", 403, "HRMS_MODULE_OFF"],
      ["terminate", 403, "PROBATION_OFF"],
      ["lastDay", 403, "HR_NOT_MAKER"],
      ["initiate", 409, "HR_EXIT_OPEN"],
      ["initiate", 409, "HR_EXIT_REQUEST_PENDING"],
      ["terminate", 409, "PROBATION_ALREADY_CONFIRMED"],
      ["waiver", 409, "HR_EXIT_DECIDED"],
      ["fnf", 409, "HR_EXIT_FNF_NOT_HANDED_OFF"],
      ["lastDay", 409, "HR_REQUEST_PENDING"],
      ["waiver", 422, "HR_EXIT_NOT_SHORT"],
      ["lastDay", 422, "HR_EXIT_DAY_INVALID"]
    ];
    for (const [route, status, code] of cases) {
      SERVICE[route].mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await ROUTES[route]();
      expect(res.status, `${route} ${code}`).toBe(status);
      expect(res.body, `${route} ${code}`).toEqual({ message: "Fixed text.", code });
      expect(res.headers["cache-control"], `${route} ${code}`).toBe("no-store");
    }
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    requestLastDayChange.mockRejectedValueOnce(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    const busy = await ROUTES.lastDay();
    expect([busy.status, busy.body.code]).toEqual([409, "HR_REQUEST_BUSY"]);
    requestFnfSignoff.mockRejectedValueOnce(new Error("Duplicate entry 'Kiran Test MARKER' for key"));
    const fault = await ROUTES.fnf();
    expect([fault.status, fault.body.code]).toEqual([500, "HR_INTERNAL"]);
    expect(JSON.stringify(fault.body)).not.toContain("MARKER");
    expect(JSON.stringify(errors.mock.calls)).not.toContain("MARKER");
  });

  it("writes are rate-limited after the gate: a refused caller spends nothing", async () => {
    freshUser(VIEW_ONLY);
    for (let i = 0; i < 62; i += 1) expect((await ROUTES.waiver()).status).toBe(403);
    currentPermissions = HR;
    for (let i = 0; i < 60; i += 1) expect((await ROUTES.waiver()).status).toBe(200);
    requestNoticeWaiver.mockClear();
    const limited = await ROUTES.lastDay();
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("HR_CHECKLIST_RATE_LIMITED");
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(requestLastDayChange).not.toHaveBeenCalled();
  });
});
