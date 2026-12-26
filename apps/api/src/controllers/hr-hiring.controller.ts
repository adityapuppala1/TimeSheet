/**
 * Hiring (programme phase 3), mounted at /api/hr/hiring by hrmsRouter before /people. Open to every signed-in person: the services
 * decide by relation to the job (services/hr-hiring/access.ts), and an id someone may not see is the 404 of an unknown one.
 *
 *   GET  /dashboard                                       hr:view, or hr:hiring for their own jobs
 *   GET, PUT /settings                                    hr:config; PUT the super admin only
 *   GET  /jobs, /jobs/options, /jobs/:id, /jobs/:id/board
 *   POST /jobs; PUT /jobs/:id; POST /jobs/:id/open, /hold, /resume, /close
 *   GET  /applications, /applications/:id, /applications/:id/resume (the file)
 *   POST /applications (multipart), /applications/read-resume (multipart; AI), /applications/import
 *   POST /applications/:id/move, /reject, /withdraw, /reopen, /notes, /email, /update-draft (AI), /evidence (AI)
 *   résumés in bulk: /resume-batches                      hr-resume-batches.controller.ts
 *   PUT  /applications/:id/details, /applications/:id/resume (multipart)
 *   POST /candidates/:id/merge, /erase; GET /candidates/:id/export      hr:config
 *   GET, POST /referrals (multipart)                      any active person
 *   interviews, offers and their settings                 hr-interviews-offers.controller.ts
 *
 * A multipart body holds `data` (the form as JSON; read-resume: `jobId`) and `resume`.
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { HR_RESUME_MAX_BYTES, hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import {
  hrCandidateDraftRateLimit,
  hrCandidateEmailRateLimit,
  hrCandidateImportRateLimit,
  hrDocumentUploadAdmission,
  hrDocumentUploadSlot,
  hrReferralRateLimit,
  hrResumeDownloadRateLimit,
  hrResumeReadRateLimit,
  hrResumeUploadRateLimit,
  hrWriteRateLimit
} from "../middleware/hr-document-rate-limit.js";
import { hrHumansOnly } from "../middleware/hr-humans-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrResumeUpload, HR_RESUME_FORM_MAX_BYTES, preserveTenantContext } from "../middleware/upload.js";
import type { HrHiringActor } from "../services/hr-approval-requests/approval-requests.service.js";
import { loadHrJobFor } from "../services/hr-hiring/access.js";
import { addHrCandidate, getHrReferrals, importHrCandidates, referHrCandidate } from "../services/hr-hiring/additions.js";
import { fillHrResume } from "../services/hr-hiring/ai/index.js";
import {
  downloadHrResume,
  draftHrApplicantUpdate,
  emailHrApplicant,
  getHrApplication,
  moveHrApplication,
  noteHrApplication,
  readHrApplicantEvidence,
  rejectHrApplication,
  reopenHrApplication,
  replaceHrResume,
  updateHrCandidateDetails,
  withdrawHrApplication
} from "../services/hr-hiring/applications.service.js";
import { eraseHrCandidate, exportHrCandidate, mergeHrCandidates } from "../services/hr-hiring/candidates.service.js";
import { checkHrResume, hrResumeTooLarge } from "../services/hr-hiring/files.js";
import { createHrJob, getHrJob, getHrJobOptions, HR_JOB_ACTIONS, listHrJobs, updateHrJob } from "../services/hr-hiring/jobs.service.js";
import { getHrBoard, getHrHiringDashboard, listHrApplications } from "../services/hr-hiring/lists.js";
import { getHrHiringSettingsView, saveHrHiringSettings } from "../services/hr-hiring/settings.js";
import { assertHrmsModuleEnabled } from "../services/hrms-settings.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { hrResumeBatchesRouter } from "./hr-resume-batches.controller.js";
import { hrInterviewsOffersRouter } from "./hr-interviews-offers.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const writeLimiter = hrWriteRateLimit("hiring");
/** The permission before the look at the account, so somebody without it costs no read. */
const configOnly: RequestHandler[] = [requireHrAccess(permissions.HR_CONFIG), hrHumansOnly];
const recruitersOnly: RequestHandler[] = [requireHrAccess(permissions.HR_HIRING), hrHumansOnly];

export const hrHiringRouter = Router();
hrHiringRouter.use(hrNoStore, hrSignedIn);

/** An id no row can have is the 404 of its kind before any read. */
const NOT_FOUND: Record<string, [message: string, code: string]> = {
  jobs: ["This job was not found.", "HR_JOB_NOT_FOUND"],
  applications: ["This application was not found.", "HR_APPLICATION_NOT_FOUND"],
  candidates: ["This candidate was not found.", "HR_CANDIDATE_NOT_FOUND"]
};
hrHiringRouter.param("id", (req, _res, next, id: unknown) => {
  const [message, code] = NOT_FOUND[req.path.split("/")[1]?.toLowerCase()] ?? NOT_FOUND.applications;
  next(isHrRouteId(id) ? undefined : new AppError(404, message, { code }));
});

/* ---------- Files ---------- */

const resumeInvalid = (message: string) => new AppError(422, message, { code: "HR_RESUME_INVALID" });
const formInvalid = () => new AppError(422, "The form could not be read. Reload the page and try again.", { code: "HR_CANDIDATE_INVALID" });

const checkEnvelope: RequestHandler = (req, _res, next) => {
  if (!req.is("multipart/form-data")) return next(formInvalid());
  next(Number(req.headers["content-length"]) > HR_RESUME_MAX_BYTES + HR_RESUME_FORM_MAX_BYTES ? hrResumeTooLarge() : undefined);
};
/** The services ask again; this spares the parse of a body. */
const hiringOn: RequestHandler = async (_req, _res, next) => {
  await assertHrmsModuleEnabled("hiring");
  next();
};
const parseBody = preserveTenantContext((req, res, next) => {
  hrResumeUpload.single("resume")(req, res, (error?: unknown) => {
    if (error === undefined || error === null) return next();
    next(error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? hrResumeTooLarge() : formInvalid());
  });
});
const receive: RequestHandler[] = [checkEnvelope, hiringOn, hrDocumentUploadAdmission, parseBody];

interface Resume {
  buffer: Buffer;
  originalName: string;
}

/** Runs `work` in one of the upload slots HR files share, then wipes the file. */
async function answerWithResume<T>(req: Request, res: Response, work: (resume: Resume | null) => Promise<T>): Promise<void> {
  const { file } = req;
  try {
    const resume = file ? { buffer: file.buffer, originalName: file.originalname } : null;
    // The client may have hung up while this waited for its slot.
    const answer = await hrDocumentUploadSlot(res, async () => (req.socket.destroyed || res.destroyed ? null : work(resume)));
    if (answer) res.json(answer);
  } finally {
    file?.buffer.fill(0);
  }
}

/** The one text field of a multipart body, and no other. */
function onlyField(req: Request, name: string | null): string {
  const fields = { ...(req.body as Record<string, unknown> | undefined) };
  const value = name === null ? "" : fields[name];
  if (name !== null) delete fields[name];
  if (typeof value !== "string" || Object.keys(fields).length > 0) throw formInvalid();
  return value;
}

function formOf(req: Request): unknown {
  try {
    return JSON.parse(onlyField(req, "data"));
  } catch {
    throw formInvalid();
  }
}

const needed = (resume: Resume | null): Resume => {
  if (!resume) throw resumeInvalid("Choose a résumé first.");
  return resume;
};

/** Many at once: its own paths, with the file handling of one résumé. */
const batches = hrResumeBatchesRouter(receive, (req, res, work) =>
  answerWithResume(req, res, (resume) => {
    onlyField(req, null);
    return work(needed(resume));
  })
);

/* ---------- Behind a permission ---------- */

hrHiringRouter.get("/settings", ...configOnly, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrHiringSettingsView());
});

hrHiringRouter.put("/settings", requireHrSettings, hrHumansOnly, writeLimiter, async (req, res) => {
  res.json(await saveHrHiringSettings(hrActorOf(req), bodyOf(req)));
});

hrHiringRouter.post("/jobs", ...recruitersOnly, writeLimiter, async (req, res) => {
  res.json(await createHrJob(hrActorOf(req), bodyOf(req)));
});

hrHiringRouter.post("/candidates/:id/merge", ...configOnly, writeLimiter, async (req, res) => {
  await mergeHrCandidates(hrActorOf(req), idOf(req), bodyOf(req));
  res.status(204).end();
});

hrHiringRouter.post("/candidates/:id/erase", ...configOnly, writeLimiter, async (req, res) => {
  nothing.parse(bodyOf(req));
  await eraseHrCandidate(hrActorOf(req), idOf(req));
  res.status(204).end();
});

hrHiringRouter.head("/candidates/:id/export", hrRefuseHead);
hrHiringRouter.get("/candidates/:id/export", ...configOnly, hrResumeDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const data = await exportHrCandidate(hrActorOf(req), idOf(req));
  sendHrDocument(res, Buffer.from(JSON.stringify(data, null, 2), "utf8"), "application/json; charset=utf-8", "candidate-data.json");
});

/* ---------- By relation ---------- */

hrHiringRouter.use(hrHumansOnly);
// Programme phase 4: their own paths, answered here before the ones below.
hrHiringRouter.use(hrInterviewsOffersRouter);
hrHiringRouter.use("/resume-batches", batches);

hrHiringRouter.get("/dashboard", async (req, res) => {
  res.json(await getHrHiringDashboard(hrActorOf(req), req.query));
});

/* ---------- Jobs ---------- */

hrHiringRouter.get("/jobs", async (req, res) => {
  res.json(await listHrJobs(hrActorOf(req), req.query));
});

hrHiringRouter.get("/jobs/options", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrJobOptions(hrActorOf(req)));
});

hrHiringRouter.get("/jobs/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrJob(hrActorOf(req), idOf(req)));
});

hrHiringRouter.get("/jobs/:id/board", async (req, res) => {
  res.json(await getHrBoard(hrActorOf(req), idOf(req), req.query));
});

hrHiringRouter.put("/jobs/:id", writeLimiter, async (req, res) => {
  res.json(await updateHrJob(hrActorOf(req), idOf(req), bodyOf(req)));
});

for (const [action, run] of Object.entries(HR_JOB_ACTIONS)) {
  hrHiringRouter.post(`/jobs/:id/${action}`, writeLimiter, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}

/* ---------- Applications ---------- */

hrHiringRouter.get("/applications", async (req, res) => {
  res.json(await listHrApplications(hrActorOf(req), req.query));
});

hrHiringRouter.post("/applications", hrResumeUploadRateLimit, ...receive, async (req, res) => {
  await answerWithResume(req, res, (resume) => addHrCandidate(hrActorOf(req), formOf(req), resume));
});

hrHiringRouter.post("/applications/read-resume", hrResumeReadRateLimit, ...receive, async (req, res) => {
  await answerWithResume(req, res, async (sent) => {
    const jobId = onlyField(req, "jobId");
    if (!isHrRouteId(jobId)) throw new AppError(404, "This job was not found.", { code: "HR_JOB_NOT_FOUND" });
    const actor = hrActorOf(req);
    await loadHrJobFor(actor, jobId, "work");
    const resume = needed(sent);
    await checkHrResume(resume.buffer, resume.originalName);
    return fillHrResume(resume, actor.id);
  });
});

hrHiringRouter.post("/applications/import", hrCandidateImportRateLimit, async (req, res) => {
  res.json(await importHrCandidates(hrActorOf(req), bodyOf(req)));
});

hrHiringRouter.get("/applications/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrApplication(hrActorOf(req), idOf(req)));
});

type Change = (actor: HrHiringActor, id: string, body: unknown) => Promise<unknown>;
const withoutBody =
  (run: (actor: HrHiringActor, id: string) => Promise<unknown>): Change =>
  (actor, id, body) => {
    nothing.parse(body);
    return run(actor, id);
  };

const CHANGES: ReadonlyArray<["post" | "put", string, RequestHandler, Change]> = [
  ["post", "move", writeLimiter, moveHrApplication],
  ["post", "reject", writeLimiter, rejectHrApplication],
  ["post", "withdraw", writeLimiter, withdrawHrApplication],
  ["post", "reopen", writeLimiter, withoutBody(reopenHrApplication)],
  ["post", "notes", writeLimiter, noteHrApplication],
  ["put", "details", writeLimiter, updateHrCandidateDetails],
  ["post", "email", hrCandidateEmailRateLimit, emailHrApplicant],
  ["post", "update-draft", hrCandidateDraftRateLimit, withoutBody(draftHrApplicantUpdate)],
  ["post", "evidence", hrResumeReadRateLimit, withoutBody(readHrApplicantEvidence)]
];
for (const [method, action, limiter, run] of CHANGES) {
  hrHiringRouter[method](`/applications/:id/${action}`, limiter, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}

hrHiringRouter.put("/applications/:id/resume", hrResumeUploadRateLimit, ...receive, async (req, res) => {
  await answerWithResume(req, res, (resume) => {
    onlyField(req, null);
    return replaceHrResume(hrActorOf(req), idOf(req), needed(resume));
  });
});

// Without this, Express answers a HEAD with the GET below: decrypted and audited for nothing.
hrHiringRouter.head("/applications/:id/resume", hrRefuseHead);
hrHiringRouter.get("/applications/:id/resume", hrResumeDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, fileName } = await downloadHrResume(hrActorOf(req), idOf(req));
  sendHrDocument(res, bytes, mime, fileName);
});

/* ---------- Referrals ---------- */

hrHiringRouter.get("/referrals", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrReferrals(hrActorOf(req)));
});

hrHiringRouter.post("/referrals", hrReferralRateLimit, ...receive, async (req, res) => {
  await answerWithResume(req, res, (resume) => referHrCandidate(hrActorOf(req), formOf(req), resume));
});

/* ---------- Errors ---------- */

hrHiringRouter.use("/jobs", hrFormErrors("HR_JOB_INVALID"));
hrHiringRouter.use("/settings", hrFormErrors("HR_HIRING_SETTINGS_INVALID"));
hrHiringRouter.use(hrFormErrors("HR_CANDIDATE_INVALID"), hrRouteErrors("hr-hiring"));
