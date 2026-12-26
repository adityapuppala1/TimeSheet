/** The roster's routes (programme phase 9): who gets in, what an answer may be cached as, and how a wrong request is refused. */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ signedIn: true, person: true, calls: [] as string[] }));
vi.mock("../../src/middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireAuth: (req: { user?: unknown }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
    if (!state.signedIn) return res.status(401).json({ message: "Authentication required" });
    req.user = { id: "ana", role: "EMPLOYEE", permissions: [] };
    next();
  }
}));
vi.mock("../../src/config/prisma.js", async (importOriginal) => ({ ...(await importOriginal<object>()), prisma: { user: { count: async () => (state.person ? 1 : 0) } } }));
vi.mock("../../src/middleware/hr-document-rate-limit.js", async (importOriginal) => ({ ...(await importOriginal<object>()), rosterWriteRateLimit: (_q: unknown, _s: unknown, next: () => void) => next() }));
const answer = (name: string) => async () => {
  state.calls.push(name);
  return { name };
};
vi.mock("../../src/services/attendance-roster/board.js", () => ({ getMyRoster: answer("my"), getRosterBoard: answer("board"), getRosterStatus: answer("status"), getRosterTeams: answer("teams") }));
vi.mock("../../src/services/attendance-roster/plan.js", async () => {
  const { rosterDraftInputSchema } = await import("@timesheet/shared");
  return {
    saveRosterDraft: async (_a: unknown, body: unknown) => rosterDraftInputSchema.parse(body),
    publishRosterWeek: async () => {
      throw Object.assign(new Error("Duplicate entry 'Secret Person'"), { code: "P2002" });
    },
    discardRosterDraft: answer("discard"),
    clearRosterWeek: answer("clear"),
    saveRosterNeeds: answer("needs")
  };
});
vi.mock("../../src/services/attendance-roster/swaps.js", () => ({
  listRosterSwaps: answer("swaps"),
  getSwapOptions: answer("options"),
  askRosterSwap: answer("ask"),
  answerRosterSwap: answer("answer"),
  decideRosterSwap: answer("decide"),
  withdrawRosterSwap: answer("withdraw")
}));

const { attendanceRosterRouter } = await import("../../src/controllers/attendance-roster.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express().use(express.json()).use("/roster", attendanceRosterRouter).use(errorHandler);

beforeEach(() => Object.assign(state, { signedIn: true, person: true, calls: [] }));

describe("roster routes", () => {
  it("are for signed-in people, and are never cached", async () => {
    const ok = await request(app).get("/roster/status");
    expect([ok.status, ok.headers["cache-control"]]).toEqual([200, "no-store"]);
    state.person = false;
    expect((await request(app).get("/roster/status")).status).toBe(404);
    state.signedIn = false;
    expect((await request(app).get("/roster/status")).status).toBe(401);
  });

  it("answer every route of the plan", async () => {
    for (const path of ["/status", "/my", "/my?week=2026-12-28", "/teams", "/board?managerId=m&week=2026-12-28", "/swap-options?date=2026-12-28", "/swaps?scope=mine"]) {
      expect((await request(app).get(`/roster${path}`)).status, path).toBe(200);
    }
    expect((await request(app).post("/roster/swaps").send({})).status).toBe(201);
    for (const step of ["answer", "decide", "withdraw"]) expect((await request(app).post(`/roster/swaps/s1/${step}`).send({})).body).toEqual({ name: step });
    expect((await request(app).post("/roster/board/discard").send({})).status).toBe(200);
    expect((await request(app).post("/roster/board/clear").send({})).body).toEqual({ name: "clear" });
    expect((await request(app).put("/roster/needs").send({})).status).toBe(200);
  });

  it("refuse in the words the pages rely on", async () => {
    const code = async (r: request.Test) => {
      const { status, body } = await r;
      return `${status} ${body.code}`;
    };
    expect(await code(request(app).get("/roster/my?week=2026-12-29"))).toBe("422 ROSTER_WEEK");
    expect(await code(request(app).put("/roster/board").send({ managerId: "m", weekStart: "2026-12-29", version: 0, cells: [] }))).toBe("422 ROSTER_WEEK");
    expect(await code(request(app).put("/roster/board").send({ managerId: "m", weekStart: "2026-12-28", version: "0", cells: [] }))).toBe("422 ROSTER_INVALID");
    expect(await code(request(app).post("/roster/swaps/a%20b/answer").send({}))).toBe("404 ROSTER_SWAP_NOT_FOUND");
    expect(await code(request(app).get("/roster/teams?all=1"))).toBe("422 ROSTER_INVALID");
  });

  it("never pass on what a driver said", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await request(app).post("/roster/board/publish").send({});
    expect([res.status, res.body.code]).toEqual([500, "HR_INTERNAL"]);
    expect(JSON.stringify([res.body, log.mock.calls])).not.toContain("Secret Person");
  });
});
