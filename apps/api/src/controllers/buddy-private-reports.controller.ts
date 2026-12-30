/**
 * Private chat, reports with proof (services/buddy/private/report.ts). Mounted behind the door (buddy-private.controller.ts).
 *
 *   POST /reports     one message, and up to five earlier ones, as the reporter's own device holds them
 *
 * Reviewers read and decide it with all other reports (buddy-chats.controller.ts, /api/buddy/reports).
 */
import { Router } from "express";
import { buddyAllowance } from "../middleware/buddy-live-allowance.js";
import { answerPrivate, privateReader } from "../middleware/buddy-private-door.js";
import { reportPrivate } from "../services/buddy/private/report.js";

export const buddyPrivateReportsRouter = Router();
/** Refused ones too: each can be 400 KB to read. What is taken counts for the day (limits.ts). */
export const buddyPrivateReportsLimit = buddyAllowance("buddy-private-reports", 30);

buddyPrivateReportsRouter.post("/reports", buddyPrivateReportsLimit, async (req, res) => {
  const { created, report } = await reportPrivate(privateReader(res), req.body ?? {});
  answerPrivate(res, report, created ? 201 : 200);
});
