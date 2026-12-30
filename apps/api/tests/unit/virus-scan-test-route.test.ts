/**
 * POST /settings/security/virus-scan/test through the real router: super admins only, the scanner's answer as it is, and a few times in ten
 * minutes for each of them.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";
import { runInTenant } from "../helpers/tenant-context.js";

const actor = vi.hoisted(() => ({ id: "sa-1", name: "Root", email: "sa@x.io", role: "SUPER_ADMIN", permissions: [] as string[] }));
const scanner = vi.hoisted(() => ({ test: vi.fn() }));
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original<typeof import("../../src/middleware/auth.js")>()),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { ...actor } as never;
    next();
  }
}));
vi.mock("../../src/services/virus-scan.service.js", async (original) => ({ ...(await original<object>()), testVirusScanner: scanner.test }));

const { settingsRouter } = await import("../../src/controllers/settings.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const app = express();
app.use((_req, _res, next) => runInTenant(createFakeTenantClient(), async () => next(), "org-1").catch(next));
app.use("/api/settings", settingsRouter);
app.use(errorHandler);
const run = () => request(app).post("/api/settings/security/virus-scan/test");

beforeEach(() => {
  scanner.test.mockReset().mockResolvedValue({ ok: false, message: "Couldn't reach clamd." });
  Object.assign(actor, { id: "sa-1", role: "SUPER_ADMIN" });
});

describe("testing the virus scanner", () => {
  it("is for super admins", async () => {
    Object.assign(actor, { id: "hr-1", role: "HR" });
    await run().expect(403);
    expect(scanner.test).not.toHaveBeenCalled();
  });

  it("answers what was found, and stops after six runs in ten minutes, for each admin", async () => {
    for (let i = 0; i < 6; i++) expect((await run().expect(200)).body).toEqual({ ok: false, message: "Couldn't reach clamd." });
    const refused = await run().expect(429);
    expect(refused.body).toMatchObject({ code: "VIRUS_SCAN_TEST_TOO_MANY", message: expect.stringContaining("Wait a few minutes") });
    expect(scanner.test).toHaveBeenCalledTimes(6);
    actor.id = "sa-2";
    await run().expect(200);
  });
});
