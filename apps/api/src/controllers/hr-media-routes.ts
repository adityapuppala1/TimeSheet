/**
 * The same five routes in the announcements, surveys and learning routers: an upload, a file for HR, a file for a reader, and the people an editor can
 * mention. Each router mounts them after its own gates, so its module switch and Roles & access count here too.
 */
import type { Request, Response, Router } from "express";
import { HR_MEDIA_FILE_MAX_BYTES } from "@timesheet/shared";
import { requireTenantContext } from "../config/tenant-context.js";
import { allowLongBody, throwRestAway } from "../middleware/body-time.js";
import { AppError } from "../middleware/error.js";
import { HR_DOCUMENT_BUSY_CODE, HR_DOCUMENT_BUSY_RETRY_SECONDS, hrSupportSearchRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrSharedRateLimit } from "../middleware/hr-shared-rate-limit.js";
import { mediaInvalid, mediaNotFound, type HrMediaArea } from "../services/hr-media/core.js";
import { openMediaFile, storeMediaFile } from "../services/hr-media/files.js";
import { handOutMediaCookie } from "../services/hr-media/session.js";
import { searchMentionPeople } from "../services/hr-media/text.js";
import { sendLearningFile } from "../services/hr-learning/learning-files.js";
import { hrActorOf, isHrRouteId } from "./hr-documents.controller.js";

const UPLOADS_PER_MINUTE = 20;
/** Of its own: whoever adds pictures must not use up what a message in an HR case needs. */
const uploadLimit = hrSharedRateLimit({ bucket: "hr-media-upload", windowMs: 60_000, limit: UPLOADS_PER_MINUTE, failMode: "open", handler: (_req, _res, next) => next(new AppError(429, "Too many uploads in a minute. Wait a moment, then try again.", { code: "HR_MEDIA_RATE_LIMITED" })) });
/** A video is asked for in many small ranges. */
const openLimit = hrSharedRateLimit({ bucket: "hr-media", windowMs: 60_000, limit: 600, failMode: "open", handler: (_req, _res, next) => next(new AppError(429, "Too many requests. Wait a moment, then try again.", { code: "HR_MEDIA_RATE_LIMITED" })) });

/** A video over a slow line takes half an hour, so they have places of their own: documents, which come in seconds, never wait for them. */
export const MEDIA_UPLOADS_AT_ONCE = 4;
const uploading = new Set<string>();
async function inPlace<T>(req: Request, res: Response, work: () => Promise<T>): Promise<T> {
  const person = `${requireTenantContext().orgId}:${req.user!.id}`;
  const mine = uploading.has(person);
  if (mine || uploading.size >= MEDIA_UPLOADS_AT_ONCE) {
    res.setHeader("Retry-After", String(HR_DOCUMENT_BUSY_RETRY_SECONDS));
    throw mine
      ? new AppError(429, "Wait for your other upload to finish, then try again.", { code: "HR_DOCUMENT_RATE_LIMITED" })
      : new AppError(503, "Many pictures and videos are being uploaded right now. Try again in a minute.", { code: HR_DOCUMENT_BUSY_CODE });
  }
  uploading.add(person);
  try {
    return await work();
  } finally {
    uploading.delete(person);
  }
}

async function receive(req: Request, area: HrMediaArea) {
  const declared = Number(req.headers["content-length"]);
  if (!req.is("application/octet-stream")) throw new AppError(415, "Send the file as application/octet-stream.", { code: "HR_MEDIA_TYPE" });
  if (!Number.isSafeInteger(declared) || req.headers["transfer-encoding"] !== undefined) throw mediaInvalid("The file could not be read. Try again.");
  if (declared > HR_MEDIA_FILE_MAX_BYTES.VIDEO) throw new AppError(413, "A picture can have 10 MB at most, a video 100 MB.", { code: "HR_MEDIA_TOO_LARGE", details: { maxMb: 100 } });
  allowLongBody(req);
  const body = req.iterator({ destroyOnReturn: false }) as AsyncIterableIterator<Buffer>;
  try {
    return await storeMediaFile(req.user!.id, area, declared, body);
  } finally {
    await body.return?.();
  }
}
async function send(req: Request, res: Response, area: HrMediaArea, maySee: Parameters<typeof openMediaFile>[3]): Promise<void> {
  const id = String(req.params.fileId);
  if (!isHrRouteId(id)) throw mediaNotFound();
  const file = await openMediaFile(area, id, req.user!.id, maySee);
  // A stored file never changes, so its id is its version. The browser asks each time, and gets the bytes only once.
  await sendLearningFile(req, res, file, { etag: `"${file.id}"` });
}

export interface HrMediaDoors {
  area: HrMediaArea;
  assertWriter: (req: Request) => void;
  /** Whether this person may open one of these items now. */
  maySee: (userId: string, ownerIds: readonly string[]) => Promise<boolean>;
}
/** Before the routes with an id of the router. */
export function mountHrMedia(router: Router, { area, assertWriter, maySee }: HrMediaDoors): void {
  router.use(handOutMediaCookie(area));
  router.get("/mine/media/:fileId", openLimit, (req, res) => send(req, res, area, (ids) => maySee(req.user!.id, ids)));
  router.get("/media/:fileId", openLimit, async (req, res) => {
    assertWriter(req);
    await send(req, res, area, null);
  });
  router.get("/mention-people", hrSupportSearchRateLimit, async (req, res) => {
    assertWriter(req);
    res.json(await searchMentionPeople(req.query));
  });
  const writersOnly = (req: Request, _res: Response, next: () => void) => {
    assertWriter(req);
    next();
  };
  router.post("/media", uploadLimit, writersOnly, async (req, res) => {
    try {
      res.json(await inPlace(req, res, () => receive(req, area)));
    } catch (error) {
      await throwRestAway(req, res);
      throw error;
    }
  });
}
export const hrWriterOf = (check: (actor: ReturnType<typeof hrActorOf>) => void) => (req: Request): void => check(hrActorOf(req));
