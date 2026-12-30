/** AI help in Buddy Chat, /api/buddy/ai (services/buddy/ai/). Answers do not pass res.json: see buddy-chats.controller.ts, and here a model wrote
 *  them. All of them carry no-store (buddy.controller.ts), and a POST keeps the numbers of chats and messages out of every address. */
import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth.js";
import { buddyAllowance } from "../middleware/buddy-live-allowance.js";
import { draftTicket, improveText, summarise, translateMessage } from "../services/buddy/ai/ask.js";
import { aiReceiver } from "../services/buddy/ai/receiver.js";
import { buddyWriter } from "../services/buddy/gate.js";

export const buddyAiRouter = Router();
/** Against a script: each request opens messages before the person's own limit is asked (services/buddy/limits.ts). */
export const buddyAiLimit = buddyAllowance("buddy-ai", 30);

/** Aborted when the connection ends before the answer went out: "Cancel", a closed page, a lost line. */
function whenLeft(res: Response): AbortSignal {
  const left = new AbortController();
  if (res.destroyed) left.abort();
  else res.once("close", () => !res.writableFinished && left.abort());
  return left.signal;
}
const helper = (path: string, work: (user: NonNullable<Request["user"]>, body: unknown, signal: AbortSignal) => Promise<unknown>) =>
  buddyAiRouter.post(`/ai/${path}`, requireAuth, buddyAiLimit, async (req: Request, res: Response) => {
    const signal = whenLeft(res);
    try {
      const answer = await work(req.user!, req.body ?? {}, signal);
      if (!signal.aborted) res.type("application/json").send(JSON.stringify(answer));
    } catch (error) {
      // There is nobody to tell.
      if (!signal.aborted) throw error;
    }
  });
helper("catch-up", summarise);
helper("improve", improveText);
helper("translate", translateMessage);
helper("ticket-draft", draftTicket);

/** Super admins see it in the settings, whether or not their own account may use the chat. */
buddyAiRouter.get("/ai/receiver", requireAuth, async (req, res) => {
  if (req.user!.role !== "SUPER_ADMIN") await buddyWriter(req.user!);
  res.json(await aiReceiver());
});
