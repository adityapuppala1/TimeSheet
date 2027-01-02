/**
 * Programme phase 7: which support route needs what, the people-only rule, ids, multipart bodies, HEAD and the limiters. The services
 * are mocked (their own access rules run on a real database in tests/integration/hr-support.integration.test.ts).
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pdfFile } from "../helpers/hr-resume-files.js";

const who = vi.hoisted(() => ({ signedIn: true, role: "EMPLOYEE", permissions: [] as string[], human: true, on: true }));
vi.mock("../../src/middleware/auth.js", async (importOriginal) => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      if (!who.signedIn) return next(new Err(401, "Unauthorized"));
      req.user = { id: "u-1", name: "U", email: "u@x.io", role: who.role, permissions: who.permissions } as never;
      next();
    }
  };
});
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { count: async () => (who.human ? 1 : 0) } } }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    assertHrmsModuleEnabled: async () => {
      if (!who.on) throw new Err(403, "Off", { code: "HRMS_MODULE_OFF" });
    }
  };
});
const called = vi.hoisted(() => [] as Array<[string, unknown[]]>);
const stubs = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((n) => [n, async (...args: unknown[]) => (called.push([n, args.slice(1)]), { ok: n })])));
const fileStub = vi.hoisted(() => (name: string) => ({ [name]: async (...args: unknown[]) => (called.push([name, args.slice(1)]), { bytes: Buffer.from("%PDF-x"), mime: "application/pdf", name: "a.pdf" }) }));
const some = vi.hoisted(() => (names: object) => async (importOriginal: () => Promise<object>) => ({ ...(await importOriginal()), ...names }));
vi.mock("../../src/services/hr-helpdesk/cases.service.js", some({ ...stubs("getHrHelpAccess", "getHrHelpOptions", "raiseHrCase", "replyHrCase", "updateHrCase", "resolveHrCase", "closeHrCase", "reopenHrCase", "rateHrCase"), ...fileStub("openHrCaseFile") }));
vi.mock("../../src/services/hr-helpdesk/case-views.js", some(stubs("getHrCase", "listHrCases", "listMyHrCases")));
vi.mock("../../src/services/hr-helpdesk/case-numbers.js", some(stubs("getHrCaseNumbers")));
vi.mock("../../src/services/hr-helpdesk/case-ai.js", some(stubs("askHrPolicies", "draftHrCaseReply", "suggestHrCaseCategory")));
vi.mock("../../src/services/hr-helpdesk/settings.js", some(stubs("getHrHelpdeskSettingsView", "saveHrHelpdeskSettings")));
vi.mock("../../src/services/hr-private-cases/committee.js", some(stubs("getCommitteeSettings", "addCommitteeMember", "removeCommitteeMember", "savePrivateSettings", "updateCommitteeMember")));
vi.mock(
  "../../src/services/hr-private-cases/reports.service.js",
  some({
    ...stubs("getPrivateHome", "raisePrivateReport", "searchPrivatePeople", "getPrivateReport", "replyPrivateReport", "startPrivateReport", "setPrivateAbout", "setPrivateProgress", "closePrivateReport", "reopenPrivateReport", "letIntoPrivateReport", "resendPrivateReport", "unlockPrivatePages"),
    ...fileStub("openPrivateFile")
  })
);
vi.mock("../../src/services/hr-expenses/settings.js", some(stubs("getHrExpenseSettingsView", "saveHrExpenseSettings")));
vi.mock("../../src/services/hr-expenses/numbers.js", some(stubs("getHrExpenseNumbers")));
vi.mock("../../src/services/hr-expenses/receipt-ai.js", some(stubs("readHrReceipt", "readHrReceiptUpload", "readHrScannedReceipt")));
vi.mock("../../src/services/hr-expenses/claim-views.js", some(stubs("getHrExpense", "listHrExpenses")));
vi.mock(
  "../../src/services/hr-expenses/batches.service.js",
  some({ ...stubs("cancelHrExpenseBatch", "createHrExpenseBatch", "getHrExpenseBatch", "listHrExpenseBatches", "payHrExpenseBatch"), hrExpenseBatchCsv: async () => (called.push(["hrExpenseBatchCsv", []]), { name: "EXB-0001.csv", text: "Batch" }) })
);
vi.mock(
  "../../src/services/hr-expenses/claims.service.js",
  some({ ...stubs("addHrReceipt", "createHrExpense", "deleteHrExpense", "getHrExpenseAccess", "getHrExpenseOptions", "previewHrExpensePath", "removeHrReceipt", "returnHrExpense", "saveHrExpense", "submitHrExpense", "withdrawHrExpense"), ...fileStub("openHrReceipt") })
);
vi.mock("../../src/services/hr-support/ticks.js", () => ({ tellWhoLostTheirReaders: () => called.push(["tellWhoLostTheirReaders", []]) }));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express();
app.use(express.json());
app.use("/", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put" | "patch" | "delete";
const CONFIG: [Method, string, string][] = [
  ["put", "/help/settings", "saveHrHelpdeskSettings"],
  ["post", "/help/committee", "addCommitteeMember"],
  ["patch", "/help/committee/m-1", "updateCommitteeMember"],
  ["delete", "/help/committee/m-1", "removeCommitteeMember"],
  ["put", "/help/committee/settings", "savePrivateSettings"],
  ["put", "/expenses/settings", "saveHrExpenseSettings"]
];
/** The service decides by relation. */
const OPEN: [Method, string, string][] = [
  ["get", "/help/access", "getHrHelpAccess"],
  ["get", "/help/options", "getHrHelpOptions"],
  ["get", "/help/committee", "getCommitteeSettings"],
  ["get", "/help/my-cases", "listMyHrCases"],
  ["get", "/help/cases", "listHrCases"],
  ["get", "/help/numbers", "getHrCaseNumbers"],
  ["get", "/help/cases/c-1", "getHrCase"],
  ["get", "/help/cases/c-1/files/f-1", "openHrCaseFile"],
  ["patch", "/help/cases/c-1", "updateHrCase"],
  ["post", "/help/cases/c-1/resolve", "resolveHrCase"],
  ["post", "/help/cases/c-1/close", "closeHrCase"],
  ["post", "/help/cases/c-1/reopen", "reopenHrCase"],
  ["post", "/help/cases/c-1/draft-reply", "draftHrCaseReply"],
  ["put", "/help/cases/c-1/rating", "rateHrCase"],
  ["post", "/help/ask", "askHrPolicies"],
  ["post", "/help/suggest-category", "suggestHrCaseCategory"],
  ["get", "/private-cases", "getPrivateHome"],
  ["post", "/private-cases/people", "searchPrivatePeople"],
  ["get", "/private-cases/r-1", "getPrivateReport"],
  ["get", "/private-cases/r-1/files/f-1", "openPrivateFile"],
  ["post", "/private-cases/r-1/start", "startPrivateReport"],
  ["post", "/private-cases/r-1/close", "closePrivateReport"],
  ["post", "/private-cases/r-1/reopen", "reopenPrivateReport"],
  ["post", "/private-cases/r-1/let-in", "letIntoPrivateReport"],
  ["post", "/private-cases/r-1/resend", "resendPrivateReport"],
  ["put", "/private-cases/r-1/about", "setPrivateAbout"],
  ["put", "/private-cases/r-1/progress", "setPrivateProgress"],
  ["get", "/expenses/access", "getHrExpenseAccess"],
  ["get", "/expenses/options", "getHrExpenseOptions"],
  ["get", "/expenses", "listHrExpenses"],
  ["get", "/expenses/numbers", "getHrExpenseNumbers"],
  ["post", "/expenses", "createHrExpense"],
  ["get", "/expenses/batches", "listHrExpenseBatches"],
  ["post", "/expenses/batches", "createHrExpenseBatch"],
  ["get", "/expenses/batches/b-1", "getHrExpenseBatch"],
  ["get", "/expenses/batches/b-1.csv", "hrExpenseBatchCsv"],
  ["post", "/expenses/batches/b-1/paid", "payHrExpenseBatch"],
  ["post", "/expenses/batches/b-1/cancel", "cancelHrExpenseBatch"],
  ["get", "/expenses/e-1", "getHrExpense"],
  ["put", "/expenses/e-1", "saveHrExpense"],
  ["post", "/expenses/e-1/submit", "submitHrExpense"],
  ["post", "/expenses/e-1/withdraw", "withdrawHrExpense"],
  ["post", "/expenses/e-1/return", "returnHrExpense"],
  ["post", "/expenses/e-1/path", "previewHrExpensePath"],
  ["post", "/expenses/e-1/read-receipt", "readHrReceipt"],
  ["get", "/expenses/e-1/receipts/x-1", "openHrReceipt"],
  ["delete", "/expenses/e-1/receipts/x-1", "removeHrReceipt"]
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring", "users:manage"];
const send = (method: Method, path: string) => (method === "get" ? request(app).get(path) : request(app)[method](path).send({}));
const names = () => called.map(([name]) => name);
const PDF = pdfFile([["Hotel"]]);

beforeEach(() => {
  Object.assign(who, { signedIn: true, role: "EMPLOYEE", permissions: [], human: true, on: true });
  called.length = 0;
});

describe("the gates", () => {
  it.each(CONFIG)("%s %s needs hr:config and an active super admin or HR Admin; the committee's members, a super admin", async (method, path, service) => {
    Object.assign(who, { role: "SUPER_ADMIN", permissions: KEYS.filter((k) => k !== "hr:config") });
    expect((await send(method, path)).status).toBe(403);
    Object.assign(who, { role: "HR", permissions: KEYS });
    expect((await send(method, path)).body.code).toBe("HR_SETTINGS_ROLE");
    Object.assign(who, { role: "HR_ADMIN", permissions: ["hr:config"] });
    if (service.endsWith("CommitteeMember")) {
      expect((await send(method, path)).body.code).toBe("SETTING_SUPER_ADMIN_ONLY");
      expect(called).toEqual([]);
      who.role = "SUPER_ADMIN";
    }
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()[0]]).toEqual([200, "no-store", service]);
  });

  it("settings are read with hr:view or hr:config, and nothing else", async () => {
    for (const path of ["/help/settings", "/expenses/settings"]) {
      who.permissions = KEYS.filter((k) => k !== "hr:config" && k !== "hr:view");
      expect((await send("get", path)).status).toBe(403);
      for (const key of ["hr:view", "hr:config"]) {
        who.permissions = [key];
        expect((await send("get", path)).status).toBe(200);
      }
    }
  });

  it.each(OPEN)("%s %s is for any signed-in person, never an agent", async (method, path, service) => {
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    Object.assign(who, { signedIn: true, human: false });
    expect((await send(method, path)).status).toBe(404);
    expect(called).toEqual([]);
    who.human = true;
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([200, "no-store", [service]]);
  });

  it("answers without a body: an unlock, and a deleted draft", async () => {
    expect((await send("post", "/private-cases/unlock")).status).toBe(204);
    expect((await send("delete", "/expenses/e-1")).status).toBe(204);
    expect(names()).toEqual(["unlockPrivatePages", "deleteHrExpense"]);
  });

  it("an id no row can have is the 404 of its kind, before the service", async () => {
    const bad = "x".repeat(200);
    expect((await send("get", `/help/cases/${bad}`)).body.code).toBe("HR_CASE_NOT_FOUND");
    expect((await send("get", `/private-cases/${bad}`)).body.code).toBe("HR_PRIVATE_NOT_FOUND");
    expect((await send("get", `/expenses/${bad}`)).body.code).toBe("HR_EXPENSE_NOT_FOUND");
    expect(called).toEqual([]);
  });

  it("HEAD never opens a case, a report or a file", async () => {
    for (const path of ["/help/cases/c-1", "/help/cases/c-1/files/f-1", "/private-cases/r-1", "/private-cases/r-1/files/f-1", "/expenses/e-1/receipts/x-1", "/expenses/batches/b-1.csv"]) await request(app).head(path);
    expect(called).toEqual([]);
  });

  it("after a member left, whoever lost their readers is told", async () => {
    Object.assign(who, { role: "SUPER_ADMIN", permissions: ["hr:config"] });
    await send("delete", "/help/committee/m-1");
    expect(names()).toEqual(["removeCommitteeMember", "tellWhoLostTheirReaders"]);
  });
});

describe("taking a receipt off a claim", () => {
  it("is DELETE /expenses/:id/receipts/:receiptId, and there is no path through the line", async () => {
    await send("delete", "/expenses/e-1/receipts/x-1").expect(200);
    expect(called).toEqual([["removeHrReceipt", ["e-1", "x-1"]]]);
    called.length = 0;
    await send("delete", "/expenses/e-1/lines/l-1/receipts/x-1").expect(404);
    expect(called).toEqual([]);
  });
});

describe("messages with files", () => {
  const MULTI: [string, string][] = [["/help/cases", "raiseHrCase"], ["/help/cases/c-1/replies", "replyHrCase"], ["/private-cases", "raisePrivateReport"], ["/private-cases/r-1/replies", "replyPrivateReport"]];

  it.each(MULTI)("POST %s takes data and up to five files", async (path, service) => {
    const res = await request(app).post(path).field("data", JSON.stringify({ text: "Hi" })).attach("files", PDF, "a.pdf").attach("files", PDF, "b.pdf");
    expect([res.status, names()]).toEqual([200, [service]]);
    const args = called[0][1];
    expect(args.at(-2)).toEqual({ text: "Hi" });
    expect((args.at(-1) as Array<{ originalName: string }>).map((f) => f.originalName)).toEqual(["a.pdf", "b.pdf"]);
    // Wiped once it was answered.
    expect((args.at(-1) as Array<{ buffer: Buffer }>)[0].buffer.every((b) => b === 0)).toBe(true);
    called.length = 0;
    expect((await request(app).post(path).field("data", "{}")).status).toBe(200);
    called.length = 0;
    let six = request(app).post(path).field("data", "{}");
    for (let i = 0; i < 6; i += 1) six = six.attach("files", PDF, `${i}.pdf`);
    const many = await six;
    expect([many.status, called]).toEqual([422, []]);
  });

  it("refuses another body, field or broken data", async () => {
    for (const res of [
      await request(app).post("/help/cases").send({ data: "{}" }),
      await request(app).post("/help/cases").field("data", "{"),
      await request(app).post("/help/cases").field("other", "{}"),
      await request(app).post("/help/cases").field("data", "{}").attach("photo", PDF, "a.pdf")
    ])
      expect(res.status).toBe(422);
    expect(called).toEqual([]);
  });

  it("a file over 10 MB is 413, before the service", async () => {
    const res = await request(app).post("/private-cases").field("data", "{}").attach("files", Buffer.alloc(10 * 1024 * 1024 + 1), "a.pdf");
    expect([res.status, res.body.code, called]).toEqual([413, "HR_SUPPORT_FILE_TOO_LARGE", []]);
  });

  it("one receipt is uploaded to a line, or only read, and is needed", async () => {
    const up = await request(app).post("/expenses/e-1/lines/l-1/receipts").attach("file", PDF, "r.pdf");
    expect([up.status, names(), called[0][1].slice(0, 2)]).toEqual([200, ["addHrReceipt"], ["e-1", "l-1"]]);
    called.length = 0;
    const read = await request(app).post("/expenses/e-1/read-file").field("data", JSON.stringify({ categoryId: null })).attach("file", PDF, "r.pdf");
    expect([read.status, names(), called[0][1].slice(0, 2)]).toEqual([200, ["readHrReceiptUpload"], ["e-1", { categoryId: null }]]);
    called.length = 0;
    expect((await request(app).post("/expenses/e-1/read-file").field("data", "{}")).body.code).toBe("HR_SUPPORT_FILE_INVALID");
    expect((await request(app).post("/expenses/e-1/lines/l-1/receipts").attach("file", PDF, "a.pdf").attach("file", PDF, "b.pdf")).status).toBe(422);
    expect(called).toEqual([]);
  });

  it("a scanned receipt is read without a claim, under the same guards", async () => {
    const data = JSON.stringify({ categoryId: "travel" });
    const read = await request(app).post("/expenses/read-file").field("data", data).attach("file", PDF, "r.pdf");
    expect([read.status, names(), called[0][1][0]]).toEqual([200, ["readHrScannedReceipt"], { categoryId: "travel" }]);
    called.length = 0;
    expect((await request(app).post("/expenses/read-file").field("data", data)).body.code).toBe("HR_SUPPORT_FILE_INVALID");
    expect((await request(app).post("/expenses/read-file").field("data", data).attach("file", Buffer.alloc(10 * 1024 * 1024 + 1), "a.jpg")).body.code).toBe("HR_SUPPORT_FILE_TOO_LARGE");
    who.on = false;
    expect((await request(app).post("/expenses/read-file").field("data", data).attach("file", PDF, "r.pdf")).body.code).toBe("HRMS_MODULE_OFF");
    who.on = true;
    who.human = false;
    expect((await request(app).post("/expenses/read-file").field("data", data).attach("file", PDF, "r.pdf")).status).toBe(404);
    who.human = true;
    who.signedIn = false;
    expect((await request(app).post("/expenses/read-file").field("data", data).attach("file", PDF, "r.pdf")).status).toBe(401);
    expect(called).toEqual([]);
  });

  it("a module that is off refuses a new case and a receipt before it reads the body; a private reply still goes", async () => {
    who.on = false;
    expect((await request(app).post("/help/cases").field("data", "{}")).body.code).toBe("HRMS_MODULE_OFF");
    expect((await request(app).post("/expenses/e-1/read-file").field("data", "{}").attach("file", PDF, "r.pdf")).body.code).toBe("HRMS_MODULE_OFF");
    expect((await request(app).post("/private-cases/r-1/replies").field("data", "{}")).status).toBe(200);
  });
});
