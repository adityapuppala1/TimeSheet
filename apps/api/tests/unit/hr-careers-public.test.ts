/** The public careers API (hiring plan D8), through the real router: one closed door, fixed answers, limits, and nothing personal in a log. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { runInTenant } from "../helpers/tenant-context.js";
import { leftOutOfPlan } from "../helpers/open-modules.js";

const JOB = {
  id: "job-1",
  slug: "backend-engineer-k3v9x2m4q8",
  title: "Backend engineer",
  departmentId: "dep-1",
  location: "Pune",
  workMode: "HYBRID",
  employmentType: "FULL_TIME",
  experienceMin: 2,
  experienceMax: 5,
  closesOn: null as Date | null,
  visibility: "PUBLIC",
  status: "OPEN",
  description: "Build the API",
  skills: ["TypeScript"],
  questions: [
    { id: "q-visa", label: "Can you work in India?", type: "YES_NO", required: true, options: [] },
    { id: "q-shift", label: "Which shift?", type: "CHOICE", required: false, options: ["Day", "Night"] },
    { id: "q-years", label: "Years with SQL?", type: "NUMBER", required: false, options: [] }
  ]
};
const NOTICE = "We keep your details for one year.";
const m = vi.hoisted(() => ({
  state: { hiring: true, careers: true, notice: "", accent: undefined as string | undefined, contactEmail: undefined as string | undefined, ai: { resumeFill: true, evidence: true, update: false }, job: null as unknown },
  findFirst: vi.fn(),
  findMany: vi.fn(),
  receive: vi.fn(),
  check: vi.fn(),
  fill: vi.fn(),
  sleep: vi.fn()
}));

vi.mock("../../src/services/module-access.service.js", async (actual) => (await import("../helpers/open-modules.js")).openModules(await actual<object>()));
vi.mock("node:timers/promises", () => ({ setTimeout: m.sleep }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), isHrmsModuleOn: async () => m.state.hiring }));
vi.mock("../../src/services/hr-hiring/settings.js", async (original) => ({
  ...(await original<object>()),
  getHrHiringSettings: async () => ({
    careers: { enabled: m.state.careers, accent: m.state.accent, contactEmail: m.state.contactEmail, headline: "Join us", intro: "", process: "Two interviews", privacyNotice: m.state.notice },
    sources: [
      { id: "src-fair", name: "Job fair", archived: false },
      { id: "src-old", name: "Old", archived: true }
    ]
  })
}));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
vi.mock("../../src/services/hr-hiring/intake.js", async (original) => ({ ...(await original<object>()), receiveHrApplication: m.receive }));
vi.mock("../../src/services/hr-hiring/files.js", async (original) => ({ ...(await original<object>()), checkHrResume: m.check }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ fillHrResume: m.fill, hrHiringAiOn: async () => m.state.ai, hrHiringAiSwitches: async () => m.state.ai }));

const { hrCareersPublicRouter } = await import("../../src/controllers/hr-careers-public.controller.js");
const { hrNoticeHash } = await import("../../src/services/hr-hiring/careers-page.js");
const { HR_CAREERS_ANSWER_STEP_MS } = await import("../../src/services/hr-hiring/careers-application.js");
const { HR_CAREERS_FILES_PER_ADDRESS, HR_CAREERS_LIMITS, hrCareersLoad } = await import("../../src/middleware/hr-careers-rate-limit.js");
const { setHrRateLimitCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");

const client = { hrJob: { findFirst: m.findFirst, findMany: m.findMany }, hrDepartment: { findMany: async () => [{ id: "dep-1", name: "Engineering" }] } };
const passedOn = vi.fn();
const app = express();
app.set("trust proxy", true);
app.use((_req, _res, next) => {
  runInTenant(client as never, async () => next()).catch(next);
});
app.use("/careers", hrCareersPublicRouter);
app.use(((error, _req, res, _next) => {
  passedOn(error);
  res.status(500).end();
}) as express.ErrorRequestHandler);

const FORM = {
  name: "Priya Nair",
  email: "Priya@Example.com",
  phone: "+91 98765 43210",
  currentCompany: "Beta",
  currentTitle: "Developer",
  experienceYears: 4,
  noticeDays: 30,
  location: "Pune",
  expectedPay: "18 lakh a year",
  answers: { "q-visa": "YES" } as Record<string, string>,
  noticeHash: hrNoticeHash(NOTICE),
  acceptNotice: true,
  keepForOtherJobs: false
};
const PDF = Buffer.from("%PDF-1.4 a private résumé");
const url = `/careers/jobs/${JOB.slug}`;
function apply(form: object | string = FORM, options: { slug?: string; file?: Buffer | null; ip?: string; name?: string } = {}) {
  const req = request(app)
    .post(`/careers/jobs/${options.slug ?? JOB.slug}/applications`)
    .set("X-Forwarded-For", options.ip ?? "203.0.113.7")
    .field("data", typeof form === "string" ? form : JSON.stringify(form));
  return options.file === null ? req : req.attach("resume", options.file ?? PDF, options.name ?? "Priya Nair CV.pdf");
}
const read = (ip = "203.0.113.7") => request(app).post(`${url}/resume`).set("X-Forwarded-For", ip).attach("resume", PDF, "Priya Nair CV.pdf");
const answer = (res: request.Response) => [res.status, (res.body as { code?: string }).code];

const logs: unknown[][] = [];
beforeEach(() => {
  setHrRateLimitCounterBackend("memory");
  Object.assign(m.state, { hiring: true, careers: true, notice: NOTICE, accent: undefined, contactEmail: undefined, ai: { resumeFill: true, evidence: true, update: false } });
  for (const mock of [m.findFirst, m.findMany, m.receive, m.check, m.fill, m.sleep, passedOn]) mock.mockReset();
  m.findFirst.mockImplementation(async ({ where }: { where: { slug: string } }) => (where.slug === JOB.slug ? JOB : null));
  m.findMany.mockResolvedValue([JOB]);
  m.fill.mockResolvedValue({ name: "Priya Nair" });
  logs.length = 0;
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args);
    });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await vi.waitFor(() => expect(hrCareersLoad()).toEqual({ admitted: 0, running: 0, waiting: 0, keys: 0 }));
  expect(passedOn).not.toHaveBeenCalled();
});

describe("reading", () => {
  it("lists public open jobs only, with nothing but the card", async () => {
    const res = await request(app).get("/careers");
    expect(res.body).toEqual({
      company: "Acme",
      accent: null,
      contactEmail: null,
      headline: "Join us",
      intro: "",
      jobs: [{ slug: JOB.slug, title: JOB.title, department: "Engineering", location: "Pune", workMode: "HYBRID", employmentType: "FULL_TIME", experienceMin: 2, experienceMax: 5, closesOn: null }]
    });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(m.findMany.mock.calls[0][0]).toMatchObject({ where: { status: "OPEN", visibility: { in: ["PUBLIC"] }, OR: [{ closesOn: null }, { closesOn: { gte: expect.any(Date) } }] }, take: 200 });
    expect(m.findMany.mock.calls[0][0].select).not.toHaveProperty("id");
  });

  it("shows a job with its notice's hash, and tells about AI by the switches", async () => {
    const res = await request(app).get(url);
    expect(res.body).toMatchObject({ company: "Acme", process: "Two interviews", privacyNotice: NOTICE, noticeHash: hrNoticeHash(NOTICE), resumeFill: true });
    expect(res.body.aiNotice).toHaveLength(2);
    expect(res.body).not.toHaveProperty("id");
    expect(res.headers["x-robots-tag"]).toBeUndefined();
    m.state.ai = { resumeFill: false, evidence: false, update: false };
    expect((await request(app).get(url)).body).toMatchObject({ aiNotice: [], resumeFill: false });
  });

  it("gives the workspace's colour, or null", async () => {
    const seen = async () => [(await request(app).get("/careers")).body.accent, (await request(app).get(url)).body.accent];
    expect(await seen()).toEqual([null, null]);
    m.state.accent = "";
    expect(await seen()).toEqual([null, null]);
    m.state.accent = "#0a7d55";
    expect(await seen()).toEqual(["#0a7d55", "#0a7d55"]);
  });

  it("gives the contact address the workspace chose, or null", async () => {
    const seen = async () => [(await request(app).get("/careers")).body.contactEmail, (await request(app).get(url)).body.contactEmail];
    expect(await seen()).toEqual([null, null]);
    m.state.contactEmail = "";
    expect(await seen()).toEqual([null, null]);
    m.state.contactEmail = "jobs@example.com";
    expect(await seen()).toEqual(["jobs@example.com", "jobs@example.com"]);
  });

  it("keeps a job shared by link out of search engines, and finds it by link only", async () => {
    m.findFirst.mockResolvedValue({ ...JOB, visibility: "LINK" });
    expect((await request(app).get(url)).headers["x-robots-tag"]).toContain("noindex");
    expect(m.findFirst.mock.calls[0][0].where).toMatchObject({ status: "OPEN", visibility: { in: ["PUBLIC", "LINK"] } });
  });
});

describe("one closed door", () => {
  it("answers every closed door with the same 404, whatever was asked", async () => {
    const seen: unknown[] = [];
    const ask = async () => {
      for (const res of [await request(app).get(url), await apply(), await read()]) seen.push([res.status, res.body, res.headers["cache-control"]]);
    };
    m.state.hiring = false;
    await ask();
    m.state.hiring = true;
    m.state.careers = false;
    await ask();
    m.state.careers = true;
    leftOutOfPlan.add("hiring.candidates");
    await ask();
    leftOutOfPlan.clear();
    m.findFirst.mockResolvedValue(null);
    await ask();
    const odd = await request(app).get("/careers/nothing/here");
    seen.push([odd.status, odd.body, odd.headers["cache-control"]]);
    const bad = await request(app).get("/careers/jobs/%27%20OR%201");
    seen.push([bad.status, bad.body, bad.headers["cache-control"]]);
    expect(new Set(seen.map((s) => JSON.stringify(s))).size).toBe(1);
    expect(seen[0]).toMatchObject([404, { code: "HR_CAREERS_NOT_FOUND" }, "no-store"]);
    expect(m.receive).not.toHaveBeenCalled();
  });

  it("does not look a malformed slug up", async () => {
    await request(app).get("/careers/jobs/short");
    expect(m.findFirst).not.toHaveBeenCalled();
  });
});

describe("applying", () => {
  it("hands over the checked form, with a hashed address and only a live source", async () => {
    const res = await apply({ ...FORM, source: "src-fair" });
    expect([res.status, res.body]).toEqual([201, { received: true }]);
    const [sent] = m.receive.mock.calls[0];
    expect(sent).toMatchObject({
      jobId: "job-1",
      origin: "CAREERS",
      person: { name: "Priya Nair", email: "priya@example.com" },
      details: { currentCompany: "Beta", currentTitle: "Developer", experienceYears: 4, noticeDays: 30, location: "Pune" },
      expectedPay: "18 lakh a year",
      sourceId: "src-fair",
      keepForOtherJobs: false,
      notice: { hash: hrNoticeHash(NOTICE), text: NOTICE }
    });
    expect(sent.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(sent)).not.toContain("website");
    // The bytes are wiped once they are stored.
    expect(sent.resume.buffer.every((b: number) => b === 0)).toBe(true);
    await apply({ ...FORM, source: "src-old" }, { ip: "203.0.113.8" });
    expect(m.receive.mock.calls[1][0].sourceId).toBeNull();
    expect(m.receive.mock.calls[1][0].ipHash).not.toBe(sent.ipHash);
  });

  it("answers at whole steps of time, whether the work was long, short or none", async () => {
    await apply();
    m.receive.mockImplementation(() => new Promise((r) => setTimeout(r, 60)));
    await apply();
    await apply({ ...FORM, website: "http://spam.example" });
    const waited = m.sleep.mock.calls.map(([ms]) => ms as number);
    expect(waited).toHaveLength(3);
    for (const ms of waited) expect(ms).toBeGreaterThan(HR_CAREERS_ANSWER_STEP_MS - 1500);
    expect(waited[1]).toBeLessThanOrEqual(HR_CAREERS_ANSWER_STEP_MS - 55);
  });

  it("drops a form with the hidden field filled in, with the normal answer", async () => {
    const [good, dropped] = [await apply(), await apply({ ...FORM, website: "http://spam.example", name: "" })];
    expect([dropped.status, dropped.body]).toEqual([good.status, good.body]);
    expect(m.receive).toHaveBeenCalledTimes(1);
  });

  it("refuses a changed privacy notice", async () => {
    m.state.notice = "We keep your details for two years.";
    expect(answer(await apply())).toEqual([409, "HR_CAREERS_NOTICE_CHANGED"]);
    expect(m.receive).not.toHaveBeenCalled();
  });

  it.each([
    ["no answer to a required question", { answers: {} }],
    ["an answer from the prototype", { answers: { constructor: "YES" } }],
    ["a choice nobody offered", { answers: { "q-visa": "YES", "q-shift": "Noon" } }],
    ["a number that is none", { answers: { "q-visa": "YES", "q-years": "lots" } }],
    ["yes in another word", { answers: { "q-visa": "Sure" } }],
    ["a link as a name", { name: "Win at evil.xyz now" }],
    ["a link with a path as a name", { name: "bit.ly/prize" }],
    ["no name", { name: " \u200B " }],
    ["a bad email", { email: "nope" }],
    ["no consent", { acceptNotice: false }],
    ["an unknown field", { isAdmin: true }]
  ])("refuses %s", async (_what, change) => {
    const res = await apply({ ...FORM, ...change });
    expect(answer(res)).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect(JSON.stringify(res.body)).not.toMatch(/isAdmin|evil|bit\.ly/);
    expect(m.receive).not.toHaveBeenCalled();
  });

  it("cleans control and direction characters, and keeps the joiners some alphabets need", async () => {
    await apply({ ...FORM, name: "Pri\u202Eya\u0000 Na\u200Dir", currentTitle: "Dev\nBcc: x" });
    expect(m.receive.mock.calls[0][0]).toMatchObject({ person: { name: "Priya  Na\u200Dir" }, details: { currentTitle: "Dev Bcc: x" } });
  });

  it.each([["not json", "{"], ["a list", "[]"], ["null", "null"]])("refuses data that is %s", async (_what, data) => {
    expect(answer(await apply(data))).toEqual([422, "HR_CANDIDATE_INVALID"]);
  });

  it("wants a résumé, one file, in the right field, within the size", async () => {
    expect(answer(await apply(FORM, { file: null }))).toEqual([422, "HR_RESUME_INVALID"]);
    expect(answer(await apply().attach("resume", PDF, "b.pdf"))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect(answer(await apply(FORM, { file: null }).attach("other", PDF, "b.pdf"))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect(answer(await apply(FORM, { file: Buffer.alloc(5 * 1024 * 1024 + 1) }))).toEqual([413, "HR_RESUME_TOO_LARGE"]);
    expect(answer(await request(app).post(`${url}/applications`).send(FORM))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect(m.receive).not.toHaveBeenCalled();
  });

  it("refuses a body that declares too much before reading it", async () => {
    const server = app.listen(0);
    try {
      const status = await new Promise((resolve, reject) => {
        const req = http.request({ port: (server.address() as AddressInfo).port, method: "POST", path: `${url}/applications`, headers: { "Content-Type": "multipart/form-data; boundary=x", "Content-Length": 50_000_000 } }, (res) => {
          resolve(res.statusCode);
          req.destroy();
        });
        req.on("error", reject);
        req.flushHeaders();
      });
      expect(status).toBe(413);
    } finally {
      server.close();
    }
  });
});

describe("errors", () => {
  it.each([
    ["the job closed meanwhile", new AppError(409, "This job (secret) is not open", { code: "HR_JOB_STATE" }), 404, "HR_CAREERS_NOT_FOUND"],
    ["the scanner found something", new AppError(422, "Priya Nair CV.pdf has a virus"), 422, "HR_RESUME_INVALID"],
    ["the scanner is down", new AppError(503, "clamd at 10.0.0.4 failed"), 503, "HR_CAREERS_BUSY"],
    ["the storage is full", new AppError(403, "Buy storage", { code: "HR_STORAGE_FULL" }), 503, "HR_CAREERS_BUSY"],
    ["the database fails", new Error("Unique constraint on priya@example.com"), 503, "HR_CAREERS_BUSY"]
  ])("says nothing of the inside when %s", async (_what, error, status, code) => {
    m.receive.mockRejectedValue(error);
    const res = await apply();
    expect(answer(res)).toEqual([status, code]);
    const out = JSON.stringify([res.body, logs]);
    expect(out).not.toMatch(/priya|secret|10\.0\.0\.4|Buy|constraint|k3v9x2m4q8|203\.0/i);
  });
});

describe("filling the form from a résumé", () => {
  it("checks the file, then reads it with nobody's account", async () => {
    const res = await read();
    expect([res.status, res.body]).toEqual([200, { name: "Priya Nair" }]);
    expect(m.check).toHaveBeenCalledBefore(m.fill);
    expect(m.fill).toHaveBeenCalledWith(expect.anything(), null);
  });

  it("does nothing when switched off, and spends nothing on a refused file", async () => {
    m.state.ai.resumeFill = false;
    expect(answer(await read())).toEqual([403, "HR_AI_OFF"]);
    expect(m.check).not.toHaveBeenCalled();
    m.state.ai.resumeFill = true;
    m.check.mockRejectedValue(new AppError(422, "Upload a PDF or a Word file (.docx).", { code: "HR_RESUME_INVALID" }));
    expect(answer(await read())).toEqual([422, "HR_RESUME_INVALID"]);
    expect(m.fill).not.toHaveBeenCalled();
  });

  it("passes on that AI failed", async () => {
    m.fill.mockRejectedValue(new AppError(502, "The form could not be filled.", { code: "HR_AI_FAILED" }));
    expect(answer(await read())).toEqual([502, "HR_AI_FAILED"]);
  });
});

describe("limits", () => {
  it("limits one address, and reading apart from applying", async () => {
    for (let i = 0; i < HR_CAREERS_LIMITS.read.perAddressHour; i++) expect((await read()).status).toBe(200);
    expect(answer(await read())).toEqual([429, "HR_HIRING_RATE_LIMITED"]);
    expect((await read("203.0.113.99")).status).toBe(200);
    expect((await apply()).status).toBe(201);
  });

  it("limits the paid reading per job over all addresses", async () => {
    const max = HR_CAREERS_LIMITS.read.perJobHour;
    for (let i = 0; i < max; i++) expect((await read(`198.51.100.${i}`)).status).toBe(200);
    expect(answer(await read("198.51.100.200"))).toEqual([429, "HR_HIRING_RATE_LIMITED"]);
    expect(m.fill).toHaveBeenCalledTimes(max);
  });

  it("does not let rubbish use up the job's allowance", async () => {
    const keys: string[] = [];
    setHrRateLimitCounterBackend({ kind: "memory", increment: async (key: string) => (keys.push(key), { hits: 1, resetAt: new Date() }) } as never);
    await apply({ ...FORM, name: "" });
    expect(keys.map((k) => k.split(":")[2])).toEqual(["ip"]);
    keys.length = 0;
    expect(answer(await apply(FORM, { file: Buffer.from("<html>not a résumé, and long enough</html>") }))).toEqual([422, "HR_RESUME_INVALID"]);
    expect(answer(await apply(FORM, { name: "cv.exe" }))).toEqual([422, "HR_RESUME_INVALID"]);
    expect(keys.map((k) => k.split(":")[2])).toEqual(["ip", "ip"]);
    expect(m.receive).not.toHaveBeenCalled();
    keys.length = 0;
    await apply();
    expect(keys.map((k) => k.split(":")[2])).toEqual(["ip", "job", "workspace"]);
    expect(keys.join()).not.toContain("203.0");
  });

  it("refuses when the counter fails", async () => {
    setHrRateLimitCounterBackend({ kind: "memory", increment: async () => Promise.reject(new Error("db down")) } as never);
    expect(answer(await apply())).toEqual([503, "HR_CAREERS_BUSY"]);
    expect(m.receive).not.toHaveBeenCalled();
  });

  it("takes a few files of one address at once, and the next one after they are done", async () => {
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    m.receive.mockReturnValue(gate);
    const first = Array.from({ length: HR_CAREERS_FILES_PER_ADDRESS }, () => apply().then((r) => r.status));
    await vi.waitFor(() => expect(m.receive).toHaveBeenCalledTimes(HR_CAREERS_FILES_PER_ADDRESS));
    const refused = await apply();
    expect([...answer(refused), refused.headers["retry-after"]]).toEqual([503, "HR_CAREERS_BUSY", "10"]);
    go();
    expect(await Promise.all(first)).toEqual([201, 201, 201]);
    await vi.waitFor(() => expect(hrCareersLoad().admitted).toBe(0));
    expect((await apply()).status).toBe(201);
  });

  it("keeps the place of a client that hung up until its file is done", async () => {
    let go = () => {};
    m.receive.mockReturnValue(new Promise<void>((r) => (go = r)));
    const pending = apply();
    pending.end(() => {});
    await vi.waitFor(() => expect(m.receive).toHaveBeenCalled());
    pending.abort();
    await new Promise((r) => setTimeout(r, 50));
    expect(hrCareersLoad()).toMatchObject({ admitted: 1, running: 1 });
    go();
    await vi.waitFor(() => expect(hrCareersLoad().admitted).toBe(0));
  });
});
