/**
 * The HR document allowances (plan 3a D13, Task 8): downloads and uploads per user per workspace, each its
 * OWN bucket (never the reveal allowance of hr-reveal-rate-limit.ts: opening a file is not revealing a
 * field, and a burst of one must not lock the other out). Plus the per-process bound on upload memory.
 *
 * Plan 4a Task 7 adds the checklist task-action allowance here too (its own bucket), for keyFor. Plan 4b Task 7 adds the
 * pre-joiner conversion allowance (its own bucket); the other pre-joiner writes spend the checklist allowance. Plan 8 R7: the HR
 * write areas that share that allowance (pre-joiners, probation, exits, exit requests, retention, payroll) mount it through
 * hrWriteRateLimit(area), so each 429 names its own action; the bucket and the code are unchanged.
 *
 * Mount each limiter AFTER the route's permission gate, so a refused caller spends none of it.
 *
 * WHAT BOUNDS UPLOAD MEMORY. An upload is held whole in memory (multer memoryStorage, C8), scanned, and an
 * image is decoded and re-encoded by sharp (up to 40 megapixels, D3). The per-minute limiter bounds how
 * often one person uploads; it bounds neither how many bodies are being buffered at once nor twenty people
 * uploading phone photos in the same second. So, on the upload routes (hr-documents.controller.ts), BEFORE
 * multer reads a byte of the body:
 *   1. A declared Content-Length over HR_DOCUMENT_MAX_BYTES + HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES is 413
 *      from the header alone. A chunked body (no length) is cut off by multer's own fileSize limit.
 *   2. Admission (hrDocumentUploadAdmission): an upload is ADMITTED before its body is parsed and stays
 *      counted until its response is over AND the service has let go of the bytes, whichever is later
 *      (an aborted client included). At most HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT per person per
 *      workspace (past that, 429 HR_DOCUMENT_RATE_LIMITED) and HR_DOCUMENT_UPLOADS_ADMITTED in the process
 *      (past that, 503 HR_DOCUMENT_BUSY); both with Retry-After. So at most HR_DOCUMENT_UPLOADS_ADMITTED
 *      bodies of at most ~10 MB each are buffered at once, whatever the callers do.
 *   3. The running slot (hrDocumentUploadSlot): of the admitted uploads, at most HR_DOCUMENT_UPLOADS_IN_FLIGHT
 *      run the service (sniff, scan, re-encode, encrypt, write, insert) at once, which bounds the extra
 *      copies of the buffer the pipeline makes. The rest wait their turn in arrival order (no timer: each
 *      waits only for an upload already running). Admission caps the queue at HR_DOCUMENT_UPLOADS_QUEUED;
 *      the slot's own 503 is only a backstop.
 * The cap wraps the service call at the route, so no reviewed service changes. All of this is per process: it bounds this
 * process's memory. The per-minute allowances are NOT per process since gap fix A3 (one shared store across replicas).
 */
import type { RequestHandler, Response } from "express";
import { AppError } from "./error.js";
import { hrRateLimitKey, hrSharedRateLimit } from "./hr-shared-rate-limit.js";

/** Documents one person may open per minute. Enough to review a batch; a script walking every file trips it,
 *  and each download it did make is already in the audit log (hr.document_viewed). */
export const HR_DOCUMENT_DOWNLOADS_PER_MINUTE = 60;
/** Uploads one person may make per minute. */
export const HR_DOCUMENT_UPLOADS_PER_MINUTE = 20;
/** Uploads running at once in this process. */
export const HR_DOCUMENT_UPLOADS_IN_FLIGHT = 4;
/** Uploads waiting for a running one to finish, before the 503. */
export const HR_DOCUMENT_UPLOADS_QUEUED = 8;
/** Uploads admitted at once in this process (receiving their body, waiting or running). */
export const HR_DOCUMENT_UPLOADS_ADMITTED = HR_DOCUMENT_UPLOADS_IN_FLIGHT + HR_DOCUMENT_UPLOADS_QUEUED;
/** Uploads one person may have admitted at once, per workspace. */
export const HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT = 2;
/** Room in a declared Content-Length for the multipart framing around the file: boundaries, part headers and
 *  the three short text fields (multer caps those at 64 bytes each). Generous on purpose: past it, the file
 *  itself is over HR_DOCUMENT_MAX_BYTES whatever the framing. */
export const HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES = 64 * 1024;
/** The Retry-After (seconds) of a 503 HR_DOCUMENT_BUSY. */
export const HR_DOCUMENT_BUSY_RETRY_SECONDS = 5;
export const HR_DOCUMENT_BUSY_CODE = "HR_DOCUMENT_BUSY";

/** Per user per workspace (the tenant resolved for this request), never per IP: an office behind one NAT must
 *  not share one allowance. The IP bucket is only for a request with no user, which the gates make unreachable. */
const keyFor = hrRateLimitKey;

/* Gap fix A3: each per-minute allowance below counts through the shared store (middleware/hr-shared-rate-limit.ts), so it
 * holds across API replicas. A file open fails CLOSED when the shared counter cannot be reached (503); an upload, an HR
 * write and a conversion fail OPEN (through, uncounted, a warning logged). */

export const hrDocumentDownloadRateLimit = hrSharedRateLimit({
  bucket: "hr-doc-download",
  windowMs: 60_000,
  limit: HR_DOCUMENT_DOWNLOADS_PER_MINUTE,
  failMode: "closed",
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many documents opened in a minute. Wait a moment and try again.", { code: "HR_DOCUMENT_RATE_LIMITED" }));
  }
});

export const hrDocumentUploadRateLimit = hrSharedRateLimit({
  bucket: "hr-doc-upload",
  windowMs: 60_000,
  limit: HR_DOCUMENT_UPLOADS_PER_MINUTE,
  failMode: "open",
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many uploads in a minute. Wait a moment and try again.", { code: "HR_DOCUMENT_RATE_LIMITED" }));
  }
});

/** Checklist task actions (done, blocked, reopen, skip, edit) one person may make per minute (plan 4a Task 7). Its OWN bucket:
 *  ticking off a checklist never spends the document download or policy acknowledgement allowance, nor the other way round. */
export const HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE = 60;

/**
 * Plan 8 R7: the 429 words of each area that spends the HR write allowance below. The allowance is ONE bucket (one limiter
 * instance, so a script cannot double its rate by alternating areas), and its code stays HR_CHECKLIST_RATE_LIMITED; only the
 * words follow the route, so a pre-joiner or payroll refusal no longer speaks of checklist updates.
 */
export const HR_WRITE_RATE_LIMIT_MESSAGES = {
  checklists: "Too many checklist updates in a minute. Wait a moment, then try again.",
  preJoiners: "Too many pre-joiner changes in a minute. Wait a moment, then try again.",
  probation: "Too many probation changes in a minute. Wait a moment, then try again.",
  exits: "Too many exit changes in a minute. Wait a moment, then try again.",
  exitRequests: "Too many exit requests in a minute. Wait a moment, then try again.",
  retention: "Too many retention changes in a minute. Wait a moment, then try again.",
  payroll: "Too many payroll changes in a minute. Wait a moment, then try again.",
  organisation: "Too many organisation changes in a minute. Wait a moment, then try again.",
  positions: "Too many position changes in a minute. Wait a moment, then try again.",
  requisitions: "Too many requisition changes in a minute. Wait a moment, then try again.",
  approvals: "Too many approval decisions in a minute. Wait a moment, then try again.",
  hiring: "Too many hiring changes in a minute. Wait a moment, then try again.",
  joining: "Too many joining changes in a minute. Wait a moment, then try again.",
  assets: "Too many equipment changes in a minute. Wait a moment, then try again.",
  performance: "Too many review changes in a minute. Wait a moment, then try again.",
  announcements: "Too many announcement changes in a minute. Wait a moment, then try again.",
  surveys: "Too many survey changes in a minute. Wait a moment, then try again.",
  training: "Too many training changes in a minute. Wait a moment, then try again.",
  benefits: "Too many benefits changes in a minute. Wait a moment, then try again.",
  learning: "Too many course changes in a minute. Wait a moment, then try again.",
  documentRequests: "Too many document requests in a minute. Wait a moment, then try again.",
  salary: "Too many salary changes in a minute. Wait a moment, then try again.",
  services: "Too many changes to outside services in a minute. Wait a moment, then try again."
} as const;
export type HrWriteArea = keyof typeof HR_WRITE_RATE_LIMIT_MESSAGES;

/** Where hrWriteRateLimit leaves the area's words for the shared handler (per response, never shared between requests). */
const AREA_LOCAL = "hrWriteRateLimitArea";

export const hrChecklistTaskRateLimit = hrSharedRateLimit({
  bucket: "hr-checklist-task",
  windowMs: 60_000,
  limit: HR_CHECKLIST_TASK_ACTIONS_PER_MINUTE,
  failMode: "open",
  handler: (_req, res, next) => {
    const area = res.locals[AREA_LOCAL] as HrWriteArea | undefined;
    const message = HR_WRITE_RATE_LIMIT_MESSAGES[area ?? "checklists"] ?? HR_WRITE_RATE_LIMIT_MESSAGES.checklists;
    next(new AppError(429, message, { code: "HR_CHECKLIST_RATE_LIMITED" }));
  }
});

/** Plan 8 R7: the HR write allowance (hrChecklistTaskRateLimit's one bucket) with the 429 words of `area`. Mount it AFTER the
 *  route's permission gate, as the others. */
export function hrWriteRateLimit(area: HrWriteArea): RequestHandler {
  return (req, res, next) => {
    res.locals[AREA_LOCAL] = area;
    return hrChecklistTaskRateLimit(req, res, next);
  };
}

/** Pre-joiner conversions one person may make per minute (plan 4b Task 7). Its OWN bucket, and a tight one: each conversion
 *  creates an account and sends an email. The other pre-joiner writes spend the checklist allowance above. */
export const HR_PRE_JOINER_CONVERTS_PER_MINUTE = 10;

export const hrPreJoinerConvertRateLimit = hrSharedRateLimit({
  bucket: "hr-pre-joiner-convert",
  windowMs: 60_000,
  limit: HR_PRE_JOINER_CONVERTS_PER_MINUTE,
  failMode: "open",
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many conversions in a minute. Wait a moment, then try again.", { code: "HR_PRE_JOINER_RATE_LIMITED" }));
  }
});

/** Organisation match suggestions one person may ask for per minute (programme phase 1). Its OWN bucket: each one may call AI. */
export const HR_ORG_SUGGESTIONS_PER_MINUTE = 10;

export const hrOrgSuggestRateLimit = hrSharedRateLimit({
  bucket: "hr-org-suggest",
  windowMs: 60_000,
  limit: HR_ORG_SUGGESTIONS_PER_MINUTE,
  failMode: "open",
  handler: (_req, _res, next) => {
    next(new AppError(429, "Too many match suggestions in a minute. Wait a moment, then try again.", { code: "HR_ORG_RATE_LIMITED" }));
  }
});

/** Programme phase 2: what the requisition form asks while someone fills it in. Each its OWN bucket: a person search and an
 *  approval preview run as they type, and a job description draft calls AI. */
export const HR_HIRING_SEARCHES_PER_MINUTE = 60;
export const HR_HIRING_PREVIEWS_PER_MINUTE = 60;
export const HR_JOB_DRAFTS_PER_MINUTE = 10;

const hiringRateLimit = (bucket: string, limit: number, message: string, { windowMs = 60_000, failMode = "open" }: { windowMs?: number; failMode?: "open" | "closed" } = {}) =>
  hrSharedRateLimit({
    bucket,
    windowMs,
    limit,
    failMode,
    handler: (_req, _res, next) => {
      next(new AppError(429, message, { code: "HR_HIRING_RATE_LIMITED" }));
    }
  });
export const hrHiringSearchRateLimit = hiringRateLimit("hr-hiring-search", HR_HIRING_SEARCHES_PER_MINUTE, "Too many searches in a minute. Wait a moment, then try again.");
export const hrHiringPreviewRateLimit = hiringRateLimit("hr-hiring-preview", HR_HIRING_PREVIEWS_PER_MINUTE, "Too many checks in a minute. Wait a moment, then try again.");
export const hrJobDraftRateLimit = hiringRateLimit("hr-job-draft", HR_JOB_DRAFTS_PER_MINUTE, "Too many drafts in a minute. Wait a moment, then try again.");

/** Programme phase 3. Reading a resume and drafting an update call AI; an import can add 200 people; a referral emails somebody
 *  outside; every file opened holds a whole resume in memory. */
export const HR_RESUME_READS_PER_MINUTE = 10;
export const HR_CANDIDATE_DRAFTS_PER_MINUTE = 10;
export const HR_CANDIDATE_IMPORTS_PER_MINUTE = 10;
export const HR_CANDIDATE_EMAILS_PER_MINUTE = 10;
export const HR_REFERRALS_PER_DAY = 20;
export const HR_RESUME_UPLOADS_PER_MINUTE = 20;
export const HR_RESUME_DOWNLOADS_PER_MINUTE = 30;
export const hrResumeReadRateLimit = hiringRateLimit("hr-resume-read", HR_RESUME_READS_PER_MINUTE, "Too many résumés read in a minute. Wait a moment, then try again.");
export const hrCandidateDraftRateLimit = hiringRateLimit("hr-candidate-draft", HR_CANDIDATE_DRAFTS_PER_MINUTE, "Too many drafts in a minute. Wait a moment, then try again.");
export const hrCandidateImportRateLimit = hiringRateLimit("hr-candidate-import", HR_CANDIDATE_IMPORTS_PER_MINUTE, "Too many imports in a minute. Wait a moment, then try again.");
export const hrCandidateEmailRateLimit = hiringRateLimit("hr-candidate-email", HR_CANDIDATE_EMAILS_PER_MINUTE, "Too many emails in a minute. Wait a moment, then try again.");
export const hrResumeUploadRateLimit = hiringRateLimit("hr-resume-upload", HR_RESUME_UPLOADS_PER_MINUTE, "Too many files sent in a minute. Wait a moment, then try again.");
/** Bulk upload: one request a file, 50 to an upload, and the screen asks how far it is every few seconds. A zip is up to 50 files at once. */
export const HR_BULK_RESUMES_PER_MINUTE = 60;
export const HR_BULK_ZIPS_PER_MINUTE = 3;
export const hrBulkResumeRateLimit = hiringRateLimit("hr-bulk-resume", HR_BULK_RESUMES_PER_MINUTE, "Too many files sent in a minute. The rest follow in a moment.");
export const hrBulkZipRateLimit = hiringRateLimit("hr-bulk-zip", HR_BULK_ZIPS_PER_MINUTE, "Too many zip files sent in a minute. Wait a moment, then try again.");
export const hrResumeDownloadRateLimit = hiringRateLimit("hr-resume-download", HR_RESUME_DOWNLOADS_PER_MINUTE, "Too many résumés opened in a minute. Wait a moment, then try again.", { failMode: "closed" });
export const hrReferralRateLimit = hiringRateLimit("hr-referral", HR_REFERRALS_PER_DAY, "You have referred many people today. Try again tomorrow.", { windowMs: 24 * 60 * 60 * 1000 });

/** Programme phase 4. A scorecard draft saves itself while its writer types, an email leaves with each sending of an offer, and each AI helper
 *  costs money. A letter holds pay, so opening one fails closed. */
export const HR_SCORECARD_SAVES_PER_MINUTE = 60;
export const HR_OFFER_SENDS_PER_MINUTE = 10;
export const HR_OFFER_PAY_READS_PER_MINUTE = 60;
export const HR_OFFER_LETTERS_PER_MINUTE = 20;
export const HR_INTERVIEW_AI_PER_MINUTE = 10;
export const hrScorecardSaveRateLimit = hiringRateLimit("hr-scorecard-save", HR_SCORECARD_SAVES_PER_MINUTE, "Too many saves in a minute. Your text is still on screen. Wait a moment, then save again.");
export const hrOfferSendRateLimit = hiringRateLimit("hr-offer-send", HR_OFFER_SENDS_PER_MINUTE, "Too many offers sent in a minute. Wait a moment, then try again.");
export const hrOfferPayRateLimit = hiringRateLimit("hr-offer-pay", HR_OFFER_PAY_READS_PER_MINUTE, "Too many offers opened in a minute. Wait a moment, then try again.", { failMode: "closed" });
export const hrOfferLetterRateLimit = hiringRateLimit("hr-offer-letter", HR_OFFER_LETTERS_PER_MINUTE, "Too many letters opened in a minute. Wait a moment, then try again.", { failMode: "closed" });
export const hrInterviewQuestionsRateLimit = hiringRateLimit("hr-interview-questions", HR_INTERVIEW_AI_PER_MINUTE, "Too many suggestions in a minute. Wait a moment, then try again.");
export const hrInterviewNotesRateLimit = hiringRateLimit("hr-interview-notes", HR_INTERVIEW_AI_PER_MINUTE, "Too many requests in a minute. Your notes are unchanged. Wait a moment, then try again.");
export const hrOfferWordingRateLimit = hiringRateLimit("hr-offer-wording", HR_INTERVIEW_AI_PER_MINUTE, "Too many suggestions in a minute. Wait a moment, then try again.");

/** Programme phase 5. An email leaves with each link and reminder, and a letter can hold pay, so opening one fails closed; so does an
 *  export of the asset register. People are searched as somebody types. */
export const HR_JOINING_MAILS_PER_MINUTE = 10;
export const HR_STAFF_LETTERS_PER_MINUTE = 20;
export const HR_JOINING_SEARCHES_PER_MINUTE = 60;
export const HR_ASSET_EXPORTS_PER_MINUTE = 10;
export const HR_ASSET_IMPORTS_PER_MINUTE = 10;
const joiningRateLimit = (bucket: string, limit: number, message: string, failMode: "open" | "closed" = "open") =>
  hrSharedRateLimit({
    bucket,
    windowMs: 60_000,
    limit,
    failMode,
    handler: (_req, _res, next) => {
      next(new AppError(429, message, { code: "HR_JOINING_RATE_LIMITED" }));
    }
  });
export const hrJoiningMailRateLimit = joiningRateLimit("hr-joining-mail", HR_JOINING_MAILS_PER_MINUTE, "Too many emails in a minute. Wait a moment, then try again.");
export const hrStaffLetterRateLimit = joiningRateLimit("hr-staff-letter", HR_STAFF_LETTERS_PER_MINUTE, "Too many letters opened in a minute. Wait a moment, then try again.", "closed");
export const hrJoiningSearchRateLimit = joiningRateLimit("hr-joining-search", HR_JOINING_SEARCHES_PER_MINUTE, "Too many searches in a minute. Wait a moment, then try again.");
export const hrAssetExportRateLimit = joiningRateLimit("hr-asset-export", HR_ASSET_EXPORTS_PER_MINUTE, "Too many exports in a minute. Wait a moment, then try again.", "closed");
export const hrAssetImportRateLimit = joiningRateLimit("hr-asset-import", HR_ASSET_IMPORTS_PER_MINUTE, "Too many imports in a minute. Wait a moment, then try again.");

/** Programme phase 6. Drafts save themselves while somebody types, and people are searched as they type; each AI helper costs money.
 *  An export holds ratings, so it fails closed as a file does. */
export const HR_PERF_DRAFT_SAVES_PER_MINUTE = 60;
export const HR_PERF_SEARCHES_PER_MINUTE = 60;
export const HR_PERF_AI_PER_MINUTE = 10;
export const HR_PERF_EXPORTS_PER_MINUTE = 10;
const perfRateLimit = (bucket: string, limit: number, message: string, failMode: "open" | "closed" = "open") =>
  hrSharedRateLimit({
    bucket,
    windowMs: 60_000,
    limit,
    failMode,
    handler: (_req, _res, next) => {
      next(new AppError(429, message, { code: "HR_PERF_RATE_LIMITED" }));
    }
  });
export const hrPerfDraftRateLimit = perfRateLimit("hr-perf-draft", HR_PERF_DRAFT_SAVES_PER_MINUTE, "Too many saves in a minute. Your text is still on screen. Wait a moment, then save again.");
export const hrPerfSearchRateLimit = perfRateLimit("hr-perf-search", HR_PERF_SEARCHES_PER_MINUTE, "Too many searches in a minute. Wait a moment, then try again.");
export const hrPerfWordingRateLimit = perfRateLimit("hr-perf-wording", HR_PERF_AI_PER_MINUTE, "Too many suggestions in a minute. Wait a moment, then try again.");
export const hrPerfCommentRateLimit = perfRateLimit("hr-perf-comment", HR_PERF_AI_PER_MINUTE, "Too many drafts in a minute. Wait a moment, then try again.");
export const hrPerfGapsRateLimit = perfRateLimit("hr-perf-gaps", HR_PERF_AI_PER_MINUTE, "Too many checks in a minute. Wait a moment, then try again.");
export const hrPerfExportRateLimit = perfRateLimit("hr-perf-export", HR_PERF_EXPORTS_PER_MINUTE, "Too many exports in a minute. Wait a moment, then try again.", "closed");

/** Programme phase 7. HR cases and private reports spend the SAME buckets with the same words, on purpose: a counter or a refusal must
 *  not tell which of the two somebody used. Expenses have their own. */
export const HR_SUPPORT_WRITES_PER_MINUTE = 60;
export const HR_SUPPORT_UPLOADS_PER_MINUTE = 20;
export const HR_SUPPORT_DOWNLOADS_PER_MINUTE = 60;
export const HR_SUPPORT_SEARCHES_PER_MINUTE = 60;
export const HR_SUPPORT_AI_PER_MINUTE = 10;
const supportRateLimit = (bucket: string, limit: number, message: string, failMode: "open" | "closed" = "open") =>
  hrSharedRateLimit({
    bucket,
    windowMs: 60_000,
    limit,
    failMode,
    handler: (_req, _res, next) => {
      next(new AppError(429, message, { code: "HR_SUPPORT_RATE_LIMITED" }));
    }
  });
export const hrSupportWriteRateLimit = supportRateLimit("hr-support-write", HR_SUPPORT_WRITES_PER_MINUTE, "Too many changes in a minute. Wait a moment, then try again.");
export const hrSupportUploadRateLimit = supportRateLimit("hr-support-upload", HR_SUPPORT_UPLOADS_PER_MINUTE, "Too many messages in a minute. Wait a moment, then try again.");
export const hrSupportDownloadRateLimit = supportRateLimit("hr-support-download", HR_SUPPORT_DOWNLOADS_PER_MINUTE, "Too many files opened in a minute. Wait a moment, then try again.", "closed");
export const hrSupportSearchRateLimit = supportRateLimit("hr-support-search", HR_SUPPORT_SEARCHES_PER_MINUTE, "Too many searches in a minute. Wait a moment, then try again.");
export const hrSupportAiRateLimit = supportRateLimit("hr-support-ai", HR_SUPPORT_AI_PER_MINUTE, "Too many questions in a minute. Wait a moment, then try again.");
/** Both regimes on somebody's own figures: a whole calculation each time. */
export const HR_TAX_COMPARES_PER_MINUTE = 20;
export const hrTaxCompareRateLimit = supportRateLimit("hr-tax-compare", HR_TAX_COMPARES_PER_MINUTE, "Too many comparisons in a minute. Wait a moment, then try again.");
export const hrExpenseWriteRateLimit = supportRateLimit("hr-expense-write", HR_SUPPORT_WRITES_PER_MINUTE, "Too many changes in a minute. Wait a moment, then try again.");
export const rosterWriteRateLimit = supportRateLimit("attendance-roster-write", HR_SUPPORT_WRITES_PER_MINUTE, "Too many changes in a minute. Wait a moment, then try again.");
export const hrExpenseUploadRateLimit = supportRateLimit("hr-expense-upload", HR_SUPPORT_UPLOADS_PER_MINUTE, "Too many receipts in a minute. Wait a moment, then try again.");
export const hrExpenseDownloadRateLimit = supportRateLimit("hr-expense-download", HR_SUPPORT_DOWNLOADS_PER_MINUTE, "Too many files opened in a minute. Wait a moment, then try again.", "closed");
export const hrExpenseAiRateLimit = supportRateLimit("hr-expense-ai", HR_SUPPORT_AI_PER_MINUTE, "Too many receipts read in a minute. Wait a moment, then try again.");

const busy = () => new AppError(503, "Many documents are being uploaded right now. Try again in a few seconds.", { code: HR_DOCUMENT_BUSY_CODE });

/* ------------------------------ admission ------------------------------ */

/** One admitted upload. `holds`: the response (until it is over) plus the service call (while in the slot). */
interface Admission {
  user: string;
  holds: number;
}

let admitted = 0;
const admittedPerUser = new Map<string, number>();
const admissions = new WeakMap<Response, Admission>();
const userKey = keyFor("hr-doc-admission");

function letGo(admission: Admission): void {
  admission.holds -= 1;
  if (admission.holds > 0) return;
  admitted -= 1;
  const left = (admittedPerUser.get(admission.user) ?? 1) - 1;
  if (left > 0) admittedPerUser.set(admission.user, left);
  else admittedPerUser.delete(admission.user);
}

/**
 * Admits an upload BEFORE its body is parsed (see the header): per person, then per process. The response's
 * hold is given back once, on "finish" or "close" (an aborted client, a multer error and a service throw
 * all end in one of the two); hrDocumentUploadSlot holds it again while the service has the bytes.
 */
export const hrDocumentUploadAdmission: RequestHandler = (req, res, next) => {
  // The client already hung up (while the gates ran): "close" has fired and would never give a count back.
  if (res.destroyed) return;
  const user = userKey(req);
  const mine = admittedPerUser.get(user) ?? 0;
  if (mine >= HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT || admitted >= HR_DOCUMENT_UPLOADS_ADMITTED) {
    res.setHeader("Retry-After", String(HR_DOCUMENT_BUSY_RETRY_SECONDS));
    return next(
      mine >= HR_DOCUMENT_UPLOADS_PER_USER_IN_FLIGHT
        ? new AppError(429, "Wait for your other uploads to finish, then try again.", { code: "HR_DOCUMENT_RATE_LIMITED" })
        : busy()
    );
  }
  admitted += 1;
  admittedPerUser.set(user, mine + 1);
  const admission: Admission = { user, holds: 1 };
  admissions.set(res, admission);
  let responseOver = false;
  const onResponseOver = () => {
    if (responseOver) return;
    responseOver = true;
    letGo(admission);
  };
  res.once("finish", onResponseOver);
  res.once("close", onResponseOver);
  next();
};

/* ---------------------------- running slots ---------------------------- */

let running = 0;
const waiting: Array<() => void> = [];

async function inSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running < HR_DOCUMENT_UPLOADS_IN_FLIGHT) {
    running += 1;
  } else {
    // A backstop: admission already keeps the queue within HR_DOCUMENT_UPLOADS_QUEUED.
    if (waiting.length >= HR_DOCUMENT_UPLOADS_QUEUED) throw busy();
    // The finishing upload hands its slot straight over (running stays the same), so nobody can jump the queue.
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

/** Runs `work` in one of the upload slots (see the header), keeping `res`'s admission counted until it is done. */
export async function hrDocumentUploadSlot<T>(res: Response, work: () => Promise<T>): Promise<T> {
  const admission = admissions.get(res);
  if (admission) admission.holds += 1;
  try {
    return await inSlot(work);
  } finally {
    if (admission) letGo(admission);
  }
}

/** What is counted right now in this process (tests and diagnostics; never a user id). */
export function hrDocumentUploadLoad(): { admitted: number; running: number; waiting: number; users: number } {
  return { admitted, running, waiting: waiting.length, users: admittedPerUser.size };
}

/** The AI helpers of announcements and surveys. */
export const hrCultureAiRateLimit = supportRateLimit("hr-culture-ai", HR_SUPPORT_AI_PER_MINUTE, "Too many AI drafts in a minute. Wait a moment, then try again.");
/** Programme phase 8: exits and pay. Files fail closed. */
export const hrExitSearchRateLimit = supportRateLimit("hr-exit-search", HR_SUPPORT_SEARCHES_PER_MINUTE, "Too many searches in a minute. Wait a moment, then try again.");
export const hrExitAiRateLimit = supportRateLimit("hr-exit-ai", HR_SUPPORT_AI_PER_MINUTE, "Too many AI drafts in a minute. Wait a moment, then try again.");
export const hrExitDownloadRateLimit = supportRateLimit("hr-exit-download", HR_SUPPORT_AI_PER_MINUTE, "Too many files in a minute. Wait a moment, then try again.", "closed");
export const hrPayWriteRateLimit = supportRateLimit("hr-pay-write", HR_SUPPORT_WRITES_PER_MINUTE, "Too many pay changes in a minute. Wait a moment, then try again.");
/** Openings of figures: one person's pay, or the lines of a review. */
export const hrPayReadRateLimit = supportRateLimit("hr-pay-read", 60, "Too many pay records opened in a minute. Wait a moment, then try again.", "closed");
export const hrPayDownloadRateLimit = supportRateLimit("hr-pay-download", HR_SUPPORT_AI_PER_MINUTE, "Too many files in a minute. Wait a moment, then try again.", "closed");

/** Programme phase 9: reports and scheduled reports. Files fail closed. */
export const HR_INSIGHTS_READS_PER_MINUTE = 120;
/** One page is up to thirty queries. */
export const hrInsightsReadRateLimit = supportRateLimit("hr-insights-read", HR_INSIGHTS_READS_PER_MINUTE, "Too many reports opened in a minute. Wait a moment, then try again.");
export const hrInsightsWriteRateLimit = supportRateLimit("hr-insights-write", HR_SUPPORT_WRITES_PER_MINUTE, "Too many changes in a minute. Wait a moment, then try again.");
export const hrInsightsSearchRateLimit = supportRateLimit("hr-insights-search", HR_SUPPORT_SEARCHES_PER_MINUTE, "Too many searches in a minute. Wait a moment, then try again.");
export const hrInsightsDownloadRateLimit = supportRateLimit("hr-insights-download", HR_SUPPORT_DOWNLOADS_PER_MINUTE, "Too many files in a minute. Wait a moment, then try again.", "closed");
export const hrInsightsAiRateLimit = supportRateLimit("hr-insights-ai", HR_SUPPORT_AI_PER_MINUTE, "Too many requests to AI in a minute. Wait a moment, then try again.");
