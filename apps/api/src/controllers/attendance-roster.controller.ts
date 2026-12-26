/**
 * The weekly roster (programme phase 9 D22 to D30), mounted at /api/attendance/roster by app.ts before /api/attendance. Open to every
 * signed-in person: the services decide by relation (services/attendance-roster/).
 *
 *   GET  /status, /my?week=, /teams, /board?managerId=&week=, /swap-options?date=, /swaps?scope=
 *   PUT  /board (the draft), /needs;  POST /board/publish, /board/discard, /board/clear   who plans the team
 *   POST /swaps; POST /swaps/:id/answer, /decide, /withdraw
 */
import { Router, type ErrorRequestHandler, type Request } from "express";
import { ZodError } from "zod";
import { hrStrictObject, rosterDayQuerySchema, rosterMyQuerySchema } from "@timesheet/shared";
import { requireAuth } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { rosterWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getMyRoster, getRosterBoard, getRosterStatus, getRosterTeams } from "../services/attendance-roster/board.js";
import { clearRosterWeek, discardRosterDraft, publishRosterWeek, saveRosterDraft, saveRosterNeeds } from "../services/attendance-roster/plan.js";
import { rosterBusy, swapNotFound, wrongWeek, type RosterActor } from "../services/attendance-roster/shared.js";
import { answerRosterSwap, askRosterSwap, decideRosterSwap, getSwapOptions, listRosterSwaps, withdrawRosterSwap } from "../services/attendance-roster/swaps.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, isHrRouteId } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const attendanceRosterRouter = Router();
attendanceRosterRouter.use(hrNoStore, requireAuth, hrSupportPeopleOnly);
attendanceRosterRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : swapNotFound());
});

/* ---------- Reading ---------- */

attendanceRosterRouter.get("/status", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getRosterStatus(hrActorOf(req)));
});
attendanceRosterRouter.get("/my", async (req, res) => {
  res.json(await getMyRoster(hrActorOf(req), rosterMyQuerySchema.parse(req.query).week));
});
attendanceRosterRouter.get("/teams", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getRosterTeams(hrActorOf(req)));
});
attendanceRosterRouter.get("/board", async (req, res) => {
  res.json(await getRosterBoard(hrActorOf(req), req.query));
});
attendanceRosterRouter.get("/swap-options", async (req, res) => {
  res.json(await getSwapOptions(hrActorOf(req), rosterDayQuerySchema.parse(req.query).date));
});
attendanceRosterRouter.get("/swaps", async (req, res) => {
  res.json(await listRosterSwaps(hrActorOf(req), req.query));
});

/* ---------- Writing ---------- */

attendanceRosterRouter.use(rosterWriteRateLimit);

type Write = (actor: RosterActor, body: unknown) => Promise<unknown>;
const PLANNING: ReadonlyArray<["put" | "post", string, Write]> = [
  ["put", "/board", saveRosterDraft],
  ["post", "/board/publish", publishRosterWeek],
  ["post", "/board/discard", discardRosterDraft],
  ["post", "/board/clear", clearRosterWeek],
  ["put", "/needs", saveRosterNeeds]
];
for (const [method, path, write] of PLANNING) {
  attendanceRosterRouter[method](path, async (req, res) => {
    res.json(await write(hrActorOf(req), bodyOf(req)));
  });
}
attendanceRosterRouter.post("/swaps", async (req, res) => {
  res.status(201).json(await askRosterSwap(hrActorOf(req), bodyOf(req)));
});
const STEPS = { answer: answerRosterSwap, decide: decideRosterSwap, withdraw: withdrawRosterSwap } as const;
for (const [step, take] of Object.entries(STEPS)) {
  attendanceRosterRouter.post(`/swaps/:id/${step}`, async (req, res) => {
    res.json(await take(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}

/* ---------- Refusals ---------- */

const WEEK_FIELDS = new Set(["week", "weekStart"]);
const rosterErrors: ErrorRequestHandler = (error, _req, _res, next) => {
  if (error instanceof ZodError && error.issues.some((issue) => WEEK_FIELDS.has(String(issue.path[0])))) return next(wrongWeek());
  if (error instanceof AppError && error.code === "HR_REQUEST_BUSY") return next(rosterBusy());
  next(error);
};
attendanceRosterRouter.use(rosterErrors, hrFormErrors("ROSTER_INVALID"), hrRouteErrors("attendance-roster"));
