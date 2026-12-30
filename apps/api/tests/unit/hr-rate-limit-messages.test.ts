/**
 * HRMS phase 8, Task 1 (plan 8 D11 R7): each HR limiter's 429 names its own action. Before, every HR write route
 * (pre-joiners, probation, exits, exit requests, retention, payroll) spent the checklist allowance and answered
 * "Too many checklist updates in a minute", which was wrong everywhere but the checklists.
 *
 * The allowance itself is unchanged: the HR writes still share ONE bucket (60 a minute per person per workspace) and
 * the code stays HR_CHECKLIST_RATE_LIMITED; only the words follow the route. Invented ids only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE,
  HR_WRITE_RATE_LIMIT_MESSAGES,
  hrChecklistTaskRateLimit,
  hrDocumentDownloadRateLimit,
  hrDocumentUploadRateLimit,
  hrHiringPreviewRateLimit,
  hrHiringSearchRateLimit,
  hrJobDraftRateLimit,
  hrOrgSuggestRateLimit,
  hrPreJoinerConvertRateLimit,
  hrWriteRateLimit,
  type HrWriteArea
} from "../../src/middleware/hr-document-rate-limit.js";
import { hrRevealRateLimit } from "../../src/middleware/hr-reveal-rate-limit.js";
import { errorHandler } from "../../src/middleware/error.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const controller = (name: string) => readFileSync(path.resolve(here, "../../src/controllers", name), "utf8");

let seq = 0;
/** A fresh person per test, so no test spends another's allowance. */
const freshUser = () => {
  seq += 1;
  return `9d1c2b3a-1111-4222-8333-${String(seq).padStart(12, "0")}`;
};

function appWith(limiters: Record<string, express.RequestHandler>, userId: string) {
  const a = express();
  a.use((req, _res, next) => {
    req.user = { id: userId, role: "HR", permissions: [] } as never;
    next();
  });
  for (const [name, limiter] of Object.entries(limiters)) a.post(`/${name}`, limiter, (_req, res) => res.json({ ok: true }));
  a.use(errorHandler);
  return a;
}

async function exhaust(app: express.Express, route: string, times: number) {
  for (let i = 0; i < times; i += 1) expect((await request(app).post(`/${route}`)).status, `${route} ${i}`).toBe(200);
}

const AREAS = Object.keys(HR_WRITE_RATE_LIMIT_MESSAGES) as HrWriteArea[];

describe("plan 8 R7: each HR limiter's 429 names its own action", () => {
  it("every HR write area answers its own words with the shared code; only the checklist one says 'checklist'", async () => {
    expect(AREAS.sort()).toEqual(["announcements", "approvals", "assets", "benefits", "checklists", "documentRequests", "exitRequests", "exits", "hiring", "joining", "learning", "organisation", "payroll", "performance", "positions", "preJoiners", "probation", "requisitions", "retention", "salary", "services", "surveys", "training"]);
    for (const area of AREAS) {
      const app = appWith({ [area]: hrWriteRateLimit(area) }, freshUser());
      await exhaust(app, area, HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE);
      const limited = await request(app).post(`/${area}`);
      expect(limited.status, area).toBe(429);
      expect(limited.body, area).toEqual({ message: HR_WRITE_RATE_LIMIT_MESSAGES[area], code: "HR_CHECKLIST_RATE_LIMITED" });
      if (area !== "checklists") expect(limited.body.message, area).not.toMatch(/checklist/i);
    }
  }, 60_000); // Hundreds of real requests: about 7 s alone, more when the whole suite runs.

  it("the areas still share ONE allowance per person (the bucket did not change, only the words)", async () => {
    const user = freshUser();
    const app = appWith({ exits: hrWriteRateLimit("exits"), payroll: hrWriteRateLimit("payroll"), checklists: hrChecklistTaskRateLimit }, user);
    await exhaust(app, "exits", 30);
    await exhaust(app, "payroll", HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE - 30);
    const payroll = await request(app).post("/payroll");
    expect(payroll.body.message).toBe(HR_WRITE_RATE_LIMIT_MESSAGES.payroll);
    const checklist = await request(app).post("/checklists");
    expect(checklist.status).toBe(429);
    expect(checklist.body.message).toBe("Too many checklist updates in a minute. Wait a moment, then try again.");
    // Someone else is untouched.
    expect((await request(appWith({ exits: hrWriteRateLimit("exits") }, freshUser())).post("/exits")).status).toBe(200);
  });

  it("every HR limiter's words differ from every other's (downloads, uploads, reveals, conversions and the write areas)", async () => {
    const own = {
      download: [hrDocumentDownloadRateLimit, 60],
      upload: [hrDocumentUploadRateLimit, 20],
      reveal: [hrRevealRateLimit, 30],
      convert: [hrPreJoinerConvertRateLimit, 10],
      suggest: [hrOrgSuggestRateLimit, 10],
      hiringSearch: [hrHiringSearchRateLimit, 60],
      hiringPreview: [hrHiringPreviewRateLimit, 60],
      jobDraft: [hrJobDraftRateLimit, 10]
    } as const;
    const messages: string[] = [...Object.values(HR_WRITE_RATE_LIMIT_MESSAGES)];
    for (const [name, [limiter, limit]] of Object.entries(own)) {
      const app = appWith({ [name]: limiter }, freshUser());
      await exhaust(app, name, limit);
      const limited = await request(app).post(`/${name}`);
      expect(limited.status, name).toBe(429);
      messages.push(limited.body.message);
    }
    expect(new Set(messages).size).toBe(messages.length);
  });

  it("each HR write controller spends the shared allowance under its own area; only the checklists use the checklist words", () => {
    const wiring: Record<string, HrWriteArea> = {
      "hr-pre-joiners.controller.ts": "preJoiners",
      "hr-probation.controller.ts": "probation",
      "hr-exits.controller.ts": "exits",
      "hr-exit-requests.controller.ts": "exitRequests",
      "hr-retention.controller.ts": "retention",
      "hr-payroll.controller.ts": "payroll",
      "hr-organisation.controller.ts": "organisation",
      "hr-positions.controller.ts": "positions",
      "hr-requisitions.controller.ts": "requisitions",
      "hr-hiring.controller.ts": "hiring"
    };
    for (const [file, area] of Object.entries(wiring)) {
      const src = controller(file);
      expect(src, file).toContain(`hrWriteRateLimit("${area}")`);
      expect(src, file).not.toMatch(/=\s*hrChecklistTaskRateLimit\b/);
    }
    expect(controller("hr-checklists.controller.ts")).toMatch(/hrChecklistTaskRateLimit|hrWriteRateLimit\("checklists"\)/);
  });
});
