/** Role test 2027-01: cancelling a sign-off stays within the person's projects, and a wrong name, id or role is an answer, not a 500. */
import { Prisma, type PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import { runInTenant } from "../helpers/tenant-context.js";

const actor = { id: "actor", name: "Lead", email: "lead@x.io", role: "TEAM_LEAD", permissions: [] as string[] };
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original<typeof import("../../src/middleware/auth.js")>()),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { ...actor, permissions: [...actor.permissions] } as never;
    next();
  }
}));
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/planning.service.js", async (original) => ({
  ...(await original<typeof import("../../src/services/planning.service.js")>()),
  assertPlanningCapability: vi.fn().mockResolvedValue(undefined)
}));
const createUser = vi.fn();
vi.mock("../../src/services/user-create.service.js", async (original) => ({ ...(await original<object>()), createUser }));

const { permissions } = await import("@timesheet/shared");
const { approvalRouter } = await import("../../src/controllers/approval.controller.js");
const { projectRouter } = await import("../../src/controllers/project.controller.js");
const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const ID = "22222222-2222-4222-8222-222222222222";
const noParent = new Prisma.PrismaClientKnownRequestError("fk", { code: "P2003", clientVersion: "x" });
let onProject = false;
let deleted = false;
let parent: { id: string } | null = null;
const remove = vi.fn(async () => ({}));
const create = vi.fn(async ({ data }: { data: { name?: string } }) => {
  if (!data.name) throw new Prisma.PrismaClientValidationError("name is missing", { clientVersion: "x" });
  if (!parent) throw noParent;
  return { id: "new", ...data };
});
const client = {
  approvalRequest: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === ID ? { id: ID, ticket: { projectId: "p1" } } : null), delete: remove },
  user: { findMany: async () => [] },
  project: { findFirst: async ({ where }: { where: { deletedAt?: null } }) => (deleted && where.deletedAt === null ? null : parent) },
  userProjectAssignment: { findMany: async () => (onProject ? [{ projectId: "p1" }] : []) },
  projectModule: { create, findFirst: async ({ where }: { where: { project?: { deletedAt: null } } }) => (deleted && where.project ? null : parent) },
  projectSubmodule: { create }
} as unknown as PrismaClient;

const app = express();
app.use(express.json());
app.use((_req, _res, next) => runInTenant(client, async () => next(), "org-1").catch(next));
app.use("/approvals", approvalRouter);
app.use("/projects", projectRouter);
app.use("/users", userRouter);
app.use(errorHandler);

beforeEach(() => {
  vi.clearAllMocks();
  onProject = false;
  deleted = false;
  parent = null;
  Object.assign(actor, { role: "TEAM_LEAD", permissions: [permissions.APPROVALS_MANAGE, permissions.PROJECTS_MANAGE, permissions.USERS_MANAGE] });
});

it("a sign-off on a project you are not on can't be cancelled", async () => {
  expect((await request(app).delete(`/approvals/${ID}`)).status).toBe(403);
  expect(remove).not.toHaveBeenCalled();
});

it("on your own project it can, and an unknown one is a 404", async () => {
  onProject = true;
  expect((await request(app).delete(`/approvals/${ID}`)).status).toBe(204);
  expect(remove).toHaveBeenCalledTimes(1);
  expect((await request(app).delete(`/approvals/${ID.replace("2", "3")}`)).status).toBe(404);
});

it.each([`/projects/${ID}/modules`, `/projects/modules/${ID}/submodules`])("POST %s: no name 422, unknown parent 404, otherwise created", async (url) => {
  expect((await request(app).post(url).send({})).status).toBe(422);
  expect((await request(app).post(url).send({ name: "   " })).status).toBe(422);
  expect((await request(app).post(url).send({ name: "Design" })).status).toBe(404);
  parent = { id: ID };
  const made = await request(app).post(url).send({ name: " Design " });
  expect(made.status).toBe(201);
  expect(made.body.name).toBe("Design");
});

it("a deleted project gets no new module or sub-module", async () => {
  parent = { id: ID };
  deleted = true;
  expect((await request(app).post(`/projects/${ID}/modules`).send({ name: "Design" })).status).toBe(404);
  expect((await request(app).post(`/projects/modules/${ID}/submodules`).send({ name: "Design" })).status).toBe(404);
  expect(create).not.toHaveBeenCalled();
});

it("an unknown role is a 422 when an account is added or changed", async () => {
  actor.role = "SUPER_ADMIN";
  expect((await request(app).post("/users").send({ name: "New Person", email: "n@x.io", role: "NO_SUCH_ROLE" })).status).toBe(422);
  expect(createUser).not.toHaveBeenCalled();
  expect((await request(app).patch(`/users/${ID}`).send({ role: "NO_SUCH_ROLE" })).status).toBe(422);
});
