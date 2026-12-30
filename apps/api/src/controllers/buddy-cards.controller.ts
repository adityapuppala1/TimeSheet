/** Cards for TimeSphere links in Buddy Chat, POST /api/buddy/cards (services/buddy/cards/). POST, so that no address and no log says what
 *  somebody looked at. The answer does not pass res.json: see buddy-chats.controller.ts, a title is something a person typed. */
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { getCards } from "../services/buddy/cards/resolve.js";
import { buddyReader } from "../services/buddy/gate.js";

export const buddyCardsRouter = Router();

buddyCardsRouter.post("/cards", requireAuth, async (req, res) => {
  const cards = await getCards(req.user!, await buddyReader(req.user!), req.body ?? {});
  res.type("application/json").send(JSON.stringify(cards));
});
