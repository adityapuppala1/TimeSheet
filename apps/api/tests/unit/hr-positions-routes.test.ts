/**
 * Programme phase 2: who reaches which positions, headcount plan, requisition and approval route, the people-only rule, the
 * malformed ids and the limiters behind the gates. The services are mocked; the real hrmsRouter mounts everything.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({ signedIn: true, id: "u-1", permissions: [] as string[] | undefined, human: true, canRaise: true }));
vi.mock("../../src/middleware/auth.js", async (importOriginal) => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!who.signedIn) return next(new Err(401, "Unauthorized"));
      req.user = { id: who.id, name: "U", email: "u@x.io", role: "HR", permissions: who.permissions } as never;
      next();
    }
  };
});
const reads = vi.hoisted(() => [] as unknown[]);
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      count: async (args: { where: { isAgent: boolean } }) => {
        reads.push(args.where);
        return who.human ? 1 : 0;
      }
    }
  }
}));

const called = vi.hoisted(() => [] as string[]);
const stubs = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((n) => [n, async () => (called.push(n), { ok: n })])));
vi.mock("../../src/services/hr-positions/positions.service.js", () => stubs("actOnHrPosition", "createHrPosition", "getHrPosition", "getHrPositionChart", "getHrPositionSummary", "listHrPositions", "recordHrPosition", "setHrPositionHolder", "submitHrPosition", "updateHrPosition", "withdrawHrPosition"));
vi.mock("../../src/services/hr-positions/backfill.service.js", () => stubs("previewHrPositionBackfill", "runHrPositionBackfill"));
vi.mock("../../src/services/hr-positions/headcount-plan.service.js", () => stubs("getHrHeadcountPlan", "saveHrHeadcountPlan"));
vi.mock("../../src/services/hr-requisitions/requisitions.service.js", () => stubs("cancelHrRequisition", "createHrRequisition", "draftHrRequisitionDescription", "getHrRequisition", "getHrRequisitionOptions", "listHrRequisitions", "previewHrRequisitionPath", "submitHrRequisition", "updateHrRequisition", "withdrawHrRequisition"));
vi.mock("../../src/services/hr-requisitions/access.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...stubs("getHrHiringAccess", "searchHrHiringPeople"),
    assertCanRaiseHrRequisitions: async () => {
      if (!who.canRaise) throw new Err(403, "Forbidden");
    }
  };
});
vi.mock("../../src/services/hr-approval-requests/approval-requests.service.js", () => stubs("decideHrApproval", "listHrApprovalInbox", "reassignHrApproval"));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express();
app.use(express.json());
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put";
const GATED: [Method, string, string, string][] = [
  ["get", "/positions", "hr:view", "listHrPositions"],
  ["get", "/positions/summary", "hr:view", "getHrPositionSummary"],
  ["get", "/positions/chart", "hr:view", "getHrPositionChart"],
  ["get", "/positions/backfill", "hr:config", "previewHrPositionBackfill"],
  ["post", "/positions/backfill", "hr:config", "runHrPositionBackfill"],
  ["post", "/positions/record", "hr:config", "recordHrPosition"],
  ["post", "/positions", "hr:manage", "createHrPosition"],
  ["put", "/positions/p-1", "hr:manage", "updateHrPosition"],
  ["put", "/positions/p-1/holder", "hr:manage", "setHrPositionHolder"],
  ["post", "/positions/p-1/submit", "hr:manage", "submitHrPosition"],
  ["post", "/positions/p-1/withdraw", "hr:manage", "withdrawHrPosition"],
  ["post", "/positions/p-1/freeze", "hr:manage", "actOnHrPosition"],
  ["post", "/positions/p-1/unfreeze", "hr:manage", "actOnHrPosition"],
  ["post", "/positions/p-1/close", "hr:manage", "actOnHrPosition"],
  ["get", "/headcount-plan", "hr:view", "getHrHeadcountPlan"],
  ["put", "/headcount-plan", "hr:config", "saveHrHeadcountPlan"],
  ["post", "/approval-requests/a-1/reassign", "hr:config", "reassignHrApproval"]
];
/** Any signed-in person: the service decides by relation. */
const OPEN: [Method, string, string][] = [
  ["get", "/positions/p-1", "getHrPosition"],
  ["get", "/requisitions", "listHrRequisitions"],
  ["get", "/requisitions/access", "getHrHiringAccess"],
  ["get", "/requisitions/options", "getHrRequisitionOptions"],
  ["get", "/requisitions/people?q=as", "searchHrHiringPeople"],
  ["post", "/requisitions/path", "previewHrRequisitionPath"],
  ["post", "/requisitions/draft-description", "draftHrRequisitionDescription"],
  ["post", "/requisitions", "createHrRequisition"],
  ["get", "/requisitions/r-1", "getHrRequisition"],
  ["put", "/requisitions/r-1", "updateHrRequisition"],
  ["post", "/requisitions/r-1/submit", "submitHrRequisition"],
  ["post", "/requisitions/r-1/withdraw", "withdrawHrRequisition"],
  ["post", "/requisitions/r-1/cancel", "cancelHrRequisition"],
  ["get", "/approval-requests/inbox", "listHrApprovalInbox"],
  ["post", "/approval-requests/a-1/decision", "decideHrApproval"]
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "users:manage"];
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(`/api/hr${path}`) : request(app)[method](`/api/hr${path}`).send(body));

beforeEach(() => {
  Object.assign(who, { signedIn: true, id: "u-1", permissions: [], human: true, canRaise: true });
  called.length = 0;
  reads.length = 0;
});

describe("the gated routes", () => {
  it.each(GATED)("%s %s needs exactly %s, and a person", async (method, path, key, service) => {
    who.permissions = KEYS.filter((k) => k !== key);
    expect((await send(method, path)).status).toBe(403);
    // The key is asked first: a refused caller costs no read.
    expect(reads).toEqual([]);
    who.permissions = [key];
    who.human = false;
    expect((await send(method, path)).status).toBe(403);
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    expect(called).toEqual([]);
    Object.assign(who, { signedIn: true, human: true });
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], called]).toEqual([200, "no-store", [service]]);
  });
});

describe("the routes open to every person", () => {
  it.each(OPEN)("%s %s: no key needed, never an agent account", async (method, path, service) => {
    who.human = false;
    who.permissions = KEYS;
    const agent = await send(method, path);
    expect([agent.status, called]).toEqual([403, []]);
    expect(reads.at(-1)).toMatchObject({ id: "u-1", isAgent: false });
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    Object.assign(who, { signedIn: true, human: true, permissions: [] });
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], called]).toEqual([200, "no-store", [service]]);
  });

  it("someone who may not raise spends none of the search, preview, draft or write allowance", async () => {
    Object.assign(who, { id: "u-limits", canRaise: false });
    for (let i = 0; i < 12; i++) expect((await send("post", "/requisitions/draft-description")).status).toBe(403);
    who.canRaise = true;
    for (let i = 0; i < 10; i++) expect((await send("post", "/requisitions/draft-description")).status).toBe(200);
    const limited = await send("post", "/requisitions/draft-description");
    expect([limited.status, limited.body.code]).toEqual([429, "HR_HIRING_RATE_LIMITED"]);
  });
});

describe("answers", () => {
  it("a malformed id is the 404 of an unknown one; an action takes no body; a query is checked", async () => {
    who.permissions = KEYS;
    for (const [path, code] of [["/positions/p%201", "HR_POSITION_NOT_FOUND"], ["/requisitions/r%201", "HR_REQUISITION_NOT_FOUND"]]) {
      const res = await send("get", path);
      expect([res.status, res.body.code]).toEqual([404, code]);
    }
    const bad = await send("post", "/approval-requests/a%201/decision");
    expect([bad.status, bad.body.code]).toEqual([404, "HR_APPROVAL_NOT_FOUND"]);
    expect((await send("post", "/positions/p-1/freeze", { force: true })).body.code).toBe("HR_POSITION_INVALID");
    expect((await send("post", "/requisitions/r-1/submit", { force: true })).body.code).toBe("HR_REQUISITION_INVALID");
    expect((await send("get", "/requisitions/people?q=a&q=b")).status).toBe(422);
    expect(called).toEqual([]);
  });
});
