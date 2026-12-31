/** GET /changes?awaitingMe=true: what waits for the caller's decision, for Home and Approvals. The same rule as the count on the metrics tile. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { ACTORS, buildChangeApp, createChangeWorld } from "../helpers/change-world.js";

const signedIn = vi.hoisted(() => ({ user: {} as object }));
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original<object>()),
  requireAuth: (req: { user?: object }, _res: unknown, next: () => void) => {
    req.user = signedIn.user;
    next();
  }
}));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), isPlanningCapabilityAllowed: async () => true }));
vi.mock("../../src/services/ticket.service.js", async (original) => ({ ...(await original<object>()), ticketProjectScope: async () => ({ unrestricted: false, projectIds: ["project-1"] }) }));

const { changeRouter } = await import("../../src/controllers/change.controller.js");

let world: ReturnType<typeof createChangeWorld>;
beforeEach(() => {
  world = createChangeWorld({});
});
async function whereFor(user: object, query: string) {
  signedIn.user = user;
  const res = await request(buildChangeApp(changeRouter, world.client)).get(`/api/changes${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return world.client.changeRequest.findMany.mock.calls.at(-1)[0].where;
}

describe("changes that wait for me", () => {
  it("are the ones whose open round names me, inside my projects", async () => {
    expect(await whereFor(ACTORS.manager, "?awaitingMe=true")).toEqual({
      ticket: { projectId: { in: ["project-1"] } },
      state: "AWAITING_APPROVAL",
      approvals: { some: { status: "PENDING", approverId: ACTORS.manager.id } }
    });
  });

  it("are all open ones for a super admin, who may decide any of them", async () => {
    expect((await whereFor(ACTORS.superAdmin, "?awaitingMe=true")).approvals).toEqual({ some: { status: "PENDING" } });
  });

  it("the list without it stays the whole register", async () => {
    expect(await whereFor(ACTORS.manager, "")).toEqual({ ticket: { projectId: { in: ["project-1"] } } });
  });
});
