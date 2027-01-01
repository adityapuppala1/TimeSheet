/**
 * Buddy Chat's live connection and catching up, under /api/buddy. The shapes and what a browser has to do: packages/shared/src/buddy-live.ts.
 *
 *   GET  /stream          server-sent events, open until the token runs out or this person may not stay
 *   POST /stream/view     what a window shows: typing and online status come for that only
 *   POST /stream/typing   I am typing here
 *   POST /catch-up        after every new connection
 *
 * Everything that must reach the server with the open connection is below /stream, so a proxy with several servers needs one rule for it.
 *
 * app.ts leaves these addresses out of the app's general allowance per IP (middleware/buddy-live-allowance.ts): a whole office comes back at the same
 * moment, from one address. They have their own, below.
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import { buddyStreamQuery } from "@timesheet/shared";
import { requireAuth } from "../middleware/auth.js";
import { buddyAllowance } from "../middleware/buddy-live-allowance.js";
import { inStep } from "../middleware/in-step.js";
import { catchUp } from "../services/buddy/catch-up.js";
import { buddyPoster, buddyReader, buddyWriter } from "../services/buddy/gate.js";
import { openConnection, sayTyping, setView } from "../services/buddy/live/hub.js";
import { verifyAccessToken } from "../utils/security.js";

export const buddyLiveRouter = Router();

export const buddyLiveLimits = { stream: buddyAllowance("buddy-stream", 30), catchUp: buddyAllowance("buddy-catch-up", 30), window: buddyAllowance("buddy-window", 240) };

/** The time of this request, before anything is asked about the person: what is true then counts as checked. */
const begun: RequestHandler = (_req, res, next) => {
  res.locals.begunAt = Date.now();
  next();
};

/** A little before the token ends, so that the browser has a new one before anything is refused. */
const BEFORE_TOKEN_ENDS_MS = 5_000;
function tokenEndsAt(authorization: string): number | null {
  const { exp } = verifyAccessToken(authorization.slice("Bearer ".length).trim()) as { exp?: number };
  return typeof exp === "number" ? exp * 1_000 - BEFORE_TOKEN_ENDS_MS : null;
}

buddyLiveRouter.get("/stream", begun, requireAuth, buddyLiveLimits.stream, async (req: Request, res: Response) => {
  const { again } = buddyStreamQuery.parse(req.query);
  // As for writing: while chats can only be read nothing new happens in them, so there is nothing to tell.
  const caller = await buddyWriter(req.user!);
  const authorization = req.headers.authorization!;
  await openConnection(caller, { authorization, sessionId: req.sessionId ?? null, tokenEndsAt: tokenEndsAt(authorization) }, res, { allowedAt: res.locals.begunAt as number, again: again !== undefined });
});

buddyLiveRouter.post("/stream/view", requireAuth, buddyLiveLimits.window, async (req, res) => {
  await setView(await buddyWriter(req.user!), req.body ?? {});
  res.status(204).end();
});

buddyLiveRouter.post("/stream/typing", requireAuth, buddyLiveLimits.window, async (req, res) => {
  await sayTyping(await buddyPoster(req.user!), req.body ?? {});
  res.status(204).end();
});

buddyLiveRouter.post("/catch-up", inStep, requireAuth, buddyLiveLimits.catchUp, async (req, res) => {
  const answer = await catchUp(await buddyReader(req.user!), req.body ?? {}, () => res.destroyed);
  // Not res.json: see buddy-chats.controller.ts.
  if (answer) res.type("application/json").send(JSON.stringify(answer));
});
