/**
 * The multipart bodies of the support routes (programme phase 7 D4): `data` (the form as JSON), then `files` or `file`. One place for HR
 * cases, private reports and receipts, so all three have the same bounds: admission before a byte is read, 10 MB a file, 25 MB a message.
 */
import type { Request, RequestHandler, Response } from "express";
import multer from "multer";
import { AppError } from "../middleware/error.js";
import { hrDocumentUploadAdmission, hrDocumentUploadSlot } from "../middleware/hr-document-rate-limit.js";
import { HR_SUPPORT_FORM_MAX_BYTES, hrLearningUpload, hrSupportUpload, preserveTenantContext } from "../middleware/upload.js";
import { hrSupportFileInvalid, hrSupportFileTooLarge, type HrSupportUpload } from "../services/hr-support/files.js";

const MESSAGE_MAX_BYTES = 25 * 1024 * 1024;
const formInvalid = () => new AppError(422, "The form could not be read. Reload the page and try again.", { code: "HR_CASE_INVALID" });

/** The length must be declared: it is what bounds five files of 10 MB before they are in memory. Every browser declares it. */
const checkEnvelope: RequestHandler = (req, _res, next) => {
  const declared = Number(req.headers["content-length"]);
  if (!req.is("multipart/form-data") || !Number.isFinite(declared) || req.headers["transfer-encoding"] !== undefined) return next(formInvalid());
  next(declared > MESSAGE_MAX_BYTES + HR_SUPPORT_FORM_MAX_BYTES ? hrSupportFileTooLarge() : undefined);
};

function uploadError(error: unknown): AppError {
  if (!(error instanceof multer.MulterError)) return formInvalid();
  if (error.code === "LIMIT_FILE_SIZE") return hrSupportFileTooLarge();
  return error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? hrSupportFileInvalid("Choose fewer files: one receipt or certificate, or up to five files with a message.") : formInvalid();
}

const READ = { file: hrSupportUpload.array("file", 1), files: hrSupportUpload.array("files"), lesson: hrLearningUpload.array("file", 1) };
const parse = (field: keyof typeof READ): RequestHandler => {
  const read = READ[field];
  return preserveTenantContext((req, res, next) => {
    read(req, res, (error?: unknown) => next(error === undefined || error === null ? undefined : uploadError(error)));
  });
};
/** After the route's rate limit. "lesson": one `file` of up to 25 MB, the most a message holds. */
export const receiveHrFiles = (field: keyof typeof READ): RequestHandler[] => [checkEnvelope, hrDocumentUploadAdmission, parse(field)];

const filesOf = (req: Request): Express.Multer.File[] => (Array.isArray(req.files) ? req.files : []);

/** `data` as JSON, and no other field. `optional`: a body without it reads as {}. */
export function hrFormOf(req: Request, { optional = false } = {}): unknown {
  const { data, ...rest } = { ...(req.body as Record<string, unknown> | undefined) };
  if (Object.keys(rest).length > 0) throw formInvalid();
  if (data === undefined && optional) return {};
  if (typeof data !== "string") throw formInvalid();
  try {
    return JSON.parse(data);
  } catch {
    throw formInvalid();
  }
}

/** Runs `work` in one of the upload slots HR files share, answers with what it returns, and wipes the files. */
export async function answerWithHrFiles<T>(req: Request, res: Response, work: (uploads: HrSupportUpload[]) => Promise<T>): Promise<void> {
  const files = filesOf(req);
  try {
    const uploads = files.map((f) => ({ buffer: f.buffer, originalName: f.originalname }));
    // The client may have hung up while this waited for its slot.
    const answer = await hrDocumentUploadSlot(res, async () => (req.socket.destroyed || res.destroyed ? null : work(uploads)));
    if (answer) res.json(answer);
  } finally {
    for (const f of files) f.buffer.fill(0);
  }
}

export const oneHrFile = ([file]: readonly HrSupportUpload[], missing = "Choose a receipt first."): HrSupportUpload => {
  if (!file) throw hrSupportFileInvalid(missing);
  return file;
};
