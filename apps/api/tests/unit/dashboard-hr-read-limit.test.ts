/** Opening a dashboard with HR tiles spends one reading of the HR reports' own limit, however many tiles it has; without them, none. */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ widgets: [] as unknown[], ownerId: "u1", counted: [] as string[], full: false, resolved: 0 }));
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original<object>()),
  requireAuth: (req: express.Request, _res: unknown, next: () => void) => {
    req.user = { id: "u1", role: "HR_ADMIN", permissions: [] } as never;
    next();
  }
}));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { dashboard: { findUnique: async () => ({ id: "d", ownerId: state.ownerId, scope: "PERSONAL", widgets: state.widgets }) } } }));
vi.mock("../../src/middleware/hr-shared-rate-limit.js", () => ({
  hrRateLimitKey: () => "k",
  hrSharedRateLimit: (options: { bucket: string; handler: (req: unknown, res: unknown, next: unknown) => void }) => (req: unknown, res: unknown, next: () => void) => {
    state.counted.push(options.bucket);
    if (state.full) return options.handler(req, res, next);
    next();
  }
}));
vi.mock("../../src/services/dashboard-scope.service.js", () => ({ dashboardProjectIds: async () => [] }));
vi.mock("../../src/services/dashboard.service.js", async (original) => ({ ...(await original<object>()), resolveDashboard: async () => ((state.resolved += 1), []) }));

const { dashboardRouter } = await import("../../src/controllers/dashboard.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express().use("/dashboards", dashboardRouter).use(errorHandler);
const load = () => request(app).get("/dashboards/3f0c2f3e-6f6b-4d0a-9a51-0c7f4a1f7a12/data");
const hrTiles = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, type: "HR_HEADCOUNT" }));

beforeEach(() => {
  Object.assign(state, { widgets: [], ownerId: "u1", counted: [], full: false, resolved: 0 });
});

describe("the read limit", () => {
  it("counts a full board of 24 HR tiles once, in the reports' own allowance", async () => {
    state.widgets = hrTiles(24);
    expect((await load()).status).toBe(200);
    expect(state.counted).toEqual(["hr-insights-read"]);
  });

  it("does not count a dashboard without HR tiles, nor one the person may not open", async () => {
    state.widgets = [{ id: "a", type: "OPEN_ITEMS" }];
    expect((await load()).status).toBe(200);
    Object.assign(state, { widgets: hrTiles(1), ownerId: "somebody" });
    expect((await load()).status).toBe(403);
    expect(state.counted).toEqual([]);
  });

  it("refuses over the limit, before a report is built", async () => {
    Object.assign(state, { widgets: hrTiles(2), full: true });
    expect(await load()).toMatchObject({ status: 429, body: { code: "HR_SUPPORT_RATE_LIMITED" } });
    expect(state.resolved).toBe(0);
  });
});
