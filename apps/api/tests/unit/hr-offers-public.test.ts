/** The candidate's offer page (programme phase 4 D24), through the real router: one closed door, fixed answers, limits, and no token in a log. */
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { runInTenant } from "../helpers/tenant-context.js";

const m = vi.hoisted(() => ({ read: vi.fn(), letter: vi.fn(), accept: vi.fn(), decline: vi.fn() }));
vi.mock("../../src/services/hr-offers/public.js", async (original) => ({ ...(await original<object>()), readHrPublicOffer: m.read, readHrPublicOfferLetter: m.letter, acceptHrPublicOffer: m.accept, declineHrPublicOffer: m.decline }));

const { hrOffersPublicRouter } = await import("../../src/controllers/hr-offers-public.controller.js");
const { hrOfferLinkDead } = await import("../../src/services/hr-offers/public.js");
const { HR_OFFER_LINK_LIMITS } = await import("../../src/middleware/hr-offer-rate-limit.js");
const counter = await import("../../src/services/hr-rate-limit-counter.js");

const passedOn = vi.fn();
const app = express();
app.set("trust proxy", true);
app.use(express.json());
app.use((_req, _res, next) => {
  runInTenant({} as never, async () => next()).catch(next);
});
app.use("/offers", hrOffersPublicRouter);
app.use(((error, _req, res, _next) => {
  passedOn(error);
  res.status(500).end();
}) as express.ErrorRequestHandler);

const TOKEN = "t".repeat(43);
const call = (method: "get" | "post" | "head", path: string, ip = "203.0.113.7", token = TOKEN) => request(app)[method](`/offers${path}`).set("X-Offer-Token", token).set("X-Forwarded-For", ip);
const answer = (res: request.Response) => [res.status, (res.body as { code?: string }).code];
const BUSY = [503, "HR_OFFER_BUSY"];

const logs: unknown[][] = [];
beforeEach(() => {
  counter.setHrRateLimitCounterBackend("memory");
  for (const mock of [...Object.values(m), passedOn]) mock.mockReset();
  m.read.mockResolvedValue({ state: "OPEN" });
  m.letter.mockResolvedValue({ bytes: Buffer.from("%PDF-1.4 pay 2300000"), fileName: "Offer OFR-0001.pdf" });
  m.accept.mockResolvedValue({ state: "ACCEPTED" });
  m.decline.mockResolvedValue({ state: "DECLINED" });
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
  it("reads the token from its header only, and is private: not stored, not indexed, no referrer", async () => {
    const res = await call("get", "");
    expect(res.body).toEqual({ state: "OPEN" });
    expect(m.read).toHaveBeenCalledWith(TOKEN);
    expect([res.headers["cache-control"], res.headers["x-robots-tag"], res.headers["referrer-policy"]]).toEqual(["no-store", "noindex, nofollow", "no-referrer"]);
    await request(app).get(`/offers?token=${TOKEN}`).set("X-Forwarded-For", "203.0.113.8");
    expect(m.read).toHaveBeenLastCalledWith(undefined);
  });

  it("the letter is a download the browser may not guess about; a HEAD opens nothing", async () => {
    const res = await call("get", "/letter.pdf");
    expect([res.headers["content-type"], res.headers["x-content-type-options"], res.headers["cache-control"]]).toEqual(["application/pdf", "nosniff", "no-store"]);
    expect(res.headers["content-disposition"]).toMatch(/^attachment/);
    m.read.mockClear();
    m.letter.mockClear();
    for (const path of ["", "/letter.pdf"]) expect((await call("head", path)).status).toBeGreaterThanOrEqual(400);
    expect([m.read.mock.calls.length, m.letter.mock.calls.length]).toEqual([0, 0]);
  });

  it("an answer hands on a salted hash of the address, never the address", async () => {
    await call("post", "/accept").send({ name: "Priya Nair", agree: true });
    await call("post", "/decline").send({ reason: "PAY", note: "" });
    for (const [token, , hash] of [m.accept.mock.calls[0], m.decline.mock.calls[0]]) expect([token, hash]).toEqual([TOKEN, expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(m.accept.mock.calls[0][1]).toEqual({ name: "Priya Nair", agree: true });
  });
});

describe("errors", () => {
  it("every dead link is one and the same 404, an unknown path included", async () => {
    m.read.mockRejectedValue(hrOfferLinkDead());
    m.accept.mockRejectedValue(hrOfferLinkDead());
    const answers = [await call("get", ""), await call("get", "", "203.0.113.7", "x"), await call("post", "/accept").send({}), await call("get", "/something"), await call("get", "/something/else")];
    for (const res of answers) expect([res.status, res.text]).toEqual([404, answers[0].text]);
    expect(answers[0].body.code).toBe("HR_OFFER_LINK");
  });

  it("words written for staff, and the details of a failure, stay inside; no log holds the token, the address or the message", async () => {
    for (const error of [new AppError(409, "The job of Priya Nair is closed", { code: "HR_JOB_STATE" }), new Error("select * from HrOffer where pay = 2300000"), new AppError(500, "secret")]) {
      m.read.mockRejectedValueOnce(error);
      const res = await call("get", "");
      expect(answer(res)).toEqual(BUSY);
      expect(res.text).not.toMatch(/Priya|HrOffer where|secret/);
    }
    m.accept.mockRejectedValueOnce(new AppError(422, "Type your name as it is in the letter.", { code: "HR_OFFER_NAME" }));
    expect(answer(await call("post", "/accept").send({ name: "P", agree: true }))).toEqual([422, "HR_OFFER_NAME"]);
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toMatch(new RegExp(`${TOKEN}|203\\.0\\.113|Priya|2300000|secret`));
  });
});

describe("the limits, per address", () => {
  it("answers, letters and requests run out; another address is not touched", async () => {
    const allowed = async (go: () => request.Test) => {
      for (let i = 1; i <= 100; i++) if ((await go()).status === 503) return i - 1;
      return null;
    };
    expect(await allowed(() => call("post", "/accept", "198.51.100.1").send({}))).toBe(HR_OFFER_LINK_LIMITS.answer.limit);
    // Yes and no share one count.
    expect(answer(await call("post", "/decline", "198.51.100.1").send({}))).toEqual(BUSY);
    expect(await allowed(() => call("get", "/letter.pdf", "198.51.100.2"))).toBe(HR_OFFER_LINK_LIMITS.letter.limit);
    expect(await allowed(() => call("get", "", "198.51.100.3"))).toBe(HR_OFFER_LINK_LIMITS.request.limit);
    expect((await call("get", "", "198.51.100.4")).status).toBe(200);
  });

  it("wrong links do not shut out a right one from the same address, for reading, the letter or the answer", async () => {
    for (const mock of [m.read, m.letter, m.accept]) mock.mockRejectedValue(hrOfferLinkDead());
    const wrong = () => [call("get", "", "198.51.100.9"), call("get", "/letter.pdf", "198.51.100.9"), call("post", "/accept", "198.51.100.9").send({})];
    for (let i = 0; i < 15; i++) for (const res of await Promise.all(wrong())) expect(res.status).toBe(404);
    m.read.mockResolvedValue({ state: "OPEN" });
    m.letter.mockResolvedValue({ bytes: Buffer.from("%PDF-1.4"), fileName: "Offer.pdf" });
    m.accept.mockResolvedValue({ state: "ACCEPTED" });
    for (const res of await Promise.all(wrong())) expect(res.status).toBe(200);
  });

  it("how many links one address may try stays limited", async () => {
    m.read.mockRejectedValue(hrOfferLinkDead());
    const statuses: number[] = [];
    for (let i = 0; i <= HR_OFFER_LINK_LIMITS.request.limit; i++) statuses.push((await call("get", "", "198.51.100.11")).status);
    expect([statuses.at(-2), statuses.at(-1)]).toEqual([404, 503]);
  });

  it("a mistyped name does not use up the answers: the right name, or a no, still goes through", async () => {
    m.accept.mockRejectedValue(new AppError(422, "Type your name exactly as it is in the letter.", { code: "HR_OFFER_NAME" }));
    for (let i = 0; i < HR_OFFER_LINK_LIMITS.answer.limit * 2; i++) expect((await call("post", "/accept", "198.51.100.12").send({})).status).toBe(422);
    expect((await call("post", "/decline", "198.51.100.12").send({})).status).toBe(200);
  });

  it("a counter that cannot be read refuses", async () => {
    const real = counter.hrRateLimitCounter();
    vi.spyOn(real, "increment").mockRejectedValue(Object.assign(new Error("connect 10.0.0.1"), { code: "ECONNREFUSED" }));
    expect(answer(await call("get", ""))).toEqual(BUSY);
    expect(m.read).not.toHaveBeenCalled();
  });
});
