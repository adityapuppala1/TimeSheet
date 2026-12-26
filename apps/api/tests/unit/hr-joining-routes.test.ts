/**
 * Programme phase 5: which joining and asset route needs what, the people-only rule, fixed paths beside `/:id`, ids, HEAD, form errors and
 * the limiters. The services are mocked (their own access rules are in hr-joining.test.ts, hr-letters.test.ts and hr-assets.test.ts); the
 * real hrmsRouter mounts everything.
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
            called.push([n, args]);
            if (failing.with) throw failing.with;
            return { ok: n };
          }
        ])
      )
);
vi.mock("../../src/services/hr-joining/background.js", () => stubs("addHrBackgroundReport", "getHrBackgroundCheck", "saveHrBackgroundCheck"));
vi.mock("../../src/services/hr-joining/hr-portal.js", () => stubs("answerHrJoinerQuestion", "endHrJoinerAccess", "getHrJoinerPortal", "listHrJoinerQuestions", "sendBackHrJoinerDetails", "sendHrJoinerLink"));
vi.mock("../../src/services/hr-joining/numbers.js", () => stubs("getHrJoiningNumbers"));
vi.mock("../../src/services/hr-joining/plan.js", () => stubs("getHrJoiningPlan", "getMyHrJoiners", "getMyHrJoiningPlan", "markHrJoiningGoal", "saveHrJoiningPlan", "searchHrPlanColleagues"));
vi.mock("../../src/services/hr-joining/settings.js", () => stubs("getHrJoiningSettings", "getHrJoiningSettingsView", "saveHrJoiningSettings"));
vi.mock("../../src/services/hr-letters/letters.service.js", () => ({
  ...stubs("createHrLetter", "getHrLetter", "issueHrLetter", "listHrLetters", "removeHrLetter", "reviseHrLetter", "updateHrLetter"),
  downloadHrLetter: async () => (called.push(["downloadHrLetter", []]), { bytes: Buffer.from("%PDF-x"), fileName: "Letter.pdf" })
}));
vi.mock("../../src/services/hr-assets/access.js", async (original) => ({ ...(await original<object>()), hrAssetWorker: async () => undefined }));
vi.mock("../../src/services/hr-assets/holders.js", () => stubs("searchHrAssetHolders"));
vi.mock("../../src/services/hr-assets/moves.js", () => stubs("confirmHrAsset", "issueHrAsset", "moveHrAsset", "remindHrAsset", "reserveHrAsset", "returnHrAsset"));
vi.mock("../../src/services/hr-assets/register.js", () => stubs("createHrAsset", "importHrAssets", "removeHrAsset", "updateHrAsset"));
vi.mock("../../src/services/hr-assets/settings.js", () => stubs("archiveHrAssetType", "getHrAssetSettings", "getHrAssetSettingsView", "saveHrAssetSettings", "saveHrAssetType"));
vi.mock("../../src/services/hr-assets/views.js", () => ({
  ...stubs("getHrAsset", "getHrJoinerAssets", "getHrPersonAssets", "getMyHrAssets", "listHrAssets"),
  exportHrAssets: async () => (called.push(["exportHrAssets", []]), "Code\r\n")
}));

const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = express();
app.use(express.json());
app.use("/api/hr", hrmsRouter);
app.use(errorHandler);

type Method = "get" | "post" | "put" | "delete";
type Route = [Method, string, string];
const CONFIG: Route[] = [
  ["get", "/joining/settings", "getHrJoiningSettingsView"],
  ["put", "/joining/settings", "saveHrJoiningSettings"],
  ["get", "/assets/settings", "getHrAssetSettingsView"],
  ["put", "/assets/settings", "saveHrAssetSettings"],
  ["post", "/assets/types", "saveHrAssetType"],
  ["put", "/assets/types/t-1", "saveHrAssetType"],
  ["post", "/assets/types/t-1/archive", "archiveHrAssetType"]
];
/** The service decides: by relation to the person, or by hr:view and hr:manage. */
const OPEN: Route[] = [
  ["get", "/joining/numbers", "getHrJoiningNumbers"],
  ["get", "/joining/questions", "listHrJoinerQuestions"],
  ["post", "/joining/questions/q-1/answer", "answerHrJoinerQuestion"],
  ["get", "/joining/my-joiners", "getMyHrJoiners"],
  ["get", "/joining/my-plan", "getMyHrJoiningPlan"],
  ["get", "/joining/letters/l-1", "getHrLetter"],
  ["put", "/joining/letters/l-1", "updateHrLetter"],
  ["post", "/joining/letters/l-1/issue", "issueHrLetter"],
  ["post", "/joining/letters/l-1/revise", "reviseHrLetter"],
  ["get", "/joining/letters/l-1/letter.pdf", "downloadHrLetter"],
  ["get", "/joining/joiners/j-1/portal", "getHrJoinerPortal"],
  ["post", "/joining/joiners/j-1/link", "sendHrJoinerLink"],
  ["post", "/joining/joiners/j-1/end-access", "endHrJoinerAccess"],
  ["post", "/joining/joiners/j-1/send-back", "sendBackHrJoinerDetails"],
  ...(["joiners", "people"] as const).flatMap((w): Route[] => [
    ["get", `/joining/${w}/p-1/plan`, "getHrJoiningPlan"],
    ["put", `/joining/${w}/p-1/plan`, "saveHrJoiningPlan"],
    ["get", `/joining/${w}/p-1/plan/colleagues?q=ta`, "searchHrPlanColleagues"],
    ["post", `/joining/${w}/p-1/plan/goals/g-1`, "markHrJoiningGoal"],
    ["get", `/joining/${w}/p-1/background-check`, "getHrBackgroundCheck"],
    ["put", `/joining/${w}/p-1/background-check`, "saveHrBackgroundCheck"],
    ["get", `/joining/${w}/p-1/letters`, "listHrLetters"],
    ["post", `/joining/${w}/p-1/letters`, "createHrLetter"]
  ]),
  ["get", "/assets", "listHrAssets"],
  ["post", "/assets", "createHrAsset"],
  ["post", "/assets/import", "importHrAssets"],
  ["get", "/assets/export.csv", "exportHrAssets"],
  ["get", "/assets/holders?q=ta", "searchHrAssetHolders"],
  ["get", "/assets/mine", "getMyHrAssets"],
  ["post", "/assets/mine/i-1/confirm", "confirmHrAsset"],
  ["get", "/assets/people/u-2", "getHrPersonAssets"],
  ["get", "/assets/joiners/j-1", "getHrJoinerAssets"],
  ["get", "/assets/a-1", "getHrAsset"],
  ["put", "/assets/a-1", "updateHrAsset"],
  ["post", "/assets/a-1/reserve", "reserveHrAsset"],
  ["post", "/assets/a-1/issue", "issueHrAsset"],
  ["post", "/assets/a-1/return", "returnHrAsset"],
  ["post", "/assets/a-1/remind", "remindHrAsset"],
  ...(["release", "repair", "restock", "lose", "retire"] as const).map((a): Route => ["post", `/assets/a-1/${a}`, "moveHrAsset"])
];
const KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring", "users:manage"];
const at = (path: string) => `/api/hr${path}`;
const send = (method: Method, path: string, body: object = {}) => (method === "get" ? request(app).get(at(path)) : request(app)[method](at(path)).send(body));
const names = () => called.map(([name]) => name);

let person = 0;
beforeEach(() => {
  // A person of their own for each test: the limiters count per person.
  Object.assign(who, { signedIn: true, id: `u-${++person}`, role: "EMPLOYEE", permissions: [], human: true });
  failing.with = null;
  called.length = 0;
});

describe("the gates", () => {
  it.each(CONFIG)("%s %s needs hr:config, and a super admin or HR Admin to write; an agent account gets the 404 of an unknown page", async (method, path, service) => {
    Object.assign(who, { role: "SUPER_ADMIN", permissions: KEYS.filter((k) => k !== "hr:config") });
    expect((await send(method, path)).status).toBe(403);
    Object.assign(who, { permissions: ["hr:config"], human: false });
    expect((await send(method, path)).status).toBe(404);
    expect(called).toEqual([]);
    Object.assign(who, { human: true, role: "HR" });
    if (method !== "get") {
      expect((await send(method, path)).body.code).toBe("HR_SETTINGS_ROLE");
      expect(called).toEqual([]);
      who.role = "HR_ADMIN";
    }
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([200, "no-store", [service]]);
  });

  it.each(OPEN)("%s %s: the service decides; an agent account gets a 404", async (method, path, service) => {
    Object.assign(who, { human: false, permissions: KEYS });
    expect([(await send(method, path)).status, called.length]).toEqual([404, 0]);
    who.signedIn = false;
    expect((await send(method, path)).status).toBe(401);
    Object.assign(who, { signedIn: true, human: true, permissions: [] });
    const res = await send(method, path);
    expect([res.status, res.headers["cache-control"], names()]).toEqual([200, "no-store", [service]]);
  });

  it("a DELETE hands on what the caller had seen, and answers with nothing", async () => {
    for (const [path, service] of [["/joining/letters/l-1", "removeHrLetter"], ["/assets/a-1", "removeHrAsset"]]) {
      called.length = 0;
      const res = await send("delete", path, { seen: 4 });
      expect([res.status, res.text]).toEqual([204, ""]);
      expect(called).toEqual([[service, [expect.objectContaining({ id: who.id }), path.split("/").at(-1), { seen: 4 }]]]);
    }
  });

  it("a move names itself", async () => {
    await send("post", "/assets/a-1/lose", { seen: 1 });
    expect(called[0][1].slice(1)).toEqual(["lose", "a-1", { seen: 1 }]);
  });
});

describe("answers", () => {
  it("a malformed id and an unknown kind of person are the 404 of an unknown one", async () => {
    for (const [path, code] of [["/joining/letters/l%201", "HR_PERSON_NOT_FOUND"], ["/joining/joiners/j%201/portal", "HR_PERSON_NOT_FOUND"], ["/joining/managers/u-1/plan", "HR_PERSON_NOT_FOUND"], ["/assets/a%201", "HR_ASSET_NOT_FOUND"], ["/assets/people/u%201", "HR_ASSET_NOT_FOUND"]]) {
      const res = await send("get", path);
      expect([res.status, res.body.code], path).toEqual([404, code]);
    }
    expect(called).toEqual([]);
  });

  it("files are downloads the browser may not guess about, and a HEAD opens none", async () => {
    for (const [path, type] of [["/joining/letters/l-1/letter.pdf", "application/pdf"], ["/assets/export.csv", "text/csv; charset=utf-8"]]) {
      expect((await request(app).head(at(path))).status, path).toBe(405);
      const res = await send("get", path);
      expect(res.headers["content-disposition"], path).toMatch(/^attachment/);
      expect([res.headers["x-content-type-options"], res.headers["content-type"]]).toEqual(["nosniff", type]);
    }
    expect(called).toHaveLength(2);
  });

  it("a form that cannot be read is 422 with the code of its area", async () => {
    failing.with = new ZodError([{ code: "custom", path: ["seen"], message: "Check the form.", input: undefined }]);
    for (const [path, code] of [["/joining/letters/l-1", "HR_JOINING_INVALID"], ["/assets/a-1", "HR_ASSET_INVALID"]]) {
      const res = await send("put", path);
      expect([res.status, res.body.code], path).toEqual([422, code]);
    }
  });
});

it("mails, searches, letters, exports, imports and writes run out, per person", async () => {
  const until429 = async (method: Method, path: string) => {
    for (let i = 1; i <= 400; i++) {
      const res = await send(method, path);
      if (res.status === 429) return res.body.code as string;
    }
    return null;
  };
  const LIMITED: [Method, string][] = [
    ["post", "/joining/joiners/j-1/link"],
    ["get", "/assets/holders?q=ta"],
    ["get", "/joining/letters/l-1"],
    ["get", "/assets/export.csv"],
    ["post", "/assets/import"],
    ["put", "/joining/people/p-1/plan"],
    ["put", "/assets/a-1"]
  ];
  for (const [method, path] of LIMITED) expect(await until429(method, path), path).toMatch(/^HR_.*RATE_LIMITED$/);
  who.id = "u-another";
  for (const [method, path] of LIMITED) expect((await send(method, path)).status, path).toBe(200);
}, 60_000);
