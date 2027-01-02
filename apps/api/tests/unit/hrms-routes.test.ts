/**
 * HRMS phase 1a, Task 6: /api/hr at the boundary, through the real router.
 *
 * What only the router can answer: who reaches which route. `requireAuth` is mocked with a mutable
 * role and permission list; the service is mocked so these tests are about the gates alone.
 *   GET /status   - any signed-in user (booleans for the nav; the storage quota and
 *                   hasChangeRequests only for hr:view, plan 2 D6)
 *   GET /settings - hr:view
 *   PUT /settings - hr:config AND an active super admin (the last block walks every settings write)
 * Plus the mounts of the later phases' routers (3a documents, 3b policies, 4a checklists): routing alone.
 * SUPER_ADMIN passes through its seeded hr:* grants: the role name alone opens nothing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let signedIn = true;
let currentRole = "EMPLOYEE";
let currentPermissions: string[] = [];

const STATUS = {
  entitled: { core: true, documents: true, onboarding: true, offboarding: false, payroll: false },
  enabled: { core: true, documents: false, onboarding: false, offboarding: false, payroll: false },
  documentStorageMb: 2048
};
const VIEW = {
  enabled: true,
  documentsEnabled: false,
  onboardingEnabled: false,
  offboardingEnabled: false,
  payrollEnabled: false,
  noticeDaysByType: { FULL_TIME: 30 },
  probationReviewCheckpoints: [30, 60, 90],
  includeBankInPayrollExport: false,
  checkerFallbackToSuperAdmin: false,
  updatedAt: null
};
const getHrmsStatusCached = vi.fn(async () => ({ ...STATUS }));
const getHrmsSettings = vi.fn(async () => ({ ...VIEW }));
const saveHrmsSettings = vi.fn(async (_actor: unknown, _body: unknown) => ({ ...VIEW }));
/** The tenant's HrChangeRequest table, as far as /status asks: is there any row? */
let changeRequestRows: Array<{ id: string }> = [];
const findFirstChangeRequest = vi.fn(async (_args: unknown) => changeRequestRows[0] ?? null);

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!signedIn) return next(new AppError(401, "Unauthorized"));
      req.user = { id: "u-1", name: "U", email: "u@x.io", role: currentRole, permissions: currentPermissions ? [...currentPermissions] : undefined } as never;
      next();
    }
  };
});

// Gap fix A2: opening a record writes a deduplicated "viewed" access log row; its own tests are hr-record-views.test.ts.
vi.mock("../../src/services/hr-access-report/record-views.js", () => ({ recordHrRecordView: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({
  getHrmsStatusCached: () => getHrmsStatusCached(),
  getHrmsSettings: () => getHrmsSettings(),
  isHrmsModuleOn: async () => false,
  assertHrmsModuleEnabled: async () => undefined,
  saveHrmsSettings: (actor: unknown, body: unknown) => saveHrmsSettings(actor, body)
}));

/** Plan 8 R5: every other read through the tenant client is RECORDED (then refused), so a route that reads before its gate
 *  shows up in `prismaReads`. Only /status's hrChangeRequest.findFirst answers. */
const prismaReads: string[] = [];
/** True: the people-only check some routers make before their gate finds a person, and is no recorded read. */
let callerIsPerson = false;
vi.mock("../../src/config/prisma.js", () => {
  const recorder = (model: string) =>
    new Proxy(
      {},
      {
        get: (_t, op) => {
          if (typeof op !== "string" || op === "then") return undefined;
          return (..._args: unknown[]) => {
            if (callerIsPerson && model === "user" && op === "count") return Promise.resolve(1);
            prismaReads.push(`${model}.${op}`);
            // As Prisma does past the gate: a rejection, so reads started together are all awaited.
            if (callerIsPerson) return Promise.reject(new Error(`unexpected read ${model}.${op}`));
            throw new Error(`unexpected read ${model}.${op}`);
          };
        }
      }
    );
  const hrChangeRequest = { findFirst: (args: unknown) => findFirstChangeRequest(args) };
  return {
    prisma: new Proxy(
      {},
      {
        get: (_t, model) => {
          if (typeof model !== "string" || model === "then") return undefined;
          if (model === "hrChangeRequest") return hrChangeRequest;
          if (model.startsWith("$")) {
            return (..._args: unknown[]) => {
              prismaReads.push(model);
              throw new Error(`unexpected ${model}`);
            };
          }
          return recorder(model);
        }
      }
    )
  };
});

// Plan 3a Task 8: the document routers are mounted here; their services (and the profile service the
// /profile and /people routers call) are mocked, so the mount test below is about the routing alone.
const listHrDocuments = vi.fn(async (_a: unknown, id: string, via: string, _q: unknown) => [{ id: "doc", owner: id, via }]);
const listHrDocumentTypes = vi.fn(async () => [{ id: "type" }]);
const getHrProfileView = vi.fn(async (_a: unknown, id: string, via: string) => ({ userId: id, via }));
vi.mock("../../src/services/hr-documents/document.service.js", () => ({
  listHrDocuments: (a: unknown, id: string, via: string, q: unknown) => listHrDocuments(a, id, via, q),
  listHrDocumentQueue: vi.fn(),
  uploadHrDocument: vi.fn(),
  downloadHrDocument: vi.fn(),
  verifyHrDocument: vi.fn(),
  rejectHrDocument: vi.fn(),
  deleteHrDocument: vi.fn(),
  listHrPreJoinerDocuments: vi.fn(async () => []),
  uploadHrPreJoinerDocument: vi.fn()
}));
vi.mock("../../src/services/hr-documents/document-type.service.js", () => ({
  listHrDocumentTypes: () => listHrDocumentTypes(),
  createHrDocumentType: vi.fn(),
  updateHrDocumentType: vi.fn(),
  setHrDocumentTypeArchived: vi.fn()
}));
vi.mock("../../src/services/hr-documents/document-purge.handler.js", () => ({ requestHrDocumentPurge: vi.fn() }));
vi.mock("../../src/services/hr-profile/profile.service.js", () => ({
  getHrProfileView: (a: unknown, id: string, via: string) => getHrProfileView(a, id, via),
  updateHrProfile: vi.fn(),
  revealHrProfileField: vi.fn(),
  listHrDirectory: vi.fn()
}));

// Plan 3b Task 6: the four policy routers are mounted here too; their services are mocked (routing alone).
const listHrPolicies = vi.fn(async () => [{ id: "policy" }]);
const getHrPrivacyNoticeAdmin = vi.fn(async () => ({ notice: null, starter: "s" }));
const listMyHrPolicies = vi.fn(async (a: { id: string }) => ({ privacyNotice: null, policies: [], pendingCount: 0, owner: a.id }));
const listPersonHrPolicies = vi.fn(async (_a: unknown, id: string) => [{ owner: id }]);
vi.mock("../../src/services/hr-policy-library/policy.service.js", () => ({
  hrPolicyNotFound: vi.fn(),
  listHrPolicies: () => listHrPolicies(),
  getHrPolicy: vi.fn(),
  createHrPolicy: vi.fn(),
  updateHrPolicy: vi.fn(),
  setHrPolicyArchived: vi.fn(),
  publishHrPolicyVersion: vi.fn(),
  listHrPolicyPeople: vi.fn(),
  downloadHrPolicyVersion: vi.fn(),
  hrPolicyScopeOptions: vi.fn()
}));
vi.mock("../../src/services/hr-policy-library/acknowledgement.service.js", () => ({
  listMyHrPolicies: (a: { id: string }) => listMyHrPolicies(a),
  acknowledgeHrPolicy: vi.fn(),
  listPersonHrPolicies: (a: unknown, id: string) => listPersonHrPolicies(a, id)
}));
vi.mock("../../src/services/hr-policy-library/privacy-notice.service.js", () => ({
  getHrPrivacyNoticeAdmin: () => getHrPrivacyNoticeAdmin(),
  publishHrPrivacyNotice: vi.fn()
}));
vi.mock("../../src/services/hr-documents/document-quota.js", () => ({ getHrDocumentStorage: vi.fn() }));

// Plan 4a Task 7: the five checklist routers are mounted here; their services are mocked (routing alone).
const listHrChecklistTemplates = vi.fn(async () => [{ id: "template" }]);
const listHrChecklistRuns = vi.fn(async () => ({ items: [{ id: "run" }], nextCursor: null }));
const listUnassignedHrChecklistTasks = vi.fn(async () => ({ items: [], nextCursor: null }));
const completeHrChecklistTask = vi.fn(async (_a: unknown, id: string) => ({ task: { id }, runStatus: "OPEN" }));
const listMyHrChecklistTasks = vi.fn(async (a: { id: string }) => ({ items: [], owner: a.id }));
const listPersonHrChecklists = vi.fn(async (_a: unknown, id: string) => [{ owner: id }]);
vi.mock("../../src/services/hr-checklists/template.service.js", () => ({
  hrChecklistTemplateNotFound: vi.fn(),
  listHrChecklistTemplates: () => listHrChecklistTemplates(),
  getHrChecklistTemplate: vi.fn(),
  createHrChecklistTemplate: vi.fn(),
  updateHrChecklistTemplate: vi.fn(),
  setHrChecklistTemplateArchived: vi.fn()
}));
vi.mock("../../src/services/hr-checklists/run-views.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hrChecklistRunNotFound: vi.fn(),
  listHrChecklistRuns: () => listHrChecklistRuns(),
  listUnassignedHrChecklistTasks: () => listUnassignedHrChecklistTasks(),
  getHrChecklistRun: vi.fn(),
  listPersonHrChecklists: (a: unknown, id: string) => listPersonHrChecklists(a, id),
  listMyHrChecklistTasks: (a: { id: string }) => listMyHrChecklistTasks(a),
  listMyHrChecklistRuns: async (a: { id: string }) => ({ items: [], owner: a.id })
}));
vi.mock("../../src/services/hr-checklists/run.service.js", () => ({ startHrChecklistRun: vi.fn(), cancelHrChecklistRun: vi.fn() }));
vi.mock("../../src/services/hr-checklists/task.service.js", () => ({
  hrChecklistTaskNotFound: vi.fn(),
  completeHrChecklistTask: (a: unknown, id: string) => completeHrChecklistTask(a, id),
  blockHrChecklistTask: vi.fn(),
  reopenHrChecklistTask: vi.fn(),
  skipHrChecklistTask: vi.fn(),
  editHrChecklistTask: vi.fn()
}));
vi.mock("../../src/services/hr-documents/document-expiry.js", () => ({ listExpiringHrDocuments: vi.fn() }));
// Plan 4b Task 7: the pre-joiner routers.
const listHrPreJoiners = vi.fn(async () => ({ items: [{ id: "pre-joiner" }], nextCursor: null }));
const getHrPreJoiner = vi.fn(async (_a: unknown, id: string) => ({ id }));
vi.mock("../../src/services/hr-pre-joiners/pre-joiner-views.js", () => ({
  listHrPreJoiners: () => listHrPreJoiners(),
  getHrPreJoiner: (a: unknown, id: string) => getHrPreJoiner(a, id),
  getHrSeatHeadroom: vi.fn(async () => ({ limit: 1, used: 0, free: 1, acceptedWaiting: 0 }))
}));
vi.mock("../../src/services/hr-pre-joiners/pre-joiner.service.js", () => ({
  createHrPreJoiner: vi.fn(),
  updateHrPreJoiner: vi.fn(),
  acceptHrPreJoiner: vi.fn(),
  withdrawHrPreJoiner: vi.fn()
}));
vi.mock("../../src/services/hr-pre-joiners/pre-joiner-convert.js", () => ({ convertHrPreJoiner: vi.fn() }));
// Plan 5 Task 5: the probation router.
const listMyProbationReviews = vi.fn(async () => ({ items: [{ id: "review" }] }));
const getHrProbationPerson = vi.fn(async (_a: unknown, id: string) => ({ subject: { id } }));
vi.mock("../../src/services/hr-probation/review.service.js", () => ({
  listMyProbationReviews: () => listMyProbationReviews(),
  getHrProbationPerson: (a: unknown, id: string) => getHrProbationPerson(a, id),
  submitHrProbationReview: vi.fn()
}));
vi.mock("../../src/services/hr-probation/probation-extend.handler.js", () => ({ requestProbationExtension: vi.fn() }));
// Plan 6: the exit, exit request, retention and export routers (partial mocks: the rest of each module stays real).
const getMyExitState = vi.fn(async () => ({ exit: null, canResign: true }));
const requestExitInitiate = vi.fn(async (_a: unknown, userId: string) => ({ id: "req-exit", userId }));
const listHrRetentionQueue = vi.fn(async () => ({ items: [{ id: "case" }], nextCursor: null }));
const exportMyHrData = vi.fn(async () => ({ fileName: "my-hr-data-2026-12-15.json", contentType: "application/json", body: Buffer.from("{}") }));
vi.mock("../../src/services/hr-offboarding/exit.service.js", async (orig) => ({ ...(await orig<object>()), getMyExitState: () => getMyExitState() }));
vi.mock("../../src/services/hr-offboarding/exit-handlers.js", async (orig) => ({
  ...(await orig<object>()),
  requestExitInitiate: (a: unknown, userId: string) => requestExitInitiate(a, userId)
}));
vi.mock("../../src/services/hr-retention/retention-cases.js", async (orig) => ({ ...(await orig<object>()), listHrRetentionQueue: () => listHrRetentionQueue() }));
vi.mock("../../src/services/hr-export/export.service.js", async (orig) => ({ ...(await orig<object>()), exportMyHrData: () => exportMyHrData() }));
// Plan 7 Task 5: "My payroll days" (the real query parse runs; the read is mocked).
const getMyPayrollView = vi.fn(async (a: { id: string }, query: unknown) => {
  const { parsePayrollSelfQuery } = await vi.importActual<typeof import("../../src/services/hr-payroll/payroll-self.js")>("../../src/services/hr-payroll/payroll-self.js");
  parsePayrollSelfQuery(query);
  return { enabled: true, months: [], owner: a.id };
});
vi.mock("../../src/services/hr-payroll/payroll-self.js", async (orig) => ({
  ...(await orig<object>()),
  getMyPayrollView: (a: { id: string }, q: unknown) => getMyPayrollView(a, q)
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { hrInterviewsOffersRouter } = await import("../../src/controllers/hr-interviews-offers.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/hr", hrmsRouter);
  a.use(errorHandler);
  return a;
}

const EMPLOYEE_BASELINE = ["timesheets:write", "tickets:view", "tickets:write", "changes:write"];
const HR = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN = [...EMPLOYEE_BASELINE, "hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
// ADMIN holds every key except hr:*.
const ADMIN = ["users:manage", "audit:view", "settings:manage", ...EMPLOYEE_BASELINE];
// SUPER_ADMIN is seeded with every key, hr:* included.
const SUPER_ADMIN = [...ADMIN, "hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];

function as(role: string, perms: string[]) {
  currentRole = role;
  currentPermissions = perms;
}

beforeEach(() => {
  signedIn = true;
  callerIsPerson = false;
  as("EMPLOYEE", EMPLOYEE_BASELINE);
  getHrmsStatusCached.mockClear();
  getHrmsSettings.mockClear();
  saveHrmsSettings.mockClear();
  changeRequestRows = [];
  findFirstChangeRequest.mockClear();
});

describe("/api/hr", () => {
  it("every route needs a signed-in user", async () => {
    signedIn = false;
    for (const [method, path] of [
      ["get", "/api/hr/status"],
      ["get", "/api/hr/settings"],
      ["put", "/api/hr/settings"]
    ] as const) {
      const res = await request(app())[method](path).send({});
      expect(res.status).toBe(401);
    }
    expect(getHrmsStatusCached).not.toHaveBeenCalled();
    expect(getHrmsSettings).not.toHaveBeenCalled();
    expect(saveHrmsSettings).not.toHaveBeenCalled();
  });

  it("GET /api/hr/status answers any signed-in user", async () => {
    const res = await request(app()).get("/api/hr/status");
    expect(res.status).toBe(200);
    expect(res.body.entitled).toEqual(STATUS.entitled);
    expect(res.body.enabled).toEqual(STATUS.enabled);
    // Booleans only for someone without hr:view: the storage quota is HR's business.
    expect(res.body.documentStorageMb).toBe(0);
    expect(Object.keys(res.body).sort()).toEqual(["documentStorageMb", "enabled", "entitled", "hasChangeRequests"]);

    as("HR", HR);
    expect((await request(app()).get("/api/hr/status")).body.documentStorageMb).toBe(2048);
    as("SUPER_ADMIN", SUPER_ADMIN);
    expect((await request(app()).get("/api/hr/status")).body.documentStorageMb).toBe(2048);
    // The quota follows the key, not the role name.
    as("SUPER_ADMIN", ADMIN);
    expect((await request(app()).get("/api/hr/status")).body.documentStorageMb).toBe(0);
  });

  it("/status carries hasChangeRequests for hr:view holders and false for everyone else", async () => {
    changeRequestRows = [{ id: "r-1" }];
    // Without hr:view: false, and the table is not even asked.
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["ADMIN", ADMIN],
      ["SUPER_ADMIN", ADMIN]
    ] as const) {
      as(role, perms);
      expect((await request(app()).get("/api/hr/status")).body.hasChangeRequests, role).toBe(false);
    }
    expect(findFirstChangeRequest).not.toHaveBeenCalled();

    as("HR", HR);
    expect((await request(app()).get("/api/hr/status")).body.hasChangeRequests).toBe(true);
    // Per caller, after the cache: the cached status is shared, the answer is not.
    expect(getHrmsStatusCached).toHaveBeenCalled();
    // The where carries the own-hidden kinds rule (plan 5 D4, plan 6 D5); hr-change-phase6-engine.test.ts pins it.
    expect(findFirstChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }));
    changeRequestRows = [];
    expect((await request(app()).get("/api/hr/status")).body.hasChangeRequests).toBe(false);
    // Still true after a switch-off: HR must reach and close what is waiting (D6).
    changeRequestRows = [{ id: "r-1" }];
    getHrmsStatusCached.mockResolvedValueOnce({ ...STATUS, enabled: { ...STATUS.enabled, core: false } });
    as("HR_ADMIN", HR_ADMIN);
    const off = await request(app()).get("/api/hr/status");
    expect(off.body.enabled.core).toBe(false);
    expect(off.body.hasChangeRequests).toBe(true);
  });

  it("GET /api/hr/settings: 403 for an ADMIN without hr:view, 200 for HR (hr:view) and for SUPER_ADMIN", async () => {
    as("ADMIN", ADMIN);
    expect((await request(app()).get("/api/hr/settings")).status).toBe(403);
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    expect((await request(app()).get("/api/hr/settings")).status).toBe(403);
    expect(getHrmsSettings).not.toHaveBeenCalled();

    as("HR", HR);
    const hr = await request(app()).get("/api/hr/settings");
    expect(hr.status).toBe(200);
    expect(hr.body).toEqual(VIEW);

    // SUPER_ADMIN passes through its seeded hr:view grant.
    as("SUPER_ADMIN", SUPER_ADMIN);
    expect((await request(app()).get("/api/hr/settings")).status).toBe(200);
  });

  it("PUT /api/hr/settings: 403 for HR (no hr:config) and for HR_ADMIN, 200 for SUPER_ADMIN", async () => {
    const body = { ...VIEW, updatedAt: undefined };

    for (const [role, perms] of [
      ["HR", HR],
      ["ADMIN", ADMIN],
      ["EMPLOYEE", EMPLOYEE_BASELINE]
    ] as const) {
      as(role, perms);
      expect((await request(app()).put("/api/hr/settings").send(body)).status).toBe(403);
    }
    expect(saveHrmsSettings).not.toHaveBeenCalled();

    as("HR", HR_ADMIN);
    const refused = await request(app()).put("/api/hr/settings").send(body);
    expect([refused.status, refused.body.message]).toEqual([403, "Only a super admin or an HR Admin can change HR settings."]);
    expect(saveHrmsSettings).not.toHaveBeenCalled();

    // The service is told the active role: some fields are a super admin's only.
    for (const [role, keys] of [["HR_ADMIN", HR_ADMIN], ["SUPER_ADMIN", SUPER_ADMIN]] as const) {
      as(role, keys);
      expect((await request(app()).put("/api/hr/settings").send(body)).status).toBe(200);
      expect(saveHrmsSettings.mock.calls.at(-1)![0]).toMatchObject({ id: "u-1", role });
    }
  });

  it("a SUPER_ADMIN principal WITHOUT the hr key is refused: the role name alone opens nothing", async () => {
    const body = { ...VIEW, updatedAt: undefined };
    for (const perms of [[], ADMIN, SUPER_ADMIN.filter((p) => p !== "hr:config")]) {
      as("SUPER_ADMIN", perms);
      expect((await request(app()).put("/api/hr/settings").send(body)).status).toBe(403);
    }
    as("SUPER_ADMIN", ADMIN);
    expect((await request(app()).get("/api/hr/settings")).status).toBe(403);
    expect(saveHrmsSettings).not.toHaveBeenCalled();
    expect(getHrmsSettings).not.toHaveBeenCalled();
  });

  it("a principal with no resolved permission list is refused, not crashed", async () => {
    as("SUPER_ADMIN", undefined as never);
    expect((await request(app()).get("/api/hr/settings")).status).toBe(403);
    expect((await request(app()).get("/api/hr/status")).body.documentStorageMb).toBe(0);
  });

  it("passes the service's refusals through with their code", async () => {
    const { AppError } = await import("../../src/middleware/error.js");
    as("SUPER_ADMIN", SUPER_ADMIN);
    saveHrmsSettings.mockRejectedValueOnce(new AppError(403, "People (HR) is not included in this plan.", { code: "HRMS_NOT_IN_PLAN" }));
    const res = await request(app()).put("/api/hr/settings").send({});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "HRMS_NOT_IN_PLAN", message: "People (HR) is not included in this plan." });
  });

  it("mounts /documents, /profile/me/documents and /people/:userId/documents, and /profile/me and /people/:userId/profile still answer", async () => {
    const person = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
    as("HR", HR);
    const types = await request(app()).get("/api/hr/documents/types");
    expect(types.status).toBe(200);
    expect(types.body).toEqual([{ id: "type" }]);
    const mine = await request(app()).get("/api/hr/profile/me/documents");
    expect(mine.status).toBe(200);
    expect(mine.body).toEqual([{ id: "doc", owner: "u-1", via: "self" }]);
    const theirs = await request(app()).get(`/api/hr/people/${person}/documents`);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual([{ id: "doc", owner: person, via: "hr" }]);
    expect(listHrDocuments).toHaveBeenCalledTimes(2);

    // The profile routes keep their behaviour.
    const me = await request(app()).get("/api/hr/profile/me");
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ userId: "u-1", via: "self" });
    const profile = await request(app()).get(`/api/hr/people/${person}/profile`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ userId: person, via: "hr" });
    expect(getHrProfileView).toHaveBeenCalledTimes(2);
    // A malformed person id is still the people router's 404 on both families.
    for (const path of ["/api/hr/people/nope/documents", "/api/hr/people/nope/profile"]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(404);
      expect(res.body.code, path).toBe("HR_PERSON_NOT_FOUND");
    }
  });

  it("mounts the four policy routers and /profile/me and /people/:userId/profile still answer", async () => {
    const person = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
    getHrProfileView.mockClear();
    as("HR", HR);
    const list = await request(app()).get("/api/hr/policies");
    expect(list.status).toBe(200);
    expect(list.body).toEqual([{ id: "policy" }]);
    const notice = await request(app()).get("/api/hr/privacy-notice");
    expect(notice.status).toBe(200);
    expect(notice.body).toEqual({ notice: null, starter: "s" });
    const mine = await request(app()).get("/api/hr/profile/me/policies");
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ owner: "u-1", pendingCount: 0 });
    const theirs = await request(app()).get(`/api/hr/people/${person}/policies`);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual([{ owner: person }]);

    // The profile routes keep their behaviour.
    const me = await request(app()).get("/api/hr/profile/me");
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ userId: "u-1", via: "self" });
    const profile = await request(app()).get(`/api/hr/people/${person}/profile`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ userId: person, via: "hr" });
    expect(getHrProfileView).toHaveBeenCalledTimes(2);
    for (const path of ["/api/hr/people/nope/policies", "/api/hr/people/nope/profile"]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(404);
      expect(res.body.code, path).toBe("HR_PERSON_NOT_FOUND");
    }
    // An ADMIN (no hr:*) still reads their own list, and nothing else of the library.
    as("ADMIN", ADMIN);
    expect((await request(app()).get("/api/hr/profile/me/policies")).status).toBe(200);
    expect((await request(app()).get("/api/hr/policies")).status).toBe(403);
    expect(listHrPolicies).toHaveBeenCalledTimes(1);
  });

  it("mounts the five checklist routers, and /profile/me and /people/:userId/profile still answer", async () => {
    const person = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
    const task = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
    getHrProfileView.mockClear();
    as("HR", HR);
    const templates = await request(app()).get("/api/hr/checklist-templates");
    expect(templates.status).toBe(200);
    expect(templates.body).toEqual([{ id: "template" }]);
    const runs = await request(app()).get("/api/hr/checklists");
    expect(runs.status).toBe(200);
    expect(runs.body).toEqual({ items: [{ id: "run" }], nextCursor: null });
    const queue = await request(app()).get("/api/hr/checklists/unassigned");
    expect(queue.status).toBe(200);
    expect(listUnassignedHrChecklistTasks).toHaveBeenCalledTimes(1);
    const done = await request(app()).post(`/api/hr/checklist-tasks/${task}/complete`).send({});
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ task: { id: task }, runStatus: "OPEN" });
    const mine = await request(app()).get("/api/hr/profile/me/checklist-tasks");
    expect(mine.status).toBe(200);
    expect(mine.body).toEqual({ items: [], owner: "u-1" });
    const theirs = await request(app()).get(`/api/hr/people/${person}/checklists`);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual([{ owner: person }]);

    // The profile routes keep their behaviour.
    const me = await request(app()).get("/api/hr/profile/me");
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ userId: "u-1", via: "self" });
    const profile = await request(app()).get(`/api/hr/people/${person}/profile`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ userId: person, via: "hr" });
    expect(getHrProfileView).toHaveBeenCalledTimes(2);
    for (const path of ["/api/hr/people/nope/checklists", "/api/hr/people/nope/profile"]) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(404);
      expect(res.body.code, path).toBe("HR_PERSON_NOT_FOUND");
    }
    // An ADMIN (no hr:*) still reads their own tasks, and nothing else of the checklists.
    as("ADMIN", ADMIN);
    expect((await request(app()).get("/api/hr/profile/me/checklist-tasks")).status).toBe(200);
    for (const path of ["/api/hr/checklist-templates", "/api/hr/checklists", `/api/hr/people/${person}/checklists`]) {
      expect((await request(app()).get(path)).status, path).toBe(403);
    }
    expect(listHrChecklistTemplates).toHaveBeenCalledTimes(1);
    expect(listHrChecklistRuns).toHaveBeenCalledTimes(1);
    expect(listPersonHrChecklists).toHaveBeenCalledTimes(1);
  });

  it("mounts /pre-joiners, and /people/:userId and /checklists still answer", async () => {
    const person = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
    const preJoiner = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
    getHrProfileView.mockClear();
    listHrPreJoiners.mockClear();
    getHrPreJoiner.mockClear();
    as("HR", HR);
    const list = await request(app()).get("/api/hr/pre-joiners");
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ items: [{ id: "pre-joiner" }], nextCursor: null });
    expect(list.headers["cache-control"]).toBe("no-store");
    const seats = await request(app()).get("/api/hr/pre-joiners/seats");
    expect(seats.status).toBe(200);
    expect(seats.body).toEqual({ limit: 1, used: 0, free: 1, acceptedWaiting: 0 });
    const one = await request(app()).get(`/api/hr/pre-joiners/${preJoiner}`);
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ id: preJoiner });
    const docs = await request(app()).get(`/api/hr/pre-joiners/${preJoiner}/documents`);
    expect(docs.status).toBe(200);
    expect(getHrPreJoiner).toHaveBeenCalledTimes(1);

    // The neighbours keep their behaviour.
    const profile = await request(app()).get(`/api/hr/people/${person}/profile`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ userId: person, via: "hr" });
    const runs = await request(app()).get("/api/hr/checklists");
    expect(runs.status).toBe(200);
    expect(runs.body).toEqual({ items: [{ id: "run" }], nextCursor: null });
    const theirs = await request(app()).get(`/api/hr/people/${person}/checklists`);
    expect(theirs.status).toBe(200);

    // An ADMIN (no hr:*) reaches no pre-joiner route.
    as("ADMIN", ADMIN);
    for (const path of ["/api/hr/pre-joiners", "/api/hr/pre-joiners/seats", `/api/hr/pre-joiners/${preJoiner}`, `/api/hr/pre-joiners/${preJoiner}/documents`]) {
      expect((await request(app()).get(path)).status, path).toBe(403);
    }
    expect(listHrPreJoiners).toHaveBeenCalledTimes(1);
  });

  it("mounts /probation, and /people/:userId and /checklists still answer", async () => {
    const person = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
    getHrProfileView.mockClear();
    listMyProbationReviews.mockClear();
    getHrProbationPerson.mockClear();
    // Signed in is the gate of the reads: an EMPLOYEE (a manager, say) reaches both; the service decides what they see.
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    const mine = await request(app()).get("/api/hr/probation/my-reviews");
    expect(mine.status).toBe(200);
    expect(mine.body).toEqual({ items: [{ id: "review" }] });
    expect(mine.headers["cache-control"]).toBe("no-store");
    const one = await request(app()).get(`/api/hr/probation/people/${person}`);
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ subject: { id: person } });
    expect(getHrProbationPerson).toHaveBeenCalledTimes(1);
    // The extension request needs hr:manage, which an ADMIN does not hold.
    as("ADMIN", ADMIN);
    expect((await request(app()).post(`/api/hr/probation/people/${person}/extension-requests`).send({ endDate: "2027-06-01", reason: "More time" })).status).toBe(403);

    // The neighbours keep their behaviour: /probation/people is not /people.
    as("HR", HR);
    const profile = await request(app()).get(`/api/hr/people/${person}/profile`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ userId: person, via: "hr" });
    const runs = await request(app()).get("/api/hr/checklists");
    expect(runs.status).toBe(200);
    expect(runs.body).toEqual({ items: [{ id: "run" }], nextCursor: null });
    expect(getHrProbationPerson).toHaveBeenCalledTimes(1);
  });

  it("mounts /exits (both routers), /retention and /exports before /people, and every earlier prefix still answers", async () => {
    const person = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
    getHrProfileView.mockClear();
    getMyExitState.mockClear();
    requestExitInitiate.mockClear();
    listHrRetentionQueue.mockClear();
    exportMyHrData.mockClear();
    // /exits/me is the person's own (signed in), and never read as an :exitId.
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    const mine = await request(app()).get("/api/hr/exits/me");
    expect(mine.status).toBe(200);
    expect(mine.body).toEqual({ exit: null, canResign: true });
    expect(mine.headers["cache-control"]).toBe("no-store");
    // The second /exits router answers what the first does not match.
    as("HR_ADMIN", HR_ADMIN);
    const initiate = await request(app())
      .post(`/api/hr/exits/people/${person}/initiate-requests`)
      .send({ type: "END_OF_CONTRACT", lastWorkingDate: "2027-01-31", rehireEligible: null, reason: "Contract ends" });
    expect(initiate.status).toBe(200);
    expect(initiate.body).toEqual({ id: "req-exit", userId: person });
    expect(requestExitInitiate).toHaveBeenCalledTimes(1);
    // /retention needs hr:config: HR_ADMIN yes, HR no.
    const queue = await request(app()).get("/api/hr/retention/cases");
    expect(queue.status).toBe(200);
    expect(queue.body).toEqual({ items: [{ id: "case" }], nextCursor: null });
    as("HR", HR);
    expect((await request(app()).get("/api/hr/retention/cases")).status).toBe(403);
    expect(listHrRetentionQueue).toHaveBeenCalledTimes(1);
    // /exports/me is Download my data (D1: signed in, no module gate).
    as("EMPLOYEE", EMPLOYEE_BASELINE);
    const file = await request(app()).get("/api/hr/exports/me?format=json");
    expect(file.status).toBe(200);
    expect(file.headers["content-disposition"]).toBe('attachment; filename="my-hr-data-2026-12-15.json"');
    expect(exportMyHrData).toHaveBeenCalledTimes(1);

    // The neighbours keep their behaviour: /exits/people and /exports/people are not /people.
    as("HR", HR);
    const profile = await request(app()).get(`/api/hr/people/${person}/profile`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ userId: person, via: "hr" });
    const runs = await request(app()).get("/api/hr/checklists");
    expect(runs.status).toBe(200);
    const reviews = await request(app()).get("/api/hr/probation/my-reviews");
    expect(reviews.status).toBe(200);
    expect(getHrProfileView).toHaveBeenCalledTimes(1);
  });

  it("plan 7 D13, D19: every /api/hr/payroll route refuses an ADMIN without hr:payroll, a manager and an hr:view-only person, before any read", async () => {
    const month = "2026-11";
    const routes = [
      ["get", "/api/hr/payroll/months"],
      ["get", `/api/hr/payroll/${month}`],
      ["post", `/api/hr/payroll/${month}/lock-request`],
      ["post", `/api/hr/payroll/${month}/lock-request/resend`],
      ["delete", `/api/hr/payroll/${month}/lock-request`],
      ["post", `/api/hr/payroll/${month}/lock-approval`],
      ["post", `/api/hr/payroll/${month}/lock-sent-back`],
      ["post", `/api/hr/payroll/${month}/reopen-requests`],
      ["get", `/api/hr/payroll/${month}/changes`],
      ["get", `/api/hr/payroll/${month}/export.csv?profile=generic`],
      ["get", `/api/hr/payroll/${month}/export.csv?profile=generic&bank=1`],
      ["get", `/api/hr/payroll/${month}/fnf.csv`],
      ["get", `/api/hr/payroll/${month}/register.csv`]
    ] as const;
    for (const [role, perms] of [
      ["ADMIN", ADMIN],
      ["MANAGER", EMPLOYEE_BASELINE],
      ["HR", [...EMPLOYEE_BASELINE, "hr:view", "hr:manage"]]
    ] as const) {
      as(role, [...perms]);
      for (const [method, path] of routes) {
        const res = await request(app())[method](path).send({});
        expect(res.status, `${role} ${method} ${path}`).toBe(403);
        expect(res.headers["cache-control"], path).toBe("no-store");
      }
    }
    // A month that is not YYYY-MM is a 404 before any gate (no oracle).
    as("ADMIN", ADMIN);
    expect((await request(app()).get("/api/hr/payroll/2026-13")).status).toBe(404);
  });

  it("plan 7 D13: /profile/me/payroll answers any signed-in human (no hr:* key), with the caller's own id, never cached; a bad query is 422", async () => {
    getMyPayrollView.mockClear();
    for (const [role, perms] of [
      ["EMPLOYEE", EMPLOYEE_BASELINE],
      ["MANAGER", EMPLOYEE_BASELINE],
      ["ADMIN", ADMIN],
      ["HR", HR]
    ] as const) {
      as(role, [...perms]);
      const res = await request(app()).get("/api/hr/profile/me/payroll?months=24");
      expect(res.status, role).toBe(200);
      expect(res.body).toEqual({ enabled: true, months: [], owner: "u-1" });
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    expect(getMyPayrollView).toHaveBeenCalledTimes(4);
    expect(getMyPayrollView.mock.calls[0][1]).toEqual({ months: "24" });
    const bad = await request(app()).get("/api/hr/profile/me/payroll?months=99");
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({ code: "HR_PAYROLL_SELF_INVALID", message: "Choose between 1 and 24 months." });
    // It is not read as a profile route: /profile/me still answers.
    expect((await request(app()).get("/api/hr/profile/me")).status).toBe(200);
    signedIn = false;
    expect((await request(app()).get("/api/hr/profile/me/payroll")).status).toBe(401);
  });

  it("a control-plane failure on /status is an error, never a default 'entitled'", async () => {
    getHrmsStatusCached.mockRejectedValueOnce(new Error("control plane down"));
    const res = await request(app()).get("/api/hr/status");
    expect(res.status).toBe(500);
    expect(res.body.entitled).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ *
 * Plan 8 R5 and R6
 * ------------------------------------------------------------------ */

const CONTROLLERS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/controllers");
type Method = "get" | "post" | "put" | "patch" | "delete";
interface MountedRoute {
  method: Method;
  path: string;
}
type RouteLayer = { route?: { path: string; methods: Record<string, boolean> } };

/** Every route the real hrmsRouter mounts, as METHOD /api/hr/<prefix><path>. The mount prefixes are read from
 *  hrms.controller.ts (Express 5's router keeps no mount path), the routes from each mounted router's own stack. */
async function mountedHrRoutes(nested = false): Promise<MountedRoute[]> {
  const source = readFileSync(path.join(CONTROLLERS, "hrms.controller.ts"), "utf8");
  const modules = [...new Set([...source.matchAll(/from "\.\/(hr-[\w-]+\.controller)\.js"/g)].map((m) => m[1]))];
  const exported: Record<string, unknown> = {};
  for (const name of modules) {
    // The same module instance the router imported (vitest resolves the file, so the mocks above still apply).
    const file = path.join(CONTROLLERS, `${name}.ts`);
    Object.assign(exported, (await import(/* @vite-ignore */ file)) as Record<string, unknown>);
  }
  const routesOf = (router: { stack: RouteLayer[] }, prefix: string): MountedRoute[] =>
    router.stack.flatMap((layer) =>
      layer.route
        ? Object.keys(layer.route.methods)
            // HEAD is served by its GET route (walked as the GET).
            .filter((m) => layer.route!.methods[m] && ["get", "post", "put", "patch", "delete"].includes(m))
            .map((m) => ({ method: m as Method, path: `/api/hr${prefix}${layer.route!.path === "/" && prefix !== "" ? "" : layer.route!.path}` }))
        : []
    );
  const out = routesOf(hrmsRouter as never, "");
  const mounts = [...source.matchAll(/hrmsRouter\.use\("([^"]+)",\s*(\w+)\)/g)];
  expect(mounts.length).toBeGreaterThan(20);
  for (const [, prefix, name] of mounts) {
    const router = exported[name] as { stack?: RouteLayer[] } | undefined;
    expect(router?.stack, name).toBeTruthy();
    out.push(...routesOf(router as never, prefix));
    // Mounted inside the hiring router, not by hrmsRouter.
    if (nested && name === "hrHiringRouter") out.push(...routesOf(hrInterviewsOffersRouter as never, prefix));
  }
  return out;
}

const REAL_ID = "0f8e7d6c-5b4a-4321-8fed-cba987654321";
const UNKNOWN_ID = "0f8e7d6c-0000-4000-8000-00000000dead";
const withIds = (route: string, which: "real" | "unknown") =>
  route.replace(/:(\w+)/g, (_m, name: string) => {
    if (name === "month") return which === "real" ? "2026-11" : "2024-01";
    return which === "real" ? REAL_ID : UNKNOWN_ID;
  });

/**
 * The routes with NO permission gate, skipped by the R5 walk (plan 8 D11 R5: "skip the signed in routes"). Each one
 * answers any signed-in human: their own data (/me), a manager's own reports, or a service that decides per row and answers
 * its resource's 404 (the person's own record, a manager's report). Listed here so a reviewer sees them; every entry must
 * still be mounted.
 */
const SIGNED_IN_ROUTES: readonly string[] = [
  // Any signed-in human: booleans for the nav.
  "GET /api/hr/status",
  // The service decides per row (the maker cancels their own request; 404 otherwise).
  "POST /api/hr/approvals/:id/cancel",
  // Documents and policies: the type list for the upload form; the owner (or HR) downloads and deletes; everyone in scope
  // downloads and accepts a policy. The services decide per row.
  "GET /api/hr/documents/types",
  "GET /api/hr/documents/:documentId/download",
  "DELETE /api/hr/documents/:documentId",
  // Round 3: a new version, the owner or hr:manage (the service decides, as on DELETE).
  "POST /api/hr/documents/:documentId/versions",
  // The owner asks for a document to be replaced or removed (the service decides); the two files behind a request, for whoever may see it.
  "POST /api/hr/documents/:documentId/change-requests/replace",
  "POST /api/hr/documents/:documentId/change-requests/remove",
  "GET /api/hr/approvals/:id/document",
  "GET /api/hr/policies/:policyId/versions/:versionId/download",
  "POST /api/hr/policies/:policyId/acknowledge",
  // Checklist tasks: the assignee or hr:manage (the service decides; skip and edit are hr:manage's and gated).
  "POST /api/hr/checklist-tasks/:taskId/complete",
  "POST /api/hr/checklist-tasks/:taskId/block",
  "POST /api/hr/checklist-tasks/:taskId/reopen",
  // Probation: the manager's own reviews and reports, or hr:view (the service decides).
  "GET /api/hr/probation/my-reviews",
  "GET /api/hr/probation/people/:userId",
  "POST /api/hr/probation/people/:userId/reviews",
  // Exits: the person's own exit, and the current manager's reports.
  "GET /api/hr/exits/me",
  "POST /api/hr/exits/me",
  "POST /api/hr/exits/me/withdraw",
  "GET /api/hr/exits/team",
  "POST /api/hr/exits/:exitId/manager-accept",
  // Programme phase 2: a position answers the people its approval asked or belongs to; requisitions and approval requests are
  // decided by relation (hr-positions-routes.test.ts).
  "GET /api/hr/positions/:id",
  "GET /api/hr/requisitions/access",
  "GET /api/hr/requisitions/options",
  "GET /api/hr/requisitions/people",
  "POST /api/hr/requisitions/path",
  "POST /api/hr/requisitions/draft-description",
  "GET /api/hr/requisitions",
  "POST /api/hr/requisitions",
  "GET /api/hr/requisitions/:id",
  "PUT /api/hr/requisitions/:id",
  "POST /api/hr/requisitions/:id/submit",
  "POST /api/hr/requisitions/:id/withdraw",
  "POST /api/hr/requisitions/:id/cancel",
  "GET /api/hr/approval-requests/inbox",
  "POST /api/hr/approval-requests/:id/decision",
  // Phase 3: by relation to the job, or any active person for referrals (hr-hiring-routes.test.ts).
  "GET /api/hr/hiring/dashboard",
  "GET /api/hr/hiring/jobs",
  "GET /api/hr/hiring/jobs/options",
  "GET /api/hr/hiring/jobs/:id",
  "GET /api/hr/hiring/jobs/:id/board",
  "PUT /api/hr/hiring/jobs/:id",
  "POST /api/hr/hiring/jobs/:id/open",
  "POST /api/hr/hiring/jobs/:id/hold",
  "POST /api/hr/hiring/jobs/:id/resume",
  "POST /api/hr/hiring/jobs/:id/close",
  "GET /api/hr/hiring/applications",
  "POST /api/hr/hiring/applications",
  "POST /api/hr/hiring/applications/read-resume",
  "POST /api/hr/hiring/applications/import",
  "GET /api/hr/hiring/applications/:id",
  "POST /api/hr/hiring/applications/:id/move",
  "POST /api/hr/hiring/applications/:id/reject",
  "POST /api/hr/hiring/applications/:id/withdraw",
  "POST /api/hr/hiring/applications/:id/reopen",
  "POST /api/hr/hiring/applications/:id/notes",
  "POST /api/hr/hiring/applications/:id/email",
  "POST /api/hr/hiring/applications/:id/update-draft",
  "POST /api/hr/hiring/applications/:id/evidence",
  "PUT /api/hr/hiring/applications/:id/details",
  "PUT /api/hr/hiring/applications/:id/resume",
  "GET /api/hr/hiring/applications/:id/resume",
  "GET /api/hr/hiring/referrals",
  "POST /api/hr/hiring/referrals",
  // Phase 5: by relation to the asset, the joiner or the letter, after one read of who the caller is (hr-joining-routes.test.ts).
  "GET /api/hr/assets",
  "POST /api/hr/assets",
  "POST /api/hr/assets/import",
  "GET /api/hr/assets/export.csv",
  "GET /api/hr/assets/holders",
  "GET /api/hr/assets/settings",
  "PUT /api/hr/assets/settings",
  "POST /api/hr/assets/types",
  "PUT /api/hr/assets/types/:id",
  "POST /api/hr/assets/types/:id/archive",
  "GET /api/hr/assets/mine",
  "POST /api/hr/assets/mine/:issueId/confirm",
  "GET /api/hr/assets/people/:userId",
  "GET /api/hr/assets/joiners/:joinerId",
  "GET /api/hr/assets/:id",
  "PUT /api/hr/assets/:id",
  "DELETE /api/hr/assets/:id",
  "POST /api/hr/assets/:id/reserve",
  "POST /api/hr/assets/:id/issue",
  "POST /api/hr/assets/:id/return",
  "POST /api/hr/assets/:id/remind",
  "POST /api/hr/assets/:id/release",
  "POST /api/hr/assets/:id/repair",
  "POST /api/hr/assets/:id/restock",
  "POST /api/hr/assets/:id/lose",
  "POST /api/hr/assets/:id/retire",
  "GET /api/hr/joining/settings",
  "PUT /api/hr/joining/settings",
  "GET /api/hr/joining/numbers",
  "GET /api/hr/joining/questions",
  "POST /api/hr/joining/questions/:id/answer",
  "GET /api/hr/joining/my-joiners",
  "GET /api/hr/joining/my-plan",
  "GET /api/hr/joining/letters/:id",
  "PUT /api/hr/joining/letters/:id",
  "DELETE /api/hr/joining/letters/:id",
  "POST /api/hr/joining/letters/:id/issue",
  "POST /api/hr/joining/letters/:id/revise",
  "GET /api/hr/joining/letters/:id/letter.pdf",
  "GET /api/hr/joining/joiners/:id/portal",
  "POST /api/hr/joining/joiners/:id/link",
  "POST /api/hr/joining/joiners/:id/end-access",
  "POST /api/hr/joining/joiners/:id/send-back",
  "GET /api/hr/joining/:who/:id/plan",
  "PUT /api/hr/joining/:who/:id/plan",
  "GET /api/hr/joining/:who/:id/plan/colleagues",
  "POST /api/hr/joining/:who/:id/plan/goals/:goalId",
  "GET /api/hr/joining/:who/:id/background-check",
  "PUT /api/hr/joining/:who/:id/background-check",
  "POST /api/hr/joining/:who/:id/background-check/report",
  "GET /api/hr/joining/:who/:id/letters",
  "POST /api/hr/joining/:who/:id/letters",
  // Phase 8: by relation to the exit, the person or the review, after one read of who the caller is (hr-exits-pay-routes.test.ts). The
  // gated ones among them (/pay/settings, /pay/export-check) read that too, before their 403.
  "GET /api/hr/exits/work",
  "GET /api/hr/exits/me/leaving",
  "GET /api/hr/exits/:exitId/work",
  "POST /api/hr/exits/:exitId/clearance",
  "PUT /api/hr/exits/:exitId/settlement-paid",
  "POST /api/hr/exits/:exitId/clearance/:area/clear",
  "POST /api/hr/exits/:exitId/clearance/:area/reopen",
  "POST /api/hr/exits/:exitId/clearance/:area/remind",
  "GET /api/hr/exits/:exitId/handover",
  "PUT /api/hr/exits/:exitId/handover",
  "GET /api/hr/exits/:exitId/handover/people",
  "POST /api/hr/exits/:exitId/handover/apply",
  "POST /api/hr/exits/:exitId/handover/draft",
  "GET /api/hr/pay/access",
  "GET /api/hr/pay/me",
  "GET /api/hr/pay/settings",
  "PUT /api/hr/pay/settings",
  "GET /api/hr/pay/export-check",
  "GET /api/hr/pay/people",
  "GET /api/hr/pay/people/:id",
  "POST /api/hr/pay/people/:id/changes",
  "POST /api/hr/pay/people/:id/removals",
  "GET /api/hr/pay/rounds",
  "POST /api/hr/pay/rounds",
  "GET /api/hr/pay/rounds/:id",
  "PUT /api/hr/pay/rounds/:id",
  "POST /api/hr/pay/rounds/:id/ask",
  "POST /api/hr/pay/rounds/:id/cancel",
  "POST /api/hr/pay/rounds/:id/submit",
  "POST /api/hr/pay/rounds/:id/load",
  "POST /api/hr/pay/rounds/:id/lines/bulk",
  "GET /api/hr/pay/rounds/:id/lines",
  "GET /api/hr/pay/rounds/:id/lines.csv",
  "PUT /api/hr/pay/rounds/:id/lines/:lineId",
  "POST /api/hr/pay/rounds/:id/lines/:lineId/refresh",
  // Phase 7: by relation to the case, the report or the claim (hr-support-routes.test.ts).
  "GET /api/hr/help/access",
  "GET /api/hr/help/options",
  "GET /api/hr/help/committee",
  "POST /api/hr/help/ask",
  "POST /api/hr/help/suggest-category",
  "GET /api/hr/help/my-cases",
  "GET /api/hr/help/cases",
  "GET /api/hr/help/numbers",
  "POST /api/hr/help/cases",
  "POST /api/hr/help/cases/:id/replies",
  "GET /api/hr/help/cases/:id",
  "GET /api/hr/help/cases/:id/files/:fileId",
  "PATCH /api/hr/help/cases/:id",
  "POST /api/hr/help/cases/:id/resolve",
  "POST /api/hr/help/cases/:id/close",
  "POST /api/hr/help/cases/:id/reopen",
  "PUT /api/hr/help/cases/:id/rating",
  "POST /api/hr/help/cases/:id/draft-reply",
  "GET /api/hr/private-cases",
  "POST /api/hr/private-cases",
  "POST /api/hr/private-cases/people",
  "POST /api/hr/private-cases/unlock",
  "GET /api/hr/private-cases/:id",
  "GET /api/hr/private-cases/:id/files/:fileId",
  "POST /api/hr/private-cases/:id/replies",
  "POST /api/hr/private-cases/:id/start",
  "POST /api/hr/private-cases/:id/close",
  "POST /api/hr/private-cases/:id/reopen",
  "POST /api/hr/private-cases/:id/let-in",
  "POST /api/hr/private-cases/:id/resend",
  "PUT /api/hr/private-cases/:id/about",
  "PUT /api/hr/private-cases/:id/progress",
  "GET /api/hr/expenses/access",
  "GET /api/hr/expenses/options",
  "GET /api/hr/expenses/batches",
  "GET /api/hr/expenses/numbers",
  "GET /api/hr/expenses",
  "POST /api/hr/expenses",
  "POST /api/hr/expenses/batches",
  "GET /api/hr/expenses/batches/:id.csv",
  "GET /api/hr/expenses/batches/:id",
  "POST /api/hr/expenses/batches/:id/paid",
  "POST /api/hr/expenses/batches/:id/cancel",
  "GET /api/hr/expenses/:id",
  "PUT /api/hr/expenses/:id",
  "DELETE /api/hr/expenses/:id",
  "POST /api/hr/expenses/:id/submit",
  "POST /api/hr/expenses/:id/withdraw",
  "POST /api/hr/expenses/:id/return",
  "POST /api/hr/expenses/:id/read-receipt",
  "POST /api/hr/expenses/:id/path",
  "POST /api/hr/expenses/:id/read-file",
  "POST /api/hr/expenses/read-file",
  "POST /api/hr/expenses/:id/lines/:lineId/receipts",
  "DELETE /api/hr/expenses/:id/receipts/:receiptId",
  "GET /api/hr/expenses/:id/receipts/:receiptId",
  // Programme phase 6: the service decides by relation to the entry (the person, the reviewer) or by key; hr-performance-routes.test.ts
  // and hr-performance.integration.test.ts pin who gets a 404 and who a 403. Its settings are behind hr:config, and are walked here.
  "GET /api/hr/performance/access",
  "GET /api/hr/performance/mine",
  "GET /api/hr/performance/inbox",
  "GET /api/hr/performance/cycles/options",
  "GET /api/hr/performance/team",
  "GET /api/hr/performance/link-options",
  "GET /api/hr/performance/people",
  "GET /api/hr/performance/cycles",
  "POST /api/hr/performance/cycles",
  "POST /api/hr/performance/cycles/preview",
  "GET /api/hr/performance/cycles/:id",
  "GET /api/hr/performance/cycles/:id/calibration",
  "GET /api/hr/performance/cycles/:id/spread",
  "GET /api/hr/performance/cycles/:id/entries",
  "GET /api/hr/performance/cycles/:id/export.csv",
  "DELETE /api/hr/performance/cycles/:id",
  "PUT /api/hr/performance/cycles/:id",
  "PUT /api/hr/performance/cycles/:id/dates",
  "POST /api/hr/performance/cycles/:id/open",
  "POST /api/hr/performance/cycles/:id/people",
  "POST /api/hr/performance/cycles/:id/hand-over",
  "POST /api/hr/performance/cycles/:id/publish",
  "POST /api/hr/performance/cycles/:id/close",
  "POST /api/hr/performance/cycles/:id/remind",
  "POST /api/hr/performance/cycles/:id/calibration/finish",
  "POST /api/hr/performance/cycles/:id/calibration/reopen",
  "GET /api/hr/performance/entries/:id",
  "PUT /api/hr/performance/entries/:id/goals",
  "PUT /api/hr/performance/entries/:id/self",
  "PUT /api/hr/performance/entries/:id/review",
  "POST /api/hr/performance/entries/:id/final-rating",
  "POST /api/hr/performance/entries/:id/ai/goal-wording",
  "POST /api/hr/performance/entries/:id/ai/comment",
  "POST /api/hr/performance/entries/:id/ai/gaps",
  "POST /api/hr/performance/entries/:id/goals/submit",
  "POST /api/hr/performance/entries/:id/goals/withdraw",
  "POST /api/hr/performance/entries/:id/goals/decision",
  "POST /api/hr/performance/entries/:id/goals/changes",
  "POST /api/hr/performance/entries/:id/check-ins",
  "POST /api/hr/performance/entries/:id/self/submit",
  "POST /api/hr/performance/entries/:id/review/submit",
  "POST /api/hr/performance/entries/:id/acknowledge",
  "PUT /api/hr/performance/entries/:id/peers",
  "POST /api/hr/performance/entries/:id/reopen",
  "POST /api/hr/performance/entries/:id/leave-out",
  "POST /api/hr/performance/entries/:id/leave-goals-out",
  "POST /api/hr/performance/entries/:id/withdraw-result",
  "POST /api/hr/performance/entries/:id/goals/changes/:changeId/withdraw",
  "POST /api/hr/performance/entries/:id/goals/changes/:changeId/decision",
  "GET /api/hr/performance/peer-requests/:id",
  "PUT /api/hr/performance/peer-requests/:id",
  "POST /api/hr/performance/peer-requests/:id/submit",
  "POST /api/hr/performance/peer-requests/:id/decline",
  "GET /api/hr/performance/plans",
  "POST /api/hr/performance/plans",
  "GET /api/hr/performance/plans/:id",
  "DELETE /api/hr/performance/plans/:id",
  "PUT /api/hr/performance/plans/:id",
  "POST /api/hr/performance/plans/:id/start",
  "POST /api/hr/performance/plans/:id/extend",
  "POST /api/hr/performance/plans/:id/notes",
  "POST /api/hr/performance/plans/:id/close",
  "POST /api/hr/performance/plans/:id/read",
  // Programme phase 9 D2: one's own cards, one's own scheduled mail, and reports, whose services answer 404 to whoever may not open them.
  "GET /api/hr/insights/me",
  "GET /api/hr/insights/my-team",
  "GET /api/hr/insights/reports",
  "GET /api/hr/insights/reports/:key",
  "GET /api/hr/insights/reports/:key/options",
  "GET /api/hr/insights/reports/:key/csv",
  "GET /api/hr/insights/deliveries",
  "GET /api/hr/insights/deliveries/people",
  "POST /api/hr/insights/deliveries",
  "PUT /api/hr/insights/deliveries/:id",
  "POST /api/hr/insights/deliveries/:id/active",
  "DELETE /api/hr/insights/deliveries/:id",
  "POST /api/hr/insights/ask",
  // Announcements, surveys and training: one's own, and HR's pages, whose services check the keys.
  "GET /api/hr/announcements/mine/media/:fileId",
  "GET /api/hr/announcements/media/:fileId",
  "GET /api/hr/announcements/mention-people",
  "POST /api/hr/announcements/media",
  "GET /api/hr/announcements/mine",
  "POST /api/hr/announcements/mine/:id/read",
  "POST /api/hr/announcements/mine/:id/confirm",
  "GET /api/hr/announcements",
  "GET /api/hr/announcements/options",
  "POST /api/hr/announcements/count",
  "POST /api/hr/announcements/wording",
  "POST /api/hr/announcements",
  "GET /api/hr/announcements/:id",
  "GET /api/hr/announcements/:id/people",
  "PUT /api/hr/announcements/:id",
  "DELETE /api/hr/announcements/:id",
  "POST /api/hr/announcements/:id/publish",
  "POST /api/hr/announcements/:id/withdraw",
  "POST /api/hr/announcements/:id/remind",
  "GET /api/hr/surveys/mine/media/:fileId",
  "GET /api/hr/surveys/media/:fileId",
  "GET /api/hr/surveys/mention-people",
  "POST /api/hr/surveys/media",
  "GET /api/hr/surveys/mine",
  "POST /api/hr/surveys/mine/:id/answers",
  "GET /api/hr/surveys",
  "GET /api/hr/surveys/options",
  "POST /api/hr/surveys/count",
  "POST /api/hr/surveys",
  "GET /api/hr/surveys/:id",
  "GET /api/hr/surveys/:id/results",
  "PUT /api/hr/surveys/:id",
  "DELETE /api/hr/surveys/:id",
  "POST /api/hr/surveys/:id/publish",
  "POST /api/hr/surveys/:id/extend",
  "POST /api/hr/surveys/:id/close",
  "POST /api/hr/surveys/:id/remind",
  "POST /api/hr/surveys/:id/themes",
  "GET /api/hr/training/mine",
  "POST /api/hr/training/mine/:id/certificate",
  "GET /api/hr/training/team",
  "GET /api/hr/training/entries/:id",
  "GET /api/hr/training/certificates/:id",
  "GET /api/hr/training",
  "GET /api/hr/training/options",
  "GET /api/hr/training/records",
  "GET /api/hr/training/records/export",
  "GET /api/hr/training/courses/:id",
  "POST /api/hr/training/courses",
  "POST /api/hr/training/mine/:id/finish",
  "POST /api/hr/training/mine/:id/session",
  "POST /api/hr/training/mine/:id/goal",
  "PUT /api/hr/training/courses/:id",
  "POST /api/hr/training/courses/:id/archive",
  "POST /api/hr/training/courses/:id/sessions",
  "POST /api/hr/training/courses/:id/assign",
  "PUT /api/hr/training/sessions/:id",
  "POST /api/hr/training/sessions/:id/cancel",
  "POST /api/hr/training/rules/:id/end",
  "POST /api/hr/training/records/:id/finish",
  "POST /api/hr/training/records/:id/session",
  "POST /api/hr/training/records/:id/check",
  "POST /api/hr/training/records/:id/take-back",
  // Benefits: one's own. The desk's routes have the hr:benefits gate and are walked below.
  "GET /api/hr/benefits/mine",
  "POST /api/hr/benefits/mine/events",
  "POST /api/hr/benefits/mine/events/:id/withdraw",
  "POST /api/hr/benefits/mine/family",
  "PUT /api/hr/benefits/mine/family/:id",
  "DELETE /api/hr/benefits/mine/family/:id",
  "POST /api/hr/benefits/mine/choices",
  "POST /api/hr/benefits/mine/choices/:id/withdraw",
  "PUT /api/hr/benefits/mine/choices/:id/nominees",
  "GET /api/hr/benefits/files/:id",
  // Learning courses: the same.
  "GET /api/hr/learning/mine/media/:fileId",
  "GET /api/hr/learning/media/:fileId",
  "GET /api/hr/learning/mention-people",
  "POST /api/hr/learning/media",
  "GET /api/hr/learning/mine",
  "GET /api/hr/learning/mine/catalogue",
  "GET /api/hr/learning/mine/courses/:id",
  "POST /api/hr/learning/mine/courses/:id/start",
  "POST /api/hr/learning/mine/courses/:id/check",
  "GET /api/hr/learning/mine/lessons/:id/preview",
  "POST /api/hr/learning/mine/lessons/:id/open",
  "POST /api/hr/learning/mine/lessons/:id/done",
  "POST /api/hr/learning/mine/lessons/:id/position",
  "POST /api/hr/learning/mine/lessons/:id/quiz",
  "POST /api/hr/learning/mine/lessons/:id/launch",
  "GET /api/hr/learning/mine/attempts/:id",
  "PUT /api/hr/learning/mine/attempts/:id/answers",
  "POST /api/hr/learning/mine/attempts/:id/finish",
  "POST /api/hr/learning/mine/suggestions/:id",
  "GET /api/hr/learning/mine/certificates/:id",
  "GET /api/hr/learning/team",
  "POST /api/hr/learning/team/suggestions",
  "GET /api/hr/learning/courses",
  "GET /api/hr/learning/courses/:id",
  "PUT /api/hr/learning/courses/:id",
  "POST /api/hr/learning/courses/:id/publish",
  "PUT /api/hr/learning/courses/:id/order",
  "GET /api/hr/learning/courses/:id/results",
  "POST /api/hr/learning/courses/:id/sections",
  "PUT /api/hr/learning/sections/:id",
  "POST /api/hr/learning/sections/:id/remove",
  "POST /api/hr/learning/sections/:id/lessons",
  "PUT /api/hr/learning/lessons/:id",
  "POST /api/hr/learning/lessons/:id/remove",
  "GET /api/hr/learning/lessons/:id/preview",
  "POST /api/hr/learning/lessons/:id/launch",
  "POST /api/hr/learning/files",
  "GET /api/hr/learning/questions",
  "POST /api/hr/learning/questions",
  "PUT /api/hr/learning/questions/:id",
  "POST /api/hr/learning/questions/:id/archive",
  "GET /api/hr/learning/paths",
  "POST /api/hr/learning/paths",
  "GET /api/hr/learning/paths/:id",
  "PUT /api/hr/learning/paths/:id",
  "POST /api/hr/learning/paths/:id/archive",
  "POST /api/hr/learning/paths/:id/assign",
  "POST /api/hr/learning/path-rules/:id/end",
  "POST /api/hr/learning/enrolments/:id/take-back",
  "GET /api/hr/learning/report",
  "GET /api/hr/learning/report/export",
  "GET /api/hr/learning/attempts/:id",
  "POST /api/hr/learning/attempts/more",
  "GET /api/hr/learning/certificates/:id",
  "GET /api/hr/learning/drafts",
  "GET /api/hr/learning/drafts/:id",
  "POST /api/hr/learning/drafts",
  "POST /api/hr/learning/drafts/:id/apply",
  "POST /api/hr/learning/drafts/:id/discard",
  // Salary and tax: nobody has it by role. The services answer 404 to everybody without the right (hr-salary.integration.test.ts).
  "GET /api/hr/salary/access",
  // Off until a super admin lets people see their own results; the person is always the one signed in.
  "GET /api/hr/salary/me",
  "GET /api/hr/salary/me/:month",
  // Payslips and files (hr-salary-outputs.integration.test.ts).
  "GET /api/hr/salary/files",
  "GET /api/hr/salary/me/payslips",
  "GET /api/hr/salary/me/payslips/:month",
  "GET /api/hr/salary/runs/:id/people/:userId/payslip",
  "GET /api/hr/salary/runs/:id/files",
  "POST /api/hr/salary/runs/:id/files/:kind",
  // Final settlement, statutory bonus and the figures of the company and the year (hr-salary.integration.test.ts, "every route").
  "GET /api/hr/salary/settlements",
  "GET /api/hr/salary/settlements/:id",
  "GET /api/hr/salary/bonus",
  "GET /api/hr/salary/bonus/:id",
  "GET /api/hr/salary/bonus/:id/people",
  "GET /api/hr/salary/year-data",
  "GET /api/hr/salary/year-data/:userId",
  "GET /api/hr/salary/pf-charge",
  "POST /api/hr/salary/settlements",
  "PUT /api/hr/salary/settlements/:id/decisions",
  "POST /api/hr/salary/settlements/:id/paid",
  "POST /api/hr/salary/bonus",
  "PUT /api/hr/salary/bonus/:id/decisions",
  "POST /api/hr/salary/bonus/:id/calculate",
  "POST /api/hr/salary/bonus/:id/send",
  "POST /api/hr/salary/bonus/:id/approve",
  "POST /api/hr/salary/bonus/:id/send-back",
  "POST /api/hr/salary/bonus/:id/discard",
  // Tax through the year. Under /me the person is always the one signed in; the desk needs the right to check proofs (hr-salary-tax.integration.test.ts).
  "GET /api/hr/salary/me/tax",
  "GET /api/hr/salary/me/tax/compare",
  "GET /api/hr/salary/me/tax/proofs/:proofId",
  "PUT /api/hr/salary/me/tax/choice",
  "PUT /api/hr/salary/me/tax/declaration",
  "POST /api/hr/salary/me/tax/proofs",
  "POST /api/hr/salary/me/tax/proofs/:id/remove",
  "GET /api/hr/salary/declarations",
  "GET /api/hr/salary/declarations/:id",
  "GET /api/hr/salary/declarations/:id/proofs/:proofId",
  "POST /api/hr/salary/declarations/open",
  "POST /api/hr/salary/declarations/:id/decide",
  "GET /api/hr/salary/setup",
  "GET /api/hr/salary/setup/access",
  "GET /api/hr/salary/setup/access/people",
  "GET /api/hr/salary/setup/people",
  "GET /api/hr/salary/setup/sites",
  "GET /api/hr/salary/pay-lines",
  "GET /api/hr/salary/people",
  "GET /api/hr/salary/rules",
  "GET /api/hr/salary/corrections",
  "GET /api/hr/salary/runs",
  "GET /api/hr/salary/runs/:id",
  "GET /api/hr/salary/runs/:id/people",
  "GET /api/hr/salary/runs/:id/people/:userId",
  "GET /api/hr/salary/loans",
  "GET /api/hr/salary/recoveries",
  "GET /api/hr/salary/one-offs",
  "PUT /api/hr/salary/setup/access",
  "POST /api/hr/salary/setup/entries",
  "POST /api/hr/salary/setup/entries/decide",
  "POST /api/hr/salary/setup/entries/:id/withdraw",
  "POST /api/hr/salary/corrections/check",
  "POST /api/hr/salary/corrections/:id/decide",
  "POST /api/hr/salary/corrections/:id/reopen",
  "POST /api/hr/salary/corrections/:id/returned",
  "POST /api/hr/salary/runs",
  "POST /api/hr/salary/runs/:id/calculate",
  "POST /api/hr/salary/runs/:id/send",
  "POST /api/hr/salary/runs/:id/approve",
  "POST /api/hr/salary/runs/:id/send-back",
  "POST /api/hr/salary/runs/:id/mark-paid",
  "POST /api/hr/salary/runs/:id/discard",
  "POST /api/hr/salary/runs/:id/compare",
  "POST /api/hr/salary/runs/:id/leave-out",
  "POST /api/hr/salary/runs/:id/people/:userId/note",
  "POST /api/hr/salary/loans",
  "PUT /api/hr/salary/loans/:id",
  "POST /api/hr/salary/loans/:id/close",
  "POST /api/hr/salary/recoveries",
  "PUT /api/hr/salary/recoveries/:id",
  "POST /api/hr/salary/recoveries/:id/close",
  "POST /api/hr/salary/one-offs",
  "PUT /api/hr/salary/one-offs/:id",
  "POST /api/hr/salary/one-offs/:id/close",
  // Part F item 7: the service decides by the right to the job, the application or the offer (hr-connectors.test.ts).
  "GET /api/hr/services/postings/of/:id",
  "POST /api/hr/services/postings/of/:id",
  "POST /api/hr/services/postings/:id/again",
  "POST /api/hr/services/postings/:id/changes",
  "POST /api/hr/services/postings/:id/close",
  "POST /api/hr/services/postings/:id/cancel",
  "POST /api/hr/services/postings/:id/refresh",
  "POST /api/hr/services/postings/:id/declined",
  "POST /api/hr/services/postings/:id/withdrawn",
  "GET /api/hr/services/checks/of/:id",
  "POST /api/hr/services/checks/of/:id",
  "POST /api/hr/services/checks/:id/again",
  "POST /api/hr/services/checks/:id/changes",
  "POST /api/hr/services/checks/:id/close",
  "POST /api/hr/services/checks/:id/cancel",
  "POST /api/hr/services/checks/:id/refresh",
  "POST /api/hr/services/checks/:id/declined",
  "POST /api/hr/services/checks/:id/withdrawn",
  "POST /api/hr/services/checks/:id/file",
  "GET /api/hr/services/checks/:id/file",
  "GET /api/hr/services/signatures/of/:id",
  "POST /api/hr/services/signatures/of/:id",
  "POST /api/hr/services/signatures/:id/again",
  "POST /api/hr/services/signatures/:id/changes",
  "POST /api/hr/services/signatures/:id/close",
  "POST /api/hr/services/signatures/:id/cancel",
  "POST /api/hr/services/signatures/:id/refresh",
  "POST /api/hr/services/signatures/:id/declined",
  "POST /api/hr/services/signatures/:id/withdrawn",
  "POST /api/hr/services/signatures/:id/file",
  "GET /api/hr/services/signatures/:id/file",
  "POST /api/hr/services/checks/:id/finish",
  // The caller's own data.
  "GET /api/hr/exports/me",
  "GET /api/hr/profile/me/documents",
  "POST /api/hr/profile/me/documents",
  "GET /api/hr/profile/me/policies",
  "GET /api/hr/profile/me/checklist-tasks",
  "GET /api/hr/profile/me/checklists",
  "GET /api/hr/profile/me/payroll",
  "GET /api/hr/profile/me",
  "PATCH /api/hr/profile/me",
  "POST /api/hr/profile/me/reveal",
  "POST /api/hr/profile/me/requests",
  "GET /api/hr/profile/me/requests"
];

describe("plan 8 R5: 403 versus 404 on every permission-gated /api/hr route", () => {
  it("every permission-gated /api/hr route answers an ADMIN without hr:* with the same status and code for a real id and an unknown id: the gate's 403, before any read", async () => {
    const routes = await mountedHrRoutes();
    const keys = routes.map((r) => `${r.method.toUpperCase()} ${r.path}`);
    // The skip list stays honest: every skipped route is still mounted.
    for (const skipped of SIGNED_IN_ROUTES) expect(keys, `skipped but not mounted: ${skipped}`).toContain(skipped);
    as("ADMIN", ADMIN);
    const misses: string[] = [];
    let walked = 0;
    for (const route of routes) {
      const key = `${route.method.toUpperCase()} ${route.path}`;
      if (SIGNED_IN_ROUTES.includes(key)) continue;
      walked += 1;
      prismaReads.length = 0;
      const call = (which: "real" | "unknown") => {
        const pending = request(app())[route.method](withIds(route.path, which));
        return route.method === "get" ? pending : pending.send({});
      };
      const real = await call("real");
      const unknown = await call("unknown");
      const same = real.status === unknown.status && real.body?.code === unknown.body?.code;
      const cached = real.headers["cache-control"] !== "no-store" || unknown.headers["cache-control"] !== "no-store";
      // A route gate's own 403, not a service's: requireHrAccess / requireAnyHrAccess ("Forbidden", no code), or the payroll
      // files' payrollGate (hr-payroll-export.controller.ts: a route gate with its own code, before any read).
      const gate =
        real.status === 403 &&
        ((real.body?.message === "Forbidden" && real.body?.code === undefined) || (route.path.startsWith("/api/hr/payroll/") && real.body?.code === "HR_PAYROLL_FORBIDDEN"));
      if (!same || !gate || prismaReads.length > 0 || cached) {
        misses.push(`${key}: real ${real.status} ${real.body?.code ?? ""} / unknown ${unknown.status} ${unknown.body?.code ?? ""} / reads ${prismaReads.join(",")}${cached ? " / cacheable" : ""}`);
      }
    }
    expect(misses).toEqual([]);
    expect(walked).toBeGreaterThan(60);
  });
});

describe("plan 8 R6: Cache-Control: no-store on every /api/hr response", () => {
  it("every /api/hr response carries Cache-Control: no-store, including an unauthenticated 401 and an unknown-route 404", async () => {
    signedIn = false;
    for (const [method, route] of [
      ["get", "/api/hr/status"],
      ["get", "/api/hr/settings"],
      ["get", "/api/hr/exits/me"],
      ["get", "/api/hr/no-such-route"]
    ] as const) {
      const res = await request(app())[method](route);
      expect(res.status, route).toBe(401);
      expect(res.headers["cache-control"], route).toBe("no-store");
      expect(res.headers.pragma, route).toBe("no-cache");
    }
    signedIn = true;
    for (const route of ["/api/hr/no-such-route", "/api/hr/people/x/no-such-route", "/api/hr/payroll/2026-11/nope"]) {
      const res = await request(app()).get(route);
      expect(res.status, route).toBe(404);
      expect(res.headers["cache-control"], route).toBe("no-store");
    }
    // /status answers 200, also no-store now.
    expect((await request(app()).get("/api/hr/status")).headers["cache-control"]).toBe("no-store");
  });
});

/**
 * Correction round, 26 Dec 2026: module settings are a super admin's, the daily HR work with hr:config stays HR's. EVERY mutating
 * route is walked and the list below is exact, so a settings write that loses its gate fails here, and so does an operational
 * route that gains it.
 */
const SETTINGS_WRITES: readonly string[] = [
  "PUT /api/hr/settings",
  "PUT /api/hr/number-series/:scope",
  "PUT /api/hr/approval-chains/:kind",
  "POST /api/hr/approval-chains/:kind/test",
  "PUT /api/hr/hiring/settings",
  "PUT /api/hr/hiring/interview-offer-settings",
  "PUT /api/hr/joining/settings",
  "PUT /api/hr/performance/settings",
  "PUT /api/hr/help/settings",
  "POST /api/hr/help/committee",
  "PUT /api/hr/help/committee/settings",
  "PATCH /api/hr/help/committee/:memberId",
  "DELETE /api/hr/help/committee/:memberId",
  "PUT /api/hr/assets/settings",
  "POST /api/hr/assets/types",
  "PUT /api/hr/assets/types/:id",
  "POST /api/hr/assets/types/:id/archive",
  "PUT /api/hr/expenses/settings",
  "PUT /api/hr/exits/settings",
  "PUT /api/hr/pay/settings",
  "PUT /api/hr/announcements/settings",
  "PUT /api/hr/surveys/settings",
  "PUT /api/hr/training/settings",
  "PUT /api/hr/benefits/settings",
  "PUT /api/hr/learning/settings",
  "PUT /api/hr/services/setup/:kind",
  "POST /api/hr/services/setup/:kind/test",
  "POST /api/hr/services/setup/:kind/new-secret",
  "POST /api/hr/services/setup/:kind/disconnect"
];

/** Of those, a super admin's only: who may read private reports, and the keys of outside services. */
const SUPER_ADMIN_WRITES: ReadonlySet<string> = new Set([
  "POST /api/hr/help/committee",
  "PATCH /api/hr/help/committee/:memberId",
  "DELETE /api/hr/help/committee/:memberId",
  "PUT /api/hr/services/setup/:kind",
  "POST /api/hr/services/setup/:kind/test",
  "POST /api/hr/services/setup/:kind/new-secret",
  "POST /api/hr/services/setup/:kind/disconnect"
]);

/** HR's own work that needs hr:config, and must keep working without a super admin. (That settings stay readable: each module's own routes test.) */
const OPERATIONAL_CONFIG: readonly string[] = [
  "POST /api/hr/documents/types",
  "PATCH /api/hr/documents/types/:typeId",
  "POST /api/hr/documents/types/:typeId/archive",
  "POST /api/hr/policies",
  "PATCH /api/hr/policies/:policyId",
  "POST /api/hr/policies/:policyId/archive",
  "POST /api/hr/policies/:policyId/versions",
  "POST /api/hr/privacy-notice/versions",
  "POST /api/hr/checklist-templates",
  "GET /api/hr/access-report",
  "GET /api/hr/retention/cases",
  "POST /api/hr/retention/cases/:caseId/hold",
  "PUT /api/hr/headcount-plan",
  "POST /api/hr/hiring/candidates/:id/merge",
  "POST /api/hr/hiring/candidates/:id/erase",
  "GET /api/hr/hiring/candidates/:id/export",
  "POST /api/hr/hiring/interviews/:id/scorecard/reopen",
  "POST /api/hr/approval-requests/:id/reassign"
];

describe("module settings are changed by a super admin or an HR Admin", () => {
  beforeEach(() => {
    callerIsPerson = true;
  });
  const call = (key: string) => {
    const [method, route] = key.split(" ");
    const pending = request(app())[method.toLowerCase() as Method](withIds(route, "real"));
    return method === "GET" ? pending : pending.send({});
  };
  const refusedByGate = (res: { status: number; body?: { message?: string; code?: string } }) =>
    res.status === 403 && (res.body?.code === "HR_SETTINGS_ROLE" || res.body?.code === "SETTING_SUPER_ADMIN_ONLY" || (res.body?.message === "Forbidden" && res.body?.code === undefined));

  it("somebody with every key who acts as HR is refused on exactly these routes, with the reason, before any read", async () => {
    const routes = (await mountedHrRoutes(true)).filter((r) => r.method !== "get").map((r) => `${r.method.toUpperCase()} ${r.path}`);
    as("HR", HR_ADMIN);
    const refused: string[] = [];
    for (const key of routes) {
      prismaReads.length = 0;
      const res = await call(key);
      if (res.body?.code !== "HR_SETTINGS_ROLE") continue;
      expect([key, res.status, res.body.message, prismaReads]).toEqual([key, 403, "Only a super admin or an HR Admin can change HR settings.", []]);
      refused.push(key);
    }
    expect(refused.sort()).toEqual([...SETTINGS_WRITES].sort());
    // A settings save that a later module adds may not forget the gate.
    expect(routes.filter((key) => key.endsWith("settings") && !SETTINGS_WRITES.includes(key))).toEqual([]);
  }, 60_000);

  it.each(SETTINGS_WRITES)("%s lets a super admin past the gate, an HR Admin where it is not the committee, and nobody who works in another role", async (key) => {
    // The same person, switched into another role: the active role decides, whatever keys that role was given.
    for (const role of ["HR", "ADMIN", "MANAGER", "EMPLOYEE"]) {
      as(role, SUPER_ADMIN);
      expect((await call(key)).body.code, role).toBe("HR_SETTINGS_ROLE");
    }
    as("HR_ADMIN", HR_ADMIN);
    if (SUPER_ADMIN_WRITES.has(key)) expect((await call(key)).body.code).toBe("SETTING_SUPER_ADMIN_ONLY");
    else expect(refusedByGate(await call(key))).toBe(false);
    as("SUPER_ADMIN", SUPER_ADMIN.filter((k) => k !== "hr:config"));
    expect(refusedByGate(await call(key))).toBe(true);
    as("SUPER_ADMIN", SUPER_ADMIN);
    expect(refusedByGate(await call(key))).toBe(false);
  });

  it.each(OPERATIONAL_CONFIG)("%s stays open to HR_ADMIN, and still needs hr:config", async (key) => {
    as("HR_ADMIN", HR_ADMIN.filter((k) => k !== "hr:config"));
    expect(refusedByGate(await call(key))).toBe(true);
    as("HR_ADMIN", HR_ADMIN);
    expect(refusedByGate(await call(key))).toBe(false);
  });
});
