/**
 * Programme phase 1: who reaches which organisation route, the module's error answers and the malformed ids. The services are
 * mocked (hr-organisation.test.ts covers them); the real hrmsRouter mounts everything, so a router placed after /people fails here.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

let signedIn = true;
let role = "HR";
let permissions: string[] | undefined = [];
vi.mock("../../src/middleware/auth.js", async (importOriginal) => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: "u-1", name: "U", email: "u@x.io", role, permissions } as never;
      next();
    }
  };
});

const called = vi.hoisted(() => [] as string[]);
const stub = vi.hoisted(() => (name: string) => async () => {
  called.push(name);
  return { ok: name };
});
vi.mock("../../src/services/hr-organisation/organisation.service.js", () =>
  Object.fromEntries(
    ["addHrOrgAlias", "getHrOrganisation", "removeHrOrgAlias", "saveHrDepartment", "saveHrDesignation", "saveHrGrade", "setHrDepartmentArchived", "setHrDesignationArchived", "setHrGradeArchived", "suggestHrOrganisationMatches"].map((n) => [n, vi.fn(stub(n))])
  )
);
vi.mock("../../src/services/hr-organisation/number-series.service.js", () =>
  Object.fromEntries(["listHrNumberSeries", "saveHrNumberSeries", "getHrNextEmployeeCode", "takeHrEmployeeCodeTx", "hrCodesAreAutomatic"].map((n) => [n, vi.fn(stub(n))]))
);
vi.mock("../../src/services/hr-organisation/approval-chains.service.js", () =>
  Object.fromEntries(["listHrApprovalChains", "saveHrApprovalChain", "testHrApprovalChain"].map((n) => [n, vi.fn(stub(n))]))
);

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const orgService = await import("../../src/services/hr-organisation/organisation.service.js");

const app = express();
app.use(express.json());
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put";
/** Every route, the one key that opens it, and the service it reaches. */
const ROUTES: [Method, string, string, string][] = [
  ["get", "/org", "hr:view", "getHrOrganisation"],
  ...(["departments", "designations", "grades"] as const).flatMap((path, i): [Method, string, string, string][] => {
    const noun = ["Department", "Designation", "Grade"][i];
    return [
      ["post", `/org/${path}`, "hr:manage", `saveHr${noun}`],
      ["put", `/org/${path}/d-1`, "hr:manage", `saveHr${noun}`],
      ["post", `/org/${path}/d-1/archive`, "hr:manage", `setHr${noun}Archived`],
      ["post", `/org/${path}/d-1/restore`, "hr:manage", `setHr${noun}Archived`]
    ];
  }),
  ["post", "/org/aliases", "hr:manage", "addHrOrgAlias"],
  ["post", "/org/aliases/remove", "hr:manage", "removeHrOrgAlias"],
  ["post", "/org/suggestions", "hr:manage", "suggestHrOrganisationMatches"],
  ["get", "/number-series", "hr:view", "listHrNumberSeries"],
  ["put", "/number-series/DEFAULT", "hr:config", "saveHrNumberSeries"],
  ["get", "/approval-chains", "hr:view", "listHrApprovalChains"],
  ["put", "/approval-chains/OFFER", "hr:config", "saveHrApprovalChain"],
  ["post", "/approval-chains/OFFER/test", "hr:config", "testHrApprovalChain"],
  ["get", "/pre-joiners/pj-1/next-code?joinDate=2027-02-01", "hr:manage", "getHrNextEmployeeCode"]
];
const ALL_KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "users:manage"];
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(`/api/hr${path}`) : request(app)[method](`/api/hr${path}`).send(body));

beforeEach(() => {
  signedIn = true;
  role = "HR";
  permissions = [];
  called.length = 0;
});

describe("the organisation routes", () => {
  it.each(ROUTES)("%s %s needs exactly %s, and an active super admin or HR Admin where it is a setting", async (method, path, key, service) => {
    permissions = ALL_KEYS.filter((k) => k !== key);
    expect((await send(method, path)).status).toBe(403);
    permissions = undefined;
    expect((await send(method, path)).status).toBe(403);
    signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    expect(called).toEqual([]);

    signedIn = true;
    permissions = [key];
    if (key === "hr:config") {
      expect((await send(method, path)).body.code).toBe("HR_SETTINGS_ROLE");
      expect(called).toEqual([]);
      role = "HR_ADMIN";
    }
    const res = await send(method, path);
    expect([200, 204]).toContain(res.status);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(called).toEqual([service]);
  });

  it("passes the entry id and whether to archive; a malformed id is a 404 before the gate; archive takes no body", async () => {
    permissions = ["hr:manage"];
    await send("post", "/org/grades/g-9/restore");
    expect(orgService.setHrGradeArchived).toHaveBeenLastCalledWith(expect.objectContaining({ id: "u-1" }), "g-9", false);
    expect((await send("post", "/org/grades/g-9/archive", { force: true })).status).toBe(422);
    permissions = [];
    const bad = await send("put", "/org/departments/d%201");
    expect([bad.status, bad.body.code]).toEqual([404, "HR_ORG_NOT_FOUND"]);
  });

  it("a refused body is 422 HR_ORG_INVALID with the field's own message", async () => {
    permissions = ["hr:manage"];
    vi.mocked(orgService.saveHrGrade).mockImplementationOnce(async () => z.strictObject({ name: z.string("Enter the grade name.") }).parse({}) as never);
    const res = await send("post", "/org/grades");
    expect([res.status, res.body]).toEqual([422, { message: "Enter the grade name.", code: "HR_ORG_INVALID" }]);
  });

  it("has no /ai-features: the People AI switches are read and changed in the AI tab", async () => {
    [permissions, role] = [ALL_KEYS, "SUPER_ADMIN"];
    expect((await send("get", "/ai-features")).status).toBe(404);
    expect((await send("put", "/ai-features", { enabled: {} })).status).toBe(404);
  });
});
