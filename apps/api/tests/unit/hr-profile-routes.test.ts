/**
 * HRMS phase 2 (plan 2 Task 5): /api/hr/profile and /api/hr/people at the boundary, through the real
 * hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what
 * leaves. `requireAuth` is mocked with a mutable user; the profile services and the engine are mocked
 * so these tests are about the gates, the parsing, the headers and the shared reveal allowance (the
 * rules themselves live in hr-profile-service / hr-profile-request / hr-profile-handler tests). The
 * one exception is the request body parse, which is the real one (Review Focus 1: a full Aadhaar).
 *   GET   /profile/me                    signed in
 *   PATCH /profile/me                    signed in
 *   POST  /profile/me/reveal             signed in, the shared reveal allowance
 *   POST  /profile/me/requests           signed in
 *   GET   /profile/me/requests           signed in
 *   GET   /people                        hr:view
 *   GET   /people/:userId/profile        hr:view
 *   PATCH /people/:userId/profile        hr:manage
 *   POST  /people/:userId/profile/reveal hr:sensitive:view, the shared reveal allowance
 *   POST  /people/:userId/profile/requests hr:manage
 *   GET   /people/:userId/profile/requests hr:view
 * Permission keys only, never role names. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_AADHAAR_FULL_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-2222-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const PERSON = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const REQ_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const PROFILE = { userId: PERSON, name: "Asha Test", sensitive: { pan: { masked: "XXXX234F", pending: false } } };
const REVEALED = { field: "pan", value: "ABCDE1234F" };
const SUBJECT_CHANGE = { id: REQ_ID, status: "PENDING", field: "pan", fieldLabel: "PAN", beforeMasked: null, afterMasked: "XXXX234F" };
const DIRECTORY = { items: [{ id: PERSON, name: "Asha Test" }], nextCursor: null };

const getHrProfileView = vi.fn(async (_actor: unknown, _id: string, _via?: string) => ({ ...PROFILE }));
const updateHrProfile = vi.fn(async (_actor: unknown, _id: string, _body: unknown, _via?: string) => ({ ...PROFILE }));
const revealHrProfileField = vi.fn(async (_actor: unknown, _id: string, _body: unknown) => ({ ...REVEALED }));
const listHrDirectory = vi.fn(async (_actor: unknown, _query: unknown) => ({ ...DIRECTORY }));
const requestHrProfileChange = vi.fn(async (_actor: unknown, _id: string, _body: unknown) => ({ ...SUBJECT_CHANGE }));
const listSubjectHrChanges = vi.fn(async (_actor: unknown, _id: string, _kinds: readonly string[]) => [{ ...SUBJECT_CHANGE }]);
const revealHrChangeRequest = vi.fn(async (_actor: unknown, _id: string) => ({ before: null, after: "x" }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = {
        id: currentUserId,
        name: "U",
        email: "u@x.io",
        role: currentRole,
        permissions: currentPermissions ? [...currentPermissions] : undefined
      } as never;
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

vi.mock("../../src/services/hr-profile/profile.service.js", () => ({
  getHrProfileView: (a: unknown, id: string, via?: string) => getHrProfileView(a, id, via),
  updateHrProfile: (a: unknown, id: string, b: unknown, via?: string) => updateHrProfile(a, id, b, via),
  revealHrProfileField: (a: unknown, id: string, b: unknown) => revealHrProfileField(a, id, b),
  listHrDirectory: (a: unknown, q: unknown) => listHrDirectory(a, q)
}));

vi.mock("../../src/services/hr-profile/profile-request.service.js", async (importOriginal) => ({
  // The real body parse (Review Focus 1); the service itself is mocked.
  parseHrProfileRequest: (await importOriginal<typeof import("../../src/services/hr-profile/profile-request.service.js")>()).parseHrProfileRequest,
  requestHrProfileChange: (a: unknown, id: string, b: unknown) => requestHrProfileChange(a, id, b)
}));

vi.mock("../../src/services/hr-change/hr-change.service.js", async (importOriginal) => ({
  isHrLockContention: (await importOriginal<typeof import("../../src/services/hr-change/hr-change.service.js")>()).isHrLockContention,
  listSubjectHrChanges: (a: unknown, id: string, kinds: readonly string[]) => listSubjectHrChanges(a, id, kinds),
  revealHrChangeRequest: (a: unknown, id: string) => revealHrChangeRequest(a, id),
  listHrChangeRequests: vi.fn(),
  getHrChangeRequestView: vi.fn(),
  approveHrChangeRequest: vi.fn(),
  rejectHrChangeRequest: vi.fn(),
  cancelHrChangeRequest: vi.fn(),
  createHrChangeRequest: vi.fn()
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { HR_REVEALS_PER_MINUTE } = await import("../../src/middleware/hr-reveal-rate-limit.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");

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
/** Each test gets its own user id, so the per-user reveal bucket never carries over between tests. */
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-2222-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

const REQUEST_BODY = { field: "pan", value: "ABCDE1234F", reason: "New PAN card issued" };
const ME = {
  me: () => request(app()).get("/api/hr/profile/me"),
  meUpdate: () => request(app()).patch("/api/hr/profile/me").send({ nationality: "Indian" }),
  meReveal: () => request(app()).post("/api/hr/profile/me/reveal").send({ field: "pan" }),
  meRequest: () => request(app()).post("/api/hr/profile/me/requests").send(REQUEST_BODY),
  meRequests: () => request(app()).get("/api/hr/profile/me/requests")
} as const;
const PEOPLE = {
  people: () => request(app()).get("/api/hr/people"),
  person: () => request(app()).get(`/api/hr/people/${PERSON}/profile`),
  personUpdate: () => request(app()).patch(`/api/hr/people/${PERSON}/profile`).send({ noticePeriodDays: 30 }),
  personReveal: () => request(app()).post(`/api/hr/people/${PERSON}/profile/reveal`).send({ field: "pan" }),
  personRequest: () => request(app()).post(`/api/hr/people/${PERSON}/profile/requests`).send(REQUEST_BODY),
  personRequests: () => request(app()).get(`/api/hr/people/${PERSON}/profile/requests`)
} as const;
const ROUTES = { ...ME, ...PEOPLE };
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  me: getHrProfileView,
  meUpdate: updateHrProfile,
  meReveal: revealHrProfileField,
  meRequest: requestHrProfileChange,
  meRequests: listSubjectHrChanges,
  people: listHrDirectory,
  person: getHrProfileView,
  personUpdate: updateHrProfile,
  personReveal: revealHrProfileField,
  personRequest: requestHrProfileChange,
  personRequests: listSubjectHrChanges
};
const ME_ROUTES = Object.keys(ME) as RouteName[];
const PEOPLE_ROUTES = Object.keys(PEOPLE) as RouteName[];
const ALL = [...ME_ROUTES, ...PEOPLE_ROUTES];
const MOCKS = [getHrProfileView, updateHrProfile, revealHrProfileField, listHrDirectory, requestHrProfileChange, listSubjectHrChanges, revealHrChangeRequest];

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of MOCKS) fn.mockClear();
});

describe("/api/hr/profile and /api/hr/people: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an EMPLOYEE reaches every /profile/me route and gets 403 on every /people route", async () => {
    for (const name of ME_ROUTES) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of PEOPLE_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an ADMIN (no hr:*) reaches /profile/me (their own record) and gets 403 on /people (S8)", async () => {
    as("ADMIN", ADMIN);
    for (const name of ME_ROUTES) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of PEOPLE_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("HR (hr:view, hr:manage, no hr:sensitive:view) lists, reads, edits and requests for others, and gets 403 on /people/:id/profile/reveal (Review Focus 4)", async () => {
    as("HR", HR);
    for (const name of PEOPLE_ROUTES.filter((n) => n !== "personReveal")) expect((await ROUTES[name]()).status, name).toBe(200);
    const reveal = await ROUTES.personReveal();
    expect(reveal.status).toBe(403);
    expect(reveal.headers["cache-control"]).toBe("no-store");
    expect(revealHrProfileField).not.toHaveBeenCalled();
    // Their own record is theirs to reveal (the service judges the owner).
    expect((await ROUTES.meReveal()).status).toBe(200);
  });

  it("hr:view alone (no hr:manage) reads but cannot edit or ask for someone else", async () => {
    as("VIEWER", [...EMPLOYEE_BASELINE, "hr:view"]);
    for (const name of ["people", "person", "personRequests"] as const) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of ["personUpdate", "personRequest", "personReveal"] as const) expect((await ROUTES[name]()).status, name).toBe(403);
    expect(updateHrProfile).not.toHaveBeenCalled();
    expect(requestHrProfileChange).not.toHaveBeenCalled();
  });

  it("HR_ADMIN reaches /people/:id/profile/reveal; every response is Cache-Control: no-store", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const reveal = await ROUTES.personReveal();
    expect(reveal.status).toBe(200);
    expect(reveal.body).toEqual(REVEALED);
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(200);
      expect(res.headers["cache-control"], name).toBe("no-store");
      expect(res.headers.pragma, name).toBe("no-cache");
    }
    // Refusals too.
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    expect((await ROUTES.person()).headers["cache-control"]).toBe("no-store");
    expect((await request(app()).get("/api/hr/people/not-a-uuid/profile")).headers["cache-control"]).toBe("no-store");
  });

  it("a non-UUID :userId is 404 HR_PERSON_NOT_FOUND", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const bad of ["not-a-uuid", "me", "1", `${PERSON}x`, "' OR 1=1 --"]) {
      const id = encodeURIComponent(bad);
      for (const [method, path] of [
        ["get", `/api/hr/people/${id}/profile`],
        ["patch", `/api/hr/people/${id}/profile`],
        ["post", `/api/hr/people/${id}/profile/reveal`],
        ["post", `/api/hr/people/${id}/profile/requests`],
        ["get", `/api/hr/people/${id}/profile/requests`]
      ] as const) {
        const res = await request(app())[method](path).send({ field: "pan" });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body.code, `${method} ${path}`).toBe("HR_PERSON_NOT_FOUND");
      }
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("the shared reveal allowance", () => {
  it("approvals reveal and profile reveal share ONE allowance per user per workspace", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const approvalsReveal = () => request(app()).post(`/api/hr/approvals/${REQ_ID}/reveal`).send({});
    const calls = [approvalsReveal, ROUTES.meReveal, ROUTES.personReveal];
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await calls[i % 3]()).status, `call ${i}`).toBe(200);
    for (const call of calls) {
      const limited = await call();
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe("HR_REVEAL_RATE_LIMITED");
      expect(limited.headers["cache-control"]).toBe("no-store");
    }
    expect(revealHrChangeRequest.mock.calls.length + revealHrProfileField.mock.calls.length).toBe(HR_REVEALS_PER_MINUTE);
    // Reads are not throttled by the reveal bucket, and another user keeps their own allowance.
    expect((await ROUTES.person()).status).toBe(200);
    freshUser();
    expect((await ROUTES.meReveal()).status).toBe(200);
  });

  it("the allowance is per workspace: the same user id in two workspaces gets two separate allowances", async () => {
    as("HR_ADMIN", HR_ADMIN);
    // The same app, with the tenant resolved the way middleware/tenant.ts does it (tenantContext.run).
    const inOrg = (orgId: string) => {
      const a = express();
      a.set("trust proxy", false);
      a.use(express.json());
      a.use((_req, _res, next) => tenantContext.run({ orgId, orgSlug: orgId, client: {} as never }, next));
      a.use("/api/hr", hrmsRouter);
      a.use(errorHandler);
      return () => request(a).post("/api/hr/profile/me/reveal").send({ field: "pan" });
    };
    const orgA = inOrg("org-reveal-a");
    const orgB = inOrg("org-reveal-b");
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await orgA()).status, `org A call ${i}`).toBe(200);
    expect((await orgA()).status).toBe(429);
    // Same user id, another workspace: a full allowance of its own.
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await orgB()).status, `org B call ${i}`).toBe(200);
    expect((await orgB()).status).toBe(429);
    expect(revealHrProfileField).toHaveBeenCalledTimes(2 * HR_REVEALS_PER_MINUTE);
  });

  it("a caller without hr:sensitive:view is refused before the limiter on /people reveal, so it spends none of the allowance", async () => {
    as("HR", HR);
    for (let i = 0; i < HR_REVEALS_PER_MINUTE + 2; i++) expect((await ROUTES.personReveal()).status).toBe(403);
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await ROUTES.meReveal()).status).toBe(200);
    expect((await ROUTES.meReveal()).status).toBe(429);
  });
});

describe("what reaches the service", () => {
  it("passes the canonical actor and req.ip, never a body-supplied user id", async () => {
    as("HR", HR);
    await ROUTES.me();
    expect(getHrProfileView.mock.calls[0]).toEqual([{ id: currentUserId, role: "HR", permissions: HR, ip: expect.any(String) }, currentUserId, "self"]);
    await ROUTES.person();
    expect(getHrProfileView.mock.calls[1][1]).toBe(PERSON);
    // /people views never get the owner shortcut: their flags follow the hr:* gates (even for your own row).
    expect(getHrProfileView.mock.calls[1][2]).toBe("hr");
    as("HR", HR);
    await ROUTES.meUpdate();
    await ROUTES.personUpdate();
    expect(updateHrProfile.mock.calls.map((c) => [c[1], c[3]])).toEqual([
      [currentUserId, "self"],
      [PERSON, "hr"]
    ]);
    updateHrProfile.mockClear();
    await ROUTES.meRequests();
    expect(listSubjectHrChanges.mock.calls[0].slice(1)).toEqual([currentUserId, ["PROFILE_SENSITIVE", "JOINING_DETAILS", "DOCUMENT_CHANGE"]]);
    await ROUTES.personRequests();
    expect(listSubjectHrChanges.mock.calls[1].slice(1)).toEqual([PERSON, ["PROFILE_SENSITIVE", "JOINING_DETAILS"]]);

    // A body that names a person is refused (strict), never followed.
    for (const [method, path, body] of [
      ["patch", "/api/hr/profile/me", { userId: PERSON, nationality: "Indian" }],
      ["post", "/api/hr/profile/me/reveal", { field: "pan", userId: PERSON }],
      ["post", "/api/hr/profile/me/requests", { ...REQUEST_BODY, subjectUserId: PERSON }],
      ["patch", `/api/hr/people/${PERSON}/profile`, { subjectUserId: currentUserId }]
    ] as const) {
      const res = await request(app())[method](path).send(body);
      expect(res.status, path).toBe(422);
    }
    expect(updateHrProfile).not.toHaveBeenCalled();
    expect(revealHrProfileField).not.toHaveBeenCalled();
    expect(requestHrProfileChange).not.toHaveBeenCalled();

    await request(app()).post(`/api/hr/people/${PERSON}/profile/requests`).send(REQUEST_BODY);
    const [actor, subject, body] = requestHrProfileChange.mock.calls[0];
    expect(actor).toEqual({ id: currentUserId, role: "HR", permissions: HR, ip: expect.any(String) });
    expect(subject).toBe(PERSON);
    expect(body).toEqual(REQUEST_BODY);
  });

  it("re-parses each body strictly (validate() discards its parse): bad fields, values and reasons are 422 before the service", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const bad: Array<[string, string, object]> = [
      ["patch", "/api/hr/profile/me", { bloodGroup: "Z+" }],
      ["patch", "/api/hr/profile/me", { noticePeriodDays: "30" }],
      ["post", "/api/hr/profile/me/reveal", {}],
      ["post", "/api/hr/profile/me/reveal", { field: "salary" }],
      ["post", "/api/hr/profile/me/requests", { field: "pan", value: "nope", reason: "New card" }],
      ["post", "/api/hr/profile/me/requests", { field: "salary", value: "1", reason: "New card" }],
      ["post", "/api/hr/profile/me/requests", { field: "pan", value: "ABCDE1234F" }],
      ["post", "/api/hr/profile/me/requests", { field: "pan", value: "ABCDE1234F", reason: "x".repeat(501) }],
      ["post", `/api/hr/people/${PERSON}/profile/reveal`, { field: "pan", extra: true }]
    ];
    for (const [method, path, body] of bad) {
      const res = await request(app())[method as "patch" | "post"](path).send(body);
      expect(res.status, `${path} ${JSON.stringify(body).slice(0, 60)}`).toBe(422);
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("people: passes search, cursor, take and includeInactive through; an extra key or a repeated key is 422", async () => {
    as("HR", HR);
    const cursor = "11111111-2222-4333-8444-555555555555";
    expect((await request(app()).get(`/api/hr/people?search=asha&cursor=${cursor}&take=10&includeInactive=true`)).status).toBe(200);
    expect(listHrDirectory.mock.calls[0][1]).toEqual({ search: "asha", cursor, take: "10", includeInactive: "true" });
    expect((await request(app()).get("/api/hr/people?search=a")).status).toBe(200);
    for (const qs of ["?orgId=x", "?take=0", "?take=51", "?take=abc", "?cursor=nope", "?search=a&search=b", "?includeInactive=yes", `?search=${"x".repeat(101)}`]) {
      expect((await request(app()).get(`/api/hr/people${qs}`)).status, qs).toBe(422);
    }
    expect(listHrDirectory).toHaveBeenCalledTimes(2);
  });

  it("POST /profile/me/requests with a 12-digit Aadhaar answers 422 with HR_AADHAAR_FULL_MESSAGE and the digits appear nowhere in the body or console (Review Focus 1)", async () => {
    const spies = (["error", "warn", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    for (const value of ["1234 5678 9012", "1234-5678-9012", "123456789012"]) {
      const res = await request(app()).post("/api/hr/profile/me/requests").send({ field: "aadhaarLast4", value, reason: "Correcting my record" });
      expect(res.status, value).toBe(422);
      expect(res.body.message).toContain(HR_AADHAAR_FULL_MESSAGE);
      const text = JSON.stringify(res.body);
      for (const part of ["5678", "9012", "123456789012", "1234 5678", "1234-5678"]) expect(text, value).not.toContain(part);
    }
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join("\n");
    expect(logged).not.toMatch(/5678|9012/);
    for (const s of spies) s.mockRestore();
    expect(requestHrProfileChange).not.toHaveBeenCalled();
  });
});

describe("what leaves", () => {
  it("maps HR_NO_CHECKER, HR_BANK_COOLING, HR_SAME_VALUE, HRMS_MODULE_OFF and HR_KEYS_MISSING with their status and code (Review Focus 5)", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string, string]> = [
      ["meRequest", 409, "HR_NO_CHECKER", "Nobody else can approve this yet."],
      ["personRequest", 409, "HR_BANK_COOLING", "The work email on this record changed less than 72 hours ago, so bank details can change from 2026-12-17 09:00 UTC."],
      ["meRequest", 422, "HR_SAME_VALUE", "That is already the current value."],
      ["meRequest", 403, "HRMS_MODULE_OFF", "People (HR) is switched off for this workspace."],
      ["meUpdate", 403, "HRMS_MODULE_OFF", "People (HR) is switched off for this workspace."],
      ["personUpdate", 403, "HR_NOTICE_PERIOD_HR_ONLY", "Someone else in HR must set your notice period."],
      ["meReveal", 503, "HR_KEYS_MISSING", "HR encryption keys are not set on this server."],
      ["personReveal", 503, "HR_KEYS_MISSING", "HR encryption keys are not set on this server."],
      ["person", 404, "HR_PERSON_NOT_FOUND", "Person not found"],
      ["people", 403, "HR_DIRECTORY_FORBIDDEN", "You can't view the People directory."],
      ["meUpdate", 409, "HR_PROFILE_BUSY", "Someone else is changing this profile. Try again."]
    ];
    for (const [name, status, code, message] of cases) {
      SERVICE[name].mockRejectedValueOnce(new AppError(status, message, { code }));
      const res = await ROUTES[name]();
      expect(res.status, `${name} ${code}`).toBe(status);
      expect(res.body, `${name} ${code}`).toEqual({ message, code });
      expect(res.headers["cache-control"], `${name} ${code}`).toBe("no-store");
    }
  });

  it("a contention error escaping a service is 409 HR_REQUEST_BUSY; any other error is a generic 500 HR_INTERNAL logged by code only", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const contended = [
      Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" }),
      Object.assign(new Error("wrapped"), { cause: { errno: 1213 } })
    ];
    const secret = "account 000123456789";
    const leaky = Object.assign(new Error(`Invalid prisma.employeeProfile.upsert() invocation: ${secret}`), { code: "P1001" });
    for (const name of ALL) {
      for (const error of contended) {
        SERVICE[name].mockRejectedValueOnce(error);
        const res = await ROUTES[name]();
        expect(res.status, name).toBe(409);
        expect(res.body.code, name).toBe("HR_REQUEST_BUSY");
        expect(JSON.stringify(res.body), name).not.toMatch(/deadlock|wrapped/);
      }
      SERVICE[name].mockRejectedValueOnce(leaky);
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(500);
      expect(res.body.code, name).toBe("HR_INTERNAL");
      expect(JSON.stringify(res.body), name).not.toContain("000123456789");
    }
    const logged = spy.mock.calls.flat().map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join("\n");
    expect(logged).not.toContain("000123456789");
    expect(logged).toContain("P1001");
    expect(logged).toContain("[hr-profile]");
    spy.mockRestore();
  });
});

describe("gap fix A2: opening a person's profile writes a viewed row", () => {
  it("logs against the LOADED profile's user id; My profile logs nothing", async () => {
    const { recordHrRecordView } = await import("../../src/services/hr-access-report/record-views.js");
    const record = vi.mocked(recordHrRecordView);
    record.mockClear();
    as("HR", HR);
    getHrProfileView.mockResolvedValueOnce({ ...PROFILE, userId: "loaded-user" });
    expect((await ROUTES.person()).status).toBe(200);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][1]).toEqual({ area: "profile", subjectUserId: "loaded-user" });
    expect((await ROUTES.me()).status).toBe(200);
    expect(record).toHaveBeenCalledTimes(1);
  });
});
