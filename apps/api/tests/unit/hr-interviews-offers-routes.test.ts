/**
 * Programme phase 4: which interview and offer route needs what, the people-only rule, ids, HEAD, form errors and the limiters. The
 * services are mocked (their own access rules are in hr-interviews.test.ts and hr-offers.test.ts); the real hrmsRouter mounts everything.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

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

const called = vi.hoisted(() => [] as Array<[string, unknown[]]>);
const failing = vi.hoisted(() => ({ with: null as unknown }));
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
const file = vi.hoisted(() => (name: string) => async () => (called.push([name, []]), { bytes: Buffer.from("%PDF-x"), mime: "application/pdf", fileName: "Letter.pdf" }));
vi.mock("../../src/services/hr-interviews/assist.js", () => stubs("askHrInterviewQuestions", "tidyHrNotes"));
vi.mock("../../src/services/hr-interviews/feedback.service.js", () => ({ ...stubs("getHrApplicationInterviews", "getHrInterviewPack", "hrInterviewerFacts", "reopenHrScorecard", "saveHrScorecardDraft", "submitHrScorecard", "submittedHrFeedback"), downloadHrInterviewResume: file("downloadHrInterviewResume") }));
vi.mock("../../src/services/hr-interviews/interviews.service.js", () => stubs("cancelHrInterview", "createHrInterview", "endHrInterviewTx", "listHrInterviews", "listMyHrInterviews", "noShowHrInterview", "remindHrInterviewer", "updateHrInterview"));
vi.mock("../../src/services/hr-interviews/plan.js", () => stubs("getHrJobInterviewPlan", "saveHrJobInterviewPlan", "hrInterviewPlanAtOpening"));
vi.mock("../../src/services/hr-interviews/settings.js", () => stubs("getHrInterviewOfferSettings", "getHrInterviewOfferSettingsView", "saveHrInterviewOfferSettings"));
vi.mock("../../src/services/hr-offers/answers.js", () => stubs("recordHrOfferAnswer"));
vi.mock("../../src/services/hr-offers/offers.service.js", () => stubs("adviseHrOffer", "createHrOffer", "getHrOfferOptions", "reviseHrOffer", "submitHrOffer", "updateHrOffer", "withdrawHrOfferApproval"));
vi.mock("../../src/services/hr-offers/pay-reads.js", () => ({ ...stubs("getHrOfferLetter", "getHrOfferPay"), downloadHrOfferLetter: file("downloadHrOfferLetter") }));
vi.mock("../../src/services/hr-offers/sending.js", () => stubs("endHrOfferTx", "extendHrOffer", "resendHrOffer", "sendHrOffer", "withdrawHrOffer"));
vi.mock("../../src/services/hr-offers/views.js", () => stubs("getHrApplicationOffers", "getHrOffer", "listHrOffers"));
vi.mock("../../src/services/hr-offers/wording.js", () => stubs("findHrColleagues", "improveHrLetter"));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express();
app.use(express.json());
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put";
const CONFIG: [Method, string, string][] = [
  ["get", "/interview-offer-settings", "getHrInterviewOfferSettingsView"],
  ["put", "/interview-offer-settings", "saveHrInterviewOfferSettings"],
  ["post", "/interviews/i-1/scorecard/reopen", "reopenHrScorecard"]
];
/** The service decides by relation to the job, the interview or the offer. */
const OPEN: [Method, string, string][] = [
  ["post", "/letter-wording", "improveHrLetter"],
  ["get", "/people?q=ta", "findHrColleagues"],
  ["get", "/jobs/j-1/interview-plan", "getHrJobInterviewPlan"],
  ["put", "/jobs/j-1/interview-plan", "saveHrJobInterviewPlan"],
  ["get", "/applications/a-1/interviews", "getHrApplicationInterviews"],
  ["post", "/applications/a-1/interviews", "createHrInterview"],
  ["get", "/interviews", "listHrInterviews"],
  ["get", "/interviews/mine", "listMyHrInterviews"],
  ["put", "/interviews/i-1", "updateHrInterview"],
  ["post", "/interviews/i-1/cancel", "cancelHrInterview"],
  ["post", "/interviews/i-1/no-show", "noShowHrInterview"],
  ["post", "/interviews/i-1/remind", "remindHrInterviewer"],
  ["get", "/interviews/i-1/pack", "getHrInterviewPack"],
  ["get", "/interviews/i-1/resume", "downloadHrInterviewResume"],
  ["put", "/interviews/i-1/scorecard", "saveHrScorecardDraft"],
  ["post", "/interviews/i-1/scorecard/submit", "submitHrScorecard"],
  ["post", "/interviews/i-1/tidy-notes", "tidyHrNotes"],
  ["post", "/interviews/i-1/questions", "askHrInterviewQuestions"],
  ["get", "/applications/a-1/offers", "getHrApplicationOffers"],
  ["post", "/applications/a-1/offers", "createHrOffer"],
  ["get", "/applications/a-1/offer-options", "getHrOfferOptions"],
  ["post", "/applications/a-1/offer-advice", "adviseHrOffer"],
  ["get", "/offers", "listHrOffers"],
  ["get", "/offers/o-1", "getHrOffer"],
  ["put", "/offers/o-1", "updateHrOffer"],
  ["post", "/offers/o-1/submit", "submitHrOffer"],
  ["post", "/offers/o-1/withdraw-approval", "withdrawHrOfferApproval"],
  ["post", "/offers/o-1/revise", "reviseHrOffer"],
  ["post", "/offers/o-1/withdraw", "withdrawHrOffer"],
  ["post", "/offers/o-1/record-answer", "recordHrOfferAnswer"],
  ["post", "/offers/o-1/send", "sendHrOffer"],
  ["post", "/offers/o-1/resend", "resendHrOffer"],
  ["post", "/offers/o-1/extend", "extendHrOffer"],
  ["get", "/offers/o-1/pay", "getHrOfferPay"],
  ["get", "/offers/o-1/letter", "getHrOfferLetter"],
  ["get", "/offers/o-1/letter.pdf", "downloadHrOfferLetter"]
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring", "users:manage"];
const at = (path: string) => `/api/hr/hiring${path}`;
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(at(path)) : request(app)[method](at(path)).send(body));
const names = () => called.map(([name]) => name);

beforeEach(() => {
  Object.assign(who, { signedIn: true, id: "u-1", role: "EMPLOYEE", permissions: [], human: true });
  failing.with = null;
  called.length = 0;
});

describe("the gates", () => {
  it.each(CONFIG)("%s %s needs hr:config, a person, and a super admin or HR Admin to save settings", async (method, path, service) => {
    Object.assign(who, { role: "SUPER_ADMIN", permissions: KEYS.filter((k) => k !== "hr:config") });
    expect((await send(method, path)).status).toBe(403);
    Object.assign(who, { permissions: ["hr:config"], human: false });
    expect((await send(method, path)).status).toBe(403);
    expect(called).toEqual([]);
    Object.assign(who, { human: true, role: "HR" });
    if (service.startsWith("save")) {
      expect((await send(method, path)).body.code).toBe("HR_SETTINGS_ROLE");
      expect(called).toEqual([]);
      who.role = "HR_ADMIN";
    }
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([200, "no-store", [service]]);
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
  it("a malformed id is the 404 of an unknown one, and a HEAD never reads what is written down", async () => {
    for (const [path, code] of [["/jobs/j%201/interview-plan", "HR_JOB_NOT_FOUND"], ["/applications/a%201/offers", "HR_APPLICATION_NOT_FOUND"], ["/interviews/i%201/pack", "HR_INTERVIEW_NOT_FOUND"], ["/offers/o%201", "HR_OFFER_NOT_FOUND"], ["/OFFERS/o%201/pay", "HR_OFFER_NOT_FOUND"]]) {
      const res = await send("get", path);
      expect([res.status, res.body.code], path).toEqual([404, code]);
    }
    for (const path of ["/applications/a-1/interviews", "/interviews/i-1/pack", "/interviews/i-1/resume", "/offers/o-1", "/offers/o-1/pay", "/offers/o-1/letter", "/offers/o-1/letter.pdf"]) expect((await request(app).head(at(path))).status, path).toBe(405);
    expect(called).toEqual([]);
  });

  it("files are downloads the browser may not guess about", async () => {
    for (const path of ["/offers/o-1/letter.pdf", "/interviews/i-1/resume"]) {
      const res = await send("get", path);
      expect(res.headers["content-disposition"], path).toMatch(/^attachment/);
      expect([res.headers["x-content-type-options"], res.headers["content-type"]]).toEqual(["nosniff", "application/pdf"]);
    }
  });

  it("a form that cannot be read is 422 with the code of its kind", async () => {
    failing.with = new ZodError([{ code: "custom", path: ["pay"], message: "Check the pay.", input: undefined }]);
    Object.assign(who, { role: "SUPER_ADMIN", permissions: ["hr:config"] });
    const codes: Array<[Method, string, string]> = [
      ["put", "/interview-offer-settings", "HR_HIRING_SETTINGS_INVALID"],
      ["post", "/interviews/i-1/scorecard/submit", "HR_SCORECARD_INVALID"],
      ["post", "/interviews/i-1/tidy-notes", "HR_SCORECARD_INVALID"],
      ["put", "/interviews/i-1", "HR_INTERVIEW_INVALID"],
      ["put", "/jobs/j-1/interview-plan", "HR_INTERVIEW_INVALID"],
      ["post", "/applications/a-1/interviews", "HR_INTERVIEW_INVALID"],
      ["post", "/applications/a-1/offers", "HR_OFFER_INVALID"],
      ["post", "/offers/o-1/send", "HR_OFFER_INVALID"],
      ["post", "/letter-wording", "HR_OFFER_INVALID"]
    ];
    for (const [method, path, code] of codes) {
      const res = await send(method, path);
      expect([res.status, res.body.code], path).toEqual([422, code]);
    }
  });
});

it("reads of pay, letters sent and AI calls run out, per person", async () => {
  who.id = "u-limits";
  const until429 = async (method: Method, path: string) => {
    for (let i = 1; i <= 150; i++) {
      const res = await send(method, path);
      if (res.status === 429) return res.body.code as string;
    }
    return null;
  };
  for (const [method, path] of [["get", "/offers/o-1/pay"], ["get", "/offers/o-1/letter.pdf"], ["post", "/offers/o-1/send"], ["post", "/letter-wording"], ["post", "/interviews/i-1/tidy-notes"], ["post", "/interviews/i-1/questions"]] as const) expect(await until429(method, path), path).toMatch(/^HR_.*RATE_LIMITED$/);
  who.id = "u-other";
  expect((await send("get", "/offers/o-1/pay")).status).toBe(200);
});
