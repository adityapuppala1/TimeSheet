/**
 * The joiner's page (programme phase 5 D6), mounted at /api/shared/joining after resolveTenant: the host is the workspace. The token comes
 * in the X-Joining-Token header, never in a path or a query, so no log holds it.
 *
 * ORDER of a request with a file, each step cheaper than the next: the address allowance, the link (one identical 404), the declared size,
 * a place among the files in work, the body with its limits, the form, the file's type, the joiner's allowance, the virus scan and the rest.
 *
 * Errors are answered here, not by the app's handler, which logs the whole error and passes on messages written for staff. A stranger gets
 * the fixed texts of the codes below, and the log gets an error's code.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import multer from "multer";
import { HR_DOCUMENT_MAX_BYTES, HR_JOINING_TOKEN_HEADER } from "@timesheet/shared";
import { ZodError } from "zod";
import { AppError } from "../middleware/error.js";
import { hrJoiningAddressLimit, hrJoiningAdmission, hrJoiningBusy, whileHrJoiningFile } from "../middleware/hr-joining-rate-limit.js";
import { preserveTenantContext } from "../middleware/upload.js";
import { addHrPublicDocument, checkHrPublicDocument } from "../services/hr-joining/documents.js";
import { hrJoiningForm } from "../services/hr-joining/details.js";
import { hrJoinerOfToken, hrJoiningLinkDead } from "../services/hr-joining/links.js";
import { acceptHrPublicPolicy, askHrPublicGuides, askHrPublicQuestion, getHrPublicJoining, readHrPublicPolicyFile, sayHrCannotJoin, saveHrPublicDetails } from "../services/hr-joining/portal.js";
import { errorCodeOf } from "../utils/error-code.js";
import { hrRefuseHead, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

export const hrJoiningPublicRouter = Router();

const MAX_FORM_BYTES = 2 * 1024;
const MAX_BODY_BYTES = HR_DOCUMENT_MAX_BYTES + MAX_FORM_BYTES + 16 * 1024;

const privatePage: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
};
hrJoiningPublicRouter.use(privatePage, hrJoiningAddressLimit);

const tokenOf = (req: Request): unknown => req.headers[HR_JOINING_TOKEN_HEADER];
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request, name: string): string => {
  const id = req.params[name];
  if (!isHrRouteId(id)) throw hrJoiningLinkDead();
  return id;
};

// A HEAD would count as opened, for nothing.
hrJoiningPublicRouter.head(["/", "/policies/:versionId/file"], hrRefuseHead);

hrJoiningPublicRouter.get("/", async (req, res) => {
  res.json(await getHrPublicJoining(tokenOf(req)));
});
hrJoiningPublicRouter.put("/details", async (req, res) => {
  res.json(await saveHrPublicDetails(tokenOf(req), bodyOf(req)));
});

/* ---------- A file ---------- */

const tooLarge = () => new AppError(413, "This file is too large. Send one of 10 MB or less.", { code: "HR_JOINING_FILE" });
const checkLink: RequestHandler = async (req, res, next) => {
  res.locals.hrPreJoinerId = await hrJoinerOfToken(tokenOf(req));
  next();
};
const checkEnvelope: RequestHandler = (req, _res, next) => {
  if (!req.is("multipart/form-data")) return next(hrJoiningForm("The form could not be read. Reload the page and try again."));
  next(Number(req.headers["content-length"]) > MAX_BODY_BYTES ? tooLarge() : undefined);
};
const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: HR_DOCUMENT_MAX_BYTES, files: 1, fields: 1, fieldSize: MAX_FORM_BYTES, fieldNameSize: 20, parts: 2, headerPairs: 20 }
}).single("file");
const parseBody = preserveTenantContext((req, res, next) => {
  parser(req, res, (error?: unknown) => {
    if (error === undefined || error === null) return next();
    next(error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? tooLarge() : hrJoiningForm("The form could not be read. Reload the page and try again."));
  });
});

hrJoiningPublicRouter.post("/documents", checkLink, checkEnvelope, hrJoiningAdmission, parseBody, async (req, res) => {
  const { file } = req;
  try {
    const page = await whileHrJoiningFile(res, async () => {
      if (!file) throw hrJoiningForm("Choose a file first.", "file");
      const data = (req.body as Record<string, unknown> | undefined)?.data;
      return addHrPublicDocument(tokenOf(req), String(res.locals.hrPreJoinerId), data, { buffer: file.buffer, originalName: file.originalname });
    });
    res.json(page);
  } finally {
    file?.buffer.fill(0);
  }
});
hrJoiningPublicRouter.post("/documents/:id/check", async (req, res) => {
  res.json(await checkHrPublicDocument(tokenOf(req), idOf(req, "id")));
});

/* ---------- Policies, questions ---------- */

hrJoiningPublicRouter.get("/policies/:versionId/file", async (req, res) => {
  const { bytes, mime, fileName } = await readHrPublicPolicyFile(tokenOf(req), idOf(req, "versionId"));
  sendHrDocument(res, bytes, mime, fileName);
});
hrJoiningPublicRouter.post("/policies/:versionId/accept", async (req, res) => {
  res.json(await acceptHrPublicPolicy(tokenOf(req), idOf(req, "versionId"), bodyOf(req)));
});
hrJoiningPublicRouter.post("/questions", async (req, res) => {
  res.json(await askHrPublicQuestion(tokenOf(req), bodyOf(req)));
});
hrJoiningPublicRouter.post("/ask", async (req, res) => {
  res.json(await askHrPublicGuides(tokenOf(req), bodyOf(req)));
});
hrJoiningPublicRouter.post("/cannot-join", async (req, res) => {
  res.json(await sayHrCannotJoin(tokenOf(req), bodyOf(req)));
});

hrJoiningPublicRouter.use((_req, _res, next) => next(hrJoiningLinkDead()));

/* ---------- Errors ---------- */

/** Codes whose text is written for the joiner. */
const FOR_JOINERS = new Set([
  "HR_JOINING_LINK",
  "HR_JOINING_BUSY",
  "HR_JOINING_RATE_LIMITED",
  "HR_JOINING_FORM",
  "HR_JOINING_FILE",
  "HR_JOINING_FILES_FULL",
  "HR_JOINING_DOCUMENT_GONE",
  "HR_JOINING_DOCUMENT_DONE",
  "HR_JOINING_POLICY_CHANGED",
  "HR_JOINING_POLICY_NOT_OPENED",
  "HR_JOINING_QUESTIONS_FULL",
  "HR_AI_OFF",
  "HR_AI_FAILED"
]);
/** The refusals of the document store that the joiner can do something about; the texts are written here. */
const FILE_REFUSED = "This file cannot be accepted. Send a PDF, or a photo as JPG, PNG or WebP.";

function forJoiner(error: unknown): AppError {
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    return hrJoiningForm(issue?.message ?? "Check the form.", issue?.path.length ? issue.path.join(".") : undefined);
  }
  if (error instanceof AppError) {
    if (error.code !== undefined && FOR_JOINERS.has(error.code)) return error;
    // The store's own checks of a file, and the virus scanner's refusal.
    if (error.statusCode === 413) return tooLarge();
    if (error.statusCode === 415 || error.statusCode === 422) return new AppError(422, FILE_REFUSED, { code: "HR_JOINING_FILE" });
    if (error.code === "HR_KEYS_MISSING") return new AppError(503, "We could not do this just now. Try again in a few minutes.", { code: "HR_KEYS_MISSING" });
  }
  const status = error instanceof AppError ? error.statusCode : 500;
  console.error(`[hr-joining] a request with a link failed: ${status} ${errorCodeOf(error)}`);
  return hrJoiningBusy();
}

// Four parameters make it an error handler; nothing is ever passed on.
const answerError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  const answer = forJoiner(error);
  const details = answer.code === "HR_JOINING_FORM" ? answer.details : undefined;
  res.status(answer.statusCode).json({ message: answer.message, code: answer.code, ...(details === undefined ? {} : { details }) });
};
hrJoiningPublicRouter.use(answerError);
