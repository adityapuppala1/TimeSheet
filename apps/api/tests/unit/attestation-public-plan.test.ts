/** The link a client opens to check a signed statement (controllers/attestation-public.controller.ts), and the plan behind it. */
import express from "express";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { leftOutOfPlan } from "../helpers/open-modules.js";

vi.mock("../../src/services/module-access.service.js", async (actual) => (await import("../helpers/open-modules.js")).openModules(await actual<object>()));
const m = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(async () => undefined), settings: { enableAttestations: true, enableAttestationSharing: true } }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { attestationShareLink: { findUnique: m.find, update: m.update } } }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("../../src/services/ticket.service.js", () => ({ getGlobalTicketSettings: async () => m.settings }));

const { attestationPublicRouter } = await import("../../src/controllers/attestation-public.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express().use("/shared", attestationPublicRouter).use(errorHandler);
const TOKEN = "a".repeat(43);
const link = {
  id: "l1", attestationId: "a1", scope: "SUMMARY", revokedAt: null, expiresAt: new Date(Date.now() + 86_400_000),
  attestation: { status: "ISSUED", reference: "R-1", payloadHash: "h", payload: { attestation: {}, summary: { totalHours: 8 }, caveats: [], workItems: [], approvals: [] } }
};
const open = async () => {
  const res = await request(app).get(`/shared/${TOKEN}`);
  return { status: res.status, body: res.body };
};
afterEach(() => leftOutOfPlan.clear());

it("opens while the plan has statements", async () => {
  m.find.mockResolvedValue(link);
  expect(await open()).toMatchObject({ status: 200, body: { payloadHash: "h" } });
});

it("answers like a link nobody has once the plan leaves statements out: nothing is looked up or counted", async () => {
  m.find.mockResolvedValue(null);
  const unknown = await open();
  expect(unknown.status).toBe(404);
  m.find.mockResolvedValue(link);
  vi.clearAllMocks();
  leftOutOfPlan.add("reports.statements");
  expect(await open()).toEqual(unknown);
  expect(m.find).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
});
