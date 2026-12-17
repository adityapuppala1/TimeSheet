/**
 * HRMS phase 8, Task 2 (plan 8 D1, D4, D6, D7): the data access log routes at the boundary, through the real hrmsRouter and the
 * real service, over the in-memory AuditLog of tests/helpers/access-log-world.ts.
 *
 * Pinned: who reaches the routes (hr:config AND hr:view: HR_ADMIN and SUPER_ADMIN; HR, ADMIN and an employee get the gate's 403
 * before any read); no module gate (reads still answer with People (HR) switched off); no-store on every answer; the CSV is an
 * attachment with the D6 name; more than 10,000 rows is 422 HR_ACCESS_LOG_TOO_MANY with no file and no audit row; the 11th file
 * in an hour is 429 with the D6 copy; each file writes exactly one hr.access_log_exported with rows and sha256. The limiter's
 * store lives for the process, so each test signs in as its own user. Invented data only.
 */
import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_ACCESS_LOG_EXPORTS_PER_HOUR, HR_ACCESS_LOG_EXPORT_MAX_ROWS, permissions } from "@timesheet/shared";
import { accessLogWorld } from "../helpers/access-log-world.js";

const world = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: new Proxy({}, { get: (_t, key) => (world.client as Record<string | symbol, unknown>)[key] })
}));

let currentUserId = randomUUID();
let currentPermissions: string[] | undefined = [];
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
/** People (HR) switched OFF: the log must not care (D1). */
const moduleOff = vi.hoisted(() => async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  throw new AppError(403, "This part of People (HR) is switched off.", { code: "HRMS_MODULE_OFF" });
});
vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(moduleOff),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: vi.fn(moduleOff),
  isHrmsModuleOn: vi.fn(async () => false),
  getHrmsStatus: vi.fn()
}));

const w = accessLogWorld();
world.client = w.client;

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/hr", hrmsRouter);
  a.use(errorHandler);
  return a;
}

const EMPLOYEE = ["timesheets:write", "tickets:view"];
const HR = [...EMPLOYEE, permissions.HR_VIEW, permissions.HR_MANAGE, permissions.HR_PAYROLL, permissions.HR_DOCUMENTS_SENSITIVE];
const HR_ADMIN = [...HR, permissions.HR_APPROVE, permissions.HR_SENSITIVE_VIEW, permissions.HR_CONFIG];
const ADMIN = ["users:manage", permissions.AUDIT_VIEW, "settings:manage", ...EMPLOYEE];
/** A SUPER_ADMIN holds every key through its seeded grants. */
const SUPER_ADMIN = [...new Set([...Object.values(permissions), permissions.HR_DOCUMENTS_SENSITIVE])] as string[];

function as(perms: string[] | undefined) {
  currentUserId = randomUUID();
  currentPermissions = perms;
}
const exported = () => w.state.audit.filter((r) => r.action === "hr.access_log_exported");
const seedReveal = (createdAt?: Date) =>
  w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "pan" }, ...(createdAt ? { createdAt } : {}) });
/** Inside the default range (the last 30 days ending the server's today), whatever the real clock says. */
const recent = () => new Date(Date.now() - 2 * 86_400_000);

beforeEach(() => {
  w.reset();
  w.state.users.push({ id: "asha", name: "Asha Test" }, { id: "actor-hr", name: "Meera Test" });
});

describe("who may read the data access log (D1)", () => {
  it("HR (no hr:config), ADMIN, an employee and a caller with no keys get the gate's 403, read nothing and spend no allowance", async () => {
    for (const perms of [HR, ADMIN, EMPLOYEE, [permissions.HR_CONFIG], undefined]) {
      as(perms);
      for (const path of ["/api/hr/access-report", "/api/hr/access-report/export.csv"]) {
        const res = await request(app()).get(path);
        expect(res.status, `${JSON.stringify(perms)} ${path}`).toBe(403);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["ratelimit-remaining"]).toBeUndefined();
      }
    }
    expect(w.state.reads).toHaveLength(0);
    expect(w.state.audit).toHaveLength(0);
  });

  it("HR_ADMIN and SUPER_ADMIN get the page, with People (HR) switched off (no module gate), no-store", async () => {
    seedReveal(recent());
    for (const perms of [HR_ADMIN, SUPER_ADMIN]) {
      as(perms);
      // REVEAL only: the first caller's own look at the log is a LOG row the second caller would see.
      const res = await request(app()).get("/api/hr/access-report?category=REVEAL");
      expect(res.status, JSON.stringify(perms)).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toMatchObject({ rows: [{ label: "Revealed a profile field", detail: "PAN" }], nextCursor: null });
      expect(res.body.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("the query's refusals keep their codes and never echo the input", async () => {
    as(HR_ADMIN);
    const cases: Array<[string, string]> = [
      ["?from=2026-12-10&to=2026-12-01", "HR_ACCESS_LOG_RANGE_INVALID"],
      ["?cursor=%3Cscript%3E", "HR_ACCESS_LOG_CURSOR_INVALID"],
      ["?category=EVIL", "HR_ACCESS_LOG_INVALID"],
      ["?evil=1", "HR_ACCESS_LOG_INVALID"]
    ];
    for (const [query, code] of cases) {
      const res = await request(app()).get(`/api/hr/access-report${query}`);
      expect(res.status, query).toBe(422);
      expect(res.body.code, query).toBe(code);
      expect(JSON.stringify(res.body), query).not.toMatch(/EVIL|evil|script/);
    }
  });
});

describe("GET /api/hr/access-report/export.csv (D6, D7)", () => {
  it("an attachment named for the range, text/csv, no-store, nosniff; one hr.access_log_exported with rows and the file's sha256", async () => {
    as(HR_ADMIN);
    seedReveal(new Date("2026-12-05T12:00:00Z"));
    seedReveal(new Date("2026-12-06T12:00:00Z"));
    const res = await request(app()).get("/api/hr/access-report/export.csv?from=2026-12-01&to=2026-12-14&category=REVEAL").buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="data-access-log-2026-12-01-2026-12-14.csv"');
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    const body = res.body as Buffer;
    const text = body.toString("utf8");
    expect(text.startsWith("﻿When (UTC),Who,What,Whose data,Rows,Detail,IP address,Device\r\n")).toBe(true);
    expect(text.split("\r\n")).toHaveLength(4);
    expect(exported()).toHaveLength(1);
    expect(exported()[0]).toMatchObject({ actorId: currentUserId, entity: "HrAccessLog" });
    expect(exported()[0].metadata).toEqual({ from: "2026-12-01", to: "2026-12-14", category: "REVEAL", own: "exclude", rows: 2, sha256: createHash("sha256").update(body).digest("hex") });
    // A download is not a page view.
    expect(w.state.audit.filter((r) => r.action === "hr.access_log_viewed")).toHaveLength(0);
  });

  it("a cursor is not part of the export query", async () => {
    as(HR_ADMIN);
    const res = await request(app()).get("/api/hr/access-report/export.csv?cursor=abc");
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("HR_ACCESS_LOG_INVALID");
    expect(exported()).toHaveLength(0);
  });

  it(`more than ${HR_ACCESS_LOG_EXPORT_MAX_ROWS} matching rows is 422 HR_ACCESS_LOG_TOO_MANY: no file and no audit row`, async () => {
    as(HR_ADMIN);
    const at = new Date("2026-12-05T12:00:00Z");
    for (let i = 0; i <= HR_ACCESS_LOG_EXPORT_MAX_ROWS; i++) seedReveal(at);
    for (const own of ["include", "exclude"]) {
      const res = await request(app()).get(`/api/hr/access-report/export.csv?from=2026-12-01&to=2026-12-14&own=${own}`);
      expect(res.status, own).toBe(422);
      expect(res.body).toMatchObject({ code: "HR_ACCESS_LOG_TOO_MANY", message: "More than 10,000 rows match. Narrow the dates or the filters." });
      expect(res.headers["content-disposition"]).toBeUndefined();
    }
    expect(exported()).toHaveLength(0);
  }, 60_000);

  it(`${HR_ACCESS_LOG_EXPORTS_PER_HOUR} files an hour per person, then 429 with the D6 copy; another person keeps their own allowance`, async () => {
    as(SUPER_ADMIN);
    const a = app();
    for (let i = 0; i < HR_ACCESS_LOG_EXPORTS_PER_HOUR; i++) expect((await request(a).get("/api/hr/access-report/export.csv")).status).toBe(200);
    const over = await request(a).get("/api/hr/access-report/export.csv");
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ code: "HR_ACCESS_LOG_EXPORT_LIMIT", message: "Too many downloads of the data access log. Try again in an hour." });
    expect(over.headers["cache-control"]).toBe("no-store");
    expect(exported()).toHaveLength(HR_ACCESS_LOG_EXPORTS_PER_HOUR);
    // Reading the page is not limited by the file allowance.
    expect((await request(a).get("/api/hr/access-report")).status).toBe(200);
    as(HR_ADMIN);
    expect((await request(a).get("/api/hr/access-report/export.csv")).status).toBe(200);
  });
});
