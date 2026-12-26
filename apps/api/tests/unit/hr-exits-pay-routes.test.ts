/**
 * Programme phase 8: which exit work and pay route needs what, the people-only rule, ids, HEAD, form errors, no-store, and that a page with
 * pay is not sent when its opening cannot be recorded. The services are mocked (their own access rules: hr-exits-pay-rules.test.ts and
 * integration/hr-exits-pay.integration.test.ts); the real hrmsRouter mounts everything.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const who = vi.hoisted(() => ({ id: "u-1", role: "EMPLOYEE", permissions: [] as string[], human: true }));
vi.mock("../../src/middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: who.id, name: "U", email: "u@x.io", role: who.role, permissions: who.permissions } as never;
    next();
  }
}));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { count: async () => (who.human ? 1 : 0) } } }));

const called = vi.hoisted(() => [] as string[]);
const failing = vi.hoisted(() => ({ with: null as unknown, record: false }));
const stubs = vi.hoisted(
  () =>
    (answer: object, ...names: string[]) =>
      Object.fromEntries(
        names.map((n) => [
          n,
          async () => {
            called.push(n);
            if (failing.with) throw failing.with;
            return { ...answer, ok: n };
          }
        ])
      )
);
const round = vi.hoisted(() => ({ money: null as object | null }));
const file = { name: "x.csv", text: "a\r\n" };
const work = { hr: true, exitId: "e-1", person: { id: "u-9" } };
vi.mock("../../src/services/hr-exit-work/work-view.js", () => stubs(work, "getExitWork", "listExitWork"));
vi.mock("../../src/services/hr-exit-work/my-leaving.js", () => stubs({}, "getMyLeaving"));
vi.mock("../../src/services/hr-exit-work/settings.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "getHrExitSettingsView", "saveHrExitSettings") }));
vi.mock("../../src/services/hr-exit-work/numbers.js", async (original) => ({ ...(await original<object>()), ...stubs(file, "getExitNumbers", "getExitNumbersCsv") }));
vi.mock("../../src/services/hr-exit-work/themes.js", () => stubs({}, "getExitThemes"));
vi.mock("../../src/services/hr-exit-work/clearance.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "startExitClearance", "clearExitArea", "reopenExitArea", "remindExitArea") }));
vi.mock("../../src/services/hr-exit-work/settlement.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "setExitSettlementPaid") }));
vi.mock("../../src/services/hr-exit-work/handover-view.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "getExitHandover") }));
vi.mock("../../src/services/hr-exit-work/handover.js", () => stubs({}, "saveExitHandover", "applyExitHandover", "searchHandoverPeople"));
vi.mock("../../src/services/hr-exit-work/handover-draft.js", () => stubs({}, "draftExitHandover"));
vi.mock("../../src/services/hr-pay/access.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "getHrPayAccess") }));
vi.mock("../../src/services/hr-pay/export-check.js", () => stubs({}, "checkPayExport"));
vi.mock("../../src/services/hr-pay/settings.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "getHrPaySettingsView", "saveHrPaySettings") }));
vi.mock("../../src/services/hr-pay/people.js", async (original) => ({ ...(await original<object>()), ...stubs({}, "listPayPeople") }));
vi.mock("../../src/services/hr-pay/person.js", async (original) => ({ ...(await original<object>()), ...stubs({ person: { id: "u-9" } }, "getPersonPay", "askPayChange", "askPayRemoval", "getMyPay") }));
vi.mock("../../src/services/hr-pay/rounds.js", () => stubs(round, "createPayRound", "savePayRound", "askManagers", "cancelPayRound", "submitPayRound"));
vi.mock("../../src/services/hr-pay/load.js", () => stubs({}, "loadPayFile"));
vi.mock("../../src/services/hr-pay/round-lines.js", () => stubs({}, "savePayLine", "savePayLines", "refreshPayLine"));
vi.mock("../../src/services/hr-pay/round-view.js", () => ({ ...stubs(file, "listPayRounds", "listPayLines", "exportPayLines", "viewPayRound", "savedLine"), ...stubs(round, "getPayRound") }));
vi.mock("../../src/services/hr-access-report/record-views.js", async (original) => ({
  ...(await original<object>()),
  recordHrRecordView: async () => {
    called.push("recorded");
    if (failing.record) throw new Error("no audit");
  }
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { AppError, errorHandler } = await import("../../src/middleware/error.js");
const app = express();
app.use(express.json());
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put";
type Route = [Method, string, string];
const GATED: Array<[...Route, string]> = [
  ["get", "/exits/settings", "getHrExitSettingsView", "hr:config"],
  ["put", "/exits/settings", "saveHrExitSettings", "hr:config"],
  ["get", "/exits/numbers", "getExitNumbers", "hr:view"],
  ["get", "/exits/numbers.csv", "getExitNumbersCsv", "hr:view"],
  ["post", "/exits/themes", "getExitThemes", "hr:view"],
  ["get", "/pay/settings", "getHrPaySettingsView", "hr:config"],
  ["put", "/pay/settings", "saveHrPaySettings", "hr:config"],
  ["get", "/pay/export-check", "checkPayExport", "hr:payroll"]
];
/** The service decides: by relation to the person, or by hr:view, hr:manage and hr:pay. */
const OPEN: Route[] = [
  ["get", "/exits/work", "listExitWork"],
  ["get", "/exits/me/leaving", "getMyLeaving"],
  ["get", "/exits/e-1/work", "getExitWork"],
  ["post", "/exits/e-1/clearance", "startExitClearance"],
  ["post", "/exits/e-1/clearance/IT/clear", "clearExitArea"],
  ["post", "/exits/e-1/clearance/IT/reopen", "reopenExitArea"],
  ["post", "/exits/e-1/clearance/IT/remind", "remindExitArea"],
  ["put", "/exits/e-1/settlement-paid", "setExitSettlementPaid"],
  ["get", "/exits/e-1/handover", "getExitHandover"],
  ["put", "/exits/e-1/handover", "saveExitHandover"],
  ["get", "/exits/e-1/handover/people?q=ta", "searchHandoverPeople"],
  ["post", "/exits/e-1/handover/apply", "applyExitHandover"],
  ["post", "/exits/e-1/handover/draft", "draftExitHandover"],
  ["get", "/pay/access", "getHrPayAccess"],
  ["get", "/pay/me", "getMyPay"],
  ["get", "/pay/people", "listPayPeople"],
  ["get", "/pay/people/u-9", "getPersonPay"],
  ["post", "/pay/people/u-9/changes", "askPayChange"],
  ["post", "/pay/people/u-9/removals", "askPayRemoval"],
  ["get", "/pay/rounds", "listPayRounds"],
  ["post", "/pay/rounds", "createPayRound"],
  ["get", "/pay/rounds/r-1", "getPayRound"],
  ["put", "/pay/rounds/r-1", "savePayRound"],
  ["post", "/pay/rounds/r-1/ask", "askManagers"],
  ["post", "/pay/rounds/r-1/cancel", "cancelPayRound"],
  ["post", "/pay/rounds/r-1/submit", "submitPayRound"],
  ["post", "/pay/rounds/r-1/load", "loadPayFile"],
  ["get", "/pay/rounds/r-1/lines", "listPayLines"],
  ["get", "/pay/rounds/r-1/lines.csv", "exportPayLines"],
  ["put", "/pay/rounds/r-1/lines/l-1", "savePayLine"],
  ["post", "/pay/rounds/r-1/lines/l-1/refresh", "refreshPayLine"],
  ["post", "/pay/rounds/r-1/lines/bulk", "savePayLines"]
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:config", "hr:payroll", "hr:hiring", "hr:pay", "users:manage"];
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(`/api/hr${path}`) : request(app)[method](`/api/hr${path}`).send(body));

let person = 0;
beforeEach(() => {
  // A person of their own for each test: the limiters count per person.
  Object.assign(who, { id: `u-${++person}`, role: "EMPLOYEE", permissions: [], human: true });
  Object.assign(failing, { with: null, record: false });
  called.length = 0;
  round.money = null;
});

describe("the gates of phase 8", () => {
  it.each(GATED)("%s %s (%s) needs %s", async (method, path, service, key) => {
    who.permissions = KEYS.filter((k) => k !== key && !(path === "/exits/settings" && k === "hr:view"));
    expect((await send(method, path)).status).toBe(403);
    expect(called).toEqual([]);
    Object.assign(who, { role: "HR", permissions: [key] });
    if (method === "put" && path.endsWith("/settings")) {
      expect((await send(method, path)).body.code).toBe("HR_SETTINGS_ROLE");
      expect(called).toEqual([]);
      who.role = "HR_ADMIN";
    }
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(called).toContain(service);
  });

  it.each(OPEN)("%s %s: the service decides, never cached; an agent account gets a 404", async (method, path, service) => {
    const res = await send(method, path);
    expect([res.status < 300, res.headers["cache-control"]]).toEqual([true, "no-store"]);
    expect(called).toContain(service);
    called.length = 0;
    who.human = false;
    expect((await send(method, path)).status).toBe(404);
    expect(called).toEqual([]);
  });

  it("a malformed id or area is the 404 of an unknown one, before any service", async () => {
    const long = "x".repeat(300);
    const bad: Array<[Method, string, string]> = [
      ["get", `/exits/${long}/work`, "HR_EXIT_NOT_FOUND"],
      ["post", "/exits/e-1/clearance/KITCHEN/clear", "HR_EXIT_NOT_FOUND"],
      ["get", `/pay/people/${long}`, "HR_PAY_NOT_FOUND"],
      ["get", `/pay/rounds/${long}`, "HR_PAY_NOT_FOUND"],
      ["put", `/pay/rounds/r-1/lines/${long}`, "HR_PAY_NOT_FOUND"]
    ];
    for (const [method, path, code] of bad) {
      const res = await send(method, path);
      expect([path.slice(0, 40), res.status, res.body.code]).toEqual([path.slice(0, 40), 404, code]);
    }
    expect(called).toEqual([]);
  });

  it("a file is not made for HEAD", async () => {
    who.permissions = KEYS;
    for (const path of ["/exits/numbers.csv", "/pay/rounds/r-1/lines.csv"]) expect((await request(app).head(`/api/hr${path}`)).status).toBe(405);
    expect(called).toEqual([]);
  });

  it("pay is not sent when its opening cannot be recorded", async () => {
    failing.record = true;
    for (const [method, path] of [["get", "/pay/people/u-9"], ["post", "/pay/people/u-9/changes"], ["get", "/pay/rounds/r-1/lines"], ["put", "/pay/rounds/r-1/lines/l-1"], ["post", "/pay/rounds/r-1/lines/bulk"], ["get", "/exits/e-1/work"]] as Array<[Method, string]>) {
      const res = await send(method, path);
      expect([path, res.status, JSON.stringify(res.body).includes("u-9")]).toEqual([path, 500, false]);
    }
  });

  it("a review with its budget is recorded like its lines; without money there is nothing to record", async () => {
    const all: Array<[Method, string]> = [["get", "/pay/rounds/r-1"], ["put", "/pay/rounds/r-1"], ["post", "/pay/rounds"], ["post", "/pay/rounds/r-1/ask"], ["post", "/pay/rounds/r-1/cancel"], ["post", "/pay/rounds/r-1/submit"]];
    for (const [method, path] of all) {
      called.length = 0;
      round.money = null;
      await send(method, path);
      expect([path, called.includes("recorded")]).toEqual([path, false]);
      round.money = { budget: 7_310_419 };
      expect((await send(method, path)).status).toBeLessThan(300);
      expect([path, called.at(-1)]).toEqual([path, "recorded"]);
      failing.record = true;
      const res = await send(method, path);
      expect([path, res.status, JSON.stringify(res.body).includes("7310419")]).toEqual([path, 500, false]);
      failing.record = false;
    }
  });

  it("a body with pay in it is printed nowhere: broken, refused, or failed inside", async () => {
    const printed: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { printed.push(parts.map((p) => (p instanceof Error ? `${p.message} ${p.stack}` : JSON.stringify(p))).join(" ")); }));
    const path = "/api/hr/pay/people/u-9/changes";
    await request(app).post(path).set("content-type", "application/json").send('{"pay": 7310419, "note": "Quartz-note"');
    failing.with = new ZodError([{ code: "custom", path: ["pay"], message: "Enter the pay.", input: 7_310_419 } as never]);
    await request(app).post(path).send({ pay: 7_310_419, note: "Quartz-note" });
    failing.with = new Error("INSERT 7310419 Quartz-note");
    await request(app).post(path).send({ pay: 7_310_419, note: "Quartz-note" });
    for (const spy of spies) spy.mockRestore();
    expect(printed.join("\n")).not.toMatch(/7310419|Quartz-note/);
    expect(printed.length).toBeGreaterThan(0);
  });

  it("a wrong form is 422 with its code, a refusal keeps its own, anything else says nothing", async () => {
    failing.with = new ZodError([{ code: "custom", path: ["pay"], message: "Enter the pay.", input: 1 } as never]);
    expect((await send("post", "/pay/rounds")).body).toMatchObject({ code: "HR_PAY_INVALID" });
    expect((await send("put", "/exits/e-1/handover")).body).toMatchObject({ code: "HR_EXIT_INVALID" });
    failing.with = new AppError(409, "Changed", { code: "HR_PAY_CHANGED" });
    expect((await send("post", "/pay/rounds")).body).toMatchObject({ code: "HR_PAY_CHANGED" });
    failing.with = new Error("SELECT payEnc 7310419");
    const res = await send("post", "/pay/rounds");
    expect([res.status, JSON.stringify(res.body).includes("7310419")]).toEqual([500, false]);
  });
});
