/** External accounts with the plain role: documents and goals of their own projects, the workflow step they are asked to decide, and no notice of a closed page. */
import type { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import { runInTenant } from "../helpers/tenant-context.js";

const TICKETS = ["tickets:view", "tickets:write"];
const actor: Record<string, unknown> = {};
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original<typeof import("../../src/middleware/auth.js")>()),
  // The real guard, on the account of this test.
  requireAuth: async (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const { checkModuleAccess } = await import("../../src/services/module-access.service.js");
    try {
      const access = await checkModuleAccess(req, String(actor.role), TICKETS, String(actor.accountType));
      req.user = { ...actor, ...access } as never;
      next();
    } catch (error) {
      next(error);
    }
  }
}));
vi.mock("../../src/middleware/ai-rate-limit.js", () => ({ aiRateLimit: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [], isPlanningCapabilityAllowed: async () => true }));
vi.mock("../../src/services/planning.service.js", async (original) => ({ ...(await original<object>()), assertPlanningEnabled: async () => undefined, assertGoalsEnabled: async () => undefined }));
vi.mock("../../src/services/goal-progress.service.js", async (original) => ({ ...(await original<object>()), measureGoal: async () => ({ progressPct: 10, health: "AT_RISK" }) }));
const resume = vi.fn(async () => undefined);
vi.mock("../../src/services/automation-dispatch.service.js", () => ({ resumeFlowRun: resume, startFlowRun: vi.fn() }));
const notified = vi.fn(async () => undefined);
vi.mock("../../src/services/notify.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: notified }));

const { requirementsDocRouter } = await import("../../src/controllers/requirements-doc.controller.js");
const { goalRouter } = await import("../../src/controllers/goal.controller.js");
const { automationFlowRouter } = await import("../../src/controllers/automation-flow.controller.js");
const { ticketRouter } = await import("../../src/controllers/ticket.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { isNoticeHeldBack, keepReachable } = await import("../../src/services/module-access.service.js");
const { quickSearch } = await import("../../src/services/search.service.js");
const { documentWhere } = await import("../../src/services/project-only.js");
const { AI_CHAT_TOOLS } = await import("../../src/services/ai-chat-tools.js");
const { sendGoalDigests } = await import("../../src/workers/goal-digest.worker.js");

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
const goal = (n: number, title: string, parentId: string | null = null) => ({ id: id(n), title, parentId, status: "ACTIVE", ownerId: "client", progressSource: "MANUAL", targetValue: null, manualProgressPct: 10, endDate: null, owner: OWNER, overrides: [], links: [], _count: { children: 2, overrides: 0 } });
const OWNER = { id: "client", name: "Client", status: "ACTIVE", deletedAt: null, isAgent: false, accountType: "EXTERNAL", role: { name: "EMPLOYEE" }, userRoles: [] };
const GOALS = [goal(1, "Mine"), goal(2, "Two projects"), goal(3, "No project"), goal(4, "Mine by a ticket", id(3)), goal(5, "Portfolio")];
const LINKS = [
  { goalId: id(1), targetType: "PROJECT", targetId: "p1" },
  { goalId: id(2), targetType: "PROJECT", targetId: "p1" }, { goalId: id(2), targetType: "PROJECT", targetId: "p2" },
  { goalId: id(4), targetType: "TICKET", targetId: "t1" }, { goalId: id(4), targetType: "TICKET", targetId: "gone" },
  { goalId: id(5), targetType: "PORTFOLIO", targetId: "f1" }
].filter((l) => l.targetId !== "gone");
type Where = { id?: string | { in: string[] }; AND?: Where[]; title?: unknown };
const picked = (where: Where) => GOALS.filter((g) => [where, ...(where.AND ?? [])].every((w) => w.id === undefined || (typeof w.id === "string" ? w.id === g.id : w.id.in.includes(g.id))));
const docs = vi.fn(async (_args: { where: unknown }) => [] as unknown[]);
const docFirst = vi.fn(async (_args: { where: unknown }) => null as unknown);
const waiting = vi.fn(async (_args: unknown) => [] as unknown[]);
const count = vi.fn(async (_args: unknown) => 0);
const people = vi.fn(async () => [] as unknown[]);
const client = {
  globalNotificationSettings: { findUnique: async () => ({ roleModuleDenies: null }) },
  userProjectAssignment: { findMany: async () => [{ projectId: "p1" }] },
  goalLink: { findMany: async () => LINKS },
  goal: { findMany: async ({ where }: { where: Where }) => picked(where), findFirst: async ({ where }: { where: Where }) => { const g = picked(where)[0]; return g ? { ...g, children: GOALS.filter((c) => c.parentId === g.id) } : null; } },
  requirementsDocument: { findMany: docs, findFirst: docFirst, findUnique: async () => ({ id: id(9), title: "Internal plan", sections: null }) },
  ticketDocumentLink: { findMany: async () => [], findFirst: async () => null, create: async () => ({ id: "l" }) },
  ticket: { findMany: async ({ where }: { where: Record<string, unknown> }) => (where.id ? [{ id: "t1" }] : []), findFirst: async () => ({ projectId: "p1" }) },
  project: { findMany: async () => [] }, changeRequest: { findMany: async () => [] },
  user: { findMany: people },
  automationFlowRun: { findMany: waiting, count }
} as unknown as PrismaClient;

const app = express();
app.use(express.json());
app.use((_req, _res, next) => runInTenant(client, async () => next(), "org-external").catch(next));
app.use("/api/requirements-docs", requirementsDocRouter);
app.use("/api/goals", goalRouter);
app.use("/api/flows", automationFlowRouter);
app.use("/api/tickets", ticketRouter);
app.use(errorHandler);
const inTenant = <T>(work: () => Promise<T>) => runInTenant(client, work, "org-external");

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(actor, { id: "client", name: "Client", role: "EMPLOYEE", accountType: "EXTERNAL" });
});
const MINE = { in: ["p1"] };

it("goals: the list and the detail hold only goals whose every link is in their projects", async () => {
  const list = await request(app).get("/api/goals");
  expect(list.status).toBe(200);
  expect(list.body.map((g: { title: string }) => g.title)).toEqual(["Mine", "Mine by a ticket"]);
  // The objective above it is not theirs, so it is not named either.
  expect(list.body[1].parentId).toBeNull();
  expect(list.body[0]._count.children).toBe(0);
  expect((await request(app).get(`/api/goals/${id(1)}`)).status).toBe(200);
  for (const n of [2, 3, 5]) expect((await request(app).get(`/api/goals/${id(n)}`)).status).toBe(404);
  actor.accountType = "EMPLOYEE";
  expect((await request(app).get("/api/goals")).body).toHaveLength(5);
  expect((await request(app).get(`/api/goals/${id(3)}`)).body.children).toHaveLength(1);
});

it("documents: every address of a document that is not theirs is a 404, and the list asks only for theirs", async () => {
  expect((await request(app).get("/api/requirements-docs")).status).toBe(200);
  expect(JSON.stringify(docs.mock.calls[0][0].where)).toContain(JSON.stringify(MINE));
  for (const path of ["", "/tickets", "/source-text", "/source-view", "/source-file", "/export.md"]) expect((await request(app).get(`/api/requirements-docs/${id(9)}${path}`)).status, path).toBe(404);
  expect((await request(app).post(`/api/requirements-docs/${id(9)}/tickets`).send({ ticketKey: "A-1" })).status).toBe(404);
  docFirst.mockResolvedValue({ id: id(9) });
  expect((await request(app).get(`/api/requirements-docs/${id(9)}`)).status).toBe(200);
  docFirst.mockResolvedValue(null);
  actor.accountType = "EMPLOYEE";
  expect((await request(app).get(`/api/requirements-docs/${id(9)}`)).status).toBe(200);
});

it("a ticket takes only documents the person may see", async () => {
  const res = await request(app).post(`/api/tickets/${id(7)}/documents`).send({ documentId: id(9) });
  expect(res.status).toBe(404);
  expect(JSON.stringify(docFirst.mock.calls[0][0].where)).toContain(JSON.stringify(MINE));
  const none = JSON.stringify({ id: { in: [] } });
  await inTenant(async () => {
    expect(JSON.stringify(await documentWhere({ id: "u", role: "EMPLOYEE", permissions: TICKETS, deniedModules: ["planning.requirements"] }))).toBe(none);
    expect(JSON.stringify(await documentWhere({ id: "u", role: "HR", permissions: [] }))).toBe(none);
    expect(await documentWhere({ id: "u", role: "MANAGER", permissions: TICKETS, accountType: "EXTERNAL" })).toEqual({});
  });
});

it("search and Ask AI keep to the same", async () => {
  const user = { ...actor, permissions: TICKETS, deniedModules: [] } as never;
  await inTenant(async () => {
    await quickSearch({ user }, "plan");
    expect(JSON.stringify(docs.mock.calls[0][0].where)).toContain(JSON.stringify(MINE));
    const answer = await AI_CHAT_TOOLS.find((t) => t.name === "goals_overview")!.run({}, { req: { user } } as never);
    expect(answer).toContain("Mine");
    expect(answer).not.toContain("No project");
  });
});

it("the whole way of an external approver: the notice is not held back, the page is open, the step is shown and decided", async () => {
  await inTenant(async () => {
    expect(await isNoticeHeldBack(["EMPLOYEE"], { templateKey: "workflow.approval", link: "/app/workflow-approvals", accountType: "EXTERNAL" })).toBe(false);
  });
  waiting.mockResolvedValue([{ id: "run", subjectLabel: "A-1", startedAt: new Date(), awaitingOrder: 2, flow: { name: "Ask first", emoji: "x" } }]);
  const shown = await request(app).get("/api/flows/waiting");
  expect(shown.status).toBe(200);
  expect(shown.body).toHaveLength(1);
  expect(waiting.mock.calls[0][0]).toMatchObject({ where: { status: "WAITING", awaitingUserId: "client" } });
  expect((await request(app).post("/api/flows/runs/run/decision").send({ approved: true })).status).toBe(403);
  expect(resume).not.toHaveBeenCalled();
  count.mockResolvedValue(1);
  expect((await request(app).post("/api/flows/runs/run/decision").send({ approved: true })).status).toBe(204);
  expect(resume).toHaveBeenCalledWith("run", "client", true);
  for (const path of ["", "/runs", "/catalogue", "/f1", "/f1/simulate"]) expect((await request(app).get(`/api/flows${path}`)).body.code, path).toBe("CLOSED_FOR_EXTERNAL");
});

it("no notice leads them to a closed page, also when nothing is switched off for anybody", async () => {
  const held = (link: string, accountType = "EXTERNAL", roles = ["EMPLOYEE"], templateKey?: string) => isNoticeHeldBack(roles, { templateKey, link, accountType });
  await inTenant(async () => {
    for (const link of ["/app/studio", "/app/team", "/app/insights", "/app/celebrations", "/app/agents"]) expect(await held(link), link).toBe(true);
    expect(await held("/app/team", "EXTERNAL", ["EMPLOYEE"], "ticket.assigned")).toBe(true);
    for (const link of ["/app/tickets?open=1", "/app/goals", "/app/requirements/d1"]) expect(await held(link), link).toBe(false);
    expect(await held("/app/team", "EMPLOYEE")).toBe(false);
    expect(await held("/app/team", "EXTERNAL", ["EMPLOYEE", "MANAGER"])).toBe(false);
    people.mockResolvedValue([{ ...OWNER, email: "c@x.io" }]);
    expect(await keepReachable(["client"], { link: "/app/team" })).toEqual([]);
  });
});

it("the goal digest names only goals they can open", async () => {
  await inTenant(async () => sendGoalDigests(new Date("2027-01-04T03:00:00Z")));
  expect(notified).toHaveBeenCalledTimes(1);
  const body = JSON.stringify(notified.mock.calls[0]);
  expect(body).toContain("Mine by a ticket");
  expect(body).not.toMatch(/No project|Two projects|Portfolio/);
});
