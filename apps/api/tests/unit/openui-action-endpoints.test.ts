/**
 * OpenUI step 4: generated Ask AI buttons call ONLY existing endpoints (apps/web/src/lib/openui-actions.ts).
 * These tests pin that those endpoints, reached exactly as the button reaches them, still refuse:
 *  - a role without the permission gets 403 from the route guard (no OpenUI bypass exists);
 *  - an id from another tenant is not found: the tenant is the request's database, so a model that
 *    copies a foreign id gets nothing, and no write happens.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

const EMPLOYEE = { id: "emp-1", name: "Eve", email: "eve@x.io", role: "EMPLOYEE", permissions: ["timesheets:write"] };
const ADMIN = { id: "admin-1", name: "Ada", email: "ada@x.io", role: "ADMIN", permissions: ["timesheets:write", "timesheets:approve"] };
let actor: typeof EMPLOYEE = EMPLOYEE;

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  // requirePermission is the REAL guard; only the session lookup is faked.
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor } as never;
      next();
    }
  };
});
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/face.service.js", () => ({
  isFaceVerificationRequired: vi.fn().mockResolvedValue(false),
  consumeVerification: vi.fn().mockResolvedValue(null),
  bindVerificationToRecord: vi.fn().mockResolvedValue(undefined),
  unbindTimesheetVerification: vi.fn().mockResolvedValue([]),
  getTimesheetVerificationBadges: vi.fn().mockResolvedValue(new Map())
}));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: vi.fn() }));

const { timesheetRouter } = await import("../../src/controllers/timesheet.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const ID = "11111111-1111-4111-8111-111111111111";
const writes = vi.fn();

/** A tenant database. Tenant A holds the timesheet; tenant B does not. Every model answers "none"
 *  for reads and records any write, so a test fails loudly if a refused request still wrote. */
function tenantDb(rows: Array<Record<string, unknown>>): PrismaClient {
  const model = (name: string) => ({
    findFirst: async ({ where }: { where?: { id?: unknown } } = {}) => (name === "timesheet" ? rows.find((r) => r.id === where?.id) ?? null : null),
    findUnique: async ({ where }: { where?: { id?: unknown } } = {}) => (name === "timesheet" ? rows.find((r) => r.id === where?.id) ?? null : null),
    findMany: async () => [],
    count: async () => 0,
    update: async (...a: unknown[]) => writes(name, "update", ...a),
    updateMany: async (...a: unknown[]) => (writes(name, "updateMany", ...a), { count: 0 }),
    create: async (...a: unknown[]) => writes(name, "create", ...a),
    upsert: async (...a: unknown[]) => writes(name, "upsert", ...a)
  });
  const client: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "$transaction") return async (fn: unknown) => (typeof fn === "function" ? fn(client) : Promise.all(fn as unknown[]));
        if (prop === "then") return undefined;
        return model(String(prop));
      }
    }
  );
  return client as unknown as PrismaClient;
}

const TENANT_A = tenantDb([{ id: ID, userId: EMPLOYEE.id, status: "SUBMITTED", workDate: new Date(), project: {}, user: { manager: null } }]);
const TENANT_B = tenantDb([]);

function app(db: PrismaClient) {
  const a = express();
  a.use(express.json());
  a.use((_req, _res, next) => runInTenant(db, async () => next(), db === TENANT_A ? "org-a" : "org-b").catch(next));
  a.use("/api/timesheets", timesheetRouter);
  a.use(errorHandler);
  return a;
}

beforeEach(() => {
  writes.mockClear();
  actor = EMPLOYEE;
});

describe("OpenUI-mapped endpoints keep their guards", () => {
  it("approve: a role without timesheets:approve gets 403 and nothing is written", async () => {
    const res = await request(app(TENANT_A)).patch(`/api/timesheets/${ID}/approve`).send({});
    expect(res.status).toBe(403);
    expect(writes).not.toHaveBeenCalled();
  });

  it("reject: a role without timesheets:approve gets 403", async () => {
    const res = await request(app(TENANT_A)).patch(`/api/timesheets/${ID}/reject`).send({ reason: "no" });
    expect(res.status).toBe(403);
    expect(writes).not.toHaveBeenCalled();
  });

  it("submit: an id that lives in another tenant is not found, and nothing is written", async () => {
    actor = ADMIN;
    const res = await request(app(TENANT_B)).post(`/api/timesheets/${ID}/submit`).send({});
    expect(res.status).toBe(404);
    expect(writes).not.toHaveBeenCalled();
  });

  it("approve: an id that lives in another tenant is refused even for an approver", async () => {
    actor = ADMIN;
    const res = await request(app(TENANT_B)).patch(`/api/timesheets/${ID}/approve`).send({});
    expect([403, 404]).toContain(res.status);
    expect(writes).not.toHaveBeenCalled();
  });
});
