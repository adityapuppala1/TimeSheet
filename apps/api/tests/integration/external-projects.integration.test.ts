/**
 * What an external account sees of requirements documents, goals and waiting workflow steps, against a real database: the filters of
 * services/project-only.ts are nested relation queries, which a mock can only repeat (unit tests: external-projects.test.ts).
 */
import { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const actor = { id: "", name: "Client", role: "EMPLOYEE", accountType: "EXTERNAL" };
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original<typeof import("../../src/middleware/auth.js")>()),
  // The real guard, on the account of this test.
  requireAuth: async (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const { checkModuleAccess } = await import("../../src/services/module-access.service.js");
    req.user = { ...actor, ...(await checkModuleAccess(req, actor.role, ["tickets:view", "tickets:write"], actor.accountType)) } as never;
    next();
  }
}));
vi.mock("../../src/middleware/ai-rate-limit.js", () => ({ aiRateLimit: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [], isPlanningCapabilityAllowed: async () => true }));
vi.mock("../../src/services/planning.service.js", async (original) => ({ ...(await original<object>()), assertPlanningEnabled: async () => undefined, assertGoalsEnabled: async () => undefined }));
// Nothing here may send anything.
vi.mock("../../src/services/notify.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: async () => undefined }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { requirementsDocRouter } = await import("../../src/controllers/requirements-doc.controller.js");
const { goalRouter } = await import("../../src/controllers/goal.controller.js");
const { automationFlowRouter } = await import("../../src/controllers/automation-flow.controller.js");
const { ticketRouter } = await import("../../src/controllers/ticket.controller.js");
const { quickSearch } = await import("../../src/services/search.service.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const db = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL!), omit: TENANT_CLIENT_OMIT }) as PrismaClient;
const RUN = Date.now().toString(36).toUpperCase();
const app = express();
app.use(express.json());
app.use((_req, _res, next) => runInTenant(db, async () => next(), "org-external-projects").catch(next));
app.use("/requirements-docs", requirementsDocRouter).use("/goals", goalRouter).use("/flows", automationFlowRouter).use("/tickets", ticketRouter).use(errorHandler);

const people: string[] = [];
const ids: Record<string, string> = {};
const links: Record<string, string> = {};
let flowId = "";
const NOTE = "internal note";

async function person(name: string, accountType: "EMPLOYEE" | "EXTERNAL") {
  const role = await db.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" } });
  const row = await db.user.create({ data: { name, email: `${name}-${RUN}@example.test`.toLowerCase(), passwordHash: "x", roleId: role.id, status: "ACTIVE", accountType } });
  people.push(row.id);
  return row.id;
}
const ticket = async (name: string, project: string, deletedAt: Date | null = null) => {
  ids[name] = (await db.ticket.create({ data: { key: `${RUN}-${Object.keys(ids).length}`, title: name, projectId: ids[project], reporterId: ids.staff, deletedAt } })).id;
};
const doc = async (title: string, tickets: string[], project?: string, status: "READY" | "DRAFTING" = "READY") => {
  const row = await db.requirementsDocument.create({ data: { title: `${RUN} ${title}`, status, interviewTranscript: [{ question: "Who pays?", answer: NOTE }], sourceDocumentName: "notes.txt", sourceDocumentText: NOTE, projectId: project ? ids[project] : null, ticketLinks: { create: tickets.map((t) => ({ ticketId: ids[t] })) } }, include: { ticketLinks: true } });
  ids[title] = row.id;
  for (const link of row.ticketLinks) links[`${title}/${tickets.find((t) => ids[t] === link.ticketId)}`] = link.id;
};
const goal = async (title: string, targets: ["PROJECT" | "TICKET", string][]) => {
  ids[title] = (await db.goal.create({ data: { title: `${RUN} ${title}`, links: { create: targets.map(([targetType, t]) => ({ targetType, targetId: ids[t] })) } } })).id;
};
const waiting = async (name: string, awaitingUserId: string | null) => {
  ids[name] = (await db.automationFlowRun.create({ data: { flowId, triggerKey: `${RUN}-${name}`, trigger: "manual", subjectLabel: name, status: "WAITING", awaitingOrder: 1, awaitingUserId } })).id;
};

beforeAll(async () => {
  await db.$connect();
  ids.staff = await person("Staff", "EMPLOYEE");
  ids.client = await person("Client", "EXTERNAL");
  ids.lonely = await person("Lonely", "EXTERNAL");
  for (const name of ["theirs", "other"]) ids[name] = (await db.project.create({ data: { code: `${name.slice(0, 2).toUpperCase()}${RUN}`, name } })).id;
  await db.userProjectAssignment.create({ data: { userId: ids.client, projectId: ids.theirs } });
  await ticket("seen", "theirs");
  await ticket("foreign", "other");
  await ticket("seenDeleted", "theirs", new Date());
  await ticket("foreignDeleted", "other", new Date());
  await doc("by project", [], "theirs");
  await doc("by ticket", ["seen"]);
  await doc("by ticket and a deleted one of theirs", ["seen", "seenDeleted"]);
  await doc("mixed", ["seen", "foreign"]);
  await doc("mixed with a deleted foreign one", ["seen", "foreignDeleted"]);
  await doc("no tickets", []);
  await doc("unfinished", ["seen"], undefined, "DRAFTING");
  await doc("only a deleted ticket", ["seenDeleted"]);
  await doc("of another project on their ticket", ["seen"], "other");
  await goal("goal of theirs", [["PROJECT", "theirs"], ["TICKET", "seen"]]);
  await goal("goal mixed", [["PROJECT", "theirs"], ["TICKET", "foreign"]]);
  await goal("goal without links", []);
  flowId = (await db.automationFlow.create({ data: { name: `Flow ${RUN}` } })).id;
  await waiting("for the client", ids.client);
  await waiting("for staff", ids.staff);
  await waiting("for nobody", null);
});
afterAll(async () => {
  await db.automationFlow.deleteMany({ where: { id: flowId } });
  await db.goal.deleteMany({ where: { title: { startsWith: RUN } } });
  await db.requirementsDocument.deleteMany({ where: { title: { startsWith: RUN } } });
  await db.ticket.deleteMany({ where: { projectId: { in: [ids.theirs, ids.other] } } });
  await db.auditLog.deleteMany({ where: { actorId: { in: people } } });
  await db.project.deleteMany({ where: { id: { in: [ids.theirs, ids.other] } } });
  await db.user.deleteMany({ where: { id: { in: people } } });
  await db.$disconnect();
});
beforeEach(() => {
  Object.assign(actor, { id: ids.client, accountType: "EXTERNAL" });
});

const VISIBLE = ["by project", "by ticket", "by ticket and a deleted one of theirs"];
const HIDDEN = ["unfinished", "mixed", "mixed with a deleted foreign one", "no tickets", "only a deleted ticket", "of another project on their ticket"];
const named = (titles: string[]) => titles.filter((t) => t.startsWith(RUN)).map((t) => t.slice(RUN.length + 1)).sort((a, b) => a.localeCompare(b));
const titlesAt = async (path: string) => named((await request(app).get(path).expect(200)).body.map((row: { title: string }) => row.title));

it("documents: list, detail, every address under it, and search", async () => {
  expect(await titlesAt("/requirements-docs")).toEqual(VISIBLE);
  for (const title of VISIBLE) await request(app).get(`/requirements-docs/${ids[title]}`).expect(200);
  for (const title of HIDDEN) for (const path of ["", "/tickets", "/source-text", "/source-file", "/export.md"]) await request(app).get(`/requirements-docs/${ids[title]}${path}`).expect(404);
  const found = await runInTenant(db, () => quickSearch({ user: { ...actor, permissions: ["tickets:view"], deniedModules: [] } }, RUN), "org-external-projects");
  const text = JSON.stringify(found);
  for (const title of HIDDEN) expect(text).not.toContain(ids[title]);
  expect(text).toContain(ids["by ticket"]);
});

it("a document of theirs comes finished: without the interview, the source and the addresses that work on it", async () => {
  const list = await request(app).get("/requirements-docs").expect(200);
  const one = await request(app).get(`/requirements-docs/${ids["by ticket"]}`).expect(200);
  for (const res of [list, one]) expect(JSON.stringify(res.body)).not.toMatch(/internal note|notes\.txt/);
  for (const path of ["source-text", "source-view", "source-file"]) await request(app).get(`/requirements-docs/${ids["by ticket"]}/${path}`).expect(404);
  for (const path of ["interview/turn", "generate", "import/regenerate", "materialize-tickets"]) await request(app).post(`/requirements-docs/${ids["by ticket"]}/${path}`).send({}).expect(404);
  await request(app).patch(`/requirements-docs/${ids["by ticket"]}`).send({ title: "Mine now" }).expect(404);
  await request(app).get(`/requirements-docs/${ids["by ticket"]}/tickets`).expect(200);
});

it("the ticket shows, takes and gives up only documents they may see", async () => {
  const shown = (await request(app).get(`/tickets/${ids.seen}`).expect(200)).body.documents;
  expect(named(shown.map((d: { document: { title: string } }) => d.document.title))).toEqual(VISIBLE.slice(1));
  await request(app).post(`/tickets/${ids.seen}/documents`).send({ documentId: ids["no tickets"] }).expect(404);
  await request(app).post(`/requirements-docs/${ids["no tickets"]}/tickets`).send({ ticketKey: `${RUN}-0` }).expect(404);
  // Taking the foreign ticket off would make a mixed document theirs.
  await request(app).delete(`/tickets/${ids.seen}/documents/${links["mixed/seen"]}`).expect(404);
  await request(app).delete(`/requirements-docs/${ids.mixed}/tickets/${links["mixed/foreign"]}`).expect(404);
  // Nor through the address of a document that is theirs.
  await request(app).delete(`/requirements-docs/${ids["by ticket"]}/tickets/${links["mixed/foreign"]}`).expect(404);
  expect(await db.ticketDocumentLink.count({ where: { documentId: ids.mixed } })).toBe(2);
});

it("goals, and somebody who is a member of nothing", async () => {
  expect(await titlesAt("/goals")).toEqual(["goal of theirs"]);
  await request(app).get(`/goals/${ids["goal of theirs"]}`).expect(200);
  for (const title of ["goal mixed", "goal without links"]) await request(app).get(`/goals/${ids[title]}`).expect(404);
  actor.id = ids.lonely;
  expect(await titlesAt("/goals")).toEqual([]);
  expect(await titlesAt("/requirements-docs")).toEqual([]);
});

it("the company's own people still see all of it", async () => {
  Object.assign(actor, { id: ids.staff, accountType: "EMPLOYEE" });
  expect(await titlesAt("/requirements-docs")).toHaveLength(VISIBLE.length + HIDDEN.length);
  expect((await request(app).get(`/requirements-docs/${ids["by ticket"]}`).expect(200)).body.sourceDocumentText).toBe(NOTE);
  expect(await titlesAt("/goals")).toHaveLength(3);
});

it("waiting steps: only the one that names them, and only that one can be decided", async () => {
  const shown = (await request(app).get("/flows/waiting").expect(200)).body;
  expect(shown.map((r: { subjectLabel: string }) => r.subjectLabel)).toEqual(["for the client"]);
  for (const name of ["for staff", "for nobody"]) await request(app).post(`/flows/runs/${ids[name]}/decision`).send({ approved: false }).expect(403);
  await request(app).post(`/flows/runs/${ids["for the client"]}/decision`).send({ approved: false }).expect(204);
  const after = await db.automationFlowRun.findMany({ where: { flowId }, select: { subjectLabel: true, status: true }, orderBy: { subjectLabel: "asc" } });
  expect(after.map((r) => r.status)).toEqual(["WAITING", "WAITING", "STOPPED"]);
  await request(app).get("/flows/runs").expect(403);
});
