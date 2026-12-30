/**
 * Investigations, /api/buddy/investigations (services/buddy/investigations/). Reading other people's chats after two approvals, each view logged.
 *
 * NONE OF IT ASKS `buddyReader`: the records stay readable to the same people when the switch or the plan ended, and stopping is always possible. The services ask who somebody is.
 * Answers do not pass res.json (see buddy-chats.controller.ts), all of them carry no-store, and opening something is a POST: no proxy or browser keeps it or repeats it by itself.
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import { requireAuth } from "../middleware/auth.js";
import { buddyAllowance } from "../middleware/buddy-live-allowance.js";
import { answerFile } from "../services/buddy/files/download.js";
import type { BuddyUser } from "../services/buddy/gate.js";
import { askForInvestigation, peopleToName } from "../services/buddy/investigations/ask.js";
import { closeInvestigation, decideInvestigation, stopInvestigation } from "../services/buddy/investigations/decide.js";
import { readChat, readFile } from "../services/buddy/investigations/read.js";
import { investigationsAccess, listInvestigations, olderEntries, viewInvestigation } from "../services/buddy/investigations/view.js";

export const buddyInvestigationsRouter = Router();
export const buddyInvestigationLimits = { look: buddyAllowance("buddy-investigation", 60), open: buddyAllowance("buddy-investigation-open", 40), people: buddyAllowance("buddy-investigation-people", 30) };

const PATH = "/investigations";
const send = (res: Response, body: unknown, status = 200) => res.status(status).type("application/json").send(JSON.stringify(body));
/** With the session: whether somebody changed the way it was signed in counts (investigations/people.ts). */
const userOf = (req: Request): BuddyUser => ({ ...req.user!, sessionId: req.sessionId });
const idOf = (req: Request): string => String(req.params.id).slice(0, 36);
const changed =
  (work: (req: Request) => Promise<void>): RequestHandler =>
  async (req, res) => {
    await work(req);
    send(res, await viewInvestigation(req.user!, idOf(req)));
  };
const look = [requireAuth, buddyInvestigationLimits.look] as const;
const open = [requireAuth, buddyInvestigationLimits.open] as const;

buddyInvestigationsRouter.get(`${PATH}/access`, requireAuth, async (req, res) => send(res, await investigationsAccess(req.user!)));
buddyInvestigationsRouter.get(PATH, ...look, async (req, res) => send(res, await listInvestigations(req.user!, req.query)));
buddyInvestigationsRouter.post(PATH, ...look, async (req, res) => send(res, await askForInvestigation(userOf(req), req.body ?? {}), 201));
/** Before "/:id". */
buddyInvestigationsRouter.get(`${PATH}/people`, requireAuth, buddyInvestigationLimits.people, async (req, res) => send(res, await peopleToName(req.user!, req.query)));
buddyInvestigationsRouter.get(`${PATH}/:id`, ...look, async (req, res) => send(res, await viewInvestigation(req.user!, idOf(req))));
buddyInvestigationsRouter.get(`${PATH}/:id/log`, ...look, async (req, res) => send(res, await olderEntries(req.user!, idOf(req), req.query)));
buddyInvestigationsRouter.post(`${PATH}/:id/approval`, ...look, changed((req) => decideInvestigation(userOf(req), idOf(req), req.body ?? {})));
buddyInvestigationsRouter.post(`${PATH}/:id/stop`, ...look, changed((req) => stopInvestigation(req.user!.id, idOf(req))));
buddyInvestigationsRouter.post(`${PATH}/:id/closing`, ...look, changed((req) => closeInvestigation(req.user!, idOf(req), req.body ?? {})));

buddyInvestigationsRouter.post(`${PATH}/:id/chats/:position/messages`, ...open, async (req, res) => {
  const position = /^\d{1,2}$/.test(String(req.params.position)) ? Number(req.params.position) : -1;
  send(res, await readChat(userOf(req), idOf(req), position, req.body ?? {}));
});
/** Whole, never in pieces, and never from the browser's store. */
buddyInvestigationsRouter.post(`${PATH}/:id/files/:fileId/open`, ...open, async (req, res) => {
  await answerFile(await readFile(userOf(req), idOf(req), String(req.params.fileId).slice(0, 36)), {}, res, false);
});
