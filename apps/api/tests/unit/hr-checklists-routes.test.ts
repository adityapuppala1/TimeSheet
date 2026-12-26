/**
 * HRMS phase 4a (plan 4a Task 7; D3, D5, D7, D12, D15): the checklist routes at the boundary, through the real hrmsRouter.
 *
 * What only the router can answer: who reaches which route, what reaches the service, and what leaves (headers, statuses,
 * codes). `requireAuth` is mocked with a mutable user; the checklist services are mocked, so these tests are about the gates
 * and the parsing. The rules themselves live in the hr-checklist-* service tests.
 *   GET    /checklist-templates?kind=&includeArchived=     hr:view or hr:config
 *   GET    /checklist-templates/:templateId                hr:view or hr:config
 *   POST   /checklist-templates                            hr:config
 *   PUT    /checklist-templates/:templateId                hr:config
 *   POST   /checklist-templates/:templateId/archive        hr:config
 *   GET    /checklists?status=&kind=&cursor=&take=         hr:view
 *   GET    /checklists/unassigned?cursor=&take=            hr:view
 *   GET    /checklists/:runId                              hr:view
 *   POST   /checklists                                     hr:manage
 *   POST   /checklists/:runId/cancel                       hr:manage
 *   POST   /checklist-tasks/:taskId/complete               signed in (the service: assignee or hr:manage), task limiter
 *   POST   /checklist-tasks/:taskId/block                  signed in (same), task limiter
 *   POST   /checklist-tasks/:taskId/reopen                 signed in (same), task limiter
 *   POST   /checklist-tasks/:taskId/skip                   hr:manage, task limiter
 *   PATCH  /checklist-tasks/:taskId                        hr:manage, task limiter
 *   GET    /profile/me/checklist-tasks                     signed in
 *   GET    /people/:userId/checklists                      hr:view
 * Permission keys only, never role names. Invented data only (Asha Test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_UNKNOWN_KEY_MESSAGE } from "@timesheet/shared";

let signedIn = true;
let currentUserId = "8b3f1c2e-4444-4a5b-9c8d-000000000001";
let currentRole = "EMPLOYEE";
let currentPermissions: string[] | undefined = [];

const PERSON = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const TEMPLATE_ID = "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17";
const RUN_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TASK_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";

const TEMPLATE_VIEW = {
  id: TEMPLATE_ID,
  kind: "ONBOARDING",
  name: "Standard joining",
  description: null,
  version: 1,
  archived: false,
  seeded: true,
  taskCount: 1,
  updatedAt: "2026-12-15T09:00:00.000Z",
  can: { edit: true, archive: true, start: true }
};
const TEMPLATE_DETAIL = { ...TEMPLATE_VIEW, tasks: [] };
const TEMPLATE_INPUT = {
  kind: "ONBOARDING",
  name: "Standard joining",
  description: null,
  tasks: [{ title: "Prepare laptop", description: null, ownerRole: "IT", ownerUserId: null, offsetDays: -2, required: true, requiresDocumentTypeId: null }]
};
const TASK_VIEW = {
  id: TASK_ID,
  title: "Prepare laptop",
  description: null,
  ownerRole: "IT",
  assignee: null,
  assigneeInactive: false,
  dueDate: "2027-01-19",
  dueState: "upcoming",
  overdueDays: 0,
  status: "TODO",
  required: true,
  note: null,
  doneAt: null,
  doneBy: null,
  documentRequirement: null,
  can: { complete: true, block: true, unblock: false, skip: true, reopen: false, edit: true }
};
const SUBJECT = { id: PERSON, name: "Asha Test", avatarUrl: null };
const RUN_SUMMARY = {
  id: RUN_ID,
  kind: "ONBOARDING",
  subject: { ...SUBJECT, active: true },
  templateName: "Standard joining",
  templateVersion: 1,
  anchorDate: "2027-01-21",
  status: "OPEN",
  progress: { done: 0, total: 1, overdue: 0 },
  startedAt: "2026-12-15T09:00:00.000Z",
  completedAt: null,
  cancelledAt: null
};
const RUN_VIEW = { ...RUN_SUMMARY, tasks: [TASK_VIEW], cancelReason: null, can: { cancel: true } };
const TASK_RESULT = { task: TASK_VIEW, runStatus: "OPEN" };

const listHrChecklistTemplates = vi.fn(async (_a: unknown, _q: unknown) => [{ ...TEMPLATE_VIEW }]);
const getHrChecklistTemplate = vi.fn(async (_a: unknown, _id: string) => ({ ...TEMPLATE_DETAIL }));
const createHrChecklistTemplate = vi.fn(async (_a: unknown, _b: unknown) => ({ ...TEMPLATE_DETAIL }));
const updateHrChecklistTemplate = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TEMPLATE_DETAIL }));
const setHrChecklistTemplateArchived = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TEMPLATE_VIEW, archived: true }));
const listHrChecklistRuns = vi.fn(async (_a: unknown, _q: unknown) => ({ items: [{ ...RUN_SUMMARY }], nextCursor: null }));
const listUnassignedHrChecklistTasks = vi.fn(async (_a: unknown, _q: unknown) => ({ items: [], nextCursor: null }));
const getHrChecklistRun = vi.fn(async (_a: unknown, _id: string) => ({ ...RUN_VIEW }));
const listPersonHrChecklists = vi.fn(async (_a: unknown, _id: string) => [{ ...RUN_SUMMARY }]);
const listMyHrChecklistTasks = vi.fn(async (_a: unknown) => ({ items: [{ kind: "ONBOARDING", subject: SUBJECT, task: TASK_VIEW }] }));
const listMyHrChecklistRuns = vi.fn(async (_a: unknown) => ({ items: [] }));
const startHrChecklistRun = vi.fn(async (_a: unknown, _b: unknown) => ({ ...RUN_VIEW }));
const cancelHrChecklistRun = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...RUN_VIEW, status: "CANCELLED" }));
const completeHrChecklistTask = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TASK_RESULT }));
const blockHrChecklistTask = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TASK_RESULT }));
const reopenHrChecklistTask = vi.fn(async (_a: unknown, _id: string) => ({ ...TASK_RESULT }));
const skipHrChecklistTask = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TASK_RESULT }));
const editHrChecklistTask = vi.fn(async (_a: unknown, _id: string, _b: unknown) => ({ ...TASK_RESULT }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: currentUserId, name: "U", email: "u@x.io", role: currentRole, permissions: currentPermissions ? [...currentPermissions] : undefined } as never;
      next();
    }
  };
});

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: vi.fn(),
  getHrmsSettings: vi.fn(),
  saveHrmsSettings: vi.fn(),
  assertHrmsModuleEnabled: vi.fn(async () => undefined),
  getHrmsStatus: vi.fn()
}));

vi.mock("../../src/services/hr-checklists/template.service.js", async () => {
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    hrChecklistTemplateNotFound: () => new AppError(404, "Checklist template not found.", { code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" }),
    listHrChecklistTemplates: (a: unknown, q: unknown) => listHrChecklistTemplates(a, q),
    getHrChecklistTemplate: (a: unknown, id: string) => getHrChecklistTemplate(a, id),
    createHrChecklistTemplate: (a: unknown, b: unknown) => createHrChecklistTemplate(a, b),
    updateHrChecklistTemplate: (a: unknown, id: string, b: unknown) => updateHrChecklistTemplate(a, id, b),
    setHrChecklistTemplateArchived: (a: unknown, id: string, b: unknown) => setHrChecklistTemplateArchived(a, id, b)
  };
});
vi.mock("../../src/services/hr-checklists/run-views.js", async (importOriginal) => {
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    hrChecklistRunNotFound: () => new AppError(404, "Checklist not found.", { code: "HR_CHECKLIST_RUN_NOT_FOUND" }),
    listHrChecklistRuns: (a: unknown, q: unknown) => listHrChecklistRuns(a, q),
    listUnassignedHrChecklistTasks: (a: unknown, q: unknown) => listUnassignedHrChecklistTasks(a, q),
    getHrChecklistRun: (a: unknown, id: string) => getHrChecklistRun(a, id),
    listPersonHrChecklists: (a: unknown, id: string) => listPersonHrChecklists(a, id),
    listMyHrChecklistTasks: (a: unknown) => listMyHrChecklistTasks(a),
    listMyHrChecklistRuns: (a: unknown) => listMyHrChecklistRuns(a)
  };
});
vi.mock("../../src/services/hr-checklists/run.service.js", () => ({
  startHrChecklistRun: (a: unknown, b: unknown) => startHrChecklistRun(a, b),
  cancelHrChecklistRun: (a: unknown, id: string, b: unknown) => cancelHrChecklistRun(a, id, b)
}));
vi.mock("../../src/services/hr-checklists/task.service.js", async () => {
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    hrChecklistTaskNotFound: () => new AppError(404, "Checklist task not found.", { code: "HR_CHECKLIST_TASK_NOT_FOUND" }),
    completeHrChecklistTask: (a: unknown, id: string, b: unknown) => completeHrChecklistTask(a, id, b),
    blockHrChecklistTask: (a: unknown, id: string, b: unknown) => blockHrChecklistTask(a, id, b),
    reopenHrChecklistTask: (a: unknown, id: string) => reopenHrChecklistTask(a, id),
    skipHrChecklistTask: (a: unknown, id: string, b: unknown) => skipHrChecklistTask(a, id, b),
    editHrChecklistTask: (a: unknown, id: string, b: unknown) => editHrChecklistTask(a, id, b)
  };
});

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.set("trust proxy", false);
  a.use(express.json());
  a.use("/api/hr", hrmsRouter);
  a.use(errorHandler);
  return a;
}

const EMPLOYEE_BASELINE = ["timesheets:write", "tickets:view", "tickets:write", "changes:write"];
const HR = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const ADMIN = ["users:manage", "audit:view", "settings:manage", ...EMPLOYEE_BASELINE];

let userSeq = 0;
function as(role: string, perms: string[] | undefined) {
  currentRole = role;
  currentPermissions = perms;
}
/** Each test gets its own user id, so the per-user limiter buckets never carry over between tests. */
function freshUser() {
  userSeq += 1;
  currentUserId = `8b3f1c2e-4444-4a5b-9c8d-${String(userSeq).padStart(12, "0")}`;
}

const T = `/api/hr/checklist-templates/${TEMPLATE_ID}`;
const R = `/api/hr/checklists/${RUN_ID}`;
const K = `/api/hr/checklist-tasks/${TASK_ID}`;
const ROUTES = {
  tplList: () => request(app()).get("/api/hr/checklist-templates"),
  tplGet: () => request(app()).get(T),
  tplCreate: () => request(app()).post("/api/hr/checklist-templates").send(TEMPLATE_INPUT),
  tplUpdate: () => request(app()).put(T).send(TEMPLATE_INPUT),
  tplArchive: () => request(app()).post(`${T}/archive`).send({ archived: true }),
  runs: () => request(app()).get("/api/hr/checklists"),
  unassigned: () => request(app()).get("/api/hr/checklists/unassigned"),
  run: () => request(app()).get(R),
  start: () => request(app()).post("/api/hr/checklists").send({ templateId: TEMPLATE_ID, subjectUserId: PERSON }),
  cancel: () => request(app()).post(`${R}/cancel`).send({ reason: "Offer withdrawn" }),
  complete: () => request(app()).post(`${K}/complete`).send({}),
  block: () => request(app()).post(`${K}/block`).send({ note: "Waiting for stock" }),
  reopen: () => request(app()).post(`${K}/reopen`),
  skip: () => request(app()).post(`${K}/skip`).send({ note: "Does not apply" }),
  edit: () => request(app()).patch(K).send({ dueDate: "2027-01-25" }),
  mine: () => request(app()).get("/api/hr/profile/me/checklist-tasks"),
  myRuns: () => request(app()).get("/api/hr/profile/me/checklists"),
  person: () => request(app()).get(`/api/hr/people/${PERSON}/checklists`)
} as const;
type RouteName = keyof typeof ROUTES;
const SERVICE: Record<RouteName, ReturnType<typeof vi.fn>> = {
  tplList: listHrChecklistTemplates,
  tplGet: getHrChecklistTemplate,
  tplCreate: createHrChecklistTemplate,
  tplUpdate: updateHrChecklistTemplate,
  tplArchive: setHrChecklistTemplateArchived,
  runs: listHrChecklistRuns,
  unassigned: listUnassignedHrChecklistTasks,
  run: getHrChecklistRun,
  start: startHrChecklistRun,
  cancel: cancelHrChecklistRun,
  complete: completeHrChecklistTask,
  block: blockHrChecklistTask,
  reopen: reopenHrChecklistTask,
  skip: skipHrChecklistTask,
  edit: editHrChecklistTask,
  mine: listMyHrChecklistTasks,
  myRuns: listMyHrChecklistRuns,
  person: listPersonHrChecklists
};
const ALL = Object.keys(ROUTES) as RouteName[];
const MOCKS = [...new Set(Object.values(SERVICE))];

const SIGNED_IN_ROUTES: RouteName[] = ["mine", "myRuns", "complete", "block", "reopen"];
const TEMPLATE_READS: RouteName[] = ["tplList", "tplGet"];
const VIEW_ROUTES: RouteName[] = ["runs", "unassigned", "run", "person"];
const MANAGE_ROUTES: RouteName[] = ["start", "cancel", "skip", "edit"];
const CONFIG_ROUTES: RouteName[] = ["tplCreate", "tplUpdate", "tplArchive"];
const HR_ROUTES: RouteName[] = [...TEMPLATE_READS, ...VIEW_ROUTES, ...MANAGE_ROUTES, ...CONFIG_ROUTES];

beforeEach(() => {
  signedIn = true;
  freshUser();
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  for (const fn of MOCKS) fn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/api/hr checklist routes: who reaches what", () => {
  it("every route answers 401 to a caller who is not signed in, and no service is called", async () => {
    signedIn = false;
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(401);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an EMPLOYEE reaches /profile/me/checklist-tasks and the complete, block and reopen routes, and gets 403 on every template, run, skip, edit and person route", async () => {
    for (const name of SIGNED_IN_ROUTES) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of HR_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("an ADMIN (no hr:*) reaches only the signed-in routes (S8)", async () => {
    as("ADMIN", ADMIN);
    for (const name of SIGNED_IN_ROUTES) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of HR_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
    // A principal with no resolved permission list is refused, not crashed.
    as("SUPER_ADMIN", undefined);
    for (const name of HR_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("HR reads templates and runs, starts, cancels, skips and edits, and gets 403 on template writes; HR_ADMIN reaches everything", async () => {
    as("HR", HR);
    for (const name of [...SIGNED_IN_ROUTES, ...TEMPLATE_READS, ...VIEW_ROUTES, ...MANAGE_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of CONFIG_ROUTES) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();

    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of ALL) expect(SERVICE[name], name).toHaveBeenCalledTimes(1);
  });

  it("hr:config alone reads templates but no run, person, queue or HR action; hr:view alone starts nothing", async () => {
    as("CONFIG_ONLY", [...EMPLOYEE_BASELINE, "hr:config"]);
    for (const name of [...TEMPLATE_READS, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const name of [...VIEW_ROUTES, ...MANAGE_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(403);
    as("VIEW_ONLY", [...EMPLOYEE_BASELINE, "hr:view"]);
    for (const name of [...TEMPLATE_READS, ...VIEW_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of [...MANAGE_ROUTES, ...CONFIG_ROUTES]) expect((await ROUTES[name]()).status, name).toBe(403);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("GET /checklists/unassigned is not swallowed by /:runId", async () => {
    as("HR", HR);
    const res = await request(app()).get("/api/hr/checklists/unassigned?take=10");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
    expect(listUnassignedHrChecklistTasks).toHaveBeenCalledTimes(1);
    expect(listUnassignedHrChecklistTasks.mock.calls[0][1]).toEqual({ take: "10" });
    expect(getHrChecklistRun).not.toHaveBeenCalled();
  });

  it("a non-UUID :templateId, :runId or :taskId is the 404 not-found code; a non-UUID :userId is HR_PERSON_NOT_FOUND", async () => {
    as("HR_ADMIN", HR_ADMIN);
    getHrChecklistTemplate.mockRejectedValueOnce(new AppError(404, "Checklist template not found.", { code: "HR_CHECKLIST_TEMPLATE_NOT_FOUND" }));
    getHrChecklistRun.mockRejectedValueOnce(new AppError(404, "Checklist not found.", { code: "HR_CHECKLIST_RUN_NOT_FOUND" }));
    completeHrChecklistTask.mockRejectedValueOnce(new AppError(404, "Checklist task not found.", { code: "HR_CHECKLIST_TASK_NOT_FOUND" }));
    const unknown = { template: (await ROUTES.tplGet()).body, run: (await ROUTES.run()).body, task: (await ROUTES.complete()).body };
    expect(unknown.template.code).toBe("HR_CHECKLIST_TEMPLATE_NOT_FOUND");
    expect(unknown.run.code).toBe("HR_CHECKLIST_RUN_NOT_FOUND");
    expect(unknown.task.code).toBe("HR_CHECKLIST_TASK_NOT_FOUND");
    for (const fn of MOCKS) fn.mockClear();

    for (const bad of ["not-a-uuid", "1", `${TEMPLATE_ID}x`, "' OR 1=1 --", "a".repeat(300)]) {
      const id = encodeURIComponent(bad);
      const cases: Array<[keyof typeof unknown, "get" | "put" | "post" | "patch", string, object]> = [
        ["template", "get", `/api/hr/checklist-templates/${id}`, {}],
        ["template", "put", `/api/hr/checklist-templates/${id}`, TEMPLATE_INPUT],
        ["template", "post", `/api/hr/checklist-templates/${id}/archive`, { archived: true }],
        ["run", "get", `/api/hr/checklists/${id}`, {}],
        ["run", "post", `/api/hr/checklists/${id}/cancel`, { reason: "Offer withdrawn" }],
        ["task", "post", `/api/hr/checklist-tasks/${id}/complete`, {}],
        ["task", "post", `/api/hr/checklist-tasks/${id}/block`, { note: "Waiting" }],
        ["task", "post", `/api/hr/checklist-tasks/${id}/reopen`, {}],
        ["task", "post", `/api/hr/checklist-tasks/${id}/skip`, { note: "Waiting" }],
        ["task", "patch", `/api/hr/checklist-tasks/${id}`, { dueDate: "2027-01-25" }]
      ];
      for (const [kind, method, path, body] of cases) {
        const res = await request(app())[method](path).send(body);
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body, `${method} ${path}`).toEqual(unknown[kind]);
      }
      const person = await request(app()).get(`/api/hr/people/${id}/checklists`);
      expect(person.status).toBe(404);
      expect(person.body.code).toBe("HR_PERSON_NOT_FOUND");
    }
    // Even a caller with no hr:* key gets the not-found answer for a malformed task id (no oracle on the gate).
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    expect((await request(app()).post("/api/hr/checklist-tasks/nope/complete").send({})).body).toEqual(unknown.task);
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });
});

describe("bodies, queries and the actor", () => {
  it("the actor passed to every service is req.user's id and req.ip; a body userId or actorId is 422 with HR_UNKNOWN_KEY_MESSAGE", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) {
      expect((await ROUTES[name]()).status, name).toBe(200);
      const actor = SERVICE[name].mock.calls[0][0] as Record<string, unknown>;
      expect(actor, name).toEqual({ id: currentUserId, role: "HR_ADMIN", permissions: HR_ADMIN, ip: expect.any(String) });
    }
    expect(startHrChecklistRun.mock.calls[0][1]).toEqual({ templateId: TEMPLATE_ID, subjectUserId: PERSON });
    expect(cancelHrChecklistRun.mock.calls[0].slice(1)).toEqual([RUN_ID, { reason: "Offer withdrawn" }]);
    expect(completeHrChecklistTask.mock.calls[0].slice(1)).toEqual([TASK_ID, {}]);
    expect(blockHrChecklistTask.mock.calls[0].slice(1)).toEqual([TASK_ID, { note: "Waiting for stock" }]);
    expect(reopenHrChecklistTask.mock.calls[0].slice(1)).toEqual([TASK_ID]);
    expect(skipHrChecklistTask.mock.calls[0].slice(1)).toEqual([TASK_ID, { note: "Does not apply" }]);
    expect(editHrChecklistTask.mock.calls[0].slice(1)).toEqual([TASK_ID, { dueDate: "2027-01-25" }]);
    expect(updateHrChecklistTemplate.mock.calls[0][1]).toBe(TEMPLATE_ID);
    expect(setHrChecklistTemplateArchived.mock.calls[0].slice(1)).toEqual([TEMPLATE_ID, { archived: true }]);
    expect(getHrChecklistRun.mock.calls[0][1]).toBe(RUN_ID);
    expect(listPersonHrChecklists.mock.calls[0][1]).toBe(PERSON);
    for (const fn of MOCKS) fn.mockClear();

    const extra = [
      request(app()).post("/api/hr/checklists").send({ templateId: TEMPLATE_ID, subjectUserId: PERSON, actorId: PERSON }),
      request(app()).post(`${R}/cancel`).send({ reason: "Offer withdrawn", userId: PERSON }),
      request(app()).post(`${K}/complete`).send({ userId: PERSON }),
      request(app()).post(`${K}/block`).send({ note: "Waiting", actorId: PERSON }),
      request(app()).post(`${K}/reopen`).send({ userId: PERSON }),
      request(app()).post(`${K}/skip`).send({ note: "Waiting", userId: PERSON }),
      request(app()).patch(K).send({ dueDate: "2027-01-25", actorId: PERSON }),
      request(app()).post("/api/hr/checklist-templates").send({ ...TEMPLATE_INPUT, userId: PERSON }),
      request(app()).put(T).send({ ...TEMPLATE_INPUT, actorId: PERSON }),
      request(app()).post(`${T}/archive`).send({ archived: true, userId: PERSON })
    ];
    for (const pending of extra) {
      const res = await pending;
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ message: HR_UNKNOWN_KEY_MESSAGE, code: "HR_CHECKLIST_INVALID" });
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("validates bodies strictly before the services, with one fixed 422 and no issue list", async () => {
    as("HR_ADMIN", HR_ADMIN);
    for (const res of [
      await request(app()).post("/api/hr/checklists").send({ templateId: "nope", subjectUserId: PERSON }),
      await request(app()).post(`${R}/cancel`).send({}),
      await request(app()).post(`${K}/block`).send({ note: "x" }),
      await request(app()).post(`${K}/skip`).send({}),
      await request(app()).patch(K).send({}),
      await request(app()).patch(K).send({ dueDate: "2027-02-30" }),
      await request(app()).post("/api/hr/checklist-templates").send({ ...TEMPLATE_INPUT, tasks: [] }),
      await request(app()).post(`${T}/archive`).send({ archived: "yes" })
    ]) {
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("HR_CHECKLIST_INVALID");
      expect(JSON.stringify(res.body)).not.toContain("issues");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("passes the bounded queries on, and refuses an unknown, repeated, nested or overlong query key before the service", async () => {
    as("HR_ADMIN", HR_ADMIN);
    await request(app()).get("/api/hr/checklist-templates?kind=ONBOARDING&includeArchived=true");
    expect(listHrChecklistTemplates.mock.calls[0][1]).toEqual({ kind: "ONBOARDING", includeArchived: "true" });
    await request(app()).get(`/api/hr/checklists?status=done&kind=ONBOARDING&cursor=${RUN_ID}&take=10`);
    expect(listHrChecklistRuns.mock.calls[0][1]).toEqual({ status: "done", kind: "ONBOARDING", cursor: RUN_ID, take: "10" });
    for (const fn of MOCKS) fn.mockClear();

    for (const path of [
      "/api/hr/checklist-templates?userId=x",
      "/api/hr/checklist-templates?kind=ONBOARDING&kind=PAYROLL",
      "/api/hr/checklists?status[a]=open",
      `/api/hr/checklists?cursor=${"a".repeat(300)}`,
      "/api/hr/checklists/unassigned?status=open",
      `${T}?x=1`,
      `${R}?x=1`,
      "/api/hr/profile/me/checklist-tasks?userId=x",
      "/api/hr/profile/me/checklists?userId=x",
      `/api/hr/people/${PERSON}/checklists?take=5`
    ]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(422);
      expect(res.body.code, path).toBe("HR_CHECKLIST_INVALID");
    }
    for (const fn of MOCKS) expect(fn).not.toHaveBeenCalled();
  });

  it("the task actions are rate limited per person in their own bucket: the 61st in a minute is 429 before the service, on every action", async () => {
    const { HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE } = await import("../../src/middleware/hr-document-rate-limit.js");
    expect(HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE).toBe(60);
    as("HR", HR);
    for (let i = 0; i < HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE; i += 1) expect((await ROUTES.complete()).status).toBe(200);
    for (const fn of MOCKS) fn.mockClear();
    for (const name of ["complete", "block", "reopen", "skip", "edit"] as const) {
      const limited = await ROUTES[name]();
      expect(limited.status, name).toBe(429);
      expect(limited.body, name).toEqual({ message: "Too many checklist updates in a minute. Wait a moment, then try again.", code: "HR_CHECKLIST_RATE_LIMITED" });
      expect(limited.headers["cache-control"], name).toBe("no-store");
    }
    for (const name of ["complete", "block", "reopen", "skip", "edit"] as const) expect(SERVICE[name], name).not.toHaveBeenCalled();
    // Its own bucket: the reads, which spend no allowance, still answer for the same person.
    expect((await ROUTES.mine()).status).toBe(200);
    // Another person is not held up.
    freshUser();
    expect((await ROUTES.complete()).status).toBe(200);
    // A refused caller spends no allowance: the limiter sits after the gate.
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    freshUser();
    for (let i = 0; i < HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE + 5; i += 1) expect((await ROUTES.skip()).status).toBe(403);
    expect((await ROUTES.complete()).status).toBe(200);
  });

  it("the checklist bucket is apart from the document download / policy acknowledgement allowance", async () => {
    const { hrChecklistTaskRateLimit, hrDocumentDownloadRateLimit } = await import("../../src/middleware/hr-document-rate-limit.js");
    expect(hrChecklistTaskRateLimit).not.toBe(hrDocumentDownloadRateLimit);
    // Spending the whole checklist allowance leaves the person's policy acknowledgement untouched (it would answer 429 if shared).
    for (let i = 0; i < 60; i += 1) await ROUTES.complete();
    expect((await ROUTES.complete()).status).toBe(429);
    const ack = await request(app()).post("/api/hr/policies/4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a/acknowledge").send({});
    expect(ack.status).not.toBe(429);
  });
});

describe("errors and what leaves", () => {
  it("maps HR_CHECKLIST_RUN_EXISTS, HR_CHECKLIST_TASK_CHANGED, HR_CHECKLIST_RUN_CLOSED, HR_CHECKLIST_DOCUMENT_MISSING, HR_CHECKLIST_OWN_RUN, HR_CHECKLIST_KIND_UNAVAILABLE, HR_REQUEST_BUSY and HRMS_MODULE_OFF with their status and code", async () => {
    as("HR_ADMIN", HR_ADMIN);
    const cases: Array<[RouteName, number, string]> = [
      ["start", 409, "HR_CHECKLIST_RUN_EXISTS"],
      ["reopen", 409, "HR_CHECKLIST_RUN_EXISTS"],
      ["complete", 409, "HR_CHECKLIST_TASK_CHANGED"],
      ["skip", 409, "HR_CHECKLIST_RUN_CLOSED"],
      ["complete", 409, "HR_CHECKLIST_DOCUMENT_MISSING"],
      ["cancel", 403, "HR_CHECKLIST_OWN_RUN"],
      ["edit", 403, "HR_CHECKLIST_OWN_RUN"],
      ["tplCreate", 422, "HR_CHECKLIST_KIND_UNAVAILABLE"],
      ["start", 422, "HR_CHECKLIST_KIND_UNAVAILABLE"],
      ["runs", 422, "HR_CHECKLIST_KIND_UNAVAILABLE"],
      ["block", 409, "HR_REQUEST_BUSY"],
      ["tplUpdate", 409, "HR_REQUEST_BUSY"],
      ["start", 403, "HRMS_MODULE_OFF"],
      ["complete", 403, "HRMS_MODULE_OFF"],
      ["tplArchive", 403, "HRMS_MODULE_OFF"],
      // Every other code the services raise passes through as it was thrown.
      ["tplGet", 404, "HR_CHECKLIST_TEMPLATE_NOT_FOUND"],
      ["tplCreate", 403, "HR_CHECKLIST_TEMPLATE_FORBIDDEN"],
      ["tplCreate", 409, "HR_CHECKLIST_TEMPLATE_EXISTS"],
      ["tplUpdate", 422, "HR_CHECKLIST_TEMPLATE_KIND"],
      ["tplCreate", 422, "HR_CHECKLIST_OWNER_INVALID"],
      ["tplCreate", 422, "HR_CHECKLIST_DOCUMENT_TYPE"],
      ["start", 409, "HR_CHECKLIST_TEMPLATE_ARCHIVED"],
      ["start", 422, "HR_CHECKLIST_NO_ANCHOR"],
      ["start", 422, "HR_CHECKLIST_ANCHOR_PAST"],
      ["start", 422, "HR_CHECKLIST_SUBJECT_INACTIVE"],
      ["start", 404, "HR_PERSON_NOT_FOUND"],
      ["start", 403, "HR_CHECKLIST_FORBIDDEN"],
      ["run", 404, "HR_CHECKLIST_RUN_NOT_FOUND"],
      ["cancel", 404, "HR_CHECKLIST_RUN_NOT_FOUND"],
      ["runs", 422, "HR_CURSOR_INVALID"],
      ["unassigned", 422, "HR_CURSOR_INVALID"],
      ["person", 404, "HR_PERSON_NOT_FOUND"],
      ["complete", 404, "HR_CHECKLIST_TASK_NOT_FOUND"],
      ["edit", 422, "HR_CHECKLIST_DUE_DATE_RANGE"],
      ["edit", 422, "HR_CHECKLIST_ASSIGNEE_INVALID"],
      ["edit", 422, "HR_CHECKLIST_ASSIGNEE_SUBJECT"],
      ["edit", 422, "HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK"]
    ];
    for (const [route, status, code] of cases) {
      SERVICE[route].mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await ROUTES[route]();
      expect(res.status, `${route} ${code}`).toBe(status);
      expect(res.body, `${route} ${code}`).toEqual({ message: "Fixed text.", code });
      expect(res.headers["cache-control"], `${route} ${code}`).toBe("no-store");
    }
    // A service's own ZodError (it parses again) is the same fixed 422.
    const { ZodError } = await import("zod");
    listHrChecklistRuns.mockRejectedValueOnce(new ZodError([{ code: "custom", message: "Enter a page size of 1 to 50.", path: ["take"], input: "99" }]));
    const zod = await ROUTES.runs();
    expect(zod.status).toBe(422);
    expect(zod.body).toEqual({ message: "Enter a page size of 1 to 50.", code: "HR_CHECKLIST_INVALID" });
    // Escaped lock contention is 409 HR_REQUEST_BUSY; anything else a generic 500 logged by code only.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    completeHrChecklistTask.mockRejectedValueOnce(Object.assign(new Error("Deadlock found"), { code: "P2034" }));
    const busy = await ROUTES.complete();
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("HR_REQUEST_BUSY");
    listHrChecklistRuns.mockRejectedValueOnce(new Error("Duplicate entry 'Asha Test' for key"));
    const fault = await ROUTES.runs();
    expect(fault.status).toBe(500);
    expect(fault.body.code).toBe("HR_INTERNAL");
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Asha Test");
    expect(JSON.stringify(errors.mock.calls)).toContain("[hr-checklists]");
  });

  it("POST /checklists passes a preJoinerId body through and maps HR_PRE_JOINER_CLOSED", async () => {
    const PRE_JOINER = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
    as("HR", HR);
    const started = await request(app()).post("/api/hr/checklists").send({ templateId: TEMPLATE_ID, preJoinerId: PRE_JOINER });
    expect(started.status).toBe(200);
    expect(startHrChecklistRun.mock.calls[0][1]).toEqual({ templateId: TEMPLATE_ID, preJoinerId: PRE_JOINER });
    startHrChecklistRun.mockClear();
    // The two-subject schema: both, or neither, is the fixed 422 before the service.
    for (const body of [{ templateId: TEMPLATE_ID, subjectUserId: PERSON, preJoinerId: PRE_JOINER }, { templateId: TEMPLATE_ID }]) {
      const res = await request(app()).post("/api/hr/checklists").send(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code, JSON.stringify(body)).toBe("HR_CHECKLIST_INVALID");
    }
    expect(startHrChecklistRun).not.toHaveBeenCalled();
    // The pre-joiner refusals pass through with their status and code.
    for (const [status, code] of [
      [409, "HR_PRE_JOINER_CLOSED"],
      [404, "HR_PRE_JOINER_NOT_FOUND"]
    ] as const) {
      startHrChecklistRun.mockRejectedValueOnce(new AppError(status, "Fixed text.", { code }));
      const res = await request(app()).post("/api/hr/checklists").send({ templateId: TEMPLATE_ID, preJoinerId: PRE_JOINER });
      expect(res.status, code).toBe(status);
      expect(res.body, code).toEqual({ message: "Fixed text.", code });
      expect(res.headers["cache-control"], code).toBe("no-store");
    }
  });

  it("every response, refusals included, is Cache-Control: no-store", async () => {
    // 200s for HR_ADMIN, 403s for an EMPLOYEE, 404s for a malformed id, 422 for a bad query.
    as("HR_ADMIN", HR_ADMIN);
    for (const name of ALL) {
      const res = await ROUTES[name]();
      expect(res.headers["cache-control"], name).toBe("no-store");
      expect(res.headers.pragma, name).toBe("no-cache");
    }
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    for (const name of HR_ROUTES) expect((await ROUTES[name]()).headers["cache-control"], name).toBe("no-store");
    for (const path of ["/api/hr/checklist-templates/nope", "/api/hr/checklists/nope", "/api/hr/people/nope/checklists", "/api/hr/profile/me/checklist-tasks?x=1"]) {
      expect((await request(app()).get(path)).headers["cache-control"], path).toBe("no-store");
    }
    expect((await request(app()).post("/api/hr/checklist-tasks/nope/complete").send({})).headers["cache-control"]).toBe("no-store");
  });
});
