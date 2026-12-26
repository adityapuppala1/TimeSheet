/**
 * WHAT: the HR document routes (plan 3a Task 8; spec 3.5, 3.11, section 6 C7-C9 and S5, section 7). Three
 * routers, mounted by hrmsRouter (whose router-wide requireAuth runs first), the two person-scoped ones
 * BEFORE /profile and /people:
 *
 *   hrDocumentsRouter at /documents
 *     GET    /types?includeArchived=          signed in            listHrDocumentTypes
 *     POST   /types                           hr:config            createHrDocumentType
 *     PATCH  /types/:typeId                   hr:config            updateHrDocumentType
 *     POST   /types/:typeId/archive           hr:config            setHrDocumentTypeArchived
 *     GET    /queue?cursor=&take=             hr:view              listHrDocumentQueue
 *     GET    /storage                         hr:view              getHrDocumentStorage (plan 3b D12)
 *     GET    /expiring?within=30|60|90        hr:view              listExpiringHrDocuments (plan 3b D11)
 *     HEAD   /:documentId/download            405, Allow: GET (never the GET handler)
 *     GET    /:documentId/download            signed in, download limiter   downloadHrDocument
 *     POST   /:documentId/verify              hr:manage            verifyHrDocument
 *     POST   /:documentId/reject              hr:manage            rejectHrDocument
 *     POST   /:documentId/purge               hr:manage            requestHrDocumentPurge
 *     POST   /:documentId/change-requests/replace   signed in, upload limiter, multipart   requestHrDocumentReplace (the owner only;
 *                                                                    the service decides)
 *     POST   /:documentId/change-requests/remove    signed in      requestHrDocumentRemoval (the same)
 *     DELETE /:documentId                     signed in            deleteHrDocument (the service decides: HR only since round 3)
 *     POST   /:documentId/versions            signed in, upload limiter, multipart   uploadHrDocumentVersion (owner or hr:manage;
 *                                                                    the service decides)
 *     GET    /:documentId/versions            hr:manage            listHrDocumentVersions (round 3; never the owner)
 *     POST   /:documentId/restore-version     hr:manage            restoreHrDocumentVersion (:documentId = the older version)
 *     POST   /:documentId/undelete            hr:manage            undeleteHrDocument
 *   hrMyDocumentsRouter at /profile/me/documents
 *     GET    /                                signed in            listHrDocuments(actor, actor.id, "self", {})
 *     POST   /                                signed in, upload limiter, multipart   uploadHrDocument(actor, actor.id, "self", ...)
 *   hrPersonDocumentsRouter at /people/:userId/documents (mergeParams)
 *     GET    /?includeDeleted=                hr:view              listHrDocuments(actor, userId, "hr", query)
 *     POST   /                                hr:manage, upload limiter, multipart   uploadHrDocument(actor, userId, "hr", ...)
 *
 * THE RULES:
 *   - Gates are permission keys (requireHrAccess), never role names. A gate only gets a caller to the route:
 *     the services judge the owner, hr:manage, hr:documents:sensitive, S5 and the module again on facts read
 *     from the database (D7, D9, D11). No module gate on lists, download or delete: they keep working after
 *     a downgrade; the write services answer 403 HRMS_* themselves. The upload routes alone check the
 *     documents module before parsing (so a documents-off workspace never buffers a body); the service
 *     still checks it again.
 *   - /profile/me/documents is the caller's own record: the subject is req.user.id, never a body or field value.
 *   - A :documentId or :typeId that is not a UUID is the SAME 404 (status, code and message) as an unknown id,
 *     so a malformed id and a missing one cannot be told apart. :userId follows plan 2 (HR_PERSON_NOT_FOUND).
 *   - Each limiter is mounted AFTER the route's gate (a refused caller spends none). An upload then runs, in
 *     order, before a byte of its body is parsed: the per-minute limiter; multipart only (415); a declared
 *     Content-Length over the file limit plus HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES (413
 *     HR_DOCUMENT_TOO_LARGE); the documents module (403 HRMS_*); admission (per person 429
 *     HR_DOCUMENT_RATE_LIMITED, per process 503 HR_DOCUMENT_BUSY, both with Retry-After); then the parse and
 *     the service in a running slot (middleware/hr-document-rate-limit.ts says what each bounds). An upload
 *     whose client hung up while it waited for a slot never reaches the service.
 *   - Uploads are multipart only (415 HR_DOCUMENT_MULTIPART_ONLY otherwise), parsed by hrDocumentUpload
 *     (memoryStorage, C8) inside preserveTenantContext. Every multer refusal is a FIXED answer, never multer's
 *     text, a field name or a file name: an oversize file is 413 HR_DOCUMENT_TOO_LARGE; a second file or a file
 *     under another field name 422 HR_DOCUMENT_ONE_FILE; any other limit or a malformed body 422
 *     HR_DOCUMENT_FORM_INVALID; no file at all 422 HR_DOCUMENT_NO_FILE. The uploader's file name goes to the
 *     service (which reads only its extension, D4) and nowhere else. Best effort: the upload buffer is zeroed
 *     once the service is done with it; multer's chunk buffers and partial copies are left to the GC.
 *   - validate() discards its parse, so every body, query and multipart field set is parsed here with a STRICT
 *     schema (hrStrictObject: an unknown key is refused with a fixed message) and the PARSED value goes to the
 *     service, which parses again. ANY ZodError on these routes becomes 422 HR_DOCUMENT_INVALID with the first
 *     issue's message (every message of these schemas is a fixed text; an unknown key is always
 *     HR_UNKNOWN_KEY_MESSAGE): never the issue list, a path, or a key name the client chose.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache.
 *   - The download (D13): Content-Type is the type the service sniffed at upload (never the client's),
 *     Content-Disposition: attachment with the stored generated name (quoted ASCII fallback plus RFC 5987
 *     filename*), X-Content-Type-Options: nosniff, Content-Security-Policy: default-src 'none'; sandbox,
 *     Cache-Control: no-store, Pragma: no-cache, Content-Length, then res.end(bytes): no ETag, no
 *     Last-Modified, never res.sendFile, a redirect or an /uploads URL. Best effort: the plaintext buffer is
 *     zeroed once the response has been handed off or the connection closed (also when the client hung up
 *     during the decrypt); copies made by the socket layer are left to the GC. HEAD is 405 (Allow: GET).
 *   - Errors: AppErrors pass through with their status, code and message (the multer 413 included); then
 *     hrRouteErrors("hr-documents") (escaped lock contention is 409 HR_REQUEST_BUSY; anything else a generic
 *     500 HR_INTERNAL logged by code only).
 *   - D8: nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts).
 *   - Plan 3b: hr-policy-library.controller.ts reuses the gate-free pieces exported here (the upload chain with its own parser,
 *     runHrUpload, the D13 download response, the HEAD refusal, no-store and the validation tail), so a policy file is uploaded
 *     and served exactly as a document is.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { z, ZodError } from "zod";
import {
  HR_DOCUMENT_MAX_BYTES,
  HR_UNKNOWN_KEY_MESSAGE,
  hrDocumentReasonSchema,
  hrDocumentReplaceFieldsSchema,
  hrDocumentTypeInputSchema,
  hrDocumentUploadFieldsSchema,
  hrStrictObject,
  permissions
} from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import {
  HR_DOCUMENT_BUSY_CODE,
  HR_DOCUMENT_BUSY_RETRY_SECONDS,
  HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES,
  hrDocumentDownloadRateLimit,
  hrDocumentUploadAdmission,
  hrDocumentUploadRateLimit,
  hrWriteRateLimit,
  hrDocumentUploadSlot
} from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrDocumentReplaceUpload, hrDocumentUpload, preserveTenantContext } from "../middleware/upload.js";
import type { HrActor } from "../services/hr-change/registry.js";
import { requestHrDocumentRemoval, requestHrDocumentReplace } from "../services/hr-documents/document-change.handler.js";
import { listExpiringHrDocuments } from "../services/hr-documents/document-expiry.js";
import { requestHrDocumentPurge } from "../services/hr-documents/document-purge.handler.js";
import { getHrDocumentStorage } from "../services/hr-documents/document-quota.js";
import {
  createHrDocumentType,
  listHrDocumentTypes,
  setHrDocumentTypeArchived,
  updateHrDocumentType
} from "../services/hr-documents/document-type.service.js";
import {
  deleteHrDocument,
  downloadHrDocument,
  listHrDocumentQueue,
  listHrDocuments,
  listHrDocumentVersions,
  rejectHrDocument,
  restoreHrDocumentVersion,
  undeleteHrDocument,
  uploadHrDocument,
  uploadHrDocumentVersion,
  verifyHrDocument,
  type HrDocumentUpload,
  type HrDocumentVia
} from "../services/hr-documents/document.service.js";
import { assertHrmsModuleEnabled } from "../services/hrms-settings.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUEUE_TAKE_MAX = 50;
const ROUTE_TAG = "hr-documents";

/* ------------------------------------------------------------------ *
 * Fixed answers (never a file name, a field name, a type name or a value)
 * ------------------------------------------------------------------ */

const documentNotFound = () => new AppError(404, "Document not found.", { code: "HR_DOCUMENT_NOT_FOUND" });
const typeNotFound = () => new AppError(404, "Document type not found.", { code: "HR_DOCUMENT_TYPE_NOT_FOUND" });
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const noFile = () => new AppError(422, "Choose a file to upload.", { code: "HR_DOCUMENT_NO_FILE" });
const multipartOnly = () => new AppError(415, "Send the document as a file upload form.", { code: "HR_DOCUMENT_MULTIPART_ONLY" });
const tooLarge = () => new AppError(413, "Files can be at most 10 MB.", { code: "HR_DOCUMENT_TOO_LARGE" });
const oneFile = () => new AppError(422, "Upload one file at a time.", { code: "HR_DOCUMENT_ONE_FILE" });
const formInvalid = () => new AppError(422, "This upload form isn't valid. Reload the page and try again.", { code: "HR_DOCUMENT_FORM_INVALID" });
const INVALID_FALLBACK = "Check the form and try again.";

/* ------------------------------------------------------------------ *
 * Schemas (strict, fixed messages; query values stay strings)
 * ------------------------------------------------------------------ */

const noBody = hrStrictObject({});
const noQuery = hrStrictObject({});
const typesQuery = hrStrictObject({ includeArchived: z.enum(["true", "false"], "Choose whether to include archived types.").optional() });
const personListQuery = hrStrictObject({ includeDeleted: z.enum(["true", "false"], "Choose whether to include deleted documents.").optional() });
/** A new version's fields: the upload's, minus the type (the document's own is used). */
const versionFieldsSchema = hrStrictObject({
  expiresOn: z.string("Enter a valid date (YYYY-MM-DD).").regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date (YYYY-MM-DD).").optional(),
  maskedCopyConfirmed: z.literal("true", "Confirm that the copy is masked.").optional()
});
const archiveBody = hrStrictObject({ archived: z.boolean("Choose whether the type is archived.") });
const TAKE_MESSAGE = `Enter a page size of 1 to ${QUEUE_TAKE_MAX}.`;
const queueQuery = hrStrictObject({
  cursor: z.string("This list has changed. Reload it.").regex(UUID, "This list has changed. Reload it.").optional(),
  take: z
    .string(TAKE_MESSAGE)
    .regex(/^\d{1,2}$/, TAKE_MESSAGE)
    .refine((t) => Number(t) >= 1 && Number(t) <= QUEUE_TAKE_MAX, TAKE_MESSAGE)
    .optional()
});

/* ------------------------------------------------------------------ *
 * Request helpers
 * ------------------------------------------------------------------ */

/** The service actor: the signed-in user's id, role and resolved keys, and req.ip. Shared with hr-policy-library.controller.ts. */
export function hrActorOf(req: Request): HrActor {
  const user = req.user!;
  return { id: user.id, role: user.role, permissions: user.permissions ?? [], deniedModules: user.deniedModules, ip: req.ip };
}
const actorOf = hrActorOf;

/** The route ids, already checked to look like a UUID by the param handlers below. */
const documentIdOf = (req: Request) => String(req.params.documentId);
const typeIdOf = (req: Request) => String(req.params.typeId);
const personOf = (req: Request) => String(req.params.userId);

/** No body at all reads as {} (the strict schemas then say what is missing). */
function bodyOf(req: Request): unknown {
  return req.body ?? {};
}

export const hrNoStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  next();
};
const noStore = hrNoStore;

/** Defence in depth: hrmsRouter runs requireAuth first, but these routers must never answer without a user. */
export const hrSignedIn: RequestHandler = (req, _res, next) => {
  next(req.user ? undefined : new AppError(401, "Authentication required"));
};
const signedIn = hrSignedIn;

/** The HR route id check (plan 6 final review NIT), shared by the exits, exit requests, probation, retention, pre-joiner and export
 *  routers. Every id they take is a uuid (or a seeded slug) in VARCHAR(191): ASCII letters, digits, "-" and "_". Anything else (a
 *  trailing space, a full-width digit) is that router's 404 before any read: the id column's collation would pad or fold it into
 *  someone's real id. */
const HR_ROUTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;
export const isHrRouteId = (id: unknown): id is string => typeof id === "string" && HR_ROUTE_ID_PATTERN.test(id);

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

/** One fixed 422 for every validation failure: the first issue's (fixed) message, never the issue list or a path. */
function invalid(error: ZodError, code: string): AppError {
  const issue = error.issues[0];
  let message = issue?.message || INVALID_FALLBACK;
  // Whatever schema raised it, an unknown key never answers with zod's own text (which quotes the key).
  if (issue?.code === "unrecognized_keys") message = HR_UNKNOWN_KEY_MESSAGE;
  return new AppError(422, message, { code });
}

/** Before hrRouteErrors: validation failures become the fixed 422 under `code`, and the busy 503 carries its Retry-After.
 *  Shared with hr-policy-library.controller.ts (code HR_POLICY_INVALID). */
export function hrFormErrors(code: string): ErrorRequestHandler {
  return (error, _req, res, next) => {
    if (error instanceof ZodError) return next(invalid(error, code));
    if (error instanceof AppError && error.code === HR_DOCUMENT_BUSY_CODE) res.setHeader("Retry-After", String(HR_DOCUMENT_BUSY_RETRY_SECONDS));
    next(error);
  };
}
const documentErrors = hrFormErrors("HR_DOCUMENT_INVALID");

/* ------------------------------------------------------------------ *
 * Upload
 * ------------------------------------------------------------------ */

/** multer's refusals, as fixed answers. Anything else the multipart parser raises is a malformed body. */
function uploadFormError(error: unknown): AppError {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") return tooLarge();
    if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") return oneFile();
  }
  return formInvalid();
}

const requireMultipart: RequestHandler = (req, _res, next) => {
  next(req.is("multipart/form-data") ? undefined : multipartOnly());
};

/** A declared length that cannot hold an allowed file is refused from the header, before a byte is read. A chunked
 *  body (no Content-Length) goes on to multer, whose fileSize limit cuts it off. */
const refuseDeclaredOversize: RequestHandler = (req, _res, next) => {
  const declared = Number(req.headers["content-length"]);
  next(declared > HR_DOCUMENT_MAX_BYTES + HR_DOCUMENT_MULTIPART_OVERHEAD_BYTES ? tooLarge() : undefined);
};

/** The service checks the module again; this only spares a documents-off workspace the parse of a body. */
const requireDocumentsModule: RequestHandler = async (_req, _res, next) => {
  await assertHrmsModuleEnabled("documents");
  next();
};

/** After the route's gate: the limiter, multipart only, the declared length, the documents module, admission, and only then
 *  `parser`.single("file"), its errors mapped BEFORE preserveTenantContext sees them, the tenant store kept. Shared with the
 *  policy version upload (hr-policy-library.controller.ts), which passes its own parser (a longer text field). */
export function hrUploadChain(parser: multer.Multer): RequestHandler[] {
  const parseUploadForm = preserveTenantContext((req, res, next) => {
    parser.single("file")(req, res, (error?: unknown) => next(error === undefined ? undefined : uploadFormError(error)));
  });
  return [hrDocumentUploadRateLimit, requireMultipart, refuseDeclaredOversize, requireDocumentsModule, hrDocumentUploadAdmission, parseUploadForm];
}
const uploadChain = hrUploadChain(hrDocumentUpload);
const replaceChain = hrUploadChain(hrDocumentReplaceUpload);

/** The client hung up (while the upload waited for a slot, say): nobody is left to answer. */
const clientGone = (req: Request, res: Response) => req.socket.destroyed || res.destroyed;

/** After hrUploadChain: no file is 422 HR_DOCUMENT_NO_FILE; the multipart fields go through `parseFields` (strict); `run` gets the
 *  upload inside a running slot (skipped when the client hung up while it waited) and its view is the answer. Shared with the policy
 *  version upload. */
export async function runHrUpload<T>(req: Request, res: Response, parseFields: (raw: unknown) => unknown, run: (upload: HrDocumentUpload) => Promise<T>): Promise<void> {
  const file = req.file;
  try {
    if (!file) throw noFile();
    // multer's field object has no prototype; a plain copy for the strict parse.
    const fields = parseFields({ ...(req.body as Record<string, unknown> | undefined) });
    const view = await hrDocumentUploadSlot(res, async () => (clientGone(req, res) ? null : run({ buffer: file.buffer, originalName: file.originalname, fields })));
    if (view) res.json(view);
  } finally {
    // Best effort: this buffer is zeroed once the service has encrypted and written it, or refused it. multer's
    // chunk buffers and any partial copies made on the way are left to the garbage collector.
    file?.buffer.fill(0);
  }
}

async function handleUpload(req: Request, res: Response, subjectUserId: string, via: HrDocumentVia): Promise<void> {
  await runHrUpload(
    req,
    res,
    (raw) => hrDocumentUploadFieldsSchema.parse(raw),
    (upload) => uploadHrDocument(actorOf(req), subjectUserId, via, upload)
  );
}

/* ------------------------------------------------------------------ *
 * Download
 * ------------------------------------------------------------------ */

/** RFC 6266 / 5987: a quoted printable-ASCII fallback (no quote, backslash or control character) and the exact name as filename*. */
function attachmentDisposition(fileName: string): string {
  const fallback = fileName.replaceAll(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replaceAll(/['()*]/g, (c) => `%${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** The D13 download response. Shared with the policy version download (hr-policy-library.controller.ts). */
export function sendHrDocument(res: Response, bytes: Buffer, mime: string, fileName: string): void {
  let wiped = false;
  const wipe = () => {
    if (wiped) return;
    wiped = true;
    bytes.fill(0);
  };
  // "finish": the last byte was handed to the OS; "close": the response is over either way (an aborted client included).
  res.once("finish", wipe);
  res.once("close", wipe);
  res.status(200);
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", attachmentDisposition(fileName));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Content-Length", String(bytes.length));
  res.removeHeader("ETag");
  res.removeHeader("Last-Modified");
  res.end(bytes);
  // The client hung up while the file was being decrypted: "close" already fired, and "finish" never will.
  if (res.destroyed) wipe();
}

/* ------------------------------ /documents ------------------------------ */

export const hrDocumentsRouter = Router();
hrDocumentsRouter.use(noStore, signedIn);

hrDocumentsRouter.param("documentId", (_req, _res, next, id: unknown) => {
  next(typeof id === "string" && UUID.test(id) ? undefined : documentNotFound());
});
hrDocumentsRouter.param("typeId", (_req, _res, next, id: unknown) => {
  next(typeof id === "string" && UUID.test(id) ? undefined : typeNotFound());
});

hrDocumentsRouter.get("/types", async (req, res) => {
  const query = typesQuery.parse(req.query);
  res.json(await listHrDocumentTypes(actorOf(req), query));
});

hrDocumentsRouter.post("/types", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = hrDocumentTypeInputSchema.parse(bodyOf(req));
  res.json(await createHrDocumentType(actorOf(req), body));
});

hrDocumentsRouter.patch("/types/:typeId", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = hrDocumentTypeInputSchema.parse(bodyOf(req));
  res.json(await updateHrDocumentType(actorOf(req), typeIdOf(req), body));
});

hrDocumentsRouter.post("/types/:typeId/archive", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = archiveBody.parse(bodyOf(req));
  res.json(await setHrDocumentTypeArchived(actorOf(req), typeIdOf(req), body));
});

hrDocumentsRouter.get("/queue", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  const query = queueQuery.parse(req.query);
  res.json(await listHrDocumentQueue(actorOf(req), query));
});

// Plan 3b D12: the workspace's storage meter. Declared before the /:documentId routes.
hrDocumentsRouter.get("/storage", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrDocumentStorage(actorOf(req)));
});

// Plan 3b D11: the Expiring view (the service parses ?within= strictly). Declared before the /:documentId routes.
hrDocumentsRouter.get("/expiring", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  res.json(await listExpiringHrDocuments(actorOf(req), req.query));
});

/** Express answers HEAD with the GET handler, which would decrypt, audit and spend the allowance for headers. Shared with the
 *  policy version download. */
export const hrRefuseHead: RequestHandler = (_req, res) => {
  res.setHeader("Allow", "GET");
  res.status(405).end();
};
hrDocumentsRouter.head("/:documentId/download", hrRefuseHead);

hrDocumentsRouter.get("/:documentId/download", hrDocumentDownloadRateLimit, async (req, res) => {
  noQuery.parse(req.query);
  const { bytes, mime, fileName } = await downloadHrDocument(actorOf(req), documentIdOf(req));
  sendHrDocument(res, bytes, mime, fileName);
});

hrDocumentsRouter.post("/:documentId/verify", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await verifyHrDocument(actorOf(req), documentIdOf(req)));
});

hrDocumentsRouter.post("/:documentId/reject", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  const body = hrDocumentReasonSchema.parse(bodyOf(req));
  res.json(await rejectHrDocument(actorOf(req), documentIdOf(req), body));
});

hrDocumentsRouter.post("/:documentId/purge", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  const body = hrDocumentReasonSchema.parse(bodyOf(req));
  res.json(await requestHrDocumentPurge(actorOf(req), documentIdOf(req), body));
});

// HR document changes R10: the owner asks, HR decides through /hr/approvals. Signed in only: the service judges the owner.
hrDocumentsRouter.post("/:documentId/change-requests/replace", ...replaceChain, async (req, res) => {
  await runHrUpload(
    req,
    res,
    (raw) => hrDocumentReplaceFieldsSchema.parse(raw),
    (upload) => requestHrDocumentReplace(actorOf(req), documentIdOf(req), upload)
  );
});

hrDocumentsRouter.post("/:documentId/change-requests/remove", hrWriteRateLimit("documentRequests"), async (req, res) => {
  const body = hrDocumentReasonSchema.parse(bodyOf(req));
  res.json(await requestHrDocumentRemoval(actorOf(req), documentIdOf(req), body));
});

// Signed in only: the service answers the owner (self rules), hr:manage (hr rules), 403 or the 404 of a hidden document.
hrDocumentsRouter.delete("/:documentId", async (req, res) => {
  noBody.parse(bodyOf(req));
  await deleteHrDocument(actorOf(req), documentIdOf(req));
  res.status(204).end();
});

// Round 3: a new version. Signed in only: the service answers the owner (self rules), hr:manage (hr rules), 403 or the 404 of a
// hidden document. The type comes from the document, never the form.
hrDocumentsRouter.post("/:documentId/versions", ...uploadChain, async (req, res) => {
  await runHrUpload(
    req,
    res,
    (raw) => versionFieldsSchema.parse(raw),
    (upload) => uploadHrDocumentVersion(actorOf(req), documentIdOf(req), upload)
  );
});

hrDocumentsRouter.get("/:documentId/versions", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listHrDocumentVersions(actorOf(req), documentIdOf(req)));
});

hrDocumentsRouter.post("/:documentId/restore-version", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await restoreHrDocumentVersion(actorOf(req), documentIdOf(req)));
});

hrDocumentsRouter.post("/:documentId/undelete", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await undeleteHrDocument(actorOf(req), documentIdOf(req)));
});

hrDocumentsRouter.use(documentErrors, hrRouteErrors(ROUTE_TAG));

/* ------------------------- /profile/me/documents ------------------------ */

export const hrMyDocumentsRouter = Router();
hrMyDocumentsRouter.use(noStore, signedIn);

hrMyDocumentsRouter.get("/", async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listHrDocuments(actorOf(req), req.user!.id, "self", {}));
});

hrMyDocumentsRouter.post("/", ...uploadChain, async (req, res) => {
  await handleUpload(req, res, req.user!.id, "self");
});

hrMyDocumentsRouter.use(documentErrors, hrRouteErrors(ROUTE_TAG));

/* ----------------------- /people/:userId/documents ---------------------- */

export const hrPersonDocumentsRouter = Router({ mergeParams: true });
hrPersonDocumentsRouter.use(noStore, signedIn);

// A param of the mount path (mergeParams), so router.param never sees it: checked here, before any gate.
hrPersonDocumentsRouter.use((req, _res, next) => {
  const id: unknown = req.params.userId;
  next(typeof id === "string" && UUID.test(id) ? undefined : personNotFound());
});

hrPersonDocumentsRouter.get("/", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  const query = personListQuery.parse(req.query);
  res.json(await listHrDocuments(actorOf(req), personOf(req), "hr", query));
});

hrPersonDocumentsRouter.post("/", requireHrAccess(permissions.HR_MANAGE), ...uploadChain, async (req, res) => {
  await handleUpload(req, res, personOf(req), "hr");
});

hrPersonDocumentsRouter.use(documentErrors, hrRouteErrors(ROUTE_TAG));
