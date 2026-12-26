/**
 * Performance (programme phase 6), mounted at /api/hr/performance by hrmsRouter before /people. Open to every signed-in person: the
 * services decide by relation to the entry (services/hr-performance/entry-access.ts, visibility.ts), and an id someone may not see
 * is the 404 of an unknown one.
 *
 *   GET  /access, /mine, /inbox, /team, /link-options, /people
 *   GET, PUT /settings                                                        hr:config; PUT the super admin only
 *   GET  /cycles, /cycles/:id, /cycles/:id/entries, /spread, /export.csv      hr:view (ratings: hr:config)
 *   GET  /cycles/options; POST /cycles, /cycles/preview; PUT, DELETE /cycles/:id; PUT /cycles/:id/dates
 *   POST /cycles/:id/open, /people, /hand-over, /publish, /close              hr:config; /remind hr:manage
 *   GET  /cycles/:id/calibration; POST .../finish, .../reopen                 hr:config
 *   GET  /entries/:id; PUT .../goals, /self, /review, /peers; POST the actions in ENTRY_ACTIONS
 *   POST /entries/:id/ai/goal-wording (the person), /ai/comment, /ai/gaps (the reviewer)
 *   GET, PUT /peer-requests/:id; POST .../submit, .../decline                 the peer
 *   GET, POST /plans; GET, PUT, DELETE /plans/:id; POST .../start, /extend, /notes, /close, /read
 *
 * What is missing when something is sent is 422 with `problems` beside the message, for the form to show at its fields.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import {
  hrPerfCommentRateLimit,
  hrPerfDraftRateLimit,
  hrPerfExportRateLimit,
  hrPerfGapsRateLimit,
  hrPerfSearchRateLimit,
  hrPerfWordingRateLimit,
  hrWriteRateLimit
} from "../middleware/hr-document-rate-limit.js";
import { hrHumansOnly } from "../middleware/hr-humans-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { checkPerfReview, draftPerfReviewComment, wordPerfGoal } from "../services/hr-performance/assist.service.js";
import { changePerfFinalRating, exportPerfCycle, finishPerfCalibration, getPerfCalibration, getPerfSpread, reopenPerfCalibration } from "../services/hr-performance/calibration.service.js";
import { perfChanged, type HrPerfActor } from "../services/hr-performance/core.js";
import {
  addPerfPeople,
  changePerfCycleDates,
  closePerfCycle,
  createPerfCycle,
  getPerfCycle,
  getPerfCycleOptions,
  handOverPerfEntries,
  listPerfCycles,
  openPerfCycle,
  previewPerfCycle,
  publishPerfCycle,
  removePerfCycle,
  savePerfCycle
} from "../services/hr-performance/cycles.service.js";
import { getPerfEntry } from "../services/hr-performance/entry-view.js";
import {
  addPerfCheckIn,
  decidePerfGoalChange,
  decidePerfGoals,
  getPerfLinkOptions,
  proposePerfGoalChange,
  savePerfGoals,
  submitPerfGoals,
  withdrawPerfGoalChange,
  withdrawPerfGoals
} from "../services/hr-performance/goals.service.js";
import { getPerfCycleEntries, getPerfTeam, readText } from "../services/hr-performance/lists.js";
import { getPerfAccess, getPerfInbox, getPerfMine, searchPerfPeople } from "../services/hr-performance/mine.service.js";
import { askPerfPeers, declinePerfPeer, getPerfPeerRequest, savePerfPeer, submitPerfPeer } from "../services/hr-performance/peers.service.js";
import { closePerfPlan, createPerfPlan, extendPerfPlan, getPerfPlan, listPerfPlans, notePerfPlan, readPerfPlan, removePerfPlan, savePerfPlan, startPerfPlan } from "../services/hr-performance/plans.service.js";
import { remindPerfStep } from "../services/hr-performance/reminders.js";
import { acknowledgePerfResult, leaveOutPerfEntry, leaveOutPerfGoals, reopenPerfPart, savePerfReview, savePerfSelf, submitPerfReview, submitPerfSelf, withdrawPerfResult } from "../services/hr-performance/reviews.service.js";
import { getHrPerfSettingsView, saveHrPerfSettings } from "../services/hr-performance/settings.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const writeLimiter = hrWriteRateLimit("performance");
/** The permission before the look at the account, so somebody without it costs no read. */
const configOnly: RequestHandler[] = [requireHrAccess(permissions.HR_CONFIG), hrHumansOnly];

export const hrPerformanceRouter = Router();
hrPerformanceRouter.use(hrNoStore, hrSignedIn);

/** An id no row can have is the 404 of its kind before any read. */
const NOT_FOUND: Record<string, [message: string, code: string]> = {
  cycles: ["This review cycle was not found.", "HR_PERF_CYCLE_NOT_FOUND"],
  entries: ["This review was not found.", "HR_PERF_ENTRY_NOT_FOUND"],
  "peer-requests": ["This feedback request was not found.", "HR_PERF_REQUEST_NOT_FOUND"],
  plans: ["This improvement plan was not found.", "HR_PERF_PLAN_NOT_FOUND"]
};
hrPerformanceRouter.param("id", (req, _res, next, id: unknown) => {
  const [message, code] = NOT_FOUND[req.path.split("/")[1]?.toLowerCase()] ?? NOT_FOUND.entries;
  next(isHrRouteId(id) ? undefined : new AppError(404, message, { code }));
});
hrPerformanceRouter.param("changeId", (_req, _res, next, id: unknown) => {
  const [message, code] = NOT_FOUND.entries;
  next(isHrRouteId(id) ? undefined : new AppError(404, message, { code }));
});

/** Drafts save every few seconds: the app's own limit is for uploads of data, not for these. */
/** The longest review the contract allows is 37,000 characters of text, up to 3 bytes each in UTF-8, plus its ids and ratings. */
const DRAFT_MAX_BYTES = 160 * 1024;
const smallBody: RequestHandler = (req, _res, next) => {
  const size = Number(req.headers["content-length"] ?? Buffer.byteLength(JSON.stringify(bodyOf(req))));
  next(size > DRAFT_MAX_BYTES ? new AppError(413, "This is too much text to save at once. Shorten it and try again.", { code: "HR_PERF_INVALID" }) : undefined);
};
const drafts: RequestHandler[] = [hrPerfDraftRateLimit, smallBody];

/* ---------- Behind a permission ---------- */

hrPerformanceRouter.get("/settings", ...configOnly, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPerfSettingsView());
});
hrPerformanceRouter.put("/settings", requireHrSettings, hrHumansOnly, writeLimiter, async (req, res) => {
  res.json(await saveHrPerfSettings(hrActorOf(req), bodyOf(req)));
});

/* ---------- By relation ---------- */

hrPerformanceRouter.use(hrHumansOnly);

const READS: ReadonlyArray<[string, (actor: HrPerfActor) => Promise<unknown>]> = [
  ["/access", getPerfAccess],
  ["/mine", getPerfMine],
  ["/inbox", getPerfInbox],
  ["/cycles/options", getPerfCycleOptions]
];
for (const [path, read] of READS) {
  hrPerformanceRouter.get(path, async (req, res) => {
    nothing.parse(req.query);
    res.json(await read(hrActorOf(req)));
  });
}
hrPerformanceRouter.get("/team", async (req, res) => {
  res.json(await getPerfTeam(hrActorOf(req), req.query));
});
hrPerformanceRouter.get("/link-options", hrPerfSearchRateLimit, async (req, res) => {
  res.json(await getPerfLinkOptions(hrActorOf(req), readText(req.query.q)));
});
hrPerformanceRouter.get("/people", hrPerfSearchRateLimit, async (req, res) => {
  res.json(await searchPerfPeople(hrActorOf(req), req.query.q));
});

const versionOf = (req: Request): number => {
  const sent = req.query.version;
  if (typeof sent !== "string" || !/^\d{1,9}$/.test(sent)) throw perfChanged();
  return Number(sent);
};

/* ---------- Cycles ---------- */

hrPerformanceRouter.get("/cycles", async (req, res) => {
  res.json(await listPerfCycles(hrActorOf(req), req.query));
});
hrPerformanceRouter.post("/cycles", writeLimiter, async (req, res) => {
  res.json(await createPerfCycle(hrActorOf(req), bodyOf(req)));
});
hrPerformanceRouter.post("/cycles/preview", hrPerfSearchRateLimit, async (req, res) => {
  res.json(await previewPerfCycle(hrActorOf(req), bodyOf(req)));
});

const CYCLE_READS: ReadonlyArray<[string, (actor: HrPerfActor, id: string) => Promise<unknown>]> = [
  ["", getPerfCycle],
  ["/calibration", getPerfCalibration],
  ["/spread", getPerfSpread]
];
for (const [path, read] of CYCLE_READS) {
  hrPerformanceRouter.get(`/cycles/:id${path}`, async (req, res) => {
    nothing.parse(req.query);
    res.json(await read(hrActorOf(req), idOf(req)));
  });
}
hrPerformanceRouter.get("/cycles/:id/entries", async (req, res) => {
  res.json(await getPerfCycleEntries(hrActorOf(req), idOf(req), req.query));
});
// Without this, Express answers a HEAD with the GET below: made and audited for nothing.
hrPerformanceRouter.head("/cycles/:id/export.csv", hrRefuseHead);
hrPerformanceRouter.get("/cycles/:id/export.csv", hrPerfExportRateLimit, async (req, res) => {
  const { bytes, fileName } = await exportPerfCycle(hrActorOf(req), idOf(req), req.query.kind);
  sendHrDocument(res, bytes, "text/csv; charset=utf-8", fileName);
});
hrPerformanceRouter.delete("/cycles/:id", writeLimiter, async (req, res) => {
  await removePerfCycle(hrActorOf(req), idOf(req), versionOf(req));
  res.status(204).end();
});

type Change = (actor: HrPerfActor, id: string, body: unknown) => Promise<unknown>;
type Row = ["post" | "put", string, RequestHandler[], Change];
function mount(kind: string, rows: readonly Row[]): void {
  for (const [method, path, before, run] of rows) {
    hrPerformanceRouter[method](`/${kind}/:id${path}`, ...before, async (req, res) => {
      res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
    });
  }
}

const write = [writeLimiter];
mount("cycles", [
  ["put", "", write, savePerfCycle],
  ["put", "/dates", write, changePerfCycleDates],
  ["post", "/open", write, openPerfCycle],
  ["post", "/people", write, addPerfPeople],
  ["post", "/hand-over", write, handOverPerfEntries],
  ["post", "/publish", write, publishPerfCycle],
  ["post", "/close", write, closePerfCycle],
  ["post", "/remind", write, remindPerfStep],
  ["post", "/calibration/finish", write, finishPerfCalibration],
  ["post", "/calibration/reopen", write, reopenPerfCalibration]
]);

/* ---------- Entries ---------- */

hrPerformanceRouter.get("/entries/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getPerfEntry(hrActorOf(req), idOf(req)));
});

mount("entries", [
  ["put", "/goals", drafts, savePerfGoals],
  ["put", "/self", drafts, savePerfSelf],
  ["put", "/review", drafts, savePerfReview],
  ["post", "/final-rating", write, changePerfFinalRating],
  ["post", "/ai/goal-wording", [hrPerfWordingRateLimit], wordPerfGoal],
  ["post", "/ai/comment", [hrPerfCommentRateLimit], draftPerfReviewComment],
  ["post", "/ai/gaps", [hrPerfGapsRateLimit], checkPerfReview]
]);

/** Each of these answers with the entry as its caller sees it afterwards. */
const ENTRY_ACTIONS: ReadonlyArray<["post" | "put", string, (actor: HrPerfActor, id: string, body: unknown) => Promise<void>]> = [
  ["post", "/goals/submit", submitPerfGoals],
  ["post", "/goals/withdraw", withdrawPerfGoals],
  ["post", "/goals/decision", decidePerfGoals],
  ["post", "/goals/changes", proposePerfGoalChange],
  ["post", "/check-ins", addPerfCheckIn],
  ["post", "/self/submit", submitPerfSelf],
  ["post", "/review/submit", submitPerfReview],
  ["post", "/acknowledge", acknowledgePerfResult],
  ["put", "/peers", askPerfPeers],
  ["post", "/reopen", reopenPerfPart],
  ["post", "/leave-out", leaveOutPerfEntry],
  ["post", "/leave-goals-out", leaveOutPerfGoals],
  ["post", "/withdraw-result", withdrawPerfResult]
];
mount(
  "entries",
  ENTRY_ACTIONS.map(([method, path, run]): Row => [
    method,
    path,
    write,
    async (actor, id, body) => {
      await run(actor, id, body);
      return getPerfEntry(actor, id);
    }
  ])
);

const CHANGE_ACTIONS = { withdraw: withdrawPerfGoalChange, decision: decidePerfGoalChange };
for (const [action, run] of Object.entries(CHANGE_ACTIONS)) {
  hrPerformanceRouter.post(`/entries/:id/goals/changes/:changeId/${action}`, writeLimiter, async (req, res) => {
    await run(hrActorOf(req), idOf(req), String(req.params.changeId), bodyOf(req));
    res.json(await getPerfEntry(hrActorOf(req), idOf(req)));
  });
}

/* ---------- Feedback asked of the caller ---------- */

hrPerformanceRouter.get("/peer-requests/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getPerfPeerRequest(hrActorOf(req), idOf(req)));
});
mount("peer-requests", [
  ["put", "", drafts, savePerfPeer],
  ["post", "/submit", write, submitPerfPeer],
  ["post", "/decline", write, declinePerfPeer]
]);

/* ---------- Improvement plans ---------- */

hrPerformanceRouter.get("/plans", async (req, res) => {
  res.json(await listPerfPlans(hrActorOf(req), req.query));
});
hrPerformanceRouter.post("/plans", writeLimiter, async (req, res) => {
  res.json(await createPerfPlan(hrActorOf(req), bodyOf(req)));
});
hrPerformanceRouter.get("/plans/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getPerfPlan(hrActorOf(req), idOf(req)));
});
hrPerformanceRouter.delete("/plans/:id", writeLimiter, async (req, res) => {
  await removePerfPlan(hrActorOf(req), idOf(req), versionOf(req));
  res.status(204).end();
});
mount("plans", [
  ["put", "", write, savePerfPlan],
  ["post", "/start", write, startPerfPlan],
  ["post", "/extend", write, extendPerfPlan],
  ["post", "/notes", write, notePerfPlan],
  ["post", "/close", write, closePerfPlan],
  ["post", "/read", write, readPerfPlan]
]);

/* ---------- Errors ---------- */

const incomplete: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof AppError) || error.code !== "HR_PERF_INCOMPLETE") return next(error);
  res.status(error.statusCode).json({ message: error.message, code: error.code, problems: error.details?.problems ?? [] });
};
hrPerformanceRouter.use(incomplete, hrFormErrors("HR_PERF_INVALID"), hrRouteErrors("hr-performance"));
