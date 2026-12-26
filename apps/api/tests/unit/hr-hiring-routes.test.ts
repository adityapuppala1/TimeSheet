/**
 * Programme phase 3: which hiring route needs what, the people-only rule, ids, multipart bodies, HEAD and the limiters. The services
 * are mocked (their own access rules are in hr-hiring-applications.test.ts); the real hrmsRouter mounts everything.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_RESUME_MAX_BYTES } from "@timesheet/shared";
import { pdfFile } from "../helpers/hr-resume-files.js";

const who = vi.hoisted(() => ({ signedIn: true, id: "u-1", role: "RECRUITER", permissions: [] as string[], human: true, hiring: true }));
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
const reads = vi.hoisted(() => [] as unknown[]);
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { count: async (args: { where: object }) => (reads.push(args.where), who.human ? 1 : 0) } } }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    assertHrmsModuleEnabled: async () => {
      if (!who.hiring) throw new Err(403, "Off", { code: "HRMS_MODULE_OFF" });
    }
  };
});
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => undefined }));

const called = vi.hoisted(() => [] as Array<[string, unknown[]]>);
const stubs = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((n) => [n, async (...args: unknown[]) => (called.push([n, args.slice(1)]), { ok: n })])));
const FILE = vi.hoisted(() => ({ bytes: Buffer.from("%PDF-x"), mime: "application/pdf", fileName: "Résumé P.pdf" }));
vi.mock("../../src/services/hr-hiring/jobs.service.js", () => ({ ...stubs("createHrJob", "getHrJob", "getHrJobOptions", "listHrJobs", "updateHrJob"), openableHrRequisitions: () => ({}), HR_JOB_ACTIONS: stubs("open", "hold", "resume", "close") }));
vi.mock("../../src/services/hr-hiring/lists.js", () => stubs("getHrBoard", "getHrHiringDashboard", "listHrApplications"));
vi.mock("../../src/services/hr-hiring/settings.js", () => stubs("getHrHiringSettingsView", "saveHrHiringSettings"));
vi.mock("../../src/services/hr-hiring/additions.js", () => stubs("addHrCandidate", "getHrReferrals", "importHrCandidates", "referHrCandidate"));
vi.mock("../../src/services/hr-hiring/candidates.service.js", () => stubs("eraseHrCandidate", "exportHrCandidate", "mergeHrCandidates"));
vi.mock("../../src/services/hr-hiring/access.js", async (importOriginal) => ({ ...(await importOriginal<object>()), ...stubs("loadHrJobFor") }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ fillHrResume: async () => (called.push(["fillHrResume", []]), { ok: "fillHrResume" }) }));
vi.mock("../../src/services/hr-hiring/applications.service.js", () => ({
  ...stubs("draftHrApplicantUpdate", "emailHrApplicant", "getHrApplication", "moveHrApplication", "noteHrApplication", "readHrApplicantEvidence", "rejectHrApplication", "reopenHrApplication", "replaceHrResume", "updateHrCandidateDetails", "withdrawHrApplication"),
  downloadHrResume: async () => (called.push(["downloadHrResume", []]), { ...FILE, bytes: Buffer.from(FILE.bytes) })
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express();
app.use(express.json());
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put";
const GATED: [Method, string, string, string, number][] = [
  ["get", "/settings", "hr:config", "getHrHiringSettingsView", 200],
  ["put", "/settings", "hr:config", "saveHrHiringSettings", 200],
  ["post", "/jobs", "hr:hiring", "createHrJob", 200],
  ["post", "/candidates/c-1/merge", "hr:config", "mergeHrCandidates", 204],
  ["post", "/candidates/c-1/erase", "hr:config", "eraseHrCandidate", 204],
  ["get", "/candidates/c-1/export", "hr:config", "exportHrCandidate", 200]
];
/** The service decides by relation to the job. */
const OPEN: [Method, string, string][] = [
  ["get", "/dashboard", "getHrHiringDashboard"],
  ["get", "/jobs", "listHrJobs"],
  ["get", "/jobs/options", "getHrJobOptions"],
  ["get", "/jobs/j-1", "getHrJob"],
  ["get", "/jobs/j-1/board", "getHrBoard"],
  ["put", "/jobs/j-1", "updateHrJob"],
  ["post", "/jobs/j-1/open", "open"],
  ["post", "/jobs/j-1/hold", "hold"],
  ["post", "/jobs/j-1/resume", "resume"],
  ["post", "/jobs/j-1/close", "close"],
  ["get", "/applications", "listHrApplications"],
  ["get", "/applications/a-1", "getHrApplication"],
  ["post", "/applications/import", "importHrCandidates"],
  ["post", "/applications/a-1/move", "moveHrApplication"],
  ["post", "/applications/a-1/reject", "rejectHrApplication"],
  ["post", "/applications/a-1/withdraw", "withdrawHrApplication"],
  ["post", "/applications/a-1/reopen", "reopenHrApplication"],
  ["post", "/applications/a-1/notes", "noteHrApplication"],
  ["put", "/applications/a-1/details", "updateHrCandidateDetails"],
  ["post", "/applications/a-1/email", "emailHrApplicant"],
  ["post", "/applications/a-1/update-draft", "draftHrApplicantUpdate"],
  ["post", "/applications/a-1/evidence", "readHrApplicantEvidence"],
  ["get", "/applications/a-1/resume", "downloadHrResume"],
  ["get", "/referrals", "getHrReferrals"]
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring", "users:manage"];
const at = (path: string) => `/api/hr/hiring${path}`;
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(at(path)) : request(app)[method](at(path)).send(body));
const names = () => called.map(([name]) => name);
const PDF = pdfFile([["Priya"]]);

beforeEach(() => {
  Object.assign(who, { signedIn: true, id: "u-1", role: "RECRUITER", permissions: [], human: true, hiring: true });
  called.length = 0;
  reads.length = 0;
});

describe("the gates", () => {
  it.each(GATED)("%s %s needs exactly %s, and a person", async (method, path, key, service, ok) => {
    who.permissions = KEYS.filter((k) => k !== key);
    expect((await send(method, path)).status).toBe(403);
    expect(reads).toEqual([]);
    who.permissions = [key];
    who.human = false;
    expect((await send(method, path)).status).toBe(403);
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    expect(called).toEqual([]);
    Object.assign(who, { signedIn: true, human: true });
    if (service === "saveHrHiringSettings") {
      expect((await send(method, path)).body.code).toBe("HR_SETTINGS_ROLE");
      expect(called).toEqual([]);
      who.role = "HR_ADMIN";
    }
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([ok, "no-store", [service]]);
  });

  it.each(OPEN)("%s %s: no key needed, never an agent account", async (method, path, service) => {
    Object.assign(who, { human: false, permissions: KEYS });
    expect([(await send(method, path)).status, called.length]).toEqual([403, 0]);
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    Object.assign(who, { signedIn: true, human: true, permissions: [] });
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([200, "no-store", [service]]);
  });
});

describe("answers", () => {
  it("a malformed id is the 404 of an unknown one, a HEAD never decrypts, and an action without a body takes none", async () => {
    who.permissions = KEYS;
    for (const [path, code] of [["/jobs/j%201", "HR_JOB_NOT_FOUND"], ["/applications/a%201", "HR_APPLICATION_NOT_FOUND"], ["/candidates/c%201/export", "HR_CANDIDATE_NOT_FOUND"]]) {
      const res = await send("get", path);
      expect([res.status, res.body.code], path).toEqual([404, code]);
    }
    for (const path of ["/applications/a-1/resume", "/candidates/c-1/export"]) expect((await request(app).head(at(path))).status, path).toBe(405);
    for (const path of ["/applications/a-1/reopen", "/applications/a-1/evidence", "/applications/a-1/update-draft", "/candidates/c-1/erase"]) expect((await send("post", path, { force: true })).body.code, path).toBe("HR_CANDIDATE_INVALID");
    expect(called).toEqual([]);
  });

  it("files are downloads the browser may not guess about", async () => {
    const res = await request(app).get(at("/applications/a-1/resume"));
    expect(res.headers["content-disposition"]).toMatch(/^attachment/);
    expect([res.headers["x-content-type-options"], res.headers["content-type"]]).toEqual(["nosniff", "application/pdf"]);
  });
});

describe("multipart bodies", () => {
  const form = (method: "post" | "put", path: string) => request(app)[method](at(path));

  it("the form as JSON in `data` and the file in `resume`; read-resume takes `jobId`; a new file takes nothing else", async () => {
    await form("post", "/applications").field("data", JSON.stringify({ jobId: "j-1" })).attach("resume", PDF, "cv.pdf");
    expect(called[0]).toEqual(["addHrCandidate", [{ jobId: "j-1" }, { buffer: expect.any(Buffer), originalName: "cv.pdf" }]]);
    await form("post", "/applications").field("data", "{}");
    expect(called[1]).toEqual(["addHrCandidate", [{}, null]]);
    await form("post", "/referrals").field("data", "{}").attach("resume", PDF, "cv.pdf");
    await form("put", "/applications/a-1/resume").attach("resume", PDF, "cv.pdf");
    await form("post", "/applications/read-resume").field("jobId", "j-1").attach("resume", PDF, "cv.pdf");
    expect(names().slice(2)).toEqual(["referHrCandidate", "replaceHrResume", "loadHrJobFor", "fillHrResume"]);
    expect(called[4][1]).toEqual(["j-1", "work"]);
  });

  it("anything else is refused before a service is asked", async () => {
    const codeOf = async (r: request.Test) => {
      const res = await r;
      return [res.status, res.body.code];
    };
    const invalid = [422, "HR_CANDIDATE_INVALID"];
    expect(await codeOf(form("post", "/applications").send({ jobId: "j-1" }))).toEqual(invalid);
    expect(await codeOf(form("post", "/applications").field("data", "{not json"))).toEqual(invalid);
    expect(await codeOf(form("post", "/applications").field("data", "{}").field("extra", "1"))).toEqual(invalid);
    expect(await codeOf(form("post", "/applications").field("data", "{}").attach("other", PDF, "cv.pdf"))).toEqual(invalid);
    expect(await codeOf(form("put", "/applications/a-1/resume").field("data", "{}").attach("resume", PDF, "cv.pdf"))).toEqual(invalid);
    expect(await codeOf(form("put", "/applications/a-1/resume").field("x", ""))).toEqual(invalid);
    const large = Buffer.concat([PDF, Buffer.alloc(HR_RESUME_MAX_BYTES)]);
    expect(await codeOf(form("post", "/referrals").field("data", "{}").attach("resume", large, "cv.pdf"))).toEqual([413, "HR_RESUME_TOO_LARGE"]);
    who.hiring = false;
    expect(await codeOf(form("post", "/referrals").field("data", "{}").attach("resume", PDF, "cv.pdf"))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(called).toEqual([]);
  });
});

describe("the limiters", () => {
  it("messages to candidates and referrals run out, per person", async () => {
    const until429 = async (go: () => request.Test) => {
      for (let i = 1; i <= 100; i++) {
        const res = await go();
        if (res.status === 429) return [i, res.body.code];
      }
      return null;
    };
    who.id = "u-limits";
    for (const go of [() => send("post", "/applications/a-1/email"), () => request(app).post(at("/referrals")).field("data", "{}")]) expect(await until429(go)).toEqual([expect.any(Number), expect.stringMatching(/^HR_.*RATE_LIMITED$/)]);
    who.id = "u-other";
    expect((await send("post", "/applications/a-1/email")).status).toBe(200);
  });
});
