/**
 * The candidate's offer page (programme phase 4 D24), mounted at /api/shared/offers after resolveTenant: the host is the workspace. The
 * token comes in the X-Offer-Token header, never in a path or a query, so no log holds it.
 *
 *   GET  /            the offer, its letter and its pay
 *   GET  /letter.pdf  the letter as a file
 *   POST /accept      { name, agree: true }
 *   POST /decline     { reason, note }
 *
 * Errors are answered here, not by the app's handler, which logs the whole error and passes on messages written for staff. A stranger gets
 * the fixed texts of the codes below, and the log gets an error's code.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { HR_OFFER_TOKEN_HEADER } from "@timesheet/shared";
import { ZodError } from "zod";
import { AppError } from "../middleware/error.js";
import { giveBackHrOfferUse, hrOfferBusy, hrOfferIpHash, hrOfferLinkLimit } from "../middleware/hr-offer-rate-limit.js";
import { acceptHrPublicOffer, declineHrPublicOffer, hrOfferLinkDead, readHrPublicOffer, readHrPublicOfferLetter } from "../services/hr-offers/public.js";
import { errorCodeOf } from "../utils/error-code.js";
import { hrRefuseHead, sendHrDocument } from "./hr-documents.controller.js";

export const hrOffersPublicRouter = Router();

const privatePage: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
};
hrOffersPublicRouter.use(privatePage, hrOfferLinkLimit("request"));

const tokenOf = (req: Request): unknown => req.headers[HR_OFFER_TOKEN_HEADER];
const bodyOf = (req: Request): unknown => req.body ?? {};

// A HEAD would open the letter, and count as opened, for nothing.
hrOffersPublicRouter.head(["/", "/letter.pdf"], hrRefuseHead);

hrOffersPublicRouter.get("/", async (req, res) => {
  res.json(await readHrPublicOffer(tokenOf(req)));
});

hrOffersPublicRouter.get("/letter.pdf", hrOfferLinkLimit("letter"), async (req, res) => {
  const { bytes, fileName } = await readHrPublicOfferLetter(tokenOf(req));
  sendHrDocument(res, bytes, "application/pdf", fileName);
});

hrOffersPublicRouter.post("/accept", hrOfferLinkLimit("answer"), async (req, res) => {
  res.json(await acceptHrPublicOffer(tokenOf(req), bodyOf(req), hrOfferIpHash(req.ip)));
});

hrOffersPublicRouter.post("/decline", hrOfferLinkLimit("answer"), async (req, res) => {
  res.json(await declineHrPublicOffer(tokenOf(req), bodyOf(req), hrOfferIpHash(req.ip)));
});

hrOffersPublicRouter.use((_req, _res, next) => next(hrOfferLinkDead()));

/* ---------- Errors ---------- */

/** Codes whose text is written for the candidate. */
const FOR_CANDIDATES = new Set(["HR_OFFER_LINK", "HR_OFFER_ANSWERED", "HR_OFFER_NAME", "HR_OFFER_BUSY"]);

function forCandidate(error: unknown): AppError {
  if (error instanceof AppError && error.code !== undefined && FOR_CANDIDATES.has(error.code)) return error;
  if (error instanceof ZodError) return new AppError(422, error.issues[0]?.message ?? "Fill in the form again.", { code: "HR_OFFER_NAME" });
  const status = error instanceof AppError ? error.statusCode : 500;
  console.error(`[hr-offers] a request with a link failed: ${status} ${errorCodeOf(error)}`);
  return hrOfferBusy();
}

// Four parameters make it an error handler; nothing is ever passed on.
const answerError: ErrorRequestHandler = async (error, req, res, _next) => {
  const answer = forCandidate(error);
  if (answer.code === "HR_OFFER_LINK" || answer.code === "HR_OFFER_NAME") await giveBackHrOfferUse(req, res);
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  res.status(answer.statusCode).json({ message: answer.message, code: answer.code });
};
hrOffersPublicRouter.use(answerError);
