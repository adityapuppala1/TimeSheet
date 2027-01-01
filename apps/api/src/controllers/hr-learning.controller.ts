/**
 * Learning courses, mounted at /api/hr/learning by hrmsRouter before /people. People only, and only while the module is on.
 *
 *   GET/PUT /settings                                          hr:config; a super admin or an HR Admin
 *   /mine                                                      everybody: their courses, the catalogue, lessons, quizzes, certificates
 *   /team                                                      a manager: how far their people are, and suggestions
 *   /mine/media, /media, /mention-people                       pictures, videos and mentions in lessons (hr-media-routes.ts)
 *   everything else                                            HR: courses, questions, paths, results, drafts
 *
 * Each of the four is a sub-module in Roles & access. Files of lessons are not read here: a browser opens them without a sign-in header, so
 * they have a signed address (learningMediaRouter below, and services/hr-learning/scorm-host.ts for packages).
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { hrLearningFileFormSchema, hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrCultureAiRateLimit, hrSupportDownloadRateLimit, hrSupportSearchRateLimit, hrSupportUploadRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrSharedRateLimit } from "../middleware/hr-shared-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getHrModuleSettings, saveHrModuleSettings } from "../services/hr-module-settings.js";
import { openLearningCertificate, openMyLearningCertificate } from "../services/hr-learning/certificates.js";
import { addLearningLesson, addLearningSection, getLearningContent, listLearningCourses, orderLearningContent, publishLearningContent, removeLearningLesson, removeLearningSection, saveLearningContent, saveLearningLesson, saveLearningSection, type LearningHost } from "../services/hr-learning/content.js";
import { assertLearningWriter, learningNotFound, type HrLearningActor } from "../services/hr-learning/core.js";
import { applyLearningDraft, createLearningDraft, discardLearningDraft, getLearningDraft, listLearningDrafts } from "../services/hr-learning/drafts.js";
import { checkLearningCourse, finishLearningLesson, getLearningCatalogue, getLearningCoursePage, getMyLearning, maySeeLesson, openLearningLesson, previewLearningLesson, saveLearningPosition, startLearningCourse, ticketFile } from "../services/hr-learning/learn.js";
import { sendLearningFile, storeLearningFile } from "../services/hr-learning/learning-files.js";
import { archiveLearningPath, assignLearningPath, createLearningPath, endLearningPathRule, getLearningPath, leaveLearningPath, listLearningPaths, saveLearningPath } from "../services/hr-learning/paths.js";
import { archiveLearningQuestion, createLearningQuestion, listLearningQuestions, saveLearningQuestion } from "../services/hr-learning/questions.js";
import { finishAttempt, getMyAttempt, saveAnswers, startQuiz } from "../services/hr-learning/quiz.js";
import { exportLearningReport, getLearningReport, getLearningResults, giveLearningAttempt, openLearningAttempt } from "../services/hr-learning/reports.js";
import { importScormPackage, launchPackage, launchPackageForHr, type LaunchFrom } from "../services/hr-learning/scorm.js";
import { answerLearningSuggestion, getTeamLearning, suggestLearning } from "../services/hr-learning/team.js";
import { readLearningTicket } from "../services/hr-learning/tickets.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, oneHrFile, receiveHrFiles } from "./hr-support-upload.js";
import { hrWriterOf, mountHrMedia } from "./hr-media-routes.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const from = (req: Request): LaunchFrom => ({ hostname: req.hostname, origin: req.headers.origin, host: req.headers.host });

export const hrLearningRouter = Router();
hrLearningRouter.use(hrNoStore, hrSignedIn);
const moduleOn = hrModuleOnly("learning");
const write = hrWriteRateLimit("learning");

/* ---------- Settings ---------- */

hrLearningRouter.get("/settings", requireHrAccess(permissions.HR_CONFIG), moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrModuleSettings("learning"));
});
hrLearningRouter.put("/settings", requireHrSettings, moduleOn, write, async (req, res) => {
  res.json(await saveHrModuleSettings(hrActorOf(req), "learning", bodyOf(req)));
});

hrLearningRouter.use(hrSupportPeopleOnly, moduleOn);

hrLearningRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : learningNotFound());
});

mountHrMedia(hrLearningRouter, { area: "learning", assertWriter: hrWriterOf(assertLearningWriter), maySee: maySeeLesson });

/* ---------- Ways to answer ---------- */

type Read = (actor: HrLearningActor, id: string) => Promise<unknown>;
const read = (path: string, run: (actor: HrLearningActor) => Promise<unknown>) =>
  hrLearningRouter.get(path, async (req, res) => {
    nothing.parse(req.query);
    res.json(await run(hrActorOf(req)));
  });
const readOne = (path: string, run: Read) =>
  hrLearningRouter.get(path, async (req, res) => {
    nothing.parse(req.query);
    res.json(await run(hrActorOf(req), idOf(req)));
  });
const search = (path: string, run: (actor: HrLearningActor, query: unknown) => Promise<unknown>) =>
  hrLearningRouter.get(path, hrSupportSearchRateLimit, async (req, res) => {
    res.json(await run(hrActorOf(req), req.query));
  });
/** A file that is made now. A HEAD would make it, and put it on record, for nothing. */
const file = (path: string, run: (req: Request) => Promise<{ bytes: Buffer; mime: string; name: string }>) => {
  hrLearningRouter.head(path, hrRefuseHead);
  hrLearningRouter.get(path, hrSupportDownloadRateLimit, async (req, res) => {
    const { bytes, mime, name } = await run(req);
    sendHrDocument(res, bytes, mime, name);
  });
};
const pdf = async (made: Promise<{ bytes: Buffer; name: string }>) => ({ ...(await made), mime: "application/pdf" });

type Change = (actor: HrLearningActor, id: string, body: unknown, host: LearningHost) => Promise<unknown>;
type Method = "post" | "put" | "delete";
const change = (method: Method, path: string, run: Change) =>
  hrLearningRouter[method](path, write, async (req, res) => {
    res.json((await run(hrActorOf(req), idOf(req), bodyOf(req), req.hostname)) ?? { ok: true });
  });
const withoutBody =
  (run: Read): Change =>
  async (actor, id, body) => {
    nothing.parse(body);
    return run(actor, id);
  };
const create = (path: string, run: (actor: HrLearningActor, body: unknown) => Promise<unknown>) =>
  hrLearningRouter.post(path, write, async (req, res) => {
    res.json(await run(hrActorOf(req), bodyOf(req)));
  });

/* ---------- Everybody ---------- */

read("/mine", getMyLearning);
search("/mine/catalogue", getLearningCatalogue);
readOne("/mine/courses/:id", getLearningCoursePage);
change("post", "/mine/courses/:id/start", withoutBody(startLearningCourse));
change("post", "/mine/courses/:id/check", withoutBody(checkLearningCourse));
readOne("/mine/lessons/:id/preview", (actor, id) => previewLearningLesson(actor, id, "PREVIEW"));
change("post", "/mine/lessons/:id/open", withoutBody(openLearningLesson));
change("post", "/mine/lessons/:id/done", withoutBody(finishLearningLesson));
change("post", "/mine/lessons/:id/position", saveLearningPosition);
change("post", "/mine/lessons/:id/quiz", withoutBody(startQuiz));
hrLearningRouter.post("/mine/lessons/:id/launch", write, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await launchPackage(hrActorOf(req), idOf(req), from(req)));
});
readOne("/mine/attempts/:id", getMyAttempt);
change("put", "/mine/attempts/:id/answers", (actor, id, body) => saveAnswers(actor, id, body));
change("post", "/mine/attempts/:id/finish", (actor, id, body) => finishAttempt(actor, id, body));
change("post", "/mine/suggestions/:id", (actor, id, body) => answerLearningSuggestion(actor, id, body));
file("/mine/certificates/:id", (req) => pdf(openMyLearningCertificate(hrActorOf(req), idOf(req))));

/* ---------- A manager ---------- */

read("/team", getTeamLearning);
create("/team/suggestions", suggestLearning);

/* ---------- HR ---------- */

read("/courses", listLearningCourses);
hrLearningRouter.get("/courses/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getLearningContent(hrActorOf(req), idOf(req), req.hostname));
});
change("put", "/courses/:id", saveLearningContent);
change("post", "/courses/:id/publish", publishLearningContent);
change("put", "/courses/:id/order", orderLearningContent);
readOne("/courses/:id/results", getLearningResults);
change("post", "/courses/:id/sections", addLearningSection);
change("put", "/sections/:id", saveLearningSection);
change("post", "/sections/:id/remove", removeLearningSection);
change("post", "/sections/:id/lessons", addLearningLesson);
change("put", "/lessons/:id", saveLearningLesson);
change("post", "/lessons/:id/remove", removeLearningLesson);
readOne("/lessons/:id/preview", (actor, id) => previewLearningLesson(actor, id, "HR"));
hrLearningRouter.post("/lessons/:id/launch", write, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await launchPackageForHr(hrActorOf(req), idOf(req), from(req)));
});

/** Before the body is read: up to 25 MB come only from somebody who may write courses. */
const writersOnly: RequestHandler = (req, _res, next) => {
  assertLearningWriter(hrActorOf(req));
  next();
};
hrLearningRouter.post("/files", hrSupportUploadRateLimit, writersOnly, ...receiveHrFiles("lesson"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => {
    const [{ kind }, upload] = [hrLearningFileFormSchema.parse(hrFormOf(req)), oneHrFile(files, "Choose a file first.")];
    return kind === "PACKAGE" ? importScormPackage(hrActorOf(req), upload, req.hostname) : storeLearningFile(req.user!.id, kind, upload);
  });
});

search("/questions", listLearningQuestions);
create("/questions", createLearningQuestion);
change("put", "/questions/:id", saveLearningQuestion);
change("post", "/questions/:id/archive", archiveLearningQuestion);

read("/paths", listLearningPaths);
create("/paths", createLearningPath);
readOne("/paths/:id", getLearningPath);
change("put", "/paths/:id", saveLearningPath);
change("post", "/paths/:id/archive", archiveLearningPath);
change("post", "/paths/:id/assign", assignLearningPath);
change("post", "/path-rules/:id/end", withoutBody(endLearningPathRule));
change("post", "/enrolments/:id/take-back", withoutBody(leaveLearningPath));

search("/report", getLearningReport);
file("/report/export", async (req) => {
  const { text, name } = await exportLearningReport(hrActorOf(req), req.query);
  return { bytes: Buffer.from(text, "utf8"), mime: "text/csv; charset=utf-8", name };
});
readOne("/attempts/:id", openLearningAttempt);
create("/attempts/more", giveLearningAttempt);
file("/certificates/:id", (req) => pdf(openLearningCertificate(hrActorOf(req), idOf(req))));

read("/drafts", listLearningDrafts);
readOne("/drafts/:id", getLearningDraft);
hrLearningRouter.post("/drafts", hrCultureAiRateLimit, writersOnly, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => createLearningDraft(hrActorOf(req), hrFormOf(req), oneHrFile(files, "Choose a document first.")));
});
change("post", "/drafts/:id/apply", (actor, id, body) => applyLearningDraft(actor, id, body));
change("post", "/drafts/:id/discard", withoutBody(discardLearningDraft));

/** The upload door is shared with HR's other files, whose words name other limits. */
const uploadErrors: ErrorRequestHandler = (error, _req, _res, next) => {
  next(error instanceof AppError && error.code === "HR_SUPPORT_FILE_TOO_LARGE" ? new AppError(413, "Videos and packages can be at most 25 MB, documents at most 10 MB.", { code: "HR_LEARNING_FILE_TOO_LARGE" }) : error);
};
hrLearningRouter.use(uploadErrors, hrFormErrors("HR_LEARNING_INVALID"), hrRouteErrors("hr-learning"));

/* ---------- The files of lessons, by their signed address ---------- */

/**
 * GET /api/learning-media/<ticket>. Without a sign-in: a video element sends none. The ticket names one person, lesson and file, and every
 * request asks again whether that person may still see it. An unknown, ended or refused one is the same 404.
 */
export const learningMediaRouter = Router();
/** For one address, so a whole office can watch: only a flood meets it. */
const mediaLimit = hrSharedRateLimit({ bucket: "learning-media", windowMs: 60_000, limit: 3000, failMode: "open", handler: (_req, _res, next) => next(new AppError(429, "Too many requests. Wait a moment, then try again.", { code: "HR_LEARNING_RATE_LIMITED" })) });
learningMediaRouter.get("/:ticket", mediaLimit, async (req, res) => {
  const ticket = readLearningTicket(req.params.ticket, "FILE");
  const found = ticket && (await ticketFile(ticket));
  if (!found || found.kind === "PACKAGE") throw new AppError(404, "This file is not available. Open the lesson again.", { code: "HR_LEARNING_NOT_FOUND" });
  await sendLearningFile(req, res, found);
});
learningMediaRouter.use(hrRouteErrors("hr-learning"));
