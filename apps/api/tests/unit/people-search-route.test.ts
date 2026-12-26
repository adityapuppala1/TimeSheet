/** HRMS round 3, phase 5: GET /api/team/people-search reaches a plain EMPLOYEE, refuses the signed-out, and hands the service only q. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let signedIn = true;
const searchPeople = vi.fn(async (_q: unknown) => [] as unknown[]);

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: "8b3f1c2e-4444-4a5b-9c8d-000000000777", name: "U", email: "u@x.io", role: "EMPLOYEE", permissions: ["timesheets:write"] } as never;
      next();
    }
  };
});
vi.mock("../../src/services/people-search.service.js", () => ({ searchPeople: (q: unknown) => searchPeople(q) }));

const { teamRouter } = await import("../../src/controllers/team.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use("/api/team", teamRouter);
  a.use(errorHandler);
  return a;
}

beforeEach(() => {
  signedIn = true;
  searchPeople.mockClear();
});

describe("GET /api/team/people-search", () => {
  it("a plain EMPLOYEE gets results, not cached", async () => {
    const res = await request(app()).get("/api/team/people-search?q=mia&userId=someone-else");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(searchPeople).toHaveBeenCalledWith("mia");
  });

  it("an array q is treated as empty; a signed-out caller is 401 before the service", async () => {
    await request(app()).get("/api/team/people-search?q=a&q=b");
    expect(searchPeople).toHaveBeenCalledWith("");
    searchPeople.mockClear();
    signedIn = false;
    expect((await request(app()).get("/api/team/people-search?q=mia")).status).toBe(401);
    expect(searchPeople).not.toHaveBeenCalled();
  });
});
