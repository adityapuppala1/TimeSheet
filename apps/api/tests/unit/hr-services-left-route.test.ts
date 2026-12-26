/** What is still to be deleted at an outside service can be read and marked as done while the module is off or not in the plan. */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";

vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), assertHrmsModuleEnabled: async () => { throw new AppError(403, "Off.", { code: "HRMS_MODULE_OFF" }); } }));
vi.mock("../../src/services/hr-connectors/connections.js", async (original) => ({ ...(await original<object>()), getHrServiceSetup: async () => ({}), getHrServiceLeft: async () => ({ left: [] }), finishHrServiceLeftover: async () => ({ left: [] }) }));
vi.mock("../../src/services/hr-support/people.js", async (original) => ({ ...(await original<object>()), hrSupportPeopleOnly: (_req: unknown, _res: unknown, next: () => void) => next() }));
const { hrServicesRouter } = await import("../../src/controllers/hr-services.controller.js");

let permissions = ["hr:config"];
let server: Server;
beforeAll(async () => {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { user: { id: "u1", role: "HR_ADMIN", permissions } });
    next();
  }, hrServicesRouter);
  app.use((error: AppError, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(error.statusCode ?? 500).json({ code: error.code }); });
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
const ask = async (method: string, path: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) })).status;
const DONE = "/setup/left/0f8e7d6c-5b4a-4321-8fed-cba987654321/done";

it("the list and marking as done answer with the module off; the rest of the settings does not", async () => {
  expect(await ask("GET", "/setup/left")).toBe(200);
  expect(await ask("POST", DONE)).toBe(200);
  expect(await ask("GET", "/setup")).toBe(403);
});

it("both need hr:config", async () => {
  permissions = ["hr:view", "hr:manage"];
  expect(await ask("GET", "/setup/left")).toBe(403);
  expect(await ask("POST", DONE)).toBe(403);
});
