/** Writing, publishing, changing and withdrawing an announcement. Always a person: AI only words a draft (wording.ts). */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HrAnnouncement } from "@prisma/client";
import { hrAnnouncementInputSchema, hrAnnouncementSaveSchema, hrAnnouncementStateOf, hrVersionSchema, type HrAnnouncementInput, type HrAnnouncementView } from "@timesheet/shared";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { assertHrAudience, hrAudienceColumns, hrAudienceOf } from "../hr-audience.js";
import { releaseMediaFilesTx, removeRichTextTx, saveMediaTx } from "../hr-media/items.js";
import { saveTextTx } from "../hr-media/text.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { announcementState, assertAnnouncementWriter, HR_ANNOUNCEMENT_ENTITY, lockAnnouncement, type HrNewsActor, type Tx } from "./core.js";
import { clearAnnouncementNotices, tellAnnouncement } from "./sending.js";
import { getHrAnnouncement } from "./views.js";

const ownerOf = (id: string) => ({ kind: "ANNOUNCEMENT", id }) as const;
/** Media has rows of its own. */
type Columns = Omit<HrAnnouncementInput, "media">;
const columns = ({ audience, publishAt, expiresAt, ...rest }: Columns) => ({
  ...rest,
  ...hrAudienceColumns(audience),
  publishAt: publishAt === null ? null : new Date(publishAt),
  expiresAt: expiresAt === null ? null : new Date(expiresAt)
});
const inputOf = (row: HrAnnouncement): Columns => ({
  title: row.title,
  body: row.body,
  audience: hrAudienceOf(row),
  needsConfirm: row.needsConfirm,
  sendEmail: row.sendEmail,
  publishAt: row.publishAt?.toISOString() ?? null,
  expiresAt: row.expiresAt?.toISOString() ?? null
});
/** By name only: the audit never holds what was written. */
const changedKeys = (before: Columns, after: Columns): string[] => (Object.keys(after) as (keyof Columns)[]).filter((k) => !isDeepStrictEqual(before[k], after[k]));

function assertFuture(expiresAt: Date | null, now: Date): void {
  if (expiresAt !== null && expiresAt <= now) throw announcementState("It would have ended already. Choose a later end, or no end.");
}
const audit = (tx: Tx, actor: HrNewsActor, what: string, id: string, metadata: object = {}) => auditTx(tx, actor.id, `hr.announcement_${what}`, HR_ANNOUNCEMENT_ENTITY, id, metadata, ipOf(actor));

export async function createHrAnnouncement(actor: HrNewsActor, body: unknown): Promise<HrAnnouncementView> {
  assertAnnouncementWriter(actor);
  const { media, ...input } = hrAnnouncementInputSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await assertHrAudience(tx, input.audience);
    await tx.hrAnnouncement.create({ data: { id, ...columns(input), createdById: actor.id }, select: { id: true } });
    await saveTextTx(tx, ownerOf(id), input.body);
    await saveMediaTx(tx, actor.id, ownerOf(id), media);
    await audit(tx, actor, "created", id);
  });
  return getHrAnnouncement(actor, id);
}

/** What a published one may still change. Its start stays once people have seen it. */
function publishedChange(row: HrAnnouncement, input: Columns, now: Date): Columns {
  const state = hrAnnouncementStateOf(row, now);
  if (state === "WITHDRAWN" || state === "ENDED") throw announcementState("This announcement is over. Write a new one.");
  const next = columns(input);
  assertFuture(next.expiresAt, now);
  if (state === "LIVE") return { ...input, publishAt: row.publishAt!.toISOString() };
  return { ...input, publishAt: input.publishAt ?? now.toISOString() };
}

export async function saveHrAnnouncement(actor: HrNewsActor, id: string, body: unknown): Promise<HrAnnouncementView> {
  assertAnnouncementWriter(actor);
  const { version, announcement: given, askAgain } = hrAnnouncementSaveSchema.parse(body);
  const { media, ...announcement } = given;
  const now = new Date();
  const live = await hrOrgTransaction(async (tx) => {
    const row = await lockAnnouncement(tx, id, version);
    const published = row.status !== "DRAFT";
    const input = published ? publishedChange(row, announcement, now) : announcement;
    const changed = changedKeys(inputOf(row), input);
    if (await saveMediaTx(tx, actor.id, ownerOf(id), media)) changed.push("media");
    const again = published && askAgain && input.needsConfirm;
    if (changed.length === 0 && !again) return false;
    if (changed.includes("audience")) await assertHrAudience(tx, input.audience);
    if (changed.includes("body")) await saveTextTx(tx, ownerOf(id), input.body, row.body);
    const data = { ...columns(input), version: row.version + 1, confirmRound: row.confirmRound + (again ? 1 : 0), updatedById: actor.id };
    await tx.hrAnnouncement.update({ where: { id }, data, select: { id: true } });
    // Told, read and reminded start again; that somebody confirmed the earlier text stays on record.
    if (again) await tx.hrAnnouncementReceipt.updateMany({ where: { announcementId: id }, data: { toldAt: null, readAt: null, remindedAt: null, reminders: 0 } });
    await audit(tx, actor, "updated", id, { changed, askedAgain: again });
    return published && data.publishAt !== null && data.publishAt <= now;
  });
  if (live) runInBackground(clearAnnouncementNotices(id).then(() => tellAnnouncement(id)), "hr-announcements");
  return getHrAnnouncement(actor, id);
}

export async function publishHrAnnouncement(actor: HrNewsActor, id: string, body: unknown): Promise<HrAnnouncementView> {
  assertAnnouncementWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  const now = new Date();
  await hrOrgTransaction(async (tx) => {
    const row = await lockAnnouncement(tx, id, version);
    if (row.status !== "DRAFT") throw announcementState("This announcement is already published.");
    assertFuture(row.expiresAt, now);
    const publishAt = row.publishAt === null || row.publishAt < now ? now : row.publishAt;
    await tx.hrAnnouncement.update({ where: { id }, data: { status: "PUBLISHED", publishAt, publishedById: actor.id, version: row.version + 1 }, select: { id: true } });
    await audit(tx, actor, "published", id);
  });
  runInBackground(tellAnnouncement(id), "hr-announcements");
  return getHrAnnouncement(actor, id);
}

export async function withdrawHrAnnouncement(actor: HrNewsActor, id: string, body: unknown): Promise<HrAnnouncementView> {
  assertAnnouncementWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockAnnouncement(tx, id, version);
    if (row.status !== "PUBLISHED") throw announcementState("Only a published announcement can be withdrawn.");
    await tx.hrAnnouncement.update({ where: { id }, data: { status: "WITHDRAWN", withdrawnAt: new Date(), version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    // Nobody sees it again, so its files go. The sweep of unused files removes them.
    await releaseMediaFilesTx(tx, ownerOf(id));
    await audit(tx, actor, "withdrawn", id);
  });
  runInBackground(clearAnnouncementNotices(id), "hr-announcements");
  return getHrAnnouncement(actor, id);
}

/** A draft only: a published one is kept with who read it. */
export async function removeHrAnnouncement(actor: HrNewsActor, id: string, body: unknown): Promise<void> {
  assertAnnouncementWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockAnnouncement(tx, id, version);
    if (row.status !== "DRAFT") throw announcementState("Only a draft can be deleted. Withdraw this one instead.");
    await tx.hrAnnouncement.delete({ where: { id }, select: { id: true } });
    await removeRichTextTx(tx, ownerOf(id));
    await audit(tx, actor, "deleted", id);
  });
}
