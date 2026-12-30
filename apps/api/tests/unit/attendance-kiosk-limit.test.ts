/** Clocking in with the code of a kiosk is limited for each person, not for the office that shares one address. */
import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";

vi.mock("../../src/middleware/auth.js", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: "someone" }; next(); },
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next()
}));
vi.mock("../../src/services/attendance-kiosk.service.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  kioskPunch: vi.fn(async () => ({ created: true }))
}));

it("a full queue at the door doesn't stop the next person, and one person can't try without end", async () => {
  const { kioskRouter } = await import("../../src/controllers/attendance-kiosk.controller.js");
  const { signAccessToken } = await import("../../src/utils/security.js");
  const app = express().use(express.json()).use("/api/attendance/kiosk", kioskRouter);
  const punch = (person: string) => request(app).post("/api/attendance/kiosk/punch").set("Authorization", `Bearer ${signAccessToken(person, "session", "o1")}`).send({ code: "x".repeat(40) }).then((r) => r.status);
  for (let i = 0; i < 45; i += 1) expect(await punch(`p${i}`), `person ${i}`).not.toBe(429);
  const same: number[] = [];
  for (let i = 0; i < 21; i += 1) same.push(await punch("one"));
  expect(same.map((s) => s === 429)).toEqual([...Array.from({ length: 20 }, () => false), true]);
}, 30_000);
