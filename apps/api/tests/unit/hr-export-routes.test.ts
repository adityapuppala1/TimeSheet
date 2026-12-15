/**
 * HRMS phase 6 (plan 6 Task 6; D12, D13): the Download my data routes at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers, statuses,
 * codes, the limiter). `requireAuth` is mocked with a mutable user; the export service is mocked, so these tests are about the
 * gates, the parsing, the headers and the error map. What an export holds is hr-export.test.ts. Invented data only.
 * The limiter's store lives for the process, so each test signs in as its own user.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let currentUserId = randomUUID();
let currentPermissions: string[] | undefined = [];

const FILE = { fileName: "my-hr-data-2026-12-15.json", contentType: "application/json; charset=utf-8", body: Buffer.from('{"edition":"self"}') };
const exportMyHrData = vi.fn(async (_a: unknown, _f: unknown) => ({ ...FILE }));
const exportPersonHrData = vi.fn(async (_a: unknown, _id: string, _f: unknown) => ({ ...FILE, fileName: "hr-record-2026-12-15.pdf", contentType: "application/pdf", body: Buffer.from("%PDF-1.3") }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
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
vi.mock("../../src/services/hr-export/export.service.js", () => ({
  exportMyHrData: (a: unknown, f: unknown) => exportMyHrData(a, f),
  exportPersonHrData: (a: unknown, id: string, f: unknown) => exportPersonHrData(a, id, f)
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");
const { HR_EXPORTS_PER_HOUR } = await import("../../src/controllers/hr-export.controller.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/hr", hrmsRouter);
  a.use(errorHandler);
  return a;
}

const EMPLOYEE = ["timesheets:write", "tickets:view"];
const HR = [...EMPLOYEE, "hr:view", "hr:manage", "hr:documents:sensitive"];
const ADMIN = ["users:manage", "audit:view", "settings:manage", ...EMPLOYEE];
const PERSON = "0f8e7d6c-5b4a-4321-8fed-cba987654321";

function as(perms: string[] | undefined) {
  currentUserId = randomUUID();
  currentPermissions = perms;
}

beforeEach(() => {
  exportMyHrData.mockClear();
  exportPersonHrData.mockClear();
});

describe("GET /api/hr/exports/me", () => {
  it("any signed-in user downloads their own file: an attachment, no-store, nosniff, the service's bytes; the actor is the session's", async () => {
    as(EMPLOYEE);
    const res = await request(app()).get("/api/hr/exports/me?format=json");
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="my-hr-data-2026-12-15.json"');
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["pragma"]).toBe("no-cache");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.text).toBe('{"edition":"self"}');
    expect(exportMyHrData).toHaveBeenCalledWith(expect.objectContaining({ id: currentUserId, permissions: EMPLOYEE }), "json");
  });

  it("a bad or missing format, or an unknown query key, is 422 HR_EXPORT_INVALID 'Choose JSON or PDF.' (no-store), and no service runs", async () => {
    as(EMPLOYEE);
    for (const query of ["?format=csv", "", "?format=json&userId=x", "?format=JSON"]) {
      const res = await request(app()).get(`/api/hr/exports/me${query}`);
      expect(res.status, query).toBe(422);
      expect(res.body.code).toBe("HR_EXPORT_INVALID");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    expect(exportMyHrData).not.toHaveBeenCalled();
  });

  it(`the limiter: ${HR_EXPORTS_PER_HOUR} an hour per user, then 429 HR_EXPORT_RATE_LIMITED; another user keeps their own allowance`, async () => {
    as(EMPLOYEE);
    const a = app();
    for (let i = 0; i < HR_EXPORTS_PER_HOUR; i++) expect((await request(a).get("/api/hr/exports/me?format=pdf")).status).toBe(200);
    const over = await request(a).get("/api/hr/exports/me?format=pdf");
    expect(over.status).toBe(429);
    expect(over.body.code).toBe("HR_EXPORT_RATE_LIMITED");
    expect(exportMyHrData).toHaveBeenCalledTimes(HR_EXPORTS_PER_HOUR);
    as(EMPLOYEE);
    expect((await request(a).get("/api/hr/exports/me?format=pdf")).status).toBe(200);
  });

  it("passes a service refusal through with its code", async () => {
    as(EMPLOYEE);
    exportMyHrData.mockRejectedValueOnce(new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" }));
    const res = await request(app()).get("/api/hr/exports/me?format=json");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("HR_PERSON_NOT_FOUND");
  });
});

describe("GET /api/hr/exports/people/:userId", () => {
  it("needs hr:view AND hr:manage: an ADMIN without hr:*, hr:view alone and hr:manage alone get 403, and spend no allowance", async () => {
    for (const perms of [ADMIN, [...EMPLOYEE, "hr:view"], [...EMPLOYEE, "hr:manage"], undefined]) {
      as(perms);
      const res = await request(app()).get(`/api/hr/exports/people/${PERSON}?format=json`);
      expect(res.status, JSON.stringify(perms)).toBe(403);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["ratelimit-remaining"]).toBeUndefined();
    }
    expect(exportPersonHrData).not.toHaveBeenCalled();
  });

  it("HR gets the person's file; the subject id and the format reach the service; the subject on their own id is the service's 403 HR_EXPORT_USE_SELF", async () => {
    as(HR);
    const res = await request(app()).get(`/api/hr/exports/people/${PERSON}?format=pdf`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="hr-record-2026-12-15.pdf"');
    expect(exportPersonHrData).toHaveBeenCalledWith(expect.objectContaining({ id: currentUserId }), PERSON, "pdf");
    exportPersonHrData.mockRejectedValueOnce(new AppError(403, "Use Download my data on your own HR profile.", { code: "HR_EXPORT_USE_SELF" }));
    const own = await request(app()).get(`/api/hr/exports/people/${currentUserId}?format=json`);
    expect(own.status).toBe(403);
    expect(own.body.code).toBe("HR_EXPORT_USE_SELF");
  });

  it("a 192-character id is the same 404 as an unknown person, before the gate", async () => {
    as(ADMIN);
    const res = await request(app()).get(`/api/hr/exports/people/${"x".repeat(192)}?format=json`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("HR_PERSON_NOT_FOUND");
  });

  it("an id outside the real charset (a trailing space, a full-width digit, a dot) is 404 before any read (Task 6 review: the collation would pad or fold it)", async () => {
    as(HR);
    exportPersonHrData.mockClear();
    for (const id of ["u-1%20", "u-1%20%20", "u-%EF%BC%91", "u.1", "u-1%00"]) {
      const res = await request(app()).get(`/api/hr/exports/people/${id}?format=json`);
      expect(res.status, id).toBe(404);
      expect(res.body.code, id).toBe("HR_PERSON_NOT_FOUND");
    }
    expect(exportPersonHrData).not.toHaveBeenCalled();
  });
});
