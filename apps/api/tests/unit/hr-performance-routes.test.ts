/**
 * Programme phase 6: which performance route calls what, the settings' key, the people-only rule, ids, the size of a draft, the shape
 * of a 422, and the limiters. The services are mocked (who may do what is in hr-performance-rules.test.ts and
 * hr-performance.integration.test.ts); the real hrmsRouter mounts everything.
 */
import { hrPerfReviewSaveSchema } from "@timesheet/shared";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({ signedIn: true, id: "u-1", role: "EMPLOYEE", permissions: [] as string[], human: true }));
vi.mock("../../src/middleware/auth.js", async (importOriginal) => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!who.signedIn) return next(new Err(401, "Unauthorized"));
      req.user = { id: who.id, name: "U", email: "u@x.io", role: who.role, permissions: who.permissions } as never;
      next();
    }
  };
});
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { count: async () => (who.human ? 1 : 0) } } }));

const recorded = vi.hoisted(() => [] as string[]);
vi.mock("../../src/services/api-telemetry.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  telemetryEnabled: () => true,
  enqueueApiRequestSample: (_org: string, _client: unknown, sample: { apiPath: string }) => {
    recorded.push(sample.apiPath);
  }
}));

const called = vi.hoisted(() => [] as Array<[string, unknown[]]>);
const failing = vi.hoisted(() => ({ with: null as Error | null }));
const stubs = vi.hoisted(
  () =>
    (...names: string[]) =>
      Object.fromEntries(
        names.map((n) => [
          n,
          async (...args: unknown[]) => {
            called.push([n, args.slice(1)]);
            if (failing.with) throw failing.with;
            return { ok: n };
          }
        ])
      )
);
const AT = "../../src/services/hr-performance";
vi.mock("../../src/services/hr-performance/assist.service.js", () => stubs("checkPerfReview", "draftPerfReviewComment", "wordPerfGoal"));
vi.mock("../../src/services/hr-performance/calibration.service.js", () => ({
  ...stubs("changePerfFinalRating", "finishPerfCalibration", "getPerfCalibration", "getPerfSpread", "reopenPerfCalibration"),
  exportPerfCycle: async (...args: unknown[]) => (called.push(["exportPerfCycle", args.slice(1)]), { bytes: Buffer.from("a,b"), fileName: "Größe H1.csv" })
}));
vi.mock("../../src/services/hr-performance/cycles.service.js", () =>
  stubs("addPerfPeople", "changePerfCycleDates", "closePerfCycle", "createPerfCycle", "getPerfCycle", "getPerfCycleOptions", "handOverPerfEntries", "listPerfCycles", "openPerfCycle", "previewPerfCycle", "publishPerfCycle", "removePerfCycle", "savePerfCycle")
);
vi.mock("../../src/services/hr-performance/entry-view.js", () => stubs("getPerfEntry", "perfEntryFor"));
vi.mock("../../src/services/hr-performance/goals.service.js", () =>
  stubs("addPerfCheckIn", "decidePerfGoalChange", "decidePerfGoals", "getPerfLinkOptions", "proposePerfGoalChange", "savePerfGoals", "submitPerfGoals", "withdrawPerfGoalChange", "withdrawPerfGoals")
);
vi.mock("../../src/services/hr-performance/lists.js", async (importOriginal) => ({ ...(await importOriginal<object>()), ...stubs("getPerfCycleEntries", "getPerfTeam") }));
vi.mock("../../src/services/hr-performance/mine.service.js", () => stubs("getPerfAccess", "getPerfInbox", "getPerfMine", "searchPerfPeople"));
vi.mock("../../src/services/hr-performance/peers.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), ...stubs("askPerfPeers", "declinePerfPeer", "getPerfPeerRequest", "savePerfPeer", "submitPerfPeer") }));
vi.mock("../../src/services/hr-performance/plans.service.js", () => stubs("closePerfPlan", "createPerfPlan", "extendPerfPlan", "getPerfPlan", "listPerfPlans", "notePerfPlan", "readPerfPlan", "removePerfPlan", "savePerfPlan", "startPerfPlan"));
vi.mock("../../src/services/hr-performance/reminders.js", () => stubs("remindPerfStep"));
vi.mock("../../src/services/hr-performance/reviews.service.js", () => stubs("acknowledgePerfResult", "leaveOutPerfEntry", "leaveOutPerfGoals", "reopenPerfPart", "savePerfReview", "savePerfSelf", "submitPerfReview", "submitPerfSelf", "withdrawPerfResult"));
vi.mock("../../src/services/hr-performance/settings.js", async (importOriginal) => {
  const real = await importOriginal<object>();
  return { ...real, ...stubs("saveHrPerfSettings"), getHrPerfSettingsView: async () => (called.push(["getHrPerfSettingsView", []]), {}) };
});

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { perfIncomplete } = await import(`${AT}/core.js`);
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put" | "delete";
const E = "/entries/e-1";
const C = "/cycles/c-1";
/** Signed in is enough for the router; the services decide by relation or key. An action on an entry answers with the entry. */
const OPEN: Array<[Method, string, ...string[]]> = [
  ["get", "/access", "getPerfAccess"],
  ["get", "/mine", "getPerfMine"],
  ["get", "/inbox", "getPerfInbox"],
  ["get", "/team", "getPerfTeam"],
  ["get", "/link-options?q=in", "getPerfLinkOptions"],
  ["get", "/people?q=as", "searchPerfPeople"],
  ["get", "/cycles/options", "getPerfCycleOptions"],
  ["get", "/cycles", "listPerfCycles"],
  ["post", "/cycles", "createPerfCycle"],
  ["post", "/cycles/preview", "previewPerfCycle"],
  ["get", C, "getPerfCycle"],
  ["put", C, "savePerfCycle"],
  ["put", `${C}/dates`, "changePerfCycleDates"],
  ["get", `${C}/entries`, "getPerfCycleEntries"],
  ["get", `${C}/spread`, "getPerfSpread"],
  ["get", `${C}/calibration`, "getPerfCalibration"],
  ...(["open:openPerfCycle", "people:addPerfPeople", "hand-over:handOverPerfEntries", "publish:publishPerfCycle", "close:closePerfCycle", "remind:remindPerfStep", "calibration/finish:finishPerfCalibration", "calibration/reopen:reopenPerfCalibration"].map((r) => ["post", `${C}/${r.split(":")[0]}`, r.split(":")[1]]) as Array<[Method, string, string]>),
  ["get", E, "getPerfEntry"],
  ["put", `${E}/goals`, "savePerfGoals"],
  ["put", `${E}/self`, "savePerfSelf"],
  ["put", `${E}/review`, "savePerfReview"],
  ["put", `${E}/peers`, "askPerfPeers", "getPerfEntry"],
  ...([
    "goals/submit:submitPerfGoals",
    "goals/withdraw:withdrawPerfGoals",
    "goals/decision:decidePerfGoals",
    "goals/changes:proposePerfGoalChange",
    "goals/changes/g-1/withdraw:withdrawPerfGoalChange",
    "goals/changes/g-1/decision:decidePerfGoalChange",
    "check-ins:addPerfCheckIn",
    "self/submit:submitPerfSelf",
    "review/submit:submitPerfReview",
    "acknowledge:acknowledgePerfResult",
    "reopen:reopenPerfPart",
    "leave-out:leaveOutPerfEntry",
    "leave-goals-out:leaveOutPerfGoals",
    "withdraw-result:withdrawPerfResult"
  ].map((r) => ["post", `${E}/${r.split(":")[0]}`, r.split(":")[1], "getPerfEntry"]) as Array<[Method, string, string, string]>),
  ["post", `${E}/final-rating`, "changePerfFinalRating"],
  ["post", `${E}/ai/goal-wording`, "wordPerfGoal"],
  ["post", `${E}/ai/comment`, "draftPerfReviewComment"],
  ["post", `${E}/ai/gaps`, "checkPerfReview"],
  ["get", "/peer-requests/r-1", "getPerfPeerRequest"],
  ["put", "/peer-requests/r-1", "savePerfPeer"],
  ["post", "/peer-requests/r-1/submit", "submitPerfPeer"],
  ["post", "/peer-requests/r-1/decline", "declinePerfPeer"],
  ["get", "/plans", "listPerfPlans"],
  ["post", "/plans", "createPerfPlan"],
  ["get", "/plans/p-1", "getPerfPlan"],
  ["put", "/plans/p-1", "savePerfPlan"],
  ...(["start:startPerfPlan", "extend:extendPerfPlan", "notes:notePerfPlan", "close:closePerfPlan", "read:readPerfPlan"].map((r) => ["post", `/plans/p-1/${r.split(":")[0]}`, r.split(":")[1]]) as Array<[Method, string, string]>)
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring", "users:manage"];
const at = (path: string) => `/api/hr/performance${path}`;
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(at(path)) : request(app)[method](at(path)).send(body));
const names = () => called.map(([name]) => name);
let person = 0;

beforeEach(() => {
  // A fresh person per test, so no test spends another's allowance.
  person += 1;
  Object.assign(who, { signedIn: true, id: `3f1c2b3a-1111-4222-8333-${String(person).padStart(12, "0")}`, role: "EMPLOYEE", permissions: [], human: true });
  failing.with = null;
  called.length = 0;
});

describe("the gates", () => {
  it.each([["get", "getHrPerfSettingsView"], ["put", "saveHrPerfSettings"]] as Array<[Method, string]>)("%s /settings needs hr:config, a person, and a super admin or HR Admin to write", async (method, service) => {
    who.permissions = KEYS.filter((k) => k !== "hr:config");
    expect((await send(method, "/settings")).status).toBe(403);
    Object.assign(who, { permissions: ["hr:config"], human: false });
    expect((await send(method, "/settings")).status).toBe(403);
    expect(called).toEqual([]);
    Object.assign(who, { human: true, role: "HR" });
    if (method === "put") {
      expect((await send(method, "/settings")).body.code).toBe("HR_SETTINGS_ROLE");
      expect(called).toEqual([]);
      who.role = "HR_ADMIN";
    }
    expect([(await send(method, "/settings")).status, names()]).toEqual([200, [service]]);
  });

  it.each(OPEN)("%s %s: signed in, never an agent account, never cached", async (method, path, ...services) => {
    Object.assign(who, { human: false, permissions: KEYS });
    expect([(await send(method, path)).status, called.length]).toEqual([403, 0]);
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    Object.assign(who, { signedIn: true, human: true, permissions: [] });
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([200, "no-store", services]);
  });
});

describe("answers", () => {
  it("a malformed id is the 404 of an unknown one of its kind", async () => {
    for (const [path, code] of [["/cycles/c%201", "HR_PERF_CYCLE_NOT_FOUND"], ["/entries/e%201", "HR_PERF_ENTRY_NOT_FOUND"], ["/peer-requests/r%201", "HR_PERF_REQUEST_NOT_FOUND"], ["/plans/p%201", "HR_PERF_PLAN_NOT_FOUND"]]) {
      const res = await send("get", path);
      expect([res.status, res.body.code], path).toEqual([404, code]);
    }
    expect((await send("post", `${E}/goals/changes/g%201/decision`)).status).toBe(404);
    expect(called).toEqual([]);
  });

  it("what is missing comes beside the message, with its place in the form", async () => {
    const problems = [{ path: "goals.g1.rating", message: "Rate it." }];
    failing.with = perfIncomplete(problems);
    const res = await send("post", `${E}/review/submit`, { version: 1 });
    expect([res.status, res.body]).toEqual([422, { message: expect.any(String), code: "HR_PERF_INCOMPLETE", problems }]);
  });

  it("the longest review the contract allows is saved, in a script of three bytes a letter; more is refused before the service sees it", async () => {
    const long = (n: number) => "\u6f22".repeat(n);
    const id = (kind: string, i: number) => `${kind}${i}`.padEnd(40, "x");
    const content = {
      goals: Array.from({ length: 12 }, (_, i) => ({ goalId: id("g", i), rating: 5, comment: long(2000) })),
      competencies: Array.from({ length: 15 }, (_, i) => ({ competencyId: id("c", i), rating: 5 })),
      strengths: long(4000),
      improvements: long(4000),
      development: long(4000),
      promotion: { suggested: true, note: long(1000) }
    };
    const body = hrPerfReviewSaveSchema.parse({ version: 1, content });
    expect([(await send("put", `${E}/review`, body)).status, names()]).toEqual([200, ["savePerfReview"]]);
    called.length = 0;
    const res = await send("put", `${E}/self`, { text: "x".repeat(170_000) });
    expect([res.status, res.body.code, called.length]).toEqual([413, "HR_PERF_INVALID", 0]);
  });

  it("deleting takes the version it was seen with", async () => {
    for (const [path, service] of [[C, "removePerfCycle"], ["/plans/p-1", "removePerfPlan"]]) {
      called.length = 0;
      for (const bad of ["", "?version=", "?version=1x", "?version=1&version=2"]) expect((await send("delete", `${path}${bad}`)).body.code, bad).toBe("HR_PERF_CHANGED");
      expect(called).toEqual([]);
      expect((await send("delete", `${path}?version=3`)).status).toBe(204);
      expect(called).toEqual([[service, [path.split("/")[2], 3]]]);
    }
  });

  it("the CSV is a download that nothing may guess about, and a HEAD makes none", async () => {
    const res = await request(app).get(at(`${C}/export.csv?kind=ratings`));
    expect([res.status, res.headers["x-content-type-options"], res.headers["cache-control"]]).toEqual([200, "nosniff", "no-store"]);
    expect([res.headers["content-type"], res.headers["content-disposition"]]).toEqual([expect.stringMatching(/^text\/csv/), expect.stringMatching(/^attachment/)]);
    expect(called).toEqual([["exportPerfCycle", ["c-1", "ratings"]]]);
    expect((await request(app).head(at(`${C}/export.csv`))).status).toBe(405);
    expect(called).toHaveLength(1);
  });

  it("a stray query on a read is refused", async () => {
    expect((await send("get", `${E}?as=HR`)).status).toBe(422);
    expect(called).toEqual([]);
  });
});

describe("request telemetry, which admins read (D13)", () => {
  it("never records a feedback request; a page of the same module is recorded", async () => {
    const { recordApiRequest } = await import("../../src/middleware/request-telemetry.js");
    const { tenantContext } = await import("../../src/config/tenant-context.js");
    const watched = express();
    watched.use((_req, _res, next) => tenantContext.run({ orgId: "org-1", client: {} } as never, next));
    watched.use(recordApiRequest);
    watched.use((_req, res) => {
      res.json({});
    });
    for (const path of ["/peer-requests/r-1", "/peer-requests/r-1/submit", "//Peer-Requests/r-1/decline"]) await request(watched).post(at(path));
    expect(recorded).toEqual([]);
    await request(watched).get(at("/mine"));
    expect(recorded).toEqual([at("/mine")]);
  });
});

describe("the limiters", () => {
  it("each kind of work has its own allowance, with its own words", async () => {
    const until429 = async (method: Method, path: string) => {
      for (let i = 1; i <= 80; i += 1) {
        const res = await send(method, path);
        if (res.status === 429) return [i - 1, res.body.code];
      }
      return null;
    };
    expect(await until429("put", `${E}/self`)).toEqual([60, "HR_PERF_RATE_LIMITED"]);
    expect(await until429("get", `${C}/export.csv?kind=progress`)).toEqual([10, "HR_PERF_RATE_LIMITED"]);
    for (const path of ["goal-wording", "comment", "gaps"]) expect((await until429("post", `${E}/ai/${path}`))?.[1], path).toBe("HR_PERF_RATE_LIMITED");
    // Submitting is still possible after an hour of typing.
    expect((await send("post", `${E}/self/submit`)).status).toBe(200);
  });
});
