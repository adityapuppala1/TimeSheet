/**
 * The door of Private chat. It stands before every route under /api/buddy/private: while Private chat is off for somebody, each address there answers the
 * same 404, also one that does not exist.
 *
 * A route takes who asks from here: `privateReader`, or `privateWriter` when it sends, sets up, joins or approves. The second one also refuses once
 * Private chat is STOPPED for this person; what is on a device can still be read then.
 */
import type { RequestHandler, Response } from "express";
import { assertPrivateRuns, buddyPrivateCaller, type BuddyPrivateCaller } from "../services/buddy/gate.js";
import { assertRulesAccepted } from "../services/buddy/rules.js";

export const privateDoor: RequestHandler = async (req, res, next) => {
  res.locals.buddyPrivate = await buddyPrivateCaller({ ...req.user!, sessionId: req.sessionId });
  next();
};

export function privateReader(res: Response): BuddyPrivateCaller {
  const caller = res.locals.buddyPrivate as BuddyPrivateCaller | undefined;
  // Only a route that was mounted beside the door gets here.
  if (!caller) throw new Error("A route of Private chat stands outside its door.");
  return caller;
}
export function privateWriter(res: Response): BuddyPrivateCaller {
  const caller = privateReader(res);
  assertPrivateRuns(caller);
  return caller;
}
/** When it opens a chat or sends: they accepted the rules as well (services/buddy/rules.ts). */
export async function privatePoster(res: Response): Promise<BuddyPrivateCaller> {
  const caller = privateWriter(res);
  await assertRulesAccepted(caller.id);
  return caller;
}

/** Not by res.json, which other code listens to (controllers/buddy-chats.controller.ts). */
export const answerPrivate = (res: Response, body: unknown, status = 200) => res.status(status).type("application/json").send(JSON.stringify(body));
