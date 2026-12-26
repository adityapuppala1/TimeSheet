/** The joiner's page (programme phase 5 D6), through the real router: one closed door, fixed answers, limits, and no token in a log. */
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { AppError } from "../../src/middleware/error.js";
import { runInTenant } from "../helpers/tenant-context.js";

const m = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), joiner: vi.fn(), add: vi.fn(), check: vi.fn(), policy: vi.fn(), accept: vi.fn(), question: vi.fn(), ask: vi.fn(), cannot: vi.fn() }));
vi.mock("../../src/services/hr-joining/portal.js", () => ({ getHrPublicJoining: m.get, saveHrPublicDetails: m.save, readHrPublicPolicyFile: m.policy, acceptHrPublicPolicy: m.accept, askHrPublicQuestion: m.question, askHrPublicGuides: m.ask, sayHrCannotJoin: m.cannot }));
vi.mock("../../src/services/hr-joining/documents.js", () => ({ addHrPublicDocument: m.add, checkHrPublicDocument: m.check }));
vi.mock("../../src/services/hr-joining/links.js", async (original) => ({ ...(await original<object>()), hrJoinerOfToken: m.joiner }));

const { hrJoiningPublicRouter } = await import("../../src/controllers/hr-joining-public.controller.js");
const { hrJoiningLinkDead } = await import("../../src/services/hr-joining/links.js");
const limits = await import("../../src/middleware/hr-joining-rate-limit.js");
const counter = await import("../../src/services/hr-rate-limit-counter.js");

const passedOn = vi.fn();
const app = express();
app.set("trust proxy", true);
app.use(express.json());
app.use((_req, _res, next) => {
  runInTenant({} as never, async () => next()).catch(next);
});
app.use("/joining", hrJoiningPublicRouter);
app.use(((error, _req, res, _next) => {
  passedOn(error);
  res.status(500).end();
}) as express.ErrorRequestHandler);

const TOKEN = "t".repeat(43);
type Method = "get" | "post" | "put" | "head";
const call = (method: Method, path: string, ip = "203.0.113.7", token = TOKEN) => request(app)[method](`/joining${path}`).set("X-Joining-Token", token).set("X-Forwarded-For", ip);
const sendFile = (ip?: string) => call("post", "/documents", ip).field("data", "{}").attach("file", Buffer.from("%PDF-1.4"), "degree.pdf");
const answer = (res: request.Response) => [res.status, (res.body as { code?: string }).code];
const BUSY = [503, "HR_JOINING_BUSY"];
const ROUTES: [Method, string][] = [
  ["get", ""],
  ["put", "/details"],
  ["post", "/documents/d-1/check"],
  ["get", "/policies/v-1/file"],
  ["post", "/policies/v-1/accept"],
  ["post", "/questions"],
  ["post", "/ask"],
  ["post", "/cannot-join"]
];

const logs: unknown[][] = [];
beforeEach(() => {
  counter.setHrRateLimitCounterBackend("memory");
  for (const mock of [...Object.values(m), passedOn]) mock.mockReset().mockResolvedValue({ ok: true });
  m.joiner.mockResolvedValue("pj-1");
  m.policy.mockResolvedValue({ bytes: Buffer.from("%PDF-1.4"), mime: "application/pdf", fileName: "Leave.pdf" });
  logs.length = 0;
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args);
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(passedOn).not.toHaveBeenCalled();
});

describe("the page", () => {
  it.each(ROUTES)("%s %s reads the token from its header only, and is private", async (method, path) => {
    const res = await call(method, path).send(method === "get" ? undefined : {});
    expect(res.status).toBe(200);
    expect([res.headers["cache-control"], res.headers["x-robots-tag"], res.headers["referrer-policy"]]).toEqual(["no-store", "noindex, nofollow", "no-referrer"]);
    const mock = Object.values(m).find((f) => f.mock.calls.length > 0)!;
    expect(mock.mock.calls[0][0]).toBe(TOKEN);
    await request(app)[method](`/joining${path}?token=${TOKEN}`).set("X-Forwarded-For", "203.0.113.8");
    expect(mock.mock.calls[1][0]).toBeUndefined();
  });

  it("a policy is a file the browser may not guess about; a HEAD opens nothing", async () => {
    const res = await call("get", "/policies/v-1/file");
    expect([res.headers["content-type"], res.headers["x-content-type-options"]]).toEqual(["application/pdf", "nosniff"]);
    m.policy.mockClear();
    for (const path of ["", "/policies/v-1/file"]) expect((await call("head", path)).status).toBeGreaterThanOrEqual(400);
    expect([m.get.mock.calls.length, m.policy.mock.calls.length]).toEqual([0, 0]);
  });
});

describe("a file", () => {
  it("goes to the joiner of the link, with its form", async () => {
    expect((await sendFile()).status).toBe(200);
    expect(m.add).toHaveBeenCalledWith(TOKEN, "pj-1", "{}", expect.objectContaining({ originalName: "degree.pdf" }));
    // The bytes do not stay in memory.
    expect((m.add.mock.calls[0][3] as { buffer: Buffer }).buffer.every((b) => b === 0)).toBe(true);
    expect(limits.hrJoiningLoad()).toEqual({ admitted: 0, running: 0, waiting: 0, keys: 0 });
  });

  it("is not read without a good link, nor when it is not a form, too large, more than one, or missing", async () => {
    m.joiner.mockRejectedValueOnce(hrJoiningLinkDead());
    expect(answer(await sendFile())).toEqual([404, "HR_JOINING_LINK"]);
    expect(answer(await call("post", "/documents").send({}))).toEqual([422, "HR_JOINING_FORM"]);
    expect(answer(await call("post", "/documents").attach("file", Buffer.alloc(10 * 1024 * 1024 + 1), "big.pdf"))).toEqual([413, "HR_JOINING_FILE"]);
    expect(answer(await sendFile().attach("file", Buffer.from("x"), "two.pdf"))).toEqual([422, "HR_JOINING_FORM"]);
    const none = await call("post", "/documents").field("data", "{}");
    expect([none.status, none.body.code, none.body.details]).toEqual([422, "HR_JOINING_FORM", { field: "file" }]);
    expect(m.add).not.toHaveBeenCalled();
  });

  it("the store's own refusals and the virus scanner's become one fixed text", async () => {
    for (const status of [415, 422]) {
      m.add.mockRejectedValueOnce(new AppError(status, "Eicar found by clamd on 10.0.0.2", { code: "INFECTED" }));
      const res = await sendFile();
      expect(answer(res)).toEqual([422, "HR_JOINING_FILE"]);
      expect(res.text).not.toMatch(/clamd|Eicar/);
      expect(res.body.message).toContain("PDF, or a photo as JPG, PNG or WebP");
    }
  });

  it("only a few at once from one address; another address is not touched", async () => {
    let finish = () => {};
    m.add.mockReturnValue(new Promise((resolve) => (finish = () => resolve({ ok: true }))));
    const first = Array.from({ length: limits.HR_JOINING_FILES_PER_ADDRESS }, () => sendFile("198.51.100.20").then((r) => r.status));
    await vi.waitFor(() => expect(m.add).toHaveBeenCalledTimes(limits.HR_JOINING_FILES_PER_ADDRESS));
    const over = await sendFile("198.51.100.20");
    expect([...answer(over), over.headers["retry-after"]]).toEqual([...BUSY, "10"]);
    const other = sendFile("198.51.100.21").then((r) => r.status);
    await vi.waitFor(() => expect(m.add).toHaveBeenCalledTimes(limits.HR_JOINING_FILES_PER_ADDRESS + 1));
    finish();
    expect(await Promise.all([...first, other])).toEqual([200, 200, 200, 200]);
    await vi.waitFor(() => expect(limits.hrJoiningLoad().admitted).toBe(0));
  });
});

describe("errors", () => {
  it("every dead link is one and the same 404, on every route; so are an unknown path and a malformed id", async () => {
    for (const mock of Object.values(m)) mock.mockRejectedValue(hrJoiningLinkDead());
    const answers = [await call("get", "", undefined, "x"), await call("get", "/something"), await call("get", "/policies/v%201/file"), await call("post", "/documents/d%201/check"), await sendFile()];
    for (const [method, path] of ROUTES) answers.push(await call(method, path).send(method === "get" ? undefined : {}));
    for (const res of answers) expect([res.status, res.text]).toEqual([404, answers[0].text]);
    expect(answers[0].body.code).toBe("HR_JOINING_LINK");
  });

  it("words written for staff, and the details of a failure, stay inside; no log holds the token, the address or the message", async () => {
    for (const error of [new AppError(409, "The record of Priya Nair is closed", { code: "HR_PRE_JOINER_STATE" }), new Error("select * from HrJoinerDetails where pan = ABCDE1234F"), new AppError(500, "secret")]) {
      m.get.mockRejectedValueOnce(error);
      const res = await call("get", "");
      expect(answer(res)).toEqual(BUSY);
      expect(res.text).not.toMatch(/Priya|HrJoinerDetails|secret/);
    }
    m.save.mockRejectedValueOnce(new AppError(503, "The key ring of tenant acme is empty", { code: "HR_KEYS_MISSING" }));
    const keys = await call("put", "/details").send({});
    expect([...answer(keys), /acme/.test(keys.text)]).toEqual([503, "HR_KEYS_MISSING", false]);
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toMatch(new RegExp(`${TOKEN}|203\\.0\\.113|Priya|ABCDE1234F|secret`));
  });

  it("a form error names its field, never what was typed", async () => {
    m.save.mockRejectedValueOnce(new ZodError([{ code: "custom", path: ["pan"], message: "Check the PAN.", input: "ABCDE1234F" }]));
    const res = await call("put", "/details").send({ pan: "ABCDE1234F" });
    expect([res.status, res.body]).toEqual([422, { message: "Check the PAN.", code: "HR_JOINING_FORM", details: { field: "pan" } }]);
  });
});

describe("the limits", () => {
  it("requests of one address run out before a link is looked at; another address is not touched", async () => {
    m.get.mockRejectedValue(hrJoiningLinkDead());
    const statuses: number[] = [];
    for (let i = 0; i <= limits.HR_JOINING_REQUESTS_PER_MINUTE; i++) statuses.push((await call("get", "", "198.51.100.1")).status);
    expect([statuses.at(-2), statuses.at(-1)]).toEqual([404, 429]);
    expect(m.get).toHaveBeenCalledTimes(limits.HR_JOINING_REQUESTS_PER_MINUTE);
    m.get.mockResolvedValue({ ok: true });
    expect((await call("get", "", "198.51.100.2")).status).toBe(200);
  });

  it("each use has a count of its own per joiner, and the AI ones one for the workspace as well", async () => {
    const spend = (use: Parameters<typeof limits.spendHrJoiningAllowance>[0], joiner: string) => runInTenant({} as never, () => limits.spendHrJoiningAllowance(use, joiner)).then(() => null, (e: AppError) => e.code);
    for (const [use, { limit }] of Object.entries(limits.HR_JOINING_LIMITS)) {
      const of = use as Parameters<typeof spend>[0];
      for (let i = 0; i < limit; i++) expect(await spend(of, "pj-1")).toBeNull();
      expect(await spend(of, "pj-1"), use).toBe("HR_JOINING_RATE_LIMITED");
      expect(await spend(of, "pj-2"), use).toBeNull();
    }
    const { limit, workspace } = limits.HR_JOINING_LIMITS.check;
    const answers: unknown[] = [];
    for (let i = 0; i < workspace; i++) answers.push(await spend("check", `pj-w${Math.floor(i / limit)}`));
    expect(answers[0]).toBeNull();
    expect(answers.at(-1)).toBe("HR_JOINING_RATE_LIMITED");
  });

  it("a counter that cannot be read refuses", async () => {
    vi.spyOn(counter.hrRateLimitCounter(), "increment").mockRejectedValue(Object.assign(new Error("connect 10.0.0.1"), { code: "ECONNREFUSED" }));
    expect(answer(await call("get", ""))).toEqual(BUSY);
    expect(m.get).not.toHaveBeenCalled();
  });
});
