/** What stands beside a text: pictures, videos and YouTube links of an announcement, a survey or a lesson, in order. */
import type { HrLearningFile, HrMediaItem } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { hrYoutubeLink, parseHrYoutubeLink, type HrMediaFileKind, type HrMediaInput, type HrMediaView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AREA_OF, mediaInvalid, mediaUrl, type HrMediaOwner, type HrMediaOwnerKind, type HrMediaSide, type Tx } from "./core.js";

/** HrLearningFile.kind of what was uploaded here, so that it is never taken for the file of a lesson. */
export const MEDIA_FILE_KIND: Record<HrMediaFileKind, string> = { IMAGE: "MEDIA_IMAGE", VIDEO: "MEDIA_VIDEO" };

type Row = Omit<HrMediaItem, "ownerKind" | "ownerId" | "position">;
function rowOf(m: HrMediaInput): Row {
  const words = { alt: m.decorative ? "" : m.alt, decorative: m.decorative };
  if (m.kind !== "YOUTUBE") return { kind: m.kind, fileId: m.fileId, youtubeId: null, startSeconds: 0, ...words };
  const video = parseHrYoutubeLink(m.link);
  if (!video) throw mediaInvalid("Paste the link of one YouTube video.");
  return { kind: m.kind, fileId: null, ...video, ...words };
}
const ownerWhere = ({ kind, id }: HrMediaOwner) => ({ ownerKind: kind, ownerId: id });
const rowsOf = async (db: Tx, owner: HrMediaOwner): Promise<Row[]> =>
  (await db.hrMediaItem.findMany({ where: ownerWhere(owner), orderBy: { position: "asc" } })).map(({ kind, fileId, youtubeId, startSeconds, alt, decorative }) => ({ kind, fileId, youtubeId, startSeconds, alt, decorative }));

/** Under the lock of the file, as the sweep takes it. Only by who uploaded it: an id alone does not show what somebody else prepares. */
async function assertOwnUpload(tx: Tx, actorId: string, { kind, fileId }: Row): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`HrLearningFile\` WHERE id = ${fileId} FOR UPDATE`;
  const file = await tx.hrLearningFile.findUnique({ where: { id: fileId! } });
  if (!file || file.id !== fileId || file.removedAt !== null || file.createdById !== actorId || file.kind !== MEDIA_FILE_KIND[kind as HrMediaFileKind]) throw mediaInvalid("Upload this picture or video again.");
}

/** In the transaction that writes the owner, under its lock. undefined: the page does not know media, so it stays. Answers whether it changed. */
export async function saveMediaTx(tx: Tx, actorId: string, owner: HrMediaOwner, media: readonly HrMediaInput[] | undefined): Promise<boolean> {
  if (media === undefined) return false;
  const [before, after] = [await rowsOf(tx, owner), media.map(rowOf)];
  if (isDeepStrictEqual(before, after)) return false;
  const known = new Set(before.map((r) => `${r.kind}:${r.fileId}`));
  const fresh = after.filter((r) => r.fileId !== null && !known.has(`${r.kind}:${r.fileId}`)).sort((a, b) => a.fileId!.localeCompare(b.fileId!));
  for (const row of fresh) await assertOwnUpload(tx, actorId, row);
  await tx.hrMediaItem.deleteMany({ where: ownerWhere(owner) });
  await tx.hrMediaItem.createMany({ data: after.map((r, position) => ({ ...ownerWhere(owner), position, ...r })) });
  return true;
}

/** Withdrawn for good: the files are let go, and the sweep of unused files removes them. */
export const releaseMediaFilesTx = (tx: Tx, owner: HrMediaOwner) => tx.hrMediaItem.deleteMany({ where: { ...ownerWhere(owner), fileId: { not: null } } });
/** The owner is gone: everything that belongs to its text. */
export async function removeRichTextTx(tx: Tx, owner: HrMediaOwner): Promise<void> {
  const where = ownerWhere(owner);
  await tx.hrMediaItem.deleteMany({ where });
  await tx.hrTextTag.deleteMany({ where });
  await tx.hrTextMention.deleteMany({ where });
}
export const hasMedia = async (owner: HrMediaOwner): Promise<boolean> => (await prisma.hrMediaItem.count({ where: ownerWhere(owner) })) > 0;

function viewOf(item: HrMediaItem, file: HrLearningFile | undefined, side: HrMediaSide): HrMediaView | null {
  const words = { alt: item.alt, decorative: item.decorative };
  if (item.youtubeId !== null) {
    const video = { youtubeId: item.youtubeId, startSeconds: item.startSeconds };
    return { kind: "YOUTUBE", ...video, link: hrYoutubeLink(video), ...words };
  }
  if (!file) return null;
  const url = mediaUrl(AREA_OF[item.ownerKind as HrMediaOwnerKind], side, file.id);
  return { kind: item.kind as HrMediaFileKind, fileId: file.id, mime: file.mime, sizeBytes: file.sizeBytes, width: file.width, height: file.height, url, ...words };
}
export async function mediaViews(kind: HrMediaOwnerKind, ids: readonly string[], side: HrMediaSide): Promise<Map<string, HrMediaView[]>> {
  const items = await prisma.hrMediaItem.findMany({ where: { ownerKind: kind, ownerId: { in: [...ids] } }, orderBy: { position: "asc" } });
  const files = await prisma.hrLearningFile.findMany({ where: { id: { in: items.flatMap((i) => i.fileId ?? []) } } });
  const fileOf = new Map(files.map((f) => [f.id, f]));
  const views = new Map<string, HrMediaView[]>(ids.map((id) => [id, []]));
  for (const item of items) {
    const view = viewOf(item, fileOf.get(item.fileId ?? ""), side);
    if (view) views.get(item.ownerId)?.push(view);
  }
  return views;
}
