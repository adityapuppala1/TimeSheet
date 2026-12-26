/**
 * The public careers page (hiring plan D8), mounted at /api/shared/careers after resolveTenant: the host is the workspace. Together
 * with request forms the only place where a stranger writes, and the only one where a stranger sends a file.
 *
 * ORDER of a request with a file, each step cheaper than the next: the address allowance, the job (one identical 404), the declared
 * size, a place among the files in work, the body with its limits, the form, the file's size and type, the job's and the workspace's allowance, the virus scan and the rest.
 *
 * Errors are answered here, not by the app's handler: that one logs the whole error and the URL, and passes on messages written for
 * staff. A stranger gets the fixed texts of the codes below, and the log gets an error's code.
 */
import { Router, type ErrorRequestHandler, type RequestHandler, type Response } from "express";
import multer from "multer";
import { HR_RESUME_MAX_BYTES, type HrResumeFill } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { hrCareersAddressLimit, hrCareersAdmission, hrCareersIpHash, inHrCareersSlot, spendHrCareersAllowance, whileHrCareersFile, type HrCareersUse } from "../middleware/hr-careers-rate-limit.js";
import { preserveTenantContext } from "../middleware/upload.js";
import { fillHrResume, hrHiringAiOn } from "../services/hr-hiring/ai/index.js";
import { hrApplicationReceived, parseHrPublicApplication, submitHrPublicApplication } from "../services/hr-hiring/careers-application.js";
import { getHrCareersJob, getHrCareersPage, hrCareersNotFound, loadHrCareersJob, type HrOpenCareersJob } from "../services/hr-hiring/careers-page.js";
import { checkHrResume, checkHrResumeFormat, hrResumeTooLarge } from "../services/hr-hiring/files.js";
import { errorCodeOf } from "../utils/error-code.js";

export const hrCareersPublicRouter = Router();

/** Ten answers of 1,000 characters at up to four bytes each, the other fields, and JSON's own signs. */
const MAX_FORM_BYTES = 100 * 1024;
const MAX_BODY_BYTES = HR_RESUME_MAX_BYTES + MAX_FORM_BYTES + 16 * 1024;

const resumeInvalid = (message: string) => new AppError(422, message, { code: "HR_RESUME_INVALID" });
const formInvalid = () => new AppError(422, "The form could not be read. Reload the page and try again.", { code: "HR_CANDIDATE_INVALID" });

hrCareersPublicRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

/* ---------- Reading ---------- */

hrCareersPublicRouter.get("/", async (_req, res) => {
  res.json(await getHrCareersPage());
});

hrCareersPublicRouter.get("/jobs/:slug", async (req, res) => {
  const open = await loadHrCareersJob(String(req.params.slug));
  if (open.job.visibility !== "PUBLIC") res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.json(await getHrCareersJob(open));
});

/* ---------- Sending a file ---------- */

const openJob = (res: Response) => res.locals.hrCareersJob as HrOpenCareersJob;
const loadJob: RequestHandler = async (req, res, next) => {
  res.locals.hrCareersJob = await loadHrCareersJob(String(req.params.slug));
  next();
};

const checkEnvelope: RequestHandler = (req, _res, next) => {
  if (!req.is("multipart/form-data")) return next(formInvalid());
  next(Number(req.headers["content-length"]) > MAX_BODY_BYTES ? hrResumeTooLarge() : undefined);
};

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: HR_RESUME_MAX_BYTES, files: 1, fields: 1, fieldSize: MAX_FORM_BYTES, fieldNameSize: 20, parts: 2, headerPairs: 20 }
}).single("resume");
const parseBody = preserveTenantContext((req, res, next) => {
  parser(req, res, (error?: unknown) => {
    if (error === undefined || error === null) return next();
    next(error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? hrResumeTooLarge() : formInvalid());
  });
});

const receive = (use: HrCareersUse): RequestHandler[] => [hrCareersAddressLimit(use), loadJob, checkEnvelope, hrCareersAdmission(use), parseBody];

/** Runs `work` on the file, then wipes it. */
async function withResume<T>(req: Parameters<RequestHandler>[0], res: Response, work: (file: { buffer: Buffer; originalName: string } | null) => Promise<T>): Promise<T> {
  const { file } = req;
  try {
    return await whileHrCareersFile(res, () => work(file ? { buffer: file.buffer, originalName: file.originalname } : null));
  } finally {
    file?.buffer.fill(0);
  }
}

hrCareersPublicRouter.post("/jobs/:slug/resume", ...receive("read"), async (req, res) => {
  const filled = await withResume<HrResumeFill>(req, res, async (file) => {
    if (!file) throw resumeInvalid("Choose your résumé first.");
    if (!(await hrHiringAiOn()).resumeFill) throw new AppError(403, "Résumés cannot be read here right now. Fill in the form yourself.", { code: "HR_AI_OFF" });
    await inHrCareersSlot(() => checkHrResume(file.buffer, file.originalName));
    await spendHrCareersAllowance("read", openJob(res).job.id);
    if (res.destroyed) throw formInvalid();
    return fillHrResume(file, null);
  });
  res.json(filled);
});

hrCareersPublicRouter.post("/jobs/:slug/applications", ...receive("apply"), async (req, res) => {
  const startedAt = performance.now();
  await withResume(req, res, async (file) => {
    const open = openJob(res);
    const form = parseHrPublicApplication(open, (req.body as Record<string, unknown> | undefined)?.data);
    if (form === null) return;
    if (!file) throw resumeInvalid("Add your résumé.");
    await inHrCareersSlot(() => checkHrResumeFormat(file.buffer, file.originalName));
    await spendHrCareersAllowance("apply", open.job.id);
    await inHrCareersSlot(() => submitHrPublicApplication(open, form, hrCareersIpHash(req.ip), file));
  });
  res.status(201).json(await hrApplicationReceived(startedAt));
});

hrCareersPublicRouter.use((_req, _res, next) => next(hrCareersNotFound()));

/* ---------- Errors ---------- */

/** Codes whose text is written for the candidate. */
const FOR_CANDIDATES = new Set([
  "HR_CAREERS_NOT_FOUND",
  "HR_CAREERS_BUSY",
  "HR_CAREERS_NOTICE_CHANGED",
  "HR_HIRING_RATE_LIMITED",
  "HR_CANDIDATE_INVALID",
  "HR_RESUME_INVALID",
  "HR_RESUME_TOO_LARGE",
  "HR_RESUME_UNREADABLE",
  "HR_AI_OFF",
  "HR_AI_FAILED"
]);

function forCandidate(error: unknown): AppError {
  if (error instanceof AppError) {
    if (error.code !== undefined && FOR_CANDIDATES.has(error.code)) return error;
    // The job closed while the form was on its way.
    if (error.code?.startsWith("HR_JOB_") || error.statusCode === 404) return hrCareersNotFound();
    // The virus scanner's refusal.
    if (error.statusCode === 422 && error.code === undefined) return resumeInvalid("This file cannot be accepted. Save your résumé as a new PDF, then try again.");
  }
  const status = error instanceof AppError ? error.statusCode : 500;
  console.error(`[hr-careers] a request failed: ${status} ${errorCodeOf(error)}`);
  return new AppError(503, "We could not do this just now. Try again in a few minutes.", { code: "HR_CAREERS_BUSY" });
}

// Four parameters make it an error handler; nothing is ever passed on.
const answerError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  const answer = forCandidate(error);
  res.status(answer.statusCode).json({ message: answer.message, code: answer.code });
};
hrCareersPublicRouter.use(answerError);
