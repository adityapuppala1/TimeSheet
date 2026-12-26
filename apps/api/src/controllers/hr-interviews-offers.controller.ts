/**
 * Interviews and offers (programme phase 4), part of /api/hr/hiring (hr-hiring.controller.ts mounts it behind hrNoStore, hrSignedIn and
 * hrHumansOnly). The services decide by relation to the job, the interview or the offer; an id someone may not see is the 404 of an
 * unknown one.
 *
 *   GET, PUT /interview-offer-settings                                           hr:config; PUT the super admin only
 *   POST /letter-wording (AI); GET /people?q=                                    whoever may prepare an offer or arrange an interview
 *   GET, PUT /jobs/:id/interview-plan
 *   GET, POST /applications/:id/interviews, /applications/:id/offers; GET /applications/:id/offer-options; POST /applications/:id/offer-advice
 *   GET  /interviews, /interviews/mine; PUT /interviews/:id; POST /interviews/:id/cancel, /no-show, /remind
 *   GET  /interviews/:id/pack, /interviews/:id/resume (the file); PUT /interviews/:id/scorecard; POST /interviews/:id/scorecard/submit
 *   POST /interviews/:id/scorecard/reopen                                        hr:config
 *   POST /interviews/:id/questions (AI), /tidy-notes (AI)
 *   GET  /offers; GET, PUT /offers/:id; GET /offers/:id/pay, /letter, /letter.pdf (?version=)
 *   POST /offers/:id/submit, /withdraw-approval, /send, /resend, /revise, /extend, /withdraw, /record-answer
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { z } from "zod";
import { AppError } from "../middleware/error.js";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import {
  hrHiringSearchRateLimit,
  hrInterviewNotesRateLimit,
  hrInterviewQuestionsRateLimit,
  hrOfferLetterRateLimit,
  hrOfferPayRateLimit,
  hrOfferSendRateLimit,
  hrOfferWordingRateLimit,
  hrResumeDownloadRateLimit,
  hrScorecardSaveRateLimit,
  hrWriteRateLimit
} from "../middleware/hr-document-rate-limit.js";
import type { HrHiringActor } from "../services/hr-approval-requests/approval-requests.service.js";
import { askHrInterviewQuestions, tidyHrNotes } from "../services/hr-interviews/assist.js";
import { downloadHrInterviewResume, getHrApplicationInterviews, getHrInterviewPack, reopenHrScorecard, saveHrScorecardDraft, submitHrScorecard } from "../services/hr-interviews/feedback.service.js";
import { cancelHrInterview, createHrInterview, listHrInterviews, listMyHrInterviews, noShowHrInterview, remindHrInterviewer, updateHrInterview } from "../services/hr-interviews/interviews.service.js";
import { getHrJobInterviewPlan, saveHrJobInterviewPlan } from "../services/hr-interviews/plan.js";
import { getHrInterviewOfferSettingsView, saveHrInterviewOfferSettings } from "../services/hr-interviews/settings.js";
import { recordHrOfferAnswer } from "../services/hr-offers/answers.js";
import { adviseHrOffer, createHrOffer, getHrOfferOptions, reviseHrOffer, submitHrOffer, updateHrOffer, withdrawHrOfferApproval } from "../services/hr-offers/offers.service.js";
import { downloadHrOfferLetter, getHrOfferLetter, getHrOfferPay } from "../services/hr-offers/pay-reads.js";
import { extendHrOffer, resendHrOffer, sendHrOffer, withdrawHrOffer } from "../services/hr-offers/sending.js";
import { getHrApplicationOffers, getHrOffer, listHrOffers } from "../services/hr-offers/views.js";
import { findHrColleagues, improveHrLetter } from "../services/hr-offers/wording.js";
import { hrActorOf, hrFormErrors, hrRefuseHead, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

export const hrInterviewsOffersRouter = Router();

const nothing = hrStrictObject({});
const peopleQuery = hrStrictObject({ q: z.string("Type a name.").max(100, "Use a shorter search.") });
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const writeLimiter = hrWriteRateLimit("hiring");
const configOnly = requireHrAccess(permissions.HR_CONFIG);

/** An id no row can have is the 404 of its kind before any read. */
const NOT_FOUND: Record<string, [message: string, code: string]> = {
  jobs: ["This job was not found.", "HR_JOB_NOT_FOUND"],
  applications: ["This application was not found.", "HR_APPLICATION_NOT_FOUND"],
  interviews: ["This interview was not found.", "HR_INTERVIEW_NOT_FOUND"],
  offers: ["This offer was not found.", "HR_OFFER_NOT_FOUND"]
};
hrInterviewsOffersRouter.param("id", (req, _res, next, id: unknown) => {
  const [message, code] = NOT_FOUND[req.path.split("/")[1]?.toLowerCase()] ?? NOT_FOUND.applications;
  next(isHrRouteId(id) ? undefined : new AppError(404, message, { code }));
});

type Read = (viewer: HrHiringActor, id: string) => Promise<unknown>;
type Change = (actor: HrHiringActor, id: string, body: unknown) => Promise<unknown>;

/** Reading some of these is written down (feedback, pay, the letter), so a HEAD is refused instead of running the GET. */
function readRoute(path: string, read: Read, ...before: RequestHandler[]): void {
  hrInterviewsOffersRouter.head(path, hrRefuseHead);
  hrInterviewsOffersRouter.get(path, ...before, async (req, res) => {
    nothing.parse(req.query);
    res.json(await read(hrActorOf(req), idOf(req)));
  });
}

function changeRoute(method: "post" | "put", path: string, change: Change, ...before: RequestHandler[]): void {
  hrInterviewsOffersRouter[method](path, ...(before.length > 0 ? before : [writeLimiter]), async (req, res) => {
    res.json(await change(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}

/* ---------- Settings and help ---------- */

hrInterviewsOffersRouter.get("/interview-offer-settings", configOnly, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrInterviewOfferSettingsView());
});

hrInterviewsOffersRouter.put("/interview-offer-settings", requireHrSettings, writeLimiter, async (req, res) => {
  res.json(await saveHrInterviewOfferSettings(hrActorOf(req), bodyOf(req)));
});

hrInterviewsOffersRouter.post("/letter-wording", hrOfferWordingRateLimit, async (req, res) => {
  res.json(await improveHrLetter(hrActorOf(req), bodyOf(req)));
});

hrInterviewsOffersRouter.get("/people", hrHiringSearchRateLimit, async (req, res) => {
  res.json(await findHrColleagues(hrActorOf(req), peopleQuery.parse(req.query).q));
});

/* ---------- Interviews ---------- */

readRoute("/jobs/:id/interview-plan", getHrJobInterviewPlan);
changeRoute("put", "/jobs/:id/interview-plan", saveHrJobInterviewPlan);
readRoute("/applications/:id/interviews", getHrApplicationInterviews);
changeRoute("post", "/applications/:id/interviews", createHrInterview);

hrInterviewsOffersRouter.get("/interviews", async (req, res) => {
  res.json(await listHrInterviews(hrActorOf(req), req.query));
});

hrInterviewsOffersRouter.get("/interviews/mine", async (req, res) => {
  nothing.parse(req.query);
  res.json(await listMyHrInterviews(hrActorOf(req)));
});

changeRoute("put", "/interviews/:id", updateHrInterview);
changeRoute("post", "/interviews/:id/cancel", cancelHrInterview);
changeRoute("post", "/interviews/:id/no-show", noShowHrInterview);
changeRoute("post", "/interviews/:id/remind", remindHrInterviewer);
readRoute("/interviews/:id/pack", getHrInterviewPack);

hrInterviewsOffersRouter.head("/interviews/:id/resume", hrRefuseHead);
hrInterviewsOffersRouter.get("/interviews/:id/resume", hrResumeDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, fileName } = await downloadHrInterviewResume(hrActorOf(req), idOf(req));
  sendHrDocument(res, bytes, mime, fileName);
});

changeRoute("put", "/interviews/:id/scorecard", saveHrScorecardDraft, hrScorecardSaveRateLimit);
changeRoute("post", "/interviews/:id/scorecard/submit", submitHrScorecard);
changeRoute("post", "/interviews/:id/scorecard/reopen", reopenHrScorecard, configOnly, writeLimiter);
changeRoute("post", "/interviews/:id/tidy-notes", tidyHrNotes, hrInterviewNotesRateLimit);
changeRoute(
  "post",
  "/interviews/:id/questions",
  (actor, id, body) => {
    nothing.parse(body);
    return askHrInterviewQuestions(actor, id);
  },
  hrInterviewQuestionsRateLimit
);

/* ---------- Offers ---------- */

readRoute("/applications/:id/offers", getHrApplicationOffers);
changeRoute("post", "/applications/:id/offers", createHrOffer);
readRoute("/applications/:id/offer-options", getHrOfferOptions);
changeRoute("post", "/applications/:id/offer-advice", adviseHrOffer);

hrInterviewsOffersRouter.get("/offers", async (req, res) => {
  res.json(await listHrOffers(hrActorOf(req), req.query));
});

readRoute("/offers/:id", getHrOffer);
changeRoute("put", "/offers/:id", updateHrOffer);
changeRoute("post", "/offers/:id/submit", submitHrOffer);
changeRoute("post", "/offers/:id/withdraw-approval", withdrawHrOfferApproval);
changeRoute("post", "/offers/:id/revise", reviseHrOffer);
changeRoute("post", "/offers/:id/withdraw", withdrawHrOffer);
changeRoute("post", "/offers/:id/record-answer", recordHrOfferAnswer);
changeRoute("post", "/offers/:id/send", sendHrOffer, hrOfferSendRateLimit);
changeRoute("post", "/offers/:id/resend", resendHrOffer, hrOfferSendRateLimit);
changeRoute("post", "/offers/:id/extend", extendHrOffer, hrOfferSendRateLimit);

hrInterviewsOffersRouter.head(["/offers/:id/pay", "/offers/:id/letter", "/offers/:id/letter.pdf"], hrRefuseHead);
hrInterviewsOffersRouter.get("/offers/:id/pay", hrOfferPayRateLimit, async (req, res) => {
  res.json(await getHrOfferPay(hrActorOf(req), idOf(req), req.query));
});

hrInterviewsOffersRouter.get("/offers/:id/letter", hrOfferPayRateLimit, async (req, res) => {
  res.json(await getHrOfferLetter(hrActorOf(req), idOf(req), req.query));
});

hrInterviewsOffersRouter.get("/offers/:id/letter.pdf", hrOfferLetterRateLimit, async (req, res) => {
  const { bytes, fileName } = await downloadHrOfferLetter(hrActorOf(req), idOf(req), req.query);
  sendHrDocument(res, bytes, "application/pdf", fileName);
});

/* ---------- Errors: a form that cannot be read, by its kind; the rest is hr-hiring.controller.ts's ---------- */

hrInterviewsOffersRouter.use("/interview-offer-settings", hrFormErrors("HR_HIRING_SETTINGS_INVALID"));
hrInterviewsOffersRouter.use(["/interviews/:id/scorecard", "/interviews/:id/tidy-notes"], hrFormErrors("HR_SCORECARD_INVALID"));
hrInterviewsOffersRouter.use(["/interviews", "/jobs/:id/interview-plan", "/applications/:id/interviews", "/people"], hrFormErrors("HR_INTERVIEW_INVALID"));
hrInterviewsOffersRouter.use(["/offers", "/letter-wording", "/applications/:id/offers", "/applications/:id/offer-options", "/applications/:id/offer-advice"], hrFormErrors("HR_OFFER_INVALID"));
