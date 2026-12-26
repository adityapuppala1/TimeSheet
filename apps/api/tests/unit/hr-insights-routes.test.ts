/** The routes of the HR dashboard and reports (programme phase 9): who gets in, what is never cached, and how a wrong request is refused. */
import express from "express";
import request from "supertest";
import { permissions } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ signedIn: true, role: "EMPLOYEE", permissions: [] as string[], calls: [] as string[], refuse: "", full: false }));
vi.mock("../../src/middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireAuth: (req: { user?: unknown }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
    if (!state.signedIn) return res.status(401).json({ message: "Authentication required" });
    req.user = { id: "ana", role: state.role, permissions: state.permissions };
    next();
  }
}));
vi.mock("../../src/config/prisma.js", async (importOriginal) => ({ ...(await importOriginal<object>()), prisma: { user: { count: async () => 1 }, auditLog: { create: async () => ({}) } } }));
const pass = (_q: unknown, _s: unknown, next: () => void) => next();
vi.mock("../../src/middleware/hr-document-rate-limit.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hrInsightsAiRateLimit: pass,
  hrInsightsDownloadRateLimit: pass,
  hrInsightsReadRateLimit: (_q: unknown, s: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => (state.full ? s.status(429).json({ code: "HR_RATE_LIMITED" }) : next()),
  hrInsightsSearchRateLimit: pass,
  hrInsightsWriteRateLimit: pass
}));
const answer = (name: string) => async () => {
  state.calls.push(name);
  if (state.refuse) throw Object.assign(new Error(`Unknown column 'Secret Person'`), { code: state.refuse });
  return { name };
};
const file = (name: string) => async () => {
  state.calls.push(name);
  return { name: `${name}.csv`, bytes: Buffer.from("a,b\r\n") };
};
vi.mock("../../src/services/hr-insights/assist.js", () => ({ askHrInsights: answer("ask"), draftHrReminders: answer("drafts"), writeHrBrief: answer("brief") }));
vi.mock("../../src/services/hr-insights/personal.js", () => ({ getMyInsightCards: answer("me"), getMyInsightJobs: answer("jobs"), getMyTeamCards: answer("team") }));
vi.mock("../../src/services/hr-insights/reminders.js", () => ({ sendHrReminder: answer("remind") }));
vi.mock("../../src/services/hr-insights/deliveries.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createHrDelivery: answer("create"),
  listHrDeliveries: answer("list"),
  removeHrDelivery: answer("remove"),
  searchDeliveryPeople: answer("people"),
  setHrDeliveryActive: answer("active"),
  updateHrDelivery: answer("update")
}));
vi.mock("../../src/services/hr-insights/reports/reports.service.js", () => ({
  downloadHrDashboard: file("dashboard"),
  downloadHrReport: file("report"),
  getHrReportLibrary: answer("library"),
  getHrReportOptions: answer("options"),
  openHrInsightDashboard: answer("dashboard"),
  openHrReport: answer("open")
}));

const { hrInsightsRouter } = await import("../../src/controllers/hr-insights.controller.js");
const { requireAuth } = await import("../../src/middleware/auth.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express().use(express.json()).use("/i", requireAuth, hrInsightsRouter).use(errorHandler);

const { HR_VIEW, HR_MANAGE, HR_HIRING } = permissions;
beforeEach(() => Object.assign(state, { signedIn: true, role: "EMPLOYEE", permissions: [], calls: [], refuse: "", full: false }));

type Verb = "get" | "post" | "put" | "delete";
const asked = async (verb: Verb, path: string) => {
  const call = request(app)[verb](`/i${path}`);
  const { status, body } = await (verb === "get" ? call : call.send({}));
  return [status, body.code].filter(Boolean).join(" ");
};

describe("HR insight routes", () => {
  it("are for signed-in people and are never cached", async () => {
    const mine = await request(app).get("/i/me");
    expect([mine.status, mine.headers["cache-control"]]).toEqual([200, "no-store"]);
    state.signedIn = false;
    for (const path of ["/me", "/reports", "/dashboard", "/reports/HEADCOUNT/csv"]) expect((await request(app).get(`/i${path}`)).status, path).toBe(401);
  });

  it("ask for the key where one page belongs to one key", async () => {
    const gated: Array<[Verb, string, string[]]> = [
      ["get", "/dashboard", [HR_VIEW]],
      ["get", "/dashboard/csv", [HR_VIEW]],
      ["post", "/brief", [HR_VIEW]],
      ["post", "/brief/reminders", [HR_VIEW, HR_MANAGE]],
      ["post", "/reminders", [HR_VIEW, HR_MANAGE]],
      ["get", "/my-jobs", [HR_HIRING]]
    ];
    for (const [verb, path, keys] of gated) {
      state.permissions = [];
      expect(await asked(verb, path), path).toMatch(/^403/);
      state.permissions = keys;
      expect(await asked(verb, path), path).toBe("200");
    }
    state.permissions = [HR_VIEW];
    expect(await asked("post", "/reminders")).toMatch(/^403/);
  });

  it("leave the reports to the services, which know who may open which", async () => {
    for (const path of ["/me", "/my-team", "/reports", "/reports/HEADCOUNT", "/reports/HEADCOUNT/options", "/reports/HEADCOUNT/csv", "/deliveries", "/deliveries/people?report=HEADCOUNT&search=a"]) expect(await asked("get", path), path).toBe("200");
    expect(await asked("post", "/ask")).toBe("200");
    expect(await asked("post", "/deliveries")).toBe("201");
    expect(await asked("put", "/deliveries/abc1")).toBe("200");
    expect(await asked("post", "/deliveries/abc1/active")).toBe("200");
    expect(await asked("delete", "/deliveries/abc1")).toBe("204");
    // "people" is a page of its own, never the id of a scheduled report.
    expect(state.calls).toContain("people");
  });

  it("are limited where a page is read, before any service is asked", async () => {
    Object.assign(state, { full: true, permissions: [HR_VIEW, HR_HIRING] });
    for (const path of ["/dashboard", "/me", "/my-team", "/my-jobs", "/reports", "/deliveries", "/reports/HEADCOUNT", "/reports/HEADCOUNT/options"]) expect(await asked("get", path), path).toBe("429 HR_RATE_LIMITED");
    expect(state.calls).toEqual([]);
  });

  it("answer 404 for what does not exist, before any service is asked", async () => {
    expect(await asked("get", "/reports/SALARIES")).toBe("404 HR_REPORT_NOT_FOUND");
    expect(await asked("get", "/reports/constructor/csv")).toBe("404 HR_REPORT_NOT_FOUND");
    expect(await asked("put", "/deliveries/a%20b")).toBe("404 HR_DELIVERY_NOT_FOUND");
    expect(state.calls).toEqual([]);
  });

  it("send a CSV as a download, and only to GET", async () => {
    const csv = await request(app).get("/i/reports/HEADCOUNT/csv");
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("attachment");
    expect(csv.headers["cache-control"]).toContain("no-store");
    state.calls = [];
    state.permissions = [HR_VIEW];
    for (const path of ["/reports/HEADCOUNT/csv", "/dashboard/csv"]) expect((await request(app).head(`/i${path}`)).status, path).toBe(405);
    expect(state.calls).toEqual([]);
  });

  it("refuse a query nobody asked for", async () => {
    for (const path of ["/me?userId=ben", "/reports?all=1", "/deliveries?ownerId=ben"]) expect(await asked("get", path), path).toBe("422 HR_INSIGHTS_INVALID");
  });

  it("never pass on what a driver said", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.refuse = "P2022";
    const { status, body } = await request(app).get("/i/me");
    expect(status).toBe(500);
    expect(JSON.stringify([body, log.mock.calls])).not.toContain("Secret Person");
    log.mockRestore();
  });
});
