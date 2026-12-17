/**
 * HRMS phase 1b, Task 7: /api/hr/approvals at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what
 * leaves. `requireAuth` is mocked with a mutable user; the engine is mocked so these tests are about
 * the gates, the parsing and the headers alone (the S2 rules live in hr-change-decide.test.ts).
 *   GET  /approvals              hr:view
 *   GET  /approvals/:id          hr:view
 *   POST /approvals/:id/reveal   hr:sensitive:view, per-user rate limit, Cache-Control: no-store
 *   POST /approvals/:id/approve  hr:approve
 *   POST /approvals/:id/reject   hr:approve
 *   POST /approvals/:id/cancel   signed in (the service decides maker / 403 / 404)
 * There is no create route (D1). Permission keys only, never role names.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let signedIn = true;
let currentUserId = "8b3f1c2e-1111-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const REQ_ID = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const HASH = "a".repeat(64);
const VIEW = { id: REQ_ID, status: "PENDING", fieldLabel: "Designation", payloadHash: HASH };
const LIST = { items: [VIEW], counts: { waiting: 1, pending: 1, mine: 0 }, nextCursor: null };
const REVEALED = { before: "Engineer", after: "Senior Engineer" };

const listHrChangeRequests = vi.fn(async (_actor: unknown, _query: unknown) => ({ ...LIST }));
const getHrChangeRequestView = vi.fn(async (_actor: unknown, _id: string) => ({ ...VIEW }));
const revealHrChangeRequest = vi.fn(async (_actor: unknown, _id: string) => ({ ...REVEALED }));
const approveHrChangeRequest = vi.fn(async (_actor: unknown, _id: string, _body: unknown) => ({ ...VIEW, status: "APPROVED" }));
const rejectHrChangeRequest = vi.fn(async (_actor: unknown, _id: string, _body: unknown) => ({ ...VIEW, status: "REJECTED" }));
const cancelHrChangeRequest = vi.fn(async (_actor: unknown, _id: string, _body: unknown) => ({ ...VIEW, status: "CANCELLED" }));
const createHrChangeRequest = vi.fn();
const assertHrmsModuleEnabled = vi.fn(async () => undefined);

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

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: () => assertHrmsModuleEnabled()
}));

vi.mock("../../src/services/hr-change/hr-change.service.js", async (importOriginal) => ({
  // The real classifier: the router maps lock contention to 409 HR_REQUEST_BUSY with it.
  isHrLockContention: (await importOriginal<typeof import("../../src/services/hr-change/hr-change.service.js")>()).isHrLockContention,
  listHrChangeRequests: (a: unknown, q: unknown) => listHrChangeRequests(a, q),
  getHrChangeRequestView: (a: unknown, id: string) => getHrChangeRequestView(a, id),
  revealHrChangeRequest: (a: unknown, id: string) => revealHrChangeRequest(a, id),
  approveHrChangeRequest: (a: unknown, id: string, b: unknown) => approveHrChangeRequest(a, id, b),
  rejectHrChangeRequest: (a: unknown, id: string, b: unknown) => rejectHrChangeRequest(a, id, b),
  cancelHrChangeRequest: (a: unknown, id: string, b: unknown) => cancelHrChangeRequest(a, id, b),
  createHrChangeRequest: () => createHrChangeRequest()
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { HR_REVEALS_PER_MINUTE } = await import("../../src/controllers/hr-approvals.controller.js");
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
const SUPER_ADMIN = [...ADMIN, "hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];

/** Each test gets its own user id, so the per-user reveal bucket never carries over between tests. */
let userSeq = 0;
function as(role: string, perms: string[] | undefined) {
  currentRole = role;
  currentPermissions = perms;
}
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-1111-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

const base = `/api/hr/approvals`;
const ROUTES = {
  list: () => request(app()).get(`${base}?scope=pending`),
  view: () => request(app()).get(`${base}/${REQ_ID}`),
  reveal: () => request(app()).post(`${base}/${REQ_ID}/reveal`).send({}),
  approve: () => request(app()).post(`${base}/${REQ_ID}/approve`).send({ payloadHash: HASH }),
  reject: () => request(app()).post(`${base}/${REQ_ID}/reject`).send({ note: "Not this one" }),
  cancel: () => request(app()).post(`${base}/${REQ_ID}/cancel`).send({})
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  list: listHrChangeRequests,
  view: getHrChangeRequestView,
  reveal: revealHrChangeRequest,
  approve: approveHrChangeRequest,
  reject: rejectHrChangeRequest,
  cancel: cancelHrChangeRequest
};
const ALL = Object.keys(ROUTES) as RouteName[];

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of [...Object.values(SERVICE), createHrChangeRequest, assertHrmsModuleEnabled]) fn.mockClear();
});

describe("/api/hr/approvals: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and the service is never called", async () => {
    signedIn = false;
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(401);
      expect(SERVICE[name], name).not.toHaveBeenCalled();
    }
  });

  it("an ADMIN (no hr:*) gets 403 on every route except cancel, which the service answers", async () => {
    as("ADMIN", ADMIN);
    for (const name of ALL.filter((n) => n !== "cancel")) {
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(403);
      expect(SERVICE[name], name).not.toHaveBeenCalled();
    }
    const cancel = await ROUTES.cancel();
    expect(cancel.status).toBe(200);
    expect(cancelHrChangeRequest).toHaveBeenCalledTimes(1);
  });

  it("HR (hr:view, no hr:approve) can list and read but gets 403 on approve, reject and reveal", async () => {
    as("HR", HR);
    expect((await ROUTES.list()).status).toBe(200);
    expect((await ROUTES.view()).status).toBe(200);
    for (const name of ["approve", "reject", "reveal"] as const) {
      expect((await ROUTES[name]()).status, name).toBe(403);
      expect(SERVICE[name], name).not.toHaveBeenCalled();
    }
  });

  it("HR_ADMIN reaches every route with 200 and the service's answer", async () => {
    as("HR_ADMIN", HR_ADMIN);
    expect((await ROUTES.list()).body).toEqual(LIST);
    expect((await ROUTES.view()).body).toEqual(VIEW);
    expect((await ROUTES.reveal()).body).toEqual(REVEALED);
    expect((await ROUTES.approve()).body.status).toBe("APPROVED");
    expect((await ROUTES.reject()).body.status).toBe("REJECTED");
    expect((await ROUTES.cancel()).body.status).toBe("CANCELLED");
    for (const name of ALL) expect(SERVICE[name], name).toHaveBeenCalledTimes(1);
  });

  it("the role name is never a gate: SUPER_ADMIN without the hr key is refused, and passes through its grants", async () => {
    as("SUPER_ADMIN", ADMIN);
    for (const name of ["list", "view", "reveal", "approve", "reject"] as const) {
      expect((await ROUTES[name]()).status, name).toBe(403);
    }
    as("SUPER_ADMIN", undefined);
    expect((await ROUTES.list()).status).toBe(403);
    as("SUPER_ADMIN", SUPER_ADMIN);
    for (const name of ["list", "view", "reveal", "approve", "reject"] as const) {
      expect((await ROUTES[name]()).status, name).toBe(200);
    }
  });

  it("offers no route that creates a request (D1)", async () => {
    as("SUPER_ADMIN", SUPER_ADMIN);
    expect((await request(app()).post(base).send({ kind: "TEST", subjectUserId: currentUserId })).status).toBe(404);
    expect((await request(app()).put(`${base}/${REQ_ID}`).send({})).status).toBe(404);
    expect((await request(app()).delete(`${base}/${REQ_ID}`)).status).toBe(404);
    expect(createHrChangeRequest).not.toHaveBeenCalled();
  });
});

describe("/api/hr/approvals: what reaches the service", () => {
  it("passes the caller as the actor (id, active role, permissions, ip), never anything from the body", async () => {
    as("HR_ADMIN", HR_ADMIN);
    await request(app()).post(`${base}/${REQ_ID}/approve`).send({ payloadHash: HASH, note: "ok" });
    const [actor, id, body] = approveHrChangeRequest.mock.calls[0];
    expect(actor).toEqual({ id: currentUserId, role: "HR_ADMIN", permissions: HR_ADMIN, ip: expect.any(String) });
    expect(id).toBe(REQ_ID);
    expect(body).toEqual({ payloadHash: HASH, note: "ok" });
  });

  it("re-parses each body strictly (validate() discards its parse) and passes the parsed value", async () => {
    as("HR_ADMIN", HR_ADMIN);
    await request(app()).post(`${base}/${REQ_ID}/reject`).send({ note: "  Wrong person  " });
    expect(rejectHrChangeRequest.mock.calls[0][2]).toEqual({ note: "Wrong person" });
    await request(app()).post(`${base}/${REQ_ID}/cancel`).send({ reason: " typo " });
    expect(cancelHrChangeRequest.mock.calls[0][2]).toEqual({ reason: "typo" });
    // A cancel with no body at all is a cancel with no reason.
    await request(app()).post(`${base}/${REQ_ID}/cancel`);
    expect(cancelHrChangeRequest.mock.calls[1][2]).toEqual({});
  });

  it("refuses unknown keys, over-long notes and malformed hashes with 422 before the service", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const bad: Array<[string, object]> = [
      ["approve", { payloadHash: HASH, extra: 1 }],
      ["approve", { payloadHash: "A".repeat(64) }],
      ["approve", { payloadHash: HASH.slice(1) }],
      ["approve", {}],
      ["approve", { payloadHash: HASH, note: "x".repeat(501) }],
      ["approve", { payloadHash: HASH, checkerId: currentUserId }],
      ["reject", {}],
      ["reject", { note: "  ab  " }],
      ["reject", { note: "x".repeat(501) }],
      ["reject", { note: 42 }],
      ["reject", { note: "fine note", status: "APPROVED" }],
      ["cancel", { reason: "x".repeat(501) }],
      ["cancel", { reason: "ok", makerId: currentUserId }],
      ["reveal", { field: "bank" }]
    ];
    for (const [path, body] of bad) {
      const res = await request(app()).post(`${base}/${REQ_ID}/${path}`).send(body);
      expect(res.status, `${path} ${JSON.stringify(body).slice(0, 60)}`).toBe(422);
    }
    for (const name of ALL) expect(SERVICE[name], name).not.toHaveBeenCalled();
  });

  it("a malformed request id is a 404 HR_REQUEST_NOT_FOUND on every :id route, before the service", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const bad of ["not-a-uuid", "1", `${REQ_ID}x`, "' OR 1=1 --"]) {
      const id = encodeURIComponent(bad);
      for (const [method, path] of [
        ["get", `${base}/${id}`],
        ["post", `${base}/${id}/reveal`],
        ["post", `${base}/${id}/approve`],
        ["post", `${base}/${id}/reject`],
        ["post", `${base}/${id}/cancel`]
      ] as const) {
        const res = await request(app())[method](path).send({ payloadHash: HASH, note: "fine note" });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body.code).toBe("HR_REQUEST_NOT_FOUND");
      }
    }
    for (const name of ALL) expect(SERVICE[name], name).not.toHaveBeenCalled();
  });

  it("passes an upper-cased uuid through as typed: the service canonicalises (B1)", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const upper = REQ_ID.toUpperCase();
    expect((await request(app()).get(`${base}/${upper}`)).status).toBe(200);
    expect(getHrChangeRequestView.mock.calls[0][1]).toBe(upper);
  });

  it("list: passes scope, cursor and take through; an unknown scope, a bad take or an extra key is 422", async () => {
    as("HR", HR);
    const cursor = "11111111-2222-4333-8444-555555555555";
    expect((await request(app()).get(`${base}?scope=decided&cursor=${cursor}&take=10`)).status).toBe(200);
    expect(listHrChangeRequests.mock.calls[0][1]).toEqual({ scope: "decided", cursor, take: "10" });
    expect((await request(app()).get(`${base}?scope=mine`)).status).toBe(200);
    expect(listHrChangeRequests.mock.calls[1][1]).toEqual({ scope: "mine" });

    for (const qs of ["", "?scope=everything", "?scope=pending&take=0", "?scope=pending&take=51", "?scope=pending&take=abc", "?scope=pending&cursor=nope", "?scope=pending&scope=mine", "?scope=pending&orgId=x"]) {
      const res = await request(app()).get(`${base}${qs}`);
      expect(res.status, qs).toBe(422);
    }
    expect(listHrChangeRequests).toHaveBeenCalledTimes(2);
  });
});

describe("/api/hr/approvals: what leaves", () => {
  it("reveal answers Cache-Control: no-store, on success and on refusal", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const ok = await ROUTES.reveal();
    expect(ok.status).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.headers.pragma).toBe("no-cache");

    revealHrChangeRequest.mockRejectedValueOnce(new AppError(503, "HR encryption keys are not set on this server.", { code: "HR_KEYS_MISSING" }));
    const missing = await ROUTES.reveal();
    expect(missing.status).toBe(503);
    expect(missing.headers["cache-control"]).toBe("no-store");

    as("HR", HR);
    const refused = await ROUTES.reveal();
    expect(refused.status).toBe(403);
    expect(refused.headers["cache-control"]).toBe("no-store");
  });

  it("every approvals response is no-store (masked values and reasons are HR-confidential)", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.headers["cache-control"], name).toBe("no-store");
    }
  });

  it("reveal is rate limited per user (HR_REVEALS_PER_MINUTE), with a code, and another user keeps their own allowance", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await ROUTES.reveal()).status).toBe(200);
    const limited = await ROUTES.reveal();
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("HR_REVEAL_RATE_LIMITED");
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(revealHrChangeRequest).toHaveBeenCalledTimes(HR_REVEALS_PER_MINUTE);
    // Other routes are not throttled by the reveal bucket.
    expect((await ROUTES.view()).status).toBe(200);

    freshUser();
    expect((await ROUTES.reveal()).status).toBe(200);
  });

  it("a caller without hr:sensitive:view is refused before the reveal limiter, so their refusals use none of its allowance", async () => {
    as("HR", HR);
    for (let i = 0; i < HR_REVEALS_PER_MINUTE + 2; i++) {
      const refused = await ROUTES.reveal();
      expect(refused.status).toBe(403);
      expect(refused.headers["ratelimit-remaining"] ?? refused.headers["x-ratelimit-remaining"]).toBeUndefined();
    }
    expect(revealHrChangeRequest).not.toHaveBeenCalled();

    // The same user, once granted the key, still has the whole allowance.
    as("HR_ADMIN", HR_ADMIN);
    for (let i = 0; i < HR_REVEALS_PER_MINUTE; i++) expect((await ROUTES.reveal()).status).toBe(200);
    expect((await ROUTES.reveal()).status).toBe(429);
  });

  it("passes service AppErrors through with the same status, code and message, per route", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string, string]> = [
      ["list", 422, "HR_CURSOR_INVALID", "This list has changed. Reload it."],
      ["view", 404, "HR_REQUEST_NOT_FOUND", "Request not found"],
      ["reveal", 503, "HR_KEYS_MISSING", "HR encryption keys are not set on this server."],
      ["reveal", 403, "HR_REVEAL_FORBIDDEN", "You can't view HR values."],
      ["approve", 409, "HR_REQUEST_DECIDED", "This request was already decided."],
      ["approve", 409, "HR_REQUEST_BUSY", "Someone else is acting on this request. Try again."],
      ["approve", 409, "HR_BEFORE_CHANGED", "This value changed after the request was made. Reject it and ask again."],
      ["approve", 409, "HR_MAKER_INACTIVE", "The person who asked for this change is no longer active."],
      ["approve", 409, "HR_FLAG_CHANGED", "This request needs another look: its bank account now matches another person's."],
      ["approve", 503, "HR_KEYS_MISSING", "HR encryption keys are not set on this server."],
      ["reject", 409, "HR_REQUEST_DECIDED", "This request was already decided."],
      ["reject", 403, "HR_FALLBACK_NOT_NEEDED", "Another HR admin can decide this."],
      ["cancel", 403, "HR_CANCEL_NOT_MAKER", "Only the person who made this request can cancel it."],
      ["cancel", 409, "HR_REQUEST_EXPIRED", "This request expired on 2026-12-01. Ask for it again."]
    ];
    for (const [name, status, code, message] of cases) {
      SERVICE[name].mockRejectedValueOnce(new AppError(status, message, { code }));
      const res = await ROUTES[name]();
      expect(res.status, `${name} ${code}`).toBe(status);
      expect(res.body, `${name} ${code}`).toEqual({ message, code });
    }
  });

  it("an unexpected error answers a generic 500 and never echoes or logs its message (a driver message can quote a value)", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = "IBAN GB29NWBK60161331926819";
    const leaky = Object.assign(new Error(`Invalid prisma.hrChangeRequest.update() invocation: ${secret}`), { code: "P1001" });
    for (const name of ALL) {
      SERVICE[name].mockRejectedValueOnce(leaky);
      const res = await ROUTES[name]();
      expect(res.status, name).toBe(500);
      expect(JSON.stringify(res.body), name).not.toContain(secret);
      expect(JSON.stringify(res.body), name).not.toContain("prisma");
      expect(res.body.code).toBe("HR_INTERNAL");
    }
    const logged = spy.mock.calls.flat().map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join("\n");
    expect(logged).not.toContain(secret);
    expect(logged).toContain("P1001");
    spy.mockRestore();
  });

  it("lock contention that escapes a service (P2034, MySQL 1213 in a cause) is 409 HR_REQUEST_BUSY, not a 500", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const contended = [
      Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" }),
      Object.assign(new Error("wrapped"), { cause: { errno: 1213 } })
    ];
    for (const name of ALL) {
      for (const error of contended) {
        SERVICE[name].mockRejectedValueOnce(error);
        const res = await ROUTES[name]();
        expect(res.status, name).toBe(409);
        expect(res.body.code, name).toBe("HR_REQUEST_BUSY");
        expect(JSON.stringify(res.body), name).not.toMatch(/deadlock|wrapped/);
      }
    }
    spy.mockRestore();
  });
});

describe("/api/hr/approvals after a downgrade or with core switched off (D9)", () => {
  it("list, read, reveal, reject and cancel still answer; approve answers the service's 403 HRMS_MODULE_OFF", async () => {
    as("HR_ADMIN", HR_ADMIN);
    assertHrmsModuleEnabled.mockRejectedValue(new AppError(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" }));
    approveHrChangeRequest.mockRejectedValueOnce(new AppError(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" }));
    for (const name of ["list", "view", "reveal", "reject", "cancel"] as const) {
      expect((await ROUTES[name]()).status, name).toBe(200);
    }
    const approve = await ROUTES.approve();
    expect(approve.status).toBe(403);
    expect(approve.body.code).toBe("HRMS_MODULE_OFF");

    approveHrChangeRequest.mockRejectedValueOnce(new AppError(403, "People (HR) is not included in this plan.", { code: "HRMS_NOT_IN_PLAN" }));
    const downgraded = await ROUTES.approve();
    expect(downgraded.status).toBe(403);
    expect(downgraded.body.code).toBe("HRMS_NOT_IN_PLAN");
    // The router adds no module gate of its own: that is the service's call, per route (D9).
    expect(assertHrmsModuleEnabled).not.toHaveBeenCalled();
    assertHrmsModuleEnabled.mockReset();
  });
});
